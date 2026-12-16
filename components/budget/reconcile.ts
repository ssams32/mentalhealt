import type { BudgetTransaction } from '../../types';
import type { BudgetDocType } from '../../services/orgConfig';
import { getPlanYear, getTransactionYear, normalizeBudgetItem, normalizeBudgetItemBeforeSuffixOnlyRule, normalizeDepartmentName, resolveTransactionDocType } from './budgetYear';

export interface ReconcileEntry {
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

export interface ReconcilePlan {
    department: string;
    budgetItem: string;
    manualEntries?: ReconcileEntry[];
    year?: number;
}

export type LinkSource = 'linked' | 'tagged' | 'auto';

export interface SpendingRow {
    plan: ReconcilePlan;
    entry: ReconcileEntry;
    amount: number;
    linkSource?: LinkSource;
}

export type ProposalStatus = 'matched' | 'amount-diff' | 'proposal-only';

export interface ProposalRow {
    proposal: BudgetTransaction;
    status: ProposalStatus;
    spendings: SpendingRow[];
    spent: number;
    difference: number;
    hasPlan: boolean;
}

export interface UnlinkedSpendingRow extends SpendingRow {
    suggestions: BudgetTransaction[];
}

export interface ReconcileResult {
    proposals: ProposalRow[];
    unlinkedSpendings: UnlinkedSpendingRow[];
}

export const MANUAL_TRANSACTION_TYPE = '수기입력';
const APPROVAL_TAG = /\[([^\]]+)\]/;
const MAX_SUGGESTIONS = 3;

export const EMPTY_RECONCILE_RESULT: ReconcileResult = {
    proposals: [],
    unlinkedSpendings: [],
};

function asTrimmedText(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (value == null) return '';
    return String(value).trim();
}

const sameCell = (plan: ReconcilePlan, proposal: BudgetTransaction, configuredTeams: string[] = []) => {
    const planItem = normalizeBudgetItem(plan.budgetItem);
    const proposalItem = asTrimmedText(proposal.budgetItem);
    return normalizeDepartmentName(plan.department, configuredTeams) === normalizeDepartmentName(proposal.department, configuredTeams) &&
        planItem !== '' &&
        (planItem === normalizeBudgetItem(proposalItem) || planItem === normalizeBudgetItemBeforeSuffixOnlyRule(proposalItem));
};

function getPlanCellKey(plan: ReconcilePlan, configuredTeams: string[]): string {
    const normItem = normalizeBudgetItem(plan.budgetItem);
    if (!normItem) return '';
    const normDept = normalizeDepartmentName(plan.department, configuredTeams);
    return `${normDept}\u0000${normItem}`;
}

function getProposalCellKeys(proposal: BudgetTransaction, configuredTeams: string[]): string[] {
    const rawItem = asTrimmedText(proposal.budgetItem);
    const normDept = normalizeDepartmentName(proposal.department, configuredTeams);
    const normA = normalizeBudgetItem(rawItem);
    const normB = normalizeBudgetItemBeforeSuffixOnlyRule(rawItem);
    const keys: string[] = [];
    if (normA) keys.push(`${normDept}\u0000${normA}`);
    if (normB && normB !== normA) keys.push(`${normDept}\u0000${normB}`);
    return keys;
}

const isRealEntry = (entry: ReconcileEntry | null | undefined): entry is ReconcileEntry =>
    Boolean(entry) && !entry.isPlaceholder && (Number(entry.amount) !== 0 || asTrimmedText(entry.description) !== '');

const daysBetween = (a: string, b: string) => {
    const diff = Date.parse(asTrimmedText(a)) - Date.parse(asTrimmedText(b));
    return Number.isNaN(diff) ? Number.MAX_SAFE_INTEGER : Math.abs(diff) / 86_400_000;
};

export function linkedApprovalNo(entry: ReconcileEntry | null | undefined): string | null | undefined {
    if (!entry) return undefined;
    if (entry.approvalNo === '') return null;
    if (entry.approvalNo) return asTrimmedText(entry.approvalNo);
    if (entry.sourceApprovalNo) return asTrimmedText(entry.sourceApprovalNo);
    const tag = asTrimmedText(entry.description).match(APPROVAL_TAG);
    return tag ? tag[1].trim() : undefined;
}

