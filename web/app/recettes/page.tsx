// /recettes — vue unifiée : toutes les recettes du catalogue + tes recettes enregistrées.
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { rechercherCatalogue } from "@/lib/db/catalogueRepo";
import { listerRecettes } from "@/lib/db/recettesRepo";
import { CatalogueGrid } from "@/components/CatalogueGrid";
import { CatalogueSearch } from "@/components/CatalogueSearch";
import { FiltreType, TYPE_INCONNU } from "@/components/FiltreType";
import { ImporterRecetteTiroir } from "@/components/ImporterRecetteTiroir";
import { RecipeCard } from "@/components/RecipeCard";
import { messageCatalogueVide } from "@/lib/catalogueVide";
import { normaliserPourRecherche } from "@/lib/rechercheNormalisee";
import { estTypePlat } from "@/lib/typePlat";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PAGE = 24;

export default async function RecettesPage({
  searchParams,
}: {
  searchParams: Promise<{ vue?: string; q?: string; p?: string; type?: string }>;
}) {
  const sp = await searchParams;
  const vue = sp.vue === "mes" ? "mes" : "toutes";
  const q = (sp.q ?? "").trim();
  const page = Math.max(1, Number(sp.p) || 1);
  const typeDemande =
    sp.type === TYPE_INCONNU ? TYPE_INCONNU : estTypePlat(sp.type) ? sp.type : null;

  const [mesRecettes, catalogue] = await Promise.all([
    listerRecettes(),
    rechercherCatalogue({
      q: vue === "toutes" && q ? q : undefined,
      type:
        vue === "toutes"
          ? typeDemande === TYPE_INCONNU
            ? "non-classe"
            : (typeDemande ?? undefined)
          : undefined,
      page: vue === "toutes" ? page : 1,
      parPage: PAGE,
    }),
  ]);

  const qsCatalogue = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (typeDemande) params.set("type", typeDemande);
    if (p > 1) params.set("p", String(p));
    const s = params.toString();
    return s ? `/recettes?${s}` : "/recettes";
  };

  if (vue === "toutes" && catalogue.total > 0 && page > catalogue.totalPages) {
    redirect(qsCatalogue(catalogue.totalPages));
  }

  const lienVueToutes = q ? `/recettes?q=${encodeURIComponent(q)}` : "/recettes";
  const lienVueMes = q ? `/recettes?vue=mes&q=${encodeURIComponent(q)}` : "/recettes?vue=mes";

  const qn = q ? normaliserPourRecherche(q) : "";
  const mesFiltrees = qn
    ? mesRecettes.filter(
        (r) =>
          normaliserPourRecherche(r.title).includes(qn) ||
          r.ingredients.some((i) => normaliserPourRecherche(i.name).includes(qn)),
      )
    : mesRecettes;

  const transcriptionActive = Boolean(process.env.GEMINI_API_KEY);

  return (
    <div className="space-y-3">
      <ImporterRecetteTiroir transcriptionActive={transcriptionActive} />

      <CatalogueSearch initial={q} vue={vue} type={typeDemande} />

      <div className="segment" role="navigation" aria-label="Filtrer par source">
        <Link
          href={lienVueToutes}
          aria-current={vue === "toutes" ? "page" : undefined}
          className="segment-lien"
        >
          <span>Toutes</span>
          <span className="num text-xs opacity-80">
            {catalogue.total.toLocaleString("fr-CA")}
          </span>
        </Link>
        <Link
          href={lienVueMes}
          aria-current={vue === "mes" ? "page" : undefined}
          className="segment-lien"
        >
          <span>Mes recettes</span>
          <span className="num text-xs opacity-80">{mesRecettes.length}</span>
        </Link>
      </div>

      {vue === "toutes" ? (
        <>
          <Suspense fallback={null}>
            <FiltreType actif={typeDemande} />
          </Suspense>

          {catalogue.items.length === 0 ? (
            <div className="vide">
              <h2>
                {messageCatalogueVide({ total: catalogue.total, typeDemande: Boolean(typeDemande) }).titre}
              </h2>
              <p>
                {messageCatalogueVide({ total: catalogue.total, typeDemande: Boolean(typeDemande) }).texte}
              </p>
            </div>
          ) : (
            <>
              <CatalogueGrid recipes={catalogue.items} />
              {catalogue.totalPages > 1 && (
                <div className="mt-4 flex items-center justify-between gap-3 text-sm">
                  {page > 1 ? (
                    <Link href={qsCatalogue(page - 1)} className="bouton bouton-second">
                      ← Précédent
                    </Link>
                  ) : (
                    <span />
                  )}
                  <span className="num doux">
                    {page} / {catalogue.totalPages.toLocaleString("fr-CA")}
                  </span>
                  {page < catalogue.totalPages ? (
                    <Link href={qsCatalogue(page + 1)} className="bouton bouton-second">
                      Suivant →
                    </Link>
                  ) : (
                    <span />
                  )}
                </div>
              )}
            </>
          )}
        </>
      ) : mesFiltrees.length === 0 ? (
        <div className="vide">
          <h2>{q ? "Aucun résultat" : "Aucune recette enregistrée"}</h2>
          <p>
            {q
              ? "Aucune de tes recettes ne correspond à cette recherche."
              : "Importe une recette ou choisis-en une dans « Toutes »."}
          </p>
        </div>
      ) : (
        <ul className="grille g3">
          {mesFiltrees.map((r) => (
            <li key={r.id}>
              <RecipeCard
                href={`/recettes/${r.id}`}
                title={r.title}
                imageUrl={r.imageUrl}
                prepMinutes={r.prepMinutes}
                cuissonMinutes={r.cuissonMinutes}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
