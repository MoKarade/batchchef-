// server-core.mjs — Zero-dependency Node 24 HTTP <-> Web Request/Response adapter.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';

export const BODY_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_BASE_URL = 'http://relais.local';

export const SECURITY_HEADERS = Object.freeze({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
});

/**
 * Builds a JSON Web Response with mandatory security headers.
 */
export function jsonResponse(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            ...SECURITY_HEADERS,
            ...extraHeaders,
        },
    });
}

/**
 * Builds a structured JSON error Web Response with mandatory security headers.
 */
export function errorResponse(status, message, type = 'proxy_error', extraHeaders = {}) {
    return jsonResponse({ error: { type, message } }, status, extraHeaders);
}

/**
 * Reads an incoming node:http request body with a strict byte limit.
 * Immediately rejects and destroys the stream if the limit is exceeded.
 */
export function readHttpBody(req, maxBytes = BODY_MAX_BYTES, { destroyOnLimit = true } = {}) {
    return new Promise((resolve, reject) => {
        const declaredLength = Number(req.headers?.['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            if (destroyOnLimit && typeof req.destroy === 'function') req.destroy();
            else if (typeof req.pause === 'function') req.pause();
            reject(Object.assign(new Error('Request body exceeds limit.'), { code: 'PAYLOAD_TOO_LARGE' }));
            return;
        }

        const chunks = [];
        let total = 0;
        let finished = false;

        req.on('data', (chunk) => {
            if (finished) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                finished = true;
                if (destroyOnLimit && typeof req.destroy === 'function') req.destroy();
                else if (typeof req.pause === 'function') req.pause();
                reject(Object.assign(new Error('Request body exceeds limit.'), { code: 'PAYLOAD_TOO_LARGE' }));
                return;
            }
            chunks.push(buf);
        });

        req.on('end', () => {
            if (!finished) {
                finished = true;
                resolve(Buffer.concat(chunks, total));
            }
        });

        req.on('error', (err) => {
            if (!finished) {
                finished = true;
                reject(err);
            }
        });
    });
}

function shouldReadBody(method, headers) {
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') return true;
    if (method === 'DELETE') {
        return headers['content-length'] !== undefined || headers['transfer-encoding'] !== undefined;
    }
    return false;
}

function sendJsonError(res, status, type, message, onDone) {
    const extra = status === 413 ? { connection: 'close' } : {};
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        ...SECURITY_HEADERS,
        ...extra,
    });
    res.end(JSON.stringify({ error: { type, message } }), onDone);
}

/**
 * Converts a Web Request handler `(request, opts) => Promise<Response>` into a `node:http` listener.
 */
export function createHttpHandler(handler, opts = {}) {
    if (typeof handler !== 'function') {
        throw new TypeError('handler must be a function');
    }
    const maxBytes = Number.isFinite(opts.maxBodyBytes) && opts.maxBodyBytes > 0
        ? opts.maxBodyBytes
        : BODY_MAX_BYTES;
    const baseUrl = typeof opts.baseUrl === 'string' && opts.baseUrl.trim()
        ? opts.baseUrl.trim()
        : DEFAULT_BASE_URL;

    return async (req, res) => {
        const controller = new AbortController();
        res.on('close', () => {
            if (!res.writableFinished) controller.abort();
        });

        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers ?? {})) {
            if (v === undefined) continue;
            headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        }

        const method = String(req.method ?? 'GET').toUpperCase();
        let body;
        if (shouldReadBody(method, req.headers ?? {})) {
            try {
                body = await readHttpBody(req, maxBytes, { destroyOnLimit: false });
            } catch (err) {
                const isTooLarge = err?.code === 'PAYLOAD_TOO_LARGE';
                sendJsonError(
                    res,
                    isTooLarge ? 413 : 400,
                    isTooLarge ? 'payload_too_large' : 'invalid_body',
                    isTooLarge ? 'Request body exceeds 2 MiB limit.' : 'Invalid request body.',
                    () => {
                        if (isTooLarge && typeof req.destroy === 'function') req.destroy();
                    },
                );
                return;
            }
        }

        let targetUrl;
        try {
            targetUrl = new URL(req.url ?? '/', baseUrl);
        } catch {
            sendJsonError(res, 400, 'invalid_url', 'Invalid request URL.');
            return;
        }

        let webRequest;
        try {
            webRequest = new Request(targetUrl, {
                method,
                headers,
                body,
                signal: controller.signal,
            });
        } catch {
            sendJsonError(res, 400, 'invalid_request', 'Invalid request.');
            return;
        }

        let webResponse;
        try {
            webResponse = await handler(webRequest, opts);
        } catch {
            sendJsonError(res, 500, 'internal_error', 'Internal server error.');
            return;
        }

        const outHeaders = {};
        webResponse.headers.forEach((v, k) => {
            outHeaders[k] = v;
        });
        if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store';
        outHeaders['x-content-type-options'] = 'nosniff';

        res.writeHead(webResponse.status, outHeaders);
        if (!webResponse.body || method === 'HEAD') {
            res.end();
            return;
        }

        const nodeStream = Readable.fromWeb(webResponse.body);
        nodeStream.on('error', () => {
            if (typeof res.destroy === 'function') res.destroy();
        });
        nodeStream.pipe(res);
    };
}

/**
 * Starts a node:http server wrapping the provided Web Request handler.
 */
export function startMcpHttpServer(handler, opts = {}) {
    const port = opts.port !== undefined ? Number(opts.port) : (Number(process.env.PORT) || 8080);
    const server = createServer(createHttpHandler(handler, opts));
    const onListen = typeof opts.onListen === 'function' ? opts.onListen : undefined;
    if (opts.host) {
        server.listen(port, opts.host, onListen);
    } else {
        server.listen(port, onListen);
    }
    return server;
}
