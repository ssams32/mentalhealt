import type { BudgetTransaction } from '../../types';
import {
    type BudgetPlanLike,
    getPlanYear,
    getTransactionYear,
    isValidYear,
    resolvePlanKey,
} from './budgetYear';

export interface ManualBudgetEntryLike {
    id: string;
    date: string;
    writer?: string;
    amount: number | string;
    description?: string;
    isPlaceholder?: boolean;
    approvalNo?: string;
    sourceApprovalNo?: string;
    sourceProposalId?: string;
}

export interface BudgetPlanWithManual extends BudgetPlanLike {
    manualEntries?: ManualBudgetEntryLike[];
    version?: number;
}

export interface BudgetTransactionEditDraft {
    date: string;
    writer: string;
    department: string;
    budgetItem: string;
    description: string;
    vendor: string;
    amount: number;
}

export interface BudgetTransactionsApi<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual> {
    fetchAllTransactions?: () => Promise<BudgetTransaction[]>;
    saveTransactions: (transactions: BudgetTransaction[]) => Promise<unknown>;
    patchPlan?: (key: string, plan: TPlan, expectedVersion?: number) => Promise<{ plan?: TPlan } | unknown>;
    saveMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
}

export interface BudgetSingleTransactionApi {
    deleteTransaction: (id: string) => Promise<unknown>;
    updateTransaction: (id: string, changes: Partial<BudgetTransaction>, expectedVersion?: number) => Promise<{ data?: BudgetTransaction } | unknown>;
    saveMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
}

export type TransactionMutationResult<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual> =
    | {
        ok: true;
        transactions: BudgetTransaction[];
        plans?: Record<string, TPlan>;
        uploadDate: string | null;
        removedCount?: number;
        removedManualCount?: number;
        message: string;
    }
    | {
        ok: false;
        transactions: BudgetTransaction[];
        plans?: Record<string, TPlan>;
        uploadDate: string | null;
        message: string;
    };

export type ManualEntryMutationResult<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual> =
    | {
        ok: true;
        plans: Record<string, TPlan>;
        uploadDate: string | null;
        removedCount: number;
        message: string;
    }
    | {
        ok: false;
        plans: Record<string, TPlan>;
        uploadDate: string | null;
        message: string;
    };

export function formatBudgetSaveError(prefix: string, error: unknown): string {
    const rawMsg = typeof (error as { message?: unknown })?.message === 'string'
        ? ((error as { message: string }).message).trim()
        : '';
    if (rawMsg && !rawMsg.startsWith('HTTP Error:')) {
        return `${prefix}: ${rawMsg}`;
    }
    return `${prefix}. 서버 연결 상태를 확인한 뒤 다시 시도해 주세요.`;
}

async function saveBudgetMetadataWithRetry(
    saveMetadata: (metadata: Record<string, unknown>) => Promise<unknown>,
    metadata: Record<string, unknown>,
): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            await saveMetadata(metadata);
            return true;
        } catch {
            continue;
        }
    }
    return false;
}

async function patchBudgetPlanWithRetry<TPlan extends BudgetPlanWithManual>(
    patchPlan: (key: string, plan: TPlan, expectedVersion?: number) => Promise<{ plan?: TPlan } | unknown>,
    key: string,
    plan: TPlan,
    expectedVersion: number | undefined,
    retryDelayMs: number,
): Promise<{ plan?: TPlan } | unknown> {
    const retryLimit = 3;
    let attempt = 0;
    while (true) {
        try {
            return await patchPlan(key, plan, expectedVersion);
        } catch (err) {
            if ((err as { status?: number })?.status === 409) {
                throw err;
            }
            attempt += 1;
            if (attempt >= retryLimit) {
                throw err;
            }
            if (retryDelayMs > 0) {
                await new Promise(resolve => setTimeout(resolve, retryDelayMs * attempt));
            }
        }
    }
}

export function countManualEntriesForYear(
    plans: Record<string, BudgetPlanWithManual> | null | undefined,
    targetYear: number,
): number {
    let total = 0;
    for (const [key, plan] of Object.entries(plans || {})) {
        if (!plan || getPlanYear(plan, key) !== targetYear) continue;
        total += Array.isArray(plan.manualEntries) ? plan.manualEntries.length : 0;
    }
    return total;
}

