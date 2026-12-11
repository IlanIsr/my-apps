"use client";

import { useState } from "react";

import { CheckboxField } from "@repo/ui/checkbox-field";
import { ChoiceCards } from "@repo/ui/choice-cards";
import { ComboField } from "@repo/ui/combo-box";
import { Segmented, SegmentedLinks } from "@repo/ui/segmented";
import { SelectField } from "@repo/ui/select-field";
import { SwitchField } from "@repo/ui/switch-field";

function useTracked<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const [changes, setChanges] = useState(0);
  return { value, changes, set: (v: T) => (setValue(v), setChanges((n) => n + 1)) };
}

const Out = ({ id, value, changes }: { id: string; value: unknown; changes: number }) => (
  <output data-testid={id} data-value={String(value)} data-changes={changes}>
    {String(value)} · {changes}
  </output>
);

export function Harness() {
  const sw = useTracked(false);
  const swOff = useTracked(false);
  const cb = useTracked(false);
  const seg = useTracked<"expense" | "income" | "transfer">("expense");
  const chips = useTracked<"cash" | "card" | "bank">("cash");
  const cards = useTracked<"link" | "attachment">("link");
  const sel = useTracked<string>("fr");
  const long = useTracked<string>("l1");
  const views = useTracked<"catalog" | "groups" | "duplicates">("groups");
  const [comboText, setComboText] = useState("");
  return (
    <main className="ex-page ex-stack" style={{ gap: 24 }}>
      <h1 className="title-lg">UI harness</h1>
      <section data-testid="switch">
        <SwitchField isSelected={sw.value} onChange={sw.set}>
          Envoi automatique
        </SwitchField>
        <Out id="switch-out" value={sw.value} changes={sw.changes} />
      </section>
      <section data-testid="switch-disabled">
        <SwitchField isSelected={swOff.value} onChange={swOff.set} isPending>
          En cours
        </SwitchField>
        <Out id="switch-disabled-out" value={swOff.value} changes={swOff.changes} />
      </section>
      <section data-testid="checkbox">
        <CheckboxField isSelected={cb.value} onChange={cb.set}>
          Joindre le PDF
        </CheckboxField>
        <Out id="checkbox-out" value={cb.value} changes={cb.changes} />
      </section>
      <section data-testid="segmented">
        <Segmented
          aria-label="Type"
          value={seg.value}
          onChange={seg.set}
          options={[
            { value: "expense", label: "Dépense" },
            { value: "income", label: "Revenu" },
            { value: "transfer", label: "Virement" },
          ]}
        />
        <Out id="segmented-out" value={seg.value} changes={seg.changes} />
      </section>
      <section data-testid="chips">
        <Segmented
          variant="chips"
          aria-label="Moyen"
          value={chips.value}
          onChange={chips.set}
          options={[
            { value: "cash", label: "Espèces" },
            { value: "card", label: "Carte" },
            { value: "bank", label: "Virement" },
          ]}
        />
        <Out id="chips-out" value={chips.value} changes={chips.changes} />
      </section>
      <section data-testid="cards">
        <ChoiceCards
          aria-label="Contenu de l’e-mail"
          value={cards.value}
          onChange={cards.set}
          options={[
            { value: "link", label: "Lien sécurisé", description: "Le rapport s’ouvre après connexion." },
            { value: "attachment", label: "PDF en pièce jointe", description: "Le PDF voyage dans l’e-mail." },
          ]}
        />
        <Out id="cards-out" value={cards.value} changes={cards.changes} />
      </section>
      <section data-testid="select" style={{ maxWidth: 260 }}>
        <SelectField aria-label="Langue" value={sel.value} onChange={sel.set} triggerClassName="ex-trigger" options={[{ key: "fr", label: "Français" }, { key: "en", label: "English" }, { key: "he", label: "עברית" }]} />
        <Out id="select-out" value={sel.value} changes={sel.changes} />
      </section>
      <section data-testid="select-sm" style={{ maxWidth: 160 }}>
        <SelectField aria-label="Long" size="sm" value={long.value} onChange={long.set} triggerClassName="ex-trigger ex-trigger--sm" options={[{ key: "l1", label: "Un libellé de magasin vraiment très long pour tester la troncature" }, { key: "l2", label: "Court" }]} />
      </section>
      <section data-testid="select-invalid" style={{ maxWidth: 260, display: "grid", gap: 8 }}>
        {/* UI-024: an invalid select looks like an invalid input */}
        <input className="ex-input ex-input--invalid" aria-invalid="true" aria-label="Montant invalide" defaultValue="abc" />
        <SelectField aria-label="Catégorie invalide" aria-describedby="select-invalid-error" value={null} onChange={() => undefined} placeholder="Choisir une catégorie" isInvalid triggerClassName="ex-trigger" options={[{ key: "a", label: "A" }]} />
        <span id="select-invalid-error" className="ex-error">Choisissez une catégorie</span>
      </section>
      <section data-testid="select-placeholder" style={{ maxWidth: 260 }}>
        <SelectField aria-label="Magasin" value={null} onChange={() => undefined} placeholder="Choisir un magasin" triggerClassName="ex-trigger" options={[{ key: "a", label: "A" }]} />
      </section>
      {/* UI-046: long French labels with counters in a phone-wide bar — each label must stay inside its own option */}
      <section data-testid="segmented-long" style={{ maxWidth: 300 }}>
        <Segmented
          aria-label="Vue produits"
          value={views.value}
          onChange={views.set}
          options={[
            { value: "catalog", label: "Catalogue · 12" },
            { value: "groups", label: "Groupes équivalents · 0" },
            { value: "duplicates", label: "Doublons · 1" },
          ]}
        />
      </section>
      {/* the same bar inside a toolbar that forces equal shares on one row (what a phone toolbar does) */}
      <section data-testid="segmented-squeezed" style={{ width: 280 }}>
        <Segmented
          aria-label="Vue produits (barre)"
          value={views.value}
          onChange={views.set}
          className="!flex !flex-nowrap w-full [&>*]:!min-w-0 [&>*]:!flex-[1_1_0]"
          options={[
            { value: "catalog", label: "Catalogue · 12" },
            { value: "groups", label: "Groupes équivalents · 0" },
            { value: "duplicates", label: "Doublons · 1" },
          ]}
        />
      </section>
      <section data-testid="segmented-links-squeezed" style={{ width: 280 }}>
        <SegmentedLinks
          aria-label="Magasins (barre)"
          className="!flex !flex-nowrap w-full [&>*]:!min-w-0 [&>*]:!flex-[1_1_0]"
          linkComponent={({ href, children, ...rest }) => (
            <a href={`#${href}`} {...rest}>
              {children}
            </a>
          )}
          links={[
            { href: "merchants", label: "Commerçants et magasins", current: true },
            { href: "receipts", label: "Tickets · 0", current: false },
          ]}
        />
      </section>
      <section data-testid="segmented-links-long" style={{ maxWidth: 300 }}>
        <SegmentedLinks
          aria-label="Magasins"
          linkComponent={({ href, children, ...rest }) => (
            <a href={`#${href}`} {...rest}>
              {children}
            </a>
          )}
          links={[
            { href: "merchants", label: "Commerçants et magasins", current: true },
            { href: "receipts", label: "Tickets · 0", current: false },
          ]}
        />
      </section>
      {/* UI-021 follow-up: a free-text field with suggestions and a long placeholder — the text never under the chevron (LTR, RTL) */}
      <section data-testid="combo-long" style={{ maxWidth: 260 }}>
        <ComboField aria-label="Produit" value={comboText} onChange={setComboText} placeholder="Ajouter un produit ou un groupe équivalent à la liste" options={[{ key: "p1", label: "Lait demi-écrémé en bouteille de verre consignée" }]} inputClassName="ex-input" />
      </section>
      {/* UI-045: header counters, one and two digits */}
      <section data-testid="counters" style={{ display: "flex", gap: 24, alignItems: "center" }}>
        <span style={{ position: "relative", display: "inline-block", width: 40, height: 40 }}>
          <span className="mb-dot" data-testid="count-1">3</span>
        </span>
        <span style={{ position: "relative", display: "inline-block", width: 40, height: 40 }}>
          <span className="mb-dot" data-testid="count-2">12</span>
        </span>
        <span className="ex-btn ex-btn--ghost ex-btn--sm">
          À vérifier <span className="ex-btn__count" data-testid="count-3">7</span>
        </span>
      </section>
    </main>
  );
}
