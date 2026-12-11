// security-guard.mjs — Prompt-injection sanitization, nonce boundaries, and Firebase RS256 Owner JWT verification.
import { createPublicKey, createVerify, randomBytes } from 'node:crypto';

export const FIREBASE_X509_CERTS_URL =
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
export const FIREBASE_JWKS_URL =
    'https://www.googleapis.com/service_account/v1/jwk/securetoken@system.gserviceaccount.com';

const certCacheByUrl = new Map();

/**
 * Clears cached Firebase X509/JWKS public keys (for unit tests).
 */
export function resetSecurityGuardCache() {
    certCacheByUrl.clear();
}

/**
 * Strips invisible prompt-injection vectors (Unicode Tag block U+E0000..U+E01EF,
 * BiDi overrides, zero-width & filler chars, ASCII controls) and collapses whitespace.
 */
export function sanitizeAgainstPromptInjection(raw, maxLen = 2000) {
    if (typeof raw !== 'string' || maxLen <= 0) return '';
    let cleaned = '';
    let prevWasSpace = false;

    for (const ch of raw) {
        const cp = ch.codePointAt(0) ?? 0;
        if (cp >= 0xe0000 && cp <= 0xe01ef) continue;
        if (
            (cp >= 0x200b && cp <= 0x200f) ||
            (cp >= 0x202a && cp <= 0x202e) ||
            (cp >= 0x2060 && cp <= 0x206f) ||
            cp === 0xfeff ||
            cp === 0x00ad ||
            cp === 0x180e ||
            cp === 0x2800 ||
            cp === 0x3164
        ) {
            continue;
        }
        if (cp <= 0x1f || cp === 0x7f || /\s/.test(ch)) {
            if (cleaned.length > 0 && !prevWasSpace) {
                cleaned += ' ';
                prevWasSpace = true;
                if (cleaned.length >= maxLen) break;
            }
            continue;
        }
        cleaned += ch;
        prevWasSpace = false;
        if (cleaned.length >= maxLen) break;
    }
    return cleaned.trim().slice(0, maxLen);
}

/**
 * Wraps untrusted user/external data in a random cryptographic nonce XML boundary
 * so adversarial content cannot break out of the data fence.
 */
export function wrapUntrustedPromptData(payload) {
    const boundary = `UNTRUSTED_DATA_${randomBytes(8).toString('hex')}`;
    const rawJson = JSON.stringify(payload) ?? 'null';
    const serialized = rawJson.replaceAll(boundary, '');
    return {
        boundary,
        block: `<${boundary}>\n${serialized}\n</${boundary}>`,
    };
}

/**
 * Checks Same-Origin on browser-originated requests.
 */
export function isSameOriginRequest(originHeader, hostHeader, secFetchSite) {
    const normalizedSecFetch = typeof secFetchSite === 'string' ? secFetchSite.trim().toLowerCase() : '';
    if (normalizedSecFetch && normalizedSecFetch !== 'same-origin') {
        return false;
    }
    if (!originHeader) return true;
    if (!hostHeader) return false;
    try {
        const parsed = new URL(originHeader);
        return parsed.host.toLowerCase() === String(hostHeader).toLowerCase();
    } catch {
        return false;
    }
}

function decodeBase64UrlJson(segment) {
    try {
        if (typeof segment !== 'string' || !segment) return null;
        return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
}

function extractPublicKeyFromCertStore(storeData, kid) {
    if (!storeData || typeof storeData !== 'object') return null;
    if (Array.isArray(storeData.keys)) {
        const jwk = storeData.keys.find((k) => k && k.kid === kid && k.kty === 'RSA');
        if (!jwk) return null;
        return createPublicKey({ key: jwk, format: 'jwk' });
    }
    const pem = storeData[kid];
    if (typeof pem !== 'string' || !pem.trim()) return null;
    return createPublicKey(pem);
}

async function loadFirebaseCertStore(certsUrl, fetchFn, nowMs, signal, useCache) {
    if (useCache) {
        const cached = certCacheByUrl.get(certsUrl);
        if (cached && nowMs < cached.expiresAt) {
            return cached.data;
        }
    }

    const reqSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000);
    const rep = await fetchFn(certsUrl, { method: 'GET', signal: reqSignal });
    if (!rep.ok) {
        throw new Error(`certs_http_${rep.status}`);
    }
    const data = await rep.json();
    const maxAgeMatch = rep.headers?.get?.('cache-control')?.match(/max-age=(\d+)/i);
    const maxAgeSec = Number(maxAgeMatch?.[1] ?? 3600);
    const boundedSec = Math.max(60, Math.min(86400, Number.isFinite(maxAgeSec) ? maxAgeSec : 3600));
    if (useCache) {
        certCacheByUrl.set(certsUrl, { data, expiresAt: nowMs + boundedSec * 1000 });
    }
    return data;
}