export function countAllManualEntries(
    plans: Record<string, BudgetPlanWithManual> | null | undefined,
): number {
    let total = 0;
    for (const plan of Object.values(plans || {})) {
        if (!plan) continue;
        total += Array.isArray(plan.manualEntries) ? plan.manualEntries.length : 0;
    }
    return total;
}

export function countTotalBudgetRecords(
    transactions: BudgetTransaction[] | null | undefined,
    plans: Record<string, BudgetPlanWithManual> | null | undefined,
    extraTransactionCount: number = 0,
): number {
    const txCount = Array.isArray(transactions) ? transactions.length : 0;
    const safeExtra = Number.isFinite(extraTransactionCount) && extraTransactionCount > 0 ? Math.floor(extraTransactionCount) : 0;
    return txCount + safeExtra + countAllManualEntries(plans);
}

export function buildClearYearConfirmMessage(
    selectedYear: number,
    transactionCount: number,
    manualEntryCount: number,
    docShortName: string = '결의서',
): string {
    return `${selectedYear}년 예산 내역(${docShortName} ${transactionCount}건, 수기 ${manualEntryCount}건)을 초기화하시겠습니까?\n수기 내역도 함께 초기화됩니다. 예산 계획 금액과 다른 연도 내역은 유지되며, 이 작업은 되돌릴 수 없습니다.`;
}

export function clearManualEntriesForYear<TPlan extends BudgetPlanWithManual>(
    plans: Record<string, TPlan> | null | undefined,
    targetYear: number,
): { nextPlans: Record<string, TPlan>; changedKeys: string[]; removedManualCount: number } {
    const source = plans || {};
    const nextPlans: Record<string, TPlan> = { ...source };
    const changedKeys: string[] = [];
    let removedManualCount = 0;

    for (const [key, plan] of Object.entries(source)) {
        if (!plan || getPlanYear(plan, key) !== targetYear) continue;
        const count = Array.isArray(plan.manualEntries) ? plan.manualEntries.length : 0;
        if (count === 0) continue;
        nextPlans[key] = {
            ...plan,
            manualEntries: [],
        };
        changedKeys.push(key);
        removedManualCount += count;
    }

    return { nextPlans, changedKeys, removedManualCount };
}

export function removeManualEntryFromPlans<TPlan extends BudgetPlanWithManual>(
    plans: Record<string, TPlan> | null | undefined,
    target: { year: number; department: string; budgetItem: string; entryId: string },
):
    | {
        found: true;
        planKey: string;
        prevPlan: TPlan;
        nextPlan: TPlan;
        nextEntries: ManualBudgetEntryLike[];
        nextPlans: Record<string, TPlan>;
    }
    | { found: false } {
    const source = plans || {};
    const { year, department, budgetItem, entryId } = target;
    if (!entryId) return { found: false };

    let matchedKey = '';
    const candidateKey = resolvePlanKey(source, year, department, budgetItem);
    if (
        candidateKey &&
        source[candidateKey] &&
        Array.isArray(source[candidateKey].manualEntries) &&
        source[candidateKey].manualEntries!.some(entry => entry?.id === entryId)
    ) {
        matchedKey = candidateKey;
    } else {
        for (const [key, plan] of Object.entries(source)) {
            if (!plan || getPlanYear(plan, key) !== year) continue;
            if (Array.isArray(plan.manualEntries) && plan.manualEntries.some(entry => entry?.id === entryId)) {
                matchedKey = key;
                break;
            }
        }
    }

    if (!matchedKey) return { found: false };

    const prevPlan = source[matchedKey];
    const currentEntries = Array.isArray(prevPlan.manualEntries) ? prevPlan.manualEntries : [];
    const entryIndex = currentEntries.findIndex(entry => entry?.id === entryId);
    if (entryIndex === -1) return { found: false };

    const nextEntries = [
        ...currentEntries.slice(0, entryIndex),
        ...currentEntries.slice(entryIndex + 1),
    ];
    const nextPlan: TPlan = {
        ...prevPlan,
        manualEntries: nextEntries,
    };
    const nextPlans: Record<string, TPlan> = {
        ...source,
        [matchedKey]: nextPlan,
    };

    return {
        found: true,
        planKey: matchedKey,
        prevPlan,
        nextPlan,
        nextEntries,
        nextPlans,
    };
}

