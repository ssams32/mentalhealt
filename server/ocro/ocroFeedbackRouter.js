import express from 'express';
import dns from 'node:dns';
import {
    classifyIpAddress,
    resolveSafeOutboundUrl,
    stripIpv6Brackets,
} from '../security/outboundUrlValidator.js';

export const OCRO_FEEDBACK_SCHEMA = 'OCRO_FEEDBACK_V1';
export const MAX_OCRO_FEEDBACK_LENGTH = 2000;
const MAX_REDIRECT_HOPS = 3;
const DEFAULT_TIMEOUT_MS = 10000;

function isLoopbackHost(hostname) {
    const bare = stripIpv6Brackets(hostname);
    if (bare === 'localhost') return true;
    const ipInfo = classifyIpAddress(bare);
    return Boolean(ipInfo.valid && ipInfo.reason === 'loopback');
}

export function validateOcroFeedbackUrl(rawUrl, { nodeEnv = process.env.NODE_ENV } = {}) {
    if (typeof rawUrl !== 'string') {
        return { ok: false, error: '접수상담 정리기 의견 수집 주소 형식이 올바르지 않습니다.' };
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return { ok: true, url: '' };
    }
    if (trimmed.length > 2048 || trimmed.includes('\\') || trimmed.includes('..')) {
        return { ok: false, error: '접수상담 정리기 의견 수집 주소 형식이 올바르지 않습니다.' };
    }

    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { ok: false, error: '접수상담 정리기 의견 수집 주소는 https://로 시작하는 전체 주소여야 합니다.' };
    }

    if (parsed.username || parsed.password) {
        return { ok: false, error: '접수상담 정리기 의견 수집 주소에 계정 정보를 포함할 수 없습니다.' };
    }

    const isProduction = nodeEnv === 'production';
    const loopback = isLoopbackHost(parsed.hostname);

    if (parsed.protocol !== 'https:' && !(loopback && !isProduction && parsed.protocol === 'http:')) {
        return { ok: false, error: '접수상담 정리기 의견 수집 주소는 https://로 시작해야 합니다.' };
    }

    if (isProduction && loopback) {
        return { ok: false, error: '운영 환경에서는 localhost 또는 루프백 수집 주소를 사용할 수 없습니다.' };
    }

    const bareHost = stripIpv6Brackets(parsed.hostname);
    const ipInfo = classifyIpAddress(bareHost);
    if (ipInfo.valid && ipInfo.blocked && !(loopback && !isProduction)) {
        return { ok: false, error: '접수상담 정리기 의견 수집 주소에 내부망 또는 예약된 IP 대역을 사용할 수 없습니다.' };
    }

    return {
        ok: true,
        url: `${parsed.origin}${parsed.pathname}${parsed.search}`,
    };
}

