// lib/semaineDb.ts contre Cloud Firestore (simulé via FakeFirestore).
//
// La logique de choix (`lib/semaine.ts`) est testée à part ; ici on éprouve ce qui ne se
// voit qu'en base : le type EFFECTIF (correction > estimation), l'exclusion de ce qui est
// déjà passé en cuisine, l'unicité par semaine, l'atomicité des remplacements, et
// le relais honnête d'une panne d'écriture.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillMissingCosts } from "@/lib/aggregate";
import { creerBatchDoc } from "@/lib/db/batchsRepo";
import { ecrireTypeCorrection, lireRecetteCatalogueParId, viderCacheCatalogue } from "@/lib/db/catalogueRepo";
import { creerRecette } from "@/lib/db/recettesRepo";
import { lireEstimationSemaine, lirePicksSemaine, remplacerTousLesPicksSemaine } from "@/lib/db/semaineRepo";
import type { CatalogIndexEntry, CatalogRecipeDoc } from "@/lib/db/types";
import { normaliserPourRecherche } from "@/lib/rechercheNormalisee";
import {
  apercuPlacement,
  lireSemaine,
  placerRecette,
  prixSemaine,
  regenererSemaine,
  remplacerPosition,
  roleDeLaPlace,
  semaineCourante,
} from "@/lib/semaineDb";
import { estTypePlat } from "@/lib/typePlat";
import { desinstallerFakeFirestore, installerFakeFirestore, type FakeFirestore } from "./helpers/fakeFirestore";

const estimateShoppingCosts = vi.fn();
vi.mock("@/lib/llm", () => ({
  estimateShoppingCosts: (...a: unknown[]) => estimateShoppingCosts(...a),
}));

// Un mercredi à midi (heure du Québec) : semaine ISO 2026-W38, loin de tout changement de jour.
const MAINTENANT = new Date("2026-09-16T16:00:00Z");
const SEMAINE = "2026-W38";
const SEMAINE_PRECEDENTE = "2026-W37";

let fake: FakeFirestore;
let compteur = 0;
let seqIng = 0;
let indexCourant: CatalogIndexEntry[] = [];

async function sauvegarderIndex() {
  await fake.collection("catalog_index").doc("0000").set({ chunk: 0, items: indexCourant });
  viderCacheCatalogue();
}

/** Pose une recette minimale du catalogue et rend son id. */
async function recette(
  type: string | null,
  options: { ingredients?: string[]; prep?: number | null; sourceUrl?: string; difficulte?: number | null } = {},
): Promise<number> {
  compteur += 1;
  const id = compteur;
  const title = `${type ?? "sans-type"}-${id}`;
  const sourceUrl = options.sourceUrl ?? `test://recette/${id}`;
  const typeEstime = estTypePlat(type) ? type : null;
  const ings = (options.ingredients ?? [`ingredient-propre-${id}`]).map((canonical) => ({
    id: ++seqIng,
    catalogRecipeId: id,
    name: canonical,
    canonical,
    qty: 100,
    unit: "g" as const,
    note: null,
    nomRecherche: normaliserPourRecherche(canonical),
  }));
  const doc: CatalogRecipeDoc = {
    id,
    title,
    sourceUrl,
    imageUrl: null,
    servings: 2,
    instructions: null,
    prepMinutes: options.prep === undefined ? 10 : options.prep,
    cuissonMinutes: 5,
    typeEstime,
    difficulteEstimee: options.difficulte ?? null,
    titreRecherche: normaliserPourRecherche(title),
    ingredients: ings,
  };
  await fake.collection("catalog_recipes").doc(String(id)).set(doc);
  indexCourant.push({
    id,
    title,
    titreRecherche: doc.titreRecherche,
    sourceUrl,
    imageUrl: null,
    prepMinutes: doc.prepMinutes,
    cuissonMinutes: 5,
    typeEstime,
    difficulteEstimee: doc.difficulteEstimee,
    ingredients: ings.map((i) => ({ name: i.name, canonical: i.canonical, nomRecherche: i.nomRecherche })),
  });
  await sauvegarderIndex();
  return id;
}

