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
const SESSION_KEYS = ['currentUser', 'pending_sa_registration', 'seenPendingReferralIds', 'imhc_pw_change_recommended'];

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
