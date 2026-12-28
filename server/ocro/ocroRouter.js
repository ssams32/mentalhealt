import fs from 'node:fs';
import path from 'node:path';
import { OCRO_DEFAULT_DIR, OCRO_RUNTIME_FILES } from './ocroFiles.js';

const MISSING_OCRO_DIR_MESSAGE =
    'OCRO 상담기록 정리기 파일이 준비되지 않았습니다. 로컬 개발 환경에서는 OCRO_DIR 환경변수에 OCRO 런타임 폴더 경로를 지정해 서버를 실행해 주세요.';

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
    requireAdmin,
    getOcroDir = () => process.env.OCRO_DIR || OCRO_DEFAULT_DIR,
} = {}) {
    if (typeof requireAdmin !== 'function') {
        throw new Error('createOcroMiddleware requires requireAdmin middleware');
    }

    return (req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');

        requireAdmin(req, res, () => {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                res.setHeader('Allow', 'GET, HEAD');
                return res.status(405).json({
                    error: {
                        code: 'METHOD_NOT_ALLOWED',
                        message: '허용되지 않는 요청 메서드입니다.',
                    },
                });
            }

            const rawUrl = req.originalUrl || req.url || '/ocro';
            const qIdx = rawUrl.indexOf('?');
            const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
            const rawQuery = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

            if (rawPathname === '/ocro') {
                return res.redirect(302, `/ocro/${rawQuery}`);
            }

            if (!rawPathname.startsWith('/ocro/')) {
                return res.status(404).type('text/plain; charset=utf-8').send('요청한 경로를 찾을 수 없습니다.');
            }

            const rawSubPath = rawPathname.slice('/ocro/'.length);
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
        });
    };
}
