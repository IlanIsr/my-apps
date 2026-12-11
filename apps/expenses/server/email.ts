/**
 * Report delivery by email (spec §37, IMPLEMENTATION_REFERENCE §3.4 / §5.3,
 * DECISIONS D-024).
 *
 * - One verified recipient per owner: the address is confirmed through a
 *   link (random token, only its SHA-256 stored, 24 h, at most 3 emails an
 *   hour) opened while signed in as the owner.
 * - Every attempt is a row (`email_deliveries`) with a unique idempotency
 *   key, also sent to the provider: `auto` / `revised` happen at most once
 *   per report version (unique key under concurrency), `retry` follows a
 *   failure and reuses its key with the attempt number, `manual` is an
 *   explicit resend; any attempt while another is pending is recorded as
 *   `blocked`, as is an attempt to an unverified address.
 * - Sending is a job: the row goes `sending` (committed) before the provider
 *   call, `sent` after. A crash in between leaves `sending`; the job runs
 *   again with the same provider idempotency key and the same payload, so
 *   the provider does not send twice within its window (Resend keeps a key
 *   24 h; we stop at 23 h from the first call) — after that, or when the
 *   provider says the key was already used with another payload, the
 *   attempt becomes `unknown` and is never resent automatically. A network
 *   timeout is retried with the same key inside the window. This is
 *   at-least-once delivery made idempotent where the provider allows;
 *   exactly-once is not claimed.
 * - No address, subject or body is ever logged; subjects carry no amount.
 * - An email failure never invalidates a closing.
 */
import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { type DeliveryKind, emailDeliveries, emailRecipients, jobs, reportVersions } from "@/db/fin";
import type { Locale } from "@/domain/format";
import { type Mail, reportMail, verificationMail } from "@/domain/report/email";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { getPreferences } from "./preferences";
import { parseInput as parse } from "./validate";

// ───────────────────────────── provider ─────────────────────────────

/** `conflict`: the provider already took this idempotency key with another payload — the email may have gone. */
export type MailErrorCode = "not-configured" | "rejected" | "rate-limited" | "unavailable" | "timeout" | "conflict";

export class MailError extends Error {
  constructor(
    public readonly code: MailErrorCode,
    public readonly retryable: boolean,
  ) {
    super(code);
    this.name = "MailError";
  }
}

export interface OutgoingMail extends Mail {
  to: string;
  idempotencyKey: string;
  attachments?: { filename: string; content: Uint8Array }[];
}

export interface MailProvider {
  send(mail: OutgoingMail): Promise<{ id: string }>;
}

export const MAIL_FROM_DEFAULT = "Expenses <rapports@expenses.myappshub.dev>";

/** D-4: whether this deployment can send email at all (a provider key is configured). Without it nothing is sent. */
export const mailAvailable = () => Boolean(process.env.RESEND_API_KEY);

/** Resend's REST API (no SDK), with its Idempotency-Key header. */
export const resendProvider: MailProvider = {
  async send(mail) {
    const key = process.env.RESEND_API_KEY;
    if (!key) throw new MailError("not-configured", false);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15_000);
    let res: Response;
    try {
      res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: ctl.signal,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": mail.idempotencyKey },
        body: JSON.stringify({
          from: process.env.EXPENSES_MAIL_FROM || MAIL_FROM_DEFAULT,
          to: [mail.to],
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          ...(mail.attachments?.length ? { attachments: mail.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString("base64") })) } : {}),
        }),
      });
    } catch {
      throw new MailError(ctl.signal.aborted ? "timeout" : "unavailable", true);
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { id?: string };
      return { id: body.id ?? "accepted" };
    }
    // (the response body may echo the request: never logged — only its error name is read)
    if (res.status === 409) {
      const name = ((await res.json().catch(() => ({}))) as { name?: string }).name;
      // same key, same payload still in flight → later; same key, another payload → it may have been sent: never again
      throw name === "concurrent_idempotent_requests" ? new MailError("rate-limited", true) : new MailError("conflict", false);
    }
    if (res.status === 429) throw new MailError("rate-limited", true);
    if (res.status >= 500) throw new MailError("unavailable", true);
    throw new MailError("rejected", false);
  },
};

// ───────────────────────────── recipient ─────────────────────────────

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const VERIFY_TTL_MS = 24 * 3600 * 1000;
const VERIFY_PER_HOUR = 3;