function sanitizeControlText(value, maxLen) {
    if (typeof value !== 'string') return '';
    return value
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

export function deriveOcroCenterCode(orgSettings, feedbackUrl = '') {
    if (typeof feedbackUrl === 'string' && feedbackUrl.trim()) {
        try {
            const parsed = new URL(feedbackUrl);
            const fromQuery = sanitizeControlText(
                parsed.searchParams.get('centerCode') || parsed.searchParams.get('center') || '',
                64,
            );
            if (fromQuery) return fromQuery;
        } catch {}
    }

    const candidates = [
        orgSettings?.orgShortName,
        orgSettings?.orgName,
        orgSettings?.region,
    ];
    for (const candidate of candidates) {
        const cleaned = sanitizeControlText(candidate, 64);
        if (cleaned) return cleaned;
    }
    return 'UNKNOWN_CENTER';
}

export function normalizeOcroFeedbackMessage(rawMessage) {
    if (typeof rawMessage !== 'string') {
        return { ok: false, code: 'INVALID_FEEDBACK_MESSAGE', message: '의견 내용을 입력해 주세요.' };
    }
    const normalized = rawMessage
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .trim();

    if (!normalized) {
        return { ok: false, code: 'EMPTY_FEEDBACK_MESSAGE', message: '의견 내용을 입력해 주세요.' };
    }
    if (normalized.length > MAX_OCRO_FEEDBACK_LENGTH) {
        return {
            ok: false,
            code: 'FEEDBACK_TOO_LONG',
            message: `의견은 ${MAX_OCRO_FEEDBACK_LENGTH.toLocaleString('ko-KR')}자 이내로 입력해 주세요.`,
        };
    }
    return { ok: true, value: normalized };
}

async function verifyOutboundHopUrl(targetUrl, { allowLoopback, lookup }) {
    const check = validateOcroFeedbackUrl(targetUrl, {
        nodeEnv: allowLoopback ? 'test' : 'production',
    });
    if (!check.ok || !check.url) {
        throw new Error(check.error || '유효하지 않은 수집 주소입니다.');
    }
    const parsed = new URL(check.url);
    await resolveSafeOutboundUrl(`${parsed.origin}${parsed.pathname}`, {
        mode: allowLoopback ? 'mock' : 'production',
        lookup,
        label: 'OCRO_FEEDBACK_URL',
    });
    return check.url;
}

export async function postFeedbackToCollector(
    targetUrl,
    payload,
    {
        fetchImpl = globalThis.fetch,
        lookup = dns.promises.lookup,
        nodeEnv = process.env.NODE_ENV,
        timeoutMs = DEFAULT_TIMEOUT_MS,
    } = {},
) {
    const initialParsed = new URL(targetUrl);
    const allowLoopback = nodeEnv !== 'production' && isLoopbackHost(initialParsed.hostname);

    let currentUrl = await verifyOutboundHopUrl(targetUrl, { allowLoopback, lookup });
    let currentMethod = 'POST';
    let currentBody = JSON.stringify(payload);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
            const headers = {
                Accept: 'application/json, text/plain;q=0.8, */*;q=0.5',
            };
            if (currentBody !== undefined) {
                headers['Content-Type'] = 'application/json; charset=utf-8';
            }

            const response = await fetchImpl(currentUrl, {
                method: currentMethod,
                headers,
                body: currentBody,
                redirect: 'manual',
                signal: controller.signal,
            });

            if ([301, 302, 303, 307, 308].includes(response.status)) {
                if (hop === MAX_REDIRECT_HOPS) {
                    return {
                        ok: false,
                        code: 'UPSTREAM_TOO_MANY_REDIRECTS',
                        message: '의견 수집 서버 리다이렉트 횟수를 초과했습니다.',
                    };
                }
                const location = response.headers.get('location');
                if (!location) {
                    return {
                        ok: false,
                        code: 'UPSTREAM_INVALID_REDIRECT',
                        message: '의견 수집 서버 응답이 올바르지 않습니다.',
                    };
                }
                const nextUrl = new URL(location, currentUrl).toString();
                currentUrl = await verifyOutboundHopUrl(nextUrl, { allowLoopback, lookup });
                if (response.status === 301 || response.status === 302 || response.status === 303) {
                    currentMethod = 'GET';
                    currentBody = undefined;
                }
                continue;
            }

            const textBody = await response.text().catch(() => '');
            let jsonBody = null;
            if (textBody.trim().startsWith('{')) {
                try {
                    jsonBody = JSON.parse(textBody);
                } catch {}
            }

            if (!response.ok) {
                return {
                    ok: false,
                    code: 'UPSTREAM_HTTP_ERROR',
                    message: '의견 수집 서버로 전송하지 못했습니다. 수집 주소와 배포 권한을 확인해 주세요.',
                };
            }

            if (jsonBody && (jsonBody.ok === false || jsonBody.success === false)) {
                const upstreamReason =
                    typeof jsonBody.error === 'string'
                        ? sanitizeControlText(jsonBody.error, 160)
                        : typeof jsonBody.message === 'string'
                          ? sanitizeControlText(jsonBody.message, 160)
                          : '';
                return {
                    ok: false,
                    code: 'UPSTREAM_COLLECTOR_REJECTED',
                    message: upstreamReason || '의견 수집 서버에서 요청 형식을 거부했습니다.',
                };
            }

            return { ok: true };
        }

        return {
            ok: false,
            code: 'UPSTREAM_TOO_MANY_REDIRECTS',
            message: '의견 수집 서버 리다이렉트 횟수를 초과했습니다.',
        };
    } catch (err) {
        if (err && err.name === 'AbortError') {
            return {
                ok: false,
                code: 'UPSTREAM_TIMEOUT',
                message: '의견 수집 서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.',
            };
        }
        return {
            ok: false,
            code: 'UPSTREAM_NETWORK_ERROR',
            message: '의견 수집 서버 연결에 실패했습니다. 수집 주소를 확인해 주세요.',
        };
    } finally {
        clearTimeout(timer);
    }
}

