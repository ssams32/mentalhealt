const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_MAX_IP_FAILURES = 20;
const DEFAULT_LOCK_MS = 5 * 60 * 1000;
const DEFAULT_FORGET_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 2000;

export function extractLoginAccountName(rawUsername) {
    const trimmed = String(rawUsername ?? '').trim();
    return trimmed.includes('@') ? trimmed.split('@')[0].trim() : trimmed;
}

export function normalizeLoginThrottleKey(rawUsername) {
    return extractLoginAccountName(rawUsername).toLowerCase();
}

export function createLoginThrottle(now = () => Date.now(), options = {}) {
    const maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
    const maxIpFailures = options.maxIpFailures ?? DEFAULT_MAX_IP_FAILURES;
    const lockMs = options.lockMs ?? DEFAULT_LOCK_MS;
    const forgetMs = options.forgetMs ?? DEFAULT_FORGET_MS;
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;

    const attempts = new Map();
    const ipAttempts = new Map();

    const entryOf = (map, key) => {
        if (!key) return undefined;
        const entry = map.get(key);
        if (entry && now() - entry.lastFailureAt > forgetMs) {
            map.delete(key);
            return undefined;
        }
        return entry;
    };

    const setBounded = (map, key, value) => {
        if (!key) return;
        if (map.has(key)) {
            map.delete(key);
        } else if (map.size >= maxEntries) {
            const currentNow = now();
            for (const [k, v] of map) {
                if (currentNow - v.lastFailureAt > forgetMs) {
                    map.delete(k);
                }
            }
            while (map.size >= maxEntries) {
                const oldestKey = map.keys().next().value;
                if (oldestKey === undefined) break;
                map.delete(oldestKey);
            }
        }
        map.set(key, value);
    };

    const waitMsFor = (map, key, threshold) => {
        const entry = entryOf(map, key);
        if (!entry || entry.failures < threshold) return 0;
        return Math.max(0, entry.lastFailureAt + lockMs - now());
    };

    const bump = (map, key, threshold) => {
        if (!key) return { failures: 0, locked: false };
        const entry = entryOf(map, key);
        const failures = !entry || entry.failures >= threshold ? 1 : entry.failures + 1;
        setBounded(map, key, { failures, lastFailureAt: now() });
        return { failures, locked: failures >= threshold };
    };

    return {
        lockedForMs(account, clientIp = null) {
            const accountKey = normalizeLoginThrottleKey(account);
            const ipKey = clientIp ? String(clientIp).trim().toLowerCase() : '';
            return Math.max(
                waitMsFor(attempts, accountKey, maxFailures),
                waitMsFor(ipAttempts, ipKey, maxIpFailures)
            );
        },
        recordFailure(account, clientIp = null) {
            const accountKey = normalizeLoginThrottleKey(account);
            const ipKey = clientIp ? String(clientIp).trim().toLowerCase() : '';
            const acct = bump(attempts, accountKey, maxFailures);
            const ip = bump(ipAttempts, ipKey, maxIpFailures);
            return {
                locked: acct.locked || ip.locked,
                remaining: Math.max(0, maxFailures - acct.failures),
                ipLocked: ip.locked,
            };
        },
        recordSuccess(account) {
            const accountKey = normalizeLoginThrottleKey(account);
            if (accountKey) attempts.delete(accountKey);
        },
        size() {
            return { accounts: attempts.size, ips: ipAttempts.size };
        },
    };
}
