// lib/semaineDb.ts — la moitié IMPURE de la proposition hebdomadaire (SEM-02) : lire la
// semaine en base, et la fabriquer si elle n'existe pas encore.
//
// ⚠️ Module ORDINAIRE, jamais `"use server"` : dans un fichier de Server Actions, TOUTE
// fonction async exportée devient un point d'entrée HTTP. Ce qui est appelé par un Server
// Component se lit ici ; ce qui ÉCRIT sur un geste de Marc vit dans `lib/actions/semaine.ts`, avec
// son `requireSession`.
//
// La décision de QUOI proposer est dans `lib/semaine.ts`, pur et testé. Ici, il n'y a que
// des requêtes Firestore et une transaction.

import { createHash } from "node:crypto";
import { listerRecipeIdsEnBatch } from "@/lib/db/batchsRepo";
import {
  lireIndexCatalogue,
  lireRecetteCatalogueParId,
  lireTypeCorrectionParUrl,
  lireTypeCorrections,
  listerRecettesCatalogueParIds,
  typeEffectifDeEntree,
} from "@/lib/db/catalogueRepo";
import { listerRecettesParIds } from "@/lib/db/recettesRepo";
import {
  creerPicksSemaineSiAbsente,
  definirPickSemaine,
  enregistrerEstimationSemaine,
  lireEstimationSemaine,
  lirePicksSemaine,
  remplacerTousLesPicksSemaine,
} from "@/lib/db/semaineRepo";
import {
  COMPOSITION,
  RECETTES_PAR_SEMAINE,
  TAILLE_PRESELECTION,
  choisirQuatre,
  estCommun,
  semaineISO,
  type CandidateSemaine,
} from "@/lib/semaine";
import { estRepas, estTypePlat, typeEffectif, type TypePlat } from "@/lib/typePlat";
import { aggregateShoppingList, fillMissingCosts } from "@/lib/aggregate";

function positionEnBase(place: number): number | null {
  if (!Number.isInteger(place) || place < 1 || place > RECETTES_PAR_SEMAINE) return null;
  return place - 1;
}
import { ecarterIngredientsDeFond } from "@/lib/ingredientsDeFond";
import { estimateShoppingCosts } from "@/lib/llm";

export interface RecetteSemaine {
  catalogRecipeId: number;
  titre: string;
  imageUrl: string | null;
  prepMinutes: number | null;
  cuissonMinutes: number | null;
  position: number;
  /** Type effectif (correction de Marc, sinon estimation). `null` = non déterminé. */
  type: TypePlat | null;
  /** Difficulté estimée, 1 à 5 (SEM-05). `null` = trop peu de signaux pour oser une note. */
  difficulte: number | null;
}

export interface SemaineAffichee {
  /** « 2026-W38 ». */
  semaine: string;
  recettes: RecetteSemaine[];
  /** Vrai quand la proposition vient d'être fabriquée (utile aux tests et aux logs). */
  fabriquee: boolean;
}

const FAMILLES_PROPOSABLES = new Set<TypePlat>(["plat", "soupe", "salade", "dessert"]);

/** Les recettes du catalogue que Marc a DÉJÀ mises dans un batch — on ne les repropose pas. */
async function dejaCuisinees(): Promise<number[]> {
  const recipeIds = await listerRecipeIdsEnBatch();
  if (recipeIds.length === 0) return [];
  const miennes = await listerRecettesParIds(recipeIds);
  const urls = new Set(miennes.map((r) => r.sourceUrl).filter((u): u is string => Boolean(u)));
  if (urls.size === 0) return [];
  const entries = await lireIndexCatalogue();
  return entries.filter((e) => e.sourceUrl && urls.has(e.sourceUrl)).map((e) => e.id);
}

/**
 * Les candidates : un échantillon DÉTERMINISTE du catalogue, avec leurs ingrédients
 * distinctifs. `md5(semaine + id)` donne le même échantillon toute la semaine, et un autre
 * la suivante — sans rien persister pour ça.
 */
