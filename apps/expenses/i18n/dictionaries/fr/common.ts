import type { AppShellTexts } from "@/app/components/AppShell";
import type { ErrorTexts } from "@/app/components/common";
import type { StatsTexts } from "@/app/components/GroceryStats";
import type { StoresTexts } from "@/app/components/StoresView";

export const appShell = {
  brand: "Expenses",
  v1: { text: "Nouvelle version d’Expenses en préparation : statistiques, transactions, commerce et paramètres.", open: "Ouvrir la nouvelle version" },
  language: "Langue",
  menu: "Menu",
  nav: {
    goals: "Objectifs",
    expenses: "Dépenses",
    receipts: "Tickets",
    products: "Produits",
    shopping: "Liste de courses",
    stats: "Bilan",
    categories: "Catégories",
  },
} as const satisfies AppShellTexts;

export const errors = {
  "not-found": "Introuvable.",
  "barcode-taken": "Ce code-barres est déjà utilisé par un autre produit.",
  "not-signed-in": "Connecte-toi d'abord.",
  invalid: "Données invalides — vérifie les champs.",
  "db-not-configured": "La base de données n'est pas configurée.",
  unknown: "Une erreur est survenue. Réessaie.",
  "photo-unreadable":
    "Impossible de lire la photo. Réessaie avec une photo plus nette, ou saisis le ticket à la main.",
  "photo-ai-off":
    "La lecture des photos n'est pas encore activée (Vercel AI Gateway).",
  "photo-busy": "Une lecture de photo est déjà en cours.",
} as const satisfies ErrorTexts;

export const stores = {
  title: "Magasins",
  emptyTitle: "Aucun magasin",
  emptyDescription: "Un magasin est créé quand tu saisis un ticket.",
  receiptCount: "{n} ticket(s)",
  lastVisit: "dernier passage {date}",
  products: "Produits",
  rename: "Renommer",
  save: "Enregistrer",
  cancel: "Annuler",
} as const satisfies StoresTexts;

export const stats = {
  title: "Courses",
  byMonth: "Par mois",
  byStore: "Par magasin",
  topProducts: "Ce qui coûte le plus",
  priceRises: "Plus fortes hausses",
  noRises: "Aucune hausse de prix repérée.",
  receiptCount: "{n} ticket(s)",
  atStore: "chez {store}",
  byAisle: "Par rayon",
  noAisle: "Sans rayon",
} as const satisfies StatsTexts;
