// Plafond de tentatives sur la page de consentement OAuth.

import { lireEchecsOauthFirestore, noterEchecOauthFirestore } from "@/lib/db/systemeRepo";

/** Échecs tolérés par fenêtre. Au-delà, la porte se ferme jusqu'à la fenêtre suivante. */
export const PLAFOND_ECHECS = 10;

/** Fenêtre d'une heure. PURE : l'instant est un paramètre, sinon le passage d'heure est intestable. */
export function fenetreDe(instant: Date): string {
  return instant.toISOString().slice(0, 13); // "AAAA-MM-JJTHH"
}

/** Le plafond est-il atteint pour cette fenêtre ? */
export async function porteFermee(instant: Date): Promise<boolean> {
  return (await lireEchecsOauthFirestore(fenetreDe(instant))) >= PLAFOND_ECHECS;
}

/** Enregistre UN échec. Incrément atomique : deux tentatives simultanées comptent pour deux. */
export async function noterEchec(instant: Date): Promise<void> {
  await noterEchecOauthFirestore(fenetreDe(instant));
}
