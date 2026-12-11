// lib/db/batchsRepo.ts — accès Cloud Firestore pour les batchs et leurs listes d'épicerie.

import { getFirestoreDb, prochainId, prochainsIds } from "./firestore";
import type { BatchDoc, BatchRecipeItem, ShoppingItemDoc, StatutBatch, UniteMesure } from "./types";

const COLLECTION = "batches";

export interface ShoppingItemInput {
  name: string;
  canonical: string;
  qty: number | null;
  unit: UniteMesure;
  estCost?: number | null;
}

export async function listerBatchs(): Promise<BatchDoc[]> {
  const snap = await getFirestoreDb().collection(COLLECTION).get();
  const liste = snap.docs.map((d) => d.data() as BatchDoc);
  return liste.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
}

export async function lireBatchParId(batchId: number): Promise<BatchDoc | null> {
  const snap = await getFirestoreDb().collection(COLLECTION).doc(String(batchId)).get();
  return snap.exists ? (snap.data() as BatchDoc) : null;
}

export async function creerBatchDoc(input: {
  name: string;
  selections: ReadonlyArray<{ recipeId: number; portions: number }>;
  items: readonly ShoppingItemInput[];
}): Promise<BatchDoc> {
  const batchId = await prochainId("batches");
  const batchRecipeIds = await prochainsIds("batch_recipes", input.selections.length);
  const shoppingItemIds = await prochainsIds("shopping_items", input.items.length);

  const recipes: BatchRecipeItem[] = input.selections.map((sel, idx) => ({
    id: batchRecipeIds[idx]!,
    batchId,
    recipeId: sel.recipeId,
    portions: sel.portions,
  }));

  const shoppingItems: ShoppingItemDoc[] = input.items.map((item, idx) => ({
    id: shoppingItemIds[idx]!,
    batchId,
    name: item.name,
    canonical: item.canonical,
    qty: item.qty,
    unit: item.unit,
    estCost: item.estCost ?? null,
    checked: false,
    checkedAt: null,
  }));

  const doc: BatchDoc = {
    id: batchId,
    name: input.name,
    status: "planifie",
    createdAt: new Date().toISOString(),
    googleTaskListId: null,
    recipes,
    shoppingItems,
    recipeIds: [...new Set(recipes.map((r) => r.recipeId))],
    itemIds: shoppingItems.map((i) => i.id),
  };

  await getFirestoreDb().collection(COLLECTION).doc(String(batchId)).set(doc);
  return doc;
}

export async function mettreAJourCoutsBatch(batchId: number, couts: readonly number[]): Promise<void> {
  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(batchId));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const batch = snap.data() as BatchDoc;
    const shoppingItems = batch.shoppingItems.map((item, idx) => ({
      ...item,
      estCost: couts[idx] ?? item.estCost,
    }));
    tx.update(ref, { shoppingItems });
  });
}

export async function definirGoogleTaskListIdBatch(batchId: number, googleTaskListId: string): Promise<void> {
  await getFirestoreDb().collection(COLLECTION).doc(String(batchId)).update({ googleTaskListId });
}

export async function supprimerBatchDoc(batchId: number): Promise<void> {
  const db = getFirestoreDb();
  const histSnap = await db.collection("meal_history").where("batchId", "==", batchId).get();
  const wb = db.batch();
  wb.delete(db.collection(COLLECTION).doc(String(batchId)));
  for (const d of histSnap.docs) {
    wb.update(d.ref, { batchId: null, batchRecipeId: null });
  }
  await wb.commit();
}

export async function listerRecipeIdsEnBatch(): Promise<number[]> {
  const snap = await getFirestoreDb().collection(COLLECTION).select("recipeIds").get();
  const ids = new Set<number>();
  for (const d of snap.docs) {
    const list = (d.data()?.recipeIds ?? []) as number[];
    for (const id of list) ids.add(id);
  }
  return [...ids];
}

export async function trouverBatchParArticleId(itemId: number): Promise<BatchDoc | null> {
  const snap = await getFirestoreDb()
    .collection(COLLECTION)
    .where("itemIds", "array-contains", itemId)
    .limit(1)
    .get();
  return snap.empty ? null : (snap.docs[0]!.data() as BatchDoc);
}

export interface ResultatCochage {
  batchId: number;
  batchName: string;
  totalItems: number;
  allChecked: boolean;
}

