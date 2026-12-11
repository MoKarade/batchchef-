// lib/llmUsage.ts — comptabilise le coût des appels LLM (bloc `usage` du summary hub).
// Enregistrement best-effort : la télémétrie ne doit JAMAIS interrompre un parse/estimation.

import { createEcosystemBusClient } from "@/lib/db/firestore";
import {
  enregistrerUsageLlmFirestore,
  lireCoutMoisLlmUsdFirestore,
  lireCoutTotalLlmUsdFirestore,
} from "@/lib/db/systemeRepo";
import {
  DEFAULT_APP_CAPS_CAD,
  DEFAULT_USD_TO_CAD,
  reserveAndRecordAiSpend,
} from "@/lib/mcp/mcp-core/index.mjs";

/** Plafond mensuel par défaut en CAD (3 $ CA / mois, aligné sur ecosystem-bus aiSpendGuard). */
export const PLAFOND_MENSUEL_IA_CAD_DEFAUT = DEFAULT_APP_CAPS_CAD.batchchef ?? 3;

/** Plafond mensuel par défaut en USD (2,14 $ US ≈ 3 $ CA / mois). */
export const PLAFOND_MENSUEL_IA_USD_DEFAUT =
  Math.round((PLAFOND_MENSUEL_IA_CAD_DEFAUT / DEFAULT_USD_TO_CAD) * 100) / 100;

/**
 * Retourne le plafond mensuel IA en USD (`3,50` par défaut, surchargeable via
 * `BATCHCHEF_LLM_BUDGET_MENSUEL_USD`). Toute valeur invalide ou <= 0 retombe sur le défaut.
 */
export function plafondMensuelIaUsd(
  valeur: string | undefined = process.env.BATCHCHEF_LLM_BUDGET_MENSUEL_USD,
): number {
  const brut = valeur?.trim();
  if (!brut) return PLAFOND_MENSUEL_IA_USD_DEFAUT;
  const n = Number(brut);
  if (!Number.isFinite(n) || n <= 0) return PLAFOND_MENSUEL_IA_USD_DEFAUT;
  return Math.round(n * 100) / 100;
}

export class ErreurBudgetIaDepasse extends Error {
  readonly depenseUsd: number;
  readonly plafondUsd: number;

  constructor(depenseUsd: number, plafondUsd: number) {
    const limite =
      plafondUsd === PLAFOND_MENSUEL_IA_USD_DEFAUT
        ? `max ${PLAFOND_MENSUEL_IA_CAD_DEFAUT} $ CA / mois`
        : `${plafondUsd.toFixed(2)} $ US / mois`;
    super(
      `Budget mensuel IA atteint (${limite}). Les fonctions IA reprendront le 1er du mois prochain.`,
    );
    this.name = "ErreurBudgetIaDepasse";
    this.depenseUsd = depenseUsd;
    this.plafondUsd = plafondUsd;
  }
}

/**
 * Vérifie que la dépense mensuelle IA est sous le plafond avant d'appeler Gemini.
 * Fail-closed : si Firestore est indisponible, refuse l'appel au lieu de laisser passer.
 */
export async function verifierBudgetMensuelIa(
  nowMs: number = Date.now(),
): Promise<{ depenseUsd: number; plafondUsd: number }> {
  const plafondUsd = plafondMensuelIaUsd();
  let depenseUsd: number;
  try {
    depenseUsd = await lireCoutMoisLlmUsdFirestore(nowMs);
  } catch {
    throw new Error(
      "Impossible de vérifier le budget mensuel IA pour le moment. Réessaie dans un instant.",
    );
  }
  if (depenseUsd >= plafondUsd) {
    throw new ErreurBudgetIaDepasse(depenseUsd, plafondUsd);
  }
  return { depenseUsd, plafondUsd };
}

