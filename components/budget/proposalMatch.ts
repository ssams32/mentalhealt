import type { BudgetTransaction } from '../../types';
import { normalizeBudgetItem, normalizeDepartmentName } from './budgetYear';

export { normalizeBudgetItem, normalizeDepartmentName };

export interface ManualEntryLike {
    id?: string;
    date: string;
    writer?: string;
    amount: number | string;
    description?: string;
    isPlaceholder?: boolean;
    approvalNo?: string;
    sourceApprovalNo?: string;
    sourceProposalId?: string;
}

export type ProposalMatchStatus =
    | 'skipped'
    | 'matched'
    | 'other-item'
    | 'date-only'
    | 'amount-only'
    | 'duplicate'
    | 'no-match';

export interface ProposalMatchResult {
    status: ProposalMatchStatus;
    badgeText: string;
    detailText: string;
    matchedProposal?: BudgetTransaction;
    matchedCount: number;
}

interface IndexedProposalTx {
    tx: BudgetTransaction;
    hasRawDate: boolean;
    trimmedDate: string;
    numAmount: number;
    isSameItem: boolean;
}

export interface ProposalMatchIndex {
    hasBudgetItemFilter: boolean;
    byDateAndAmount: Map<string, IndexedProposalTx[]>;
    sameItemByDate: Map<string, IndexedProposalTx[]>;
    sameItemByAmount: Map<number, IndexedProposalTx[]>;
}

function asTrimmedText(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (value == null) return '';
    return String(value).trim();
}

export function isSameBudgetItem(a?: string, b?: string): boolean {
    if (!a || !b) return false;
    const normA = normalizeBudgetItem(a);
    const normB = normalizeBudgetItem(b);
    return normA !== '' && normA === normB;
}

export function createProposalMatchIndex(
    transactions: ReadonlyArray<BudgetTransaction> = [],
    budgetItem?: string,
    department?: string,
    configuredTeams: string[] = []
): ProposalMatchIndex {
    const entryDepartment = normalizeDepartmentName(department, configuredTeams);
    const trimmedTargetItem = asTrimmedText(budgetItem);
    const hasBudgetItemFilter = trimmedTargetItem !== '';
    const targetNormItem = hasBudgetItemFilter ? normalizeBudgetItem(trimmedTargetItem) : '';

    const byDateAndAmount = new Map<string, IndexedProposalTx[]>();
    const sameItemByDate = new Map<string, IndexedProposalTx[]>();
    const sameItemByAmount = new Map<number, IndexedProposalTx[]>();

    const list = Array.isArray(transactions) ? transactions : [];
    for (let i = 0; i < list.length; i++) {
        const tx = list[i];
        if (!tx) continue;
        if (entryDepartment && normalizeDepartmentName(asTrimmedText(tx.department), configuredTeams) !== entryDepartment) {
            continue;
        }
        const hasRawDate = Boolean(tx.date);
        const trimmedDate = hasRawDate ? asTrimmedText(tx.date) : '';
        const numAmount = Number(tx.amount);
        const isSameItem = !hasBudgetItemFilter || (
            targetNormItem !== '' &&
            Boolean(tx.budgetItem) &&
            normalizeBudgetItem(asTrimmedText(tx.budgetItem)) === targetNormItem
        );

        const indexed: IndexedProposalTx = {
            tx,
            hasRawDate,
            trimmedDate,
            numAmount,
            isSameItem,
        };

        if (hasRawDate && !Number.isNaN(numAmount)) {
            const exactKey = `${trimmedDate}\u0000${numAmount}`;
            const exactBucket = byDateAndAmount.get(exactKey);
            if (exactBucket) exactBucket.push(indexed);
            else byDateAndAmount.set(exactKey, [indexed]);
        }

        if (isSameItem) {
            if (hasRawDate && trimmedDate !== '') {
                const dateBucket = sameItemByDate.get(trimmedDate);
                if (dateBucket) dateBucket.push(indexed);
                else sameItemByDate.set(trimmedDate, [indexed]);
            }
            if (!Number.isNaN(numAmount) && numAmount !== 0) {
                const amountBucket = sameItemByAmount.get(numAmount);
                if (amountBucket) amountBucket.push(indexed);
                else sameItemByAmount.set(numAmount, [indexed]);
            }
        }
    }

    return {
        hasBudgetItemFilter,
        byDateAndAmount,
        sameItemByDate,
        sameItemByAmount,
    };
}

