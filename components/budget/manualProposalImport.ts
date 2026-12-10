import type { BudgetTransaction } from '../../types';
import type { BudgetDocType } from '../../services/orgConfig';
import { parseApprovalDate } from './budgetImport';
import {
    getTransactionYear,
    normalizeDepartmentName,
    resolveTransactionDocType,
} from './budgetYear';

export interface ImportableManualEntry {
    id: string;
    date: string;
    writer: string;
    amount: number;
    description: string;
    isPlaceholder?: boolean;
    approvalNo?: string;
    sourceApprovalNo?: string;
    sourceProposalId?: string;
}

export interface ManualEntryImportRefLike {
    id?: string;
    amount?: number | string;
    description?: string;
    isPlaceholder?: boolean;
    approvalNo?: string;
    sourceApprovalNo?: string;
    sourceProposalId?: string;
}

export interface ProposalImportCandidate {
    proposal: BudgetTransaction;
    alreadyImported: boolean;
}

export interface BuildProposalCandidatesParams {
    transactions: BudgetTransaction[];
    year?: number | null;
    department?: string;
    existingEntries?: ReadonlyArray<ManualEntryImportRefLike>;
    configuredTeams?: string[];
    fallbackDocType?: BudgetDocType;
    searchQuery?: string;
}

export interface ImportProposalsParams<TEntry extends ImportableManualEntry = ImportableManualEntry> {
    currentEntries: TEntry[];
    selectedProposals: BudgetTransaction[];
    writerName: string;
    otherEntries?: ReadonlyArray<ManualEntryImportRefLike>;
    candidatePool?: ReadonlyArray<BudgetTransaction>;
    idFactory?: (proposal: BudgetTransaction, index: number) => string;
}

export interface ImportProposalsResult<TEntry extends ImportableManualEntry = ImportableManualEntry> {
    entries: Array<TEntry | ImportableManualEntry>;
    addedEntries: ImportableManualEntry[];
    skippedProposals: BudgetTransaction[];
}

function isPopulatedManualEntry(entry: ManualEntryImportRefLike | null | undefined): entry is ManualEntryImportRefLike {
    if (!entry) return false;
    if (!entry.isPlaceholder) return true;
    const amount = Number(entry.amount) || 0;
    const hasDescription = Boolean(entry.description && entry.description.trim() !== '');
    return amount !== 0 || hasDescription;
}

export function getImportedProposalApprovalNo(entry: ManualEntryImportRefLike | null | undefined): string {
    if (!isPopulatedManualEntry(entry)) return '';
    return typeof entry.sourceApprovalNo === 'string' ? entry.sourceApprovalNo.trim() : '';
}

function getLinkedApprovalNoForDuplicateCheck(entry: ManualEntryImportRefLike): string {
    if (typeof entry.sourceApprovalNo === 'string' && entry.sourceApprovalNo.trim() !== '') {
        return entry.sourceApprovalNo.trim();
    }
    if (typeof entry.approvalNo === 'string' && entry.approvalNo.trim() !== '') {
        return entry.approvalNo.trim();
    }
    return '';
}

export function computeImportedProposalSet(
    proposals: ReadonlyArray<BudgetTransaction>,
    existingEntries: ReadonlyArray<ManualEntryImportRefLike> = []
): Set<BudgetTransaction> {
    const populatedEntries = existingEntries.filter(isPopulatedManualEntry);
    const importedProposals = new Set<BudgetTransaction>();
    if (proposals.length === 0 || populatedEntries.length === 0) {
        return importedProposals;
    }

    const proposalsById = new Map<string, BudgetTransaction[]>();
    for (const proposal of proposals) {
        if (!proposal || !proposal.id) continue;
        const list = proposalsById.get(proposal.id);
        if (list) list.push(proposal);
        else proposalsById.set(proposal.id, [proposal]);
    }

    const unmatchedCountByApprovalNo = new Map<string, number>();

    for (const entry of populatedEntries) {
        const sourceId = typeof entry.sourceProposalId === 'string' ? entry.sourceProposalId.trim() : '';
        if (sourceId && proposalsById.has(sourceId)) {
            for (const matched of proposalsById.get(sourceId)!) {
                importedProposals.add(matched);
            }
            continue;
        }
        const linkedAppNo = getLinkedApprovalNoForDuplicateCheck(entry);
        if (linkedAppNo) {
            unmatchedCountByApprovalNo.set(linkedAppNo, (unmatchedCountByApprovalNo.get(linkedAppNo) || 0) + 1);
        }
    }

    for (const proposal of proposals) {
        if (!proposal || importedProposals.has(proposal)) continue;
        const appNo = (proposal.approvalNo || '').trim();
        if (!appNo) continue;
        const remaining = unmatchedCountByApprovalNo.get(appNo) || 0;
        if (remaining > 0) {
            importedProposals.add(proposal);
            unmatchedCountByApprovalNo.set(appNo, remaining - 1);
        }
    }

    return importedProposals;
}

