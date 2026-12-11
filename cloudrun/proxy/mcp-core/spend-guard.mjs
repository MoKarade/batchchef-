// spend-guard.mjs — Global + per-app AI spend guard (OCC on ecosystem-bus) and POST /api/ai/generate handler.
import { ECOSYSTEM_BUS_DB_ID, firestoreClient } from './firestore-rest-core.mjs';
import { verifyFirebaseOwnerJwt } from './security-guard.mjs';
import { errorResponse, jsonResponse } from './server-core.mjs';

export const AI_SPEND_GUARD_DOC_PATH = 'governance/aiSpendGuard';
export const DEFAULT_GLOBAL_CAP_CAD = 30;
export const DEFAULT_USD_TO_CAD = 1.40;
export const DEFAULT_RESERVE_CAD = 0.05;
export const DEFAULT_APP_CAPS_CAD = Object.freeze({
    driveai: 10,
    financeai: 5,
    prisme: 5,
    batchchef: 3,
    jobai: 3,
    vigilys: 3,
    carai: 1,
});

// USD per 1,000,000 tokens
export const DEFAULT_GEMINI_PRICING_USD_PER_1M = Object.freeze({
    'gemini-2.5-flash': { input: 0.30, output: 2.50 },
    'gemini-2.5-flash-lite': { input: 0.10, output: 0.40 },
    'gemini-2.5-pro': { input: 1.25, output: 10.00 },
    'gemini-2.0-flash': { input: 0.10, output: 0.40 },
    'gemini-1.5-flash': { input: 0.075, output: 0.30 },
    'gemini-1.5-pro': { input: 1.25, output: 5.00 },
});

const MODEL_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const APP_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const MAX_OCC_RETRIES = 6;

const TORONTO_MONTH_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
});

function currentMonthKey(nowMs = Date.now()) {
    const parts = TORONTO_MONTH_FMT.formatToParts(new Date(nowMs));
    const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const month = parts.find((p) => p.type === 'month')?.value ?? '01';
    return `${year}-${month}`;
}

function round6(n) {
    return Number(Number(n || 0).toFixed(6));
}

/**
 * Computes exact USD & CAD cost from Gemini token counts.
 */
export function calculateGeminiCost({
    model = 'gemini-2.5-flash',
    inputTokens = 0,
    outputTokens = 0,
    usdToCad = DEFAULT_USD_TO_CAD,
    pricingTable = DEFAULT_GEMINI_PRICING_USD_PER_1M,
} = {}) {
    const rates = pricingTable[model] ?? pricingTable['gemini-2.5-flash'] ?? { input: 0.30, output: 2.50 };
    const inTok = Math.max(0, Number(inputTokens) || 0);
    const outTok = Math.max(0, Number(outputTokens) || 0);
    const rateFx = Number.isFinite(Number(usdToCad)) && Number(usdToCad) > 0 ? Number(usdToCad) : DEFAULT_USD_TO_CAD;
    const costUsd = round6((inTok / 1_000_000) * rates.input + (outTok / 1_000_000) * rates.output);
    const costCad = round6(costUsd * rateFx);
    return {
        model,
        inputTokens: inTok,
        outputTokens: outTok,
        totalTokens: inTok + outTok,
        costUsd,
        costCad,
        usdToCad: rateFx,
    };
}

function extractGeminiUsage(geminiResponse) {
    const meta = geminiResponse?.usageMetadata ?? {};
    const inputTokens = Math.max(0, Number(meta.promptTokenCount) || 0);
    const candidates = Math.max(0, Number(meta.candidatesTokenCount) || 0);
    const thoughts = Math.max(0, Number(meta.thoughtsTokenCount) || 0);
    const outputTokens = candidates + thoughts;
    return { inputTokens, outputTokens };
}

