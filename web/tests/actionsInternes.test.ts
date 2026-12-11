// Fonctions de TRAVAIL (`*Interne`) : ce qu'elles écrivent réellement en base (FakeFirestore).
//
// Elles ne contrôlent PAS l'accès (c'est le rôle de leurs appelants : Server Action avec
// session, route MCP avec jeton). Leurs refus sont donc des refus de CONTENU ; le refus
// « session absente » se teste sur les Server Actions (tests/actionsSession.test.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lireBatchParId, listerBatchs } from "@/lib/db/batchsRepo";
import { viderCacheCatalogue } from "@/lib/db/catalogueRepo";
import { creerRecette, listerRecettes } from "@/lib/db/recettesRepo";
import type { CatalogRecipeDoc } from "@/lib/db/types";
import { normaliserPourRecherche } from "@/lib/rechercheNormalisee";
import { revalidatePath } from "next/cache";
import { creerBatchInterne } from "@/lib/actionsInternes/batch";
import { ajouterDuCatalogueInterne } from "@/lib/actionsInternes/catalogue";
import { cocherArticleInterne } from "@/lib/actionsInternes/courses";
import { desinstallerFakeFirestore, installerFakeFirestore, type FakeFirestore } from "./helpers/fakeFirestore";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const estimateShoppingCosts = vi.fn();
vi.mock("@/lib/llm", () => ({
  estimateShoppingCosts: (...a: unknown[]) => estimateShoppingCosts(...a),
}));

let fake: FakeFirestore;
let seqCat = 0;

beforeEach(() => {
  vi.clearAllMocks();
  fake = installerFakeFirestore();
  viderCacheCatalogue();
  seqCat = 0;
});

afterEach(() => {
  desinstallerFakeFirestore();
});

/** Pose une recette de bibliothèque de test et ses ingrédients ; retourne son id. */
async function poserRecette(
  titre: string,
  servings: number,
  ingredients: Array<{ canonical: string; qty: number | null; unit: "g" | "ml" | "unite" | null }>,
): Promise<number> {
  const rec = await creerRecette({
    title: titre,
    servings,
    ingredients: ingredients.map((i) => ({
      name: i.canonical,
      canonical: i.canonical,
      qty: i.qty,
      unit: i.unit,
      note: null,
    })),
  });
  return rec.id;
}

describe("creerBatchInterne", () => {
  it("crée le batch, ses recettes et une liste agrégée entièrement chiffrée, sans le sel", async () => {
    const a = await poserRecette("recette-test-a", 2, [
      { canonical: "farine", qty: 200, unit: "g" },
      { canonical: "sel", qty: 5, unit: "g" },
    ]);
    const b = await poserRecette("recette-test-b", 4, [{ canonical: "farine", qty: 100, unit: "g" }]);
    // Le LLM ne chiffre rien : le filet déterministe doit quand même poser un prix.
    estimateShoppingCosts.mockImplementation(async (items: unknown[]) => items.map(() => null));

    const r = await creerBatchInterne({
      name: "  batch-test  ",
      selections: [
        { recipeId: a, portions: 4 },
        { recipeId: b, portions: 4 },
      ],
    });

    expect(r).toMatchObject({ ok: true });
    const batchs = await listerBatchs();
    expect(batchs).toHaveLength(1);
    expect(batchs[0]?.name).toBe("batch-test");
    expect(batchs[0]?.recipes).toHaveLength(2);

    const articles = batchs[0]?.shoppingItems ?? [];
    expect(articles.map((x) => x.canonical)).toEqual(["farine"]);
    // 200 g pour 2 portions ×2 (400) + 100 g pour 4 portions ×1 (100) = 500 g.
    expect(articles[0]?.qty).toBe(500);
    expect(articles.every((x) => x.estCost !== null)).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith("/batchs");
  });

  it("une panne d'estimation n'empêche pas le batch et est DITE", async () => {
    const a = await poserRecette("recette-test", 1, [{ canonical: "riz", qty: 100, unit: "g" }]);
    estimateShoppingCosts.mockRejectedValue(new Error("estimation indisponible"));

    const r = await creerBatchInterne({ name: "batch-test", selections: [{ recipeId: a, portions: 1 }] });

    expect(r).toMatchObject({ ok: true, estimationError: "estimation indisponible" });
    const batchs = await listerBatchs();
    const articles = batchs[0]?.shoppingItems ?? [];
    expect(articles).toHaveLength(1);
    expect(articles[0]?.estCost).not.toBeNull();
  });

  it("refuse un nom vide sans rien écrire", async () => {
    const a = await poserRecette("recette-test", 1, []);
    const r = await creerBatchInterne({ name: "   ", selections: [{ recipeId: a, portions: 1 }] });
    expect(r).toEqual({ ok: false, error: "Donne un nom au batch." });
    expect(await listerBatchs()).toHaveLength(0);
  });

  it("refuse une sélection sans portion", async () => {
    const a = await poserRecette("recette-test", 1, []);
    const r = await creerBatchInterne({ name: "batch-test", selections: [{ recipeId: a, portions: 0 }] });
    expect(r).toEqual({ ok: false, error: "Choisis au moins une recette." });
  });

  it("refuse une recette introuvable sans créer de batch", async () => {
    const r = await creerBatchInterne({ name: "batch-test", selections: [{ recipeId: 999, portions: 1 }] });
    expect(r).toEqual({ ok: false, error: "Recette introuvable dans la sélection." });
    expect(await listerBatchs()).toHaveLength(0);
  });
});