export function deriveTransactionDateFields(
    dateStr: string,
    fallback: { year: number; month?: number; quarter?: number }
): { date: string; year: number; month: number; quarter: number } {
    const trimmed = (dateStr || '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (match) {
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        if (isValidYear(year) && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            return {
                date: `${match[1]}-${match[2]}-${match[3]}`,
                year,
                month,
                quarter: Math.ceil(month / 3),
            };
        }
    }
    const safeYear = isValidYear(fallback.year) ? fallback.year : new Date().getFullYear();
    const safeMonth = typeof fallback.month === 'number' && fallback.month >= 1 && fallback.month <= 12 ? fallback.month : 1;
    const safeQuarter = typeof fallback.quarter === 'number' && fallback.quarter >= 1 && fallback.quarter <= 4
        ? fallback.quarter
        : Math.ceil(safeMonth / 3);
    return {
        date: '',
        year: safeYear,
        month: safeMonth,
        quarter: safeQuarter,
    };
}

export function buildTransactionPatch(
    current: BudgetTransaction,
    draft: BudgetTransactionEditDraft
): Partial<BudgetTransaction> & { version?: number } {
    const currentYear = getTransactionYear(current);
    const dateFields = deriveTransactionDateFields(draft.date, {
        year: currentYear,
        month: current.month,
        quarter: current.quarter,
    });
    const safeAmount = Number.isFinite(draft.amount) ? draft.amount : 0;
    const currentVersion = (current as BudgetTransaction & { version?: number }).version;
    return {
        date: dateFields.date,
        year: dateFields.year,
        month: dateFields.month,
        quarter: dateFields.quarter,
        writer: (draft.writer || '').trim(),
        department: (draft.department || '').trim() || '공통',
        budgetItem: (draft.budgetItem || '').trim(),
        description: (draft.description || '').trim(),
        vendor: (draft.vendor || '').trim(),
        amount: safeAmount,
        ...(typeof currentVersion === 'number' ? { version: currentVersion } : {}),
    };
}

export function clearTransactionsForYear(
    transactions: BudgetTransaction[],
    targetYear: number
): { remaining: BudgetTransaction[]; removedCount: number } {
    const remaining = transactions.filter(t => getTransactionYear(t) !== targetYear);
    return {
        remaining,
        removedCount: transactions.length - remaining.length,
    };
}

