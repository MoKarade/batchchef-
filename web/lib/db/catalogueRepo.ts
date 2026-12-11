// lib/db/catalogueRepo.ts — accès Cloud Firestore pour le catalogue de découverte et les corrections de type.

import { createHash } from "node:crypto";
import { normaliserPourRecherche } from "@/lib/rechercheNormalisee";
import { estTypePlat, typeEffectif, type TypePlat } from "@/lib/typePlat";
import { getFirestoreDb } from "./firestore";
import type {
  CatalogIndexEntry,
  CatalogIndexIngredient,
  CatalogRecipeDoc,
  TypeCorrectionDoc,
} from "./types";

const COLL_RECIPES = "catalog_recipes";
const COLL_INDEX = "catalog_index";
const COLL_META = "catalog_meta";
const COLL_CORRECTIONS = "type_corrections";

const CACHE_TTL_MS = 60 * 60 * 1000;
let indexCache: { entries: CatalogIndexEntry[]; expiresAt: number } | null = null;

/** Vide le cache mémoire de l'index catalogue (utile après réimport ou dans les tests). */
export function viderCacheCatalogue(): void {
  indexCache = null;
}

function hashSourceUrl(sourceUrl: string): string {
  return createHash("sha256").update(sourceUrl).digest("hex").slice(0, 32);
}

/** Projette une fiche recette complète vers le format compact utilisé par l'index. */
function projeterFicheEnIndex(r: CatalogRecipeDoc): CatalogIndexEntry {
  const ingsUniques = new Map<string, CatalogIndexIngredient>();
  for (const ing of r.ingredients ?? []) {
    const cle = `${ing.canonical}|${ing.nomRecherche}`;
    if (!ingsUniques.has(cle)) {
      ingsUniques.set(cle, {
        name: ing.name,
        canonical: ing.canonical,
        nomRecherche: ing.nomRecherche,
      });
    }
  }
  return {
    id: r.id,
    title: r.title,
    titreRecherche: r.titreRecherche,
    sourceUrl: r.sourceUrl,
    imageUrl: r.imageUrl,
    prepMinutes: r.prepMinutes,
    cuissonMinutes: r.cuissonMinutes,
    typeEstime: r.typeEstime,
    difficulteEstimee: r.difficulteEstimee,
    ingredients: [...ingsUniques.values()],
  };
}

export async function lireIndexCatalogue(): Promise<CatalogIndexEntry[]> {
  if (indexCache && Date.now() < indexCache.expiresAt) {
    return indexCache.entries;
  }
  const db = getFirestoreDb();
  const [snap, stats] = await Promise.all([
    db.collection(COLL_INDEX).get(),
    db.collection(COLL_META).doc("stats").get(),
  ]);
  const docs = snap.docs
    .map((d) => ({ ordre: Number(d.data()?.chunk ?? d.id), items: (d.data()?.items ?? []) as CatalogIndexEntry[] }))
    .sort((a, b) => a.ordre - b.ordre);
  let entries = docs.flatMap((d) => d.items).sort((a, b) => a.id - b.id);

  const statsCount = stats.exists ? stats.data()?.count : undefined;
  const indexComplet =
    typeof statsCount === "number" && Number.isFinite(statsCount) && entries.length >= statsCount;

  if (!indexComplet) {
    const totalSnap = await db.collection(COLL_RECIPES).count().get();
    const totalFiches = totalSnap.data()?.count ?? 0;
    if (totalFiches > entries.length) {
      const recSnap = await db.collection(COLL_RECIPES).get();
      entries = recSnap.docs
        .map((d) => projeterFicheEnIndex(d.data() as CatalogRecipeDoc))
        .sort((a, b) => a.id - b.id);
    }
  }

  indexCache = { entries, expiresAt: Date.now() + CACHE_TTL_MS };
  return entries;
}

export async function compterCatalogueFirestore(): Promise<number> {
  if (indexCache && Date.now() < indexCache.expiresAt) {
    return indexCache.entries.length;
  }
  const db = getFirestoreDb();
  const stats = await db.collection(COLL_META).doc("stats").get();
  const count = stats.data()?.count;
  if (typeof count === "number" && Number.isFinite(count)) return count;
  const totalSnap = await db.collection(COLL_RECIPES).count().get();
  const totalFiches = totalSnap.data()?.count;
  if (typeof totalFiches === "number" && Number.isFinite(totalFiches) && totalFiches > 0) {
    return totalFiches;
  }
  return (await lireIndexCatalogue()).length;
}

export async function lireTypeCorrections(): Promise<Map<string, TypePlat | null>> {
  const snap = await getFirestoreDb().collection(COLL_CORRECTIONS).get();
  const map = new Map<string, TypePlat | null>();
  for (const d of snap.docs) {
    const data = d.data() as TypeCorrectionDoc;
    if (data.sourceUrl) {
      map.set(data.sourceUrl, estTypePlat(data.type) ? data.type : null);
    }
  }
  return map;
}

export async function lireTypeCorrectionParUrl(sourceUrl: string): Promise<{ type: TypePlat | null } | null> {
  const snap = await getFirestoreDb()
    .collection(COLL_CORRECTIONS)
    .doc(hashSourceUrl(sourceUrl))
    .get();
  if (!snap.exists) return null;
  const data = snap.data() as TypeCorrectionDoc;
  return { type: estTypePlat(data.type) ? data.type : null };
}

