import { safeLocalStorage, safeSessionStorage } from './safeLocalStorage';

const LEDGER_CACHE_KEYS = ['referrals', 'unregisteredCandidates', 'suicideAttempterReferrals', 'logs', 'users'];
const CASE_ANALYSIS_DRAFT_KEY = 'caseAnalysis.savedResults';
const BUDGET_LOCAL_KEYS = [
    'budget_transactions',
    'budget_plans',
    'budget_hierarchy',
    'budget_hierarchy_backup',
    'budget_selected_year',
    'budget_presets',
    'budget_hidden_items',
];
const MSE_LOCAL_KEYS = [
    'mse.fontsize',
    'mse.productivity.v1',
    'mse.workspace.v1',
];
export const OCRO_AUTH_CHANNEL_NAME = 'imhc_ocro_auth_channel';
export const OCRO_AUTH_DESTROY_STORAGE_KEY = 'ocro_auth_destroy_ts';

const SESSION_KEYS = [
    'currentUser',
    'pending_sa_registration',
    'seenPendingReferralIds',
    'seenSuicideMailCandidateIds',
    'pwChangeRecommended',
    'imhc_pw_change_recommended',
];

const standaloneOcroTabs = new Set<Window>();

export function registerStandaloneOcroTab(win: Window | null | undefined): void {
    if (win) {
        standaloneOcroTabs.add(win);
    }
}

export function broadcastOcroLogoutDestroy(): void {
    try {
        if (typeof BroadcastChannel === 'function') {
            const bc = new BroadcastChannel(OCRO_AUTH_CHANNEL_NAME);
            bc.postMessage({ type: 'OCRO_AUTH_DESTROY', ts: Date.now() });
            bc.close();
        }
    } catch {}

    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            window.localStorage.setItem(OCRO_AUTH_DESTROY_STORAGE_KEY, String(Date.now()));
            window.localStorage.removeItem(OCRO_AUTH_DESTROY_STORAGE_KEY);
        } catch {}
    }

    for (const tabWin of Array.from(standaloneOcroTabs)) {
        try {
            if (!tabWin.closed) {
                try {
                    tabWin.postMessage({ type: 'OCRO_AUTH_DESTROY' }, '*');
                } catch {}
                try {
                    if (tabWin.document?.documentElement) {
                        tabWin.document.documentElement.innerHTML = '';
                    }
                } catch {}
                try {
                    tabWin.location?.replace('about:blank');
                } catch {}
                try {
                    tabWin.close?.();
                } catch {}
            }
        } catch {}
    }
    standaloneOcroTabs.clear();
}

function removeKeysByPrefix(storage: Storage | undefined, prefixes: string[]): void {
    try {
        if (!storage) return;
        const matched: string[] = [];
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (key && prefixes.some(prefix => key.startsWith(prefix))) {
                matched.push(key);
            }
        }
        matched.forEach(k => storage.removeItem(k));
    } catch {
    }
}

export function removeLedgerCacheLeftByOlderVersions(): void {
    LEDGER_CACHE_KEYS.forEach(safeLocalStorage.removeItem);
}

export function clearOcroBrowserStorage(): void {
    broadcastOcroLogoutDestroy();
    if (typeof window !== 'undefined') {
        removeKeysByPrefix(window.localStorage, ['ocro.', 'ocro_', 'ocro-']);
        removeKeysByPrefix(window.sessionStorage, ['ocro.', 'ocro_', 'ocro-']);
    }
}

export function clearBrowserStoredClientData(): void {
    removeLedgerCacheLeftByOlderVersions();
    safeLocalStorage.removeItem(CASE_ANALYSIS_DRAFT_KEY);
    BUDGET_LOCAL_KEYS.forEach(safeLocalStorage.removeItem);
    MSE_LOCAL_KEYS.forEach(safeLocalStorage.removeItem);
    SESSION_KEYS.forEach(safeSessionStorage.removeItem);
    if (typeof window !== 'undefined') {
        removeKeysByPrefix(window.localStorage, ['budget_', 'mse.', 'mse_', 'ocro.', 'ocro_', 'ocro-']);
        removeKeysByPrefix(window.sessionStorage, ['budget_', 'mse.', 'mse_', 'ocro.', 'ocro_', 'ocro-']);
    }
}
