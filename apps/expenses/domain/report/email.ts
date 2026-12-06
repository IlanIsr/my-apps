/**
 * Report emails (IMPLEMENTATION_REFERENCE §3.4): subjects and bodies never
 * carry an amount, a merchant or a category; the secure link needs sign-in
 * (and expires after 7 days); the PDF is attached only with an explicit
 * opt-in. Pure; FR / EN / HE.
 */
import { type Locale, formatMonth } from "../format";
import { esc } from "./html";

export type MailTemplate = "initial-link" | "revised-link" | "initial-attachment" | "revised-attachment" | "verify";

export interface Mail {
  subject: string;
  text: string;
  html: string;
}

interface Strings {
  subject: Record<Exclude<MailTemplate, "verify">, (month: string, version: number) => string> & { verify: string };
  intro: Record<Exclude<MailTemplate, "verify">, (month: string, version: number) => string>;
  open: string;
  attached: string;
  linkNote: string;
  footer: string;
  verifyIntro: string;
  verifyButton: string;
  verifyNote: string;
}

const STRINGS: Record<Locale, Strings> = {
  fr: {
    subject: {
      "initial-link": (m) => `Votre rapport mensuel Expenses — ${m} est disponible`,
      "revised-link": (m, v) => `Rapport révisé — ${m} (version ${v})`,
      "initial-attachment": (m) => `Votre rapport mensuel Expenses — ${m}`,
      "revised-attachment": (m, v) => `Rapport révisé — ${m} (version ${v})`,
      verify: "Confirmez votre adresse pour les rapports Expenses",
    },
    intro: {
      "initial-link": (m) => `Le mois de ${m} est clôturé. Votre rapport mensuel est prêt dans Expenses.`,
      "revised-link": (m, v) => `Le mois de ${m} a été revalidé. La version ${v} de votre rapport est prête ; la version précédente reste archivée.`,
      "initial-attachment": (m) => `Le mois de ${m} est clôturé. Votre rapport mensuel est joint à ce message (PDF).`,
      "revised-attachment": (m, v) => `Le mois de ${m} a été revalidé. La version ${v} de votre rapport est jointe (PDF) ; la version précédente reste archivée.`,
    },
    open: "Ouvrir le rapport",
    attached: "Le rapport est joint en PDF, comme vous l’avez accepté dans les paramètres.",
    linkNote: "Le lien demande de vous connecter et expire dans 7 jours ; le rapport reste dans l’archive.",
    footer: "Ce message ne contient aucun montant. Vous le recevez parce que l’envoi automatique des rapports est activé dans Paramètres › Rapports.",
    verifyIntro: "Confirmez que cette adresse doit recevoir vos rapports mensuels Expenses.",
    verifyButton: "Confirmer l’adresse",
    verifyNote: "Le lien expire dans 24 heures et demande de vous connecter. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.",
  },
  en: {
    subject: {
      "initial-link": (m) => `Your Expenses monthly report — ${m} is available`,
      "revised-link": (m, v) => `Revised report — ${m} (version ${v})`,
      "initial-attachment": (m) => `Your Expenses monthly report — ${m}`,
      "revised-attachment": (m, v) => `Revised report — ${m} (version ${v})`,
      verify: "Confirm your address for Expenses reports",
    },
    intro: {
      "initial-link": (m) => `${m} is closed. Your monthly report is ready in Expenses.`,
      "revised-link": (m, v) => `${m} was revalidated. Version ${v} of your report is ready; the previous version stays archived.`,
      "initial-attachment": (m) => `${m} is closed. Your monthly report is attached (PDF).`,
      "revised-attachment": (m, v) => `${m} was revalidated. Version ${v} of your report is attached (PDF); the previous version stays archived.`,
    },
    open: "Open the report",
    attached: "The report is attached as a PDF, as you accepted in the settings.",
    linkNote: "The link asks you to sign in and expires in 7 days; the report stays in the archive.",
    footer: "This message contains no amount. You receive it because automatic report sending is on in Settings › Reports.",
    verifyIntro: "Confirm that this address should receive your Expenses monthly reports.",
    verifyButton: "Confirm the address",
    verifyNote: "The link expires in 24 hours and asks you to sign in. If you did not ask for this, ignore this message.",
  },
  he: {
    subject: {
      "initial-link": (m) => `הדוח החודשי שלך ב־Expenses — ${m} זמין`,
      "revised-link": (m, v) => `דוח מתוקן — ${m} (גרסה ${v})`,
      "initial-attachment": (m) => `הדוח החודשי שלך ב־Expenses — ${m}`,
      "revised-attachment": (m, v) => `דוח מתוקן — ${m} (גרסה ${v})`,
      verify: "אשרו את הכתובת לקבלת דוחות Expenses",
    },
    intro: {
      "initial-link": (m) => `החודש ${m} נסגר. הדוח החודשי שלך מוכן ב־Expenses.`,
      "revised-link": (m, v) => `החודש ${m} אומת מחדש. גרסה ${v} של הדוח מוכנה; הגרסה הקודמת נשמרת בארכיון.`,
      "initial-attachment": (m) => `החודש ${m} נסגר. הדוח החודשי מצורף להודעה זו (PDF).`,
      "revised-attachment": (m, v) => `החודש ${m} אומת מחדש. גרסה ${v} של הדוח מצורפת (PDF); הגרסה הקודמת נשמרת בארכיון.`,
    },
    open: "פתיחת הדוח",
    attached: "הדוח מצורף כ־PDF, כפי שאישרת בהגדרות.",
    linkNote: "הקישור דורש התחברות ותוקפו 7 ימים; הדוח נשמר בארכיון.",
    footer: "הודעה זו אינה כוללת סכומים. קיבלת אותה כי שליחה אוטומטית של דוחות מופעלת בהגדרות › דוחות.",
    verifyIntro: "אשרו שכתובת זו תקבל את הדוחות החודשיים של Expenses.",
    verifyButton: "אישור הכתובת",
    verifyNote: "תוקף הקישור 24 שעות והוא דורש התחברות. אם לא ביקשת זאת, התעלמו מההודעה.",
  },
};

