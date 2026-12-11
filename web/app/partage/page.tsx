// /partage — cible du partage Android (Web Share Target, cf. public/manifest.webmanifest).
//
// Le POST du partage est intercepté par le service worker, qui range le contenu dans le
// Cache Storage puis redirige ici en GET. Cette page ne reçoit donc jamais la vidéo : c'est
// le composant client qui la relit localement.
//
// Elle reste DERRIÈRE le middleware d'auth comme toute page qui affiche des données.

import { PartageClient } from "@/components/PartageClient";

export const dynamic = "force-dynamic";
// Même raison que /recettes : l'analyse enchaîne deux appels LLM.
export const maxDuration = 60;

export default async function PartagePage({
  searchParams,
}: {
  searchParams: Promise<{ erreur?: string }>;
}) {
  const { erreur } = await searchParams;

  return (
    <div>
      <header className="entete">
        <div>
          <p className="surtitre">Partage</p>
          <h1>Recette partagée</h1>
          <p className="doux mt-1">
            Vérifie l’extraction avant d’enregistrer — c’est ce que tu valides qui entre dans ta
            bibliothèque.
          </p>
        </div>
      </header>
      <PartageClient
        erreurWorker={erreur === "1"}
        transcriptionActive={Boolean(process.env.GEMINI_API_KEY)}
      />
    </div>
  );
}