async function candidates(graine: string, exclues: readonly number[]): Promise<CandidateSemaine[]> {
  const [entries, corrections] = await Promise.all([lireIndexCatalogue(), lireTypeCorrections()]);
  if (entries.length === 0) return [];

  const totalRecettes = entries.length;
  const freqMap = new Map<string, number>();
  for (const e of entries) {
    const vues = new Set(e.ingredients.map((i) => i.canonical));
    for (const c of vues) freqMap.set(c, (freqMap.get(c) ?? 0) + 1);
  }
  const communs = new Set<string>();
  for (const [c, n] of freqMap) {
    if (estCommun(n, totalRecettes)) communs.add(c);
  }

  const excluSet = new Set(exclues);
  const eligibles = entries
    .map((e) => ({
      entree: e,
      type: typeEffectifDeEntree(e, corrections).type,
    }))
    .filter(
      ({ entree, type }) =>
        type !== null && FAMILLES_PROPOSABLES.has(type) && !excluSet.has(entree.id),
    );

  if (eligibles.length === 0) return [];

  const avecCle = eligibles.map((item) => ({
    ...item,
    cle: createHash("md5").update(`${graine}${item.entree.id}`).digest("hex"),
  }));
  avecCle.sort((a, b) => a.cle.localeCompare(b.cle) || a.entree.id - b.entree.id);

  return avecCle.slice(0, TAILLE_PRESELECTION).map(({ entree, type }) => ({
    id: entree.id,
    titre: entree.title,
    prepMinutes: entree.prepMinutes,
    cuissonMinutes: entree.cuissonMinutes,
    type,
    distinctifs: [
      ...new Set(
        entree.ingredients
          .filter((i) => !communs.has(i.canonical))
          .map((i) => i.canonical),
      ),
    ],
  }));
}

/**
 * Relit la proposition persistée d'une semaine, jointe aux recettes du catalogue.
 *
 * ⚠️ EXPORTÉE POUR LE HUB (lecture seule, jamais d'écriture).
 */
export async function lireSemaine(semaine: string): Promise<RecetteSemaine[]> {
  const picks = await lirePicksSemaine(semaine);
  if (picks.length === 0) return [];
  const [fiches, corrections] = await Promise.all([
    listerRecettesCatalogueParIds(picks.map((p) => p.catalogRecipeId)),
    lireTypeCorrections(),
  ]);
  const parId = new Map(fiches.map((f) => [f.id, f]));
  const out: RecetteSemaine[] = [];
  for (const p of picks) {
    const f = parId.get(p.catalogRecipeId);
    if (!f) continue;
    const { type } = typeEffectifDeEntree(
      { typeEstime: estTypePlat(f.typeEstime) ? f.typeEstime : null, sourceUrl: f.sourceUrl },
      corrections,
    );
    out.push({
      catalogRecipeId: p.catalogRecipeId,
      titre: f.title,
      imageUrl: f.imageUrl,
      prepMinutes: f.prepMinutes,
      cuissonMinutes: f.cuissonMinutes,
      position: p.position,
      type,
      difficulte: f.difficulteEstimee,
    });
  }
  return out;
}

/**
 * La proposition de la semaine. La fabrique si elle n'existe pas encore.
 * Gardée par une transaction atomique (`creerPicksSemaineSiAbsente`) pour que deux onglets
 * concurrents ne doublent pas ni ne s'écrasent.
 */
export async function semaineCourante(maintenant: Date = new Date()): Promise<SemaineAffichee> {
  const semaine = semaineISO(maintenant);
  const existante = await lireSemaine(semaine);
  if (existante.length > 0) return { semaine, recettes: existante, fabriquee: false };

  const exclues = await dejaCuisinees();
  const tirage = choisirQuatre(await candidates(semaine, exclues), exclues, semaine);
  if (tirage.recettes.length === 0) return { semaine, recettes: [], fabriquee: false };

  const now = new Date().toISOString();
  const lignes = tirage.recettes.map((r, position) => ({
    catalogRecipeId: r.id,
    position,
    createdAt: now,
  }));
  try {
    const cree = await creerPicksSemaineSiAbsente(semaine, lignes);
    if (!cree) {
      const apres = await lireSemaine(semaine);
      return { semaine, recettes: apres, fabriquee: false };
    }
  } catch (err) {
    const apres = await lireSemaine(semaine).catch(() => []);
    if (apres.length > 0) return { semaine, recettes: apres, fabriquee: false };
    const cause = err instanceof Error ? err.message : String(err);
    throw new Error(`La proposition de la semaine n'a pas pu être enregistrée : ${cause}`);
  }
  return { semaine, recettes: await lireSemaine(semaine), fabriquee: true };
}

