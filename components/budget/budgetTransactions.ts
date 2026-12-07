import type { BudgetTransaction } from '../../types';
import { getTransactionYear, isValidYear } from './budgetYear';

export interface BudgetTransactionEditDraft {
    date: string;
    writer: string;
    department: string;
    budgetItem: string;
    description: string;
    vendor: string;
    amount: number;
}

export interface BudgetTransactionsApi {
    saveTransactions: (transactions: BudgetTransaction[]) => Promise<unknown>;
    saveMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
}

export interface BudgetSingleTransactionApi {
    deleteTransaction: (id: string) => Promise<unknown>;
    updateTransaction: (id: string, changes: Partial<BudgetTransaction>, expectedVersion?: number) => Promise<{ data?: BudgetTransaction } | unknown>;
    saveMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
}

export type TransactionMutationResult =
    | { ok: true; transactions: BudgetTransaction[]; uploadDate: string | null; removedCount?: number; message: string }
    | { ok: false; transactions: BudgetTransaction[]; uploadDate: string | null; message: string };

export function formatBudgetSaveError(prefix: string, error: unknown): string {
    const rawMsg = typeof (error as { message?: unknown })?.message === 'string'
        ? ((error as { message: string }).message).trim()
        : '';
    if (rawMsg && !rawMsg.startsWith('HTTP Error:')) {
        return `${prefix}: ${rawMsg}`;
    }
    return `${prefix}. 서버 연결 상태를 확인한 뒤 다시 시도해 주세요.`;
}

// 부가 정보(마지막 업데이트 날짜·업로더·건수) 저장은 내역 저장과 달리
// 실패해도 되돌릴 게 없어서, 한 번 다시 시도한 뒤 결과를 돌려준다.
// 실패를 조용히 넘기면 내역은 지워졌는데 날짜 표시만 옛날 그대로 남아
// 직원에게 혼란을 주기 때문에, 호출 쪽에서 안내 문구를 붙인다.
async function saveBudgetMetadataWithRetry(
    saveMetadata: (metadata: Record<string, unknown>) => Promise<unknown>,
    metadata: Record<string, unknown>,
): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            await saveMetadata(metadata);
            return true;
        } catch {
            // 한 번만 다시 시도한다.
        }
    }
    return false;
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

export async function clearYearTransactionsWorkflow(params: {
    transactions: BudgetTransaction[];
    selectedYear: number;
    uploadDate: string | null;
    uploaderName: string;
    customEmojis: Record<string, string>;
    customGroupNames: Record<string, string>;
    applyLocal: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    api?: BudgetTransactionsApi | null;
}): Promise<TransactionMutationResult> {
    const {
        transactions,
        selectedYear,
        uploadDate,
        uploaderName,
        customEmojis,
        customGroupNames,
        applyLocal,
        api,
    } = params;

    const prevTransactions = transactions;
    const prevUploadDate = uploadDate;
    const { remaining, removedCount } = clearTransactionsForYear(transactions, selectedYear);
    const nextUploadDate = remaining.length > 0 ? uploadDate : null;

    applyLocal(remaining, nextUploadDate);

    let metadataOk = true;
    if (api) {
        try {
            await api.saveTransactions(remaining);
        } catch (err) {
            applyLocal(prevTransactions, prevUploadDate);
            return {
                ok: false,
                transactions: prevTransactions,
                uploadDate: prevUploadDate,
                message: formatBudgetSaveError(`${selectedYear}년 내역 초기화에 실패했습니다`, err),
            };
        }

        if (api.saveMetadata) {
            metadataOk = await saveBudgetMetadataWithRetry(api.saveMetadata, {
                uploadDate: remaining.length > 0 ? (uploadDate?.split(' (')[0] || '') : '',
                uploader: remaining.length > 0 ? uploaderName : '',
                recordCount: remaining.length,
                customEmojis: JSON.stringify(customEmojis),
                customGroupNames: JSON.stringify(customGroupNames),
            });
        }
    }

    return {
        ok: true,
        transactions: remaining,
        uploadDate: nextUploadDate,
        removedCount,
        message: metadataOk
            ? `${selectedYear}년 내역이 초기화되었습니다.`
            : `${selectedYear}년 내역은 초기화되었지만 마지막 업데이트 정보 저장에 실패했습니다. 새로고침하면 날짜 표시가 이전 값일 수 있습니다.`,
    };
}

export async function deleteTransactionWorkflow(params: {
    transactions: BudgetTransaction[];
    targetId: string;
    uploadDate: string | null;
    customEmojis?: Record<string, string>;
    customGroupNames?: Record<string, string>;
    applyLocal: (nextTransactions: BudgetTransaction[], nextUploadDate: string | null) => void;
    api?: Pick<BudgetSingleTransactionApi, 'deleteTransaction' | 'saveMetadata'> | null;
}): Promise<TransactionMutationResult> {
    const {
        transactions,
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
    const nextUploadDate = remaining.length > 0 ? uploadDate : null;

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

        if (remaining.length === 0 && api.saveMetadata) {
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
