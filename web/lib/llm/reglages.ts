// lib/llm/reglages.ts — réglages d'appel propres à chaque modèle Gemini (Interactions API).
//
// POURQUOI : la réflexion est réglée via `thinking_level` sur `generation_config`.
// Un parse structuré ou une estimation n'a besoin que d'un niveau minimal sur Flash-Lite,
// alors que la lecture vidéo ou l'assistant garde une réflexion modérée ou légère.
//
// Un modèle inconnu (variable d'environnement qui pointe ailleurs) ne reçoit AUCUN réglage :
// mieux vaut un appel au comportement par défaut qu'un 400 sur un paramètre qu'il ne connaît pas.

import type { Interactions } from "@google/genai";

export interface ReglagesModele {
  thinking_level?: Interactions.ThinkingLevel;
}

/**
 * Extraction à la chaîne (parse, vérification, prix) : réflexion minimale sur Flash-Lite,
 * moyenne sur Gemini 3.8 Flash / Gemini 4 Argon (lecture de vidéo, plus complexe).
 */
export function reglagesExtraction(modele: string): ReglagesModele {
  const id = modele.trim().toLowerCase();
  if (id.startsWith("gemini-3.5-flash-lite") || id.startsWith("gemini-3.1-flash-lite")) {
    return { thinking_level: "minimal" };
  }
  if (id.startsWith("gemini-3.8-flash") || id.startsWith("gemini-4-argon")) {
    return { thinking_level: "medium" };
  }
  return {};
}

/** Conversation avec outils (assistant) : réflexion légère conservée. */
export function reglagesConversation(modele: string): ReglagesModele {
  const id = modele.trim().toLowerCase();
  if (
    id.startsWith("gemini-3.5-flash-lite") ||
    id.startsWith("gemini-3.1-flash-lite") ||
    id.startsWith("gemini-3.8-flash") ||
    id.startsWith("gemini-4-argon")
  ) {
    return { thinking_level: "low" };
  }
  return {};
}
