// lib/actionsInternes/commun.ts — outils PURS partagés par les Server Actions et les fonctions de travail.
//
// Module ORDINAIRE (pas de "use server") : rien d'ici n'est un point d'entrée appelable
// depuis le navigateur. Cf. le verrou tests/actionsSession.test.ts.

export type ActionResult = { ok: true } | { ok: false; error: string };

/**
 * Messages techniques anglais connus (réseau, URL, base de données) → une phrase simple.
 * Un message déjà écrit en français pour l'écran n'est jamais touché : seuls ces motifs
 * sont traduits, le reste passe tel quel.
 */
const MOTIFS_TECHNIQUES: ReadonlyArray<readonly [RegExp, string]> = [
  [/invalid url/i, "Ce lien n’a pas l’air valide. Vérifie-le et réessaie."],
  [
    /failed to fetch|fetch failed|networkerror|econnrefused|enotfound|etimedout|econnreset|socket hang up/i,
    "La connexion a échoué. Vérifie ta connexion et réessaie.",
  ],
  [
    /failed query|neondberror|connection terminated|connection timeout|too many connections|relation ".*" does not exist|deadline exceeded|unavailable|resource_exhausted/i,
    "La base de données ne répond pas pour le moment. Réessaie dans un instant.",
  ],
];

/** Remplace un message technique anglais connu par une phrase simple ; sinon le laisse tel quel. */
export function messageSimple(message: string): string {
  for (const [motif, phrase] of MOTIFS_TECHNIQUES) {
    if (motif.test(message)) return phrase;
  }
  return message;
}

/** Traduit une exception en échec honnête, jamais avalé. */
export function fail(err: unknown): ActionResult {
  return { ok: false, error: messageSimple(err instanceof Error ? err.message : String(err)) };
}

/** Recette référencée par un batch (erreur applicative Firestore ou code FK historique). */
export function isForeignKeyViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err.code === "23503" || err.code === "RECETTE_UTILISEE")
  );
}

/** Phrase simple pour une page web qu'on n'a pas pu lire (jamais de code HTTP à l'écran). */
export function messagePageInjoignable(status: number): string {
  if (status === 401 || status === 403 || status === 429) {
    return "Ce site refuse d’être lu. Essaie plutôt la capture d’écran de la recette.";
  }
  if (status === 404 || status === 410) {
    return "Cette page n’existe plus. Vérifie le lien.";
  }
  return "Cette page n’a pas pu être lue. Réessaie plus tard, ou essaie la capture d’écran.";
}
