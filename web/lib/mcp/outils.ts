// Ce que le MCP expose à Claude : lecture ET écriture (décision de Marc, 19/08/2026).
//
// ⚠️ Les écritures passent par les fonctions de TRAVAIL de l'app (`creerBatchInterne`,
// `cocherArticleInterne`, `ajouterDuCatalogueInterne`), jamais par du SQL réécrit ici. Deux
// implémentations d'une même règle, c'est une règle et demie : les garde-fous (ingrédients
// de fond écartés, estimation de prix, dédup du catalogue) doivent valoir pour un batch créé
// par Claude comme pour un batch créé au doigt.
//
// ⚠️ Ces fonctions ne portent PAS de contrôle d'accès — c'est voulu, et c'est pour ça
// qu'elles sont séparées des Server Actions. L'autorisation de CE chemin est le jeton
// `MCP_TOKEN`, vérifié dans `app/api/mcp/route.ts` AVANT d'arriver ici. Ne jamais appeler
// ces fonctions depuis un point d'entrée qui n'a pas fait sa propre preuve.
//
// Ce qui N'EST PAS exposé, volontairement : l'import d'une recette depuis une URL. Il coûte
// deux appels LLM et surtout il court-circuiterait l'écran de validation — or la règle du
// projet est « le LLM propose, le code valide, Marc confirme ». Un import sans relecture
// mettrait en base des quantités que personne n'a vues.

import {
  ajouterArticleBatch,
  lireBatchParId,
  listerBatchs as listerBatchsRepo,
  supprimerArticleBatch,
  supprimerBatchDoc,
} from "@/lib/db/batchsRepo";
import {
  chercherRecettesCataloguePourOutil,
  lireRecetteCatalogueParId,
} from "@/lib/db/catalogueRepo";
import {
  determinerBatchAvecHistorique,
  listerHistorique,
  terminerBatchAvecHistorique,
} from "@/lib/db/historiqueRepo";
import {
  chercherRecettesPerso,
  creerRecette,
  lireRecetteParId,
  listerRecettesParIds,
  supprimerRecette,
} from "@/lib/db/recettesRepo";
import { lireEstimationSemaine } from "@/lib/db/semaineRepo";
import { formatQty } from "@/lib/aggregate";
import { formatMontant, progressionCourses } from "@/lib/courses";
import { semaineISO } from "@/lib/semaine";
import { semaineCourante } from "@/lib/semaineDb";
import { ajouterDuCatalogueInterne } from "@/lib/actionsInternes/catalogue";
import { cocherArticleInterne } from "@/lib/actionsInternes/courses";
import { creerBatchInterne } from "@/lib/actionsInternes/batch";
import type { UniteMesure } from "@/lib/db/types";
import { resultatOutil } from "./protocole";

// Ce que ces fonctions EXÉCUTENT est annoncé dans `declarations.ts` — un fichier de données
// pures, qui se teste sans démarrer une moitié de Next. La correspondance dans les deux sens
// (rien d'annoncé qui ne s'exécute, rien qui s'exécute sans être annoncé) est verrouillée par
// `tests/mcp.test.ts`.

/** Bornes des résultats : un outil rend peu de lignes, sinon le contexte explose. */
const MAX_RESULTATS = 25;
const MAX_CARACTERES = 6000;

function borner(texte: string): string {
  return texte.length <= MAX_CARACTERES
    ? texte
    : `${texte.slice(0, MAX_CARACTERES)}\n[…] Résultat tronqué : la suite n'a pas été lue.`;
}

/** Un identifiant se REFUSE, il ne se borne pas (cf. docs/LESSONS.md, 19/08). */
function idValide(n: unknown): number | null {
  const v = typeof n === "number" ? n : typeof n === "string" ? Number(n) : NaN;
  return Number.isInteger(v) && v > 0 ? v : null;
}

function chaines(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [
    ...new Set(
      v.filter((x): x is string => typeof x === "string").map((s) => s.trim().toLowerCase()).filter(Boolean),
    ),
  ];
}

