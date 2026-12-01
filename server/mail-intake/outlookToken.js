const RENEW_BEFORE_EXPIRY_MS = 5 * 60 * 1000;

/**
 * App-only (client credentials) access token for IMAP on Microsoft 365. The tenant admin grants
 * the app IMAP.AccessAsApp and mailbox access once; no user login or stored refresh token is needed.
 * Errors carry code TOKEN_FAILED and never the client secret.
 */
export function createOutlookTokenProvider({ tenantId, clientId, clientSecret, fetch = globalThis.fetch, now = Date.now }) {
    let cached = null;
    return {
        async getToken() {
            if (cached && now() < cached.renewAt) return cached.token;
            const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    scope: 'https://outlook.office365.com/.default',
                    grant_type: 'client_credentials',
                }).toString(),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || !body.access_token) {
                throw Object.assign(new Error(`Microsoft token request failed (${res.status} ${body.error || ''})`.trim()), { code: 'TOKEN_FAILED' });
            }
            cached = { token: body.access_token, renewAt: now() + Number(body.expires_in || 0) * 1000 - RENEW_BEFORE_EXPIRY_MS };
            return cached.token;
        },
    };
}
