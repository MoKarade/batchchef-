"use server";

// lib/actions/catalogue.ts — du catalogue de découverte vers la bibliothèque, et correction du type.
//
// Server Actions : chaque export est un point d'entrée appelable depuis le navigateur, et
// revérifie donc la session EN TÊTE (défense en profondeur : le middleware garde déjà).
// Jamais de fonction `*Interne` ici (faille M2) : elles vivent dans lib/actionsInternes/.
// Chaque échec est retourné comme message honnête, jamais avalé.

import { revalidatePath } from "next/cache";
import { ecrireTypeCorrection, lireRecetteCatalogueParId } from "@/lib/db/catalogueRepo";
import { creerRecette } from "@/lib/db/recettesRepo";
import { estTypePlat, type TypePlat } from "@/lib/typePlat";
import { ajouterDuCatalogueInterne } from "@/lib/actionsInternes/catalogue";
import { fail, type ActionResult } from "@/lib/actionsInternes/commun";
import { requireSession } from "@/lib/actionsInternes/session";

export async function addCatalogRecipesToLibrary(
  catalogRecipeIds: number[],
): Promise<ActionResult & { added?: number; skipped?: number }> {
  try {
    await requireSession();
    return await ajouterDuCatalogueInterne(catalogRecipeIds);
  } catch (err) {
    return fail(err);
  }
}

export async function addCatalogRecipeToLibrary(
  catalogRecipeId: number,
): Promise<ActionResult & { id?: number }> {
  try {
    await requireSession();
    const cat = await lireRecetteCatalogueParId(catalogRecipeId);
    if (!cat) return { ok: false, error: "Recette du catalogue introuvable." };

    const row = await creerRecette({
      title: cat.title,
      sourceUrl: cat.sourceUrl,
      origine: "catalogue",
      imageUrl: cat.imageUrl,
      servings: cat.servings,
      instructions: cat.instructions,
      prepMinutes: cat.prepMinutes,
      cuissonMinutes: cat.cuissonMinutes,
      difficulteEstimee: cat.difficulteEstimee,
      ingredients: cat.ingredients.map((i) => ({
        name: i.name,
        canonical: i.canonical,
        qty: i.qty,
        unit: i.unit,
        note: i.note,
      })),
    });

    revalidatePath("/recettes");
    return { ok: true, id: row.id };
  } catch (err) {
    return fail(err);
  }
}

export async function corrigerTypeRecette(
  catalogRecipeId: number,
  type: TypePlat | null,
): Promise<ActionResult> {
  try {
    await requireSession();
    if (type !== null && !estTypePlat(type)) return { ok: false, error: "Type inconnu." };
    const recette = await lireRecetteCatalogueParId(catalogRecipeId);
    if (!recette) return { ok: false, error: "Cette recette n'existe plus." };
    if (!recette.sourceUrl) {
      return { ok: false, error: "Cette recette n'a pas de source : sa correction ne survivrait pas." };
    }

    await ecrireTypeCorrection(recette.sourceUrl, type);

    revalidatePath("/recettes");
    revalidatePath("/catalogue");
    revalidatePath(`/catalogue/${catalogRecipeId}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