function frame(locale: Locale, body: string): string {
  const dir = locale === "he" ? "rtl" : "ltr";
  return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;background:#f3f1ea;font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#17211f"><div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #d9d6cc;border-radius:8px;padding:24px">${body}</div></body></html>`;
}

const brand = `<div style="display:flex;align-items:center;gap:8px;font-weight:600;margin-bottom:16px"><span style="display:inline-block;width:22px;height:22px;border-radius:5px;background:#0e5e57;color:#fff;text-align:center;line-height:22px;font-size:12px">E</span>Expenses</div>`;
const button = (href: string, label: string) => `<p><a href="${esc(href)}" style="display:inline-block;background:#0e5e57;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600">${esc(label)}</a></p>`;

/** A report email: no amount anywhere (subject, preview, body). */
export function reportMail(p: { locale: Locale; month: string; version: number; revised: boolean; attachment: boolean; link: string }): Mail {
  const s = STRINGS[p.locale];
  const tpl = `${p.revised ? "revised" : "initial"}-${p.attachment ? "attachment" : "link"}` as Exclude<MailTemplate, "verify">;
  const month = formatMonth(p.month, p.locale);
  const intro = s.intro[tpl](month, p.version);
  const html = frame(
    p.locale,
    `${brand}<p>${esc(intro)}</p>${p.attachment ? `<p>${esc(s.attached)}</p>` : `${button(p.link, s.open)}<p style="font-size:13px;color:#4f5956">${esc(s.linkNote)}</p>`}<p style="font-size:12px;color:#4f5956;border-top:1px solid #d9d6cc;padding-top:12px;margin-top:20px">${esc(s.footer)}</p>`,
  );
  const text = [intro, p.attachment ? s.attached : `${s.open}: ${p.link}\n${s.linkNote}`, "", s.footer].join("\n");
  return { subject: s.subject[tpl](month, p.version), text, html };
}

export function verificationMail(p: { locale: Locale; link: string }): Mail {
  const s = STRINGS[p.locale];
  const html = frame(p.locale, `${brand}<p>${esc(s.verifyIntro)}</p>${button(p.link, s.verifyButton)}<p style="font-size:13px;color:#4f5956">${esc(s.verifyNote)}</p>`);
  return { subject: s.subject.verify, text: `${s.verifyIntro}\n${s.verifyButton}: ${p.link}\n${s.verifyNote}`, html };
}