async function chercherRecettes(a: Record<string, unknown>): Promise<string> {
  const ingredients = chaines(a.ingredients);
  const texte = typeof a.texte === "string" ? a.texte.trim() : "";
  if (ingredients.length === 0 && !texte) return "Donne des ingrédients ou un texte à chercher.";
  const source =
    a.source === "catalogue" || a.source === "mes-recettes" ? a.source : ("tout" as const);
  const sources: ReadonlyArray<"catalogue" | "mes-recettes"> =
    source === "tout" ? ["mes-recettes", "catalogue"] : [source];

  const lignes: string[] = [];
  for (const src of sources) {
    const trouvees =
      src === "catalogue"
        ? await chercherRecettesCataloguePourOutil({
            texte: texte || undefined,
            ingredients,
            limite: MAX_RESULTATS,
          })
        : await chercherRecettesPerso({
            texte: texte || undefined,
            ingredients,
            limite: MAX_RESULTATS,
          });
    if (trouvees.length === 0) continue;

    for (const t of trouvees) {
      const couverts = ingredients.filter((d) =>
        t.ingredients.some((i) => i.canonical.includes(d) || i.nomRecherche.includes(d)),
      );
      const manquants = t.ingredients
        .filter((i) => !ingredients.some((d) => i.canonical.includes(d) || i.nomRecherche.includes(d)))
        .map((i) => i.name);
      lignes.push(
        `- [${src} #${t.id}] ${t.title} — couvre ${couverts.length}/${ingredients.length || "?"} ; ` +
          (manquants.length === 0
            ? "rien ne manque"
            : `manque ${manquants.length} : ${manquants.slice(0, 8).join(", ")}${manquants.length > 8 ? "…" : ""}`),
      );
    }
  }
  return lignes.length === 0 ? "Aucune recette ne correspond." : lignes.join("\n");
}

async function lireRecette(a: Record<string, unknown>): Promise<string> {
  const id = idValide(a.id);
  if (id === null) return "Identifiant invalide : donne le numéro rendu par la recherche.";
  if (a.source !== "catalogue" && a.source !== "mes-recettes") {
    return "Source invalide : « catalogue » ou « mes-recettes ».";
  }
  const cat = a.source === "catalogue";
  const r = cat ? await lireRecetteCatalogueParId(id) : await lireRecetteParId(id);
  if (!r) return `Aucune recette #${id} dans ${cat ? "le catalogue" : "les recettes de Marc"}.`;

  return [
    `${r.title} (pour ${r.servings} portions)`,
    "Ingrédients :",
    ...r.ingredients.map((i) => `  - ${i.name} : ${formatQty(i.qty, i.unit)}${i.note ? ` (${i.note})` : ""}`),
    r.instructions ? `Préparation :\n${r.instructions}` : "Préparation : non enregistrée.",
  ].join("\n");
}

