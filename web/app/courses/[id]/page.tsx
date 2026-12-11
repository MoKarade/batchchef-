// /courses/[id] — LA liste d'épicerie, pensée téléphone en magasin.
//
// ⚠️ ORDRE VOULU, et c'est le cœur de la refonte du 13/08/2026 : la LISTE d'abord, ses
// outils ensuite. Avant, quatre contrôles secondaires (export Google Tasks, dépliant de
// reconnexion, partage) s'empilaient AVANT la liste — au magasin, il fallait scroller pour
// atteindre la seule chose dont on ait besoin debout. L'export et le partage sont des
// gestes d'AVANT-départ ; ils n'ont rien à faire sur le chemin du geste quotidien.

import Link from "next/link";
import { notFound } from "next/navigation";
import { lireBatchParId } from "@/lib/db/batchsRepo";
import { listerRecettesParIds } from "@/lib/db/recettesRepo";
import { shoppingChecklistKey } from "@/lib/aggregate";
import { estIngredientDeFond, resumerIngredientsDeFond } from "@/lib/ingredientsDeFond";
import { ShoppingChecklist } from "@/components/ShoppingChecklist";
import { ShoppingListEditor } from "@/components/ShoppingListEditor";
import { ShareListButton } from "@/components/ShareListButton";
import { CommandeEpicerie } from "@/components/CommandeEpicerie";
import { ExportTasksButton } from "@/components/ExportTasksButton";
import { ReconnectGoogleButton } from "@/components/AuthButtons";

export const dynamic = "force-dynamic";

export default async function ShoppingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();

  const batch = await lireBatchParId(id);
  if (!batch) notFound();
  const items = [...batch.shoppingItems].sort((a, b) => a.name.localeCompare(b.name, "fr"));

  // Ce que la liste N'AFFICHE PAS et pourquoi. Sel, poivre et eau sont écartés à la création
  // du batch ; les recalculer ici depuis les recettes évite une colonne de plus, et surtout
  // évite un retrait SILENCIEUX — un article qui disparaît sans explication, c'est ce qui
  // fait douter du reste de la liste.
  const recettes = await listerRecettesParIds(batch.recipes.map((r) => r.recipeId));
  const ingredientsDesRecettes = recettes.flatMap((r) =>
    r.ingredients.map((ing) => ({ name: ing.name, canonical: ing.canonical })),
  );
  const noteDeFond = resumerIngredientsDeFond(
    ingredientsDesRecettes.filter((i) => estIngredientDeFond(i.canonical)).map((i) => i.name),
  );


  return (
    <div className="space-y-4">
      <Link
        href={`/batchs/${id}`}
        className="inline-block text-sm doux underline-offset-4 hover:underline"
      >
        ← Batch
      </Link>
      <header className="entete !mb-0">
        <h1>{batch.name}</h1>
      </header>

      <ShoppingChecklist
        key={shoppingChecklistKey(items)}
        items={items.map((i) => ({
          id: i.id,
          name: i.name,
          qty: i.qty,
          unit: i.unit,
          estCost: i.estCost,
          checked: i.checked,
        }))}
      />


      {noteDeFond && <p className="text-sm doux">{noteDeFond}</p>}

      {/* Tout ce qui se fait AVANT de partir, replié sous un seul dépliant. */}
      <details className="carte overflow-hidden">
        <summary className="flex min-h-11 cursor-pointer items-center px-5 font-semibold">
          Outils de la liste
        </summary>
        <div className="space-y-4 border-t px-5 py-4" style={{ borderColor: "var(--bordure)" }}>
          <div className="space-y-2">
            <ExportTasksButton batchId={id} />
            <ShareListButton
              batchName={batch.name}
              items={items.map((i) => ({
                name: i.name,
                qty: i.qty,
                unit: i.unit,
                checked: i.checked,
              }))}
            />
            {/* Si Google Tasks répond « reconnecte-toi » : ce bouton accorde la permission. */}
            <details className="text-sm doux">
              <summary className="flex min-h-11 cursor-pointer items-center">
                Google Tasks demande de te reconnecter ?
              </summary>
              <div className="mt-2">
                <ReconnectGoogleButton redirectTo={`/courses/${id}`} />
              </div>
            </details>
          </div>

          <CommandeEpicerie
            batchName={batch.name}
            items={items.map((i) => ({
              name: i.name,
              canonical: i.canonical,
              qty: i.qty,
              unit: i.unit,
              checked: i.checked,
            }))}
          />

          <ShoppingListEditor
            batchId={id}
            items={items.map((i) => ({
              id: i.id,
              name: i.name,
              qty: i.qty,
              unit: i.unit,
              estCost: i.estCost,
            }))}
          />
        </div>
      </details>
    </div>
  );
}
