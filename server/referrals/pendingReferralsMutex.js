const PENDING_STORE_KEY = 'PendingReferrals';
const queuesByOwner = new WeakMap();
let defaultTail = Promise.resolve();

function getHolder(owner) {
    if (owner && (typeof owner === 'function' || typeof owner === 'object')) {
        if (!queuesByOwner.has(owner)) {
            queuesByOwner.set(owner, { tail: Promise.resolve() });
        }
        return queuesByOwner.get(owner);
    }
    return null;
}

export async function withPendingReferralsLock(owner, task) {
    const holder = getHolder(owner);
    const previous = holder ? holder.tail : defaultTail;
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const nextTail = previous.then(() => gate, () => gate);
    if (holder) {
        holder.tail = nextTail;
    } else {
        defaultTail = nextTail;
    }

    await previous.catch(() => {});
    try {
        return await task();
    } finally {
        release();
    }
}

export async function mutatePendingReferrals({ getData, persistData }, mutator) {
    return withPendingReferralsLock(persistData || getData, async () => {
        const raw = getData(PENDING_STORE_KEY, []);
        const current = Array.isArray(raw)
            ? raw.map((item) => (item && typeof item === 'object' ? { ...item } : item))
            : [];
        const outcome = await mutator(current);
        if (outcome && typeof outcome === 'object' && Object.prototype.hasOwnProperty.call(outcome, 'nextList')) {
            if (outcome.persist !== false) {
                await persistData(PENDING_STORE_KEY, outcome.nextList);
            }
            return outcome.result;
        }
        if (Array.isArray(outcome)) {
            await persistData(PENDING_STORE_KEY, outcome);
            return outcome;
        }
        return outcome;
    });
}
