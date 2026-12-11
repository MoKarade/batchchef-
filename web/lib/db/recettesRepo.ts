// lib/db/recettesRepo.ts — accès Cloud Firestore pour la bibliothèque perso (`recipes`).

import { normaliserPourRecherche } from "@/lib/rechercheNormalisee";
import { getFirestoreDb, prochainId, prochainsIds } from "./firestore";
import type { IngredientRecetteDoc, RecipeDoc, UniteMesure } from "./types";

const COLLECTION = "recipes";

export class RecetteUtiliseeError extends Error {
  readonly code = "RECETTE_UTILISEE";
  constructor() {
    super("Suppression impossible : la recette est utilisée par un batch.");
  }
}

export interface IngredientSaisie {
  name: string;
  canonical: string;
  qty: number | null;
  unit: UniteMesure;
  note: string | null;
}

export interface CreerRecetteInput {
  title: string;
  sourceUrl?: string | null;
  origine?: string | null;
  imageUrl?: string | null;
  servings: number;
  instructions?: string | null;
  prepMinutes?: number | null;
  cuissonMinutes?: number | null;
  difficulteEstimee?: number | null;
  ingredients: readonly IngredientSaisie[];
}

function trierParDateDesc(liste: RecipeDoc[]): RecipeDoc[] {
  return liste.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
}

function construireIngredients(
  recipeId: number,
  ids: readonly number[],
  items: readonly IngredientSaisie[],
): IngredientRecetteDoc[] {
  return items.map((item, idx) => ({
    id: ids[idx]!,
    recipeId,
    name: item.name,
    canonical: item.canonical,
    qty: item.qty,
    unit: item.unit,
    note: item.note,
    nomRecherche: normaliserPourRecherche(item.name),
  }));
}

export async function listerRecettes(): Promise<RecipeDoc[]> {
  const snap = await getFirestoreDb().collection(COLLECTION).get();
  return trierParDateDesc(snap.docs.map((d) => d.data() as RecipeDoc));
}

export async function compterRecettes(): Promise<number> {
  const snap = await getFirestoreDb().collection(COLLECTION).count().get();
  return snap.data().count;
}

export async function lireRecetteParId(id: number): Promise<RecipeDoc | null> {
  const snap = await getFirestoreDb().collection(COLLECTION).doc(String(id)).get();
  return snap.exists ? (snap.data() as RecipeDoc) : null;
}

export async function listerRecettesParIds(ids: readonly number[]): Promise<RecipeDoc[]> {
  const uniques = [...new Set(ids)];
  if (uniques.length === 0) return [];
  const db = getFirestoreDb();
  const refs = uniques.map((id) => db.collection(COLLECTION).doc(String(id)));
  const docs = await db.getAll(...refs);
  return docs.filter((d) => d.exists).map((d) => d.data() as RecipeDoc);
}

export async function listerRecettesParSourceUrls(urls: readonly string[]): Promise<RecipeDoc[]> {
  const uniques = [...new Set(urls.filter(Boolean))];
  if (uniques.length === 0) return [];
  const db = getFirestoreDb();
  const out: RecipeDoc[] = [];
  for (let i = 0; i < uniques.length; i += 30) {
    const lot = uniques.slice(i, i + 30);
    const snap = await db.collection(COLLECTION).where("sourceUrl", "in", lot).get();
    for (const d of snap.docs) out.push(d.data() as RecipeDoc);
  }
  return out;
}

export async function listerToutesSourceUrlsRecettes(): Promise<string[]> {
  const snap = await getFirestoreDb().collection(COLLECTION).select("sourceUrl").get();
  return snap.docs
    .map((d) => d.data()?.sourceUrl as string | null | undefined)
    .filter((u): u is string => typeof u === "string" && u.length > 0);
}

export async function listerRecettesApercu(limite = 4): Promise<RecipeDoc[]> {
  const borne = Math.max(1, Math.min(20, Math.floor(limite)));
  const snap = await getFirestoreDb()
    .collection(COLLECTION)
    .orderBy("createdAt", "desc")
    .limit(borne)
    .get();
  return snap.docs.map((d) => d.data() as RecipeDoc);
}

