// scripts/import-catalog-firestore.ts — importe le catalogue Marmiton nettoyé depuis
// `web/data/batchchef.seed.db` vers Cloud Firestore.
//
// Usage depuis `web/` :
//   npm run catalog:import:firestore
//
// Idempotent : réécrit `catalog_recipes`, `catalog_index` et `catalog_meta/stats` avec
// toutes les réparations de noms, d'unités, de portions, de types et de difficulté.

import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { getFirestoreDb } from "../lib/db/firestore";
import { viderCacheCatalogue } from "../lib/db/catalogueRepo";
import type { CatalogIngredientItem, CatalogIndexEntry, CatalogRecipeDoc } from "../lib/db/types";
import { compterEtapes, estimerDifficulte } from "../lib/difficulte";
import { reparerCanonique, reparerNom } from "../lib/ingredientsNoms";
import { nomRestaure, nomSansPrepositionFinale, uniteCorrigee, uniteReelle } from "../lib/ingredientsSource";
import { PLAFOND_RETRAITS, retraitsCatalogue, type RecetteCandidate } from "../lib/menageCatalogue";
import { nettoyerTexte } from "../lib/menageTexte";
import { noteSourcePerdue, portionsRecette, quantiteCorrigee, rendementRecette } from "../lib/quantitesSource";
import { normaliserPourRecherche } from "../lib/rechercheNormalisee";
import { tempsCorrige } from "../lib/tempsRecette";
import { classerRecette } from "../lib/typePlat";
import { normalizeQtyPourPortions } from "../lib/units";

const SEED = path.resolve(process.cwd(), "data", "batchchef.seed.db");
const DOCS_PAR_LOT = 250;
const INDEX_PAR_DOCUMENT = 400;

interface Correction {
  nom: string | null;
  unite: "unite" | null;
}

function construireCorrections(sqlite: DatabaseSync): Map<string, Correction> {
  const sources = new Map<number, string[]>();
  const unites = new Map<number, Set<string>>();
  for (const row of sqlite
    .prepare(
      "SELECT ingredient_master_id AS m, raw_text AS r, unit AS u FROM recipe_ingredient WHERE raw_text IS NOT NULL AND ingredient_master_id IS NOT NULL",
    )
    .all() as Array<{ m: number; r: string; u: string | null }>) {
    const liste = sources.get(row.m);
    if (liste) liste.push(row.r);
    else sources.set(row.m, [row.r]);
    if (row.u) {
      const vues = unites.get(row.m) ?? new Set<string>();
      vues.add(row.u);
      unites.set(row.m, vues);
    }
  }

  const map = new Map<string, Correction>();
  const conflitsNom = new Set<string>();
  const conflitsUnite = new Set<string>();
  for (const { i, n, c } of sqlite
    .prepare(
      "SELECT id AS i, display_name_fr AS n, canonical_name AS c FROM ingredient_master WHERE display_name_fr IS NOT NULL AND canonical_name IS NOT NULL",
    )
    .all() as Array<{ i: number; n: string; c: string }>) {
    const src = sources.get(i) ?? [];
    if (src.length === 0) continue;
    const cleProd = reparerCanonique(c);
    const nom =
      nettoyerTexte(nomSansPrepositionFinale(nomRestaure(reparerNom(n), src, [...(unites.get(i) ?? [])]))) ?? "";
    const unite = uniteCorrigee("g", src) ?? uniteCorrigee("ml", src);
    const deja = map.get(cleProd);
    if (!deja) {
      map.set(cleProd, { nom, unite });
      continue;
    }
    if (deja.nom !== nom) conflitsNom.add(cleProd);
    if (deja.unite !== unite) conflitsUnite.add(cleProd);
  }

  for (const k of conflitsNom) {
    const c = map.get(k);
    if (c) map.set(k, { nom: null, unite: c.unite });
  }
  for (const k of conflitsUnite) {
    const c = map.get(k);
    if (c) map.set(k, { nom: c.nom, unite: null });
  }
  return map;
}

type Row = Record<string, unknown>;
function numOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function viderCollection(nomCollection: string): Promise<void> {
  const db = getFirestoreDb();
  while (true) {
    const snap = await db.collection(nomCollection).limit(400).get();
    if (snap.empty) break;
    const wb = db.batch();
    for (const d of snap.docs) wb.delete(d.ref);
    await wb.commit();
  }
}

