import type { BudgetTransaction } from '../../types';
import type { BudgetDocType } from '../../services/orgConfig';
import { mergeTransactionsByYear } from './budgetImport';
import { getTransactionYear, isValidYear } from './budgetYear';
import {
    type BudgetPlanWithManual,
    countTotalBudgetRecords,
    formatBudgetSaveError,
} from './budgetTransactions';

export function replaceYearTransactionsInCache(
    cached: BudgetTransaction[],
    targetYear: number,
    yearTransactions: BudgetTransaction[],
): BudgetTransaction[] {
    const others = cached.filter(t => getTransactionYear(t) !== targetYear);
    return [...others, ...yearTransactions];
}

export function computeUnloadedTransactionYears(
    serverYears: Iterable<number> | null | undefined,
    loadedYears: ReadonlySet<number>,
): number[] {
    if (!serverYears) return [];
    const unloaded = new Set<number>();
    for (const raw of serverYears) {
        const y = Number(raw);
        if (isValidYear(y) && !loadedYears.has(y)) {
            unloaded.add(y);
        }
    }
    return Array.from(unloaded).sort((a, b) => b - a);
}

export function computeUnloadedTransactionCount(
    countsByYear: Record<string, number> | null | undefined,
    loadedYears: ReadonlySet<number>,
): number {
    if (!countsByYear || typeof countsByYear !== 'object') return 0;
    let total = 0;
    for (const [rawYear, rawCount] of Object.entries(countsByYear)) {
        const y = Number(rawYear);
        const count = Number(rawCount);
        if (isValidYear(y) && !loadedYears.has(y) && Number.isFinite(count) && count > 0) {
            total += Math.floor(count);
        }
    }
    return total;
}

export function summarizeTransactionCountsByYear(
    transactions: BudgetTransaction[],
): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const tx of transactions) {
        const y = String(getTransactionYear(tx));
        counts[y] = (counts[y] || 0) + 1;
    }
    return counts;
}

export interface YearLoadResult {
    ok: boolean;
    fromCache: boolean;
    transactions: BudgetTransaction[];
    yearTransactions: BudgetTransaction[];
    loadedYears: Set<number>;
}

export interface BudgetYearCacheController {
    getTransactions: () => BudgetTransaction[];
    getLoadedYears: () => Set<number>;
    isYearLoaded: (year: number) => boolean;
    loadYear: (year: number) => Promise<YearLoadResult>;
    replaceLocalTransactions: (nextTransactions: BudgetTransaction[], markYears?: Iterable<number>) => Set<number>;
    replaceWithAllServerTransactions: (allTransactions: BudgetTransaction[], extraLoadedYears?: Iterable<number>) => Set<number>;
}

export function createBudgetYearCache(params: {
    fetchYearTransactions: (year: number) => Promise<BudgetTransaction[] | null>;
    onCacheChange?: (nextTransactions: BudgetTransaction[], nextLoadedYears: Set<number>) => void;
    initialTransactions?: BudgetTransaction[];
    initialLoadedYears?: Iterable<number>;
}): BudgetYearCacheController {
    let transactions: BudgetTransaction[] = [...(params.initialTransactions || [])];
    let loadedYears = new Set<number>(params.initialLoadedYears || []);
    const inFlight = new Map<number, Promise<YearLoadResult>>();

    const notify = () => {
        params.onCacheChange?.(transactions, new Set(loadedYears));
    };

    const getYearSlice = (year: number) => transactions.filter(t => getTransactionYear(t) === year);

    const loadYear = async (year: number): Promise<YearLoadResult> => {
        if (loadedYears.has(year)) {
            return {
                ok: true,
                fromCache: true,
                transactions,
                yearTransactions: getYearSlice(year),
                loadedYears: new Set(loadedYears),
            };
        }

        const existingPromise = inFlight.get(year);
        if (existingPromise) {
            return existingPromise;
        }

        const requestPromise = (async (): Promise<YearLoadResult> => {
            try {
                const fetched = await params.fetchYearTransactions(year);
                if (!Array.isArray(fetched)) {
                    return {
                        ok: false,
                        fromCache: false,
                        transactions,
                        yearTransactions: getYearSlice(year),
                        loadedYears: new Set(loadedYears),
                    };
                }
                const matchingOnly = fetched.filter(t => getTransactionYear(t) === year);
                transactions = replaceYearTransactionsInCache(transactions, year, matchingOnly);
                loadedYears = new Set(loadedYears);
                loadedYears.add(year);
                notify();
                return {
                    ok: true,
                    fromCache: false,
                    transactions,
                    yearTransactions: matchingOnly,
                    loadedYears: new Set(loadedYears),
                };
            } catch {
                return {
                    ok: false,
                    fromCache: false,
                    transactions,
                    yearTransactions: getYearSlice(year),
                    loadedYears: new Set(loadedYears),
                };
            } finally {
                inFlight.delete(year);
            }
        })();

        inFlight.set(year, requestPromise);
        return requestPromise;
    };

    const replaceLocalTransactions = (
        nextTransactions: BudgetTransaction[],
        markYears?: Iterable<number>,
    ): Set<number> => {
        transactions = [...nextTransactions];
        if (markYears) {
            const nextSet = new Set(loadedYears);
            for (const y of markYears) {
                if (isValidYear(y)) nextSet.add(Number(y));
            }
            loadedYears = nextSet;
        }
        notify();
        return new Set(loadedYears);
    };

    const replaceWithAllServerTransactions = (
        allTransactions: BudgetTransaction[],
        extraLoadedYears?: Iterable<number>,
    ): Set<number> => {
        transactions = [...allTransactions];
        const nextSet = new Set(loadedYears);
        for (const tx of allTransactions) {
            nextSet.add(getTransactionYear(tx));
        }
        if (extraLoadedYears) {
            for (const y of extraLoadedYears) {
                if (isValidYear(y)) nextSet.add(Number(y));
            }
        }
        loadedYears = nextSet;
        notify();
        return new Set(loadedYears);
    };

    return {
        getTransactions: () => transactions,
        getLoadedYears: () => new Set(loadedYears),
        isYearLoaded: (year: number) => loadedYears.has(year),
        loadYear,
        replaceLocalTransactions,
        replaceWithAllServerTransactions,
    };
}

