// bridges.mjs — Cross-app ecosystem-bus bridges (snapshots, idempotent 30d events, sibling DB reads, 60s alerts cache, 6 app bridges).
import { createHash } from 'node:crypto';
import { ECOSYSTEM_BUS_DB_ID, firestoreClient } from './firestore-rest-core.mjs';
import { assertNoSecretsOrPii } from './pii-guard.mjs';
import { AI_SPEND_GUARD_DOC_PATH, DEFAULT_GLOBAL_CAP_CAD } from './spend-guard.mjs';

export const ALERTS_CACHE_TTL_MS = 60_000;
export const DEFAULT_EVENT_TTL_DAYS = 30;
const MAX_OCC_RETRIES = 4;

function safeEventDocId(dedupeKey) {
    const raw = String(dedupeKey ?? '').trim();
    if (!raw) {
        throw new Error('dedupeKey is required for emitEvent');
    }
    if (/^[A-Za-z0-9_-]{4,100}$/.test(raw)) return raw;
    return `ev_${createHash('sha256').update(raw).digest('hex').slice(0, 40)}`;
}

function normalizeAppId(appId) {
    const clean = String(appId ?? '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(clean)) {
        throw new Error(`Invalid appId: ${appId}`);
    }
    return clean;
}

/**
 * Creates a cross-app ecosystem bridge bound to `(projectId, selfAppId, firestore)`.
 */