export const recipientInput = z.object({ address: z.string().trim().toLowerCase().max(254).email() }).strict();

export async function getRecipient(db: Executor, ctx: Ctx) {
  const [r] = await db.select().from(emailRecipients).where(eq(emailRecipients.ownerId, ctx.ownerId));
  return r ? { address: r.address, verified: !!r.verifiedAt, verifiedAt: r.verifiedAt?.toISOString() ?? null, pending: !!r.tokenHash && !!r.tokenExpiresAt && r.tokenExpiresAt.getTime() > Date.now() } : null;
}

/**
 * Sets (or confirms again) the recipient and emails a verification link.
 * The address is unverified until the link is opened by the signed-in owner.
 */
export async function setRecipient(db: FinDb, ctx: Ctx, raw: z.input<typeof recipientInput>, deps: { mailer: MailProvider; appUrl: string; locale: Locale }) {
  const input = parse(recipientInput, raw);
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  await inTransaction(db, async (tx) => {
    const [cur] = await tx.select().from(emailRecipients).where(eq(emailRecipients.ownerId, ctx.ownerId)).for("update");
    const fresh = !cur?.windowStart || now.getTime() - cur.windowStart.getTime() > 3600_000;
    const sent = fresh ? 0 : cur!.sentInWindow;
    if (sent >= VERIFY_PER_HOUR) throw new ServiceError("forbidden-state", "rate-limited");
    const same = cur?.address === input.address && !!cur.verifiedAt;
    const values = {
      address: input.address,
      tokenHash: sha256(token),
      tokenExpiresAt: new Date(now.getTime() + VERIFY_TTL_MS),
      verifiedAt: same ? cur!.verifiedAt : null,
      sentInWindow: sent + 1,
      windowStart: fresh ? now : cur!.windowStart,
    };
    await tx.insert(emailRecipients).values({ ownerId: ctx.ownerId, ...values }).onConflictDoUpdate({ target: emailRecipients.ownerId, set: values });
    await audit(tx, ctx, { entity: "email_recipient", entityId: ctx.ownerId, action: cur ? "change" : "set", after: { verified: values.verifiedAt !== null } });
  });
  const mail = verificationMail({ locale: deps.locale, link: `${deps.appUrl}/settings/reports/verify?token=${token}` });
  try {
    await deps.mailer.send({ ...mail, to: input.address, idempotencyKey: `verify:${sha256(token).slice(0, 32)}` });
  } catch (e) {
    throw new ServiceError("forbidden-state", e instanceof MailError ? `mail-${e.code}` : "mail-unavailable");
  }
}

export async function verifyRecipient(db: FinDb, ctx: Ctx, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new ServiceError("invalid", "token");
  return inTransaction(db, async (tx) => {
    const [r] = await tx.select().from(emailRecipients).where(eq(emailRecipients.ownerId, ctx.ownerId)).for("update");
    if (!r || !r.tokenHash || r.tokenHash !== sha256(token)) throw new ServiceError("invalid", "token");
    if (!r.tokenExpiresAt || r.tokenExpiresAt.getTime() < Date.now()) throw new ServiceError("stale", "token-expired");
    await tx.update(emailRecipients).set({ verifiedAt: new Date(), tokenHash: null, tokenExpiresAt: null }).where(eq(emailRecipients.ownerId, ctx.ownerId));
    await audit(tx, ctx, { entity: "email_recipient", entityId: ctx.ownerId, action: "verify" });
  });
}

export async function removeRecipient(db: FinDb, ctx: Ctx) {
  return inTransaction(db, async (tx) => {
    await tx.delete(emailRecipients).where(eq(emailRecipients.ownerId, ctx.ownerId));
    await audit(tx, ctx, { entity: "email_recipient", entityId: ctx.ownerId, action: "remove" });
  });
}

// ───────────────────────────── deliveries ─────────────────────────────

const PENDING = ["queued", "sending"] as const;

/**
 * Records a delivery attempt of a report (and queues its job), following
 * the idempotence rules. Returns the row — possibly an existing one (auto /
 * revised already requested) or a `blocked` one (pending send, unverified
 * address).
 */
