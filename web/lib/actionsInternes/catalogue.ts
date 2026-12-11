// lib/actionsInternes/catalogue.ts — copie depuis le catalogue (travail, sans contrôle d'accès).
//
// Module ORDINAIRE (pas de "use server") : une fonction de travail exportée d'un fichier
// "use server" deviendrait une Server Action appelable depuis le navigateur SANS session
// (faille M2). Deux appelants autorisés, chacun avec SA preuve : la Server Action (session)
// et la route MCP (jeton `MCP_TOKEN`).

import { revalidatePath } from "next/cache";
import { listerRecettesCatalogueParIds } from "@/lib/db/catalogueRepo";
import { creerRecettesEnLot, listerToutesSourceUrlsRecettes } from "@/lib/db/recettesRepo";
import { splitNewCatalogRecipes } from "@/lib/catalogSelect";
import { fail, type ActionResult } from "./commun";

/** Le TRAVAIL de copie depuis le catalogue, sans contrôle d'accès (cf. `creerBatchInterne`). */
export async function ajouterDuCatalogueInterne(
  catalogRecipeIds: number[],
): Promise<ActionResult & { added?: number; skipped?: number }> {
  try {
    const ids = [...new Set(catalogRecipeIds)].filter((id) => Number.isInteger(id));
    if (ids.length === 0) return { ok: false, error: "Aucune recette sélectionnée." };

    const cats = await listerRecettesCatalogueParIds(ids);
    if (cats.length === 0) return { ok: false, error: "Recettes du catalogue introuvables." };

    const existing = await listerToutesSourceUrlsRecettes();
    const { toAdd, skipped } = splitNewCatalogRecipes(
      cats.map((c) => ({ id: c.id, sourceUrl: c.sourceUrl })),
      existing,
    );
    if (toAdd.length === 0) return { ok: true, added: 0, skipped };

    const addIds = new Set(toAdd.map((c) => c.id));
    const aCreer = cats
      .filter((c) => addIds.has(c.id))
      .map((cat) => ({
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
      }));

    const creees = await creerRecettesEnLot(aCreer);

    revalidatePath("/recettes");
    return { ok: true, added: creees.length, skipped };
  } catch (err) {
    return fail(err);
  }
}
