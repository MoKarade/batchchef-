// /batchs/nouveau — composer un batch : choisir des recettes + portions. Phase 1 :
// composition MANUELLE (pas d'algo de sélection) — c'est toi le chef.
import Link from "next/link";
import { listerRecettes } from "@/lib/db/recettesRepo";
import { NewBatchForm } from "@/components/NewBatchForm";
import { portionsInitiales } from "@/lib/portionsInitiales";

export const dynamic = "force-dynamic";

export default async function NewBatchPage({
  searchParams,
}: {
  searchParams: Promise<{ recette?: string }>;
}) {
  const sp = await searchParams;
  const recipes = (await listerRecettes()).map((r) => ({
    id: r.id,
    title: r.title,
    servings: r.servings,
  }));

  return (
    <div className="space-y-4">
      <Link href="/batchs" className="inline-block text-sm doux underline-offset-4 hover:underline">
        ← Batchs
      </Link>
      <header className="entete !mb-0">
        <h1>Nouveau batch</h1>
      </header>
      <NewBatchForm recipes={recipes} initial={portionsInitiales(recipes, sp.recette)} />
    </div>
  );
}
