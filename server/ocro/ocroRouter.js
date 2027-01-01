import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
    OCRO_COMMIT_SHA,
    OCRO_DEFAULT_DIR,
    OCRO_RUNTIME_FILE_LIST,
    OCRO_RUNTIME_FILES,
} from './ocroFiles.js';

export const OCRO_AUTH_CHANNEL_NAME = 'imhc_ocro_auth_channel';
export const OCRO_AUTH_DESTROY_STORAGE_KEY = 'ocro_auth_destroy_ts';
export const REQUIRED_OCRO_BRIDGE_MARKERS = Object.freeze([
    'OCRO_PREFILL_CONTEXT',
    'OCRO_COPY_REQUEST',
    'OCRO_STICKY_ORGANIZE_REQ',
    'OCRO_PIN_LOCK_CMD',
]);

const FRAME_TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FRAME_TICKETS = 1000;
const MAX_TICKETS_PER_SESSION = 24;
const FRAME_TICKET_ID_RE = /^[0-9a-f]{48}$/;
const SAFE_HOST_HEADER_RE = /^[a-zA-Z0-9.\-:[\]]+$/;
const COMPRESS_MIN_BYTES = 10 * 1024;
const IMMUTABLE_ASSET_CACHE_CONTROL = 'private, max-age=604800, immutable';
const COMPRESSED_CACHE_DIR = path.join(os.tmpdir(), 'ocro-http-compressed-cache-v1');

function resolveMimeType(relPath) {
    if (relPath.endsWith('.html')) return 'text/html; charset=utf-8';
    if (relPath.endsWith('.css')) return 'text/css; charset=utf-8';
    if (relPath.endsWith('.js')) return 'application/javascript; charset=utf-8';
    if (relPath.endsWith('.json')) return 'application/json; charset=utf-8';
    if (relPath.endsWith('.wasm')) return 'application/wasm';
    return 'application/octet-stream';
}

function isEncodingTokenAccepted(rawLower, token) {
    const clauses = rawLower.split(',');
    for (const clause of clauses) {
        const trimmed = clause.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(';').map((s) => s.trim());
        if (parts[0] !== token) continue;
        const qPart = parts.slice(1).find((p) => /^q\s*=/.test(p));
        if (qPart) {
            const qVal = Number(qPart.replace(/^q\s*=\s*/, ''));
            if (Number.isFinite(qVal) && qVal <= 0) return false;
        }
        return true;
    }
    return false;
}

function selectAcceptedEncoding(acceptEncodingHeader) {
    const raw = String(acceptEncodingHeader || '').toLowerCase();
    if (!raw) return null;
    if (/\bbr\b/.test(raw) && isEncodingTokenAccepted(raw, 'br')) return 'br';
    if (/\bgzip\b/.test(raw) && isEncodingTokenAccepted(raw, 'gzip')) return 'gzip';
    return null;
}

function buildScopedOpaqueOriginCsp(req) {
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
    const safeHost = SAFE_HOST_HEADER_RE.test(rawHost) ? rawHost : '';
    const hostSources = safeHost ? ` http://${safeHost}/ocro/ https://${safeHost}/ocro/` : '';
    return [
        `default-src 'self'${hostSources}`,
        `style-src 'self'${hostSources} 'unsafe-inline'`,
        `script-src 'self'${hostSources} 'unsafe-inline' 'wasm-unsafe-eval'`,
        `worker-src 'self'${hostSources} blob:`,
        `connect-src 'none'`,
        `img-src 'self'${hostSources} data: blob:`,
        `font-src 'self'${hostSources} data:`,
        `frame-src 'none'`,
        `object-src 'none'`,
        `base-uri 'self'${hostSources}`,
    ].join('; ') + ';';
}

