// lib/llm/modele.ts — le modèle réellement appelé : une variable d'environnement peut le
// changer, mais jamais pour un ancien modèle (Claude ou Gemini ≤ 2.5).
//
// POURQUOI : les variables d'environnement `BATCHCHEF_LLM_MODEL*`,
// `BATCHCHEF_MODELE_ASSISTANT` et `BATCHCHEF_MODELE_TRANSCRIPTION` l'emportent sur le code,
// et leur valeur ne se lit pas depuis l'extérieur. Une ancienne valeur oubliée ferait
// appeler un modèle obsolète ou d'un autre fournisseur sans que rien ne le dise.
// Ici elle est écartée, le défaut du code sert, et le journal serveur le dit (id de modèle
// seulement : ce n'est pas un secret).

const FAMILLES_ACCEPTEES = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.1-flash-lite",
  "gemini-4-argon",
  "gemini-3.5-transcribe",
] as const;

/** `true` si l'identifiant appartient aux familles Gemini actuelles acceptées. */
export function estModeleGemini(id: string): boolean {
  const propre = id.trim().toLowerCase();
  return FAMILLES_ACCEPTEES.some((famille) => propre === famille || propre.startsWith(`${famille}-`));
}

/** Valeur de la variable si elle est dans les familles Gemini acceptées, sinon le défaut du code. */
export function modeleChoisi(nomVariable: string, valeur: string | undefined, defaut: string): string {
  const brut = valeur?.trim();
  if (!brut) return defaut;
  if (estModeleGemini(brut)) return brut;
  console.warn(`[modele] ${nomVariable}="${brut}" n'est pas un modèle Gemini supporté : ignoré, ${defaut} utilisé.`);
  return defaut;
}
