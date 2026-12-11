// Endpoint de jetons OAuth 2.1 : `authorization_code` (avec PKCE) et `refresh_token`
// (avec rotation — l'ancien jeton est invalidé à chaque usage).

import { NextResponse } from "next/server";
import { ErreurOAuth } from "@/lib/mcp/oauth";
import { etatOAuth } from "@/lib/mcp/oauthConfig";
import { consommerJti, purgerJtiExpires } from "@/lib/mcp/oauthStore";
import { mcpCorsHeaders } from "@/lib/mcp/mcp-core/index.mjs";

export const dynamic = "force-dynamic";

const HEADERS_OAUTH = mcpCorsHeaders();

export function OPTIONS(): NextResponse {
  return new NextResponse(null, { status: 204, headers: HEADERS_OAUTH });
}

const texte = (v: FormDataEntryValue | null): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

function extraireBasicAuth(request: Request): { clientId?: string; clientSecret?: string } {
  const hdr = request.headers.get("authorization") ?? "";
  if (!/^Basic\s+/i.test(hdr)) return {};
  try {
    const decoded = Buffer.from(hdr.replace(/^Basic\s+/i, "").trim(), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    if (sep === -1) return {};
    return {
      clientId: decodeURIComponent(decoded.slice(0, sep)),
      clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
    };
  } catch {
    return {};
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const { fournisseur, motif } = etatOAuth(request);
  if (!fournisseur) return NextResponse.json({ error: motif }, { status: 503, headers: HEADERS_OAUTH });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "invalid_request", error_description: "Corps form-urlencoded attendu." },
      { status: 400, headers: HEADERS_OAUTH },
    );
  }

  const basic = extraireBasicAuth(request);
  const grant = texte(form.get("grant_type"));
  const clientId = texte(form.get("client_id")) ?? basic.clientId;
  const clientSecret = texte(form.get("client_secret")) ?? basic.clientSecret;

  try {
    if (!clientId) throw new ErreurOAuth("invalid_request", "client_id manquant.");

    if (grant === "authorization_code") {
      const code = texte(form.get("code"));
      const redirectUri = texte(form.get("redirect_uri"));
      const codeVerifier = texte(form.get("code_verifier"));
      if (!code || !redirectUri || !codeVerifier) {
        throw new ErreurOAuth("invalid_request", "code, redirect_uri et code_verifier requis.");
      }
      const jetons = await fournisseur.echangerCode(
        { code, clientId, clientSecret, redirectUri, codeVerifier },
        consommerJti,
      );
      void purgerJtiExpires();
      return NextResponse.json(jetons, { headers: HEADERS_OAUTH });
    }

    if (grant === "refresh_token") {
      const refreshToken = texte(form.get("refresh_token"));
      if (!refreshToken) throw new ErreurOAuth("invalid_request", "refresh_token manquant.");
      const jetons = await fournisseur.rafraichir({ refreshToken, clientId, clientSecret }, consommerJti);
      return NextResponse.json(jetons, { headers: HEADERS_OAUTH });
    }

    throw new ErreurOAuth(
      "unsupported_grant_type",
      "grant_type doit être authorization_code ou refresh_token.",
    );
  } catch (err) {
    if (err instanceof ErreurOAuth) {
      return NextResponse.json(
        { error: err.code, error_description: err.message },
        { status: err.status, headers: HEADERS_OAUTH },
      );
    }
    console.error("[batchchef-mcp] oauth/token unexpected error:", err);
    return NextResponse.json(
      { error: "server_error", error_description: "Erreur interne lors de l'échange de jeton." },
      { status: 500, headers: HEADERS_OAUTH },
    );
  }
}