async function supprimerRecetteCatalogue(id: number): Promise<void> {
  await fake.collection("catalog_recipes").doc(String(id)).delete();
  indexCourant = indexCourant.filter((e) => e.id !== id);
  await sauvegarderIndex();
}

/** Trois repas et un dessert : la composition minimale pour une semaine complète. */
async function catalogueComplet(): Promise<{ repas: number[]; dessert: number }> {
  const repas = [await recette("plat"), await recette("soupe"), await recette("salade")];
  const dessert = await recette("dessert");
  return { repas, dessert };
}

async function picks(semaine: string) {
  return lirePicksSemaine(semaine);
}

beforeEach(() => {
  fake = installerFakeFirestore();
  viderCacheCatalogue();
  compteur = 0;
  seqIng = 0;
  indexCourant = [];
  estimateShoppingCosts.mockReset();
});

afterEach(() => {
  desinstallerFakeFirestore();
  vi.restoreAllMocks();
});

describe("lireSemaine", () => {
  it("rend une liste vide quand la semaine n'existe pas (et n'écrit rien)", async () => {
    await catalogueComplet();
    expect(await lireSemaine(SEMAINE)).toEqual([]);
    expect(await picks(SEMAINE)).toHaveLength(0);
  });

  it("rend les recettes dans l'ordre des places, avec le type EFFECTIF", async () => {
    const corrigee = await recette("sauce", { sourceUrl: "test://corrigee", difficulte: 3 });
    const inconnue = await recette("type-inconnu");
    await ecrireTypeCorrection("test://corrigee", "plat");
    const now = new Date().toISOString();
    await remplacerTousLesPicksSemaine(SEMAINE, [
      { catalogRecipeId: inconnue, position: 1, createdAt: now },
      { catalogRecipeId: corrigee, position: 0, createdAt: now },
    ]);

    const lues = await lireSemaine(SEMAINE);
    expect(lues.map((r) => r.position)).toEqual([0, 1]);
    expect(lues[0]).toMatchObject({ catalogRecipeId: corrigee, type: "plat", difficulte: 3 });
    // Un type que l'app ne connaît pas est rendu `null`, jamais transmis tel quel.
    expect(lues[1]).toMatchObject({ catalogRecipeId: inconnue, type: null });
  });

  it("une correction « aucune famille » (null) l'emporte sur l'estimation à la lecture", async () => {
    const retiree = await recette("plat", { sourceUrl: "test://retiree" });
    await ecrireTypeCorrection("test://retiree", null);
    await remplacerTousLesPicksSemaine(SEMAINE, [
      { catalogRecipeId: retiree, position: 0, createdAt: new Date().toISOString() },
    ]);
    expect((await lireSemaine(SEMAINE))[0]).toMatchObject({ catalogRecipeId: retiree, type: null });
  });

  it("ne mélange pas deux semaines", async () => {
    const { repas } = await catalogueComplet();
    await remplacerTousLesPicksSemaine(SEMAINE_PRECEDENTE, [
      { catalogRecipeId: repas[0]!, position: 0, createdAt: new Date().toISOString() },
    ]);
    expect(await lireSemaine(SEMAINE)).toEqual([]);
  });
});

