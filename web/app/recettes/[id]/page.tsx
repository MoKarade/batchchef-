// /recettes/[id] — détail d'une recette : ingrédients normalisés + préparation.
import Link from "next/link";
import { notFound } from "next/navigation";
import { lireRecetteParId } from "@/lib/db/recettesRepo";
import { DeleteRecipeButton } from "@/components/DeleteRecipeButton";
import { Durees } from "@/components/Durees";
import { ImageRecette } from "@/components/ImageRecette";
import { RecipeEditor } from "@/components/RecipeEditor";
import { formatDateAjout, libelleOrigine } from "@/lib/origine";

export const dynamic = "force-dynamic";

export default async function RecipeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();

  const recipe = await lireRecetteParId(id);
  if (!recipe) notFound();
  const ingredients = recipe.ingredients;

  return (
    <article className="space-y-5">
      <Link
        href="/recettes?vue=mes"
        className="inline-block text-sm doux underline-offset-4 hover:underline"
      >
        ← Recettes
      </Link>

      {recipe.imageUrl && (
        <ImageRecette src={recipe.imageUrl} className="aspect-video w-full rounded-2xl object-cover" />
      )}

      <div className="space-y-2">
        <h1 className="text-2xl font-bold leading-tight">{recipe.title}</h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm doux">
          <Durees prep={recipe.prepMinutes} cuisson={recipe.cuissonMinutes} compact />
          {recipe.sourceUrl && (
            <a
              href={recipe.sourceUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="underline"
            >
              Source →
            </a>
          )}
        </div>
      </div>

      <Link href={`/batchs/nouveau?recette=${recipe.id}`} className="bouton bouton-principal w-full">
        Utiliser dans un batch
      </Link>

      <RecipeEditor
        recipeId={recipe.id}
        servings={recipe.servings}
        ingredients={ingredients.map((ing) => ({
          name: ing.name,
          qty: ing.qty,
          unit: ing.unit,
          note: ing.note,
        }))}
      />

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
          <p className="text-sm doux">
            {libelleOrigine(recipe.origine)} ·{" "}
            <time dateTime={new Date(recipe.createdAt).toISOString()}>
              {formatDateAjout(new Date(recipe.createdAt))}
            </time>
          </p>
          <DeleteRecipeButton recipeId={recipe.id} />
        </div>
      </details>
    </article>
  );
}
