"use client";

import { useState } from "react";

import { CheckboxField } from "@repo/ui/checkbox-field";
import { ChoiceCards } from "@repo/ui/choice-cards";
import { Segmented } from "@repo/ui/segmented";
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
    </main>
  );
}
