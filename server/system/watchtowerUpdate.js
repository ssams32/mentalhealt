import { createAsyncRouter } from '../http/asyncRouter.js';

export const DEFAULT_WATCHTOWER_API_URL = 'http://watchtower:8080';
export const DEFAULT_WATCHTOWER_TIMEOUT_MS = 15000;

export const WATCHTOWER_UPDATE_CODES = Object.freeze({
    READY: 'READY',
    WATCHTOWER_TOKEN_MISSING: 'WATCHTOWER_TOKEN_MISSING',
    INVALID_WATCHTOWER_URL: 'INVALID_WATCHTOWER_URL',
    UPDATE_ALREADY_IN_PROGRESS: 'UPDATE_ALREADY_IN_PROGRESS',
    UPDATE_TRIGGERED: 'UPDATE_TRIGGERED',
    WATCHTOWER_AUTH_FAILED: 'WATCHTOWER_AUTH_FAILED',
    WATCHTOWER_BUSY: 'WATCHTOWER_BUSY',
    WATCHTOWER_HTTP_ERROR: 'WATCHTOWER_HTTP_ERROR',
    WATCHTOWER_TIMEOUT: 'WATCHTOWER_TIMEOUT',
    WATCHTOWER_UNREACHABLE: 'WATCHTOWER_UNREACHABLE',
});

export function isPlaceholderWatchtowerToken(value) {
    if (typeof value !== 'string') return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    const lower = trimmed.toLowerCase();
    if (lower === 'changeme' || lower === 'change_me' || lower === 'your-token') return true;
    if (trimmed.startsWith('여기에_') || trimmed.startsWith('생성한_')) return true;
    if (/^<[^>]+>$/.test(trimmed)) return true;
    return false;
}

function readWatchtowerToken(env) {
    const raw = typeof env?.WATCHTOWER_API_TOKEN === 'string' ? env.WATCHTOWER_API_TOKEN.trim() : '';
    return isPlaceholderWatchtowerToken(raw) ? '' : raw;
}

function resolveTimeoutMs(explicitTimeoutMs, env) {
    if (typeof explicitTimeoutMs === 'number' && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0) {
        return Math.min(Math.max(Math.floor(explicitTimeoutMs), 50), 120000);
    }
    const rawEnv = typeof env?.WATCHTOWER_API_TIMEOUT_MS === 'string' ? Number(env.WATCHTOWER_API_TIMEOUT_MS.trim()) : NaN;
    if (Number.isFinite(rawEnv) && rawEnv > 0) {
        return Math.min(Math.max(Math.floor(rawEnv), 100), 120000);
    }
    return DEFAULT_WATCHTOWER_TIMEOUT_MS;
}

