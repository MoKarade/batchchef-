// lib/db/types.ts — types des documents stockés dans Cloud Firestore (mode Native / Enterprise).
//
// Tous les documents conservent des `id` numériques pour compatibilité avec les routes,
// les liens (`/recettes/[id]`, `/catalogue/[id]`, `/batchs/[id]`, `/courses/[id]`),
// l'assistant LIA et le serveur MCP.

import type { TypePlat } from "@/lib/typePlat";

export type UniteMesure = "g" | "ml" | "unite" | null;

export type StatutBatch = "planifie" | "courses" | "cuisine" | "termine";

export interface IngredientRecetteDoc {
  id: number;
  recipeId: number;
  name: string;
  canonical: string;
  qty: number | null;
  unit: UniteMesure;
  note: string | null;
  nomRecherche: string;
}

export interface RecipeDoc {
  id: number;
  title: string;
  sourceUrl: string | null;
  origine: string | null;
  imageUrl: string | null;
  servings: number;
  instructions: string | null;
  createdAt: string;
  prepMinutes: number | null;
  cuissonMinutes: number | null;
  difficulteEstimee: number | null;
  titreRecherche: string;
  ingredients: IngredientRecetteDoc[];
}

export interface CatalogIngredientItem {
  id: number;
  catalogRecipeId: number;
  name: string;
  canonical: string;
  qty: number | null;
  unit: UniteMesure;
  note: string | null;
  nomRecherche: string;
}

export interface CatalogRecipeDoc {
  id: number;
  title: string;
  sourceUrl: string | null;
  imageUrl: string | null;
  servings: number;
  instructions: string | null;
  prepMinutes: number | null;
  cuissonMinutes: number | null;
  typeEstime: TypePlat | null;
  difficulteEstimee: number | null;
  titreRecherche: string;
  ingredients: CatalogIngredientItem[];
}

export interface CatalogIndexIngredient {
  name: string;
  canonical: string;
  nomRecherche: string;
}

export interface CatalogIndexEntry {
  id: number;
  title: string;
  titreRecherche: string;
  sourceUrl: string | null;
  imageUrl: string | null;
  prepMinutes: number | null;
  cuissonMinutes: number | null;
  typeEstime: TypePlat | null;
  difficulteEstimee: number | null;
  ingredients: CatalogIndexIngredient[];
}

export interface TypeCorrectionDoc {
  sourceUrl: string;
  type: TypePlat | null;
  createdAt: string;
}

export interface BatchRecipeItem {
  id: number;
  batchId: number;
  recipeId: number;
  portions: number;
}

export interface ShoppingItemDoc {
  id: number;
  batchId: number;
  name: string;
  canonical: string;
  qty: number | null;
  unit: UniteMesure;
  estCost: number | null;
  checked: boolean;
  checkedAt: string | null;
}

export interface BatchDoc {
  id: number;
  name: string;
  status: StatutBatch;
  createdAt: string;
  googleTaskListId: string | null;
  recipes: BatchRecipeItem[];
  shoppingItems: ShoppingItemDoc[];
  /** Index pour requêtes Firestore `array-contains` sans lecture complète. */
  recipeIds: number[];
  itemIds: number[];
}

export interface WeekPickItem {
  catalogRecipeId: number;
  position: number;
  createdAt: string;
}

export interface WeekPicksDoc {
  semaine: string;
  picks: WeekPickItem[];
  updatedAt: string;
}

export interface WeekEstimationDoc {
  semaine: string;
  signature: string;
  prixCents: number;
  methode: string;
  calculeLe: string;
}

export interface MealHistoryDoc {
  id: number;
  batchRecipeId: number | null;
  batchId: number | null;
  recipeId: number | null;
  titre: string;
  sourceUrl: string | null;
  nomBatch: string;
  portions: number;
  cuisineLe: string;
}

export interface LlmUsageDoc {
  id: number;
  at: string;
  action: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}
