// firestore-rest-core.mjs — Zero-dependency Firestore REST v1 client with ADC caching, mandatory OCC, and 2-step confirmation tokens.
import { createHash, randomUUID } from 'node:crypto';

export const METADATA_TOKEN_URL =
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
export const ECOSYSTEM_BUS_DB_ID = 'ecosystem-bus';

const DEFAULT_TIMEOUT_MS = 15_000;
const CONFIRM_TTL_MIN_SEC = 120;
const CONFIRM_TTL_MAX_SEC = 300;
const CONFIRM_TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

let globalAdcCache = null;

/**
 * Resets module-level ADC token cache (for unit tests).
 */
export function resetFirestoreTestState() {
    globalAdcCache = null;
}

/**
 * Creates a scoped ADC token provider caching tokens from GCE/Cloud Run metadata server.
 */
export function createAdcTokenProvider(opts = {}) {
    let localCache = null;

    return async function getToken(signal) {
        if (typeof opts.staticToken === 'string' && opts.staticToken.trim()) {
            return opts.staticToken.trim();
        }
        const nowMs = (opts.now ?? Date.now)();
        const useGlobal = !opts.fetchImpl && opts.isolatedCache !== true;
        const activeCache = useGlobal ? globalAdcCache : localCache;
        if (activeCache && nowMs < activeCache.expiresAt) {
            return activeCache.token;
        }

        const fetchFn = opts.fetchImpl ?? fetch;
        const reqSignal = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(2500)])
            : AbortSignal.timeout(2500);
        const rep = await fetchFn(opts.metadataUrl ?? METADATA_TOKEN_URL, {
            method: 'GET',
            headers: { 'Metadata-Flavor': 'Google' },
            signal: reqSignal,
        });
        if (!rep.ok) {
            throw new Error(`metadata HTTP ${rep.status}`);
        }
        const data = await rep.json();
        if (!data?.access_token) {
            throw new Error('metadata response missing access_token');
        }
        const ttlSec = Math.max(60, Number(data.expires_in ?? 300) - 60);
        const entry = { token: data.access_token, expiresAt: nowMs + ttlSec * 1000 };
        if (useGlobal) globalAdcCache = entry;
        else localCache = entry;
        return entry.token;
    };
}

/**
 * Convenience helper to fetch/cache an ADC access token from metadata.google.internal.
 */
export async function getAdcAccessToken(opts = {}) {
    const provider = createAdcTokenProvider(opts);
    return provider(opts.signal);
}

/**
 * Encodes a JavaScript value into a Firestore REST v1 Value object.
 */
export function encodeFirestoreValue(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
        if (!Number.isFinite(val)) return { nullValue: null };
        if (Number.isInteger(val)) return { integerValue: String(val) };
        return { doubleValue: val };
    }
    if (typeof val === 'string') return { stringValue: val };
    if (val instanceof Date) return { timestampValue: val.toISOString() };
    if (Array.isArray(val)) {
        return { arrayValue: { values: val.map((item) => encodeFirestoreValue(item)) } };
    }
    if (typeof val === 'object') {
        return { mapValue: { fields: encodeFirestoreFields(val) } };
    }
    return { stringValue: String(val) };
}

/**
 * Encodes a plain JS object into a Firestore `fields` map.
 */
export function encodeFirestoreFields(obj) {
    const fields = {};
    if (!obj || typeof obj !== 'object') return fields;
    for (const [k, v] of Object.entries(obj)) {
        if (v === undefined) continue;
        fields[k] = encodeFirestoreValue(v);
    }
    return fields;
}

/**
 * Decodes a Firestore REST v1 Value object into a plain JavaScript value.
 */
export function decodeFirestoreValue(field) {
    if (!field || typeof field !== 'object') return null;
    if ('nullValue' in field) return null;
    if ('booleanValue' in field) return Boolean(field.booleanValue);
    if ('integerValue' in field) return Number(field.integerValue);
    if ('doubleValue' in field) return Number(field.doubleValue);
    if ('stringValue' in field) return String(field.stringValue);
    if ('timestampValue' in field) return String(field.timestampValue);
    if ('bytesValue' in field) return String(field.bytesValue);
    if ('referenceValue' in field) return String(field.referenceValue);
    if ('geoPointValue' in field) return field.geoPointValue;
    if ('arrayValue' in field) {
        const vals = field.arrayValue?.values;
        return Array.isArray(vals) ? vals.map((v) => decodeFirestoreValue(v)) : [];
    }
    if ('mapValue' in field) {
        return decodeFirestoreFields(field.mapValue?.fields);
    }
    return null;
}