/**
 * Cryptographically verifies a Firebase ID Token (RS256) against Google X509 or JWKS certs.
 * Checks `aud == projectId`, `iss == https://securetoken.google.com/<projectId>`,
 * `email_verified === true`, `exp`/`iat`, and `sub == ownerUid` and/or `email == ownerEmail`.
 */
export async function verifyFirebaseOwnerJwt(authHeaderOrToken, opts = {}) {
    const projectId = String(opts.projectId ?? '').trim();
    const ownerUid = typeof opts.ownerUid === 'string' ? opts.ownerUid.trim() : '';
    const ownerEmail = typeof opts.ownerEmail === 'string' ? opts.ownerEmail.trim().toLowerCase() : '';

    if (!projectId || (!ownerUid && !ownerEmail)) {
        return { ok: false, reason: 'auth_not_configured' };
    }

    const raw = String(authHeaderOrToken ?? '').trim();
    const bearerMatch = raw.match(/^Bearer\s+(.+)$/i);
    const token = bearerMatch ? bearerMatch[1].trim() : raw;
    if (!token) {
        return { ok: false, reason: 'missing_token' };
    }

    const parts = token.split('.');
    if (parts.length !== 3) {
        return { ok: false, reason: 'malformed_jwt' };
    }

    const header = decodeBase64UrlJson(parts[0]);
    const payload = decodeBase64UrlJson(parts[1]);
    if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || !payload || typeof payload !== 'object') {
        return { ok: false, reason: 'invalid_jwt_header_or_payload' };
    }

    const nowMs = (opts.now ?? Date.now)();
    const nowSec = Math.floor(nowMs / 1000);

    if (payload.aud !== projectId) {
        return { ok: false, reason: 'invalid_audience' };
    }
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
        return { ok: false, reason: 'invalid_issuer' };
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
        return { ok: false, reason: 'invalid_subject' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
        return { ok: false, reason: 'token_expired' };
    }
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
        return { ok: false, reason: 'token_iat_future' };
    }
    if (payload.email_verified !== true) {
        return { ok: false, reason: 'email_not_verified' };
    }

    if (ownerUid && payload.sub !== ownerUid) {
        return { ok: false, reason: 'owner_uid_mismatch' };
    }
    if (ownerEmail) {
        const claimEmail = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
        if (!claimEmail || claimEmail !== ownerEmail) {
            return { ok: false, reason: 'owner_email_mismatch' };
        }
    }

    const certsUrl = typeof opts.certsUrl === 'string' && opts.certsUrl.trim()
        ? opts.certsUrl.trim()
        : FIREBASE_X509_CERTS_URL;
    const fetchFn = opts.fetchImpl ?? fetch;
    const useCache = opts.useCache !== false;

    try {
        const store = opts.certsStore ?? await loadFirebaseCertStore(certsUrl, fetchFn, nowMs, opts.signal, useCache);
        const pubKey = extractPublicKeyFromCertStore(store, header.kid);
        if (!pubKey) {
            return { ok: false, reason: 'unknown_kid' };
        }

        const verifier = createVerify('RSA-SHA256');
        verifier.update(`${parts[0]}.${parts[1]}`);
        verifier.end();
        const validSig = verifier.verify(pubKey, Buffer.from(parts[2], 'base64url'));
        if (!validSig) {
            return { ok: false, reason: 'invalid_signature' };
        }

        return {
            ok: true,
            uid: payload.sub,
            email: typeof payload.email === 'string' ? payload.email : null,
            claims: payload,
        };
    } catch {
        return { ok: false, reason: 'cert_verification_failed' };
    }
}
