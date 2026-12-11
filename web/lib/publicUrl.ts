/**
 * Retourne l'URL publique canonique de BatchChef (sans slash final).
 */
export function publicUrl(): string {
  const raw = (process.env.BATCHCHEF_PUBLIC_URL || "https://batchchef-hub.web.app").trim();
  return raw.replace(/\/+$/, "");
}