export async function requestDelivery(tx: Executor, ctx: Ctx, reportId: string, kind: DeliveryKind, retryOf: string | null = null) {
  // one delivery request at a time per owner (re-entrant: the action path already holds it). Without it, a request that
  // read the deliveries just after a concurrent one committed saw that send « pending » and recorded a spurious blocked row.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`delivery:${ctx.ownerId}`}))`);
  const [report] = await tx.select().from(reportVersions).where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, reportId)));
  if (!report) throw new ServiceError("not-found", "report");
  const prefs = await getPreferences(tx, ctx);
  const [recipient] = await tx.select().from(emailRecipients).where(eq(emailRecipients.ownerId, ctx.ownerId));
  const existing = await tx.select().from(emailDeliveries).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.reportVersionId, reportId))).orderBy(desc(emailDeliveries.createdAt));
  const mode = prefs.reports.mode === "attachment" && prefs.reports.attachOptIn ? ("attachment" as const) : ("link" as const);
  let key: string;
  let attempt = 1;
  if (kind === "auto" || kind === "revised") {
    key = `${kind}:${reportId}`;
    // the automatic send of a version is requested once: asking again (repeated or concurrent) returns that delivery
    const same = existing.find((d) => d.idempotencyKey === key);
    if (same) return same;
  } else if (kind === "retry") {
    const prev = existing.find((d) => d.id === retryOf);
    if (!prev || (prev.status !== "failed" && prev.status !== "unknown")) throw new ServiceError("forbidden-state", "retry-after-failure");
    attempt = prev.attempt + 1;
    key = `${prev.idempotencyKey.split("#")[0]}#${attempt}`;
  } else key = `manual:${reportId}:${existing.filter((d) => d.kind === "manual").length + 1}`;
  const blocked = existing.some((d) => (PENDING as readonly string[]).includes(d.status)) ? "pending" : !recipient?.verifiedAt ? "unverified" : null;
  const [row] = await tx
    .insert(emailDeliveries)
    .values({
      ownerId: ctx.ownerId,
      reportVersionId: reportId,
      kind,
      idempotencyKey: blocked ? `${key}:blocked:${randomBytes(6).toString("hex")}` : key,
      attempt,
      retryOf: kind === "retry" ? retryOf : null,
      status: blocked ? "blocked" : "queued",
      mode,
      address: recipient?.verifiedAt ? recipient.address : null,
      errorCode: blocked,
    })
    .onConflictDoNothing({ target: [emailDeliveries.ownerId, emailDeliveries.idempotencyKey] })
    .returning();
  if (!row) {
    // an automatic send of this version was already requested (concurrent or repeated): nothing new
    return (await tx.select().from(emailDeliveries).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.idempotencyKey, key))))[0]!;
  }
  if (!blocked) await tx.insert(jobs).values({ ownerId: ctx.ownerId, kind: "email", key: `email:${row.id}`, refId: row.id }).onConflictDoNothing();
  await audit(tx, ctx, { entity: "email_delivery", entityId: row.id, action: kind, after: { status: row.status, reason: blocked, report: reportId }, months: [report.month] });
  return row;
}

export const deliveryActionInput = z.object({ reportId: z.uuid(), kind: z.enum(["manual", "retry"]), retryOf: z.uuid().nullable().default(null) }).strict();