function normalizeGuardState(rawData, monthKey) {
    const sameMonth = rawData?.month === monthKey;
    const capCadGlobal = Number.isFinite(Number(rawData?.capCadGlobal)) && Number(rawData.capCadGlobal) > 0
        ? Number(rawData.capCadGlobal)
        : DEFAULT_GLOBAL_CAP_CAD;
    const appCapsCad = {
        ...DEFAULT_APP_CAPS_CAD,
        ...(rawData?.appCapsCad && typeof rawData.appCapsCad === 'object' ? rawData.appCapsCad : {}),
    };
    const totalCad = sameMonth && Number.isFinite(Number(rawData?.totalCad)) ? Math.max(0, Number(rawData.totalCad)) : 0;
    const totalUsd = sameMonth && Number.isFinite(Number(rawData?.totalUsd)) ? Math.max(0, Number(rawData.totalUsd)) : 0;
    const byApp = sameMonth && rawData?.byApp && typeof rawData.byApp === 'object' ? { ...rawData.byApp } : {};
    return { month: monthKey, capCadGlobal, appCapsCad, totalCad, totalUsd, byApp };
}

function resolveBus({ busFirestore, firestore, projectId, fetchImpl, now }) {
    if (busFirestore) return busFirestore;
    if (firestore) {
        return firestore.dbId === ECOSYSTEM_BUS_DB_ID ? firestore : firestore.sibling(ECOSYSTEM_BUS_DB_ID);
    }
    if (projectId) {
        return firestoreClient(projectId, ECOSYSTEM_BUS_DB_ID, { fetchImpl, now });
    }
    throw new Error('busFirestore, firestore, or projectId is required for spend-guard');
}

async function updateGuardWithOcc(bus, monthKey, nowFn, mutator) {
    for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
        const doc = await bus.get(AI_SPEND_GUARD_DOC_PATH);
        const state = normalizeGuardState(doc?.data, monthKey);
        const decision = mutator(state);
        if (decision && decision.abort) {
            return decision;
        }

        const nextPayload = {
            ...state,
            updatedAt: new Date(nowFn()).toISOString(),
        };

        try {
            const saved = await bus.patch(
                AI_SPEND_GUARD_DOC_PATH,
                nextPayload,
                doc?.updateTime ? { updateTime: doc.updateTime } : { exists: false },
            );
            return { committed: true, state: saved?.data ?? nextPayload, decision };
        } catch (err) {
            if (err?.code === 'OCC_CONFLICT' && attempt + 1 < MAX_OCC_RETRIES) {
                continue;
            }
            throw err;
        }
    }
    const err = new Error('aiSpendGuard OCC retry budget exhausted');
    err.code = 'OCC_CONFLICT';
    throw err;
}

/**
 * Atomically checks and reserves AI spend under OCC, executes the AI operation,
 * then reconciles exact token counts and USD/CAD cost (or rolls back reservation on failure).
 */
