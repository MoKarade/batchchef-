// lib/transcription.ts — transcription de la piste audio d'une vidéo (Gemini 3.5 Transcribe).
//
// Pourquoi un service et pas un modèle local : sur une recette, une transcription
// approximative est PIRE que pas de transcription. « 250 g » entendu « 150 g » entrerait
// dans la liste d'épicerie sans que rien ne le signale. Gemini 3.5 Transcribe en mode
// verbatim assure une transcription fidèle sur du français parlé vite.
//
// Seule la piste AUDIO monte ici — jamais la vidéo, comme pour les images.
//
// ⚠️ Ce module ne LÈVE JAMAIS d'exception vers l'import : une transcription est un BONUS.
// Qu'elle soit désactivée, en panne ou vide, la recette doit continuer de se construire à
// partir du texte à l'écran et de la description. D'où un état explicite plutôt qu'un throw.

import { GoogleGenAI, type Interactions } from "@google/genai";
import { modeleChoisi } from "./llm/modele";
import { executerAvecGardeBudgetIa } from "./llmUsage";

/** Modèle de transcription. Surchargeable : les noms de modèles bougent chez les fournisseurs. */
const MODELE_TRANSCRIPTION = modeleChoisi(
  "BATCHCHEF_MODELE_TRANSCRIPTION",
  process.env.BATCHCHEF_MODELE_TRANSCRIPTION,
  "gemini-3.5-transcribe",
);

/** Longueur maximale de transcription retenue (une recette parlée est courte). */
export const MAX_TRANSCRIPT_CHARS = 6000;

/** Délai au-delà duquel on abandonne la transcription plutôt que de faire attendre. */
const DELAI_MS = 45_000;

export type ResultatTranscription =
  /** Transcription obtenue. `texte` peut être vide si la vidéo est muette. */
  | { etat: "ok"; texte: string }
  /** Aucune clé configurée : l'intégration est ÉTEINTE, ce n'est pas une panne. */
  | { etat: "desactivee" }
  /** Échec réel, avec le motif tel que le fournisseur l'a dit. */
  | { etat: "echec"; motif: string };

/**
 * Transcrit un WAV.
 *
 * La distinction « désactivée » / « échec » compte : la première est un état de
 * configuration que Marc peut corriger en posant une clé, la seconde est un incident. Les
 * confondre sous un même « pas de transcription » rendrait l'un et l'autre invisibles.
 */
export async function transcrire(audio: Blob): Promise<ResultatTranscription> {
  const cle = process.env.GEMINI_API_KEY?.trim();
  if (!cle) return { etat: "desactivee" };

  try {
    const base64Audio = Buffer.from(await audio.arrayBuffer()).toString("base64");
    const mimeType = audio.type || "audio/wav";
    const estTranscribe = MODELE_TRANSCRIPTION.toLowerCase().startsWith("gemini-3.5-transcribe");
    const blocAudio: Interactions.AudioContent = {
      type: "audio",
      data: base64Audio,
      mime_type: mimeType,
    };
    const input: Interactions.Content[] = estTranscribe
      ? [blocAudio]
      : [
          {
            type: "text",
            text: "Transcris mot à mot en français l'audio de cette recette de cuisine, sans rien inventer ni résumer.",
          },
          blocAudio,
        ];
    const generationConfig: Interactions.GenerationConfig | undefined = estTranscribe
      ? { transcription_config: { mode: { type: "verbatim" } } }
      : undefined;

    const interaction = await executerAvecGardeBudgetIa({
      action: "transcription",
      model: MODELE_TRANSCRIPTION,
      execute: async () => {
        const res = await new GoogleGenAI({ apiKey: cle }).interactions.create(
          {
            model: MODELE_TRANSCRIPTION,
            input,
            ...(generationConfig ? { generation_config: generationConfig } : {}),
            store: false,
          },
          { timeout_ms: DELAI_MS },
        );
        return { result: res, usage: res.usage };
      },
    });

    const texte = (interaction.output_text ?? "").trim().slice(0, MAX_TRANSCRIPT_CHARS);
    return { etat: "ok", texte };
  } catch (err) {
    const brut = err instanceof Error ? err.message : String(err);
    return { etat: "echec", motif: extraireMessage(brut) };
  }
}

/** Tire un message lisible d'une réponse d'erreur, qu'elle soit en JSON ou en texte brut. */
export function extraireMessage(brut: string, maxChars = 200): string {
  const court = brut.trim().slice(0, maxChars);
  try {
    const objet = JSON.parse(brut) as { error?: { message?: unknown }; message?: unknown };
    const message = objet.error?.message ?? objet.message;
    if (typeof message === "string" && message.trim()) return message.trim().slice(0, maxChars);
  } catch {
    // Pas du JSON : le texte brut fait l'affaire, c'est déjà mieux que « échec ».
  }
  return court || "sans détail";
}