export interface PrixSemaine {
  /** En cents. */
  cents: number;
  /** "llm" = estimé ingrédient par ingrédient, comme le batch. "filet" = tarif forfaitaire. */
  methode: "llm" | "filet";
  /** Ingrédients écartés de la liste d'épicerie (sel, poivre, eau) — comme pour un batch. */
  ecartes: string[];
}

/** L'empreinte de la composition : si elle change, le prix ne décrit plus cette semaine. */
function signatureDe(recettes: ReadonlyArray<{ catalogRecipeId: number }>): string {
  return recettes
    .map((r) => r.catalogRecipeId)
    .slice()
    .sort((a, b) => a - b)
    .join("-");
}

/** Le prix estimé de la semaine (SEM-05), calculé UNE fois par composition et mémorisé. */
export async function prixSemaine(
  semaine: string,
  recettes: ReadonlyArray<{ catalogRecipeId: number }>,
): Promise<PrixSemaine | null> {
  if (recettes.length === 0) return null;
  const signature = signatureDe(recettes);

  const connu = await lireEstimationSemaine(semaine);
  if (connu && connu.signature === signature) {
    return {
      cents: connu.prixCents,
      methode: connu.methode === "llm" ? "llm" : "filet",
      ecartes: [],
    };
  }

  const ids = recettes.map((r) => r.catalogRecipeId);
  const fiches = await listerRecettesCatalogueParIds(ids);
  if (fiches.length === 0 || fiches.every((f) => f.ingredients.length === 0)) return null;

  const agrege = aggregateShoppingList(
    fiches.map((f) => ({
      servings: f.servings,
      portions: f.servings,
      ingredients: f.ingredients.map((l) => ({
        name: l.name,
        canonical: l.canonical,
        qty: l.qty,
        unit: l.unit,
      })),
    })),
  );
  const { aAcheter, deFond } = ecarterIngredientsDeFond(agrege);

  let methode: "llm" | "filet" = "llm";
  let bruts: Array<number | null> = new Array(aAcheter.length).fill(null);
  try {
    bruts = await estimateShoppingCosts(aAcheter);
  } catch {
    methode = "filet";
  }
  const cents = fillMissingCosts(aAcheter, bruts).reduce((t, c) => t + Math.round(c * 100), 0);

  try {
    await enregistrerEstimationSemaine({
      semaine,
      signature,
      prixCents: cents,
      methode,
      calculeLe: new Date().toISOString(),
    });
  } catch {
    // Le prix reste juste ; seule sa mémorisation a échoué.
  }

  return { cents, methode, ecartes: deFond.map((e) => e.name) };
}

/** Remplace UNE recette de la semaine par une autre, tirée du catalogue. */
export async function remplacerPosition(
  position: number,
  maintenant: Date = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!Number.isInteger(position) || position < 0 || position >= RECETTES_PAR_SEMAINE) {
    return { ok: false, error: "Position hors de la semaine." };
  }
  const semaine = semaineISO(maintenant);
  const actuelles = await lireSemaine(semaine);
  if (actuelles.length === 0) return { ok: false, error: "Aucune proposition cette semaine." };
  const cible = actuelles.find((r) => r.position === position);
  if (!cible) return { ok: false, error: "Position introuvable dans la semaine." };

  const gardees = actuelles.filter((r) => r.position !== position).map((r) => r.catalogRecipeId);
  const roleAttendu = (p: number): ((t: TypePlat | null) => boolean) =>
    p >= COMPOSITION.repas ? (t) => t === "dessert" : estRepas;
  const admis = roleAttendu(position);
  const exclues = [
    ...new Set([...(await dejaCuisinees()), ...gardees, ...actuelles.map((r) => r.catalogRecipeId)]),
  ];
  const graine = `${semaine}:${position}:${Date.now()}`;
  const [dispo, fichesGardees] = await Promise.all([
    candidates(graine, exclues),
    listerRecettesCatalogueParIds(gardees),
  ]);
  const pris = new Set(fichesGardees.flatMap((f) => f.ingredients.map((i) => i.canonical)));
  const compatibles = dispo.filter((c) => admis(c.type));
  const remplacante =
    compatibles.find((c) => c.distinctifs.length > 0 && !c.distinctifs.some((d) => pris.has(d))) ??
    compatibles[0];
  if (!remplacante) {
    return {
      ok: false,
      error:
        position >= COMPOSITION.repas
          ? "Plus aucun dessert à proposer."
          : "Plus aucun plat à proposer.",
    };
  }

  await definirPickSemaine(semaine, position, remplacante.id);
  return { ok: true };
}

