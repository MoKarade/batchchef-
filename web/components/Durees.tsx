// Durée d'une recette (CAT-C). Rien ne s'affiche quand la source ne dit rien.
import { dureesAffichables } from "@/lib/tempsRecette";

/**
 * ⚠️ 224 recettes du catalogue portent 0 en préparation ET 0 en cuisson : c'est une donnée
 * MANQUANTE, pas une recette instantanée. `dureesAffichables` rend alors trois `null`, et ce
 * composant ne rend rien du tout — plutôt qu'un « 0 min » qui affirmerait le contraire.
 */
export function Durees({
  prep,
  cuisson,
  compact = false,
}: {
  prep: number | null;
  cuisson: number | null;
  compact?: boolean;
}) {
  const d = dureesAffichables(prep, cuisson);
  if (!d.total) return null;
  if (compact) {
    return <span className="num">{d.total}</span>;
  }
  const parties: string[] = [];
  if (d.preparation) parties.push(`Prép ${d.preparation}`);
  if (d.cuisson) parties.push(`Cuisson ${d.cuisson}`);
  return (
    <span className="num doux text-sm">
      {parties.length > 0 ? parties.join(" · ") : d.total}
    </span>
  );
}
