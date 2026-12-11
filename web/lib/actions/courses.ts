"use server";

// lib/actions/courses.ts — liste d'épicerie d'un batch : cocher, ajouter, modifier, retirer, exporter.
//
// Server Actions : chaque export est un point d'entrée appelable depuis le navigateur, et
// revérifie donc la session EN TÊTE (défense en profondeur : le middleware garde déjà).
// Jamais de fonction `*Interne` ici (faille M2) : elles vivent dans lib/actionsInternes/.
// Chaque échec est retourné comme message honnête, jamais avalé.

import { revalidatePath } from "next/cache";
import {
  ajouterArticleBatch,
  definirGoogleTaskListIdBatch,
  lireBatchParId,
  modifierArticleBatch,
  supprimerArticleBatch,
} from "@/lib/db/batchsRepo";
import { shoppingTitles } from "@/lib/aggregate";
import { upsertTaskList } from "@/lib/googleTasks";
import { cocherArticleInterne } from "@/lib/actionsInternes/courses";
import { fail, type ActionResult } from "@/lib/actionsInternes/commun";
import { requireSession } from "@/lib/actionsInternes/session";

/** Point d'entrée UTILISATEUR : session d'abord, puis le travail. */
export async function toggleShoppingItem(itemId: number, checked: boolean): Promise<ActionResult> {
  try {
    await requireSession();
    return await cocherArticleInterne(itemId, checked);
  } catch (err) {
    return fail(err);
  }
}

type ShoppingUnit = "g" | "ml" | "unite" | null;

interface ShoppingItemInput {
  name: string;
  qty: number | null;
  unit: ShoppingUnit;
  estCost: number | null;
}

/** Nettoie une saisie d'article : nom trimé, canonical dérivé, cohérence qty/unit, coût borné. */
function cleanShoppingInput(input: ShoppingItemInput): {
  name: string;
  canonical: string;
  qty: number | null;
  unit: ShoppingUnit;
  estCost: number | null;
} | null {
  const name = input.name.trim();
  if (!name) return null;
  const qty = input.qty !== null && Number.isFinite(input.qty) && input.qty > 0 ? input.qty : null;
  const estCost =
    input.estCost !== null && Number.isFinite(input.estCost) && input.estCost >= 0
      ? Math.round(input.estCost * 100) / 100
      : null;
  return { name, canonical: name.toLowerCase(), qty, unit: qty === null ? null : input.unit, estCost };
}

/** Ajoute un article MANUEL (hors recettes) à la liste d'un batch. */
export async function addShoppingItem(
  batchId: number,
  input: ShoppingItemInput,
): Promise<ActionResult> {
  try {
    await requireSession();
    const clean = cleanShoppingInput(input);
    if (!clean) return { ok: false, error: "Donne un nom à l'article." };
    await ajouterArticleBatch(batchId, clean);
    revalidatePath(`/courses/${batchId}`);
    revalidatePath(`/batchs/${batchId}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Modifie un article de la liste (nom, quantité, unité, coût). */
export async function updateShoppingItem(
  itemId: number,
  input: ShoppingItemInput,
): Promise<ActionResult> {
  try {
    await requireSession();
    const clean = cleanShoppingInput(input);
    if (!clean) return { ok: false, error: "Donne un nom à l'article." };
    await modifierArticleBatch(itemId, clean);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Retire un article de la liste. */
export async function deleteShoppingItem(itemId: number): Promise<ActionResult> {
  try {
    await requireSession();
    await supprimerArticleBatch(itemId);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function exportBatchToTasks(
  batchId: number,
): Promise<ActionResult & { count?: number; updated?: boolean }> {
  try {
    await requireSession();
    const batch = await lireBatchParId(batchId);
    if (!batch) return { ok: false, error: "Batch introuvable." };

    const titles = shoppingTitles(batch.shoppingItems);
    if (titles.length === 0) return { ok: false, error: "Liste vide — rien à exporter." };

    const res = await upsertTaskList(`Épicerie — ${batch.name}`, titles, batch.googleTaskListId);
    if (!res.ok) return { ok: false, error: res.error ?? "Export impossible." };
    if (res.listId && res.listId !== batch.googleTaskListId) {
      await definirGoogleTaskListIdBatch(batchId, res.listId);
    }
    return { ok: true, count: res.created, updated: batch.googleTaskListId === res.listId };
  } catch (err) {
    return fail(err);
  }
}
