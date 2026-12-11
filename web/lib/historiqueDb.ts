// lib/historiqueDb.ts — HIST-01 : accès Cloud Firestore pour l'historique des repas cuisinés.
//
// ⚠️ Module ORDINAIRE, jamais "use server" : appelé uniquement par des Server Actions ou des
// Server Components déjà sous middleware.

import {
  determinerBatchAvecHistorique,
  listerHistorique,
  terminerBatchAvecHistorique,
} from "@/lib/db/historiqueRepo";
import { listerRecettesParIds } from "@/lib/db/recettesRepo";
import type { LigneHistorique } from "@/lib/historique";
import type { StatutBatch } from "@/lib/db/types";

/** Toutes les lignes, de la plus récente à la plus ancienne. */
export async function lireHistorique(): Promise<LigneHistorique[]> {
  const docs = await listerHistorique();
  return docs.map((d) => ({
    id: d.id,
    batchId: d.batchId,
    recipeId: d.recipeId,
    titre: d.titre,
    sourceUrl: d.sourceUrl,
    nomBatch: d.nomBatch,
    portions: d.portions,
    cuisineLe: new Date(d.cuisineLe),
  }));
}

/** Change le statut d'un batch et met à jour l'historique atomiquement dans le même lot Firestore. */
export async function changerStatutBatchAvecHistorique(
  batchId: number,
  status: StatutBatch,
): Promise<void> {
  if (status !== "termine") {
    await determinerBatchAvecHistorique(batchId, status);
    return;
  }
  const { lireBatchParId } = await import("@/lib/db/batchsRepo");
  const batch = await lireBatchParId(batchId);
  if (!batch) return;
  const recettes = await listerRecettesParIds(batch.recipes.map((r) => r.recipeId));
  const titres = new Map(recettes.map((r) => [r.id, { title: r.title, sourceUrl: r.sourceUrl }]));
  await terminerBatchAvecHistorique(batchId, titres);
}
