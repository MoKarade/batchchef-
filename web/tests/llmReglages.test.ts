// Réglages d'appel par modèle Gemini (Interactions API) : `thinking_level` calibré selon la tâche.
// Un modèle inconnu ne reçoit aucun réglage (jamais un 400 sur un paramètre inconnu).

import { describe, expect, it } from "vitest";
import { reglagesConversation, reglagesExtraction } from "../lib/llm/reglages";

describe("reglagesExtraction", () => {
  it("Flash-Lite : réflexion minimale", () => {
    expect(reglagesExtraction("gemini-3.5-flash-lite")).toEqual({ thinking_level: "minimal" });
    expect(reglagesExtraction("gemini-3.1-flash-lite")).toEqual({ thinking_level: "minimal" });
  });

  it("Gemini 3.8 Flash / 4 Argon : réflexion moyenne pour lecture vidéo", () => {
    expect(reglagesExtraction("gemini-3.8-flash")).toEqual({ thinking_level: "medium" });
    expect(reglagesExtraction("gemini-4-argon")).toEqual({ thinking_level: "medium" });
  });

  it("modèle inconnu ou ancien : aucun réglage", () => {
    expect(reglagesExtraction("gemini-2.0-flash")).toEqual({});
    expect(reglagesExtraction("autre")).toEqual({});
  });
});

describe("reglagesConversation", () => {
  it("modèles Gemini connus : réflexion légère", () => {
    expect(reglagesConversation("gemini-3.8-flash")).toEqual({ thinking_level: "low" });
    expect(reglagesConversation("gemini-3.5-flash-lite")).toEqual({ thinking_level: "low" });
  });

  it("modèle inconnu : aucun réglage", () => {
    expect(reglagesConversation("autre")).toEqual({});
  });
});