describe("semaineCourante", () => {
  it("catalogue vide : aucune proposition, rien d'écrit, pas d'erreur", async () => {
    const r = await semaineCourante(MAINTENANT);
    expect(r).toEqual({ semaine: SEMAINE, recettes: [], fabriquee: false });
    expect(await picks(SEMAINE)).toHaveLength(0);
  });

  it("fabrique trois repas puis un dessert, et le second appel relit sans refabriquer", async () => {
    const { repas, dessert } = await catalogueComplet();
    const premiere = await semaineCourante(MAINTENANT);
    expect(premiere.fabriquee).toBe(true);
    expect(premiere.recettes.map((r) => r.position)).toEqual([0, 1, 2, 3]);
    expect(new Set(premiere.recettes.slice(0, 3).map((r) => r.catalogRecipeId))).toEqual(new Set(repas));
    expect(premiere.recettes[3]!.catalogRecipeId).toBe(dessert);

    const seconde = await semaineCourante(MAINTENANT);
    expect(seconde.fabriquee).toBe(false);
    expect(seconde.recettes).toEqual(premiere.recettes);
    expect(await picks(SEMAINE)).toHaveLength(4);
  });

  it("efface la semaine précédente dans la même écriture (une seule semaine vivante)", async () => {
    const { repas } = await catalogueComplet();
    await remplacerTousLesPicksSemaine(SEMAINE_PRECEDENTE, [
      { catalogRecipeId: repas[0]!, position: 0, createdAt: new Date().toISOString() },
    ]);
    await semaineCourante(MAINTENANT);
    expect(await picks(SEMAINE_PRECEDENTE)).toHaveLength(0);
  });

  it("ne repropose pas une recette déjà passée en cuisine", async () => {
    await catalogueComplet();
    const cuisinee = await recette("plat", { sourceUrl: "test://cuisinee" });
    const perso = await creerRecette({
      title: "copie-perso",
      sourceUrl: "test://cuisinee",
      servings: 2,
      ingredients: [],
    });
    await creerBatchDoc({
      name: "lot-test",
      selections: [{ recipeId: perso.id, portions: 2 }],
      items: [],
    });

    const r = await semaineCourante(MAINTENANT);
    expect(r.recettes.map((x) => x.catalogRecipeId)).not.toContain(cuisinee);
  });

  it("tire sous le type CORRIGÉ : une sauce corrigée en plat devient tirable", async () => {
    const { repas, dessert } = await catalogueComplet();
    const promue = await recette("sauce", { sourceUrl: "test://promue" });
    await ecrireTypeCorrection("test://promue", "plat");
    await supprimerRecetteCatalogue(repas[0]!);

    const ids = (await semaineCourante(MAINTENANT)).recettes.map((x) => x.catalogRecipeId);
    expect(ids).toContain(promue);
    expect(ids).toContain(dessert);
  });

  it("tire sous le type CORRIGÉ : une correction vers « aucune famille » écarte la recette", async () => {
    const { repas, dessert } = await catalogueComplet();
    const promue = await recette("sauce", { sourceUrl: "test://promue" });
    const retiree = await recette("plat", { sourceUrl: "test://retiree" });
    await ecrireTypeCorrection("test://promue", "plat");
    await ecrireTypeCorrection("test://retiree", null);
    await supprimerRecetteCatalogue(repas[0]!);

    const ids = (await semaineCourante(MAINTENANT)).recettes.map((x) => x.catalogRecipeId);
    expect(ids).toContain(promue);
    expect(ids).not.toContain(retiree);
    expect(ids).toContain(dessert);
  });

  it("course perdue contre un autre onglet : sert la proposition du gagnant", async () => {
    const { repas } = await catalogueComplet();
    vi.spyOn(fake, "runTransaction").mockImplementationOnce(async () => {
      await fake.collection("week_picks").doc(SEMAINE).set({
        semaine: SEMAINE,
        picks: [{ catalogRecipeId: repas[1]!, position: 0, createdAt: new Date().toISOString() }],
        updatedAt: new Date().toISOString(),
      });
      return false as never;
    });
    const r = await semaineCourante(MAINTENANT);
    expect(r.fabriquee).toBe(false);
    expect(r.recettes.map((x) => x.catalogRecipeId)).toEqual([repas[1]]);
  });

  it("panne réelle d'écriture : l'erreur est RELAYÉE, jamais rendue comme « rien à proposer »", async () => {
    await catalogueComplet();
    vi.spyOn(fake, "runTransaction").mockRejectedValueOnce(new Error("connexion perdue"));
    await expect(semaineCourante(MAINTENANT)).rejects.toThrow(
      "La proposition de la semaine n'a pas pu être enregistrée : connexion perdue",
    );
  });

  it("panne réelle d'écriture non-Error : la cause est quand même écrite", async () => {
    await catalogueComplet();
    vi.spyOn(fake, "runTransaction").mockRejectedValueOnce("refus brut");
    await expect(semaineCourante(MAINTENANT)).rejects.toThrow("refus brut");
  });
});

