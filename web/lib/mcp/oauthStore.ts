// La seule mémoire de l'OAuth : les `jti` déjà consommés (usage unique, OAuth 2.1).
//
// Le module `oauth.ts` est PUR et reçoit ce `consommer` en paramètre — c'est ce qui permet
// de le tester sans base. Ici vit le seul effet de bord.

import { consommerJtiFirestore, purgerJtiExpiresFirestore } from "@/lib/db/systemeRepo";
import type { Consommer } from "./oauth";

/**
 * Marque un `jti` consommé. Rend `false` s'il l'était DÉJÀ — c'est un rejeu.
 * L'atomicité vient de la création conditionnelle `doc.create` côté Firestore.
 */
export const consommerJti: Consommer = async (jti, expireA) => {
  return consommerJtiFirestore(jti, new Date(expireA));
};

/**
 * Purge les lignes expirées. Best-effort — un échec ne doit jamais faire échouer
 * un échange de jeton.
 */
export async function purgerJtiExpires(): Promise<void> {
  try {
    await purgerJtiExpiresFirestore();
  } catch {
    // Purge cosmétique volontairement non bloquante.
  }
}
