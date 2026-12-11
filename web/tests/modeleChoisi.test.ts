// `modeleChoisi` : une variable d'environnement ne peut pas ramener un ancien modèle.

import { afterEach, describe, expect, it, vi } from "vitest";
import { estModeleGemini, modeleChoisi } from "../lib/llm/modele";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("estModeleGemini", () => {
  it("accepte les familles Gemini actuelles, datées ou non", () => {
    expect(estModeleGemini("gemini-3.5-flash-lite")).toBe(true);
    expect(estModeleGemini("gemini-3.8-flash")).toBe(true);
    expect(estModeleGemini("gemini-4-argon-20261001")).toBe(true);
    expect(estModeleGemini("  Gemini-3.8-Flash ")).toBe(true);
    expect(estModeleGemini("gemini-3.5-transcribe")).toBe(true);
  });

  it("refuse les anciens modèles ou ceux d'un autre fournisseur", () => {
    expect(estModeleGemini("gemini-2.5-flash")).toBe(false);
    expect(estModeleGemini("gemini-2.0-flash")).toBe(false);
    expect(estModeleGemini("gemini-1.5-pro")).toBe(false);
    expect(estModeleGemini("claude-haiku-5-5")).toBe(false);
    expect(estModeleGemini("claude-sonnet-5-5")).toBe(false);
    expect(estModeleGemini("n'importe quoi")).toBe(false);
  });
});

describe("modeleChoisi", () => {
  it("variable absente ou vide : le défaut du code, sans bruit", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(modeleChoisi("X", undefined, "gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    expect(modeleChoisi("X", "   ", "gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    expect(warn).not.toHaveBeenCalled();
  });

  it("variable sur une famille acceptée : elle l'emporte", () => {
    expect(modeleChoisi("X", "gemini-4-argon", "gemini-3.5-flash-lite")).toBe("gemini-4-argon");
  });

  it("variable sur un ancien modèle : écartée, défaut utilisé, et le journal le dit", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(modeleChoisi("BATCHCHEF_LLM_MODEL", "claude-haiku-4-5", "gemini-3.5-flash-lite")).toBe(
      "gemini-3.5-flash-lite",
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("BATCHCHEF_LLM_MODEL");
    expect(warn.mock.calls[0]![0]).toContain("claude-haiku-4-5");
  });
});
