// oauth-mcp-core.mjs — Zero-dependency MCP 2025-11-25 Streamable HTTP + OAuth 2.1 (DCR, PKCE S256, Firestore anti-replay).
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { ECOSYSTEM_BUS_DB_ID, firestoreClient } from './firestore-rest-core.mjs';
import {
    ECOSYSTEM_PROMPTS,
    buildServerInstructions,
    getEcosystemPrompt,
} from './orchestration-playbooks.mjs';

export const MCP_PROTOCOL_LATEST = '2025-11-25';
export const MCP_PROTOCOL_VERSIONS = Object.freeze([
    '2025-11-25',
    '2025-06-18',
    '2025-03-26',
    '2024-11-05',
    '2024-10-07',
]);

const OAUTH_GOOGLEUSERCONTENT_RE = /^oauth-redirect(?:-[a-z0-9-]+)?\.googleusercontent\.com$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PKCE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const JTI_RE = /^[A-Za-z0-9_-]{8,128}$/;
const PREFIX_RE = /^[a-z][a-z0-9]{0,7}$/;

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;

const inMemoryConsumedJtis = new Map();

/**
 * Resets in-memory fallback replay cache (for unit tests).
 */
export function resetOauthTestState() {
    inMemoryConsumedJtis.clear();
}

function sha256Equal(a, b) {
    const ha = createHash('sha256').update(String(a)).digest();
    const hb = createHash('sha256').update(String(b)).digest();
    return timingSafeEqual(ha, hb);
}

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function mcpCorsHeaders() {
    return {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers':
            'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Mcp-Token',
        'access-control-expose-headers': 'Mcp-Session-Id, MCP-Protocol-Version',
        'access-control-max-age': '3600',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
    };
}

function jsonOut(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            ...mcpCorsHeaders(),
            ...extraHeaders,
        },
    });
}

function resolveIssuer(request, defaultHost = 'mcp.example.com') {
    const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    const rawHost = forwardedHost || request.headers.get('host') || new URL(request.url).host;
    const host = /^[a-z0-9.-]+(:\d{1,5})?$/i.test(rawHost) && rawHost !== 'relais.local'
        ? rawHost
        : defaultHost;
    const protoHeader = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const hostname = host.split(':')[0].toLowerCase();
    const proto = hostname === 'localhost' || hostname === '127.0.0.1'
        ? (protoHeader === 'https' ? 'https' : 'http')
        : 'https';
    return `${proto}://${host}`;
}

/**
 * Validates OAuth redirect URIs strictly:
 * - Rejects username/password credentials
 * - Allows http:// loopback (127.0.0.1, localhost, ::1)
 * - Allows https:// ONLY for google.com, *.google.com, and oauth-redirect*.googleusercontent.com
 * - Rejects all other origins (including claude.ai and claude.com).
 */
export function redirectUriAdmises(rawUri) {
    if (typeof rawUri !== 'string' || !rawUri.trim()) return false;
    try {
        const u = new URL(rawUri);
        if (u.username || u.password) return false;
        const h = u.hostname.toLowerCase();
        if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(h)) return true;
        if (u.protocol !== 'https:') return false;
        return h === 'google.com' || h.endsWith('.google.com') || OAUTH_GOOGLEUSERCONTENT_RE.test(h);
    } catch {
        return false;
    }
}

export const redirectUriAllowed = redirectUriAdmises;

function resolveTokenPrefix(tokenPrefix) {
    const clean = String(tokenPrefix ?? 'mcp').trim().toLowerCase();
    return PREFIX_RE.test(clean) ? clean : 'mcp';
}

function deriveSigningKey(mcpToken, appId) {
    return createHmac('sha256', mcpToken).update(`${appId}:mcp:oauth:v1`).digest();
}

/**
 * Stateless DCR client secret: HMAC(mcpToken, "${appId}:client:${clientId}").
 */
export function deriveClientSecret(mcpToken, appId, clientId) {
    return createHmac('sha256', mcpToken).update(`${appId}:client:${clientId}`).digest('base64url');
}

/**
 * Signs an OAuth token payload as `<prefix>1.<payload_b64url>.<sig_b64url>`.
 */