export function resolveWatchtowerConfig(env = process.env) {
    const rawUrl = typeof env?.WATCHTOWER_API_URL === 'string' ? env.WATCHTOWER_API_URL.trim() : '';
    const candidateUrl = rawUrl || DEFAULT_WATCHTOWER_API_URL;
    const hasToken = Boolean(readWatchtowerToken(env));

    let parsed;
    try {
        parsed = new URL(candidateUrl);
    } catch {
        return {
            configured: false,
            hasToken,
            urlValid: false,
            apiUrl: '',
            urlError: 'WATCHTOWER_API_URL 환경변수 형식이 올바르지 않습니다. (예: http://watchtower:8080)',
        };
    }

    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const hasEmbeddedCredentials = Boolean(parsed.username || parsed.password);
    if (!isHttp || !parsed.hostname || hasEmbeddedCredentials) {
        return {
            configured: false,
            hasToken,
            urlValid: false,
            apiUrl: '',
            urlError: 'WATCHTOWER_API_URL은 인증 정보가 포함되지 않은 http:// 또는 https:// 주소여야 합니다.',
        };
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const apiUrl = `${parsed.origin}${cleanPath}`;

    return {
        configured: hasToken,
        hasToken,
        urlValid: true,
        apiUrl,
        urlError: '',
    };
}

export function createWatchtowerUpdateRouter({
    requireAdmin,
    env = process.env,
    fetchImpl = globalThis.fetch,
    timeoutMs,
} = {}) {
    if (typeof requireAdmin !== 'function') {
        throw new Error('[WATCHTOWER_UPDATE] createWatchtowerUpdateRouter requires requireAdmin middleware');
    }
    if (typeof fetchImpl !== 'function') {
        throw new Error('[WATCHTOWER_UPDATE] createWatchtowerUpdateRouter requires fetchImpl');
    }

    const router = createAsyncRouter();
    let inProgress = false;

    const getEnv = () => (typeof env === 'function' ? env() : env);

    router.get('/', requireAdmin, (req, res) => {
        const config = resolveWatchtowerConfig(getEnv());
        if (!config.hasToken) {
            return res.json({
                success: true,
                configured: false,
                apiUrl: config.apiUrl || DEFAULT_WATCHTOWER_API_URL,
                inProgress,
                code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_TOKEN_MISSING,
                message: 'NAS 설정이 필요합니다. NAS의 .env와 docker-compose.yml에 Watchtower 수동 업데이트 설정을 추가해 주세요.',
            });
        }
        if (!config.urlValid) {
            return res.json({
                success: true,
                configured: false,
                apiUrl: '',
                inProgress,
                code: WATCHTOWER_UPDATE_CODES.INVALID_WATCHTOWER_URL,
                message: config.urlError,
            });
        }
        return res.json({
            success: true,
            configured: true,
            apiUrl: config.apiUrl,
            inProgress,
            code: WATCHTOWER_UPDATE_CODES.READY,
            message: '수동 업데이트를 실행할 수 있습니다.',
        });
    });

    router.post('/', requireAdmin, async (req, res) => {
        const currentEnv = getEnv();
        const config = resolveWatchtowerConfig(currentEnv);
        const token = readWatchtowerToken(currentEnv);

        if (!config.hasToken || !token) {
            return res.status(503).json({
                success: false,
                configured: false,
                code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_TOKEN_MISSING,
                error: 'NAS 설정이 필요합니다. NAS의 .env와 docker-compose.yml에 Watchtower 수동 업데이트 토큰(WATCHTOWER_API_TOKEN)을 설정한 뒤 컨테이너를 다시 켜 주세요.',
            });
        }

        if (!config.urlValid) {
            return res.status(503).json({
                success: false,
                configured: false,
                code: WATCHTOWER_UPDATE_CODES.INVALID_WATCHTOWER_URL,
                error: config.urlError,
            });
        }

        if (inProgress) {
            return res.status(409).json({
                success: false,
                configured: true,
                code: WATCHTOWER_UPDATE_CODES.UPDATE_ALREADY_IN_PROGRESS,
                error: '이미 업데이트 확인·적용 요청이 진행 중입니다. 잠시만 기다려 주세요.',
            });
        }

        inProgress = true;
        const effectiveTimeoutMs = resolveTimeoutMs(timeoutMs, currentEnv);
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, effectiveTimeoutMs);

        try {
            let upstreamResponse;
            try {
                upstreamResponse = await fetchImpl(`${config.apiUrl}/v1/update`, {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                    signal: controller.signal,
                });
            } catch (fetchErr) {
                if (timedOut) {
                    const secondsLabel = Math.max(1, Math.round(effectiveTimeoutMs / 1000));
                    return res.status(504).json({
                        success: false,
                        configured: true,
                        code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_TIMEOUT,
                        error: `Watchtower 응답 대기 시간(${secondsLabel}초)을 초과했습니다. 새 이미지를 내려받는 중이거나 Watchtower 컨테이너가 응답하지 않는 상태일 수 있습니다.`,
                    });
                }
                console.error('[WATCHTOWER_UPDATE] connection error:', fetchErr && fetchErr.code ? fetchErr.code : 'FETCH_FAILED');
                return res.status(502).json({
                    success: false,
                    configured: true,
                    code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_UNREACHABLE,
                    error: 'Watchtower 서버에 연결하지 못했습니다. watchtower 컨테이너가 실행 중이고 같은 Docker 네트워크에 있는지 확인해 주세요.',
                });
            }

            await upstreamResponse.text().catch(() => '');

            if (upstreamResponse.ok) {
                return res.json({
                    success: true,
                    configured: true,
                    code: WATCHTOWER_UPDATE_CODES.UPDATE_TRIGGERED,
                    requestedAt: new Date().toISOString(),
                    message: 'Watchtower에 업데이트 확인·적용 요청을 전달했습니다. 새 이미지가 있으면 잠시 끊겼다 다시 연결됩니다.',
                });
            }

            if (upstreamResponse.status === 401 || upstreamResponse.status === 403) {
                return res.status(502).json({
                    success: false,
                    configured: true,
                    code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_AUTH_FAILED,
                    upstreamStatus: upstreamResponse.status,
                    error: `Watchtower 인증에 실패했습니다(HTTP ${upstreamResponse.status}). 앱 서비스와 watchtower 서비스의 WATCHTOWER_API_TOKEN 값이 일치하는지 확인해 주세요.`,
                });
            }

            if (upstreamResponse.status === 429) {
                return res.status(429).json({
                    success: false,
                    configured: true,
                    code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_BUSY,
                    upstreamStatus: 429,
                    error: 'Watchtower가 이미 다른 업데이트를 확인·적용하고 있습니다(HTTP 429). 잠시 후 다시 확인해 주세요.',
                });
            }

            return res.status(502).json({
                success: false,
                configured: true,
                code: WATCHTOWER_UPDATE_CODES.WATCHTOWER_HTTP_ERROR,
                upstreamStatus: upstreamResponse.status,
                error: `Watchtower가 오류 응답을 반환했습니다(HTTP ${upstreamResponse.status}). Watchtower에 --http-api-update 옵션이 켜져 있는지 확인해 주세요.`,
            });
        } finally {
            clearTimeout(timer);
            inProgress = false;
        }
    });

    return router;
}
