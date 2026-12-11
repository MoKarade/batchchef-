// lib/jetonsGoogle.ts — les jetons Google portés par le JWT de session.
//
// Seules les portées OIDC de base (`openid email profile`) sont demandées à la
// connexion : aucun écran « application non vérifiée » ni re-consentement forcé (`prompt`).
// Les constantes `PORTEE_TASKS` / `PORTEE_DRIVE_LECTURE` restent exportées pour les
// modules qui vérifient la présence d'un scope dans la session.

import type { Account } from "next-auth";
import type { JWT } from "next-auth/jwt";

/** Écriture dans Google Tasks — la liste d'épicerie cochable de BatchChef. */
export const PORTEE_TASKS = "https://www.googleapis.com/auth/tasks";

/** Lecture seule de Drive (historique écosystème, non demandée au login). */
export const PORTEE_DRIVE_LECTURE = "https://www.googleapis.com/auth/drive.readonly";

/**
 * Portées demandées à Google lors de la connexion : identité OIDC uniquement.
 */
export const PORTEES_GOOGLE = "openid email profile";

/** Paramètres passés au provider Google : aucune portée sensible ni `prompt: "consent"`. */
export const PARAMS_AUTORISATION = {
  scope: PORTEES_GOOGLE,
};

/**
 * Marge avant expiration : on renouvelle une minute d'avance plutôt qu'à la seconde,
 * pour qu'un appel lancé juste avant la limite n'arrive pas après.
 */
export const MARGE_EXPIRATION_MS = 60_000;

/** Fonction PURE — c'est la partie décidable, donc la partie testable. */
export function jetonExpire(expiresAt: number | undefined, maintenantMs: number): boolean {
  if (!expiresAt) return true; // pas d'échéance connue ⇒ on ne parie pas dessus
  return maintenantMs >= expiresAt * 1000 - MARGE_EXPIRATION_MS;
}

/** Rafraîchit le jeton d'accès via le refresh_token. Erreur → marque le jeton. */
async function rafraichirJetonGoogle(token: JWT): Promise<JWT> {
  try {
    if (!token.refreshToken) throw new Error("pas de refresh_token");
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID ?? "",
        client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
        grant_type: "refresh_token",
        refresh_token: token.refreshToken,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
      error?: string;
    };
    if (!res.ok || !data.access_token) throw new Error(data.error ?? `HTTP ${res.status}`);
    return {
      ...token,
      accessToken: data.access_token,
      expiresAt: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
      // Google ne renvoie pas toujours un nouveau refresh_token : garder l'ancien.
      refreshToken: data.refresh_token ?? token.refreshToken,
      // Efface une erreur précédente : un échec réseau ponctuel ne doit pas condamner
      // la session pour de bon.
      error: undefined,
    };
  } catch {
    return { ...token, error: "RefreshAccessTokenError" };
  }
}

/**
 * Met le jeton à jour : capture à la connexion, renouvellement ensuite.
 *
 * Appelée à l'identique par les quatre apps. Celle par laquelle on passe rafraîchit pour
 * toutes les autres — le cookie étant partagé, le jeton renouvelé leur profite aussitôt.
 */
export async function majJetonsGoogle(
  token: JWT,
  account: Account | null | undefined,
): Promise<JWT> {
  // Connexion initiale : `account` porte les jetons fraîchement émis par Google.
  if (account) {
    return {
      ...token,
      accessToken: account.access_token,
      refreshToken: account.refresh_token,
      expiresAt: typeof account.expires_at === "number" ? account.expires_at : undefined,
      scope: account.scope,
      error: undefined,
    };
  }
  // Aucun jeton dans la session (ex. session mintée avant ce changement) : rien à
  // renouveler, et surtout rien à inventer. `rafraichirJetonGoogle` marquera l'erreur,
  // que BatchChef traduit par « clique Reconnecter Google ».
  if (!jetonExpire(token.expiresAt, Date.now())) return token;
  return await rafraichirJetonGoogle(token);
}
