// RFC 8414 — métadonnées du serveur d'autorisation : où sont `authorize`, `token`,
// `register`, et ce que le serveur sait faire. Claude lit ce document juste après celui de
// la ressource protégée.
//
// ⚠️ Même attrape-tout que son voisin : la variante path-aware est sondée aussi.

import { NextResponse } from "next/server";
import { etatOAuth } from "@/lib/mcp/oauthConfig";
import { mcpCorsHeaders } from "@/lib/mcp/mcp-core/index.mjs";

export const dynamic = "force-dynamic";

const HEADERS_OAUTH = mcpCorsHeaders();

export function OPTIONS(): NextResponse {
  return new NextResponse(null, { status: 204, headers: HEADERS_OAUTH });
}

export function GET(request: Request): NextResponse {
  const { fournisseur, motif } = etatOAuth(request);
  if (!fournisseur) {
    return NextResponse.json({ error: motif }, { status: 503, headers: HEADERS_OAUTH });
  }
  return NextResponse.json(fournisseur.metadonneesServeur(), { headers: HEADERS_OAUTH });
}