export function matchManualEntryWithIndex(
    entry: ManualEntryLike | null | undefined,
    index: ProposalMatchIndex,
    usedProposals?: Set<BudgetTransaction>,
    noMatchBadgeText: string = '품의 없음'
): ProposalMatchResult {
    if (!entry) {
        return {
            status: 'skipped',
            badgeText: '-',
            detailText: '',
            matchedCount: 0
        };
    }

    const isPlaceholder = Boolean(entry.isPlaceholder);
    const entryAmount = Number(entry.amount) || 0;
    const isAmountZero = entryAmount === 0;
    const isDescEmpty = asTrimmedText(entry.description) === '';

    if (isPlaceholder && isAmountZero && isDescEmpty) {
        return {
            status: 'skipped',
            badgeText: '-',
            detailText: '',
            matchedCount: 0
        };
    }

    const entryDate = asTrimmedText(entry.date);
    const exactBucket = index.byDateAndAmount.get(`${entryDate}\u0000${entryAmount}`);

    if (exactBucket && exactBucket.length > 0) {
        const sameItemMatches = index.hasBudgetItemFilter
            ? exactBucket.filter(item => item.isSameItem)
            : exactBucket;

        const freeItemMatches = sameItemMatches.filter(item => !usedProposals || !usedProposals.has(item.tx));

        if (sameItemMatches.length > 0 && freeItemMatches.length === 0) {
            const primary = sameItemMatches[0].tx;
            const appNo = asTrimmedText(primary.approvalNo);
            return {
                status: 'duplicate',
                badgeText: '중복 의심',
                detailText: appNo ? `${appNo} 이미 다른 행과 일치` : '이미 다른 행과 일치',
                matchedProposal: primary,
                matchedCount: 0
            };
        }

        if (freeItemMatches.length > 0) {
            const primary = freeItemMatches[0].tx;
            const extra = freeItemMatches.length - 1;
            const appNo = asTrimmedText(primary.approvalNo);
            const desc = asTrimmedText(primary.description);

            let detail = appNo ? (desc ? `${appNo} ${desc}` : appNo) : desc;
            if (extra > 0) {
                detail = detail ? `${detail} 외 ${extra}건` : `외 ${extra}건`;
            }

            return {
                status: 'matched',
                badgeText: '일치',
                detailText: detail,
                matchedProposal: primary,
                matchedCount: freeItemMatches.length
            };
        }

        const primary = exactBucket[0].tx;
        const extra = exactBucket.length - 1;
        const appNo = asTrimmedText(primary.approvalNo);
        const item = asTrimmedText(primary.budgetItem) || '다른 과목';

        let detail = appNo ? `${appNo} (${item})` : `(${item})`;
        if (extra > 0) {
            detail = `${detail} 외 ${extra}건`;
        }

        return {
            status: 'other-item',
            badgeText: '다른 과목',
            detailText: detail,
            matchedProposal: primary,
            matchedCount: exactBucket.length
        };
    }

    if (entryDate !== '') {
        const dateBucket = index.sameItemByDate.get(entryDate);
        if (dateBucket && dateBucket.length > 0) {
            const dateMatches = dateBucket.filter(item => item.numAmount !== entryAmount);
            if (dateMatches.length > 0) {
                const primary = dateMatches[0].tx;
                const extra = dateMatches.length - 1;
                const amtStr = `${Number(primary.amount || 0).toLocaleString()}원`;
                const detail = extra > 0 ? `${amtStr} 외 ${extra}건` : amtStr;

                return {
                    status: 'date-only',
                    badgeText: '날짜만 맞음',
                    detailText: detail,
                    matchedProposal: primary,
                    matchedCount: dateMatches.length
                };
            }
        }
    }

    if (entryAmount !== 0) {
        const amountBucket = index.sameItemByAmount.get(entryAmount);
        if (amountBucket && amountBucket.length > 0) {
            const amountMatches = amountBucket.filter(item => item.trimmedDate !== entryDate);
            if (amountMatches.length > 0) {
                const primary = amountMatches[0].tx;
                const extra = amountMatches.length - 1;
                const dateStr = asTrimmedText(primary.date);
                const detail = extra > 0 ? `${dateStr} 외 ${extra}건` : dateStr;

                return {
                    status: 'amount-only',
                    badgeText: '금액만 맞음',
                    detailText: detail,
                    matchedProposal: primary,
                    matchedCount: amountMatches.length
                };
            }
        }
    }

    return {
        status: 'no-match',
        badgeText: noMatchBadgeText,
        detailText: '',
        matchedCount: 0
    };
}

export function matchManualEntryToProposal(
    entry: ManualEntryLike | null | undefined,
    transactions: BudgetTransaction[] = [],
    budgetItem?: string,
    department?: string,
    usedProposals?: Set<BudgetTransaction>,
    configuredTeams: string[] = [],
    noMatchBadgeText: string = '품의 없음'
): ProposalMatchResult {
    const index = createProposalMatchIndex(transactions, budgetItem, department, configuredTeams);
    return matchManualEntryWithIndex(entry, index, usedProposals, noMatchBadgeText);
}

export interface BuiltManualEntry {
    id: string;
    date: string;
    writer: string;
    amount: number;
    description: string;
    approvalNo: string;
}

