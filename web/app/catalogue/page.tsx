// /catalogue — redirige vers l'onglet unifié /recettes en conservant recherche et filtre.
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function CatalogueRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; p?: string; type?: string }>;
}) {
  const sp = await searchParams;
  const p = new URLSearchParams();
  if (sp.q) p.set("q", sp.q);
  if (sp.type) p.set("type", sp.type);
  if (sp.p) p.set("p", sp.p);
  const qs = p.toString();
  redirect(qs ? `/recettes?${qs}` : "/recettes");
}