describe("prixSemaine", () => {
  it("rend null pour une semaine vide, sans appel", async () => {
    expect(await prixSemaine(SEMAINE, [])).toBeNull();
    expect(estimateShoppingCosts).not.toHaveBeenCalled();
  });

  it("rend null quand les recettes n'existent pas ou n'ont aucun ingrédient", async () => {
    expect(await prixSemaine(SEMAINE, [{ catalogRecipeId: 999 }])).toBeNull();
    const vide = await recette("plat", { ingredients: [] });
    expect(await prixSemaine(SEMAINE, [{ catalogRecipeId: vide }])).toBeNull();
    expect(estimateShoppingCosts).not.toHaveBeenCalled();
  });

  it("estime par ingrédient, écarte les ingrédients de fond, et mémorise le résultat", async () => {
    const a = await recette("plat", { ingredients: ["ingredient-a", "sel"] });
    const b = await recette("dessert", { ingredients: ["ingredient-b"] });
    let recus: Array<{ qty: number | null; unit: "g" | "ml" | "unite" | null }> = [];
    estimateShoppingCosts.mockImplementation(async (items: typeof recus) => {
      recus = items;
      return items.map(() => 1.25);
    });

    const r = await prixSemaine(SEMAINE, [{ catalogRecipeId: b }, { catalogRecipeId: a }]);
    const attendu = fillMissingCosts(recus, recus.map(() => 1.25)).reduce((t, c) => t + Math.round(c * 100), 0);
    expect(r).toEqual({ cents: attendu, methode: "llm", ecartes: ["sel"] });
    expect(recus).toHaveLength(2);

    const stocke = await lireEstimationSemaine(SEMAINE);
    // La signature est indépendante de l'ordre : ids triés.
    expect(stocke).toMatchObject({ semaine: SEMAINE, signature: `${a}-${b}`, prixCents: attendu, methode: "llm" });
  });

  it("même composition : relit le prix mémorisé sans rappeler le modèle", async () => {
    const a = await recette("plat");
    await fake.collection("week_estimations").doc(SEMAINE).set({
      semaine: SEMAINE,
      signature: `${a}`,
      prixCents: 1234,
      methode: "filet",
      calculeLe: new Date().toISOString(),
    });
    expect(await prixSemaine(SEMAINE, [{ catalogRecipeId: a }])).toEqual({ cents: 1234, methode: "filet", ecartes: [] });
    expect(estimateShoppingCosts).not.toHaveBeenCalled();
  });

  it("une méthode mémorisée inconnue est rendue comme « filet », jamais comme une estimation", async () => {
    const a = await recette("plat");
    await fake.collection("week_estimations").doc(SEMAINE).set({
      semaine: SEMAINE,
      signature: `${a}`,
      prixCents: 1,
      methode: "autre",
      calculeLe: new Date().toISOString(),
    });
    expect((await prixSemaine(SEMAINE, [{ catalogRecipeId: a }]))?.methode).toBe("filet");
  });

  it("composition changée : recalcule et remplace la ligne mémorisée", async () => {
    const a = await recette("plat");
    await fake.collection("week_estimations").doc(SEMAINE).set({
      semaine: SEMAINE,
      signature: "ancienne",
      prixCents: 1,
      methode: "llm",
      calculeLe: new Date().toISOString(),
    });
    estimateShoppingCosts.mockResolvedValue([2]);
    const r = await prixSemaine(SEMAINE, [{ catalogRecipeId: a }]);
    expect(r?.methode).toBe("llm");
    const snap = await fake.collection("week_estimations").get();
    expect(snap.docs).toHaveLength(1);
    expect(snap.docs[0]!.data()).toMatchObject({ signature: `${a}`, prixCents: r!.cents });
  });

  it("appel LLM en panne : le prix existe quand même mais se DIT « filet »", async () => {
    const a = await recette("plat");
    estimateShoppingCosts.mockRejectedValue(new Error("API indisponible"));
    const r = await prixSemaine(SEMAINE, [{ catalogRecipeId: a }]);
    expect(r?.methode).toBe("filet");
    expect(r!.cents).toBeGreaterThan(0);
    const stocke = await lireEstimationSemaine(SEMAINE);
    expect(stocke?.methode).toBe("filet");
  });

  it("une mémorisation refusée par la base n'efface pas le prix calculé", async () => {
    const a = await recette("plat");
    estimateShoppingCosts.mockResolvedValue([3]);
    const origCollection = fake.collection.bind(fake);
    let appelsEstimations = 0;
    vi.spyOn(fake, "collection").mockImplementation((nom: string) => {
      const col = origCollection(nom);
      if (nom === "week_estimations" && ++appelsEstimations === 2) {
        return {
          doc: () => ({
            set: async () => {
              throw new Error("écriture refusée");
            },
          }),
        } as never;
      }
      return col;
    });
    const r = await prixSemaine(SEMAINE, [{ catalogRecipeId: a }]);
    expect(r).toMatchObject({ methode: "llm" });
    expect((await fake.collection("week_estimations").get()).docs).toHaveLength(0);
  });
});