export function buildManualEntryFromProposal(t: BudgetTransaction): BuiltManualEntry {
    const appNo = asTrimmedText(t.approvalNo);
    const desc = asTrimmedText(t.description);
    const description = appNo ? (desc ? `[${appNo}] ${desc}` : `[${appNo}]`) : desc;
    return {
        id: Date.now().toString(),
        date: asTrimmedText(t.date),
        writer: asTrimmedText(t.writer),
        amount: Number(t.amount) || 0,
        description,
        approvalNo: appNo
    };
}

export function findManualEntryForProposal(
    t: BudgetTransaction | null | undefined,
    manualEntries: ManualEntryLike[] = []
): ManualEntryLike | null {
    if (!t) return null;
    const tDate = asTrimmedText(t.date);
    const tAmount = Number(t.amount);
    if (!tDate || Number.isNaN(tAmount)) return null;
    const list = Array.isArray(manualEntries) ? manualEntries : [];
    for (const e of list) {
        if (!e || e.isPlaceholder) continue;
        const eAmount = Number(e.amount) || 0;
        const eDescEmpty = asTrimmedText(e.description) === '';
        if (eAmount === 0 && eDescEmpty) continue;
        const eDate = asTrimmedText(e.date);
        if (eDate === tDate && eAmount === tAmount) return e;
    }
    return null;
}

export function matchManualEntriesWithIndex(
    entries: ManualEntryLike[],
    index: ProposalMatchIndex,
    noMatchBadgeText: string = '품의 없음'
): ProposalMatchResult[] {
    const safeEntries = Array.isArray(entries) ? entries : [];
    const usedProposals = new Set<BudgetTransaction>();
    const results: ProposalMatchResult[] = new Array(safeEntries.length);
    safeEntries
        .map((entry, idx) => ({ entry, idx, sortDate: asTrimmedText(entry?.date) }))
        .sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.idx - b.idx)
        .forEach(({ entry, idx }) => {
            const result = matchManualEntryWithIndex(entry, index, usedProposals, noMatchBadgeText);
            if (result.status === 'matched' && result.matchedProposal) usedProposals.add(result.matchedProposal);
            results[idx] = result;
        });
    return results;
}

export function matchManualEntriesToProposals(
    entries: ManualEntryLike[],
    transactions: BudgetTransaction[],
    budgetItem?: string,
    department?: string,
    configuredTeams: string[] = [],
    noMatchBadgeText: string = '품의 없음'
): ProposalMatchResult[] {
    const index = createProposalMatchIndex(transactions, budgetItem, department, configuredTeams);
    return matchManualEntriesWithIndex(entries, index, noMatchBadgeText);
}

export function isProposalEntered(
    t: BudgetTransaction,
    manualEntries: ManualEntryLike[],
    sameCellProposals: BudgetTransaction[]
): boolean {
    const safeEntries = Array.isArray(manualEntries) ? manualEntries : [];
    const safeSameCell = Array.isArray(sameCellProposals) ? sameCellProposals : [];
    const populatedEntries = safeEntries.filter(e => {
        if (!e || e.isPlaceholder) return false;
        const amt = Number(e.amount) || 0;
        const descEmpty = asTrimmedText(e.description) === '';
        return amt !== 0 || !descEmpty;
    });
    const proposalId = asTrimmedText(t?.id);
    if (proposalId && populatedEntries.some(e => asTrimmedText(e.sourceProposalId) === proposalId)) {
        return true;
    }
    const trimmedAppNo = asTrimmedText(t?.approvalNo);
    if (
        trimmedAppNo !== '' &&
        safeSameCell.filter(p => asTrimmedText(p?.approvalNo) === trimmedAppNo).length <= 1 &&
        populatedEntries.some(e => asTrimmedText(e.sourceApprovalNo) === trimmedAppNo)
    ) {
        return true;
    }
    const isTaggedWith = (e: ManualEntryLike, p: BudgetTransaction) => {
        const pAppNo = asTrimmedText(p?.approvalNo);
        return pAppNo !== '' && (
            asTrimmedText(e.description).includes(`[${pAppNo}]`) ||
            asTrimmedText(e.sourceApprovalNo) === pAppNo
        );
    };
    const matchingEntries = safeEntries.filter(e => findManualEntryForProposal(t, [e]) !== null);
    if (matchingEntries.some(e => isTaggedWith(e, t))) return true;

    const otherProposals = safeSameCell.filter(p => p !== t);
    const untaggedEntries = matchingEntries.filter(e => !otherProposals.some(p => isTaggedWith(e, p)));
    const proposalsAheadOfThis = otherProposals
        .slice(0, Math.max(safeSameCell.indexOf(t), 0))
        .filter(p => !matchingEntries.some(e => isTaggedWith(e, p)));
    return proposalsAheadOfThis.length < untaggedEntries.length;
}