export async function chercherRecettesPerso(opts: {
  texte?: string;
  ingredients?: readonly string[];
  limite?: number;
}): Promise<RecipeDoc[]> {
  const texteNorm = opts.texte ? normaliserPourRecherche(opts.texte) : "";
  const ingNorms = (opts.ingredients ?? []).map((i) => normaliserPourRecherche(i)).filter(Boolean);
  if (!texteNorm && ingNorms.length === 0) return [];

  const toutes = await listerRecettes();
  const limite = opts.limite ?? 25;
  const correspondances: RecipeDoc[] = [];
  for (const r of toutes) {
    const okTitre = !texteNorm || r.titreRecherche.includes(texteNorm);
    const okIngs =
      ingNorms.length === 0 ||
      ingNorms.some((ing) =>
        r.ingredients.some((ri) => ri.nomRecherche.includes(ing) || ri.canonical.includes(ing)),
      );
    if (okTitre && okIngs) {
      correspondances.push(r);
      if (correspondances.length >= limite) break;
    }
  }
  return correspondances;
}

export async function creerRecette(input: CreerRecetteInput): Promise<RecipeDoc> {
  const recipeId = await prochainId("recipes");
  const ingIds = await prochainsIds("recipe_ingredients", input.ingredients.length);
  const doc: RecipeDoc = {
    id: recipeId,
    title: input.title,
    sourceUrl: input.sourceUrl ?? null,
    origine: input.origine ?? null,
    imageUrl: input.imageUrl ?? null,
    servings: input.servings,
    instructions: input.instructions ?? null,
    createdAt: new Date().toISOString(),
    prepMinutes: input.prepMinutes ?? null,
    cuissonMinutes: input.cuissonMinutes ?? null,
    difficulteEstimee: input.difficulteEstimee ?? null,
    titreRecherche: normaliserPourRecherche(input.title),
    ingredients: construireIngredients(recipeId, ingIds, input.ingredients),
  };
  await getFirestoreDb().collection(COLLECTION).doc(String(recipeId)).set(doc);
  return doc;
}

export async function creerRecettesEnLot(inputs: readonly CreerRecetteInput[]): Promise<RecipeDoc[]> {
  if (inputs.length === 0) return [];
  const totalIngs = inputs.reduce((s, r) => s + r.ingredients.length, 0);
  const recipeIds = await prochainsIds("recipes", inputs.length);
  const ingIds = await prochainsIds("recipe_ingredients", totalIngs);
  const db = getFirestoreDb();

  const docs: RecipeDoc[] = [];
  let ingCursor = 0;
  const now = new Date().toISOString();
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    const recipeId = recipeIds[i]!;
    const sliceIds = ingIds.slice(ingCursor, ingCursor + input.ingredients.length);
    ingCursor += input.ingredients.length;
    docs.push({
      id: recipeId,
      title: input.title,
      sourceUrl: input.sourceUrl ?? null,
      origine: input.origine ?? null,
      imageUrl: input.imageUrl ?? null,
      servings: input.servings,
      instructions: input.instructions ?? null,
      createdAt: now,
      prepMinutes: input.prepMinutes ?? null,
      cuissonMinutes: input.cuissonMinutes ?? null,
      difficulteEstimee: input.difficulteEstimee ?? null,
      titreRecherche: normaliserPourRecherche(input.title),
      ingredients: construireIngredients(recipeId, sliceIds, input.ingredients),
    });
  }

  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    for (const doc of docs.slice(i, i + 400)) {
      batch.set(db.collection(COLLECTION).doc(String(doc.id)), doc);
    }
    await batch.commit();
  }
  return docs;
}

export async function mettreAJourRecette(
  recipeId: number,
  input: { servings: number; ingredients: readonly IngredientSaisie[] },
): Promise<boolean> {
  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(recipeId));
  const ingIds = await prochainsIds("recipe_ingredients", input.ingredients.length);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    tx.update(ref, {
      servings: input.servings,
      ingredients: construireIngredients(recipeId, ingIds, input.ingredients),
    });
    return true;
  });
}

export async function supprimerRecette(recipeId: number): Promise<void> {
  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(recipeId));
  const utilisation = await db
    .collection("batches")
    .where("recipeIds", "array-contains", recipeId)
    .limit(1)
    .get();
  if (!utilisation.empty) {
    throw new RecetteUtiliseeError();
  }
  const histSnap = await db.collection("meal_history").where("recipeId", "==", recipeId).get();
  const wb = db.batch();
  wb.delete(ref);
  for (const d of histSnap.docs) {
    wb.update(d.ref, { recipeId: null });
  }
  await wb.commit();
}
