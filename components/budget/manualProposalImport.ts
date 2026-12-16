import type { BudgetTransaction } from '../../types';
import type { BudgetDocType } from '../../services/orgConfig';
import { parseApprovalDate } from './budgetImport';
import {
    normalizeDepartmentName,
    resolveTransactionDocType,
    shortTeamLabel,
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

function asRawText(value: unknown): string {
    if (typeof value === 'string') return value;
    if (value == null) return '';
    return String(value);
}

function asTrimmedText(value: unknown): string {
    return asRawText(value).trim();
}

function isPopulatedManualEntry(entry: ManualEntryImportRefLike | null | undefined): entry is ManualEntryImportRefLike {
    if (!entry) return false;
    if (!entry.isPlaceholder) return true;
    const amount = Number(entry.amount) || 0;
    const hasDescription = asTrimmedText(entry.description) !== '';
    return amount !== 0 || hasDescription;
}

export function getImportedProposalApprovalNo(entry: ManualEntryImportRefLike | null | undefined): string {
    if (!isPopulatedManualEntry(entry)) return '';
    return asTrimmedText(entry.sourceApprovalNo);
}

function getLinkedApprovalNoForDuplicateCheck(entry: ManualEntryImportRefLike): string {
    const sourceAppNo = asTrimmedText(entry.sourceApprovalNo);
    if (sourceAppNo !== '') {
        return sourceAppNo;
    }
    const appNo = asTrimmedText(entry.approvalNo);
    if (appNo !== '') {
        return appNo;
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
        if (!proposal) continue;
        const pid = asTrimmedText(proposal.id);
        if (!pid) continue;
        const list = proposalsById.get(pid);
        if (list) list.push(proposal);
        else proposalsById.set(pid, [proposal]);
    }

    const unmatchedCountByApprovalNo = new Map<string, number>();

    for (const entry of populatedEntries) {
        const sourceId = asTrimmedText(entry.sourceProposalId);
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

    if (unmatchedCountByApprovalNo.size > 0) {
        for (const proposal of proposals) {
            if (!proposal || importedProposals.has(proposal)) continue;
            const appNo = asTrimmedText(proposal.approvalNo);
            if (!appNo) continue;
            const remaining = unmatchedCountByApprovalNo.get(appNo) || 0;
            if (remaining > 0) {
                importedProposals.add(proposal);
                unmatchedCountByApprovalNo.set(appNo, remaining - 1);
            }
        }
    }

    return importedProposals;
}

const proposalSearchHaystackCache = new WeakMap<BudgetTransaction, { teamSig: string; haystack: string }>();

function getProposalSearchHaystack(
    proposal: BudgetTransaction,
    configuredTeams: string[],
    teamSig: string,
    teamAliasesByLabel: Map<string, string[]>
): string {
    const cached = proposalSearchHaystackCache.get(proposal);
    if (cached && cached.teamSig === teamSig) {
        return cached.haystack;
    }
    const rawDept = asRawText(proposal.department);
    const normalizedDept = normalizeDepartmentName(rawDept, configuredTeams);
    const matchingTeams = normalizedDept ? (teamAliasesByLabel.get(normalizedDept) || []) : [];
    const haystack = [
        asRawText(proposal.approvalNo),
        asRawText(proposal.description),
        asRawText(proposal.date),
        rawDept,
        normalizedDept,
        ...matchingTeams,
        asRawText(proposal.budgetItem),
        asRawText(proposal.vendor),
    ]
        .join('\n')
        .toLowerCase();
    proposalSearchHaystackCache.set(proposal, { teamSig, haystack });
    return haystack;
}

export function filterProposalImportCandidates(
    candidates: ReadonlyArray<ProposalImportCandidate>,
    searchQuery: string = '',
    configuredTeams: ReadonlyArray<string> = []
): ProposalImportCandidate[] {
    const query = asTrimmedText(searchQuery).toLowerCase();
    if (!query) {
        return [...candidates];
    }

    const teamList = Array.isArray(configuredTeams) ? [...configuredTeams] : [];
    const teamSig = teamList.join('\u0001');
    const teamAliasesByLabel = new Map<string, string[]>();
    for (const team of teamList) {
        const label = shortTeamLabel(team);
        if (!label) continue;
        const list = teamAliasesByLabel.get(label);
        if (list) list.push(asRawText(team));
        else teamAliasesByLabel.set(label, [asRawText(team)]);
    }

    return candidates.filter(({ proposal }) =>
        Boolean(proposal) &&
        getProposalSearchHaystack(proposal, teamList, teamSig, teamAliasesByLabel).includes(query)
    );
}

export function extractSortedProposals(
    transactions: ReadonlyArray<BudgetTransaction>,
    fallbackDocType: BudgetDocType = 'proposal'
): BudgetTransaction[] {
    const scopedProposals = (Array.isArray(transactions) ? transactions : []).filter((t): t is BudgetTransaction => {
        if (!t || t.type === '수기입력') return false;
        if (resolveTransactionDocType(t, fallbackDocType) !== 'proposal') return false;
        return true;
    });

    return [...scopedProposals].sort((a, b) =>
        asRawText(b.date).localeCompare(asRawText(a.date)) ||
        asRawText(b.approvalNo).localeCompare(asRawText(a.approvalNo)) ||
        asRawText(a.id).localeCompare(asRawText(b.id))
    );
}

export function buildProposalCandidatesFromSorted(
    sortedProposals: ReadonlyArray<BudgetTransaction>,
    existingEntries: ReadonlyArray<ManualEntryImportRefLike> = []
): ProposalImportCandidate[] {
    const importedSet = computeImportedProposalSet(sortedProposals, existingEntries);
    return sortedProposals.map(proposal => ({
        proposal,
        alreadyImported: importedSet.has(proposal),
    }));
}

export function buildProposalImportCandidates({
    transactions,
    existingEntries = [],
    configuredTeams = [],
    fallbackDocType = 'proposal',
    searchQuery = '',
}: BuildProposalCandidatesParams): ProposalImportCandidate[] {
    const sortedProposals = extractSortedProposals(transactions, fallbackDocType);
    const sortedCandidates = buildProposalCandidatesFromSorted(sortedProposals, existingEntries);

    if (!asTrimmedText(searchQuery)) {
        return sortedCandidates;
    }

    return filterProposalImportCandidates(sortedCandidates, searchQuery, configuredTeams);
}

export function createManualEntryFromProposal(
    proposal: BudgetTransaction,
    writerName: string,
    id: string
): ImportableManualEntry {
    const appNo = asTrimmedText(proposal.approvalNo);
    const rawDate = asTrimmedText(proposal.date);
    const resolvedDate = rawDate || (appNo ? parseApprovalDate(appNo) : '');

    return {
        id,
        date: resolvedDate,
        writer: writerName,
        amount: Number(proposal.amount) || 0,
        description: asRawText(proposal.description),
        isPlaceholder: false,
        approvalNo: appNo,
        sourceApprovalNo: appNo,
        sourceProposalId: asTrimmedText(proposal.id) || undefined,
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
        : Array.from(new Set(safeSelected));

    const importedSet = computeImportedProposalSet(poolForCheck, workingExisting);
    const proposalsById = new Map<string, BudgetTransaction[]>();
    const proposalsByApprovalNo = new Map<string, BudgetTransaction[]>();
    const approvalNoCursor = new Map<string, number>();

    for (const item of poolForCheck) {
        if (!item) continue;
        const pid = asTrimmedText(item.id);
        if (pid) {
            const idBucket = proposalsById.get(pid);
            if (idBucket) idBucket.push(item);
            else proposalsById.set(pid, [item]);
        }
        const appNo = asTrimmedText(item.approvalNo);
        if (appNo) {
            const appBucket = proposalsByApprovalNo.get(appNo);
            if (appBucket) appBucket.push(item);
            else proposalsByApprovalNo.set(appNo, [item]);
        }
    }

    for (const proposal of safeSelected) {
        if (!proposal) continue;
        if (importedSet.has(proposal)) {
            skippedProposals.push(proposal);
            continue;
        }
        const nextIndex = addedEntries.length;
        const nextId = idFactory
            ? idFactory(proposal, nextIndex)
            : `imported_${baseTimestamp}_${nextIndex}_${Math.random().toString(36).slice(2, 7)}`;
        const created = createManualEntryFromProposal(proposal, writerName, nextId);
        addedEntries.push(created);

        const sourceId = asTrimmedText(created.sourceProposalId);
        if (sourceId && proposalsById.has(sourceId)) {
            for (const matched of proposalsById.get(sourceId)!) {
                importedSet.add(matched);
            }
        } else {
            const linkedAppNo = getLinkedApprovalNoForDuplicateCheck(created);
            if (linkedAppNo) {
                const appBucket = proposalsByApprovalNo.get(linkedAppNo);
                if (appBucket) {
                    let cursor = approvalNoCursor.get(linkedAppNo) || 0;
                    while (cursor < appBucket.length && importedSet.has(appBucket[cursor])) {
                        cursor += 1;
                    }
                    if (cursor < appBucket.length) {
                        importedSet.add(appBucket[cursor]);
                        approvalNoCursor.set(linkedAppNo, cursor + 1);
                    }
                }
            }
        }
    }

    return {
        entries: [...addedEntries, ...safeCurrent],
        addedEntries,
        skippedProposals,
    };
}

export function undoImportedManualEntries<TEntry extends { id: string }>(
    entries: ReadonlyArray<TEntry>,
    importedEntryIds: ReadonlySet<string>
): { entries: TEntry[]; removedIds: string[] } {
    if (!Array.isArray(entries) || importedEntryIds.size === 0) {
        return {
            entries: Array.isArray(entries) ? [...entries] : [],
            removedIds: [],
        };
    }

    const nextEntries: TEntry[] = [];
    const removedIds: string[] = [];

    for (const entry of entries) {
        if (entry && importedEntryIds.has(entry.id)) {
            removedIds.push(entry.id);
        } else {
            nextEntries.push(entry);
        }
    }

    return {
        entries: nextEntries,
        removedIds,
    };
}