async function main(): Promise<void> {
  console.log("Lecture de", SEED);
  const sqlite = new DatabaseSync(SEED, { readOnly: true });

  const corr = construireCorrections(sqlite);
  const recipeRows = sqlite
    .prepare(
      "SELECT id, title, marmiton_url, image_url, servings, instructions, prep_time_min, cook_time_min FROM recipe ORDER BY id ASC",
    )
    .all() as Row[];

  const ingRows = sqlite
    .prepare(
      `SELECT ri.recipe_id, COALESCE(im.display_name_fr, ri.raw_text) AS name,
              COALESCE(im.canonical_name, LOWER(ri.raw_text)) AS canonical,
              ri.quantity_per_portion AS qty, ri.unit, ri.raw_text
       FROM recipe_ingredient ri
       LEFT JOIN ingredient_master im ON im.id = ri.ingredient_master_id`,
    )
    .all() as Row[];
  sqlite.close();

  const ingByRecipe = new Map<number, Row[]>();
  for (const r of ingRows) {
    const key = Number(r.recipe_id);
    const list = ingByRecipe.get(key) ?? [];
    list.push(r);
    ingByRecipe.set(key, list);
  }

  const candidates: RecetteCandidate[] = recipeRows
    .filter((r) => Boolean(r.marmiton_url))
    .map((r) => ({
      url: String(r.marmiton_url),
      titre: String(r.title ?? ""),
      instructions: String(r.instructions ?? ""),
      ingredients: (ingByRecipe.get(Number(r.id)) ?? []).map((i) => String(i.raw_text ?? "")),
    }));

  const retraits = retraitsCatalogue(candidates);
  if (retraits.length > PLAFOND_RETRAITS) {
    throw new Error(`Trop de retraits catalogue (${retraits.length} > ${PLAFOND_RETRAITS}) : import interrompu.`);
  }
  const urlsExclues = new Set(retraits.map((r) => r.url));
  console.log(`  ${recipeRows.length} recettes lues · ${urlsExclues.size} exclue(s) par ménage catalogue.`);

  const docs: CatalogRecipeDoc[] = [];
  const indexEntries: CatalogIndexEntry[] = [];
  let nextRecipeId = 1;
  let nextIngId = 1;

  for (const r of recipeRows) {
    const sourceUrl = r.marmiton_url ? String(r.marmiton_url) : null;
    if (sourceUrl && urlsExclues.has(sourceUrl)) continue;

    const catalogId = nextRecipeId++;
    const rawServings = Number(r.servings) > 0 ? Number(r.servings) : 1;
    const lignes = ingByRecipe.get(Number(r.id)) ?? [];
    const rendement = rendementRecette(lignes.map((l) => ({ raw: String(l.raw_text ?? ""), qpp: numOrNull(l.qty) })));
    const servings = portionsRecette(
      lignes.map((l) => ({ raw: String(l.raw_text ?? ""), qpp: numOrNull(l.qty) })),
      rawServings,
    );

    const title = (nettoyerTexte(String(r.title ?? "")) || "Sans titre").slice(0, 400);
    const instructions = nettoyerTexte(r.instructions ? String(r.instructions) : null);
    const prepMinutes = tempsCorrige(numOrNull(r.prep_time_min));
    const cuissonMinutes = tempsCorrige(numOrNull(r.cook_time_min));

    const ingredients: CatalogIngredientItem[] = [];
    for (const ing of lignes) {
      const verdict = quantiteCorrigee(
        { raw: String(ing.raw_text ?? ""), qpp: numOrNull(ing.qty), unite: ing.unit as string | null },
        rendement,
      );
      const qtySource = verdict.corriger ? verdict.qpp : numOrNull(ing.qty);
      const norm = normalizeQtyPourPortions(
        qtySource,
        uniteReelle(ing.unit as string | null, String(ing.raw_text ?? "")),
        servings,
        String(ing.raw_text ?? ""),
        String(ing.name ?? ""),
      );

      const canonical =
        reparerCanonique(String(ing.canonical ?? "").toLowerCase().trim()).slice(0, 120) || "ingredient";
      const correction = corr.get(canonical);
      const nameBase =
        nettoyerTexte(nomSansPrepositionFinale(correction?.nom ?? reparerNom(String(ing.name ?? "")))) || "ingrédient";
      const unit =
        correction?.unite && (norm.unit === "g" || norm.unit === "ml") ? correction.unite : norm.unit;

      ingredients.push({
        id: nextIngId++,
        catalogRecipeId: catalogId,
        name: nameBase.slice(0, 200),
        canonical,
        qty: norm.qty,
        unit,
        note: noteSourcePerdue(String(ing.raw_text ?? ""), norm.qty),
        nomRecherche: normaliserPourRecherche(nameBase),
      });
    }

    const typeEstime = classerRecette({
      titre: title,
      ingredients: ingredients.map((i) => i.canonical),
    }).type;
    const duree = (prepMinutes ?? 0) + (cuissonMinutes ?? 0);
    const difficulteEstimee = estimerDifficulte({
      ingredients: ingredients.length,
      etapes: compterEtapes(instructions),
      dureeMinutes: duree,
    }).etoiles;
    const titreRecherche = normaliserPourRecherche(title);

    docs.push({
      id: catalogId,
      title,
      sourceUrl,
      imageUrl: r.image_url ? String(r.image_url) : null,
      servings,
      instructions,
      prepMinutes,
      cuissonMinutes,
      typeEstime,
      difficulteEstimee,
      titreRecherche,
      ingredients,
    });

    const ingsUniques = new Map<string, { name: string; canonical: string; nomRecherche: string }>();
    for (const ing of ingredients) {
      const cle = `${ing.canonical}|${ing.nomRecherche}`;
      if (!ingsUniques.has(cle)) {
        ingsUniques.set(cle, { name: ing.name, canonical: ing.canonical, nomRecherche: ing.nomRecherche });
      }
    }
    indexEntries.push({
      id: catalogId,
      title,
      titreRecherche,
      sourceUrl,
      imageUrl: r.image_url ? String(r.image_url) : null,
      prepMinutes,
      cuissonMinutes,
      typeEstime,
      difficulteEstimee,
      ingredients: [...ingsUniques.values()],
    });
  }

  const indexOnly = process.argv.includes("--index-only");
  const db = getFirestoreDb();
  console.log("Nettoyage des anciens lots d'index Firestore…");
  await viderCollection("catalog_index");

  if (indexOnly) {
    console.log("Option --index-only : écriture des fiches ignorée.");
  } else {
    console.log(`Écriture de ${docs.length} fiches recettes vers Firestore…`);
    for (let i = 0; i < docs.length; i += DOCS_PAR_LOT) {
      const lot = docs.slice(i, i + DOCS_PAR_LOT);
      const wb = db.batch();
      for (const doc of lot) {
        wb.set(db.collection("catalog_recipes").doc(String(doc.id)), doc);
      }
      await wb.commit();
      const faites = Math.min(i + DOCS_PAR_LOT, docs.length);
      if (faites % 2000 === 0 || faites === docs.length) {
        console.log(`  fiches ${faites}/${docs.length}`);
      }
    }
  }

  const nbLotsIndex = Math.ceil(indexEntries.length / INDEX_PAR_DOCUMENT);
  console.log(`Écriture de ${nbLotsIndex} lots d'index…`);
  for (let chunk = 0; chunk < nbLotsIndex; chunk++) {
    const items = indexEntries.slice(chunk * INDEX_PAR_DOCUMENT, (chunk + 1) * INDEX_PAR_DOCUMENT);
    await db
      .collection("catalog_index")
      .doc(String(chunk).padStart(4, "0"))
      .set({ chunk, items });
  }

  await db.collection("catalog_meta").doc("stats").set({
    count: docs.length,
    updatedAt: new Date().toISOString(),
  });
  await db.collection("counters").doc("catalog_recipes").set({
    next: nextRecipeId - 1,
    updatedAt: new Date().toISOString(),
  });
  await db.collection("counters").doc("catalog_ingredients").set({
    next: nextIngId - 1,
    updatedAt: new Date().toISOString(),
  });

  viderCacheCatalogue();
  console.log(`✔ Catalogue Firestore importé : ${docs.length} recettes, ${nextIngId - 1} ingrédients.`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
