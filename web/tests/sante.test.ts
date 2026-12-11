// GET /api/sante — sonde de santé publique pour la vigie de l'Atelier (modèle CarAI #204).
//
// Trois cas :
//   - Firestore non configuré : `estFirestoreConfigure()` vaut false → 503 sans fuite ;
//   - base joignable : `FakeFirestore` injecté via `setFirestoreTestOverride` → 200 ;
//   - base qui refuse la requête → 503, message brut seulement dans le journal serveur.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { creerFakeFirestore } from "./helpers/fakeFirestore";

const NO_STORE = "no-store";
const VARS_FIRESTORE = [
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "FIRESTORE_EMULATOR_HOST",
  "FIRESTORE_DATABASE_ID",
  "FIREBASE_CONFIG",
  "K_SERVICE",
  "GOOGLE_CLOUD_PROJECT",
] as const;

async function installerFakeApresReset(): Promise<void> {
  const { setFirestoreTestOverride } = await import("@/lib/db/firestore");
  setFirestoreTestOverride(creerFakeFirestore() as never);
}

async function sansConfigFirestore<T>(fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const k of VARS_FIRESTORE) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  const { setFirestoreTestOverride } = await import("@/lib/db/firestore");
  setFirestoreTestOverride(null);
  try {
    return await fn();
  } finally {
    for (const k of VARS_FIRESTORE) {
      if (saved[k] !== undefined) process.env[k] = saved[k];
    }
  }
}

beforeEach(() => {
  // Les cas ci-dessous ne parlent pas du commit : la variable ne doit pas venir de la machine.
  vi.stubEnv("SHORT_SHA", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/lib/db/firestore");
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("GET /api/sante — base non configurée (vrai lib/db/firestore)", () => {
  it("503 { ok: false, cause: \"base\" }, no-store, sans message brut", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("@/app/api/sante/route");
    const res = await sansConfigFirestore(() => GET());
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const corps = await res.text();
    expect(JSON.parse(corps)).toEqual({ ok: false, cause: "base" });
    expect(corps).not.toMatch(/FIREBASE|FIRESTORE|GOOGLE|manquant|non configur/i);
  });
});

describe("GET /api/sante — base en mémoire (FakeFirestore)", () => {
  it("200 { ok: true }, no-store", async () => {
    await installerFakeApresReset();
    const { GET } = await import("@/app/api/sante/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("une base qui refuse : 503, le détail part au journal serveur, jamais dans la réponse", async () => {
    const journal = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.doMock("@/lib/db/firestore", () => ({
      estFirestoreConfigure: () => true,
      verifierConnexionFirestore: async () => {
        throw new Error("quota dépassé sur firestore-secret-123.googleapis.com");
      },
    }));
    const { GET } = await import("@/app/api/sante/route");
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const corps = await res.text();
    expect(JSON.parse(corps)).toEqual({ ok: false, cause: "base" });
    expect(corps).not.toMatch(/quota|firestore|secret/i);
    expect(journal).toHaveBeenCalled();
  });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("GET /api/sante — commit servi", () => {
  const baseKo = () =>
    vi.doMock("@/lib/db/firestore", () => ({
      estFirestoreConfigure: () => true,
      verifierConnexionFirestore: async () => {
        throw new Error("hors service");
      },
    }));

  it("variable posée : les 7 premiers caractères, base ok", async () => {
    vi.stubEnv("SHORT_SHA", SHA);
    await installerFakeApresReset();
    const { GET } = await import("@/app/api/sante/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, commit: "0123456" });
  });

  it("variable posée : le commit est aussi rendu quand la base refuse", async () => {
    vi.stubEnv("SHORT_SHA", SHA);
    vi.spyOn(console, "error").mockImplementation(() => {});
    baseKo();
    const { GET } = await import("@/app/api/sante/route");
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, cause: "base", commit: "0123456" });
  });

  it.each(["", "pas-un-sha", "0123xyz", "012345"])(
    "valeur %j : champ absent, jamais une valeur inventée",
    async (valeur) => {
      vi.stubEnv("SHORT_SHA", valeur);
      await installerFakeApresReset();
      const { GET } = await import("@/app/api/sante/route");
      expect(await (await GET()).json()).toEqual({ ok: true });
    },
  );

  it("variable absente (local) : champ absent", async () => {
    vi.stubEnv("SHORT_SHA", undefined as unknown as string);
    await installerFakeApresReset();
    const { GET } = await import("@/app/api/sante/route");
    expect(await (await GET()).json()).toEqual({ ok: true });
  });
});