export function createOcroFeedbackRouter({
    requireAuth,
    getOrgSettings,
    fetchImpl,
    lookup,
    nodeEnv = process.env.NODE_ENV,
} = {}) {
    if (typeof requireAuth !== 'function') {
        throw new Error('createOcroFeedbackRouter requires requireAuth middleware');
    }
    if (typeof getOrgSettings !== 'function') {
        throw new Error('createOcroFeedbackRouter requires getOrgSettings function');
    }

    const router = express.Router();

    router.post('/', requireAuth, async (req, res) => {
        const settings = getOrgSettings() || {};
        const rawUrl = typeof settings.ocroFeedbackUrl === 'string' ? settings.ocroFeedbackUrl.trim() : '';
        if (!rawUrl) {
            return res.status(400).json({
                ok: false,
                error: {
                    code: 'FEEDBACK_URL_NOT_CONFIGURED',
                    message: '기관 설정에 의견 수집 주소가 등록되지 않았습니다.',
                },
            });
        }

        const urlCheck = validateOcroFeedbackUrl(rawUrl, { nodeEnv });
        if (!urlCheck.ok || !urlCheck.url) {
            return res.status(400).json({
                ok: false,
                error: {
                    code: 'INVALID_FEEDBACK_URL',
                    message: urlCheck.error || '등록된 의견 수집 주소 형식이 올바르지 않습니다.',
                },
            });
        }

        const msgCheck = normalizeOcroFeedbackMessage(req.body?.message);
        if (!msgCheck.ok) {
            return res.status(400).json({
                ok: false,
                error: {
                    code: msgCheck.code,
                    message: msgCheck.message,
                },
            });
        }

        const rawVersion = typeof req.body?.appVersion === 'string' ? req.body.appVersion.trim() : '';
        const appVersion = /^\d+\.\d+\.\d+$/.test(rawVersion) ? rawVersion : '';
        const rawRole = typeof req.auth?.role === 'string' ? req.auth.role : 'user';
        const authorRole = ['admin', 'manager', 'user'].includes(rawRole) ? rawRole : 'user';

        const centerCode = deriveOcroCenterCode(settings, urlCheck.url);
        const centerName = sanitizeControlText(settings.orgName || settings.orgShortName || '', 120);

        const outboundPayload = {
            schema: OCRO_FEEDBACK_SCHEMA,
            centerCode,
            centerName,
            submittedAt: new Date().toISOString(),
            appVersion,
            authorRole,
            message: msgCheck.value,
        };

        const delivered = await postFeedbackToCollector(urlCheck.url, outboundPayload, {
            fetchImpl,
            lookup,
            nodeEnv,
        });

        if (!delivered.ok) {
            return res.status(502).json({
                ok: false,
                error: {
                    code: delivered.code,
                    message: delivered.message,
                },
            });
        }

        return res.status(200).json({
            ok: true,
            centerCode,
        });
    });

    return router;
}
