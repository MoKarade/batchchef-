"use server";

// lib/actions/recettes.ts — correction et suppression d'une recette de la bibliothèque.
//
// Server Actions : chaque export est un point d'entrée appelable depuis le navigateur, et
// revérifie donc la session EN TÊTE (défense en profondeur : le middleware garde déjà).
// Jamais de fonction `*Interne` ici (faille M2) : elles vivent dans lib/actionsInternes/.
// Chaque échec est retourné comme message honnête, jamais avalé.

import { revalidatePath } from "next/cache";
import { mettreAJourRecette, supprimerRecette } from "@/lib/db/recettesRepo";
import { clampServings, prepareIngredientRows, type EditableIngredient } from "@/lib/recipeEdit";
import { fail, isForeignKeyViolation, type ActionResult } from "@/lib/actionsInternes/commun";
import { requireSession } from "@/lib/actionsInternes/session";

export async function updateRecipe(input: {
  recipeId: number;
  servings: number;
  ingredients: EditableIngredient[];
}): Promise<ActionResult> {
  try {
    await requireSession();
    const servings = clampServings(input.servings);
    const rows = prepareIngredientRows(input.ingredients);
    if (rows.length === 0) return { ok: false, error: "Garde au moins un ingrédient (avec un nom)." };

    await mettreAJourRecette(input.recipeId, {
      servings,
      ingredients: rows.map((r) => ({
        name: r.name,
        canonical: r.canonical,
        qty: r.qty,
        unit: r.unit,
        note: r.note,
      })),
    });

    revalidatePath(`/recettes/${input.recipeId}`);
    revalidatePath("/recettes");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteRecipe(recipeId: number): Promise<ActionResult> {
  try {
    await requireSession();
    await supprimerRecette(recipeId);
    revalidatePath("/recettes");
    return { ok: true };
  } catch (err) {
    if (isForeignKeyViolation(err)) {
      return {
        ok: false,
        error: "Suppression impossible : la recette est utilisée par un batch.",
      };
    }
    return fail(err);
  }
}