async function listerBatchs(): Promise<string> {
  const batchs = (await listerBatchsRepo()).slice(0, MAX_RESULTATS);
  if (batchs.length === 0) return "Aucun batch.";
  const recipeIds = [...new Set(batchs.flatMap((b) => b.recipes.map((r) => r.recipeId)))];
  const recettes = await listerRecettesParIds(recipeIds);
  const titres = new Map(recettes.map((r) => [r.id, r.title]));

  return batchs
    .map((b) => {
      const siennes = b.recipes.map((r) => `${titres.get(r.recipeId) ?? `#${r.recipeId}`} (${r.portions} portions)`);
      const siens = b.shoppingItems;
      const total = siens.reduce((s, x) => s + (x.estCost ?? 0), 0);
      const pris = siens.filter((x) => x.checked).length;
      return (
        `- Batch #${b.id} « ${b.name} » — statut : ${b.status} ; ` +
        `${siennes.join(", ") || "aucune recette"} ; ` +
        `épicerie ${pris}/${siens.length} pris, ${formatMontant(total)} estimé`
      );
    })
    .join("\n");
}

async function lireListeEpicerie(a: Record<string, unknown>): Promise<string> {
  const batchId = idValide(a.batchId);
  if (batchId === null) return "Identifiant de batch invalide.";
  const batch = await lireBatchParId(batchId);
  if (!batch) return `Aucun batch #${batchId}.`;
  const articles = batch.shoppingItems;
  if (articles.length === 0) return `Batch « ${batch.name} » : liste vide.`;

  const p = progressionCourses(articles.map((x) => ({ checked: x.checked, estCost: x.estCost })));
  return [
    `Batch « ${batch.name} » — ${p.pris}/${p.total} pris, reste ${formatMontant(p.restantEstime)} estimé${p.montantIncomplet ? "+ (des articles n'ont pas de prix estimé)" : ""}`,
    ...articles.map(
      (x) => `  ${x.checked ? "[pris]" : "[    ]"} #${x.id} ${x.name} — ${formatQty(x.qty, x.unit)}`,
    ),
  ].join("\n");
}

async function creerBatch(a: Record<string, unknown>): Promise<{ texte: string; echec: boolean }> {
  const nom = typeof a.nom === "string" ? a.nom.trim() : "";
  if (!nom) return { texte: "Donne un nom au batch.", echec: true };
  const brut = Array.isArray(a.recettes) ? a.recettes : [];
  const selections: Array<{ recipeId: number; portions: number }> = [];
  for (const r of brut) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    const id = idValide(o.id);
    const portions = idValide(o.portions);
    if (id === null || portions === null) {
      return { texte: "Chaque recette veut un `id` et des `portions` entiers positifs.", echec: true };
    }
    selections.push({ recipeId: id, portions });
  }
  if (selections.length === 0) return { texte: "Choisis au moins une recette.", echec: true };

  // On passe par le TRAVAIL de l'app : ses garde-fous valent pour Claude comme pour Marc.
  const res = await creerBatchInterne({ name: nom, selections });
  if (!res.ok) return { texte: res.error, echec: true };
  return {
    texte:
      `Batch #${res.id} « ${nom} » créé avec ${selections.length} recette(s).` +
      (res.estimationError
        ? ` ⚠️ L'estimation de prix a échoué (${res.estimationError}) : un filet de secours a servi, les prix sont plus grossiers que d'habitude.`
        : ""),
    echec: false,
  };
}

async function ajouterDuCatalogue(a: Record<string, unknown>): Promise<{ texte: string; echec: boolean }> {
  const ids = (Array.isArray(a.ids) ? a.ids : []).map(idValide).filter((x): x is number => x !== null);
  if (ids.length === 0) return { texte: "Donne au moins un identifiant de recette du catalogue.", echec: true };
  const res = await ajouterDuCatalogueInterne(ids);
  if (!res.ok) return { texte: res.error, echec: true };
  // Les chiffres viennent de l'action, pas d'une supposition : « 3 traitées » ne dit pas
  // combien ont VRAIMENT été ajoutées.
  return {
    texte: `${res.added ?? 0} recette(s) ajoutée(s) à la bibliothèque, ${res.skipped ?? 0} déjà présente(s).`,
    echec: false,
  };
}

async function cocherArticle(a: Record<string, unknown>): Promise<{ texte: string; echec: boolean }> {
  const id = idValide(a.articleId);
  if (id === null) return { texte: "Identifiant d'article invalide.", echec: true };
  if (typeof a.pris !== "boolean") return { texte: "`pris` doit être true ou false.", echec: true };
  const res = await cocherArticleInterne(id, a.pris);
  if (!res.ok) return { texte: res.error, echec: true };
  return { texte: `Article #${id} marqué ${a.pris ? "pris" : "à prendre"}.`, echec: false };
}

async function lireSemaineCourante(): Promise<string> {
  const semaine = semaineISO(new Date());
  const [data, est] = await Promise.all([semaineCourante(), lireEstimationSemaine(semaine)]);
  if (data.recettes.length === 0) return `Semaine ${data.semaine} : aucune suggestion disponible.`;
  const budgetTxt = est ? ` · budget estimé ${(est.prixCents / 100).toFixed(2)} $` : "";
  return [
    `Semaine ${data.semaine}${budgetTxt}`,
    ...data.recettes.map(
      (r) => `- [catalogue #${r.catalogRecipeId}] ${r.titre}${r.type ? ` (${r.type})` : ""}`,
    ),
  ].join("\n");
}

