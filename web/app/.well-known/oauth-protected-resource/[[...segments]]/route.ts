// RFC 9728 — métadonnées de la ressource protégée. C'est le document que le `WWW-Authenticate`
// du 401 fait découvrir, et le point de départ du branchement d'un connecteur claude.ai.
//
// ⚠️ Segment OPTIONNEL et attrape-tout (`[[...segments]]`) : les clients MCP sondent la
// variante « path-aware » (`/.well-known/oauth-protected-resource/api/mcp`) autant que la
// racine, et l'échec de découverte est silencieux — le connecteur dit juste qu'il n'a pas
// réussi. Servir les deux coûte un fichier ; n'en servir qu'un se paie en diagnostic.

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
    // 503 et non 404 : l'OAuth n'est pas ABSENT, il est ÉTEINT — et le motif le dit.
    return NextResponse.json({ error: motif }, { status: 503, headers: HEADERS_OAUTH });
  }
  return NextResponse.json(fournisseur.metadonneesRessource(), { headers: HEADERS_OAUTH });
}
