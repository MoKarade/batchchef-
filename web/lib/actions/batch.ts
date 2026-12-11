"use server";

// lib/actions/batch.ts — création, statut et suppression d'un batch.
//
// Server Actions : chaque export est un point d'entrée appelable depuis le navigateur, et
// revérifie donc la session EN TÊTE (défense en profondeur : le middleware garde déjà).
// Jamais de fonction `*Interne` ici (faille M2) : elles vivent dans lib/actionsInternes/.
// Chaque échec est retourné comme message honnête, jamais avalé.

import { revalidatePath } from "next/cache";
import { supprimerBatchDoc } from "@/lib/db/batchsRepo";
import { creerBatchInterne } from "@/lib/actionsInternes/batch";
import { changerStatutBatchAvecHistorique } from "@/lib/historiqueDb";
import { fail, type ActionResult } from "@/lib/actionsInternes/commun";
import { requireSession } from "@/lib/actionsInternes/session";

export async function createBatch(input: {
  name: string;
  selections: Array<{ recipeId: number; portions: number }>;
}): Promise<(ActionResult & { id?: number; estimationError?: string })> {
  try {
    await requireSession();
    return await creerBatchInterne(input);
  } catch (err) {
    return fail(err);
  }
}

export async function setBatchStatus(
  batchId: number,
  status: "planifie" | "courses" | "cuisine" | "termine",
): Promise<ActionResult> {
  try {
    await requireSession();
    await changerStatutBatchAvecHistorique(batchId, status);
    revalidatePath("/historique");
    revalidatePath("/batchs");
    revalidatePath(`/batchs/${batchId}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteBatch(batchId: number): Promise<ActionResult> {
  try {
    await requireSession();
    await supprimerBatchDoc(batchId);
    revalidatePath("/batchs");
    revalidatePath("/historique");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
