const RENEW_BEFORE_EXPIRY_MS = 5 * 60 * 1000;
export const DEFAULT_OUTLOOK_TOKEN_TIMEOUT_MS = 15 * 1000;

export function createOutlookTokenProvider({
    tenantId,
    clientId,
    clientSecret,
    fetch = globalThis.fetch,
    now = Date.now,
    timeoutMs = DEFAULT_OUTLOOK_TOKEN_TIMEOUT_MS,
}) {
    let cached = null;
    return {
        async getToken() {
            if (cached && now() < cached.renewAt) return cached.token;
            const controller = new AbortController();
            let timer;
            const timeoutPromise = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    reject(Object.assign(new Error(`Microsoft token request timed out after ${timeoutMs}ms`), { code: 'TOKEN_FAILED' }));
                }, timeoutMs);
            });
            let res;
            let body;
            try {
                res = await Promise.race([
                    fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: new URLSearchParams({
                            client_id: clientId,
                            client_secret: clientSecret,
                            scope: 'https://outlook.office365.com/.default',
                            grant_type: 'client_credentials',
                        }).toString(),
                        signal: controller.signal,
                    }),
                    timeoutPromise,
                ]);
                body = await Promise.race([res.json().catch(() => ({})), timeoutPromise]);
            } catch (err) {
                if (err?.code === 'TOKEN_FAILED') throw err;
                if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
                    throw Object.assign(new Error(`Microsoft token request timed out after ${timeoutMs}ms`), { code: 'TOKEN_FAILED' });
                }
                throw Object.assign(new Error('Microsoft token request failed'), { code: err?.code || 'TOKEN_FAILED' });
            } finally {
                clearTimeout(timer);
            }
            if (!res.ok || !body.access_token) {
                throw Object.assign(new Error(`Microsoft token request failed (${res.status} ${body.error || ''})`.trim()), { code: 'TOKEN_FAILED' });
            }
            cached = { token: body.access_token, renewAt: now() + Number(body.expires_in || 0) * 1000 - RENEW_BEFORE_EXPIRY_MS };
            return cached.token;
        },
    };
}