/** Explicit resend or retry from the report screen / CLI. */
export async function requestDeliveryAction(db: FinDb, ctx: Ctx, raw: z.input<typeof deliveryActionInput>) {
  const input = parse(deliveryActionInput, raw);
  return inTransaction(db, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`delivery:${ctx.ownerId}`}))`);
    return requestDelivery(tx, ctx, input.reportId, input.kind, input.retryOf);
  });
}

/** Provider idempotency window (Resend: 24 h, kept with a margin): past it, an unconfirmed attempt is never resent automatically. */
export const PROVIDER_IDEMPOTENCY_MS = 23 * 3600 * 1000;

export interface DeliverDeps {
  mailer: MailProvider;
  appUrl: string;
}

/**
 * Sends one queued delivery (the email job). Returns `retry` for a
 * transient failure (the job is retried), `done` otherwise.
 */
export async function sendDelivery(db: FinDb, ctx: Ctx, deliveryId: string, deps: DeliverDeps): Promise<"done" | "retry"> {
  // 1. claim: queued → sending (committed before the provider is called)
  const claimed = await inTransaction(db, async (tx) => {
    const [d] = await tx.select().from(emailDeliveries).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, deliveryId))).for("update");
    if (!d || d.status === "sent" || d.status === "blocked" || d.status === "unknown") return null;
    // (also an attempt queued again after a timeout: the provider may have accepted its first call)
    if ((d.status === "sending" || d.status === "queued") && d.sendingAt && Date.now() - d.sendingAt.getTime() > PROVIDER_IDEMPOTENCY_MS) {
      // accepted or not, we cannot know any more: never sent again automatically
      await tx.update(emailDeliveries).set({ status: "unknown", errorCode: "unconfirmed" }).where(eq(emailDeliveries.id, d.id));
      return null;
    }
    const [recipient] = await tx.select().from(emailRecipients).where(eq(emailRecipients.ownerId, ctx.ownerId));
    if (!recipient?.verifiedAt || recipient.address !== d.address) {
      await tx.update(emailDeliveries).set({ status: "blocked", errorCode: "unverified" }).where(eq(emailDeliveries.id, d.id));
      return null;
    }
    await tx.update(emailDeliveries).set({ status: "sending", sendingAt: d.sendingAt ?? new Date() }).where(eq(emailDeliveries.id, d.id));
    const [r] = await tx.select().from(reportVersions).where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, d.reportVersionId)));
    return { d, r: r! };
  });
  if (!claimed) return "done";
  const { d, r } = claimed;
  if (d.mode === "attachment" && (r.status !== "ready" || !r.pdf)) return "retry";
  const mail = reportMail({ locale: r.locale, month: r.month, version: r.revision, revised: r.revision > 1, attachment: d.mode === "attachment", link: `${deps.appUrl}/r/${d.id}` });
  // 2. the provider call (same idempotency key on every run of this attempt)
  try {
    const res = await deps.mailer.send({
      ...mail,
      to: d.address!,
      idempotencyKey: d.idempotencyKey,
      attachments: d.mode === "attachment" ? [{ filename: `expenses-${r.month}-v${r.revision}.pdf`, content: r.pdf! }] : undefined,
    });
    // 3. record it (a crash before this line leaves `sending`: the next run calls the provider with the same key)
    await db.update(emailDeliveries).set({ status: "sent", providerId: res.id, sentAt: new Date(), errorCode: null }).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, d.id)));
    return "done";
  } catch (e) {
    const err = e instanceof MailError ? e : new MailError("unavailable", true);
    if (err.code === "conflict") {
      await db.update(emailDeliveries).set({ status: "unknown", errorCode: "idempotency-conflict" }).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, d.id)));
      return "done";
    }
    if (err.retryable) {
      await db.update(emailDeliveries).set({ status: "queued", errorCode: err.code }).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, d.id)));
      return "retry";
    }
    await db.update(emailDeliveries).set({ status: "failed", errorCode: err.code }).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, d.id)));
    return "done";
  }
}

/** A delivery whose job gave up: failed (a retry is then possible). */
export async function giveUpDelivery(db: FinDb, ctx: Ctx, deliveryId: string, code: string) {
  await db
    .update(emailDeliveries)
    .set({ status: "failed", errorCode: code })
    .where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, deliveryId), inArray(emailDeliveries.status, ["queued", "sending"])));
}

export async function deliveriesOf(db: Executor, ctx: Ctx, reportIds: string[]) {
  if (!reportIds.length) return [];
  const rows = await db.select().from(emailDeliveries).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), inArray(emailDeliveries.reportVersionId, reportIds))).orderBy(desc(emailDeliveries.createdAt));
  return rows.map((d) => ({ id: d.id, reportId: d.reportVersionId, kind: d.kind, status: d.status, attempt: d.attempt, mode: d.mode, address: d.address, errorCode: d.errorCode, createdAt: d.createdAt.toISOString(), sentAt: d.sentAt?.toISOString() ?? null, retryOf: d.retryOf }));
}

export const PRODUCTION_APP_URL = "https://expenses.myappshub.dev";

/**
 * The base URL of links in emails. Production: `EXPENSES_APP_URL` or the
 * production domain. Anywhere else (Preview, local): the deployment's own
 * branch URL — never the production domain, even if `EXPENSES_APP_URL` points
 * there by mistake, so a Preview email always opens the Preview application.
 */
export function appUrl(env: Record<string, string | undefined> = process.env): string {
  const set = env.EXPENSES_APP_URL?.trim().replace(/\/+$/, "");
  if (env.VERCEL_ENV === "production") return set || PRODUCTION_APP_URL;
  if (set && hostOf(set) !== hostOf(PRODUCTION_APP_URL)) return set;
  if (env.VERCEL_BRANCH_URL) return `https://${env.VERCEL_BRANCH_URL}`;
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}`;
  return "http://localhost:3004";
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}