export function buildProposalImportCandidates({
    transactions,
    year,
    department,
    existingEntries = [],
    configuredTeams = [],
    fallbackDocType = 'proposal',
    searchQuery = '',
}: BuildProposalCandidatesParams): ProposalImportCandidate[] {
    const targetDepartment = department ? normalizeDepartmentName(department, configuredTeams) : '';
    const hasYearFilter = typeof year === 'number' && Number.isFinite(year);

    const scopedProposals = (Array.isArray(transactions) ? transactions : []).filter((t): t is BudgetTransaction => {
        if (!t || t.type === '수기입력') return false;
        if (resolveTransactionDocType(t, fallbackDocType) !== 'proposal') return false;
        if (hasYearFilter && getTransactionYear(t) !== year) return false;
        if (targetDepartment && normalizeDepartmentName(t.department, configuredTeams) !== targetDepartment) {
            return false;
        }
        return true;
    });

    const importedSet = computeImportedProposalSet(scopedProposals, existingEntries);

    const sortedCandidates: ProposalImportCandidate[] = [...scopedProposals]
        .sort((a, b) =>
            (b.date || '').localeCompare(a.date || '') ||
            (b.approvalNo || '').localeCompare(a.approvalNo || '') ||
            (a.id || '').localeCompare(b.id || '')
        )
        .map(proposal => ({
            proposal,
            alreadyImported: importedSet.has(proposal),
        }));

    const query = searchQuery.trim().toLowerCase();
    if (!query) {
        return sortedCandidates;
    }

    return sortedCandidates.filter(({ proposal }) => {
        const haystacks = [
            proposal.approvalNo || '',
            proposal.description || '',
            proposal.date || '',
            proposal.budgetItem || '',
            proposal.vendor || '',
        ];
        return haystacks.some(value => value.toLowerCase().includes(query));
    });
}

export function createManualEntryFromProposal(
    proposal: BudgetTransaction,
    writerName: string,
    id: string
): ImportableManualEntry {
    const appNo = typeof proposal.approvalNo === 'string' ? proposal.approvalNo.trim() : '';
    const rawDate = typeof proposal.date === 'string' ? proposal.date.trim() : '';
    const resolvedDate = rawDate || (appNo ? parseApprovalDate(appNo) : '');

    return {
        id,
        date: resolvedDate,
        writer: writerName,
        amount: Number(proposal.amount) || 0,
        description: typeof proposal.description === 'string' ? proposal.description : String(proposal.description ?? ''),
        isPlaceholder: false,
        approvalNo: appNo,
        sourceApprovalNo: appNo,
        sourceProposalId: proposal.id || undefined,
    };
}

export function importProposalsIntoManualEntries<TEntry extends ImportableManualEntry = ImportableManualEntry>({
    currentEntries,
    selectedProposals,
    writerName,
    otherEntries = [],
    candidatePool,
    idFactory,
}: ImportProposalsParams<TEntry>): ImportProposalsResult<TEntry> {
    const safeCurrent = Array.isArray(currentEntries) ? currentEntries : [];
    const safeSelected = Array.isArray(selectedProposals) ? selectedProposals : [];
    const addedEntries: ImportableManualEntry[] = [];
    const skippedProposals: BudgetTransaction[] = [];

    if (safeSelected.length === 0) {
        return {
            entries: [...safeCurrent],
            addedEntries,
            skippedProposals,
        };
    }

    const baseTimestamp = Date.now();
    const workingExisting: ManualEntryImportRefLike[] = [...safeCurrent, ...otherEntries];
    const poolForCheck: BudgetTransaction[] = candidatePool && candidatePool.length > 0
        ? Array.from(new Set([...candidatePool, ...safeSelected]))
        : safeSelected;

    for (const proposal of safeSelected) {
        if (!proposal) continue;
        const alreadyImported = computeImportedProposalSet(poolForCheck, workingExisting).has(proposal);
        if (alreadyImported) {
            skippedProposals.push(proposal);
            continue;
        }
        const nextIndex = addedEntries.length;
        const nextId = idFactory
            ? idFactory(proposal, nextIndex)
            : `imported_${baseTimestamp}_${nextIndex}_${Math.random().toString(36).slice(2, 7)}`;
        const created = createManualEntryFromProposal(proposal, writerName, nextId);
        addedEntries.push(created);
        workingExisting.push(created);
    }

    return {
        entries: [...addedEntries, ...safeCurrent],
        addedEntries,
        skippedProposals,
    };
}