/** Tarif d'un modèle, en USD par million de tokens. */
export interface Tarif {
  inputPerMTok: number;
  outputPerMTok: number;
  /** Lecture de cache, multiple du tarif d'entrée (défaut `MULT_LECTURE_CACHE`). */
  lectureCache?: number;
}

// Tarif par défaut : Gemini 3.5 Flash-Lite (le modèle du parse texte), override possible via env.
const TARIF_DEFAUT: Tarif = {
  inputPerMTok: Number(process.env.BATCHCHEF_LLM_PRICE_IN ?? 0.3),
  outputPerMTok: Number(process.env.BATCHCHEF_LLM_PRICE_OUT ?? 2.5),
};

// L'app n'appelle pas un seul modèle : le parse texte tourne sur Flash-Lite, la lecture d'une
// vidéo et l'assistant sur Gemini 3.8 Flash, et la transcription sur Gemini 3.5 Transcribe.
// Facturer le tout au même tarif fausserait le coût publié au hub. D'où cette table, indexée
// par PRÉFIXE d'identifiant. Ajouter une ligne ici dès qu'un nouveau modèle est utilisé.
const TARIFS: ReadonlyArray<readonly [string, Tarif]> = [
  ["gemini-3.5-flash-lite", { inputPerMTok: 0.3, outputPerMTok: 2.5, lectureCache: 0.1 }],
  ["gemini-3.1-flash-lite", { inputPerMTok: 0.25, outputPerMTok: 1.5, lectureCache: 0.1 }],
  ["gemini-3.8-flash", { inputPerMTok: 0.75, outputPerMTok: 3.75, lectureCache: 0.1 }],
  ["gemini-4-argon", { inputPerMTok: 2, outputPerMTok: 10, lectureCache: 0.05 }],
  ["gemini-3.5-transcribe", { inputPerMTok: 2, outputPerMTok: 12 }],
];

/**
 * Tarif d'un modèle. Modèle inconnu → tarif par défaut : c'est une SUPPOSITION, assumée
 * (le hub publie ce coût comme une estimation). Ajouter une ligne ci-dessus dès qu'un
 * nouveau modèle est utilisé, sinon son coût est compté à celui de Flash-Lite.
 */
export function tarifPourModele(model: string | null | undefined): Tarif {
  const id = (model ?? "").trim().toLowerCase();
  for (const [prefixe, tarif] of TARIFS) {
    if (id.startsWith(prefixe)) return tarif;
  }
  return TARIF_DEFAUT;
}

// Cache de prompts : une lecture de cache coûte 0,1 × l'entrée (ou `tarif.lectureCache`).
export const MULT_ECRITURE_CACHE = 1.25;
export const MULT_LECTURE_CACHE = 0.1;

/** Jetons de cache d'un appel (absents ou `null` = 0). */
export interface JetonsCache {
  ecriture?: number | null;
  lecture?: number | null;
}

/** Coût USD d'un appel à partir des tokens (fonction pure, testable). */
export function costUsd(
  inputTokens: number,
  outputTokens: number,
  tarif: Tarif = TARIF_DEFAUT,
  cache: JetonsCache = {},
): number {
  const ecriture = cache.ecriture ?? 0;
  const lecture = cache.lecture ?? 0;
  const c =
    (inputTokens / 1e6) * tarif.inputPerMTok +
    (ecriture / 1e6) * tarif.inputPerMTok * MULT_ECRITURE_CACHE +
    (lecture / 1e6) * tarif.inputPerMTok * (tarif.lectureCache ?? MULT_LECTURE_CACHE) +
    (outputTokens / 1e6) * tarif.outputPerMTok;
  return Math.round(c * 1e6) / 1e6; // 6 décimales : les fractions de cent comptent
}

export interface UsageLlm {
  total_input_tokens?: number | null;
  total_output_tokens?: number | null;
  total_cached_tokens?: number | null;
  total_thought_tokens?: number | null;
}

/**
 * D'où vient l'appel — « video » = lecture d'images extraites d'une vidéo, « assistant » =
 * un tour de la boucle du chatbot, « transcription » = piste audio d'une vidéo.
 */
