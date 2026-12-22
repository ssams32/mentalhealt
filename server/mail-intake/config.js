import { maskEmailAccount } from './credentialsStore.js';

export const PROVIDERS = {
    gmail: {
        label: 'Gmail',
        host: 'imap.gmail.com',
        port: 993,
        env: ['GMAIL_IMAP_USER', 'GMAIL_APP_PASSWORD'],
        accountEnv: 'GMAIL_IMAP_USER',
    },
    outlook: {
        label: 'Outlook (Microsoft 365)',
        host: 'outlook.office365.com',
        port: 993,
        env: ['OUTLOOK_TENANT_ID', 'OUTLOOK_CLIENT_ID', 'OUTLOOK_CLIENT_SECRET', 'OUTLOOK_MAILBOX'],
        accountEnv: 'OUTLOOK_MAILBOX',
    },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS);
export const DEFAULT_FOLDER = '의뢰서';
export const CYCLE_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Resolves mail account credentials. Environment variables always take precedence; for Gmail only,
 * falls back to encrypted UI-entered credentials when env vars are absent.
 * `values` must only ever reach the IMAP client or the token request; never put it in a response.
 */
export function loadProviderCredentials(env = process.env, { credentialsStore = null, gmailCredentials = null } = {}) {
    return Object.fromEntries(PROVIDER_IDS.map(id => {
        const { env: names, accountEnv } = PROVIDERS[id];
        const values = Object.fromEntries(names.map(name => [name, env[name]?.trim() || '']));
        const missing = names.filter(name => !values[name]);
        if (missing.length === 0) {
            return [id, { configured: true, missing: [], account: values[accountEnv], source: 'env', values }];
        }
        if (id === 'gmail') {
            const stored = gmailCredentials ?? credentialsStore?.load() ?? null;
            if (stored?.user && stored?.appPassword) {
                return [id, {
                    configured: true,
                    missing: [],
                    account: maskEmailAccount(stored.user),
                    source: 'ui',
                    values: { GMAIL_IMAP_USER: stored.user, GMAIL_APP_PASSWORD: stored.appPassword },
                }];
            }
        }
        return [id, { configured: false, missing, account: values[accountEnv], source: null, values }];
    }));
}
