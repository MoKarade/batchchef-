// Page de consentement OAuth : la seule chose que Marc voit au branchement du connecteur.
// Délègue le rendu et le CSP au socle partagé mcp-core (`renderConsentHtml` + `OAUTH_CONSENT_CSP`).

import { NextResponse } from "next/server";
import { ErreurOAuth } from "@/lib/mcp/oauth";
import { etatOAuth } from "@/lib/mcp/oauthConfig";
import { noterEchec, porteFermee, PLAFOND_ECHECS } from "@/lib/mcp/oauthPlafond";
import { OAUTH_CONSENT_CSP, mcpCorsHeaders, renderConsentHtml } from "@/lib/mcp/mcp-core/index.mjs";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const HEADERS_OAUTH = mcpCorsHeaders();
const HTML = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": OAUTH_CONSENT_CSP,
  ...NO_STORE,
} as const;

export function OPTIONS(): NextResponse {
  return new NextResponse(null, { status: 204, headers: HEADERS_OAUTH });
}

function page(champs: Record<string, string>, erreur?: string): string {
  return renderConsentHtml("BatchChef", champs, erreur);
}

/** Les paramètres à reconduire du GET vers le POST, tels quels. */
const PARAMS = ["client_id", "redirect_uri", "code_challenge", "code_challenge_method", "response_type", "state", "scope"];

function reponseErreur(err: unknown): NextResponse {
  if (err instanceof ErreurOAuth) {
    return NextResponse.json(
      { error: err.code, error_description: err.message },
      { status: err.status, headers: HEADERS_OAUTH },
    );
  }
  throw err;
}

export function GET(request: Request): NextResponse {
  const { fournisseur, motif } = etatOAuth(request);
  if (!fournisseur) return NextResponse.json({ error: motif }, { status: 503, headers: HEADERS_OAUTH });

  const q = new URL(request.url).searchParams;
  try {
    fournisseur.validerDemandeAutorisation({
      response_type: q.get("response_type") ?? undefined,
      client_id: q.get("client_id") ?? undefined,
      redirect_uri: q.get("redirect_uri") ?? undefined,
      code_challenge: q.get("code_challenge") ?? undefined,
      code_challenge_method: q.get("code_challenge_method") ?? undefined,
    });
  } catch (err) {
    return reponseErreur(err);
  }

  const champs: Record<string, string> = {};
  for (const p of PARAMS) {
    const v = q.get(p);
    if (v !== null) champs[p] = v;
  }
  return new NextResponse(page(champs), { headers: HTML });
}

export async function POST(request: Request): Promise<NextResponse> {
  const { fournisseur, motif } = etatOAuth(request);
  if (!fournisseur) return NextResponse.json({ error: motif }, { status: 503, headers: HEADERS_OAUTH });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Formulaire illisible." },
      { status: 400, headers: HEADERS_OAUTH },
    );
  }
  const lire = (n: string): string => {
    const v = form.get(n);
    return typeof v === "string" ? v : "";
  };

  const champs: Record<string, string> = {};
  for (const p of PARAMS) {
    const v = lire(p);
    if (v) champs[p] = v;
  }

  const maintenant = new Date();
  // Le plafond vit en base. Si la base ne répond pas, on FERME — un plafond qui s'ouvre
  // quand son compteur tombe en panne ne protège rien, et c'est exactement le moment où
  // quelqu'un le ferait tomber. Le message dit ce qui se passe : sans lui, Marc reçoit un
  // 500 nu au moment précis où il essaie de se connecter, et rien ne lui indique que ce
  // n'est pas sa clé.
  let ferme: boolean;
  try {
    ferme = await porteFermee(maintenant);
  } catch {
    return new NextResponse(
      page(champs, "La base ne répond pas : impossible de vérifier le plafond de tentatives, donc l'autorisation est refusée par prudence. Réessaie dans un moment."),
      { status: 503, headers: HTML },
    );
  }
  if (ferme) {
    // Volontairement une page, pas une redirection : c'est Marc qui regarde, et il doit
    // comprendre que ce n'est pas sa clé qui est en cause mais le plafond.
    return new NextResponse(
      page(champs, `Trop de tentatives ratées (${PLAFOND_ECHECS} par heure). Réessaie à l'heure suivante.`),
      { status: 429, headers: HTML },
    );
  }

  try {
    fournisseur.validerDemandeAutorisation({
      response_type: lire("response_type"),
      client_id: lire("client_id"),
      redirect_uri: lire("redirect_uri"),
      code_challenge: lire("code_challenge"),
      code_challenge_method: lire("code_challenge_method"),
    });
    const code = fournisseur.autoriser({
      clientId: lire("client_id"),
      redirectUri: lire("redirect_uri"),
      codeChallenge: lire("code_challenge"),
      cleFournie: lire("cle"),
    });
    const cible = new URL(lire("redirect_uri"));
    cible.searchParams.set("code", code);
    cible.searchParams.set("iss", fournisseur.metadonneesServeur().issuer);
    const state = lire("state");
    if (state) cible.searchParams.set("state", state);
    return NextResponse.redirect(cible.toString(), { status: 302, headers: NO_STORE });
  } catch (err) {
    if (err instanceof ErreurOAuth && err.code === "access_denied") {
      await noterEchec(maintenant);
      // On réaffiche le formulaire : une redirection perdrait les paramètres et Marc
      // devrait recommencer tout le branchement pour une faute de frappe.
      return new NextResponse(page(champs, "Clé d'accès invalide."), { status: 403, headers: HTML });
    }
    return reponseErreur(err);
  }
}
