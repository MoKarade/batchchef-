// /catalogue/[id] — détail d'une recette du catalogue.
import Link from "next/link";
import { notFound } from "next/navigation";
import { lireRecetteCatalogueParId, lireTypeCorrectionParUrl } from "@/lib/db/catalogueRepo";
import { formatQty } from "@/lib/aggregate";
import { AddToLibraryButton } from "@/components/AddToLibraryButton";
import { Durees } from "@/components/Durees";
import { ImageRecette } from "@/components/ImageRecette";
import { TypePlatEditeur } from "@/components/TypePlatEditeur";
import { estTypePlat, LIBELLES, typeEffectif } from "@/lib/typePlat";

export const dynamic = "force-dynamic";

export default async function CatalogueDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();

  const recipe = await lireRecetteCatalogueParId(id);
  if (!recipe) notFound();
  const ingredients = recipe.ingredients;

  const correction = recipe.sourceUrl
    ? ((await lireTypeCorrectionParUrl(recipe.sourceUrl)) ?? undefined)
    : undefined;
  const { type, corrige } = typeEffectif(
    estTypePlat(recipe.typeEstime) ? recipe.typeEstime : null,
    correction ? { type: estTypePlat(correction.type) ? correction.type : null } : null,
  );

  return (
    <article className="space-y-5">
      <Link href="/recettes" className="inline-block text-sm doux underline-offset-4 hover:underline">
        ← Recettes
      </Link>

      {recipe.imageUrl && (
        <ImageRecette src={recipe.imageUrl} className="aspect-video w-full rounded-2xl object-cover" />
      )}

      <div className="space-y-2">
        <h1 className="text-2xl font-bold leading-tight">{recipe.title}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm doux">
          {type && <span className="pastille repere">{LIBELLES[type]}</span>}
          <Durees prep={recipe.prepMinutes} cuisson={recipe.cuissonMinutes} compact />
        </div>
      </div>

      <AddToLibraryButton catalogRecipeId={recipe.id} />

      <section>
        <h2 className="mb-2 text-lg font-bold">
          Ingrédients · {recipe.servings} portion{recipe.servings > 1 ? "s" : ""}
        </h2>
        <ul className="liste">
          {ingredients.map((ing) => (
            <li key={ing.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <span>
                {ing.name}
                {ing.note && <span className="doux"> — {ing.note}</span>}
              </span>
              <span className="tabular-nums doux">{formatQty(ing.qty, ing.unit)}</span>
            </li>
          ))}
        </ul>
      </section>

      {recipe.instructions && (
        <section>
          <h2 className="mb-2 text-lg font-bold">Préparation</h2>
          <p className="carte whitespace-pre-line p-4 text-sm leading-relaxed">
            {recipe.instructions}
          </p>
        </section>
      )}

      <details className="carte overflow-hidden">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold doux">
          Options
        </summary>
        <div className="space-y-3 border-t px-4 py-3" style={{ borderColor: "var(--bordure)" }}>
          <TypePlatEditeur catalogRecipeId={recipe.id} type={type} corrige={corrige} />
          {recipe.sourceUrl && (
            <a
              href={recipe.sourceUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="bouton bouton-second w-full sm:w-auto"
            >
              Voir la source →
            </a>
          )}
        </div>
      </details>
    </article>
  );
}
