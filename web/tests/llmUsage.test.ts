// Coût d'un appel LLM depuis les tokens (tarif du modèle).

import { describe, expect, it } from "vitest";
import { MULT_ECRITURE_CACHE, MULT_LECTURE_CACHE, costUsd, tarifPourModele } from "../lib/llmUsage";

describe("costUsd", () => {
  it("applique le tarif input/output par million de tokens", () => {
    // défaut (Gemini 3.5 Flash-Lite) : 0,30 $/MTok input, 2,50 $/MTok output
    expect(costUsd(1_000_000, 0)).toBeCloseTo(0.3, 6);
    expect(costUsd(0, 1_000_000)).toBeCloseTo(2.5, 6);
    expect(costUsd(500_000, 200_000)).toBeCloseTo(0.15 + 0.2 * 2.5, 6);
  });

  it("zéro token → zéro coût", () => {
    expect(costUsd(0, 0)).toBe(0);
  });

  it("applique le tarif du modèle RÉELLEMENT appelé", () => {
    // Le parse texte et la lecture vidéo ne tournent pas sur le même modèle : facturer les
    // deux au tarif Flash-Lite sous-estimerait le coût publié au hub.
    const vision = tarifPourModele("gemini-3.8-flash");
    expect(costUsd(1_000_000, 0, vision)).toBeCloseTo(0.75, 6);
    expect(costUsd(0, 1_000_000, vision)).toBeCloseTo(3.75, 6);
  });
});

describe("costUsd — cache de prompts", () => {
  const argon = tarifPourModele("gemini-4-argon"); // 2 $/MTok en entrée, lecture de cache ×0,05 (0,10 $)
  const flash = tarifPourModele("gemini-3.8-flash"); // 0,75 $/MTok en entrée, lecture de cache ×0,1 (0,075 $)

  it("une écriture de cache coûte 1,25 × l'entrée ; une lecture suit le facteur du modèle", () => {
    expect(MULT_ECRITURE_CACHE).toBe(1.25);
    expect(MULT_LECTURE_CACHE).toBe(0.1);
    expect(costUsd(0, 0, argon, { ecriture: 1_000_000 })).toBeCloseTo(2 * 1.25, 6);
    expect(costUsd(0, 0, argon, { lecture: 1_000_000 })).toBeCloseTo(0.1, 6);
    expect(costUsd(0, 0, flash, { lecture: 1_000_000 })).toBeCloseTo(0.075, 6);
  });

  it("les jetons de cache s'ajoutent à l'entrée et à la sortie, ils ne les remplacent pas", () => {
    // 1 000 entrée + 8 000 lus + 2 000 écrits + 500 sortie
    const attendu = (1_000 * 2 + 8_000 * 2 * 0.05 + 2_000 * 2 * 1.25) / 1e6 + (500 * 10) / 1e6;
    expect(costUsd(1_000, 500, argon, { ecriture: 2_000, lecture: 8_000 })).toBeCloseTo(attendu, 6);
  });

  it("une lecture de cache coûte MOINS que les mêmes jetons plein tarif — c'est le but", () => {
    expect(costUsd(0, 0, flash, { lecture: 8_000 })).toBeLessThan(costUsd(8_000, 0, flash));
  });

  it("champs absents ou null = zéro, et l'appel sans cache ne change pas", () => {
    expect(costUsd(1_000, 500, argon, { ecriture: null, lecture: undefined })).toBe(costUsd(1_000, 500, argon));
  });
});

describe("tarifPourModele", () => {
  it("reconnaît un identifiant daté par son préfixe", () => {
    expect(tarifPourModele("gemini-3.5-flash-lite-20261001")).toEqual({
      inputPerMTok: 0.3,
      outputPerMTok: 2.5,
      lectureCache: 0.1,
    });
  });

  it("distingue les familles (vision/assistant/transcription ≠ Flash-Lite)", () => {
    expect(tarifPourModele("gemini-3.8-flash").inputPerMTok).toBe(0.75);
    expect(tarifPourModele("gemini-4-argon").inputPerMTok).toBe(2);
    expect(tarifPourModele("gemini-3.5-transcribe").outputPerMTok).toBe(12);
  });

  it("modèle inconnu → tarif par défaut (supposition assumée, jamais un plantage)", () => {
    expect(tarifPourModele("modele-inconnu")).toEqual({ inputPerMTok: 0.3, outputPerMTok: 2.5 });
    expect(tarifPourModele(null)).toEqual({ inputPerMTok: 0.3, outputPerMTok: 2.5 });
  });
});
