// lib/db/systemeRepo.ts — accès Cloud Firestore pour l'usage LLM et les gardes OAuth MCP.

import { FieldValue } from "firebase-admin/firestore";
import { getEcosystemBusDb, getFirestoreDb, prochainId } from "./firestore";
import type { LlmUsageDoc } from "./types";

const COLL_USAGE = "llm_usage";
const COLL_TOTAUX = "llm_usage_totals";
const COLL_CONSUMED = "oauthReplay";
const COLL_ATTEMPTS = "mcp_oauth_attempts";

function estErreurDejaExistant(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === 6 || e.code === "already-exists" || e.code === "ALREADY_EXISTS") return true;
  if (typeof e.message === "string" && e.message.toLowerCase().includes("already exists")) return true;
  return false;
}

export async function enregistrerUsageLlmFirestore(
  input: {
    action: string;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  },
  nowMs: number = Date.now(),
): Promise<void> {
  const db = getFirestoreDb();
  const id = await prochainId("llm_usage");
  const mois = cleMoisToronto(nowMs);
  const refMois = db.collection(COLL_TOTAUX).doc(`mois-${mois}`);
  const moisSnap = await refMois.get();
  const anterieur = moisSnap.exists ? null : await sommeUsageMoisDepuisLogs(mois);

  const doc: LlmUsageDoc = {
    id,
    at: new Date(nowMs).toISOString(),
    action: input.action,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    costUsd: input.costUsd,
  };
  const wb = db.batch();
  wb.set(db.collection(COLL_USAGE).doc(String(id)), doc);
  wb.set(
    db.collection(COLL_TOTAUX).doc("global"),
    {
      totalCostUsd: FieldValue.increment(input.costUsd),
      totalInputTokens: FieldValue.increment(input.inputTokens),
      totalOutputTokens: FieldValue.increment(input.outputTokens),
      count: FieldValue.increment(1),
    },
    { merge: true },
  );
  if (anterieur === null) {
    wb.set(
      refMois,
      {
        month: mois,
        totalCostUsd: FieldValue.increment(input.costUsd),
        totalInputTokens: FieldValue.increment(input.inputTokens),
        totalOutputTokens: FieldValue.increment(input.outputTokens),
        count: FieldValue.increment(1),
      },
      { merge: true },
    );
  } else {
    wb.set(refMois, {
      month: mois,
      totalCostUsd: round6(anterieur.costUsd + input.costUsd),
      totalInputTokens: anterieur.inputTokens + input.inputTokens,
      totalOutputTokens: anterieur.outputTokens + input.outputTokens,
      count: anterieur.count + 1,
    });
  }
  await wb.commit();
}

export interface ResumeCoutsLlm {
  todayUsd: number;
  weekUsd: number;
  monthUsd: number;
  totalUsd: number;
  daily: Array<{ date: string; amountUsd: number }>;
  monthly: Array<{ month: string; amountUsd: number }>;
  calls: number | null;
}

