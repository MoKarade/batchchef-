// HIST-01 — l'écriture de l'historique sur Cloud Firestore (simulé via FakeFirestore).
// C1 (N lignes copiées), C2 (pas de doublon), C3 (recul efface, nouveau « Terminé » recrée),
// C4 (batch supprimé : la trace reste), C5 (recette supprimée : titre gardé). Base vide au départ.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { creerBatchDoc, lireBatchParId } from "@/lib/db/batchsRepo";
import { listerHistorique } from "@/lib/db/historiqueRepo";
import { creerRecette } from "@/lib/db/recettesRepo";
import { deleteBatch, setBatchStatus } from "@/lib/actions/batch";
import { deleteRecipe } from "@/lib/actions/recettes";
import { lireHistorique } from "@/lib/historiqueDb";
import { desinstallerFakeFirestore, installerFakeFirestore, type FakeFirestore } from "./helpers/fakeFirestore";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const auth = vi.fn();
vi.mock("@/auth", () => ({ auth: (...a: unknown[]) => auth(...a) }));

let fake: FakeFirestore;

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue({ user: { email: "session-de-test" } });
  fake = installerFakeFirestore();
});

afterEach(() => {
  desinstallerFakeFirestore();
});

/** Un batch de test à deux recettes ; retourne les ids. */
async function poserBatch(): Promise<{ batchId: number; r1: number; r2: number }> {
  const r1 = await creerRecette({
    title: "recette-test-1",
    sourceUrl: "https://exemple.test/1",
    servings: 2,
    ingredients: [],
  });
  const r2 = await creerRecette({ title: "recette-test-2", servings: 2, ingredients: [] });
  const batch = await creerBatchDoc({
    name: "batch-test",
    selections: [
      { recipeId: r1.id, portions: 6 },
      { recipeId: r2.id, portions: 2 },
    ],
    items: [],
  });
  return { batchId: batch.id, r1: r1.id, r2: r2.id };
}

async function lignes() {
  return (await listerHistorique()).sort((a, b) => a.titre.localeCompare(b.titre));
}

describe("setBatchStatus → historique", () => {
  it("C1 : « Terminé » crée une ligne par recette, avec les copies exactes", async () => {
    const { batchId, r1, r2 } = await poserBatch();
    expect(await setBatchStatus(batchId, "termine")).toEqual({ ok: true });

    const l = await lignes();
    expect(l).toHaveLength(2);
    expect(l[0]).toMatchObject({
      batchId,
      recipeId: r1,
      titre: "recette-test-1",
      sourceUrl: "https://exemple.test/1",
      nomBatch: "batch-test",
      portions: 6,
    });
    expect(l[1]).toMatchObject({ recipeId: r2, titre: "recette-test-2", sourceUrl: null, portions: 2 });
    expect(l.every((x) => !Number.isNaN(Date.parse(x.cuisineLe)) && x.batchRecipeId !== null)).toBe(true);
    const batch = await lireBatchParId(batchId);
    expect(batch?.status).toBe("termine");
  });

  it("C2 : toucher « Terminé » deux fois ne crée aucun doublon", async () => {
    const { batchId } = await poserBatch();
    await setBatchStatus(batchId, "termine");
    await setBatchStatus(batchId, "termine");
    expect(await lignes()).toHaveLength(2);
  });

  it("les autres étapes n'écrivent rien", async () => {
    const { batchId } = await poserBatch();
    for (const s of ["courses", "cuisine", "planifie"] as const) await setBatchStatus(batchId, s);
    expect(await lignes()).toHaveLength(0);
  });

  it("C3 : un recul efface la trace, un nouveau « Terminé » la recrée avec une nouvelle date", async () => {
    const { batchId } = await poserBatch();
    await setBatchStatus(batchId, "termine");
    const avant = Date.parse((await lignes())[0]?.cuisineLe ?? "");

    await setBatchStatus(batchId, "cuisine");
    expect(await lignes()).toHaveLength(0);

    await new Promise((r) => setTimeout(r, 20));
    await setBatchStatus(batchId, "termine");
    const apres = await lignes();
    expect(apres).toHaveLength(2);
    expect(Date.parse(apres[0]?.cuisineLe ?? "")).toBeGreaterThan(avant);
  });

  it("le recul d'un batch n'efface pas la trace d'un AUTRE batch", async () => {
    const a = await poserBatch();
    const b = await creerBatchDoc({
      name: "autre-batch",
      selections: [{ recipeId: a.r1, portions: 1 }],
      items: [],
    });
    await setBatchStatus(a.batchId, "termine");
    await setBatchStatus(b.id, "termine");

    await setBatchStatus(a.batchId, "cuisine");
    const l = await lignes();
    expect(l.map((x) => x.nomBatch)).toEqual(["autre-batch"]);
  });

  it("C4 + C5 : batch puis recette supprimés, la trace reste avec ses copies", async () => {
    const { batchId, r2 } = await poserBatch();
    await setBatchStatus(batchId, "termine");

    expect(await deleteBatch(batchId)).toEqual({ ok: true });
    // Plus aucun batch ne la protège : la recette peut être supprimée.
    expect(await deleteRecipe(r2)).toEqual({ ok: true });

    const l = await lignes();
    expect(l).toHaveLength(2);
    expect(l.every((x) => x.batchId === null && x.batchRecipeId === null)).toBe(true);
    expect(l[1]).toMatchObject({ titre: "recette-test-2", recipeId: null, nomBatch: "batch-test", portions: 2 });

    // Et la lecture le rend tel quel, avec des dates converties.
    const lues = await lireHistorique();
    expect(lues.every((x) => x.cuisineLe instanceof Date)).toBe(true);
    expect(lues.map((x) => x.titre).sort()).toEqual(["recette-test-1", "recette-test-2"]);
  });

  it("si l'historique ne s'écrit pas, le statut ne change pas non plus (erreur dite)", async () => {
    const { batchId } = await poserBatch();
    const origBatch = fake.batch.bind(fake);
    vi.spyOn(fake, "batch").mockImplementationOnce(() => {
      const real = origBatch();
      return {
        ...real,
        commit: async () => {
          throw new Error("écriture historique refusée");
        },
      };
    });
    const r = await setBatchStatus(batchId, "termine");
    expect(r.ok).toBe(false);
    const batch = await lireBatchParId(batchId);
    expect(batch?.status).toBe("planifie");
  });

  it("sans session : refus, rien d'écrit", async () => {
    const { batchId } = await poserBatch();
    auth.mockResolvedValue(null);
    expect(await setBatchStatus(batchId, "termine")).toEqual({ ok: false, error: "Session requise." });
    expect(await lignes()).toHaveLength(0);
  });
});
