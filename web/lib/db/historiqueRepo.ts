// lib/db/historiqueRepo.ts — accès Cloud Firestore pour l'historique des repas cuisinés (`meal_history`).

import { getFirestoreDb, prochainsIds } from "./firestore";
import type { BatchDoc, MealHistoryDoc, StatutBatch } from "./types";

const COLLECTION = "meal_history";

export async function listerHistorique(): Promise<MealHistoryDoc[]> {
  const snap = await getFirestoreDb().collection(COLLECTION).get();
  const liste = snap.docs.map((d) => d.data() as MealHistoryDoc);
  return liste.sort((a, b) => b.cuisineLe.localeCompare(a.cuisineLe) || a.id - b.id);
}

/**
 * Passe le batch à « terminé » et crée une entrée d'historique par recette du batch dans la
 * MÊME transaction/batch d'écriture. Idempotent sur `batchRecipeId`.
 */
export async function terminerBatchAvecHistorique(
  batchId: number,
  titresParRecetteId: ReadonlyMap<number, { title: string; sourceUrl: string | null }>,
): Promise<void> {
  const db = getFirestoreDb();
  const batchRef = db.collection("batches").doc(String(batchId));
  const batchSnap = await batchRef.get();
  if (!batchSnap.exists) return;
  const batch = batchSnap.data() as BatchDoc;

  const dejaSnap = await db.collection(COLLECTION).where("batchId", "==", batchId).get();
  const dejaBatchRecipeIds = new Set(
    dejaSnap.docs
      .map((d) => (d.data() as MealHistoryDoc).batchRecipeId)
      .filter((id): id is number => id !== null),
  );

  const aCreer = batch.recipes.filter((r) => !dejaBatchRecipeIds.has(r.id));
  const nouveauxIds = await prochainsIds("meal_history", aCreer.length);
  const now = new Date().toISOString();

  const wb = db.batch();
  wb.update(batchRef, { status: "termine" satisfies StatutBatch });
  for (let i = 0; i < aCreer.length; i++) {
    const br = aCreer[i]!;
    const infos = titresParRecetteId.get(br.recipeId);
    if (!infos) continue;
    const histId = nouveauxIds[i]!;
    const entree: MealHistoryDoc = {
      id: histId,
      batchRecipeId: br.id,
      batchId: batch.id,
      recipeId: br.recipeId,
      titre: infos.title,
      sourceUrl: infos.sourceUrl,
      nomBatch: batch.name,
      portions: br.portions,
      cuisineLe: now,
    };
    wb.set(db.collection(COLLECTION).doc(String(histId)), entree);
  }
  await wb.commit();
}

/**
 * Retire le statut « terminé » d'un batch et efface ses entrées d'historique dans le MÊME
 * lot d'écriture.
 */
export async function determinerBatchAvecHistorique(
  batchId: number,
  statut: Exclude<StatutBatch, "termine">,
): Promise<void> {
  const db = getFirestoreDb();
  const batchRef = db.collection("batches").doc(String(batchId));
  const dejaSnap = await db.collection(COLLECTION).where("batchId", "==", batchId).get();

  const wb = db.batch();
  wb.update(batchRef, { status: statut });
  for (const d of dejaSnap.docs) wb.delete(d.ref);
  await wb.commit();
}