const TORONTO_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function dateTorontoCle(ms: number): string {
  const parts = TORONTO_DAY_FMT.formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function decalerJourCle(dateKey: string, delta: number): string {
  const d = new Date(`${dateKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function cleMoisToronto(nowMs: number = Date.now()): string {
  return dateTorontoCle(nowMs).slice(0, 7);
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

async function sommeUsageMoisDepuisLogs(mois: string): Promise<{
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  count: number;
}> {
  const db = getFirestoreDb();
  const querySinceIso = `${decalerJourCle(`${mois}-01`, -1)}T00:00:00.000Z`;
  const snap = await db.collection(COLL_USAGE).where("at", ">=", querySinceIso).get();
  let costUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let count = 0;
  for (const docSnap of snap.docs) {
    const data = docSnap.data() as Partial<LlmUsageDoc>;
    const ms = typeof data.at === "string" ? Date.parse(data.at) : Number.NaN;
    if (!Number.isFinite(ms)) continue;
    if (!cleMoisToronto(ms).startsWith(mois)) continue;
    const cost =
      typeof data.costUsd === "number" && Number.isFinite(data.costUsd) && data.costUsd >= 0
        ? data.costUsd
        : 0;
    const inTok =
      typeof data.inputTokens === "number" && Number.isFinite(data.inputTokens) && data.inputTokens > 0
        ? data.inputTokens
        : 0;
    const outTok =
      typeof data.outputTokens === "number" && Number.isFinite(data.outputTokens) && data.outputTokens > 0
        ? data.outputTokens
        : 0;
    costUsd += cost;
    inputTokens += inTok;
    outputTokens += outTok;
    count += 1;
  }
  return { costUsd: round6(costUsd), inputTokens, outputTokens, count };
}

export async function lireCoutMoisLlmUsdFirestore(nowMs: number = Date.now()): Promise<number> {
  const mois = cleMoisToronto(nowMs);
  const snap = await getFirestoreDb().collection(COLL_TOTAUX).doc(`mois-${mois}`).get();
  if (snap.exists) {
    const raw = Number(snap.data()?.totalCostUsd ?? 0);
    return round6(Math.max(0, Number.isFinite(raw) ? raw : 0));
  }
  return round6((await sommeUsageMoisDepuisLogs(mois)).costUsd);
}

export async function lireResumeCoutsLlmFirestore(nowMs: number = Date.now()): Promise<ResumeCoutsLlm> {
  const db = getFirestoreDb();
  const today = dateTorontoCle(nowMs);
  const currentMonth = today.slice(0, 7);
  const weekStart = decalerJourCle(today, -6);
  const cutoff31d = decalerJourCle(today, -30);
  const monthStart = `${currentMonth}-01`;
  const earliestNeeded = cutoff31d < monthStart ? cutoff31d : monthStart;
  const querySinceIso = `${decalerJourCle(earliestNeeded, -1)}T00:00:00.000Z`;

  const [totSnap, usageSnap] = await Promise.all([
    db.collection(COLL_TOTAUX).doc("global").get(),
    db.collection(COLL_USAGE).where("at", ">=", querySinceIso).get(),
  ]);

  const byDay = new Map<string, number>();
  let monthUsd = 0;
  let weekUsd = 0;
  let sumRecent = 0;

  for (const docSnap of usageSnap.docs) {
    const data = docSnap.data() as Partial<LlmUsageDoc>;
    const cost = typeof data.costUsd === "number" && Number.isFinite(data.costUsd) && data.costUsd >= 0
      ? data.costUsd
      : 0;
    const ms = typeof data.at === "string" ? Date.parse(data.at) : Number.NaN;
    if (!Number.isFinite(ms)) continue;
    const dayKey = dateTorontoCle(ms);
    sumRecent += cost;
    if (dayKey >= cutoff31d && dayKey <= today) {
      byDay.set(dayKey, (byDay.get(dayKey) ?? 0) + cost);
    }
    if (dayKey >= weekStart && dayKey <= today) {
      weekUsd += cost;
    }
    if (dayKey.startsWith(currentMonth)) {
      monthUsd += cost;
    }
  }

  const daily = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amt]) => ({ date, amountUsd: round6(amt) }));

  const totData = totSnap.data() as { totalCostUsd?: unknown; count?: unknown } | undefined;
  const totRaw = Number(totData?.totalCostUsd ?? 0);
  const totalUsd = round6(Math.max(Number.isFinite(totRaw) && totRaw >= 0 ? totRaw : 0, sumRecent));
  const roundedMonth = round6(monthUsd);
  const callsRaw = Number(totData?.count);
  const calls = Number.isFinite(callsRaw) && callsRaw >= 0 ? Math.floor(callsRaw) : usageSnap.size;

  return {
    todayUsd: round6(byDay.get(today) ?? 0),
    weekUsd: round6(weekUsd),
    monthUsd: roundedMonth,
    totalUsd,
    daily,
    monthly: roundedMonth > 0 ? [{ month: currentMonth, amountUsd: roundedMonth }] : [],
    calls,
  };
}

export async function lireCoutTotalLlmUsdFirestore(): Promise<number> {
  const snap = await getFirestoreDb().collection(COLL_TOTAUX).doc("global").get();
  const sum = Number(snap.data()?.totalCostUsd ?? 0);
  return Math.round((Number.isFinite(sum) ? sum : 0) * 100) / 100;
}

export async function consommerJtiFirestore(jti: string, expireA: Date): Promise<boolean> {
  const ref = getEcosystemBusDb().collection(COLL_CONSUMED).doc(jti);
  try {
    await ref.create({
      jti,
      appId: "batchchef",
      expMs: expireA.getTime(),
      consumedAtMs: Date.now(),
      expiresAt: expireA.toISOString(),
      consumedAt: new Date().toISOString(),
    });
    return true;
  } catch (err) {
    if (estErreurDejaExistant(err)) return false;
    throw err;
  }
}

export async function purgerJtiExpiresFirestore(maintenant: Date = new Date()): Promise<void> {
  const db = getEcosystemBusDb();
  const snap = await db
    .collection(COLL_CONSUMED)
    .where("expiresAt", "<", maintenant.toISOString())
    .limit(200)
    .get();
  if (snap.empty) return;
  const wb = db.batch();
  for (const d of snap.docs) wb.delete(d.ref);
  await wb.commit();
}

export async function lireEchecsOauthFirestore(fenetre: string): Promise<number> {
  const snap = await getFirestoreDb().collection(COLL_ATTEMPTS).doc(fenetre).get();
  return Number(snap.data()?.echecs ?? 0);
}

export async function noterEchecOauthFirestore(fenetre: string): Promise<void> {
  await getFirestoreDb()
    .collection(COLL_ATTEMPTS)
    .doc(fenetre)
    .set({ fenetre, echecs: FieldValue.increment(1) }, { merge: true });
}