describe("roleDeLaPlace", () => {
  it("trois places de repas, puis le dessert", () => {
    expect([0, 1, 2, 3].map(roleDeLaPlace)).toEqual(["repas", "repas", "repas", "dessert"]);
  });
});

describe("remplacerPosition", () => {
  it("refuse une position hors de la semaine sans toucher la base", async () => {
    for (const p of [-1, 4, 1.5, Number.NaN]) {
      expect(await remplacerPosition(p, MAINTENANT)).toEqual({ ok: false, error: "Position hors de la semaine." });
    }
  });

  it("refuse quand la semaine n'existe pas (ne la fabrique pas)", async () => {
    await catalogueComplet();
    expect(await remplacerPosition(0, MAINTENANT)).toEqual({ ok: false, error: "Aucune proposition cette semaine." });
    expect(await picks(SEMAINE)).toHaveLength(0);
  });

  it("refuse une place vide dans une semaine incomplète", async () => {
    const { repas } = await catalogueComplet();
    await remplacerTousLesPicksSemaine(SEMAINE, [
      { catalogRecipeId: repas[0]!, position: 0, createdAt: new Date().toISOString() },
    ]);
    expect(await remplacerPosition(3, MAINTENANT)).toEqual({ ok: false, error: "Position introuvable dans la semaine." });
  });

  it("remplace un repas par un AUTRE repas, sans reprendre une recette de la semaine", async () => {
    await catalogueComplet();
    const semaine = await semaineCourante(MAINTENANT);
    const nouveau = await recette("plat");
    await recette("dessert");
    expect(await remplacerPosition(1, MAINTENANT)).toEqual({ ok: true });
    const apres = await lireSemaine(SEMAINE);
    expect(apres[1]!.catalogRecipeId).toBe(nouveau);
    expect(apres.filter((r) => r.position !== 1)).toEqual(semaine.recettes.filter((r) => r.position !== 1));
  });

  it("remplace le dessert par un dessert", async () => {
    await catalogueComplet();
    await semaineCourante(MAINTENANT);
    await recette("plat");
    const nouveau = await recette("dessert");
    expect(await remplacerPosition(3, MAINTENANT)).toEqual({ ok: true });
    expect((await lireSemaine(SEMAINE))[3]!.catalogRecipeId).toBe(nouveau);
  });

  it("préfère une remplaçante sans ingrédient distinctif commun avec les recettes gardées", async () => {
    const { repas } = await catalogueComplet();
    for (let i = 0; i < 200; i += 1) {
      await recette("sauce", { ingredients: [] });
    }
    await semaineCourante(MAINTENANT);
    const gardeDoc = await lireRecetteCatalogueParId(repas[0]!);
    const garde = gardeDoc!.ingredients[0]!.canonical;
    const repetitive = await recette("plat", { ingredients: [garde] });
    const variee = await recette("plat", { ingredients: ["ingredient-neuf"] });
    const positionDuRepas0 = (await lireSemaine(SEMAINE)).find((r) => r.catalogRecipeId === repas[0])!.position;
    const cible = positionDuRepas0 === 0 ? 1 : 0;
    expect(await remplacerPosition(cible, MAINTENANT)).toEqual({ ok: true });
    const choisie = (await lireSemaine(SEMAINE))[cible]!.catalogRecipeId;
    expect(choisie).toBe(variee);
    expect(choisie).not.toBe(repetitive);
  });

  it("plus rien à proposer : le dit, selon le rôle de la place", async () => {
    await catalogueComplet();
    await semaineCourante(MAINTENANT);
    expect(await remplacerPosition(0, MAINTENANT)).toEqual({ ok: false, error: "Plus aucun plat à proposer." });
    expect(await remplacerPosition(3, MAINTENANT)).toEqual({ ok: false, error: "Plus aucun dessert à proposer." });
  });
});