export async function reserveAndRecordAiSpend({
    busFirestore,
    firestore,
    projectId,
    fetchImpl,
    appId,
    model = 'gemini-2.5-flash',
    estimatedCad = DEFAULT_RESERVE_CAD,
    usdToCad = DEFAULT_USD_TO_CAD,
    pricingTable = DEFAULT_GEMINI_PRICING_USD_PER_1M,
    now = Date.now,
    execute,
}) {
    const cleanApp = String(appId ?? '').trim().toLowerCase();
    if (!APP_ID_RE.test(cleanApp)) {
        throw new Error(`Invalid appId for spend-guard: ${appId}`);
    }
    if (typeof execute !== 'function') {
        throw new Error('execute callback is required');
    }

    const reserveCad = Math.max(0, Number(estimatedCad) || 0);
    const bus = resolveBus({ busFirestore, firestore, projectId, fetchImpl, now });
    const monthKey = currentMonthKey(now());

    // Phase 1: Atomic OCC reservation check
    const phase1 = await updateGuardWithOcc(bus, monthKey, now, (state) => {
        const appCap = Number(state.appCapsCad[cleanApp] ?? 1);
        const appEntry = state.byApp[cleanApp] ?? {
            spendCad: 0,
            spendUsd: 0,
            inputTokens: 0,
            outputTokens: 0,
            requests: 0,
        };
        const currentAppCad = Number(appEntry.spendCad) || 0;

        if (state.totalCad + reserveCad > state.capCadGlobal) {
            return {
                abort: true,
                reason: 'global_cap_exceeded',
                budget: {
                    month: monthKey,
                    appId: cleanApp,
                    totalCad: round6(state.totalCad),
                    capCadGlobal: state.capCadGlobal,
                    appSpendCad: round6(currentAppCad),
                    appCapCad: appCap,
                },
            };
        }
        if (currentAppCad + reserveCad > appCap) {
            return {
                abort: true,
                reason: 'app_cap_exceeded',
                budget: {
                    month: monthKey,
                    appId: cleanApp,
                    totalCad: round6(state.totalCad),
                    capCadGlobal: state.capCadGlobal,
                    appSpendCad: round6(currentAppCad),
                    appCapCad: appCap,
                },
            };
        }

        state.totalCad = round6(state.totalCad + reserveCad);
        state.byApp[cleanApp] = {
            ...appEntry,
            spendCad: round6(currentAppCad + reserveCad),
            requests: (Number(appEntry.requests) || 0) + 1,
        };
        return { abort: false, appCap };
    });

    if (phase1.abort) {
        return {
            ok: false,
            status: 429,
            error: 'budget_cap_reached',
            reason: phase1.reason,
            budget: phase1.budget,
        };
    }

    // Phase 2: Run Gemini call and reconcile exact usage via OCC
    let result;
    try {
        result = await execute();
    } catch (err) {
        // Best-effort rollback of reserved CAD on upstream failure
        await updateGuardWithOcc(bus, monthKey, now, (state) => {
            const appEntry = state.byApp[cleanApp] ?? { spendCad: 0, spendUsd: 0, inputTokens: 0, outputTokens: 0, requests: 0 };
            state.totalCad = round6(Math.max(0, state.totalCad - reserveCad));
            state.byApp[cleanApp] = {
                ...appEntry,
                spendCad: round6(Math.max(0, (Number(appEntry.spendCad) || 0) - reserveCad)),
            };
            return { abort: false };
        }).catch(() => {});
        throw err;
    }

    const usageRaw = result?.usage ?? extractGeminiUsage(result?.response ?? result);
    const usage = calculateGeminiCost({
        model,
        inputTokens: usageRaw.inputTokens,
        outputTokens: usageRaw.outputTokens,
        usdToCad,
        pricingTable,
    });

    const deltaCad = usage.costCad - reserveCad;
    const phase2 = await updateGuardWithOcc(bus, monthKey, now, (state) => {
        const appEntry = state.byApp[cleanApp] ?? { spendCad: 0, spendUsd: 0, inputTokens: 0, outputTokens: 0, requests: 0 };
        state.totalCad = round6(Math.max(0, state.totalCad + deltaCad));
        state.totalUsd = round6(Math.max(0, state.totalUsd + usage.costUsd));
        state.byApp[cleanApp] = {
            ...appEntry,
            spendCad: round6(Math.max(0, (Number(appEntry.spendCad) || 0) + deltaCad)),
            spendUsd: round6((Number(appEntry.spendUsd) || 0) + usage.costUsd),
            inputTokens: (Number(appEntry.inputTokens) || 0) + usage.inputTokens,
            outputTokens: (Number(appEntry.outputTokens) || 0) + usage.outputTokens,
        };
        return { abort: false };
    });

    const finalState = phase2.state;
    return {
        ok: true,
        status: 200,
        result,
        usage,
        budget: {
            month: finalState.month,
            appId: cleanApp,
            totalCad: round6(finalState.totalCad),
            capCadGlobal: finalState.capCadGlobal,
            appSpendCad: round6(finalState.byApp?.[cleanApp]?.spendCad ?? 0),
            appCapCad: Number(finalState.appCapsCad?.[cleanApp] ?? 1),
        },
    };
}

/**
 * Route handler for `POST /api/ai/generate`:
 * 1. Verifies Firebase RS256 Owner JWT
 * 2. Enforces global + per-app spend caps via OCC on `ecosystem-bus/governance/aiSpendGuard`
 * 3. Calls Gemini REST `v1beta/models/<model>:generateContent` with server `GEMINI_API_KEY`
 * 4. Records exact token counts and USD/CAD spend.
 */