describe("ajouterDuCatalogueInterne", () => {
  async function poserCatalogue(titre: string, sourceUrl: string | null): Promise<number> {
    const id = ++seqCat;
    const doc: CatalogRecipeDoc = {
      id,
      title: titre,
      sourceUrl,
      imageUrl: null,
      servings: 3,
      instructions: null,
      prepMinutes: 10,
      cuissonMinutes: 20,
      typeEstime: null,
      difficulteEstimee: 2,
      titreRecherche: normaliserPourRecherche(titre),
      ingredients: [
        {
          id,
          catalogRecipeId: id,
          name: "oignon",
          canonical: "oignon",
          qty: 1,
          unit: "unite",
          note: null,
          nomRecherche: "oignon",
        },
      ],
    };
    await fake.collection("catalog_recipes").doc(String(id)).set(doc);
    return id;
  }

  it("copie les recettes absentes (champs et ingrédients) et ignore celles déjà présentes", async () => {
    const nouvelle = await poserCatalogue("catalogue-test-1", "https://exemple.test/1");
    const dejaLa = await poserCatalogue("catalogue-test-2", "https://exemple.test/2");
    await creerRecette({ title: "déjà copiée", sourceUrl: "https://exemple.test/2", servings: 2, ingredients: [] });

    const r = await ajouterDuCatalogueInterne([nouvelle, dejaLa, nouvelle]);

    expect(r).toEqual({ ok: true, added: 1, skipped: 1 });
    const toutes = await listerRecettes();
    const copie = toutes.find((x) => x.sourceUrl === "https://exemple.test/1");
    expect(copie).toMatchObject({
      title: "catalogue-test-1",
      origine: "catalogue",
      servings: 3,
      prepMinutes: 10,
      cuissonMinutes: 20,
      difficulteEstimee: 2,
    });
    expect(copie?.ingredients).toHaveLength(1);
    expect(copie?.ingredients[0]).toMatchObject({ recipeId: copie?.id, canonical: "oignon", qty: 1, unit: "unite" });
    expect(revalidatePath).toHaveBeenCalledWith("/recettes");
  });

  it("tout déjà présent : zéro ajout, compte honnête", async () => {
    const c = await poserCatalogue("catalogue-test", "https://exemple.test/x");
    await creerRecette({ title: "déjà copiée", sourceUrl: "https://exemple.test/x", servings: 2, ingredients: [] });
    expect(await ajouterDuCatalogueInterne([c])).toEqual({ ok: true, added: 0, skipped: 1 });
  });

  it("refuse une sélection vide ou non entière", async () => {
    expect(await ajouterDuCatalogueInterne([])).toEqual({ ok: false, error: "Aucune recette sélectionnée." });
    expect(await ajouterDuCatalogueInterne([1.5])).toEqual({ ok: false, error: "Aucune recette sélectionnée." });
  });

  it("refuse des identifiants inconnus du catalogue", async () => {
    expect(await ajouterDuCatalogueInterne([4242])).toEqual({
      ok: false,
      error: "Recettes du catalogue introuvables.",
    });
  });
});

describe("cocherArticleInterne", () => {
  async function poserArticle(): Promise<{ batchId: number; itemId: number }> {
    const r = await poserRecette("recette-base", 1, [{ canonical: "article-test", qty: 1, unit: "unite" }]);
    estimateShoppingCosts.mockResolvedValue([2]);
    const cree = await creerBatchInterne({ name: "batch-test", selections: [{ recipeId: r, portions: 1 }] });
    const batch = await lireBatchParId(cree.id!);
    return { batchId: batch!.id, itemId: batch!.shoppingItems[0]!.id };
  }

  it("coche en datant, décoche en effaçant la date", async () => {
    const { batchId, itemId } = await poserArticle();
    expect(await cocherArticleInterne(itemId, true)).toEqual({ ok: true });
    let batch = await lireBatchParId(batchId);
    let ligne = batch?.shoppingItems.find((i) => i.id === itemId);
    expect(ligne?.checked).toBe(true);
    expect(typeof ligne?.checkedAt).toBe("string");

    expect(await cocherArticleInterne(itemId, false)).toEqual({ ok: true });
    batch = await lireBatchParId(batchId);
    ligne = batch?.shoppingItems.find((i) => i.id === itemId);
    expect(ligne?.checked).toBe(false);
    expect(ligne?.checkedAt).toBeNull();
  });

  it("une panne de base est rendue comme échec honnête, jamais avalée", async () => {
    vi.spyOn(fake, "collection").mockImplementationOnce(() => {
      throw new Error("base indisponible");
    });
    expect(await cocherArticleInterne(1, true)).toEqual({ ok: false, error: "base indisponible" });
  });
});