export async function clearYearTransactionsWorkflow<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual>(params: {
    transactions: BudgetTransaction[];
    plans?: Record<string, TPlan>;
    selectedYear: number;
    uploadDate: string | null;
    uploaderName: string;
    customEmojis: Record<string, string>;
    customGroupNames: Record<string, string>;
    unloadedTransactionCount?: number;
    applyLocal: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    applyLocalPlans?: (nextPlans: Record<string, TPlan>) => void;
    api?: BudgetTransactionsApi<TPlan> | null;
    retryDelayMs?: number;
}): Promise<TransactionMutationResult<TPlan>> {
    const {
        transactions,
        plans = {},
        selectedYear,
        uploadDate,
        uploaderName,
        customEmojis,
        customGroupNames,
        unloadedTransactionCount = 0,
        applyLocal,
        applyLocalPlans,
        api,
        retryDelayMs = 300,
    } = params;

    const prevTransactions = transactions;
    const prevPlans = plans;
    const prevUploadDate = uploadDate;
    const { remaining: optimisticRemaining, removedCount: optimisticRemovedCount } = clearTransactionsForYear(transactions, selectedYear);
    const { nextPlans, changedKeys, removedManualCount } = clearManualEntriesForYear(plans, selectedYear);
    let committedRemaining = optimisticRemaining;
    let committedRemovedCount = optimisticRemovedCount;
    let totalRemainingCount = countTotalBudgetRecords(optimisticRemaining, nextPlans, unloadedTransactionCount);
    let nextUploadDate = totalRemainingCount > 0 ? uploadDate : null;

    applyLocal(optimisticRemaining, nextUploadDate);
    applyLocalPlans?.(nextPlans);

    let committedPlans = nextPlans;
    let metadataOk = true;
    if (api) {
        let transactionsSaved = false;
        let rollbackTransactionsSnapshot = prevTransactions;
        const committedPlanPatches: Array<{ key: string; prevPlan: TPlan; committedVersion?: number }> = [];

        try {
            if (api.fetchAllTransactions) {
                const serverAll = await api.fetchAllTransactions();
                if (!Array.isArray(serverAll)) {
                    throw new Error('서버의 전체 내역 형식이 올바르지 않습니다.');
                }
                rollbackTransactionsSnapshot = serverAll;
                const serverCleared = clearTransactionsForYear(serverAll, selectedYear);
                committedRemaining = serverCleared.remaining;
                committedRemovedCount = serverCleared.removedCount;
                totalRemainingCount = countTotalBudgetRecords(committedRemaining, nextPlans, 0);
                nextUploadDate = totalRemainingCount > 0 ? uploadDate : null;
            }

            await api.saveTransactions(committedRemaining);
            transactionsSaved = true;
            if (api.fetchAllTransactions) {
                applyLocal(committedRemaining, nextUploadDate);
            }

            if (changedKeys.length > 0) {
                if (!api.patchPlan) {
                    throw new Error('예산 계획 저장 인터페이스가 설정되지 않았습니다.');
                }
                let workingPlans = { ...nextPlans };
                for (const key of changedKeys) {
                    const prevPlan = prevPlans[key];
                    const targetPlan = nextPlans[key];
                    const res = await patchBudgetPlanWithRetry(
                        api.patchPlan,
                        key,
                        targetPlan,
                        prevPlan.version,
                        retryDelayMs,
                    );
                    if (res && typeof res === 'object' && 'plan' in res && (res as { plan?: TPlan }).plan) {
                        const savedPlan = (res as { plan: TPlan }).plan;
                        workingPlans = { ...workingPlans, [key]: savedPlan };
                        committedPlanPatches.push({ key, prevPlan, committedVersion: savedPlan.version });
                    } else {
                        committedPlanPatches.push({ key, prevPlan, committedVersion: undefined });
                    }
                }
                committedPlans = workingPlans;
                applyLocalPlans?.(committedPlans);
            }
        } catch (err) {
            let rolledBackPlans: Record<string, TPlan> = { ...prevPlans };
            if (api.patchPlan && committedPlanPatches.length > 0) {
                for (const item of committedPlanPatches) {
                    try {
                        const rollbackBody: TPlan = {
                            ...item.prevPlan,
                            ...(item.committedVersion !== undefined ? { version: item.committedVersion } : {}),
                        };
                        const rbRes = await api.patchPlan(item.key, rollbackBody, item.committedVersion);
                        if (rbRes && typeof rbRes === 'object' && 'plan' in rbRes && (rbRes as { plan?: TPlan }).plan) {
                            rolledBackPlans = {
                                ...rolledBackPlans,
                                [item.key]: (rbRes as { plan: TPlan }).plan,
                            };
                        }
                    } catch {
                        continue;
                    }
                }
            }
            if (transactionsSaved) {
                try {
                    await api.saveTransactions(rollbackTransactionsSnapshot);
                } catch {}
            }
            applyLocal(prevTransactions, prevUploadDate);
            applyLocalPlans?.(rolledBackPlans);
            return {
                ok: false,
                transactions: prevTransactions,
                plans: rolledBackPlans,
                uploadDate: prevUploadDate,
                message: formatBudgetSaveError(`${selectedYear}년 내역 초기화에 실패했습니다`, err),
            };
        }

        if (api.saveMetadata) {
            metadataOk = await saveBudgetMetadataWithRetry(api.saveMetadata, {
                uploadDate: totalRemainingCount > 0 ? (uploadDate?.split(' (')[0] || '') : '',
                uploader: totalRemainingCount > 0 ? uploaderName : '',
                recordCount: totalRemainingCount,
                customEmojis: JSON.stringify(customEmojis),
                customGroupNames: JSON.stringify(customGroupNames),
            });
        }
    }

    return {
        ok: true,
        transactions: committedRemaining,
        plans: committedPlans,
        uploadDate: nextUploadDate,
        removedCount: committedRemovedCount,
        removedManualCount,
        message: metadataOk
            ? `${selectedYear}년 내역이 초기화되었습니다.`
            : `${selectedYear}년 내역은 초기화되었지만 마지막 업데이트 정보 저장에 실패했습니다. 새로고침하면 날짜 표시가 이전 값일 수 있습니다.`,
    };
}