/** Le rôle qu'une place attend : les trois premières portent un repas, la quatrième un dessert. */
export function roleDeLaPlace(position: number): "repas" | "dessert" {
  return position >= COMPOSITION.repas ? "dessert" : "repas";
}

export interface ApercuPlacement {
  titre: string;
  type: TypePlat | null;
  titreActuel: string;
  casseComposition: boolean;
  roleAttendu: "repas" | "dessert";
}

/** Ce qu'une proposition de l'assistant ferait, AVANT de la faire (SEM-03). */
export async function apercuPlacement(
  place: number,
  catalogRecipeId: number,
  maintenant: Date = new Date(),
): Promise<ApercuPlacement | { erreur: string }> {
  const position = positionEnBase(place);
  if (position === null) return { erreur: "Cette place n'existe pas dans la semaine." };

  const semaine = semaineISO(maintenant);
  const actuelles = await lireSemaine(semaine);
  const actuelle = actuelles.find((r) => r.position === position);
  if (!actuelle) return { erreur: "Aucune proposition à cette place cette semaine." };

  const cible = await lireRecetteCatalogueParId(catalogRecipeId);
  if (!cible) return { erreur: "Cette recette n'existe pas dans le catalogue." };

  const correction = cible.sourceUrl ? await lireTypeCorrectionParUrl(cible.sourceUrl) : null;
  const { type } = typeEffectif(estTypePlat(cible.typeEstime) ? cible.typeEstime : null, correction);
  const roleAttendu = roleDeLaPlace(position);
  const tientLeRole = roleAttendu === "dessert" ? type === "dessert" : estRepas(type);

  return {
    titre: cible.title,
    type,
    titreActuel: actuelle.titre,
    casseComposition: !tientLeRole,
    roleAttendu,
  };
}

/** Pose une recette PRÉCISE à une place de la semaine (SEM-03). */
export async function placerRecette(
  place: number,
  catalogRecipeId: number,
  maintenant: Date = new Date(),
): Promise<{ ok: true; titre: string } | { ok: false; error: string }> {
  const position = positionEnBase(place);
  if (position === null) return { ok: false, error: "Cette place n'existe pas dans la semaine." };

  const apercu = await apercuPlacement(place, catalogRecipeId, maintenant);
  if ("erreur" in apercu) return { ok: false, error: apercu.erreur };

  const semaine = semaineISO(maintenant);
  await definirPickSemaine(semaine, position, catalogRecipeId);
  return { ok: true, titre: apercu.titre };
}

/** Retire les quatre recettes et en propose quatre autres (SEM-03). */
export async function regenererSemaine(
  maintenant: Date = new Date(),
): Promise<{ ok: true; recettes: number } | { ok: false; error: string }> {
  const semaine = semaineISO(maintenant);
  const exclues = await dejaCuisinees();
  const graine = `${semaine}:regen:${Date.now()}`;
  const tirage = choisirQuatre(await candidates(graine, exclues), exclues, graine);
  if (tirage.recettes.length === 0) {
    return { ok: false, error: "Plus aucune recette à proposer pour l'instant." };
  }
  const now = new Date().toISOString();
  const lignes = tirage.recettes.map((r, position) => ({
    catalogRecipeId: r.id,
    position,
    createdAt: now,
  }));
  try {
    await remplacerTousLesPicksSemaine(semaine, lignes);
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `La nouvelle proposition n'a pas pu être enregistrée : ${cause}` };
  }
  return { ok: true, recettes: lignes.length };
}