export async function cocherArticleBatch(
  itemId: number,
  checked: boolean,
): Promise<ResultatCochage | null> {
  const trouve = await trouverBatchParArticleId(itemId);
  if (!trouve) return null;

  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(trouve.id));
  const now = new Date().toISOString();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const batch = snap.data() as BatchDoc;
    let vu = false;
    const shoppingItems = batch.shoppingItems.map((item) => {
      if (item.id !== itemId) return item;
      vu = true;
      return { ...item, checked, checkedAt: checked ? now : null };
    });
    if (!vu) return null;
    tx.update(ref, { shoppingItems });
    return {
      batchId: batch.id,
      batchName: batch.name,
      totalItems: shoppingItems.length,
      allChecked: shoppingItems.length > 0 && shoppingItems.every((i) => i.checked),
    };
  });
}

export async function ajouterArticleBatch(
  batchId: number,
  input: { name: string; canonical: string; qty: number | null; unit: UniteMesure; estCost: number | null },
): Promise<ShoppingItemDoc | null> {
  const itemId = await prochainId("shopping_items");
  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(batchId));

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const batch = snap.data() as BatchDoc;
    const nouveau: ShoppingItemDoc = {
      id: itemId,
      batchId,
      name: input.name,
      canonical: input.canonical,
      qty: input.qty,
      unit: input.unit,
      estCost: input.estCost,
      checked: false,
      checkedAt: null,
    };
    const shoppingItems = [...batch.shoppingItems, nouveau];
    const itemIds = [...batch.itemIds, itemId];
    tx.update(ref, { shoppingItems, itemIds });
    return nouveau;
  });
}

export async function modifierArticleBatch(
  itemId: number,
  patch: { name: string; canonical: string; qty: number | null; unit: UniteMesure; estCost: number | null },
): Promise<boolean> {
  const trouve = await trouverBatchParArticleId(itemId);
  if (!trouve) return false;

  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(trouve.id));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const batch = snap.data() as BatchDoc;
    let trouveItem = false;
    const shoppingItems = batch.shoppingItems.map((item) => {
      if (item.id !== itemId) return item;
      trouveItem = true;
      return { ...item, ...patch };
    });
    if (!trouveItem) return false;
    tx.update(ref, { shoppingItems });
    return true;
  });
}

export async function supprimerArticleBatch(itemId: number): Promise<boolean> {
  const trouve = await trouverBatchParArticleId(itemId);
  if (!trouve) return false;

  const db = getFirestoreDb();
  const ref = db.collection(COLLECTION).doc(String(trouve.id));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const batch = snap.data() as BatchDoc;
    const shoppingItems = batch.shoppingItems.filter((item) => item.id !== itemId);
    if (shoppingItems.length === batch.shoppingItems.length) return false;
    const itemIds = shoppingItems.map((i) => i.id);
    tx.update(ref, { shoppingItems, itemIds });
    return true;
  });
}

export function resumeStatsBatchs(batchs: readonly BatchDoc[]): {
  totalBatches: number;
  activeBatches: number;
  batchesLastMonth: number;
  toBuy: number;
  budgetRemaining: number;
  activeBatchId: number | null;
  activeBatchName: string | null;
  lastActivityAt: string | null;
} {
  const actifs = new Set<StatutBatch>(["planifie", "courses", "cuisine"]);
  const ilYa30J = Date.now() - 30 * 86_400_000;
  let activeBatches = 0;
  let batchesLastMonth = 0;
  let toBuy = 0;
  let budgetRemaining = 0;
  let activeBatchId: number | null = null;
  let activeBatchName: string | null = null;
  let lastActivityMs = 0;

  for (const b of batchs) {
    const cMs = Date.parse(b.createdAt);
    if (Number.isFinite(cMs)) {
      if (cMs >= ilYa30J) batchesLastMonth += 1;
      if (cMs > lastActivityMs) lastActivityMs = cMs;
    }
    if (actifs.has(b.status)) {
      activeBatches += 1;
      if (activeBatchId === null) {
        activeBatchId = b.id;
        activeBatchName = b.name;
      }
      for (const item of b.shoppingItems) {
        if (!item.checked) {
          toBuy += 1;
          budgetRemaining += item.estCost ?? 0;
        }
      }
    }
    for (const item of b.shoppingItems) {
      if (item.checkedAt) {
        const chMs = Date.parse(item.checkedAt);
        if (Number.isFinite(chMs) && chMs > lastActivityMs) lastActivityMs = chMs;
      }
    }
  }

  return {
    totalBatches: batchs.length,
    activeBatches,
    batchesLastMonth,
    toBuy,
    budgetRemaining: Math.round(budgetRemaining * 100) / 100,
    activeBatchId,
    activeBatchName,
    lastActivityAt: lastActivityMs > 0 ? new Date(lastActivityMs).toISOString() : null,
  };
}
