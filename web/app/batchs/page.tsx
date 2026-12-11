// /batchs — liste des batchs, statut, accès à la liste d'épicerie.
import Link from "next/link";
import { listerBatchs } from "@/lib/db/batchsRepo";

export const dynamic = "force-dynamic";

const STATUTS: Record<string, { label: string; actif: boolean }> = {
  planifie: { label: "Planifié", actif: false },
  courses: { label: "Courses", actif: true },
  cuisine: { label: "Cuisine", actif: true },
  termine: { label: "Terminé", actif: false },
};

export default async function BatchesPage() {
  const batches = await listerBatchs();

  return (
    <div className="space-y-4">
      <header className="entete !mb-0">
        <h1>Batchs</h1>
        {batches.length > 0 && (
          <Link href="/batchs/nouveau" className="bouton bouton-principal">
            + Nouveau
          </Link>
        )}
      </header>

      {batches.length === 0 ? (
        <div className="vide">
          <h2>Aucun batch</h2>
          <p>Compose un batch à partir de tes recettes.</p>
          <Link href="/batchs/nouveau" className="bouton bouton-principal">
            Créer un batch
          </Link>
        </div>
      ) : (
        <ul className="pile">
          {batches.map((b) => {
            const statut = STATUTS[b.status] ?? { label: b.status, actif: false };
            return (
              <li key={b.id} className="carte flex items-center gap-3 p-3.5">
                <Link href={`/batchs/${b.id}`} className="min-w-0 flex-1">
                  <span className="block truncate text-base font-semibold">{b.name}</span>
                  <span className={`pastille mt-1 ${statut.actif ? "statut" : ""}`}>
                    {statut.label}
                  </span>
                </Link>
                <Link href={`/courses/${b.id}`} className="bouton bouton-second shrink-0">
                  Courses
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <Link
        href="/historique"
        className="inline-block text-sm doux underline-offset-4 hover:underline"
      >
        Voir l’historique →
      </Link>
    </div>
  );
}