describe("apercuPlacement", () => {
  it("refuse une place qui n'existe pas", async () => {
    for (const place of [0, 5, 2.5]) {
      expect(await apercuPlacement(place, 1, MAINTENANT)).toEqual({ erreur: "Cette place n'existe pas dans la semaine." });
    }
  });

  it("refuse quand la place est vide cette semaine", async () => {
    const a = await recette("plat");
    expect(await apercuPlacement(1, a, MAINTENANT)).toEqual({ erreur: "Aucune proposition à cette place cette semaine." });
  });

  it("refuse une recette absente du catalogue (l'id vient d'un modèle)", async () => {
    await catalogueComplet();
    await semaineCourante(MAINTENANT);
    expect(await apercuPlacement(1, 99999, MAINTENANT)).toEqual({ erreur: "Cette recette n'existe pas dans le catalogue." });
  });

  it("annonce qu'un dessert à une place de repas casse la composition", async () => {
    await catalogueComplet();
    const semaine = await semaineCourante(MAINTENANT);
    const autreDessert = await recette("dessert");
    const r = await apercuPlacement(1, autreDessert, MAINTENANT);
    expect(r).toEqual({
      titre: `dessert-${compteur}`,
      type: "dessert",
      titreActuel: semaine.recettes[0]!.titre,
      casseComposition: true,
      roleAttendu: "repas",
    });
  });

  it("un repas à une place de repas, un dessert à la place du dessert : rien de cassé", async () => {
    await catalogueComplet();
    await semaineCourante(MAINTENANT);
    const plat = await recette("plat");
    const dessert = await recette("dessert");
    expect(await apercuPlacement(2, plat, MAINTENANT)).toMatchObject({ casseComposition: false, roleAttendu: "repas" });
    expect(await apercuPlacement(4, dessert, MAINTENANT)).toMatchObject({ casseComposition: false, roleAttendu: "dessert" });
    expect(await apercuPlacement(4, plat, MAINTENANT)).toMatchObject({ casseComposition: true });
  });

  it("une recette corrigée « aucune famille » est annoncée sans type, et casse la composition", async () => {
    await catalogueComplet();
    await semaineCourante(MAINTENANT);
    const retiree = await recette("plat", { sourceUrl: "test://retiree" });
    await ecrireTypeCorrection("test://retiree", null);
    expect(await apercuPlacement(1, retiree, MAINTENANT)).toMatchObject({ type: null, casseComposition: true });
  });

  it("une recette de type inconnu est rendue sans type et casse la composition", async () => {
    await catalogueComplet();
    await semaineCourante(MAINTENANT);
    const bizarre = await recette("type-inconnu");
    expect(await apercuPlacement(1, bizarre, MAINTENANT)).toMatchObject({ type: null, casseComposition: true });
  });
});