async function gererBatch(a: Record<string, unknown>): Promise<{ texte: string; echec: boolean }> {
  const batchId = idValide(a.batchId);
  if (batchId === null) return { texte: "Identifiant de batch invalide.", echec: true };
  const action = String(a.action ?? "");
  const batch = await lireBatchParId(batchId);
  if (!batch) return { texte: `Batch #${batchId} introuvable.`, echec: true };

  if (action === "supprimer") {
    await supprimerBatchDoc(batchId);
    return { texte: `Batch #${batchId} « ${batch.name} » supprimé.`, echec: false };
  }

  if (action === "statut") {
    const statut = String(a.statut ?? "");
    if (!["planifie", "courses", "cuisine", "termine"].includes(statut)) {
      return { texte: "Statut invalide (planifie, courses, cuisine ou termine).", echec: true };
    }
    if (statut === "termine") {
      const recs = await listerRecettesParIds(batch.recipeIds);
      const map = new Map(recs.map((r) => [r.id, { title: r.title, sourceUrl: r.sourceUrl }]));
      await terminerBatchAvecHistorique(batchId, map);
    } else {
      await determinerBatchAvecHistorique(batchId, statut as "planifie" | "courses" | "cuisine");
    }
    return { texte: `Batch #${batchId} « ${batch.name} » passé à « ${statut} ».`, echec: false };
  }

  return { texte: "Action invalide (`statut` ou `supprimer`).", echec: true };
}

async function gererEpicerie(a: Record<string, unknown>): Promise<{ texte: string; echec: boolean }> {
  const action = String(a.action ?? "");
  if (action === "supprimer") {
    const itemId = idValide(a.articleId);
    if (itemId === null) return { texte: "articleId invalide.", echec: true };
    const ok = await supprimerArticleBatch(itemId);
    return ok
      ? { texte: `Article #${itemId} retiré de la liste.`, echec: false }
      : { texte: `Article #${itemId} introuvable.`, echec: true };
  }

  const batchId = idValide(a.batchId);
  if (batchId === null) return { texte: "batchId invalide.", echec: true };
  const batch = await lireBatchParId(batchId);
  if (!batch) return { texte: `Batch #${batchId} introuvable.`, echec: true };

  if (action === "ajouter") {
    const nom = typeof a.nom === "string" ? a.nom.trim() : "";
    if (!nom) return { texte: "Donne un `nom` à l'article.", echec: true };
    const qty = typeof a.qty === "number" && Number.isFinite(a.qty) && a.qty > 0 ? a.qty : null;
    const unitRaw = typeof a.unit === "string" ? a.unit : null;
    const unit: UniteMesure = qty !== null && (unitRaw === "g" || unitRaw === "ml" || unitRaw === "unite") ? unitRaw : null;
    const estCost = typeof a.estCost === "number" && Number.isFinite(a.estCost) && a.estCost >= 0 ? a.estCost : null;
    const added = await ajouterArticleBatch(batchId, {
      name: nom,
      canonical: nom.toLowerCase(),
      qty,
      unit,
      estCost,
    });
    return added
      ? { texte: `Article #${added.id} « ${nom} » ajouté au batch #${batchId}.`, echec: false }
      : { texte: "Impossible d'ajouter l'article.", echec: true };
  }

  if (action === "cocher_tout") {
    const pris = typeof a.pris === "boolean" ? a.pris : true;
    const targets = batch.shoppingItems.filter((i) => i.checked !== pris);
    for (const item of targets) {
      await cocherArticleInterne(item.id, pris);
    }
    return {
      texte: `${targets.length} article(s) du batch #${batchId} marqué(s) ${pris ? "pris" : "à prendre"}.`,
      echec: false,
    };
  }

  return { texte: "Action épicerie invalide (`ajouter`, `supprimer` ou `cocher_tout`).", echec: true };
}

