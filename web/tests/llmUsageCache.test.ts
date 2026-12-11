// `recordLlmUsage` enregistre le cache de prompts et la réflexion aux bons tarifs (lib/llmUsage.ts).
//
// ⚠️ Firestore est simulé en mémoire (`FakeFirestore`) : les nombres d'`usage` sont des
// valeurs de test, jamais une mesure de production.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lireCoutTotalLlmUsdFirestore } from "@/lib/db/systemeRepo";
import { recordLlmUsage } from "@/lib/llmUsage";
import { desinstallerFakeFirestore, installerFakeFirestore, type FakeFirestore } from "./helpers/fakeFirestore";

let fake: FakeFirestore;

beforeEach(() => {
  fake = installerFakeFirestore();
});

afterEach(() => {
  desinstallerFakeFirestore();
  vi.restoreAllMocks();
});

describe("recordLlmUsage — cache et réflexion Gemini", () => {
  it("compte la lecture de cache au tarif réduit, additionne sortie + réflexion et garde l'entrée totale", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    await recordLlmUsage(
      "assistant",
      {
        total_input_tokens: 9_000,
        total_output_tokens: 400,
        total_thought_tokens: 100,
        total_cached_tokens: 8_000,
      },
      "gemini-3.8-flash",
    );
    const snap = await fake.collection("llm_usage").get();
    expect(snap.docs).toHaveLength(1);
    const ligne = snap.docs[0]!.data() as Record<string, unknown>;
    expect(ligne.inputTokens).toBe(9_000);
    expect(ligne.outputTokens).toBe(500);
    // Gemini 3.8 Flash : 0,75 $/MTok en entrée, 3,75 $/MTok en sortie, lecture de cache ×0,1.
    const attendu = (1_000 * 0.75 + 8_000 * 0.75 * 0.1) / 1e6 + (500 * 3.75) / 1e6;
    expect(ligne.costUsd).toBeCloseTo(attendu, 6);
  });

  it("laisse une trace de `lu` en production : c'est elle qui prouve le cache", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await recordLlmUsage(
      "assistant",
      { total_input_tokens: 7_010, total_output_tokens: 1, total_cached_tokens: 7_000 },
      "gemini-3.8-flash",
    );
    expect(info).toHaveBeenCalledWith(
      "[llmUsage] assistant modele=gemini-3.8-flash entree=10 sortie=1 cache écrit=0 lu=7000",
    );
  });

  it("sans cache : même ligne en base, et une trace qui nomme le modèle réellement appelé", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await recordLlmUsage("parse", { total_input_tokens: 1_000_000, total_output_tokens: 0 }, "gemini-3.5-flash-lite");
    expect(info).toHaveBeenCalledWith(
      "[llmUsage] parse modele=gemini-3.5-flash-lite entree=1000000 sortie=0 cache écrit=0 lu=0",
    );
    const snap = await fake.collection("llm_usage").get();
    expect(snap.docs).toHaveLength(1);
    expect(snap.docs[0]!.data()).toMatchObject({
      action: "parse",
      inputTokens: 1_000_000,
      outputTokens: 0,
      costUsd: 0.3,
    });
    expect(await lireCoutTotalLlmUsdFirestore()).toBe(0.3);
  });

  it("champs à null (réponse sans cache ni réflexion) : traités comme zéro", async () => {
    await recordLlmUsage(
      "assistant",
      { total_input_tokens: 100, total_output_tokens: 10, total_cached_tokens: null, total_thought_tokens: null },
      "gemini-3.8-flash",
    );
    const snap = await fake.collection("llm_usage").get();
    expect((snap.docs[0]!.data() as Record<string, unknown>).inputTokens).toBe(100);
    expect((snap.docs[0]!.data() as Record<string, unknown>).outputTokens).toBe(10);
  });
});