describe("placerRecette", () => {
  it("refuse une place invalide", async () => {
    expect(await placerRecette(0, 1, MAINTENANT)).toEqual({ ok: false, error: "Cette place n'existe pas dans la semaine." });
  });

  it("relaie le refus de l'aperçu sans rien écrire", async () => {
    await catalogueComplet();
    const semaine = await semaineCourante(MAINTENANT);
    expect(await placerRecette(1, 99999, MAINTENANT)).toEqual({
      ok: false,
      error: "Cette recette n'existe pas dans le catalogue.",
    });
    expect(await lireSemaine(SEMAINE)).toEqual(semaine.recettes);
  });

  it("pose la recette à la place demandée (1 à 4 → 0 à 3), et seulement là", async () => {
    await catalogueComplet();
    const avant = await semaineCourante(MAINTENANT);
    const plat = await recette("plat");
    expect(await placerRecette(2, plat, MAINTENANT)).toEqual({ ok: true, titre: `plat-${compteur}` });
    const apres = await lireSemaine(SEMAINE);
    expect(apres[1]!.catalogRecipeId).toBe(plat);
    expect(apres.filter((r) => r.position !== 1)).toEqual(avant.recettes.filter((r) => r.position !== 1));
  });
});

describe("regenererSemaine", () => {
  it("catalogue vide : le dit, sans rien écrire", async () => {
    expect(await regenererSemaine(MAINTENANT)).toEqual({ ok: false, error: "Plus aucune recette à proposer pour l'instant." });
    expect(await picks(SEMAINE)).toHaveLength(0);
  });

  it("remplace les quatre recettes de la semaine courante et garde les autres semaines intactes", async () => {
    const { repas } = await catalogueComplet();
    await semaineCourante(MAINTENANT);
    await remplacerTousLesPicksSemaine(SEMAINE_PRECEDENTE, [
      { catalogRecipeId: repas[0]!, position: 0, createdAt: new Date().toISOString() },
    ]);
    expect(await regenererSemaine(MAINTENANT)).toEqual({ ok: true, recettes: 4 });
    expect(await picks(SEMAINE)).toHaveLength(4);
    expect(await picks(SEMAINE_PRECEDENTE)).toHaveLength(1);
  });

  it("écriture en échec : rend l'erreur et laisse l'ancienne proposition intacte (atomicité)", async () => {
    await catalogueComplet();
    const avant = await semaineCourante(MAINTENANT);
    vi.spyOn(fake, "runTransaction").mockRejectedValueOnce(new Error("connexion perdue"));
    expect(await regenererSemaine(MAINTENANT)).toEqual({
      ok: false,
      error: "La nouvelle proposition n'a pas pu être enregistrée : connexion perdue",
    });
    expect(await lireSemaine(SEMAINE)).toEqual(avant.recettes);
  });

  it("valeur rejetée non-Error : la cause est écrite", async () => {
    await catalogueComplet();
    vi.spyOn(fake, "runTransaction").mockRejectedValueOnce("refus brut");
    expect(await regenererSemaine(MAINTENANT)).toEqual({
      ok: false,
      error: "La nouvelle proposition n'a pas pu être enregistrée : refus brut",
    });
  });
});
