"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addCatalogRecipeToLibrary } from "@/lib/actions/catalogue";

export function AddToLibraryButton({ catalogRecipeId }: { catalogRecipeId: number }) {
  const [state, setState] = useState<"idle" | "done" | string>("idle");
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  if (state === "done") {
    return (
      <button
        type="button"
        onClick={() => router.push("/recettes?vue=mes")}
        className="bouton bouton-second w-full sm:w-auto"
      >
        ✓ Dans mes recettes
      </button>
    );
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const res = await addCatalogRecipeToLibrary(catalogRecipeId);
            setState(res.ok ? "done" : res.error);
          })
        }
        className="bouton bouton-principal w-full sm:w-auto"
      >
        {pending ? "Ajout…" : "+ Ajouter à mes recettes"}
      </button>
      {state !== "idle" && state !== "done" && <p className="text-sm texte-erreur">{state}</p>}
    </div>
  );
}