export async function deleteManualEntryWorkflow<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual>(params: {
    plans: Record<string, TPlan>;
    transactions?: BudgetTransaction[];
    unloadedTransactionCount?: number;
    year: number;
    department: string;
    budgetItem: string;
    entryId: string;
    uploadDate?: string | null;
    customEmojis?: Record<string, string>;
    customGroupNames?: Record<string, string>;
    applyLocalPlans: (nextPlans: Record<string, TPlan>) => void;
    applyLocalTransactions?: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    api?: {
        savePlan: (args: {
            planKey: string;
            nextPlan: TPlan;
            prevPlan: TPlan;
            nextEntries: ManualBudgetEntryLike[];
        }) => Promise<{ plan?: TPlan } | void>;
        saveMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
    } | null;
}): Promise<ManualEntryMutationResult<TPlan>> {
    const {
        plans,
        transactions = [],
        unloadedTransactionCount = 0,
        year,
        department,
        budgetItem,
        entryId,
        uploadDate = null,
        customEmojis = {},
        customGroupNames = {},
        applyLocalPlans,
        applyLocalTransactions,
        api,
    } = params;

    const removed = removeManualEntryFromPlans(plans, { year, department, budgetItem, entryId });
    if (!removed.found) {
        return {
            ok: false,
            plans,
            uploadDate,
            message: '삭제할 수기 내역을 찾을 수 없습니다.',
        };
    }

    const prevPlans = plans;
    const prevUploadDate = uploadDate;
    const totalRemainingCount = countTotalBudgetRecords(transactions, removed.nextPlans, unloadedTransactionCount);
    const nextUploadDate = totalRemainingCount > 0 ? prevUploadDate : null;

    applyLocalPlans(removed.nextPlans);
    if (applyLocalTransactions && nextUploadDate !== prevUploadDate) {
        applyLocalTransactions(transactions, nextUploadDate);
    }

    let committedPlans = removed.nextPlans;
    let metadataOk = true;
    if (api) {
        try {
            const res = await api.savePlan({
                planKey: removed.planKey,
                nextPlan: removed.nextPlan,
                prevPlan: removed.prevPlan,
                nextEntries: removed.nextEntries,
            });
            if (res && typeof res === 'object' && 'plan' in res && res.plan) {
                committedPlans = { ...removed.nextPlans, [removed.planKey]: res.plan };
                applyLocalPlans(committedPlans);
            }
        } catch (err) {
            const conflictPlans =
                (err as { status?: number })?.status === 409
                    ? (err as { refreshedPlans?: Record<string, TPlan> })?.refreshedPlans
                    : undefined;
            if (conflictPlans) {
                applyLocalPlans(conflictPlans);
                if (applyLocalTransactions && nextUploadDate !== prevUploadDate) {
                    applyLocalTransactions(transactions, prevUploadDate);
                }
                return {
                    ok: false,
                    plans: conflictPlans,
                    uploadDate: prevUploadDate,
                    message: '다른 직원이 먼저 수정한 예산 계획입니다. 최신 데이터로 새로고침했습니다.',
                };
            }
            applyLocalPlans(prevPlans);
            if (applyLocalTransactions && nextUploadDate !== prevUploadDate) {
                applyLocalTransactions(transactions, prevUploadDate);
            }
            return {
                ok: false,
                plans: prevPlans,
                uploadDate: prevUploadDate,
                message: formatBudgetSaveError('수기 내역 삭제에 실패했습니다', err),
            };
        }

        if (totalRemainingCount === 0 && api.saveMetadata) {
            metadataOk = await saveBudgetMetadataWithRetry(api.saveMetadata, {
                uploadDate: '',
                uploader: '',
                recordCount: 0,
                customEmojis: JSON.stringify(customEmojis),
                customGroupNames: JSON.stringify(customGroupNames),
            });
        }
    }

    return {
        ok: true,
        plans: committedPlans,
        uploadDate: nextUploadDate,
        removedCount: 1,
        message: metadataOk
            ? '수기 내역이 삭제되었습니다.'
            : '수기 내역은 삭제되었지만 마지막 업데이트 정보 저장에 실패했습니다. 새로고침하면 날짜 표시가 이전 값일 수 있습니다.',
    };
}