export async function ecrireTypeCorrection(sourceUrl: string, type: TypePlat | null): Promise<void> {
  const doc: TypeCorrectionDoc = {
    sourceUrl,
    type,
    createdAt: new Date().toISOString(),
  };
  await getFirestoreDb().collection(COLL_CORRECTIONS).doc(hashSourceUrl(sourceUrl)).set(doc);
}

export async function lireRecetteCatalogueParId(id: number): Promise<CatalogRecipeDoc | null> {
  const snap = await getFirestoreDb().collection(COLL_RECIPES).doc(String(id)).get();
  return snap.exists ? (snap.data() as CatalogRecipeDoc) : null;
}

export async function listerRecettesCatalogueParIds(ids: readonly number[]): Promise<CatalogRecipeDoc[]> {
  const uniques = [...new Set(ids)];
  if (uniques.length === 0) return [];
  const db = getFirestoreDb();
  const refs = uniques.map((id) => db.collection(COLL_RECIPES).doc(String(id)));
  const docs = await db.getAll(...refs);
  return docs.filter((d) => d.exists).map((d) => d.data() as CatalogRecipeDoc);
}

export function typeEffectifDeEntree(
  entree: Pick<CatalogIndexEntry, "typeEstime" | "sourceUrl">,
  corrections: ReadonlyMap<string, TypePlat | null>,
): { type: TypePlat | null; corrige: boolean } {
  const estime = estTypePlat(entree.typeEstime) ? entree.typeEstime : null;
  if (!entree.sourceUrl || !corrections.has(entree.sourceUrl)) {
    return typeEffectif(estime, null);
  }
  return typeEffectif(estime, { type: corrections.get(entree.sourceUrl) ?? null });
}

export async function rechercherCatalogue(opts: {
  q?: string;
  type?: string;
  difficulte?: number | null;
  page?: number;
  parPage?: number;
}): Promise<{
  items: Array<{
    id: number;
    title: string;
    imageUrl: string | null;
    prepMinutes: number | null;
    cuissonMinutes: number | null;
    type: TypePlat | null;
    difficulte: number | null;
  }>;
  total: number;
  page: number;
  totalPages: number;
}> {
  const [entries, corrections] = await Promise.all([lireIndexCatalogue(), lireTypeCorrections()]);
  const qn = opts.q ? normaliserPourRecherche(opts.q) : "";
  const filtreType = opts.type && estTypePlat(opts.type) ? opts.type : null;
  const filtreNonClasse = opts.type === "non-classe";
  const filtreDiff = opts.difficulte ?? null;

  const filtrees = entries.filter((r) => {
    if (qn) {
      const okTitre = r.titreRecherche.includes(qn);
      const okIng = r.ingredients.some((i) => i.nomRecherche.includes(qn));
      if (!okTitre && !okIng) return false;
    }
    if (filtreType || filtreNonClasse) {
      const eff = typeEffectifDeEntree(r, corrections).type;
      if (filtreType && eff !== filtreType) return false;
      if (filtreNonClasse && eff !== null) return false;
    }
    if (filtreDiff !== null && r.difficulteEstimee !== filtreDiff) return false;
    return true;
  });

  const parPage = opts.parPage ?? 30;
  const total = filtrees.length;
  const totalPages = Math.max(1, Math.ceil(total / parPage));
  const page = Math.min(Math.max(1, opts.page ?? 1), totalPages);
  const debut = (page - 1) * parPage;
  const items = filtrees.slice(debut, debut + parPage).map((r) => ({
    id: r.id,
    title: r.title,
    imageUrl: r.imageUrl,
    prepMinutes: r.prepMinutes,
    cuissonMinutes: r.cuissonMinutes,
    type: typeEffectifDeEntree(r, corrections).type,
    difficulte: r.difficulteEstimee,
  }));

  return { items, total, page, totalPages };
}

export async function chercherRecettesCataloguePourOutil(opts: {
  texte?: string;
  ingredients?: readonly string[];
  limite?: number;
}): Promise<CatalogIndexEntry[]> {
  const texteNorm = opts.texte ? normaliserPourRecherche(opts.texte) : "";
  const ingNorms = (opts.ingredients ?? []).map((i) => normaliserPourRecherche(i)).filter(Boolean);
  if (!texteNorm && ingNorms.length === 0) return [];

  const entries = await lireIndexCatalogue();
  const limite = opts.limite ?? 25;
  const trouvees: CatalogIndexEntry[] = [];
  for (const r of entries) {
    const okTitre = !texteNorm || r.titreRecherche.includes(texteNorm);
    const okIng =
      ingNorms.length === 0 ||
      ingNorms.some((ing) =>
        r.ingredients.some((ci) => ci.nomRecherche.includes(ing) || ci.canonical.includes(ing)),
      );
    if (okTitre && okIng) {
      trouvees.push(r);
      if (trouvees.length >= limite) break;
    }
  }
  return trouvees;
}

export async function ingredientsLesPlusUtilisesCatalogue(
  contient?: string,
  limite = 25,
): Promise<Array<{ nom: string; n: number }>> {
  const entries = await lireIndexCatalogue();
  const filtre = contient ? contient.trim().toLowerCase() : "";
  const comptes = new Map<string, number>();

  for (const r of entries) {
    for (const ing of r.ingredients) {
      if (filtre && !ing.canonical.toLowerCase().includes(filtre)) continue;
      comptes.set(ing.canonical, (comptes.get(ing.canonical) ?? 0) + 1);
    }
  }

  return [...comptes.entries()]
    .map(([nom, n]) => ({ nom, n }))
    .sort((a, b) => b.n - a.n || a.nom.localeCompare(b.nom, "fr"))
    .slice(0, limite);
}
