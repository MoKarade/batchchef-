"use client";

// Import de recette par URL, en DEUX temps :
//   1. « Analyser » : parse LLM + 2ᵉ passe de vérification (côté serveur), rien n'est sauvé.
//   2. Écran de VALIDATION (RecipeDraftEditor, partagé avec l'import vidéo) → « Enregistrer ».
// Marc confirme/corrige avant que quoi que ce soit entre en base (précision garantie).

import { useState, useTransition } from "react";
import { parseRecipePreview, type RecipePreview } from "@/lib/actions/import";
import { RecipeDraftEditor } from "@/components/RecipeDraftEditor";

export function ImportRecipeForm() {
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<RecipePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const analyze = () =>
    startTransition(async () => {
      setError(null);
      const res = await parseRecipePreview(url.trim());
      if (!res.ok || !res.recipe) {
        setError(res.ok ? "Rien à valider." : res.error);
        return;
      }
      setPreview(res.recipe);
    });

  if (preview) {
    return (
      <RecipeDraftEditor
        preview={preview}
        onCancel={() => setPreview(null)}
      />
    );
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        analyze();
      }}
    >
      <div className="flex gap-2">
        <input
          id="lien-recette"
          aria-label="Lien de la recette"
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Colle le lien d’une recette…"
          className="champ min-w-0 flex-1"
          disabled={pending}
        />
        <button
          type="submit"
          disabled={pending || !url.trim()}
          className="bouton bouton-principal shrink-0"
        >
          {pending ? "Analyse…" : "Importer"}
        </button>
      </div>
      {pending && (
        <p className="text-sm doux">Analyse en cours…</p>
      )}
      {error && (
        <p className="bandeau erreur" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