/**
 * Decodes a Firestore `fields` map into a plain JS object.
 */
export function decodeFirestoreFields(fields) {
    const out = {};
    if (!fields || typeof fields !== 'object') return out;
    for (const [k, v] of Object.entries(fields)) {
        out[k] = decodeFirestoreValue(v);
    }
    return out;
}

/**
 * Decodes a full Firestore REST Document into `{ id, name, path, createTime, updateTime, data, fields }`.
 */
export function decodeFirestoreDoc(doc) {
    if (!doc || typeof doc !== 'object') return null;
    const name = typeof doc.name === 'string' ? doc.name : '';
    const marker = '/documents/';
    const markerIdx = name.indexOf(marker);
    const path = markerIdx >= 0 ? name.slice(markerIdx + marker.length) : name;
    const id = path ? path.split('/').pop() : '';
    return {
        id,
        name,
        path,
        createTime: doc.createTime ?? null,
        updateTime: doc.updateTime ?? null,
        data: decodeFirestoreFields(doc.fields),
        fields: doc.fields ?? {},
    };
}

function sanitizeDocPath(rawPath) {
    const clean = String(rawPath ?? '').replace(/^\/+|\/+$/g, '');
    if (!clean || clean.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
        throw new Error(`Invalid Firestore path: ${rawPath}`);
    }
    return clean.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

/**
 * Creates a Firestore REST v1 client scoped to `(projectId, dbId)` with mandatory OCC on mutations.
 */
export function firestoreClient(projectId, dbId = '(default)', opts = {}) {
    const cleanProjectId = String(projectId ?? '').trim();
    const cleanDbId = String(dbId ?? '(default)').trim();
    if (!cleanProjectId || !cleanDbId) {
        throw new Error('projectId and dbId are required for firestoreClient');
    }

    const fetchFn = opts.fetchImpl ?? fetch;
    const nowFn = opts.now ?? Date.now;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const tokenProvider = opts.tokenProvider ?? createAdcTokenProvider({
        fetchImpl: fetchFn,
        now: nowFn,
        staticToken: opts.staticToken,
        metadataUrl: opts.metadataUrl,
        isolatedCache: Boolean(opts.fetchImpl),
    });

    const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cleanProjectId)}/databases/${encodeURIComponent(cleanDbId)}/documents`;

    const buildSignal = (signal) => (
        signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    );

    async function authHeaders(signal, includeJson = false) {
        const token = await tokenProvider(signal);
        return includeJson
            ? { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
            : { authorization: `Bearer ${token}` };
    }

    async function get(docPath, options = {}) {
        const clean = sanitizeDocPath(docPath);
        const params = new URLSearchParams();
        if (Array.isArray(options.maskFieldPaths)) {
            for (const fp of options.maskFieldPaths) {
                if (fp) params.append('mask.fieldPaths', String(fp));
            }
        }
        const qs = params.toString();
        const url = `${baseUrl}/${clean}${qs ? `?${qs}` : ''}`;
        const rep = await fetchFn(url, {
            method: 'GET',
            headers: await authHeaders(options.signal, false),
            signal: buildSignal(options.signal),
        });
        if (rep.status === 404) return null;
        if (!rep.ok) {
            const err = new Error(`Firestore GET ${clean} HTTP ${rep.status}`);
            err.status = rep.status;
            throw err;
        }
        return decodeFirestoreDoc(await rep.json());
    }

    async function list(collectionPath, options = {}) {
        const clean = sanitizeDocPath(collectionPath);
        const params = new URLSearchParams();
        params.set('pageSize', String(Math.max(1, Math.min(300, Number(options.pageSize) || 100))));
        if (options.pageToken) params.set('pageToken', String(options.pageToken));
        if (Array.isArray(options.maskFieldPaths)) {
            for (const fp of options.maskFieldPaths) {
                if (fp) params.append('mask.fieldPaths', String(fp));
            }
        }
        const rep = await fetchFn(`${baseUrl}/${clean}?${params.toString()}`, {
            method: 'GET',
            headers: await authHeaders(options.signal, false),
            signal: buildSignal(options.signal),
        });
        if (rep.status === 404) return { documents: [], nextPageToken: null };
        if (!rep.ok) {
            const err = new Error(`Firestore LIST ${clean} HTTP ${rep.status}`);
            err.status = rep.status;
            throw err;
        }
        const body = await rep.json();
        const docs = Array.isArray(body?.documents) ? body.documents.map(decodeFirestoreDoc).filter(Boolean) : [];
        return {
            documents: docs,
            nextPageToken: typeof body?.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : null,
        };
    }

    async function query(structuredQuery, options = {}) {
        if (!structuredQuery || typeof structuredQuery !== 'object') {
            throw new Error('structuredQuery object is required');
        }
        const parent = options.parentPath ? `/${sanitizeDocPath(options.parentPath)}` : '';
        const rep = await fetchFn(`${baseUrl}${parent}:runQuery`, {
            method: 'POST',
            headers: await authHeaders(options.signal, true),
            body: JSON.stringify({ structuredQuery }),
            signal: buildSignal(options.signal),
        });
        if (!rep.ok) {
            const err = new Error(`Firestore runQuery HTTP ${rep.status}`);
            err.status = rep.status;
            throw err;
        }
        const rows = await rep.json();
        if (!Array.isArray(rows)) return [];
        return rows.map((r) => decodeFirestoreDoc(r?.document)).filter(Boolean);
    }

    async function patch(docPath, dataOrFields, options = {}) {
        const clean = sanitizeDocPath(docPath);
        const hasUpdateTime = typeof options.updateTime === 'string' && options.updateTime.trim().length > 0;
        const createOnly = options.exists === false;

        if (!hasUpdateTime && !createOnly) {
            const err = new Error('Mandatory OCC precondition missing: provide updateTime or exists: false');
            err.code = 'OCC_REQUIRED';
            throw err;
        }

        const params = new URLSearchParams();
        if (hasUpdateTime) {
            params.set('currentDocument.updateTime', options.updateTime.trim());
        } else {
            params.set('currentDocument.exists', 'false');
        }

        if (Array.isArray(options.updateMask)) {
            for (const fp of options.updateMask) {
                if (fp) params.append('updateMask.fieldPaths', String(fp));
            }
        }

        const fields = options.rawFields ? dataOrFields : encodeFirestoreFields(dataOrFields);
        const rep = await fetchFn(`${baseUrl}/${clean}?${params.toString()}`, {
            method: 'PATCH',
            headers: await authHeaders(options.signal, true),
            body: JSON.stringify({ fields }),
            signal: buildSignal(options.signal),
        });

        if (rep.status === 409 || rep.status === 412) {
            const err = new Error(`Firestore OCC conflict on PATCH ${clean} (HTTP ${rep.status})`);
            err.code = 'OCC_CONFLICT';
            err.status = rep.status;
            throw err;
        }
        if (!rep.ok) {
            const err = new Error(`Firestore PATCH ${clean} HTTP ${rep.status}`);
            err.status = rep.status;
            throw err;
        }
        return decodeFirestoreDoc(await rep.json());
    }

    async function del(docPath, options = {}) {
        const clean = sanitizeDocPath(docPath);
        const hasUpdateTime = typeof options.updateTime === 'string' && options.updateTime.trim().length > 0;
        if (!hasUpdateTime) {
            const err = new Error('Mandatory OCC precondition missing: updateTime is required on delete');
            err.code = 'OCC_REQUIRED';
            throw err;
        }
        const params = new URLSearchParams({
            'currentDocument.updateTime': options.updateTime.trim(),
        });
        const rep = await fetchFn(`${baseUrl}/${clean}?${params.toString()}`, {
            method: 'DELETE',
            headers: await authHeaders(options.signal, false),
            signal: buildSignal(options.signal),
        });
        if (rep.status === 409 || rep.status === 412) {
            const err = new Error(`Firestore OCC conflict on DELETE ${clean} (HTTP ${rep.status})`);
            err.code = 'OCC_CONFLICT';
            err.status = rep.status;
            throw err;
        }
        if (!rep.ok) {
            const err = new Error(`Firestore DELETE ${clean} HTTP ${rep.status}`);
            err.status = rep.status;
            throw err;
        }
        return { deleted: true, path: docPath };
    }

    function sibling(peerDbId) {
        return firestoreClient(cleanProjectId, peerDbId, {
            ...opts,
            tokenProvider,
            fetchImpl: fetchFn,
            now: nowFn,
            timeoutMs,
        });
    }

    return {
        projectId: cleanProjectId,
        dbId: cleanDbId,
        baseUrl,
        get,
        list,
        query,
        patch,
        delete: del,
        sibling,
    };
}

function hashArgs(args) {
    const raw = JSON.stringify(args ?? {});
    return createHash('sha256').update(raw).digest('hex');
}

function resolveBusClient({ busFirestore, firestore, projectId, fetchImpl, now }) {
    if (busFirestore) return busFirestore;
    if (firestore) {
        return firestore.dbId === ECOSYSTEM_BUS_DB_ID ? firestore : firestore.sibling(ECOSYSTEM_BUS_DB_ID);
    }
    if (projectId) {
        return firestoreClient(projectId, ECOSYSTEM_BUS_DB_ID, { fetchImpl, now });
    }
    throw new Error('busFirestore, firestore, or projectId is required');
}

/**
 * Issues a short-lived (120-300s) single-use confirmation token in `databases/ecosystem-bus/documents/confirmTokens/{tokenId}`.
 */
export async function issueConfirmToken({
    busFirestore,
    firestore,
    projectId,
    fetchImpl,
    action,
    args,
    argsHash,
    appId = 'ecosystem',
    ttlSeconds = 180,
    now = Date.now,
    signal,
}) {
    if (!action || typeof action !== 'string') {
        throw new Error('action is required for issueConfirmToken');
    }
    const ttl = Number(ttlSeconds);
    if (!Number.isFinite(ttl) || ttl < CONFIRM_TTL_MIN_SEC || ttl > CONFIRM_TTL_MAX_SEC) {
        throw new Error(`ttlSeconds must be between ${CONFIRM_TTL_MIN_SEC} and ${CONFIRM_TTL_MAX_SEC}`);
    }

    const bus = resolveBusClient({ busFirestore, firestore, projectId, fetchImpl, now });
    const nowMs = now();
    const expiresAtMs = nowMs + Math.round(ttl) * 1000;
    const tokenId = randomUUID();
    const digest = typeof argsHash === 'string' && argsHash ? argsHash : hashArgs(args);

    await bus.patch(
        `confirmTokens/${tokenId}`,
        {
            tokenId,
            appId: String(appId),
            action: String(action),
            argsHash: digest,
            consumed: false,
            ttlSeconds: Math.round(ttl),
            createdAtMs: nowMs,
            expiresAtMs,
            createdAt: new Date(nowMs).toISOString(),
            expiresAt: new Date(expiresAtMs).toISOString(),
        },
        { exists: false, signal },
    );

    return {
        confirmToken: tokenId,
        ttlSeconds: Math.round(ttl),
        expiresAt: expiresAtMs,
        expiresAtIso: new Date(expiresAtMs).toISOString(),
    };
}

/**
 * Verifies and atomically consumes a 2-step confirmation token using OCC.
 */
export async function verifyAndConsumeConfirmToken({
    busFirestore,
    firestore,
    projectId,
    fetchImpl,
    confirmToken,
    action,
    args,
    argsHash,
    appId,
    now = Date.now,
    signal,
}) {
    const tokenId = String(confirmToken ?? '').trim();
    if (!CONFIRM_TOKEN_RE.test(tokenId)) {
        return { ok: false, reason: 'invalid_confirm_token' };
    }

    const bus = resolveBusClient({ busFirestore, firestore, projectId, fetchImpl, now });
    const doc = await bus.get(`confirmTokens/${tokenId}`, { signal });
    if (!doc) {
        return { ok: false, reason: 'confirm_token_not_found' };
    }

    const d = doc.data ?? {};
    const nowMs = now();
    if (d.consumed === true) {
        return { ok: false, reason: 'confirm_token_already_consumed' };
    }
    if (typeof d.expiresAtMs !== 'number' || d.expiresAtMs <= nowMs) {
        return { ok: false, reason: 'confirm_token_expired' };
    }
    if (action && d.action !== action) {
        return { ok: false, reason: 'confirm_token_action_mismatch' };
    }
    if (appId && d.appId !== appId) {
        return { ok: false, reason: 'confirm_token_app_mismatch' };
    }
    const expectedHash = typeof argsHash === 'string' && argsHash
        ? argsHash
        : args !== undefined
            ? hashArgs(args)
            : null;
    if (expectedHash && d.argsHash !== expectedHash) {
        return { ok: false, reason: 'confirm_token_args_mismatch' };
    }

    try {
        await bus.patch(
            `confirmTokens/${tokenId}`,
            {
                consumed: true,
                consumedAt: new Date(nowMs).toISOString(),
                consumedAtMs: nowMs,
            },
            {
                updateTime: doc.updateTime,
                updateMask: ['consumed', 'consumedAt', 'consumedAtMs'],
                signal,
            },
        );
    } catch (err) {
        if (err?.code === 'OCC_CONFLICT') {
            return { ok: false, reason: 'confirm_token_already_consumed' };
        }
        throw err;
    }

    return {
        ok: true,
        tokenId,
        action: d.action,
        appId: d.appId,
    };
}
