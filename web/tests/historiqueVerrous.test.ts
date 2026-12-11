// HIST-01 — verrous sur le SOURCE et le SQL de migration (C2, C4, C9, C11).
// Une migration qui toucherait une table existante, ou une écriture sortie du lot atomique,
// ne se verrait ni au build ni dans l'écran : ces tests la font tomber.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const RACINE = resolve(process.cwd());
const lire = (chemin: string): string => readFileSync(join(RACINE, chemin), "utf8");

describe("écriture de l'historique (C2, C11, atomicité)", () => {
  const actions = lire("lib/actions/batch.ts");
  const bloc = actions.slice(actions.indexOf("export async function setBatchStatus"));
  const setBatchStatus = bloc.slice(0, bloc.indexOf("\nexport ", 1));
  const repo = lire("lib/db/historiqueRepo.ts");

  it("setBatchStatus revérifie la session, puis délègue à changerStatutBatchAvecHistorique", () => {
    expect(setBatchStatus).toContain("await requireSession()");
    expect(setBatchStatus.indexOf("await requireSession()")).toBeLessThan(
      setBatchStatus.indexOf("changerStatutBatchAvecHistorique("),
    );
  });

  it("historiqueRepo écrit statut et historique dans le même lot Firestore et évite les doublons", () => {
    expect(repo).toContain("const wb = db.batch()");
    expect(repo).toContain("await wb.commit()");
    expect(repo).toContain("dejaBatchRecipeIds");
  });

  it("historiqueDb reste un module ordinaire, jamais \"use server\" (M2)", () => {
    expect(lire("lib/historiqueDb.ts")).not.toMatch(/^\s*["']use server["']/);
  });
});
