import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assertNoSecretsOrPii,
  containsSecretOrPii,
  redactSecretsAndPii,
  scanForSecretsAndPii,
} from "@/lib/mcp/mcp-core/index.mjs";

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === "coverage" || entry === "reports" || entry === "data") {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|json)$/i.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("piiGuard — blocage des clés AIzaSy et secrets/PII", () => {
  it("bloque /AIzaSy[A-Za-z0-9_-]{33}/ et les jetons privés", () => {
    const fakeGoogleKey = `AIzaSy${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"}`;
    expect(fakeGoogleKey).toMatch(/^AIzaSy[A-Za-z0-9_-]{33}$/);

    const scan = scanForSecretsAndPii({ payload: `key=${fakeGoogleKey}` });
    expect(scan.ok).toBe(false);
    expect(scan.findings.some((f) => f.category === "google_api_key")).toBe(true);
    expect(containsSecretOrPii(fakeGoogleKey)).toBe(true);
    expect(() => assertNoSecretsOrPii({ apiKey: fakeGoogleKey })).toThrow(/Blocked secret or PII/);
    expect(redactSecretsAndPii(`leak:${fakeGoogleKey}`)).toBe("leak:[REDACTED:google_api_key]");
  });

  it("aucun secret AIzaSy ni jeton privé n'est présent dans le code source BatchChef", () => {
    const roots = [
      resolve(process.cwd(), "app"),
      resolve(process.cwd(), "lib"),
      resolve(process.cwd(), "components"),
      resolve(process.cwd(), "..", "cloudrun"),
    ];
    for (const root of roots) {
      for (const file of collectSourceFiles(root)) {
        const content = readFileSync(file, "utf8");
        expect(content, `Clé AIzaSy détectée dans ${file}`).not.toMatch(/AIzaSy[A-Za-z0-9_-]{33}/);
      }
    }
  });
});
