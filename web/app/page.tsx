// / — accueil : un éventuel raccourci vers les courses + la proposition de la semaine.
import Link from "next/link";
import { listerBatchs } from "@/lib/db/batchsRepo";
import { SemaineProposee } from "@/components/SemaineProposee";
import { prixSemaine, semaineCourante, type PrixSemaine } from "@/lib/semaineDb";
import { tempsSemaine, type TempsSemaine } from "@/lib/semaine";

export const dynamic = "force-dynamic";

const STATUTS: Record<string, string> = {
  planifie: "Planifié",
  courses: "Courses",
  cuisine: "Cuisine",
  termine: "Terminé",
};

export default async function HomePage() {
  const batchs = await listerBatchs();
  const actif = batchs.find((b) => b.status !== "termine") ?? null;

  let semaine: Awaited<ReturnType<typeof semaineCourante>> | null = null;
  let panneSemaine: string | null = null;
  try {
    semaine = await semaineCourante();
  } catch (err) {
    panneSemaine = err instanceof Error ? err.message : String(err);
    console.error("[semaine] proposition indisponible :", panneSemaine);
  }

  const temps: TempsSemaine | null = semaine ? tempsSemaine(semaine.recettes) : null;

  let prix: PrixSemaine | null = null;
  if (semaine && semaine.recettes.length > 0) {
    try {
      prix = await prixSemaine(semaine.semaine, semaine.recettes);
    } catch (err) {
      console.error("[semaine] prix indisponible :", err instanceof Error ? err.message : err);
    }
  }

  return (
    <div className="space-y-4">
      {actif && (
        <div className="carte flex items-center justify-between gap-3 p-3">
          <Link href={`/batchs/${actif.id}`} className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{actif.name}</span>
            <span className="text-xs doux">{STATUTS[actif.status] ?? actif.status}</span>
          </Link>
          <Link href={`/courses/${actif.id}`} className="bouton bouton-second shrink-0">
            Courses
          </Link>
        </div>
      )}

      <SemaineProposee
        recettes={semaine?.recettes ?? []}
        temps={temps}
        prix={prix ? { cents: prix.cents, methode: prix.methode } : null}
        panne={panneSemaine}
      />
    </div>
  );
}
