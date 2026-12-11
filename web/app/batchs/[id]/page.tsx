// /batchs/[id] — récap d'un batch : recettes à cuisiner (quantités AJUSTÉES aux portions
// du batch), budget honnête, avancement du statut.
import Link from "next/link";
import { notFound } from "next/navigation";
import { lireBatchParId } from "@/lib/db/batchsRepo";
import { listerRecettesParIds } from "@/lib/db/recettesRepo";
import { formatQty, scaleQty } from "@/lib/aggregate";
import { BatchStatusControls } from "@/components/BatchStatusControls";

export const dynamic = "force-dynamic";

export default async function BatchDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();

  const batch = await lireBatchParId(id);
  if (!batch) notFound();

  const recipeIds = batch.recipes.map((r) => r.recipeId);
  const recettes = await listerRecettesParIds(recipeIds);
  const parId = new Map(recettes.map((r) => [r.id, r]));
  const recipeRows = batch.recipes.flatMap((br) => {
    const r = parId.get(br.recipeId);
    if (!r) return [];
    return [
      {
        portions: br.portions,
        recipeId: r.id,
        title: r.title,
        servings: r.servings,
        instructions: r.instructions,
      },
    ];
  });

  const ingredientRows = recettes.flatMap((r) =>
    r.ingredients.map((ing) => ({ ...ing, recipeId: r.id })),
  );

  const items = batch.shoppingItems;

  const totalCost = items.reduce((sum, i) => sum + (i.estCost ?? 0), 0);
  const totalPortions = recipeRows.reduce((sum, r) => sum + r.portions, 0);

  return (
    <div className="space-y-5">
      <Link href="/batchs" className="inline-block text-sm doux underline-offset-4 hover:underline">
        ← Batchs
      </Link>

      <header className="space-y-1">
        <h1 className="text-2xl font-bold leading-tight">{batch.name}</h1>
        <p className="doux num text-sm">
          {totalPortions} portions · ≈{" "}
          {totalCost.toLocaleString("fr-CA", { style: "currency", currency: "CAD" })} ({items.length}{" "}
          articles)
        </p>
      </header>

      <Link href={`/courses/${batch.id}`} className="bouton bouton-principal w-full">
        Liste d’épicerie ({items.length})
      </Link>

      <section>
        <h2 className="mb-2 text-lg font-bold">Recettes à cuisiner</h2>
        <ul className="pile">
          {recipeRows.map((r) => {
            const ings = ingredientRows.filter((i) => i.recipeId === r.recipeId);
            return (
              <li key={r.recipeId} className="carte overflow-hidden">
                <details>
                  <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
                    <span className="min-w-0 flex-1 text-[0.9375rem] font-semibold">{r.title}</span>
                    <span className="shrink-0 num text-sm doux">{r.portions} port.</span>
                  </summary>
                  <div className="border-t border-[var(--bordure)] px-4 py-3">
                    <ul className="liste !rounded-none !border-0">
                      {ings.map((ing) => (
                        <li key={ing.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                          <span>
                            {ing.name}
                            {ing.note && <span className="doux"> — {ing.note}</span>}
                          </span>
                          <span className="tabular-nums doux">
                            {formatQty(scaleQty(ing.qty, ing.unit, r.portions, r.servings), ing.unit)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {r.instructions && (
                      <p className="mt-3 whitespace-pre-line text-sm leading-relaxed">
                        {r.instructions}
                      </p>
                    )}
                    <Link
                      href={`/recettes/${r.recipeId}`}
                      className="bouton bouton-second mt-3"
                    >
                      Voir la recette →
                    </Link>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </section>

      <BatchStatusControls batchId={batch.id} status={batch.status} />
    </div>
  );
}