export function signMcpToken(mcpToken, payload, { appId = 'ecosystem', tokenPrefix = 'mcp' } = {}) {
    const prefix = resolveTokenPrefix(tokenPrefix);
    const body = Buffer.from(JSON.stringify({ ...payload, app: appId }), 'utf8').toString('base64url');
    const sig = createHmac('sha256', deriveSigningKey(mcpToken, appId)).update(body).digest('base64url');
    return `${prefix}1.${body}.${sig}`;
}

/**
 * Verifies a signed `<prefix>1.<payload_b64url>.<sig_b64url>` token.
 */
export function verifyMcpToken(
    mcpToken,
    token,
    expectedType,
    nowMs = Date.now(),
    { appId = 'ecosystem', tokenPrefix = 'mcp' } = {},
) {
    const prefix = resolveTokenPrefix(tokenPrefix);
    const parts = String(token ?? '').split('.');
    if (parts.length !== 3 || parts[0] !== `${prefix}1` || !parts[1] || !parts[2]) return null;

    const expectedSig = createHmac('sha256', deriveSigningKey(mcpToken, appId)).update(parts[1]).digest();
    let givenSig;
    try {
        givenSig = Buffer.from(parts[2], 'base64url');
    } catch {
        return null;
    }
    if (givenSig.length !== expectedSig.length || !timingSafeEqual(givenSig, expectedSig)) return null;

    try {
        const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (!parsed || typeof parsed !== 'object') return null;
        if (parsed.t !== expectedType) return null;
        if (parsed.app !== appId) return null;
        if (typeof parsed.exp !== 'number' || parsed.exp <= nowMs) return null;
        return parsed;
    } catch {
        return null;
    }
}

async function consumeJtiAtomically({ jti, expMs, nowMs, appId, opts }) {
    if (!JTI_RE.test(String(jti ?? ''))) return false;

    if (opts.replayStore && typeof opts.replayStore.consume === 'function') {
        return Boolean(await opts.replayStore.consume(jti, expMs, nowMs));
    }

    const bus = opts.busFirestore
        ?? (opts.firestore
            ? (opts.firestore.dbId === ECOSYSTEM_BUS_DB_ID ? opts.firestore : opts.firestore.sibling(ECOSYSTEM_BUS_DB_ID))
            : opts.projectId
                ? firestoreClient(opts.projectId, ECOSYSTEM_BUS_DB_ID, {
                    fetchImpl: opts.fetchImpl,
                    now: opts.now,
                    staticToken: opts.staticToken,
                })
                : null);

    if (bus) {
        try {
            await bus.patch(
                `oauthReplay/${jti}`,
                {
                    jti,
                    appId,
                    expMs,
                    consumedAtMs: nowMs,
                    expiresAt: new Date(expMs).toISOString(),
                    consumedAt: new Date(nowMs).toISOString(),
                },
                { exists: false },
            );
            return true;
        } catch (err) {
            if (err?.code === 'OCC_CONFLICT') return false;
            throw err;
        }
    }

    // Fallback in-memory single-use tracking when no Firestore client is configured (e.g., local/isolated tests).
    for (const [k, exp] of inMemoryConsumedJtis.entries()) {
        if (exp <= nowMs) inMemoryConsumedJtis.delete(k);
    }
    if (inMemoryConsumedJtis.has(jti)) return false;
    if (inMemoryConsumedJtis.size >= 1000) {
        const oldest = inMemoryConsumedJtis.keys().next().value;
        if (oldest !== undefined) inMemoryConsumedJtis.delete(oldest);
    }
    inMemoryConsumedJtis.set(jti, expMs);
    return true;
}

function extractBearerOrHeaderToken(request) {
    const auth = request.headers.get('authorization') ?? '';
    if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
    return request.headers.get('x-mcp-token')?.trim() ?? '';
}

function isAuthorizedMcp(request, mcpToken, nowMs, tokenOpts) {
    const token = extractBearerOrHeaderToken(request);
    if (!token) return false;
    if (sha256Equal(token, mcpToken)) return true;
    return verifyMcpToken(mcpToken, token, 'access', nowMs, tokenOpts) !== null;
}

