"use client";

// La carte « Ta semaine » : quatre recettes remplaçables une à une + création du batch.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Durees } from "@/components/Durees";
import { ImageRecette } from "@/components/ImageRecette";
import { creerBatchDepuisSemaine, regenererSemaineAction, remplacerRecetteSemaine } from "@/lib/actions/semaine";
import { formatMinutes, type TempsSemaine } from "@/lib/semaine";
import { LIBELLES, type TypePlat } from "@/lib/typePlat";

export interface RecetteProposee {
  catalogRecipeId: number;
  titre: string;
  imageUrl: string | null;
  prepMinutes: number | null;
  cuissonMinutes: number | null;
  position: number;
  type: TypePlat | null;
  difficulte: number | null;
}

export interface PrixAffiche {
  cents: number;
  methode: "llm" | "filet";
}

export function SemaineProposee({
  recettes,
  temps,
  prix,
  panne,
}: {
  recettes: RecetteProposee[];
  temps?: TempsSemaine | null;
  prix?: PrixAffiche | null;
  panne?: string | null;
}) {
  const [erreur, setErreur] = useState<string | null>(null);
  const [batchCree, setBatchCree] = useState<number | null>(null);
  const [enCours, setEnCours] = useState<number | null>(null);
  const [confirmeRegen, setConfirmeRegen] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  if (panne) {
    return (
      <section aria-labelledby="titre-semaine" className="space-y-3">
        <header className="entete !mb-0">
          <h1 id="titre-semaine">Ta semaine</h1>
        </header>
        <div className="bandeau erreur" role="alert">
          <IconeErreur />
          <div>
            <strong>La semaine n’a pas pu être préparée.</strong>
            <span>Réessaie plus tard.</span>
          </div>
        </div>
      </section>
    );
  }

  if (recettes.length === 0) {
    return (
      <section aria-labelledby="titre-semaine" className="space-y-3">
        <header className="entete !mb-0">
          <h1 id="titre-semaine">Ta semaine</h1>
        </header>
        <div className="vide">
          <h2>Pas encore de semaine proposée</h2>
          <p>Aucune recette à proposer pour l’instant.</p>
        </div>
      </section>
    );
  }

  const remplacer = (position: number) =>
    startTransition(async () => {
      setErreur(null);
      setEnCours(position);
      const res = await remplacerRecetteSemaine(position);
      setEnCours(null);
      if (!res.ok) setErreur(res.error);
      else router.refresh();
    });

  const regenerer = () =>
    startTransition(async () => {
      setErreur(null);
      const res = await regenererSemaineAction();
      setConfirmeRegen(false);
      if (!res.ok) setErreur(res.error);
      else router.refresh();
    });

  const monterLeBatch = () =>
    startTransition(async () => {
      setErreur(null);
      const res = await creerBatchDepuisSemaine();
      if (!res.ok) setErreur(res.error);
      else setBatchCree(res.id ?? null);
    });

  const duree = temps ? formatMinutes(temps.minutes) : null;
  const montant =
    prix == null
      ? null
      : (prix.cents / 100).toLocaleString("fr-CA", { style: "currency", currency: "CAD" });
  const resume = [duree, montant ? `≈ ${montant}` : null].filter(Boolean);

  return (
    <section aria-labelledby="titre-semaine" className="space-y-3">
      <header className="entete !mb-0">
        <div>
          <h1 id="titre-semaine">Ta semaine</h1>
          {resume.length > 0 && (
            <p className="num mt-0.5 text-sm doux">{resume.join(" · ")}</p>
          )}
        </div>
      </header>

      <ul className="liste" aria-label="Recettes de la semaine">
        {recettes.map((r) => {
          const hasDuree = Boolean(r.prepMinutes || r.cuissonMinutes);
          const hasMeta = Boolean(r.type) || hasDuree;
          return (
            <li key={r.position} className="flex items-center gap-2 p-2.5">
              <Link
                href={`/catalogue/${r.catalogRecipeId}`}
                className="flex min-w-0 flex-1 items-center gap-3"
              >
                {r.imageUrl && (
                  <ImageRecette
                    src={r.imageUrl}
                    className="h-12 w-12 shrink-0 rounded-xl object-cover"
                    lazy
                  />
                )}
                <div className="min-w-0 flex-1">
                  <h3 className="line-clamp-2 text-[0.9375rem] font-semibold leading-snug">
                    {r.titre}
                  </h3>
                  {hasMeta && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs doux">
                      {r.type && <span>{LIBELLES[r.type]}</span>}
                      {r.type && hasDuree ? <span aria-hidden="true">·</span> : null}
                      <Durees prep={r.prepMinutes} cuisson={r.cuissonMinutes} compact />
                    </div>
                  )}
                </div>
              </Link>
              <button
                type="button"
                disabled={pending}
                onClick={() => remplacer(r.position)}
                aria-label={enCours === r.position ? "Remplacement…" : `Changer ${r.titre}`}
                title="Changer"
                className="bouton-icone"
              >
                <IconeChanger spinning={enCours === r.position} />
              </button>
            </li>
          );
        })}
      </ul>

      {confirmeRegen ? (
        <div className="bandeau alerte" role="alertdialog" aria-labelledby="titre-regen">
          <IconeAlerte />
          <div className="min-w-0 flex-1 space-y-2">
            <strong id="titre-regen">Remplacer les 4 recettes ?</strong>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={regenerer}
                className="bouton bouton-second flex-1"
              >
                {pending ? "Remplacement…" : "Oui"}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => setConfirmeRegen(false)}
                className="bouton bouton-second flex-1"
              >
                Annuler
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {batchCree === null ? (
            <button
              type="button"
              disabled={pending}
              onClick={monterLeBatch}
              className="bouton bouton-principal w-full"
            >
              <IconePlus />
              {pending ? "Création…" : "Créer le batch"}
            </button>
          ) : (
            <Link href={`/batchs/${batchCree}`} className="bouton bouton-principal w-full">
              Voir les courses
            </Link>
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirmeRegen(true)}
            className="bouton bouton-second w-full"
          >
            Autre semaine
          </button>
        </div>
      )}

      {erreur && (
        <div className="bandeau erreur" role="alert">
          <IconeErreur />
          <div>{erreur}</div>
        </div>
      )}
    </section>
  );
}

function IconePlus() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function IconeChanger({ spinning }: { spinning: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={spinning ? "animate-spin" : undefined}>
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}

function IconeErreur() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 16.5v.5" />
    </svg>
  );
}

function IconeAlerte() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18v.5" />
    </svg>
  );
}
