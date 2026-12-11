const ALLOWED_HOSTS = new Set(["batchchef.hubperso.com", "batchchef-hub.web.app"]);

/**
 * Retourne l'URL publique canonique de BatchChef (sans slash final).
 */
export function publicUrl(request?: Request): string {
  if (request) {
    const fwdHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
    const hostHdr = request.headers.get("host")?.split(",")[0]?.trim().toLowerCase();
    const candidate = fwdHost || hostHdr || "";
    if (ALLOWED_HOSTS.has(candidate)) {
      return `https://${candidate}`;
    }
  }
  const raw = (process.env.BATCHCHEF_PUBLIC_URL || "https://batchchef.hubperso.com").trim();
  return raw.replace(/\/+$/, "");
}
