// Grille des recettes du catalogue — liste compacte vers le détail.
import { RecipeCard } from "@/components/RecipeCard";
import type { TypePlat } from "@/lib/typePlat";

interface CatalogItem {
  id: number;
  title: string;
  imageUrl: string | null;
  prepMinutes?: number | null;
  cuissonMinutes?: number | null;
  type?: TypePlat | null;
}

export function CatalogueGrid({ recipes }: { recipes: CatalogItem[] }) {
  return (
    <ul className="grille g3">
      {recipes.map((r) => (
        <li key={r.id}>
          <RecipeCard
            href={`/catalogue/${r.id}`}
            title={r.title}
            imageUrl={r.imageUrl}
            prepMinutes={r.prepMinutes}
            cuissonMinutes={r.cuissonMinutes}
            type={r.type}
          />
        </li>
      ))}
    </ul>
  );
}
