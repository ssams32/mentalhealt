import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OCRO_DEFAULT_DIR, OCRO_RUNTIME_FILES } from './ocroFiles.js';

const FRAME_TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FRAME_TICKETS = 500;
const FRAME_TICKET_ID_RE = /^[0-9a-f]{48}$/;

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

export function createOcroMiddleware({
    requireAuth,
    authService = null,
    getOcroDir = () => process.env.OCRO_DIR || OCRO_DEFAULT_DIR,
} = {}) {
    if (typeof requireAuth !== 'function') {
        throw new Error('createOcroMiddleware requires requireAuth middleware');
    }

    const frameTickets = new Map();
    const ticketBySession = new Map();

    function pruneExpiredTickets(now = Date.now()) {
        for (const [tid, entry] of frameTickets.entries()) {
            if (!entry || entry.expiresAt <= now) {
                frameTickets.delete(tid);
                if (entry && ticketBySession.get(entry.sessionToken) === tid) {
                    ticketBySession.delete(entry.sessionToken);
                }
            }
        }
        while (frameTickets.size > MAX_FRAME_TICKETS) {
            const oldestKey = frameTickets.keys().next().value;
            if (!oldestKey) break;
            const oldest = frameTickets.get(oldestKey);
            frameTickets.delete(oldestKey);
            if (oldest && ticketBySession.get(oldest.sessionToken) === oldestKey) {
                ticketBySession.delete(oldest.sessionToken);
            }
        }
    }

    function issueScopedFrameTicket(sessionToken) {
        const now = Date.now();
        pruneExpiredTickets(now);
        const existingId = ticketBySession.get(sessionToken);
        if (existingId) {
            const entry = frameTickets.get(existingId);
            if (entry && entry.expiresAt > now) {
                entry.expiresAt = now + FRAME_TICKET_TTL_MS;
                return existingId;
            }
        }
        const ticketId = crypto.randomBytes(24).toString('hex');
        frameTickets.set(ticketId, {
            sessionToken,
            expiresAt: now + FRAME_TICKET_TTL_MS,
        });
        ticketBySession.set(sessionToken, ticketId);
        return ticketId;
    }

    async function verifyScopedFrameTicket(ticketId, req) {
        if (!FRAME_TICKET_ID_RE.test(String(ticketId || ''))) return false;
        const now = Date.now();
        const entry = frameTickets.get(ticketId);
        if (!entry || entry.expiresAt <= now) {
            if (entry) {
                frameTickets.delete(ticketId);
                if (ticketBySession.get(entry.sessionToken) === ticketId) {
                    ticketBySession.delete(entry.sessionToken);
                }
            }
            return false;
        }
        if (authService && typeof authService.authenticateSession === 'function') {
            try {
                const user = await authService.authenticateSession(entry.sessionToken);
                if (!user) {
                    frameTickets.delete(ticketId);
                    if (ticketBySession.get(entry.sessionToken) === ticketId) {
                        ticketBySession.delete(entry.sessionToken);
                    }
                    return false;
                }
                req.auth = user;
                req.sessionToken = entry.sessionToken;
            } catch {
                return false;
            }
        }
        return true;
    }

    function serveWhitelistedOcroFile(req, res, rawSubPath) {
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

        const isIndexHtml = relPath === 'index.html';
        if (isIndexHtml) {
            res.setHeader('Cache-Control', 'no-cache');
        }

        return res.sendFile(realTargetPath, { cacheControl: !isIndexHtml }, (err) => {
            if (err && !res.headersSent) {
                res.status(err.statusCode || 404).type('text/plain; charset=utf-8').send('파일 전송 중 오류가 발생했습니다.');
            }
        });
    }

    return async (req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

        const rawUrl = req.originalUrl || req.url || '/ocro';
        const qIdx = rawUrl.indexOf('?');
        const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const rawQuery = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

        // Opaque null-origin sandboxed iframe subresource path (/ocro/_s/<ticketId>/...)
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
            return serveWhitelistedOcroFile(req, res, scopedSubPath);
        }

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
            if (rawSubPath === '' &&
                req.sessionToken &&
                (req.headers['sec-fetch-dest'] === 'iframe' || /(?:^|[?&])frame=1(?:&|$)/.test(rawQuery))) {
                const ticketId = issueScopedFrameTicket(req.sessionToken);
                return res.redirect(302, `/ocro/_s/${ticketId}/${rawQuery}`);
            }

            return serveWhitelistedOcroFile(req, res, rawSubPath);
        });
    };
}