async function readFormOrJson(request) {
    const ct = (request.headers.get('content-type') ?? '').toLowerCase();
    const raw = await request.text();
    if (raw.length > 64 * 1024) return null;
    if (ct.includes('application/json')) {
        try {
            return JSON.parse(raw || '{}');
        } catch {
            return null;
        }
    }
    const params = new URLSearchParams(raw);
    const out = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
}

function renderConsentHtml(appName, params, errorMessage = '') {
    const fields = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method']
        .map((name) => `<input type="hidden" name="${name}" value="${escapeHtml(params[name] ?? '')}">`)
        .join('\n');
    const errBlock = errorMessage
        ? `<p role="alert" style="color:#fca5a5;margin:0 0 14px;font-weight:600">${escapeHtml(errorMessage)}</p>`
        : '';
    return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connexion MCP ${escapeHtml(appName)}</title>
</head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#0b162a;color:#f8fafc;margin:0;padding:24px;display:grid;place-items:center;min-height:100dvh">
<form method="POST" action="/api/mcp/oauth/authorize" style="width:min(100%,380px);background:#12233f;border:1px solid rgba(255,255,255,.16);border-radius:18px;padding:24px">
<h1 style="margin:0 0 8px;font-size:20px">Autoriser ${escapeHtml(appName)} MCP</h1>
<p style="margin:0 0 18px;color:#cbd5e1;font-size:14px">Saisis ta clé d'accès personnelle pour autoriser la connexion à distance.</p>
${errBlock}
${fields}
<label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px" for="cle">Clé d'accès</label>
<input id="cle" name="cle" type="password" required autocomplete="current-password" style="width:100%;box-sizing:border-box;min-height:44px;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.25);background:#091324;color:#fff;margin-bottom:16px">
<button type="submit" style="width:100%;min-height:44px;border:0;border-radius:10px;background:#10b981;color:#052e16;font-weight:700;font-size:15px;cursor:pointer">Autoriser</button>
</form>
</body>
</html>`;
}

function jsonRpcOk(id, result) {
    return { jsonrpc: '2.0', id, result };
}

function jsonRpcErr(id, code, message) {
    return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Handles RFC 9728 / RFC 8414 discovery, OAuth 2.1 DCR + PKCE S256, and MCP 2025-11-25 JSON-RPC 2.0 on `/api/mcp`.
 */
export async function handleMcpRequest(request, opts = {}, ctx = {}) {
    const { pathname, searchParams } = new URL(request.url);
    if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: mcpCorsHeaders() });
    }

    const appId = String(opts.appId ?? ctx.appId ?? 'ecosystem').trim() || 'ecosystem';
    const appName = String(opts.appName ?? ctx.appName ?? appId).trim() || appId;
    const version = String(opts.version ?? ctx.version ?? '1.0.0').trim() || '1.0.0';
    const tokenPrefix = resolveTokenPrefix(opts.tokenPrefix ?? ctx.tokenPrefix ?? 'mcp');
    const tokenOpts = { appId, tokenPrefix };

    const mcpToken = String(opts.mcpToken ?? '').trim();
    const nowMs = (opts.now ?? Date.now)();
    const issuer = resolveIssuer(request, opts.defaultHost ?? ctx.defaultHost);

    if (
        pathname === '/.well-known/oauth-protected-resource' ||
        pathname === '/.well-known/oauth-protected-resource/api/mcp'
    ) {
        return jsonOut({
            resource: `${issuer}/api/mcp`,
            authorization_servers: [issuer],
            bearer_methods_supported: ['header'],
        });
    }

    if (pathname === '/.well-known/oauth-authorization-server') {
        return jsonOut({
            issuer,
            authorization_endpoint: `${issuer}/api/mcp/oauth/authorize`,
            token_endpoint: `${issuer}/api/mcp/oauth/token`,
            registration_endpoint: `${issuer}/api/mcp/oauth/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
            authorization_response_iss_parameter_supported: true,
        });
    }

    if (!mcpToken) {
        return jsonOut({ error: 'mcp_unconfigured' }, 503);
    }

    if (pathname === '/api/mcp/oauth/register') {
        if (request.method !== 'POST') return jsonOut({ error: 'method_not_allowed' }, 405);
        const body = await readFormOrJson(request);
        const redirectUris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
        if (redirectUris.length === 0 || !redirectUris.every(redirectUriAdmises)) {
            return jsonOut({ error: 'invalid_redirect_uri' }, 400);
        }
        const clientId = randomUUID();
        const clientSecret = deriveClientSecret(mcpToken, appId, clientId);
        return jsonOut(
            {
                client_id: clientId,
                client_secret: clientSecret,
                redirect_uris: redirectUris,
                grant_types: ['authorization_code', 'refresh_token'],
                response_types: ['code'],
                token_endpoint_auth_method: 'client_secret_post',
            },
            201,
        );
    }

    if (pathname === '/api/mcp/oauth/authorize') {
        const htmlHeaders = {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'content-security-policy':
                "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        };
        if (request.method === 'GET') {
            const p = {
                response_type: searchParams.get('response_type') ?? '',
                client_id: searchParams.get('client_id') ?? '',
                redirect_uri: searchParams.get('redirect_uri') ?? '',
                state: searchParams.get('state') ?? '',
                code_challenge: searchParams.get('code_challenge') ?? '',
                code_challenge_method: searchParams.get('code_challenge_method') ?? '',
            };
            if (
                p.response_type !== 'code' ||
                !p.client_id ||
                !redirectUriAdmises(p.redirect_uri) ||
                p.code_challenge_method !== 'S256' ||
                !PKCE_RE.test(p.code_challenge)
            ) {
                return jsonOut({ error: 'invalid_request' }, 400);
            }
            return new Response(renderConsentHtml(appName, p), { status: 200, headers: htmlHeaders });
        }
        if (request.method === 'POST') {
            const p = await readFormOrJson(request);
            if (
                !p ||
                !p.client_id ||
                !redirectUriAdmises(p.redirect_uri) ||
                p.code_challenge_method !== 'S256' ||
                !PKCE_RE.test(String(p.code_challenge ?? ''))
            ) {
                return jsonOut({ error: 'invalid_request' }, 400);
            }
            if (!p.cle || !sha256Equal(p.cle, mcpToken)) {
                return new Response(renderConsentHtml(appName, p, 'Clé d’accès invalide.'), {
                    status: 401,
                    headers: htmlHeaders,
                });
            }
            const code = signMcpToken(
                mcpToken,
                {
                    t: 'code',
                    cid: String(p.client_id),
                    ru: String(p.redirect_uri),
                    cc: String(p.code_challenge),
                    jti: randomUUID(),
                    exp: nowMs + CODE_TTL_MS,
                },
                tokenOpts,
            );
            const redir = new URL(String(p.redirect_uri));
            redir.searchParams.set('code', code);
            redir.searchParams.set('iss', issuer);
            if (p.state) redir.searchParams.set('state', String(p.state));
            return new Response(null, {
                status: 302,
                headers: {
                    location: redir.toString(),
                    'cache-control': 'no-store',
                    'x-content-type-options': 'nosniff',
                },
            });
        }
        return jsonOut({ error: 'method_not_allowed' }, 405);
    }

    if (pathname === '/api/mcp/oauth/token') {
        if (request.method !== 'POST') return jsonOut({ error: 'method_not_allowed' }, 405);
        const body = await readFormOrJson(request);
        if (!body) return jsonOut({ error: 'invalid_request' }, 400);
        const grantType = String(body.grant_type ?? '');
        const clientId = String(body.client_id ?? '');
        if (!clientId) return jsonOut({ error: 'invalid_client' }, 400);
        if (body.client_secret) {
            const expectedSecret = deriveClientSecret(mcpToken, appId, clientId);
            if (!sha256Equal(String(body.client_secret), expectedSecret)) {
                return jsonOut({ error: 'invalid_client' }, 401);
            }
        }

        if (grantType === 'authorization_code') {
            const code = verifyMcpToken(mcpToken, body.code, 'code', nowMs, tokenOpts);
            if (!code || code.cid !== clientId || code.ru !== String(body.redirect_uri ?? '')) {
                return jsonOut({ error: 'invalid_grant' }, 400);
            }
            const verifier = String(body.code_verifier ?? '');
            const derivedChallenge = createHash('sha256').update(verifier).digest('base64url');
            if (!verifier || derivedChallenge !== code.cc) {
                return jsonOut({ error: 'invalid_grant' }, 400);
            }
            const consumed = await consumeJtiAtomically({
                jti: code.jti,
                expMs: code.exp,
                nowMs,
                appId,
                opts,
            });
            if (!consumed) {
                return jsonOut({ error: 'invalid_grant' }, 400);
            }
            return jsonOut({
                access_token: signMcpToken(
                    mcpToken,
                    { t: 'access', cid: clientId, jti: randomUUID(), exp: nowMs + ACCESS_TTL_MS },
                    tokenOpts,
                ),
                refresh_token: signMcpToken(
                    mcpToken,
                    { t: 'refresh', cid: clientId, jti: randomUUID(), exp: nowMs + REFRESH_TTL_MS },
                    tokenOpts,
                ),
                token_type: 'Bearer',
                expires_in: Math.floor(ACCESS_TTL_MS / 1000),
            });
        }

        if (grantType === 'refresh_token') {
            const rt = verifyMcpToken(mcpToken, body.refresh_token, 'refresh', nowMs, tokenOpts);
            if (!rt || rt.cid !== clientId) {
                return jsonOut({ error: 'invalid_grant' }, 400);
            }
            return jsonOut({
                access_token: signMcpToken(
                    mcpToken,
                    { t: 'access', cid: clientId, jti: randomUUID(), exp: nowMs + ACCESS_TTL_MS },
                    tokenOpts,
                ),
                refresh_token: signMcpToken(
                    mcpToken,
                    { t: 'refresh', cid: clientId, jti: randomUUID(), exp: nowMs + REFRESH_TTL_MS },
                    tokenOpts,
                ),
                token_type: 'Bearer',
                expires_in: Math.floor(ACCESS_TTL_MS / 1000),
            });
        }

        return jsonOut({ error: 'unsupported_grant_type' }, 400);
    }

    if (pathname !== '/api/mcp') {
        return jsonOut({ error: 'not_found' }, 404);
    }

    if (request.method !== 'POST') {
        return jsonOut({ error: 'method_not_allowed' }, 405, { allow: 'POST, OPTIONS' });
    }

    if (!isAuthorizedMcp(request, mcpToken, nowMs, tokenOpts)) {
        return jsonOut(
            { error: 'unauthorized' },
            401,
            { 'www-authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"` },
        );
    }

    const incomingProtocol = request.headers.get('mcp-protocol-version')?.trim() ?? '';
    if (incomingProtocol && !MCP_PROTOCOL_VERSIONS.includes(incomingProtocol)) {
        return jsonOut(jsonRpcErr(null, -32600, `Unsupported MCP-Protocol-Version: ${incomingProtocol}`), 400);
    }

    let rpc;
    try {
        rpc = JSON.parse(await request.text());
    } catch {
        return jsonOut(jsonRpcErr(null, -32700, 'Parse error'), 400);
    }
    if (!rpc || typeof rpc !== 'object' || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
        return jsonOut(jsonRpcErr(null, -32600, 'Invalid Request'), 400);
    }

    const incomingSessionId = request.headers.get('mcp-session-id')?.trim() ?? '';
    const sessionId = incomingSessionId || randomUUID();
    const negotiatedProtocol = incomingProtocol || MCP_PROTOCOL_LATEST;
    const sessionHeaders = {
        'mcp-session-id': sessionId,
        'mcp-protocol-version': negotiatedProtocol,
    };

    if (!('id' in rpc) || rpc.id === undefined) {
        return new Response(null, { status: 202, headers: { ...mcpCorsHeaders(), ...sessionHeaders } });
    }

    const id = rpc.id ?? null;
    if (rpc.method === 'initialize') {
        const reqVer = rpc.params?.protocolVersion;
        const protocolVersion = typeof reqVer === 'string' && MCP_PROTOCOL_VERSIONS.includes(reqVer)
            ? reqVer
            : MCP_PROTOCOL_LATEST;
        const instructions = String(
            ctx.instructions ?? opts.instructions ?? buildServerInstructions(appId),
        ).trim();
        return jsonOut(
            jsonRpcOk(id, {
                protocolVersion,
                capabilities: { tools: {}, prompts: {} },
                serverInfo: { name: appId, version },
                ...(instructions ? { instructions } : {}),
            }),
            200,
            {
                'mcp-session-id': sessionId,
                'mcp-protocol-version': protocolVersion,
            },
        );
    }

    if (rpc.method === 'ping') {
        return jsonOut(jsonRpcOk(id, {}), 200, sessionHeaders);
    }

    const prompts = Array.isArray(ctx.prompts)
        ? ctx.prompts
        : Array.isArray(opts.prompts)
            ? opts.prompts
            : ECOSYSTEM_PROMPTS;
    if (rpc.method === 'prompts/list') {
        return jsonOut(jsonRpcOk(id, { prompts }), 200, sessionHeaders);
    }

    if (rpc.method === 'prompts/get') {
        const promptName = typeof rpc.params?.name === 'string' ? rpc.params.name.trim() : '';
        if (!promptName) {
            return jsonOut(jsonRpcErr(id, -32602, 'Invalid params: prompt name is required'), 200, sessionHeaders);
        }
        const promptArgs = rpc.params?.arguments && typeof rpc.params.arguments === 'object'
            ? rpc.params.arguments
            : {};
        const resolver = typeof ctx.getPrompt === 'function'
            ? ctx.getPrompt
            : typeof opts.getPrompt === 'function'
                ? opts.getPrompt
                : getEcosystemPrompt;
        const promptResult = await resolver(promptName, promptArgs);
        if (!promptResult) {
            return jsonOut(jsonRpcErr(id, -32602, `Unknown prompt: ${promptName}`), 200, sessionHeaders);
        }
        return jsonOut(jsonRpcOk(id, promptResult), 200, sessionHeaders);
    }

    const tools = Array.isArray(ctx.tools) ? ctx.tools : Array.isArray(opts.tools) ? opts.tools : [];
    if (rpc.method === 'tools/list') {
        return jsonOut(jsonRpcOk(id, { tools }), 200, sessionHeaders);
    }

    if (rpc.method === 'tools/call') {
        const toolName = String(rpc.params?.name ?? '');
        const toolArgs = rpc.params?.arguments && typeof rpc.params.arguments === 'object'
            ? rpc.params.arguments
            : {};
        const callTool = typeof ctx.callTool === 'function' ? ctx.callTool : opts.callTool;
        if (typeof callTool !== 'function') {
            return jsonOut(
                jsonRpcOk(id, {
                    content: [{ type: 'text', text: `Tool handler not configured for: ${toolName}` }],
                    isError: true,
                }),
                200,
                sessionHeaders,
            );
        }
        try {
            const data = await callTool(toolName, toolArgs, {
                request,
                signal: request.signal,
                sessionId,
                protocolVersion: negotiatedProtocol,
            });
            if (data === null || data === undefined) {
                return jsonOut(
                    jsonRpcOk(id, {
                        content: [{ type: 'text', text: `Outil inconnu : ${toolName}` }],
                        isError: true,
                    }),
                    200,
                    sessionHeaders,
                );
            }
            return jsonOut(
                jsonRpcOk(id, {
                    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
                    isError: false,
                }),
                200,
                sessionHeaders,
            );
        } catch (err) {
            return jsonOut(
                jsonRpcOk(id, {
                    content: [{
                        type: 'text',
                        text: err instanceof Error && err.message ? err.message.slice(0, 300) : 'Tool execution failed.',
                    }],
                    isError: true,
                }),
                200,
                sessionHeaders,
            );
        }
    }

    return jsonOut(jsonRpcErr(id, -32601, `Method not found: ${rpc.method}`), 200, sessionHeaders);
}

/**
 * Factory creating a configured MCP + OAuth 2.1 request handler for a single app.
 */
export function createMcpHandler(config = {}) {
    return (request, runtimeOpts = {}) => handleMcpRequest(
        request,
        { ...config, ...runtimeOpts },
        {
            appId: config.appId,
            appName: config.appName,
            version: config.version,
            tokenPrefix: config.tokenPrefix,
            defaultHost: config.defaultHost,
            instructions: config.instructions,
            prompts: config.prompts,
            getPrompt: config.getPrompt,
            tools: config.tools,
            callTool: config.callTool,
        },
    );
}