export function createEcosystemBridge({
    projectId,
    selfAppId,
    firestore,
    busFirestore,
    fetchImpl,
    now = Date.now,
} = {}) {
    const cleanSelfApp = normalizeAppId(selfAppId);
    const cleanProjectId = String(projectId ?? firestore?.projectId ?? busFirestore?.projectId ?? '').trim();
    if (!cleanProjectId && !firestore && !busFirestore) {
        throw new Error('projectId or firestore client is required for createEcosystemBridge');
    }

    const baseClient = firestore
        ?? (busFirestore
            ? busFirestore.sibling(cleanSelfApp)
            : firestoreClient(cleanProjectId, cleanSelfApp, { fetchImpl, now }));

    const bus = busFirestore
        ?? (baseClient.dbId === ECOSYSTEM_BUS_DB_ID
            ? baseClient
            : baseClient.sibling(ECOSYSTEM_BUS_DB_ID));

    let alertsCache = null;

    function clearCache() {
        alertsCache = null;
    }

    /**
     * Publishes a compact sanitized app snapshot to `databases/ecosystem-bus/documents/snapshots/{selfAppId}` using OCC.
     */
    async function publishSnapshot(snapshot, opts = {}) {
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
            throw new Error('snapshot must be a plain object');
        }
        assertNoSecretsOrPii(snapshot, opts.piiOpts);

        const docPath = `snapshots/${cleanSelfApp}`;
        for (let attempt = 0; attempt < MAX_OCC_RETRIES; attempt++) {
            const existing = await bus.get(docPath, { signal: opts.signal });
            const nowMs = now();
            const payload = {
                ...snapshot,
                appId: cleanSelfApp,
                updatedAt: new Date(nowMs).toISOString(),
                updatedAtMs: nowMs,
            };
            try {
                const saved = await bus.patch(
                    docPath,
                    payload,
                    existing?.updateTime ? { updateTime: existing.updateTime, signal: opts.signal } : { exists: false, signal: opts.signal },
                );
                return saved?.data ?? payload;
            } catch (err) {
                if (err?.code === 'OCC_CONFLICT' && attempt + 1 < MAX_OCC_RETRIES) {
                    continue;
                }
                throw err;
            }
        }
        const err = new Error('Snapshot OCC retry budget exhausted');
        err.code = 'OCC_CONFLICT';
        throw err;
    }

    /**
     * Emits an idempotent cross-app event with 30-day TTL using `exists: false` on `events/{eventId}`.
     */
    async function emitEvent({
        type,
        targetApp = 'all',
        payload = {},
        dedupeKey,
        severity = 'info',
        title = '',
        summary = '',
        ttlDays = DEFAULT_EVENT_TTL_DAYS,
        signal,
        piiOpts,
    }) {
        if (!type || typeof type !== 'string') {
            throw new Error('type is required for emitEvent');
        }
        const eventId = safeEventDocId(dedupeKey);
        const ttl = Math.max(1, Math.min(90, Number(ttlDays) || DEFAULT_EVENT_TTL_DAYS));
        const nowMs = now();
        const expiresAtMs = nowMs + ttl * 86_400_000;
        const expiresAt = new Date(expiresAtMs).toISOString();

        const eventDoc = {
            eventId,
            dedupeKey: String(dedupeKey),
            sourceApp: cleanSelfApp,
            targetApp: String(targetApp || 'all').trim().toLowerCase(),
            type: type.trim(),
            severity: ['info', 'warn', 'critical'].includes(severity) ? severity : 'info',
            title: String(title || type).slice(0, 140),
            summary: String(summary || '').slice(0, 280),
            payload: payload && typeof payload === 'object' ? payload : {},
            resolved: false,
            createdAtMs: nowMs,
            createdAt: new Date(nowMs).toISOString(),
            expiresAtMs,
            expiresAt,
        };

        assertNoSecretsOrPii(eventDoc, piiOpts);

        try {
            await bus.patch(`events/${eventId}`, eventDoc, { exists: false, signal });
            alertsCache = null;
            return { created: true, deduplicated: false, eventId, expiresAt };
        } catch (err) {
            if (err?.code === 'OCC_CONFLICT') {
                return { created: false, deduplicated: true, eventId, expiresAt };
            }
            throw err;
        }
    }

    /**
     * Cross-reads a document from a sibling Firestore database in the same master project.
     */
    async function readPeerDatabase(peerDbId, docPath, opts = {}) {
        const cleanPeer = String(peerDbId ?? '').trim();
        if (!cleanPeer) throw new Error('peerDbId is required');
        const peerClient = baseClient.dbId === cleanPeer ? baseClient : baseClient.sibling(cleanPeer);
        return peerClient.get(docPath, opts);
    }

    /**
     * Reads active ecosystem alerts from `ecosystem-bus/events` with a 60-second in-memory cache.
     */
    async function readEcosystemAlerts({
        forceRefresh = false,
        targetApp = null,
        maxAlerts = 20,
        signal,
    } = {}) {
        const nowMs = now();
        let allEvents;
        let fromCache = false;

        if (!forceRefresh && alertsCache && nowMs < alertsCache.expiresAt) {
            allEvents = alertsCache.events;
            fromCache = true;
        } else {
            const listed = await bus.list('events', { pageSize: 100, signal });
            allEvents = (listed.documents ?? [])
                .map((d) => d.data)
                .filter((ev) => ev && ev.resolved !== true && (typeof ev.expiresAtMs !== 'number' || ev.expiresAtMs > nowMs))
                .sort((a, b) => (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0));
            alertsCache = { events: allEvents, expiresAt: nowMs + ALERTS_CACHE_TTL_MS };
        }

        const filterTarget = targetApp ? String(targetApp).trim().toLowerCase() : null;
        const filtered = filterTarget
            ? allEvents.filter((ev) => ev.targetApp === 'all' || ev.targetApp === filterTarget)
            : allEvents;

        return {
            cached: fromCache,
            fetchedAt: new Date(nowMs).toISOString(),
            alerts: filtered.slice(0, Math.max(1, Math.min(100, maxAlerts))),
        };
    }

    async function readSnapshot(appId, opts = {}) {
        const target = normalizeAppId(appId);
        const doc = await bus.get(`snapshots/${target}`, opts);
        return doc?.data ?? null;
    }

    // ─── Bridge 1: CarAI <-> FinanceAI ──────────────────────────────────────────────────────────
    async function readCarAiToFinanceTco(opts = {}) {
        const snap = await readSnapshot('carai', opts);
        let latest = null;
        if (opts.includePeerDb && !snap) {
            latest = (await readPeerDatabase('carai', 'latestState/current', opts))?.data ?? null;
        }
        const src = snap ?? latest;
        if (!src) return { available: false };
        return {
            available: true,
            monthlyTcoCad: src.monthlyTcoCad ?? null,
            fuelOrEnergyCad: src.fuelOrEnergyCad ?? null,
            insuranceCad: src.insuranceCad ?? null,
            maintenanceCad: src.maintenanceCad ?? null,
            odometerKm: src.odometerKm ?? null,
            costPerKmCad: src.costPerKmCad ?? null,
            updatedAt: src.updatedAt ?? null,
        };
    }

    async function readFinanceToCarVehicleCosts(opts = {}) {
        const snap = await readSnapshot('financeai', opts);
        if (!snap) return { available: false };
        return {
            available: true,
            monthlyVehicleSpendCad: snap.monthlyVehicleSpendCad ?? null,
            vehicleBudgetCad: snap.vehicleBudgetCad ?? null,
            recentVehicleTransactions: Array.isArray(snap.recentVehicleTransactions)
                ? snap.recentVehicleTransactions.slice(0, 10)
                : [],
            updatedAt: snap.updatedAt ?? null,
        };
    }

    // ─── Bridge 2: DriveAI <-> FinanceAI & CarAI ────────────────────────────────────────────────
    async function readDriveAiCrossAppSignals(opts = {}) {
        const snap = await readSnapshot('driveai', opts);
        if (!snap) return { available: false };
        return {
            available: true,
            fiscalSignals: Array.isArray(snap.fiscalSignals) ? snap.fiscalSignals : [],
            vehicleDocSignals: Array.isArray(snap.vehicleDocSignals) ? snap.vehicleDocSignals : [],
            careerDocSignals: Array.isArray(snap.careerDocSignals) ? snap.careerDocSignals : [],
            pendingActionsCount: Number(snap.pendingActionsCount) || 0,
            updatedAt: snap.updatedAt ?? null,
        };
    }

    // ─── Bridge 3: JobAI <-> CarAI + FinanceAI + DriveAI ────────────────────────────────────────
    async function readJobAiEcosystemContext(opts = {}) {
        const [carRes, finRes, drvRes] = await Promise.allSettled([
            readCarAiToFinanceTco(opts),
            readSnapshot('financeai', opts),
            readDriveAiCrossAppSignals(opts),
        ]);
        const fin = finRes.status === 'fulfilled' ? finRes.value : null;
        return {
            carai: carRes.status === 'fulfilled' ? carRes.value : { available: false },
            financeai: fin
                ? {
                    available: true,
                    monthlyBaselineCad: fin.monthlyBaselineCad ?? null,
                    targetNetIncomeCad: fin.targetNetIncomeCad ?? null,
                    updatedAt: fin.updatedAt ?? null,
                }
                : { available: false },
            driveai: drvRes.status === 'fulfilled' ? drvRes.value : { available: false },
        };
    }

    // ─── Bridge 4: Vigilys <-> FinanceAI + DriveAI ──────────────────────────────────────────────
    async function readVigilysExposureSignals(opts = {}) {
        const [snapRes, alertsRes] = await Promise.allSettled([
            readSnapshot('vigilys', opts),
            readEcosystemAlerts({ ...opts, maxAlerts: 50 }),
        ]);
        const snap = snapRes.status === 'fulfilled' ? snapRes.value : null;
        const events = alertsRes.status === 'fulfilled' ? alertsRes.value.alerts : [];
        const vigilysEvents = events.filter((e) => e.sourceApp === 'vigilys');
        return {
            available: Boolean(snap) || vigilysEvents.length > 0,
            securityScore: snap?.securityScore ?? null,
            unresolvedCount: snap?.unresolvedAlertsCount ?? vigilysEvents.length,
            financeFraudAlerts: vigilysEvents.filter((e) => e.targetApp === 'financeai' || e.type.includes('fraud')),
            driveExposureAlerts: vigilysEvents.filter((e) => e.targetApp === 'driveai' || e.type.includes('exposure')),
            updatedAt: snap?.updatedAt ?? null,
        };
    }

    // ─── Bridge 5: Vigilys <-> GlobalGovernance ─────────────────────────────────────────────────
    async function readGlobalGovernanceHealth(opts = {}) {
        const [spendDoc, vigilysSnap, alertsRes] = await Promise.all([
            bus.get(AI_SPEND_GUARD_DOC_PATH, opts),
            readSnapshot('vigilys', opts),
            readEcosystemAlerts({ ...opts, maxAlerts: 30 }),
        ]);
        const spend = spendDoc?.data ?? {};
        const capCadGlobal = Number(spend.capCadGlobal ?? DEFAULT_GLOBAL_CAP_CAD);
        const totalCad = Number(spend.totalCad ?? 0);
        return {
            month: spend.month ?? null,
            capCadGlobal,
            totalCad,
            remainingCad: Number(Math.max(0, capCadGlobal - totalCad).toFixed(4)),
            byApp: spend.byApp ?? {},
            securityScore: vigilysSnap?.securityScore ?? null,
            activeGovernanceEvents: alertsRes.alerts.filter(
                (e) => e.severity === 'critical' || e.type.startsWith('governance'),
            ),
        };
    }

    // ─── Bridge 6: Compact ecosystemAlerts for <app>_overview ───────────────────────────────────
    async function getOverviewEcosystemAlerts({
        maxAlerts = 5,
        targetApp = cleanSelfApp,
        forceRefresh = false,
        signal,
    } = {}) {
        const { cached, fetchedAt, alerts } = await readEcosystemAlerts({
            forceRefresh,
            targetApp,
            maxAlerts,
            signal,
        });
        return {
            cached,
            fetchedAt,
            count: alerts.length,
            alerts: alerts.map((a) => ({
                id: a.eventId,
                sourceApp: a.sourceApp,
                severity: a.severity,
                title: a.title,
                summary: a.summary,
                createdAt: a.createdAt,
            })),
        };
    }

    return {
        selfAppId: cleanSelfApp,
        projectId: cleanProjectId,
        bus,
        clearCache,
        publishSnapshot,
        emitEvent,
        readPeerDatabase,
        readEcosystemAlerts,
        readSnapshot,
        readCarAiToFinanceTco,
        readFinanceToCarVehicleCosts,
        readDriveAiCrossAppSignals,
        readJobAiEcosystemContext,
        readVigilysExposureSignals,
        readGlobalGovernanceHealth,
        getOverviewEcosystemAlerts,
    };
}
