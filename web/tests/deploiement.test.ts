// Garde de déploiement unifié Firebase Hosting + Cloud Run (`batchchef-proxy`) + Firestore (`batchchef`).

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const RACINE = resolve(process.cwd(), "..");

describe("configuration Firebase unifiée (ecosystem-hubperso / batchchef)", () => {
  it("firebase.json cible la base batchchef et route /api/** + OAuth vers batchchef-proxy (us-central1)", () => {
    const firebase = JSON.parse(readFileSync(resolve(RACINE, "firebase.json"), "utf8")) as {
      firestore?: { database?: string; rules?: string };
      hosting?: { rewrites?: Array<{ source?: string; run?: { serviceId?: string; region?: string } }> };
    };
    expect(firebase.firestore?.database).toBe("batchchef");
    expect(firebase.firestore?.rules).toBe("firestore.rules");
    const rewrites = firebase.hosting?.rewrites ?? [];
    for (const source of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
      "/api/**",
    ]) {
      expect(
        rewrites.some(
          (r) =>
            r.source === source &&
            r.run?.serviceId === "batchchef-proxy" &&
            r.run?.region === "us-central1",
        ),
        `rewrite manquant pour ${source}`,
      ).toBe(true);
    }
  });

  it(".firebaserc pointe vers le projet maître financeai-497112", () => {
    const rc = JSON.parse(readFileSync(resolve(RACINE, ".firebaserc"), "utf8")) as {
      projects?: { default?: string };
    };
    expect(rc.projects?.default).toBe("financeai-497112");
  });
});

describe("CSP — les cibles de formulaire couvrent Google uniquement (sans claude.ai/claude.com)", () => {
  const config = readFileSync(resolve(process.cwd(), "next.config.ts"), "utf8");

  it("la CSP est servie en blocage réel", () => {
    expect(config).toContain('{ key: "Content-Security-Policy", value: CSP }');
    expect(config).not.toContain('key: "Content-Security-Policy-Report-Only"');
  });

  it("`form-action` autorise Google / OAuth Gemini et exclut claude.ai / claude.com", () => {
    const ligne = config.split("\n").find((l) => l.trimStart().startsWith('"form-action '));
    expect(ligne, "directive form-action introuvable").toBeDefined();
    expect(ligne).toContain("https://accounts.google.com");
    expect(ligne).toContain("https://google.com");
    expect(ligne).toContain("https://*.google.com");
    expect(ligne).toContain("https://*.googleusercontent.com");
    expect(ligne).not.toContain("claude.ai");
    expect(ligne).not.toContain("claude.com");
  });
});

describe("import Firestore — les gardes du catalogue restent câblées", () => {
  const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };

  it("le script d'import Firestore existe vraiment", () => {
    expect(pkg.scripts["catalog:import:firestore"]).toEqual("tsx scripts/import-catalog-firestore.ts");
    expect(existsSync(resolve(process.cwd(), "scripts/import-catalog-firestore.ts"))).toBe(true);
  });

  it("l'import Firestore écrit les collections du catalogue et l'index de recherche", () => {
    const src = readFileSync(resolve(process.cwd(), "scripts/import-catalog-firestore.ts"), "utf8");
    for (const collection of ["catalog_recipes", "catalog_index", "catalog_meta"]) {
      expect(src, collection).toContain(collection);
    }
  });

  it("la quantité et son UNITÉ sont écrites ENSEMBLE", () => {
    const src = readFileSync(resolve(process.cwd(), "scripts/import-catalog-firestore.ts"), "utf8");
    const bloc = /ingredients\.push\(\{([\s\S]*?)\}\);/.exec(src)?.[1];
    expect(bloc, "le bloc de construction d'un ingrédient doit exister").toBeTruthy();
    expect(bloc, "qty doit être écrite").toContain("qty:");
    expect(bloc, "unit doit être écrite avec qty").toMatch(/\bunit\b/);
    expect(bloc, "note doit voyager avec les autres").toContain("note:");
  });

  it("la classification par type et la difficulté sont appliquées lors de l'import Firestore", () => {
    const src = readFileSync(resolve(process.cwd(), "scripts/import-catalog-firestore.ts"), "utf8")
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    expect(src).toMatch(/classerRecette\s*\(/);
    expect(src).toMatch(/estimerDifficulte\s*\(/);
  });

  it("⚠️ l'import Firestore passe par la formule partagée d'arrondi après multiplication", () => {
    const src = readFileSync(resolve(process.cwd(), "scripts/import-catalog-firestore.ts"), "utf8")
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    expect(src).toMatch(/normalizeQtyPourPortions\s*\(/);
    expect(src).not.toMatch(/\*\s*servings\s*\*\s*100/);
  });

  it("l'import du catalogue répare les noms et clés canoniques", () => {
    const src = readFileSync(resolve(process.cwd(), "scripts/import-catalog-firestore.ts"), "utf8")
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("import "))
      .join("\n");
    expect(src, "le nom d'affichage doit passer par reparerNom(...)").toMatch(/reparerNom\s*\(/);
    expect(src, "la clé doit passer par reparerCanonique(...)").toMatch(/reparerCanonique\s*\(/);
  });
});