export async function deleteTransactionWorkflow<TPlan extends BudgetPlanWithManual = BudgetPlanWithManual>(params: {
    transactions: BudgetTransaction[];
    plans?: Record<string, TPlan>;
    unloadedTransactionCount?: number;
    targetId: string;
    uploadDate: string | null;
    customEmojis?: Record<string, string>;
    customGroupNames?: Record<string, string>;
    applyLocal: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    api?: Pick<BudgetSingleTransactionApi, 'deleteTransaction' | 'saveMetadata'> | null;
}): Promise<TransactionMutationResult<TPlan>> {
    const {
        transactions,
        plans = {},
        unloadedTransactionCount = 0,
        targetId,
        uploadDate,
        customEmojis = {},
        customGroupNames = {},
        applyLocal,
        api,
    } = params;

    const exists = transactions.some(t => t.id === targetId);
    if (!exists) {
        return {
            ok: false,
            transactions,
            uploadDate,
            message: '삭제할 내역을 찾을 수 없습니다.',
        };
    }

    const prevTransactions = transactions;
    const prevUploadDate = uploadDate;
    const remaining = transactions.filter(t => t.id !== targetId);
    const totalRemainingCount = countTotalBudgetRecords(remaining, plans, unloadedTransactionCount);
    const nextUploadDate = totalRemainingCount > 0 ? uploadDate : null;

    applyLocal(remaining, nextUploadDate);

    let metadataOk = true;
    if (api) {
        try {
            await api.deleteTransaction(targetId);
        } catch (err) {
            applyLocal(prevTransactions, prevUploadDate);
            return {
                ok: false,
                transactions: prevTransactions,
                uploadDate: prevUploadDate,
                message: formatBudgetSaveError('내역 삭제에 실패했습니다', err),
            };
        }

        if (totalRemainingCount === 0 && api.saveMetadata) {
            metadataOk = await saveBudgetMetadataWithRetry(api.saveMetadata, {
                uploadDate: '',
                uploader: '',
                recordCount: 0,
                customEmojis: JSON.stringify(customEmojis),
                customGroupNames: JSON.stringify(customGroupNames),
            });
        }
    }

    return {
        ok: true,
        transactions: remaining,
        uploadDate: nextUploadDate,
        removedCount: 1,
        message: metadataOk
            ? '내역이 삭제되었습니다.'
            : '내역은 삭제되었지만 마지막 업데이트 정보 저장에 실패했습니다. 새로고침하면 날짜 표시가 이전 값일 수 있습니다.',
    };
}

export async function updateTransactionWorkflow(params: {
    transactions: BudgetTransaction[];
    targetId: string;
    draft: BudgetTransactionEditDraft;
    uploadDate: string | null;
    applyLocal: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    api?: Pick<BudgetSingleTransactionApi, 'updateTransaction'> | null;
}): Promise<TransactionMutationResult> {
    const {
        transactions,
        targetId,
        draft,
        uploadDate,
        applyLocal,
        api,
    } = params;

    const current = transactions.find(t => t.id === targetId);
    if (!current) {
        return {
            ok: false,
            transactions,
            uploadDate,
            message: '수정할 내역을 찾을 수 없습니다.',
        };
    }

    const prevTransactions = transactions;
    const patch = buildTransactionPatch(current, draft);
    const optimisticUpdated: BudgetTransaction = { ...current, ...patch };
    const optimisticList = transactions.map(t => (t.id === targetId ? optimisticUpdated : t));

    applyLocal(optimisticList, uploadDate);

    if (api) {
        try {
            const res = await api.updateTransaction(targetId, patch, patch.version) as { data?: BudgetTransaction } | undefined;
            const committedItem = res && res.data ? res.data : optimisticUpdated;
            const committedList = prevTransactions.map(t => (t.id === targetId ? committedItem : t));
            applyLocal(committedList, uploadDate);
            return {
                ok: true,
                transactions: committedList,
                uploadDate,
                message: '내역이 수정되었습니다.',
            };
        } catch (err) {
            applyLocal(prevTransactions, uploadDate);
            return {
                ok: false,
                transactions: prevTransactions,
                uploadDate,
                message: formatBudgetSaveError('내역 수정에 실패했습니다', err),
            };
        }
    }

    return {
        ok: true,
        transactions: optimisticList,
        uploadDate,
        message: '내역이 수정되었습니다.',
    };
}