async function gererRecette(a: Record<string, unknown>): Promise<{ texte: string; echec: boolean }> {
  const action = String(a.action ?? "");
  if (action === "supprimer") {
    const recipeId = idValide(a.recipeId);
    if (recipeId === null) return { texte: "recipeId invalide.", echec: true };
    await supprimerRecette(recipeId);
    return { texte: `Recette #${recipeId} supprimée.`, echec: false };
  }

  if (action === "creer") {
    const titre = typeof a.titre === "string" ? a.titre.trim() : "";
    if (!titre) return { texte: "Donne un `titre` à la recette.", echec: true };
    const servings = idValide(a.servings) ?? 4;
    const rawIngs = Array.isArray(a.ingredients) ? a.ingredients : [];
    const ingredients = rawIngs
      .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
      .map((i) => {
        const name = String(i.name ?? "").trim();
        const qty = typeof i.qty === "number" && Number.isFinite(i.qty) && i.qty > 0 ? i.qty : null;
        const unitRaw = typeof i.unit === "string" ? i.unit : null;
        const unit: UniteMesure = qty !== null && (unitRaw === "g" || unitRaw === "ml" || unitRaw === "unite") ? unitRaw : null;
        return {
          name,
          canonical: name.toLowerCase(),
          qty,
          unit,
          note: typeof i.note === "string" ? i.note.trim() || null : null,
        };
      })
      .filter((i) => i.name.length > 0);
    const created = await creerRecette({
      title: titre,
      origine: "mcp",
      servings,
      instructions: typeof a.instructions === "string" ? a.instructions.trim() || null : null,
      ingredients,
    });
    return {
      texte: `Recette #${created.id} « ${created.title} » ajoutée (${servings} portions, ${ingredients.length} ingrédients).`,
      echec: false,
    };
  }

  return { texte: "Action recette invalide (`creer` ou `supprimer`).", echec: true };
}

async function lireHistorique(a: Record<string, unknown>): Promise<string> {
  const limitRaw = typeof a.limit === "number" ? a.limit : 20;
  const limit = Math.max(1, Math.min(MAX_RESULTATS, Math.floor(limitRaw)));
  const items = (await listerHistorique()).slice(0, limit);
  if (items.length === 0) return "Aucun repas cuisiné dans l'historique.";
  return items
    .map(
      (h) =>
        `- ${h.cuisineLe.slice(0, 10)} — ${h.titre} (${h.portions} portions${h.nomBatch ? ` · ${h.nomBatch}` : ""})`,
    )
    .join("\n");
}

/**
 * Exécute un outil. Une panne est RENDUE comme résultat d'outil (`isError`), jamais lancée :
 * le modèle peut alors le dire ou reformuler, là où une exception couperait la conversation.
 */
export async function executerOutilMcp(
  nom: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    switch (nom) {
      case "batchchef_chercher_recettes":
        return resultatOutil(borner(await chercherRecettes(args)));
      case "batchchef_lire_recette":
        return resultatOutil(borner(await lireRecette(args)));
      case "batchchef_lister_batchs":
        return resultatOutil(borner(await listerBatchs()));
      case "batchchef_lire_liste_epicerie":
        return resultatOutil(borner(await lireListeEpicerie(args)));
      case "batchchef_creer_batch": {
        const r = await creerBatch(args);
        return resultatOutil(r.texte, r.echec);
      }
      case "batchchef_ajouter_recette_du_catalogue": {
        const r = await ajouterDuCatalogue(args);
        return resultatOutil(r.texte, r.echec);
      }
      case "batchchef_cocher_article": {
        const r = await cocherArticle(args);
        return resultatOutil(r.texte, r.echec);
      }
      case "batchchef_semaine":
        return resultatOutil(borner(await lireSemaineCourante()));
      case "batchchef_gerer_batch": {
        const r = await gererBatch(args);
        return resultatOutil(r.texte, r.echec);
      }
      case "batchchef_gerer_epicerie": {
        const r = await gererEpicerie(args);
        return resultatOutil(r.texte, r.echec);
      }
      case "batchchef_gerer_recette": {
        const r = await gererRecette(args);
        return resultatOutil(r.texte, r.echec);
      }
      case "batchchef_historique":
        return resultatOutil(borner(await lireHistorique(args)));
      default:
        return resultatOutil(`Outil inconnu : ${nom}.`, true);
    }
  } catch (err) {
    return resultatOutil(
      `L'outil ${nom} a échoué : ${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
}
