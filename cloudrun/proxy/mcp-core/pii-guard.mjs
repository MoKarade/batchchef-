// pii-guard.mjs — Reusable secret & PII scanner/redactor.

const GOOGLE_API_KEY_RE = /AIzaSy[A-Za-z0-9_-]{33}/g;
const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const SIGNED_MCP_TOKEN_RE = /\b(?:fa|ca|da|ja|va|ba|pa|mcp)1\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}\b/g;
const PROVIDER_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|sk-(?:proj|ant)-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+\/-]{20,}=*\b/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const GPS_PAIR_RE = /(?<![0-9.-])(-?(?:[0-8]?\d\.\d{4,}|90\.0{4,}))\s*,\s*(-?(?:1[0-7]\d\.\d{4,}|0?\d{1,2}\.\d{4,}|180\.0{4,}))(?![0-9.])/g;

const COORD_KEYS_LAT = new Set(['lat', 'latitude']);
const COORD_KEYS_LNG = new Set(['lng', 'lon', 'long', 'longitude']);

function maskPreview(value) {
    const str = String(value);
    if (str.length <= 8) return '***';
    return `${str.slice(0, 4)}...${str.slice(-4)}`;
}

function hasHighPrecisionDecimals(num, minDecimals = 4) {
    if (typeof num !== 'number' || !Number.isFinite(num)) return false;
    const str = String(num);
    const dot = str.indexOf('.');
    if (dot === -1) return false;
    const frac = str.slice(dot + 1);
    return frac.length >= minDecimals && !/^0+$/.test(frac);
}

function scanString(text, path, findings, opts) {
    const allowedEmails = new Set((opts.allowedEmails ?? []).map((e) => String(e).toLowerCase()));
    const allowedEmailDomains = new Set((opts.allowedEmailDomains ?? []).map((d) => String(d).toLowerCase()));

    const rules = [
        { category: 'google_api_key', rule: 'AIzaSy', re: GOOGLE_API_KEY_RE },
        { category: 'private_key', rule: 'pem_private_key', re: PEM_PRIVATE_KEY_RE },
        { category: 'private_token', rule: 'jwt', re: JWT_TOKEN_RE },
        { category: 'private_token', rule: 'mcp_signed_token', re: SIGNED_MCP_TOKEN_RE },
        { category: 'private_token', rule: 'provider_token', re: PROVIDER_TOKEN_RE },
        { category: 'private_token', rule: 'bearer_token', re: BEARER_TOKEN_RE },
    ];

    for (const { category, rule, re } of rules) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(text)) !== null) {
            findings.push({
                category,
                rule,
                path,
                matchPreview: maskPreview(match[0]),
            });
        }
    }

    if (!opts.allowEmails) {
        EMAIL_RE.lastIndex = 0;
        let match;
        while ((match = EMAIL_RE.exec(text)) !== null) {
            const email = match[0].toLowerCase();
            const domain = email.split('@')[1] ?? '';
            if (allowedEmails.has(email) || allowedEmailDomains.has(domain)) continue;
            findings.push({
                category: 'personal_email',
                rule: 'email_address',
                path,
                matchPreview: maskPreview(email),
            });
        }
    }

    if (!opts.allowGps) {
        GPS_PAIR_RE.lastIndex = 0;
        let match;
        while ((match = GPS_PAIR_RE.exec(text)) !== null) {
            const lat = Number(match[1]);
            const lng = Number(match[2]);
            if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
                findings.push({
                    category: 'exact_gps',
                    rule: 'gps_coordinate_pair',
                    path,
                    matchPreview: `${match[1].slice(0, 5)}...,${match[2].slice(0, 5)}...`,
                });
            }
        }
    }
}

function walkValue(val, path, findings, opts, seen) {
    if (val === null || val === undefined) return;
    if (typeof val === 'string') {
        scanString(val, path, findings, opts);
        return;
    }
    if (typeof val !== 'object') return;
    if (seen.has(val)) return;
    seen.add(val);

    if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
            walkValue(val[i], `${path}[${i}]`, findings, opts, seen);
        }
        return;
    }

    if (!opts.allowGps) {
        let hasExactLat = false;
        let hasExactLng = false;
        for (const [k, v] of Object.entries(val)) {
            const lower = k.toLowerCase();
            if (COORD_KEYS_LAT.has(lower) && hasHighPrecisionDecimals(Number(v)) && Math.abs(Number(v)) <= 90) {
                hasExactLat = true;
            }
            if (COORD_KEYS_LNG.has(lower) && hasHighPrecisionDecimals(Number(v)) && Math.abs(Number(v)) <= 180) {
                hasExactLng = true;
            }
        }
        if (hasExactLat && hasExactLng) {
            findings.push({
                category: 'exact_gps',
                rule: 'gps_object_fields',
                path: path || '$',
                matchPreview: '[lat,lng>=4dp]',
            });
        }
    }

    for (const [k, v] of Object.entries(val)) {
        walkValue(v, path ? `${path}.${k}` : k, findings, opts, seen);
    }
}

/**
 * Scans strings, arrays, or nested objects for secrets, private tokens, personal emails, and exact GPS.
 */
export function scanForSecretsAndPii(input, opts = {}) {
    const findings = [];
    walkValue(input, '', findings, opts, new WeakSet());
    return {
        ok: findings.length === 0,
        findings,
    };
}

/**
 * Returns true if any secret or PII is detected in the input.
 */
export function containsSecretOrPii(input, opts = {}) {
    return !scanForSecretsAndPii(input, opts).ok;
}

/**
 * Throws an error if secrets or PII are detected in the input.
 */
export function assertNoSecretsOrPii(input, opts = {}) {
    const res = scanForSecretsAndPii(input, opts);
    if (!res.ok) {
        const categories = Array.from(new Set(res.findings.map((f) => f.category))).join(', ');
        const err = new Error(`Blocked secret or PII detected: ${categories}`);
        err.code = 'PII_OR_SECRET_DETECTED';
        err.findings = res.findings;
        throw err;
    }
    return input;
}

/**
 * Redacts detected secrets and PII from a string.
 */
export function redactSecretsAndPii(text, opts = {}) {
    if (typeof text !== 'string') return '';
    let out = text;
    out = out.replace(GOOGLE_API_KEY_RE, '[REDACTED:google_api_key]');
    out = out.replace(PEM_PRIVATE_KEY_RE, '[REDACTED:private_key]');
    out = out.replace(SIGNED_MCP_TOKEN_RE, '[REDACTED:private_token]');
    out = out.replace(JWT_TOKEN_RE, '[REDACTED:private_token]');
    out = out.replace(PROVIDER_TOKEN_RE, '[REDACTED:private_token]');
    out = out.replace(BEARER_TOKEN_RE, 'Bearer [REDACTED:private_token]');

    if (!opts.allowEmails) {
        const allowedEmails = new Set((opts.allowedEmails ?? []).map((e) => String(e).toLowerCase()));
        const allowedEmailDomains = new Set((opts.allowedEmailDomains ?? []).map((d) => String(d).toLowerCase()));
        out = out.replace(EMAIL_RE, (full) => {
            const lower = full.toLowerCase();
            const domain = lower.split('@')[1] ?? '';
            if (allowedEmails.has(lower) || allowedEmailDomains.has(domain)) return full;
            return '[REDACTED:personal_email]';
        });
    }

    if (!opts.allowGps) {
        out = out.replace(GPS_PAIR_RE, '[REDACTED:exact_gps]');
    }
    return out;
}