export async function handleAiGenerate(request, opts = {}) {
    if (request.method === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: {
                'access-control-allow-methods': 'POST, OPTIONS',
                'access-control-allow-headers': 'Authorization, Content-Type',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
            },
        });
    }
    if (request.method !== 'POST') {
        return errorResponse(405, 'Method not allowed.', 'method_not_allowed', { allow: 'POST, OPTIONS' });
    }

    const auth = await verifyFirebaseOwnerJwt(request.headers.get('authorization'), {
        projectId: opts.hubProjectId ?? opts.projectId,
        ownerUid: opts.ownerUid,
        ownerEmail: opts.ownerEmail,
        certsUrl: opts.certsUrl,
        certsStore: opts.certsStore,
        fetchImpl: opts.fetchImpl,
        now: opts.now,
        signal: request.signal,
    });
    if (!auth.ok) {
        return errorResponse(401, 'Unauthorized.', 'unauthorized');
    }

    const geminiApiKey = String(opts.geminiApiKey ?? '').trim();
    if (!geminiApiKey) {
        return errorResponse(503, 'Gemini API key is not configured.', 'ai_unconfigured');
    }

    let body;
    try {
        body = await request.json();
    } catch {
        return errorResponse(400, 'Invalid JSON body.', 'invalid_json');
    }
    if (!body || typeof body !== 'object' || !Array.isArray(body.contents) || body.contents.length === 0) {
        return errorResponse(400, 'contents array is required.', 'invalid_request');
    }

    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'gemini-2.5-flash';
    if (!MODEL_NAME_RE.test(model)) {
        return errorResponse(400, 'Invalid Gemini model name.', 'invalid_model');
    }

    const appId = String(body.appId ?? opts.appId ?? '').trim().toLowerCase();
    if (!APP_ID_RE.test(appId)) {
        return errorResponse(400, 'Valid appId is required.', 'invalid_app_id');
    }

    const fetchFn = opts.fetchImpl ?? fetch;
    const geminiPayload = {
        contents: body.contents,
        ...(body.systemInstruction ? { systemInstruction: body.systemInstruction } : {}),
        ...(body.generationConfig ? { generationConfig: body.generationConfig } : {}),
        ...(body.safetySettings ? { safetySettings: body.safetySettings } : {}),
    };

    try {
        const outcome = await reserveAndRecordAiSpend({
            busFirestore: opts.busFirestore,
            firestore: opts.firestore,
            projectId: opts.projectId ?? opts.hubProjectId,
            fetchImpl: fetchFn,
            appId,
            model,
            estimatedCad: opts.estimatedCad ?? DEFAULT_RESERVE_CAD,
            usdToCad: opts.usdToCad ?? DEFAULT_USD_TO_CAD,
            pricingTable: opts.pricingTable,
            now: opts.now,
            execute: async () => {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
                const signal = request.signal
                    ? AbortSignal.any([request.signal, AbortSignal.timeout(30_000)])
                    : AbortSignal.timeout(30_000);
                const rep = await fetchFn(url, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        'x-goog-api-key': geminiApiKey,
                    },
                    body: JSON.stringify(geminiPayload),
                    signal,
                });
                if (!rep.ok) {
                    const err = new Error(`Gemini HTTP ${rep.status}`);
                    err.status = rep.status;
                    throw err;
                }
                return await rep.json();
            },
        });

        if (!outcome.ok) {
            return jsonResponse(
                {
                    error: {
                        type: 'budget_cap_reached',
                        message: `Monthly AI spend cap reached (${outcome.reason}).`,
                    },
                    reason: outcome.reason,
                    budget: outcome.budget,
                },
                429,
            );
        }

        return jsonResponse({
            ok: true,
            model,
            response: outcome.result,
            usage: outcome.usage,
            budget: outcome.budget,
        });
    } catch (err) {
        const status = err?.status && err.status >= 400 && err.status < 500 ? 400 : 502;
        return errorResponse(status, 'AI generation upstream failure.', 'ai_upstream_error');
    }
}
