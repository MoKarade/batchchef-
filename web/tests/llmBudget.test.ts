// Plafond mensuel IA (max 5 $ CA / mois, soit 3,50 $ US par défaut) : comptabilisation
// par mois calendrier (fuseau de Toronto), blocage fail-closed et réinitialisation au 1er du mois.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  enregistrerUsageLlmFirestore,
  lireCoutMoisLlmUsdFirestore,
} from "@/lib/db/systemeRepo";
import {
  ErreurBudgetIaDepasse,
  PLAFOND_MENSUEL_IA_USD_DEFAUT,
  plafondMensuelIaUsd,
  verifierBudgetMensuelIa,
} from "@/lib/llmUsage";
import {
  desinstallerFakeFirestore,
  installerFakeFirestore,
  type FakeFirestore,
} from "./helpers/fakeFirestore";

const createSpy = vi.fn();

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    interactions = {
      create: (...args: unknown[]) => createSpy(...args),
    };
  },
}));

import { estimateShoppingCosts, parseRecipeFromPage } from "@/lib/llm";
import { transcrire } from "@/lib/transcription";

let fake: FakeFirestore;
let prevGeminiKey: string | undefined;
let prevBudgetEnv: string | undefined;

const DEC_07 = Date.parse("2026-12-07T14:30:00.000Z"); // 2026-12-07 09:30 EST
const JAN_01 = Date.parse("2027-01-01T05:00:00.000Z"); // 2027-01-01 00:00 EST

beforeEach(() => {
  fake = installerFakeFirestore();
  prevGeminiKey = process.env.GEMINI_API_KEY;
  prevBudgetEnv = process.env.BATCHCHEF_LLM_BUDGET_MENSUEL_USD;
  process.env.GEMINI_API_KEY = "cle-test-factice";
  delete process.env.BATCHCHEF_LLM_BUDGET_MENSUEL_USD;
  createSpy.mockReset();
});

afterEach(() => {
  desinstallerFakeFirestore();
  if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = prevGeminiKey;
  if (prevBudgetEnv === undefined) delete process.env.BATCHCHEF_LLM_BUDGET_MENSUEL_USD;
  else process.env.BATCHCHEF_LLM_BUDGET_MENSUEL_USD = prevBudgetEnv;
  vi.restoreAllMocks();
});

describe("plafondMensuelIaUsd", () => {
  it("retourne 2,14 $ US (~3 $ CA) par défaut et accepte une surcharge positive", () => {
    expect(PLAFOND_MENSUEL_IA_USD_DEFAUT).toBe(2.14);
    expect(plafondMensuelIaUsd(undefined)).toBe(2.14);
    expect(plafondMensuelIaUsd("")).toBe(2.14);
    expect(plafondMensuelIaUsd("5")).toBe(5);
    expect(plafondMensuelIaUsd("2.754")).toBe(2.75);
  });

  it("rejette 0, les nombres négatifs et les chaînes invalides", () => {
    expect(plafondMensuelIaUsd("0")).toBe(2.14);
    expect(plafondMensuelIaUsd("-2")).toBe(2.14);
    expect(plafondMensuelIaUsd("abc")).toBe(2.14);
  });
});

describe("suivi mensuel Firestore et bascule de mois", () => {
  it("reprend les logs existants du mois lors de l'initialisation du compteur mensuel", async () => {
    await fake.collection("llm_usage").doc("1").set({
      id: 1,
      at: "2026-12-02T12:00:00.000Z",
      action: "video",
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 2.0,
    });
    expect(await lireCoutMoisLlmUsdFirestore(DEC_07)).toBe(2.0);

    await enregistrerUsageLlmFirestore(
      { action: "parse", inputTokens: 100, outputTokens: 50, costUsd: 1.5 },
      DEC_07,
    );

    expect(await lireCoutMoisLlmUsdFirestore(DEC_07)).toBe(3.5);
    // Au 1er janvier à minuit (heure de Toronto), le mois repart à 0 sans manuel.
    expect(await lireCoutMoisLlmUsdFirestore(JAN_01)).toBe(0);
  });

  it("n'ajoute pas novembre à décembre même tout près de minuit EST", async () => {
    const finNovToronto = Date.parse("2026-12-01T04:59:59.000Z"); // 23:59:59 le 30 nov. à Toronto
    await enregistrerUsageLlmFirestore(
      { action: "estimate", inputTokens: 100, outputTokens: 50, costUsd: 3.4 },
      finNovToronto,
    );
    expect(await lireCoutMoisLlmUsdFirestore(finNovToronto)).toBe(3.4);
    expect(await lireCoutMoisLlmUsdFirestore(DEC_07)).toBe(0);
  });
});

