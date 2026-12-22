export const DEFAULT_REFERRAL_ERROR_RETRY_DELAYS_MS = [800, 1600, 3200] as const;
export const DEFAULT_REFERRAL_EMPTY_RETRY_DELAYS_MS = [600] as const;
export const DEFAULT_REFERRAL_EXISTING_EMPTY_RETRY_DELAYS_MS = [600, 1500] as const;

export type ReferralLoadGuardStatus =
    | 'updated'
    | 'empty'
    | 'preserved_existing_on_empty'
    | 'preserved_existing_on_error'
    | 'failed_empty'
    | 'cancelled';

export interface ReferralLoadDecision<T> {
    status: 'updated' | 'empty' | 'preserved_existing_on_empty' | 'invalid';
    referrals: T[];
    preservedExisting: boolean;
    isOfflineFallback: boolean;
}

export interface ReferralLoadRetryInfo {
    reason: 'empty' | 'invalid' | 'error';
    attempt: number;
    delayMs: number;
    error?: unknown;
}

export interface LoadReferralsWithGuardOptions<T> {
    fetchReferrals: () => Promise<T[] | null | undefined>;
    getExistingReferrals: () => readonly T[];
    retryDelaysMs?: readonly number[];
    emptyRetryDelaysMs?: readonly number[];
    retryOnEmpty?: boolean;
    isCancelled?: () => boolean;
    waitFn?: (ms: number) => Promise<void>;
    onError?: (error: unknown, attempt: number) => void;
    onRetry?: (info: ReferralLoadRetryInfo) => void;
}

export interface LoadReferralsWithGuardResult<T> {
    status: ReferralLoadGuardStatus;
    referrals: T[];
    preservedExisting: boolean;
    isOfflineFallback: boolean;
    attempts: number;
    error?: unknown;
}

const defaultWait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

export function isNonRetryableReferralError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const status = (error as { status?: unknown }).status;
    return status === 401 || status === 403;
}

export function resolveReferralLoadDecision<T>(
    existingReferrals: readonly T[],
    incoming: unknown,
): ReferralLoadDecision<T> {
    const safeExisting = Array.isArray(existingReferrals) ? [...existingReferrals] : [];

    if (!Array.isArray(incoming)) {
        return {
            status: 'invalid',
            referrals: safeExisting,
            preservedExisting: safeExisting.length > 0,
            isOfflineFallback: safeExisting.length === 0,
        };
    }

    if (incoming.length === 0) {
        if (safeExisting.length > 0) {
            return {
                status: 'preserved_existing_on_empty',
                referrals: safeExisting,
                preservedExisting: true,
                isOfflineFallback: false,
            };
        }
        return {
            status: 'empty',
            referrals: [],
            preservedExisting: false,
            isOfflineFallback: false,
        };
    }

    return {
        status: 'updated',
        referrals: incoming as T[],
        preservedExisting: false,
        isOfflineFallback: false,
    };
}

export async function loadReferralsWithGuard<T>(
    options: LoadReferralsWithGuardOptions<T>,
): Promise<LoadReferralsWithGuardResult<T>> {
    const {
        fetchReferrals,
        getExistingReferrals,
        retryDelaysMs,
        emptyRetryDelaysMs,
        retryOnEmpty = true,
        isCancelled,
        waitFn = defaultWait,
        onError,
        onRetry,
    } = options;

    const errorDelays = retryDelaysMs ?? DEFAULT_REFERRAL_ERROR_RETRY_DELAYS_MS;
    const readExisting = (): T[] => {
        const list = getExistingReferrals();
        return Array.isArray(list) ? [...list] : [];
    };

    let attempts = 0;
    let errorRetriesUsed = 0;
    let emptyRetriesUsed = 0;

    while (true) {
        if (isCancelled?.()) {
            const existing = readExisting();
            return {
                status: 'cancelled',
                referrals: existing,
                preservedExisting: existing.length > 0,
                isOfflineFallback: false,
                attempts,
            };
        }

        attempts += 1;

        try {
            const loaded = await fetchReferrals();

            if (isCancelled?.()) {
                const existing = readExisting();
                return {
                    status: 'cancelled',
                    referrals: existing,
                    preservedExisting: existing.length > 0,
                    isOfflineFallback: false,
                    attempts,
                };
            }

            if (Array.isArray(loaded) && loaded.length > 0) {
                return {
                    status: 'updated',
                    referrals: loaded,
                    preservedExisting: false,
                    isOfflineFallback: false,
                    attempts,
                };
            }

            if (Array.isArray(loaded) && loaded.length === 0) {
                const existingNow = readExisting();
                const effectiveEmptyDelays =
                    emptyRetryDelaysMs !== undefined
                        ? emptyRetryDelaysMs
                        : existingNow.length > 0
                            ? (retryDelaysMs ?? DEFAULT_REFERRAL_EXISTING_EMPTY_RETRY_DELAYS_MS)
                            : DEFAULT_REFERRAL_EMPTY_RETRY_DELAYS_MS;

                if (retryOnEmpty && emptyRetriesUsed < effectiveEmptyDelays.length) {
                    const delayMs = effectiveEmptyDelays[emptyRetriesUsed];
                    emptyRetriesUsed += 1;
                    onRetry?.({ reason: 'empty', attempt: attempts, delayMs });
                    await waitFn(delayMs);
                    continue;
                }

                const decision = resolveReferralLoadDecision(readExisting(), loaded);
                return {
                    status: decision.status === 'invalid' ? 'failed_empty' : decision.status,
                    referrals: decision.referrals,
                    preservedExisting: decision.preservedExisting,
                    isOfflineFallback: decision.isOfflineFallback,
                    attempts,
                };
            }

            if (errorRetriesUsed < errorDelays.length) {
                const delayMs = errorDelays[errorRetriesUsed];
                errorRetriesUsed += 1;
                onRetry?.({ reason: 'invalid', attempt: attempts, delayMs });
                await waitFn(delayMs);
                continue;
            }

            const existing = readExisting();
            return {
                status: existing.length > 0 ? 'preserved_existing_on_error' : 'failed_empty',
                referrals: existing,
                preservedExisting: existing.length > 0,
                isOfflineFallback: existing.length === 0,
                attempts,
            };
        } catch (err) {
            onError?.(err, attempts);

            if (isCancelled?.()) {
                const existing = readExisting();
                return {
                    status: 'cancelled',
                    referrals: existing,
                    preservedExisting: existing.length > 0,
                    isOfflineFallback: false,
                    attempts,
                    error: err,
                };
            }

            if (!isNonRetryableReferralError(err) && errorRetriesUsed < errorDelays.length) {
                const delayMs = errorDelays[errorRetriesUsed];
                errorRetriesUsed += 1;
                onRetry?.({ reason: 'error', attempt: attempts, delayMs, error: err });
                await waitFn(delayMs);
                continue;
            }

            const existing = readExisting();
            return {
                status: existing.length > 0 ? 'preserved_existing_on_error' : 'failed_empty',
                referrals: existing,
                preservedExisting: existing.length > 0,
                isOfflineFallback: existing.length === 0,
                attempts,
                error: err,
            };
        }
    }
}