export function reconcileBudget(
    year: number,
    transactions: BudgetTransaction[],
    plans: ReconcilePlan[],
    configuredTeams: string[] = [],
    fallbackDocType: BudgetDocType = 'proposal'
): ReconcileResult {
    const proposals = (Array.isArray(transactions) ? transactions : []).filter(
        t =>
            t &&
            t.type !== MANUAL_TRANSACTION_TYPE &&
            getTransactionYear(t) === year &&
            resolveTransactionDocType(t, fallbackDocType) === 'proposal'
    );
    const yearPlans = (Array.isArray(plans) ? plans : []).filter(p => p && getPlanYear(p) === year);

    const planCellKeySet = new Set<string>();
    const planCellKeyByPlan = new Map<ReconcilePlan, string>();
    for (const plan of yearPlans) {
        const key = getPlanCellKey(plan, configuredTeams);
        planCellKeyByPlan.set(plan, key);
        if (key) planCellKeySet.add(key);
    }

    const proposalByNo = new Map<string, BudgetTransaction[]>();
    const proposalsByCellKey = new Map<string, BudgetTransaction[]>();
    const proposalHasPlan = new Map<BudgetTransaction, boolean>();

    for (const p of proposals) {
        const no = asTrimmedText(p.approvalNo);
        if (no) {
            const bucket = proposalByNo.get(no);
            if (bucket) bucket.push(p);
            else proposalByNo.set(no, [p]);
        }
        const cellKeys = getProposalCellKeys(p, configuredTeams);
        let matchedAnyPlan = false;
        for (const ck of cellKeys) {
            if (planCellKeySet.has(ck)) matchedAnyPlan = true;
            const list = proposalsByCellKey.get(ck);
            if (list) list.push(p);
            else proposalsByCellKey.set(ck, [p]);
        }
        proposalHasPlan.set(p, matchedAnyPlan);
    }

    const spendingsByProposal = new Map<BudgetTransaction, SpendingRow[]>(proposals.map(p => [p, []]));
    const autoLinkedProposals = new Set<BudgetTransaction>();
    const unlinked: SpendingRow[] = [];
    const waitingForAutoMatch: SpendingRow[] = [];

    const currentSpentFor = (proposal: BudgetTransaction): number =>
        (spendingsByProposal.get(proposal) || []).reduce((sum, s) => sum + s.amount, 0);

    const selectProposalByApprovalNo = (no: string, row: SpendingRow): BudgetTransaction | undefined => {
        const candidates = proposalByNo.get(no);
        if (!candidates || candidates.length === 0) return undefined;
        if (candidates.length === 1) return candidates[0];

        const cellMatches = candidates.filter(p => sameCell(row.plan, p, configuredTeams));
        const pool = cellMatches.length > 0 ? cellMatches : candidates;

        const exactRemaining = pool.find(p => Number(p.amount) - currentSpentFor(p) === row.amount);
        if (exactRemaining) return exactRemaining;

        const openRemaining = pool.find(p => Number(p.amount) - currentSpentFor(p) > 0);
        if (openRemaining) return openRemaining;

        return pool[0];
    };

    yearPlans.forEach(plan => {
        (Array.isArray(plan.manualEntries) ? plan.manualEntries : []).filter(isRealEntry).forEach(entry => {
            const row: SpendingRow = { plan, entry, amount: Number(entry.amount) || 0 };
            const no = linkedApprovalNo(entry);
            const target = no ? selectProposalByApprovalNo(no, row) : undefined;
            if (target) {
                spendingsByProposal.get(target)!.push({ ...row, linkSource: (entry.approvalNo || entry.sourceApprovalNo) ? 'linked' : 'tagged' });
            } else if (no === null) {
                unlinked.push(row);
            } else {
                waitingForAutoMatch.push(row);
            }
        });
    });

    waitingForAutoMatch
        .sort((a, b) => asTrimmedText(a.entry.date).localeCompare(asTrimmedText(b.entry.date)))
        .forEach(row => {
            const cellKey = planCellKeyByPlan.get(row.plan) || '';
            const cellCandidates = cellKey ? (proposalsByCellKey.get(cellKey) || []) : [];
            const rowDate = asTrimmedText(row.entry.date);
            const target = cellCandidates.find(p =>
                !autoLinkedProposals.has(p) &&
                asTrimmedText(p.date) === rowDate &&
                Number(p.amount) === row.amount
            );
            if (target) {
                autoLinkedProposals.add(target);
                spendingsByProposal.get(target)!.push({ ...row, linkSource: 'auto' });
            } else {
                unlinked.push(row);
            }
        });

    const proposalRows: ProposalRow[] = proposals.map(proposal => {
        const spendings = spendingsByProposal.get(proposal)!;
        const spent = spendings.reduce((sum, s) => sum + s.amount, 0);
        const difference = (Number(proposal.amount) || 0) - spent;
        const status: ProposalStatus = spendings.length === 0 ? 'proposal-only' : difference === 0 ? 'matched' : 'amount-diff';
        return {
            proposal,
            status,
            spendings,
            spent,
            difference,
            hasPlan: Boolean(proposalHasPlan.get(proposal)),
        };
    });

    const remainingByProposal = new Map(proposalRows.map(r => [r.proposal, r.difference]));
    const unlinkedSpendings = [...unlinked]
        .sort((a, b) => asTrimmedText(a.entry.date).localeCompare(asTrimmedText(b.entry.date)))
        .map(row => {
            const cellKey = planCellKeyByPlan.get(row.plan) || '';
            const cellCandidates = cellKey ? (proposalsByCellKey.get(cellKey) || []) : [];
            return {
                ...row,
                suggestions: [...cellCandidates]
                    .sort((a, b) =>
                        Math.abs(remainingByProposal.get(a)! - row.amount) - Math.abs(remainingByProposal.get(b)! - row.amount) ||
                        daysBetween(a.date, row.entry.date) - daysBetween(b.date, row.entry.date))
                    .slice(0, MAX_SUGGESTIONS),
            };
        });

    return { proposals: proposalRows, unlinkedSpendings };
}

export function resolveReconcileResult(
    docType: BudgetDocType,
    year: number,
    transactions: BudgetTransaction[],
    plans: ReconcilePlan[],
    configuredTeams: string[] = []
): ReconcileResult {
    if (docType === 'resolution') return EMPTY_RECONCILE_RESULT;
    return reconcileBudget(year, transactions, plans, configuredTeams, docType);
}
