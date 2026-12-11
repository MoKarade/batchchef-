// lib/db/semaineRepo.ts — accès Cloud Firestore pour la proposition de la semaine et son estimation.

import { getFirestoreDb } from "./firestore";
import type { WeekEstimationDoc, WeekPickItem, WeekPicksDoc } from "./types";

const COLL_PICKS = "week_picks";
const COLL_ESTIMATIONS = "week_estimations";

export async function lirePicksSemaine(semaine: string): Promise<WeekPickItem[]> {
  const snap = await getFirestoreDb().collection(COLL_PICKS).doc(semaine).get();
  if (!snap.exists) return [];
  const data = snap.data() as WeekPicksDoc;
  return [...(data.picks ?? [])].sort((a, b) => a.position - b.position);
}

/**
 * Enregistre la proposition de la semaine si elle n'existe pas encore, et retire les
 * semaines passées dans la même transaction. Retourne `false` si un autre onglet vient
 * déjà de la créer.
 */
export async function creerPicksSemaineSiAbsente(
  semaine: string,
  picks: readonly WeekPickItem[],
): Promise<boolean> {
  const db = getFirestoreDb();
  const existants = await db.collection(COLL_PICKS).get();
  const autresRefs = existants.docs.filter((d) => d.id !== semaine).map((d) => d.ref);
  const cibleRef = db.collection(COLL_PICKS).doc(semaine);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(cibleRef);
    const deja = snap.exists ? ((snap.data() as WeekPicksDoc).picks ?? []) : [];
    if (deja.length > 0) return false;
    for (const ref of autresRefs) tx.delete(ref);
    const doc: WeekPicksDoc = {
      semaine,
      picks: [...picks].sort((a, b) => a.position - b.position),
      updatedAt: new Date().toISOString(),
    };
    tx.set(cibleRef, doc);
    return true;
  });
}

export async function remplacerTousLesPicksSemaine(
  semaine: string,
  picks: readonly WeekPickItem[],
): Promise<void> {
  const db = getFirestoreDb();
  const cibleRef = db.collection(COLL_PICKS).doc(semaine);
  const doc: WeekPicksDoc = {
    semaine,
    picks: [...picks].sort((a, b) => a.position - b.position),
    updatedAt: new Date().toISOString(),
  };
  await db.runTransaction(async (tx) => {
    tx.set(cibleRef, doc);
  });
}

export async function definirPickSemaine(
  semaine: string,
  position: number,
  catalogRecipeId: number,
): Promise<void> {
  const db = getFirestoreDb();
  const ref = db.collection(COLL_PICKS).doc(semaine);
  const now = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existants = snap.exists ? ((snap.data() as WeekPicksDoc).picks ?? []) : [];
    const filtres = existants.filter((p) => p.position !== position);
    filtres.push({ catalogRecipeId, position, createdAt: now });
    filtres.sort((a, b) => a.position - b.position);
    tx.set(ref, { semaine, picks: filtres, updatedAt: now } satisfies WeekPicksDoc);
  });
}

export async function lireEstimationSemaine(semaine: string): Promise<WeekEstimationDoc | null> {
  const snap = await getFirestoreDb().collection(COLL_ESTIMATIONS).doc(semaine).get();
  return snap.exists ? (snap.data() as WeekEstimationDoc) : null;
}

export async function enregistrerEstimationSemaine(doc: WeekEstimationDoc): Promise<void> {
  await getFirestoreDb().collection(COLL_ESTIMATIONS).doc(doc.semaine).set(doc);
}
