"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function CatalogueSearch({
  initial,
  vue = "toutes",
  type = null,
}: {
  initial: string;
  vue?: "toutes" | "mes";
  type?: string | null;
}) {
  const [q, setQ] = useState(initial);
  const router = useRouter();

  const aller = (terme: string) => {
    const p = new URLSearchParams();
    if (vue === "mes") p.set("vue", "mes");
    else if (type) p.set("type", type);
    if (terme.trim()) p.set("q", terme.trim());
    const qs = p.toString();
    router.push(qs ? `/recettes?${qs}` : "/recettes");
  };

  return (
    <form
      className="flex items-center gap-2"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        aller(q);
      }}
    >
      <input
        id="recherche-catalogue"
        aria-label="Chercher une recette ou un ingrédient"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Recette ou ingrédient…"
        className="champ min-w-0 flex-1"
      />
      {(q.length > 0 || initial.length > 0) && (
        <button
          type="button"
          onClick={() => {
            setQ("");
            aller("");
          }}
          className="bouton-icone"
          aria-label="Effacer la recherche"
          title="Effacer"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
      <button type="submit" className="bouton-icone" aria-label="Chercher" title="Chercher">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
      </button>
    </form>
  );
}
