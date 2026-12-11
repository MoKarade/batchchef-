// lib/actionsInternes/batch.ts — création d'un batch (travail, sans contrôle d'accès).
//
// Module ORDINAIRE (pas de "use server") : une fonction de travail exportée d'un fichier
// "use server" deviendrait une Server Action appelable depuis le navigateur SANS session
// (faille M2). Deux appelants autorisés, chacun avec SA preuve : la Server Action (session)
// et la route MCP (jeton `MCP_TOKEN`).

import { revalidatePath } from "next/cache";
import { creerBatchDoc, mettreAJourCoutsBatch } from "@/lib/db/batchsRepo";
import { listerRecettesParIds } from "@/lib/db/recettesRepo";
import { aggregateShoppingList, fillMissingCosts } from "@/lib/aggregate";
import { ecarterIngredientsDeFond } from "@/lib/ingredientsDeFond";
import { estimateShoppingCosts } from "@/lib/llm";
import { fail, type ActionResult } from "./commun";

export async function creerBatchInterne(input: {
  name: string;
  selections: Array<{ recipeId: number; portions: number }>;
}): Promise<(ActionResult & { id?: number; estimationError?: string })> {
  try {
    const name = input.name.trim();
    const selections = input.selections.filter((s) => s.portions >= 1);
    if (!name) return { ok: false, error: "Donne un nom au batch." };
    if (selections.length === 0) return { ok: false, error: "Choisis au moins une recette." };

    const ids = selections.map((s) => s.recipeId);
    const uniques = [...new Set(ids)];
    const recipeRows = await listerRecettesParIds(uniques);
    if (recipeRows.length !== uniques.length) {
      return { ok: false, error: "Recette introuvable dans la sélection." };
    }

    const agregeComplet = aggregateShoppingList(
      selections.map((sel) => {
        const recipe = recipeRows.find((r) => r.id === sel.recipeId)!;
        return {
          servings: recipe.servings,
          portions: sel.portions,
          ingredients: recipe.ingredients.map((i) => ({
            name: i.name,
            canonical: i.canonical,
            qty: i.qty,
            unit: i.unit,
          })),
        };
      }),
    );

    const { aAcheter: aggregated } = ecarterIngredientsDeFond(agregeComplet);

    const batch = await creerBatchDoc({
      name,
      selections,
      items: aggregated.map((item) => ({
        name: item.name,
        canonical: item.canonical,
        qty: item.qty,
        unit: item.unit,
      })),
    });

    let estimationError: string | undefined;
    let llmCosts: Array<number | null> = new Array(aggregated.length).fill(null);
    try {
      llmCosts = await estimateShoppingCosts(aggregated);
    } catch (err) {
      estimationError = err instanceof Error ? err.message : String(err);
    }
    const costs = fillMissingCosts(aggregated, llmCosts);
    await mettreAJourCoutsBatch(batch.id, costs);

    revalidatePath("/batchs");
    return { ok: true, id: batch.id, estimationError };
  } catch (err) {
    return fail(err);
  }
}