export type UploadTransactionsWithMergeResult =
    | {
        ok: true;
        transactions: BudgetTransaction[];
        uploadDate: string;
        replacedYears: number[];
        keptCount: number;
        mergedWithServer: boolean;
        message?: string;
    }
    | {
        ok: false;
        transactions: BudgetTransaction[];
        uploadDate: string | null;
        replacedYears: number[];
        keptCount: number;
        mergedWithServer: false;
        message: string;
    };

export async function uploadTransactionsWithServerMerge<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual>(params: {
    localTransactions: BudgetTransaction[];
    incomingTransactions: BudgetTransaction[];
    plans?: Record<string, TPlan>;
    uploadDocType: BudgetDocType;
    fallbackDocType: BudgetDocType;
    prevUploadDate: string | null;
    nowLabel: string;
    uploaderName: string;
    customEmojis: Record<string, string>;
    customGroupNames: Record<string, string>;
    applyLocal: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    api?: {
        fetchAllTransactions: () => Promise<BudgetTransaction[]>;
        saveTransactions: (transactions: BudgetTransaction[]) => Promise<unknown>;
        saveMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
    } | null;
}): Promise<UploadTransactionsWithMergeResult> {
    const {
        localTransactions,
        incomingTransactions,
        plans = {},
        uploadDocType,
        fallbackDocType,
        prevUploadDate,
        nowLabel,
        uploaderName,
        customEmojis,
        customGroupNames,
        applyLocal,
        api,
    } = params;

    const nextUploadLabel = `${nowLabel} (업로더: ${uploaderName})`;

    if (!api) {
        const { merged, replacedYears, keptCount } = mergeTransactionsByYear(
            localTransactions,
            incomingTransactions,
            getTransactionYear,
            uploadDocType,
            fallbackDocType,
        );
        applyLocal(merged, nextUploadLabel);
        return {
            ok: true,
            transactions: merged,
            uploadDate: nextUploadLabel,
            replacedYears,
            keptCount,
            mergedWithServer: false,
        };
    }

    let serverTransactions: BudgetTransaction[];
    try {
        const fetched = await api.fetchAllTransactions();
        if (!Array.isArray(fetched)) {
            throw new Error('서버의 전체 내역 응답 형식이 올바르지 않습니다.');
        }
        serverTransactions = fetched;
    } catch (fetchError) {
        return {
            ok: false,
            transactions: localTransactions,
            uploadDate: prevUploadDate,
            replacedYears: [],
            keptCount: 0,
            mergedWithServer: false,
            message: formatBudgetSaveError('업로드 저장 전 기존 전체 내역을 서버에서 불러오지 못했습니다', fetchError),
        };
    }

    const { merged, replacedYears, keptCount } = mergeTransactionsByYear(
        serverTransactions,
        incomingTransactions,
        getTransactionYear,
        uploadDocType,
        fallbackDocType,
    );

    try {
        await api.saveTransactions(merged);
    } catch (saveError) {
        return {
            ok: false,
            transactions: localTransactions,
            uploadDate: prevUploadDate,
            replacedYears: [],
            keptCount: 0,
            mergedWithServer: false,
            message: formatBudgetSaveError('업로드한 내역을 서버에 저장하지 못했습니다', saveError),
        };
    }

    applyLocal(merged, nextUploadLabel);

    if (api.saveMetadata) {
        await api.saveMetadata({
            uploadDate: nowLabel,
            uploader: uploaderName,
            recordCount: countTotalBudgetRecords(merged, plans, 0),
            customEmojis: JSON.stringify(customEmojis),
            customGroupNames: JSON.stringify(customGroupNames),
        }).catch(() => {});
    }

    return {
        ok: true,
        transactions: merged,
        uploadDate: nextUploadLabel,
        replacedYears,
        keptCount,
        mergedWithServer: true,
    };
}
