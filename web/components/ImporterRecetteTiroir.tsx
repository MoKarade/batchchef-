"use client";

import { useState } from "react";
import { ImportRecipeForm } from "@/components/ImportRecipeForm";
import { ImportVideoForm } from "@/components/ImportVideoForm";

/** Tiroir d'import repliable sur la page Recettes : Lien ou Vidéo au choix. */
export function ImporterRecetteTiroir({
  transcriptionActive,
}: {
  transcriptionActive: boolean;
}) {
  const [ouvert, setOuvert] = useState(false);
  const [mode, setMode] = useState<"lien" | "video">("lien");

  return (
    <div className="mb-3 space-y-3">
      <header className="entete !mb-0">
        <h1>Recettes</h1>
        <button
          type="button"
          onClick={() => setOuvert((v) => !v)}
          aria-expanded={ouvert}
          className="bouton bouton-second"
        >
          {ouvert ? "Fermer" : "+ Importer"}
        </button>
      </header>

      {ouvert && (
        <div className="carte space-y-3 p-3">
          <div className="segment" role="group" aria-label="Mode d’import">
            <button
              type="button"
              onClick={() => setMode("lien")}
              aria-pressed={mode === "lien"}
              className="segment-lien"
            >
              Lien
            </button>
            <button
              type="button"
              onClick={() => setMode("video")}
              aria-pressed={mode === "video"}
              className="segment-lien"
            >
              Vidéo
            </button>
          </div>
          {mode === "lien" ? (
            <ImportRecipeForm />
          ) : (
            <ImportVideoForm transcriptionActive={transcriptionActive} />
          )}
        </div>
      )}
    </div>
  );
}