function injectScopedBaseAndCspIntoHtml(rawHtml, ticketId, cspValue) {
    let html = String(rawHtml || '');
    const escapedCsp = cspValue.replace(/"/g, '&quot;');

    // Replace existing <meta http-equiv="Content-Security-Policy" ...> so opaque null-origin sandboxed frames
    // match same-server /ocro/ subresources while keeping connect-src 'none' strictly enforced.
    if (/<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>/i.test(html)) {
        html = html.replace(
            /<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>/i,
            `<meta http-equiv="Content-Security-Policy" content="${escapedCsp}">`,
        );
    }

    // Ensure <link rel="stylesheet"> uses CORS mode (crossorigin="anonymous") against Access-Control-Allow-Origin: *
    // so CSSOM marks the stylesheet origin-clean inside sandbox="allow-scripts" (Origin: null) and exposes cssRules!
    html = html.replace(/<link\b([^>]*\brel=["']stylesheet["'][^>]*)>/gi, (full, attrs) =>
        /\bcrossorigin\b/i.test(attrs) ? full : `<link crossorigin="anonymous"${attrs}>`,
    );

    // Remove any pre-existing <base> tag and inject <base href="/ocro/_assets/<ticketId>/"> as the VERY FIRST line after <head>
    html = html.replace(/<base\b[^>]*>\s*/gi, '');
    if (/<head(\s[^>]*)?>/i.test(html)) {
        html = html.replace(
            /<head(\s[^>]*)?>/i,
            (openHead) => `${openHead}\n  <base href="/ocro/_assets/${ticketId}/">`,
        );
    }
    return html;
}

export function injectStandaloneLogoutGuardIntoHtml(rawHtml) {
    const html = String(rawHtml || '');
    const guardScript =
        `<script>(function(){` +
        `function wipe(){try{window.onbeforeunload=null;}catch(e){}try{window.postMessage({type:'OCRO_AUTH_DESTROY'},'*');}catch(e){}try{if(document.documentElement)document.documentElement.innerHTML='';}catch(e){}try{window.location.replace('about:blank');}catch(e){}}` +
        `try{if(typeof BroadcastChannel==='function'){var bc=new BroadcastChannel('${OCRO_AUTH_CHANNEL_NAME}');bc.onmessage=function(ev){if(ev&&ev.data&&ev.data.type==='OCRO_AUTH_DESTROY')wipe();};}}catch(e){}` +
        `try{window.addEventListener('storage',function(ev){if(ev&&ev.key==='${OCRO_AUTH_DESTROY_STORAGE_KEY}')wipe();});}catch(e){}` +
        `})();</script>`;
    if (/<\/head>/i.test(html)) {
        return html.replace(/<\/head>/i, `${guardScript}\n</head>`);
    }
    return `${guardScript}\n${html}`;
}

function getOrBuildCompressedAssetPath(realTargetPath, stat, encoding) {
    try {
        fs.mkdirSync(COMPRESSED_CACHE_DIR, { recursive: true });
        const cacheKey = crypto
            .createHash('sha1')
            .update(`${realTargetPath}|${stat.size}|${Math.trunc(stat.mtimeMs)}|${encoding}`)
            .digest('hex');
        const ext = encoding === 'br' ? '.br' : '.gz';
        const cachedPath = path.join(COMPRESSED_CACHE_DIR, cacheKey + ext);
        if (fs.existsSync(cachedPath)) {
            const cStat = fs.statSync(cachedPath);
            if (cStat.isFile() && cStat.size > 0) {
                return { path: cachedPath, size: cStat.size };
            }
        }
        const rawBuf = fs.readFileSync(realTargetPath);
        const compressedBuf =
            encoding === 'br'
                ? zlib.brotliCompressSync(rawBuf, {
                      params: {
                          [zlib.constants.BROTLI_PARAM_QUALITY]: 2,
                      },
                  })
                : zlib.gzipSync(rawBuf, { level: 5 });
        const tmpWritePath = `${cachedPath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpWritePath, compressedBuf);
        fs.renameSync(tmpWritePath, cachedPath);
        return { path: cachedPath, size: compressedBuf.length };
    } catch {
        return null;
    }
}

const MISSING_OCRO_DIR_MESSAGE =
    '접수상담 정리기 파일이 준비되지 않았습니다. 로컬 개발 환경에서는 OCRO_DIR 환경변수에 OCRO 런타임 폴더 경로를 지정해 서버를 실행해 주세요.';

function hasTraversalOrInvalidSegments(candidate) {
    if (candidate.includes('\\') || candidate.includes('\0') || candidate.startsWith('/')) {
        return true;
    }
    if (candidate === '') {
        return false;
    }
    const segments = candidate.split('/');
    return segments.some((seg) => seg === '' || seg === '.' || seg === '..');
}

export function parseSafeOcroSubPath(rawSubPath) {
    if (typeof rawSubPath !== 'string') {
        return { ok: false };
    }
    if (hasTraversalOrInvalidSegments(rawSubPath)) {
        return { ok: false };
    }

    let decodedOnce;
    try {
        decodedOnce = decodeURIComponent(rawSubPath);
    } catch {
        return { ok: false };
    }
    if (hasTraversalOrInvalidSegments(decodedOnce)) {
        return { ok: false };
    }

    if (decodedOnce.includes('%')) {
        let decodedTwice;
        try {
            decodedTwice = decodeURIComponent(decodedOnce);
        } catch {
            return { ok: false };
        }
        if (hasTraversalOrInvalidSegments(decodedTwice)) {
            return { ok: false };
        }
    }

    return {
        ok: true,
        relPath: decodedOnce === '' ? 'index.html' : decodedOnce,
    };
}

function isOcroBundleReady(ocroDir) {
    try {
        const indexStat = fs.statSync(path.join(ocroDir, 'index.html'));
        return indexStat.isFile();
    } catch {
        return false;
    }
}

export function inspectOcroBundleCompatibility(ocroDir) {
    const resolvedDir = path.resolve(String(ocroDir || OCRO_DEFAULT_DIR));
    if (!isOcroBundleReady(resolvedDir)) {
        return {
            ready: false,
            compatible: false,
            pinnedCommitSha: OCRO_COMMIT_SHA,
            missingFiles: [...OCRO_RUNTIME_FILE_LIST],
            missingBridgeMarkers: [...REQUIRED_OCRO_BRIDGE_MARKERS],
        };
    }
    const missingFiles = [];
    for (const relPath of OCRO_RUNTIME_FILE_LIST) {
        const fullPath = path.join(resolvedDir, ...relPath.split('/'));
        try {
            if (!fs.statSync(fullPath).isFile()) {
                missingFiles.push(relPath);
            }
        } catch {
            missingFiles.push(relPath);
        }
    }
    let appJsSource = '';
    try {
        appJsSource = fs.readFileSync(path.join(resolvedDir, 'app.js'), 'utf8');
    } catch {}
    const missingBridgeMarkers = REQUIRED_OCRO_BRIDGE_MARKERS.filter(
        (marker) => !appJsSource.includes(marker),
    );
    return {
        ready: true,
        compatible: missingFiles.length === 0 && missingBridgeMarkers.length === 0,
        pinnedCommitSha: OCRO_COMMIT_SHA,
        missingFiles,
        missingBridgeMarkers,
    };
}

export function createOcroMiddleware({
    requireAuth,
    authService = null,
    getOcroDir = () => process.env.OCRO_DIR || OCRO_DEFAULT_DIR,
    logger = console,
} = {}) {
    if (typeof requireAuth !== 'function') {
        throw new Error('createOcroMiddleware requires requireAuth middleware');
    }

    let checkedBundleDir = null;
    function checkBundleCompatibilityOnce(resolvedDir) {
        if (checkedBundleDir === resolvedDir) return;
        checkedBundleDir = resolvedDir;
        const report = inspectOcroBundleCompatibility(resolvedDir);
        if (report.ready && !report.compatible && logger && typeof logger.warn === 'function') {
            logger.warn(
                `[OCRO] Runtime compatibility warning for ${resolvedDir} (expected ${OCRO_COMMIT_SHA.slice(0, 8)}): ` +
                    `missingFiles=${report.missingFiles.length}, missingBridgeMarkers=${report.missingBridgeMarkers.join(',') || 'none'}`,
            );
        }
    }

    const frameTickets = new Map();
    const ticketsBySession = new Map();

    function removeSingleTicket(ticketId) {
        const entry = frameTickets.get(ticketId);
        frameTickets.delete(ticketId);
        if (entry && entry.sessionToken) {
            const set = ticketsBySession.get(entry.sessionToken);
            if (set) {
                set.delete(ticketId);
                if (set.size === 0) {
                    ticketsBySession.delete(entry.sessionToken);
                }
            }
        }
    }

    function revokeAllTicketsForSession(sessionToken) {
        const set = ticketsBySession.get(sessionToken);
        if (set) {
            for (const tid of set) {
                frameTickets.delete(tid);
            }
            ticketsBySession.delete(sessionToken);
        }
    }

    function pruneExpiredTickets(now = Date.now()) {
        for (const [tid, entry] of frameTickets.entries()) {
            if (!entry || entry.expiresAt <= now) {
                removeSingleTicket(tid);
            }
        }
        while (frameTickets.size > MAX_FRAME_TICKETS) {
            const oldestKey = frameTickets.keys().next().value;
            if (!oldestKey) break;
            removeSingleTicket(oldestKey);
        }
    }

    function issueScopedFrameTicket(sessionToken, reuseLatest = true) {
        const now = Date.now();
        pruneExpiredTickets(now);
        let sessionSet = ticketsBySession.get(sessionToken);
        if (!sessionSet) {
            sessionSet = new Set();
            ticketsBySession.set(sessionToken, sessionSet);
        }

        // Reuse latest active ticket by default for deterministic caching, while keeping all previously issued
        // tickets in the same session alive concurrently so Keep-Alive / Sticky / Workspace mounts never race!
        if (reuseLatest && sessionSet.size > 0) {
            let latestId = null;
            for (const tid of sessionSet) {
                const entry = frameTickets.get(tid);
                if (entry && entry.expiresAt > now) {
                    latestId = tid;
                }
            }
            if (latestId) {
                const entry = frameTickets.get(latestId);
                entry.expiresAt = now + FRAME_TICKET_TTL_MS;
                return latestId;
            }
        }

        while (sessionSet.size >= MAX_TICKETS_PER_SESSION) {
            const oldestInSession = sessionSet.values().next().value;
            if (!oldestInSession) break;
            removeSingleTicket(oldestInSession);
        }

        const ticketId = crypto.randomBytes(24).toString('hex');
        frameTickets.set(ticketId, {
            sessionToken,
            expiresAt: now + FRAME_TICKET_TTL_MS,
        });
        sessionSet.add(ticketId);
        return ticketId;
    }

    async function verifyScopedFrameTicket(ticketId, req) {
        if (!FRAME_TICKET_ID_RE.test(String(ticketId || ''))) return false;
        const now = Date.now();
        const entry = frameTickets.get(ticketId);
        if (!entry || entry.expiresAt <= now) {
            if (entry) removeSingleTicket(ticketId);
            return false;
        }
        if (authService && typeof authService.authenticateSession === 'function') {
            try {
                const user = await authService.authenticateSession(entry.sessionToken);
                if (!user) {
                    // Logout or session expiration immediately revokes EVERY ticket issued to this session
                    revokeAllTicketsForSession(entry.sessionToken);
                    return false;
                }
                entry.expiresAt = now + FRAME_TICKET_TTL_MS;
                req.auth = user;
                req.sessionToken = entry.sessionToken;
            } catch {
                return false;
            }
        }
        return true;
    }

    function serveWhitelistedOcroFile(req, res, rawSubPath, options = {}) {
        const parsed = parseSafeOcroSubPath(rawSubPath);
        if (!parsed.ok) {
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '허용되지 않는 경로입니다.',
                },
            });
        }

        const configuredDir = String(getOcroDir() || OCRO_DEFAULT_DIR).trim() || OCRO_DEFAULT_DIR;
        const resolvedOcroDir = path.resolve(configuredDir);
        if (!isOcroBundleReady(resolvedOcroDir)) {
            res.setHeader('Cache-Control', 'no-store');
            return res.status(404).type('text/plain; charset=utf-8').send(MISSING_OCRO_DIR_MESSAGE);
        }
        checkBundleCompatibilityOnce(resolvedOcroDir);

        const { relPath } = parsed;
        if (!OCRO_RUNTIME_FILES.has(relPath)) {
            return res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 파일을 찾을 수 없습니다.');
        }

        let realOcroDir;
        let realTargetPath;
        try {
            realOcroDir = fs.realpathSync(resolvedOcroDir);
            const candidatePath = path.join(realOcroDir, ...relPath.split('/'));
            if (!fs.existsSync(candidatePath)) {
                return res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 파일을 찾을 수 없습니다.');
            }
            realTargetPath = fs.realpathSync(candidatePath);
        } catch {
            return res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 파일을 찾을 수 없습니다.');
        }

        const expectedPath = path.join(realOcroDir, ...relPath.split('/'));
        if (realTargetPath !== expectedPath || !realTargetPath.startsWith(realOcroDir + path.sep)) {
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '허용되지 않는 경로입니다.',
                },
            });
        }

        let stat;
        try {
            stat = fs.statSync(realTargetPath);
        } catch {
            return res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 파일을 찾을 수 없습니다.');
        }
        if (!stat.isFile()) {
            return res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 파일을 찾을 수 없습니다.');
        }

        const mimeType = resolveMimeType(relPath);
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

        const isIndexHtml = relPath === 'index.html';
        if (isIndexHtml) {
            res.setHeader('Cache-Control', 'no-cache');
            if (options.scopedAssetTicketId && FRAME_TICKET_ID_RE.test(options.scopedAssetTicketId)) {
                try {
                    const rawHtml = fs.readFileSync(realTargetPath, 'utf8');
                    const scopedCsp = buildScopedOpaqueOriginCsp(req);
                    const html = injectScopedBaseAndCspIntoHtml(rawHtml, options.scopedAssetTicketId, scopedCsp);
                    res.setHeader('Content-Security-Policy', scopedCsp);
                    return res.status(200).type('text/html; charset=utf-8').send(html);
                } catch {}
            }
            if (options.standaloneLogoutGuard) {
                try {
                    const rawHtml = fs.readFileSync(realTargetPath, 'utf8');
                    const html = injectStandaloneLogoutGuardIntoHtml(rawHtml);
                    return res.status(200).type('text/html; charset=utf-8').send(html);
                } catch {}
            }
            return res.sendFile(realTargetPath, { cacheControl: false }, (err) => {
                if (err && !res.headersSent) {
                    res.status(err.statusCode || 404).type('text/plain; charset=utf-8').send('파일 전송 중 오류가 발생했습니다.');
                }
            });
        }

        if (options.allowOpaqueOriginCors) {
            res.setHeader('Access-Control-Allow-Origin', '*');
        }

        const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
        res.setHeader('Cache-Control', IMMUTABLE_ASSET_CACHE_CONTROL);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('ETag', etag);

        const inm = req.headers['if-none-match'];
        if (inm && String(inm).split(',').map((x) => x.trim()).includes(etag)) {
            return res.status(304).end();
        }

        const encoding = stat.size > COMPRESS_MIN_BYTES ? selectAcceptedEncoding(req.headers['accept-encoding']) : null;
        if (encoding) {
            const compressed = getOrBuildCompressedAssetPath(realTargetPath, stat, encoding);
            if (compressed) {
                res.status(200);
                res.setHeader('Content-Type', mimeType);
                res.setHeader('Content-Encoding', encoding);
                res.setHeader('Content-Length', String(compressed.size));
                if (req.method === 'HEAD') {
                    return res.end();
                }
                const stream = fs.createReadStream(compressed.path);
                stream.on('error', () => {
                    if (!res.headersSent) {
                        res.status(500).type('text/plain; charset=utf-8').send('압축 자산 전송 중 오류가 발생했습니다.');
                    } else {
                        res.destroy();
                    }
                });
                return stream.pipe(res);
            }
        }

        res.setHeader('Content-Length', String(stat.size));
        return res.sendFile(realTargetPath, { cacheControl: false }, (err) => {
            if (err && !res.headersSent) {
                res.status(err.statusCode || 404).type('text/plain; charset=utf-8').send('파일 전송 중 오류가 발생했습니다.');
            }
        });
    }

    function handleTicketAuthenticatedSubresource(req, res, assetSubPath) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.setHeader('Allow', 'GET, HEAD');
            return res.status(405).json({
                error: {
                    code: 'METHOD_NOT_ALLOWED',
                    message: '허용되지 않는 요청 메서드입니다.',
                },
            });
        }
        if (!assetSubPath || assetSubPath === 'index.html') {
            return res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 정적 자산을 찾을 수 없습니다.');
        }
        return serveWhitelistedOcroFile(req, res, assetSubPath, { allowOpaqueOriginCors: true });
    }

    return async (req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

        const rawUrl = req.originalUrl || req.url || '/ocro';
        const qIdx = rawUrl.indexOf('?');
        const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const rawQuery = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

        // 1) Scoped asset cache path (/ocro/_assets/<ticketId>/<relPath> or cookie-authenticated /ocro/_assets/<relPath>)
        if (rawPathname.startsWith('/ocro/_assets/')) {
            const afterAssets = rawPathname.slice('/ocro/_assets/'.length);
            const slashIdx = afterAssets.indexOf('/');
            const firstSeg = slashIdx >= 0 ? afterAssets.slice(0, slashIdx) : afterAssets;
            if (FRAME_TICKET_ID_RE.test(firstSeg)) {
                const ok = await verifyScopedFrameTicket(firstSeg, req);
                if (!ok) {
                    return res.status(401).json({
                        error: {
                            code: 'UNAUTHENTICATED',
                            message: '세션이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.',
                        },
                    });
                }
                const assetSubPath = slashIdx >= 0 ? afterAssets.slice(slashIdx + 1) : '';
                return handleTicketAuthenticatedSubresource(req, res, assetSubPath);
            }

            return requireAuth(req, res, () => {
                return handleTicketAuthenticatedSubresource(req, res, afterAssets);
            });
        }

        // 2) Opaque null-origin sandboxed iframe document & fallback subresource path (/ocro/_s/<ticketId>/...)
        if (rawPathname.startsWith('/ocro/_s/')) {
            const afterPrefix = rawPathname.slice('/ocro/_s/'.length);
            const slashIdx = afterPrefix.indexOf('/');
            const ticketId = slashIdx >= 0 ? afterPrefix.slice(0, slashIdx) : afterPrefix;
            const ok = await verifyScopedFrameTicket(ticketId, req);
            if (!ok) {
                return res.status(401).json({
                    error: {
                        code: 'UNAUTHENTICATED',
                        message: '세션이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.',
                    },
                });
            }
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                res.setHeader('Allow', 'GET, HEAD');
                return res.status(405).json({
                    error: {
                        code: 'METHOD_NOT_ALLOWED',
                        message: '허용되지 않는 요청 메서드입니다.',
                    },
                });
            }
            if (slashIdx < 0) {
                return res.redirect(302, `/ocro/_s/${ticketId}/${rawQuery}`);
            }
            const scopedSubPath = afterPrefix.slice(slashIdx + 1);
            // If relative subresource resolves against /ocro/_s/:ticketId/*, serve it identically to /ocro/_assets/:ticketId/*
            if (scopedSubPath !== '' && scopedSubPath !== 'index.html') {
                return handleTicketAuthenticatedSubresource(req, res, scopedSubPath);
            }
            return serveWhitelistedOcroFile(req, res, scopedSubPath, { scopedAssetTicketId: ticketId });
        }

        // 3) Cookie-authenticated top-level / iframe entry (/ocro/ or /ocro/?session=...&frame=1)
        requireAuth(req, res, () => {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                res.setHeader('Allow', 'GET, HEAD');
                return res.status(405).json({
                    error: {
                        code: 'METHOD_NOT_ALLOWED',
                        message: '허용되지 않는 요청 메서드입니다.',
                    },
                });
            }

            if (rawPathname === '/ocro') {
                return res.redirect(302, `/ocro/${rawQuery}`);
            }

            if (!rawPathname.startsWith('/ocro/')) {
                return res.status(404).type('text/plain; charset=utf-8').send('요청한 경로를 찾을 수 없습니다.');
            }

            const rawSubPath = rawPathname.slice('/ocro/'.length);
            const wantsFreshTicket = /(?:^|[?&])freshTicket=1(?:&|$)/.test(rawQuery);
            const isFramedEntry =
                req.headers['sec-fetch-dest'] === 'iframe' || /(?:^|[?&])frame=1(?:&|$)/.test(rawQuery);
            if ((rawSubPath === '' || rawSubPath === 'index.html') && req.sessionToken && isFramedEntry) {
                const ticketId = issueScopedFrameTicket(req.sessionToken, !wantsFreshTicket);
                return res.redirect(302, `/ocro/_s/${ticketId}/${rawQuery}`);
            }

            const isStandaloneEntry =
                (rawSubPath === '' || rawSubPath === 'index.html') &&
                /(?:^|[?&])standalone=1(?:&|$)/.test(rawQuery);
            return serveWhitelistedOcroFile(req, res, rawSubPath, {
                standaloneLogoutGuard: isStandaloneEntry,
            });
        });
    };
}