export type LlmAction = "parse" | "verify" | "estimate" | "video" | "assistant" | "transcription";

/** Enregistre un appel LLM. Best-effort : avale ses propres erreurs (jamais bloquant). */
export async function recordLlmUsage(
  action: LlmAction,
  usage: UsageLlm | null | undefined,
  model: string,
): Promise<void> {
  try {
    const lecture = usage?.total_cached_tokens ?? 0;
    const inputNonCache = Math.max(0, (usage?.total_input_tokens ?? 0) - lecture);
    const outputTokens = (usage?.total_output_tokens ?? 0) + (usage?.total_thought_tokens ?? 0);
    const cache: JetonsCache = { ecriture: 0, lecture };
    // Une ligne par appel : seule trace en production du modèle réellement appelé et du cache
    // (la table ne stocke ni l'un ni l'autre). Aucun contenu, que des nombres et l'id du modèle.
    console.info(
      `[llmUsage] ${action} modele=${model} entree=${inputNonCache} sortie=${outputTokens} ` +
        `cache écrit=0 lu=${lecture}`,
    );
    await enregistrerUsageLlmFirestore({
      action,
      // Tout ce qui est parti au modèle en entrée : le cache en fait partie, il est seulement facturé moins cher.
      inputTokens: inputNonCache + lecture,
      outputTokens,
      costUsd: costUsd(inputNonCache, outputTokens, tarifPourModele(model), cache),
    });
  } catch {
    // Télémétrie non bloquante — on n'échoue jamais un import à cause du log de coût.
  }
}

/**
 * Exécute un appel Gemini sous double garde fail-closed :
 * 1) plafond local `verifierBudgetMensuelIa()`,
 * 2) réservation/comptabilisation atomique OCC dans `ecosystem-bus/governance/aiSpendGuard`
 *    (plafond app `batchchef`: 3 $ CA / mois, plafond global 30 $ CA / mois).
 */
export async function executerAvecGardeBudgetIa<T>(params: {
  action: LlmAction;
  model: string;
  estimatedCad?: number;
  nowMs?: number;
  execute: () => Promise<{ result: T; usage?: UsageLlm | null }>;
}): Promise<T> {
  const nowMs = params.nowMs ?? Date.now();
  const { plafondUsd } = await verifierBudgetMensuelIa(nowMs);
  let captured: { result: T; usage?: UsageLlm | null } | undefined;

  const outcome = await reserveAndRecordAiSpend({
    busFirestore: createEcosystemBusClient(),
    appId: "batchchef",
    model: params.model,
    estimatedCad: params.estimatedCad ?? 0.05,
    now: () => nowMs,
    execute: async () => {
      captured = await params.execute();
      const u = captured.usage;
      const lecture = u?.total_cached_tokens ?? 0;
      const inputTokens = Math.max(0, (u?.total_input_tokens ?? 0) - lecture);
      const outputTokens = (u?.total_output_tokens ?? 0) + (u?.total_thought_tokens ?? 0);
      return {
        usage: { inputTokens, outputTokens },
      };
    },
  });

  if (!outcome.ok) {
    throw new ErreurBudgetIaDepasse(outcome.budget?.appSpendCad ?? plafondUsd, plafondUsd);
  }
  if (!captured) {
    throw new Error("Réponse LLM manquante après validation du budget.");
  }

  await recordLlmUsage(params.action, captured.usage, params.model);
  return captured.result;
}

/**
 * Coût LLM cumulé en USD (arrondi au cent). BEST-EFFORT : si la base est indisponible,
 * renvoie 0 — le coût est un BONUS, il ne doit JAMAIS casser le summary hub.
 */
export async function totalLlmCostUsd(): Promise<number> {
  try {
    return await lireCoutTotalLlmUsdFirestore();
  } catch {
    return 0;
  }
}
