const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60 * 1000;
const FORGET_MS = 15 * 60 * 1000;

/**
 * Per-account failed-login counter kept in memory. After MAX_FAILURES consecutive failures the
 * account is refused for LOCK_MS; a successful login or FORGET_MS without attempts clears it.
 */
export function createLoginThrottle(now = () => Date.now()) {
    const attempts = new Map();

    const entryOf = (account) => {
        const entry = attempts.get(account);
        if (entry && now() - entry.lastFailureAt > FORGET_MS) {
            attempts.delete(account);
            return undefined;
        }
        return entry;
    };

    return {
        lockedForMs(account) {
            const entry = entryOf(account);
            if (!entry || entry.failures < MAX_FAILURES) return 0;
            return Math.max(0, entry.lastFailureAt + LOCK_MS - now());
        },
        recordFailure(account) {
            const entry = entryOf(account);
            const failures = !entry || entry.failures >= MAX_FAILURES ? 1 : entry.failures + 1;
            attempts.set(account, { failures, lastFailureAt: now() });
            return { locked: failures >= MAX_FAILURES, remaining: MAX_FAILURES - failures };
        },
        recordSuccess(account) {
            attempts.delete(account);
        },
    };
}