describe("verifierBudgetMensuelIa (fail-closed)", () => {
  it("laisse passer sous 2,14 $ US (~3 $ CA) et bloque dès que le plafond est atteint", async () => {
    await enregistrerUsageLlmFirestore(
      { action: "parse", inputTokens: 10, outputTokens: 10, costUsd: 2.13 },
      DEC_07,
    );
    await expect(verifierBudgetMensuelIa(DEC_07)).resolves.toEqual({
      depenseUsd: 2.13,
      plafondUsd: 2.14,
    });

    await enregistrerUsageLlmFirestore(
      { action: "parse", inputTokens: 10, outputTokens: 10, costUsd: 0.01 },
      DEC_07,
    );
    await expect(verifierBudgetMensuelIa(DEC_07)).rejects.toBeInstanceOf(ErreurBudgetIaDepasse);
    await expect(verifierBudgetMensuelIa(JAN_01)).resolves.toEqual({
      depenseUsd: 0,
      plafondUsd: 2.14,
    });
  });

  it("refuse l'appel (fail-closed) si Firestore est indisponible", async () => {
    vi.spyOn(fake, "collection").mockImplementationOnce(() => {
      throw new Error("firestore-down");
    });
    await expect(verifierBudgetMensuelIa(DEC_07)).rejects.toThrow(
      /Impossible de vérifier le budget mensuel IA/,
    );
  });
});

describe("blocage effectif avant tout appel Gemini", () => {
  it("n'appelle jamais Gemini pour le parse, les prix ou la transcription si le plafond est atteint", async () => {
    await enregistrerUsageLlmFirestore(
      { action: "video", inputTokens: 1000, outputTokens: 500, costUsd: 3.5 },
      Date.now(),
    );

    await expect(parseRecipeFromPage("Poulet rôti 4 portions")).rejects.toBeInstanceOf(
      ErreurBudgetIaDepasse,
    );
    await expect(
      estimateShoppingCosts([{ canonical: "poulet", qty: 500, unit: "g" }]),
    ).rejects.toBeInstanceOf(ErreurBudgetIaDepasse);

    const audio = new Blob([new Uint8Array(64)], { type: "audio/wav" });
    const resAudio = await transcrire(audio);
    expect(resAudio.etat).toBe("echec");
    if (resAudio.etat === "echec") {
      expect(resAudio.motif).toContain("Budget mensuel IA atteint");
    }

    expect(createSpy).not.toHaveBeenCalled();
  });

  it("exécute et comptabilise normalement sous le plafond (local + aiSpendGuard ecosystem-bus)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    createSpy.mockResolvedValueOnce({
      output_text: JSON.stringify({
        title: "Soupe",
        servings: 2,
        imageUrl: null,
        instructions: "Cuire.",
        ingredients: [{ name: "Carotte", canonical: "carotte", qty: 2, unit: "unite", note: null }],
      }),
      usage: { total_input_tokens: 1000, total_output_tokens: 200 },
    });

    const parsed = await parseRecipeFromPage("Soupe carotte 2 portions");
    expect(parsed.title).toBe("Soupe");
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(await lireCoutMoisLlmUsdFirestore()).toBeGreaterThan(0);

    const guardSnap = await fake.collection("governance").doc("aiSpendGuard").get();
    expect(guardSnap.exists).toBe(true);
    const guardData = guardSnap.data() as { byApp?: { batchchef?: { requests?: number } } };
    expect(guardData.byApp?.batchchef?.requests).toBe(1);
  });

  it("bloque via aiSpendGuard lorsque le plafond batchchef (3 $ CA / mois) est déjà atteint sur ecosystem-bus", async () => {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Toronto",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(now);
    const month = `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}`;
    await fake.collection("governance").doc("aiSpendGuard").set({
      month,
      capCadGlobal: 30,
      appCapsCad: { batchchef: 3 },
      totalCad: 3.0,
      totalUsd: 2.14,
      byApp: { batchchef: { spendCad: 3.0, spendUsd: 2.14, inputTokens: 100, outputTokens: 100, requests: 5 } },
      updatedAt: now.toISOString(),
    });

    await expect(parseRecipeFromPage("Soupe carotte")).rejects.toBeInstanceOf(ErreurBudgetIaDepasse);
    expect(createSpy).not.toHaveBeenCalled();
  });
});
