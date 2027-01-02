import {
    collapseSuspectedDuplicates,
    deduplicateReferrals,
    findSuspectedDuplicateMatches,
    getReferralKey,
    getReferralLookupId,
    isPlaceholderRefNo,
    isSummaryReferral,
    mergeFullReferralIntoList,
    mergeFullReferralsIntoList,
    normalizeFullReferral,
} from '../../utils/clientIdentity';
import { confirmLeaveWithUnsavedChanges } from '../../utils/unsavedChanges';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { Referral, User, Team, Attachment } from '../../types';
import { CRI_LEVELS } from '../../constants';
import { getTeams, getTeamCode, getSubTeamParent } from '../../services/orgConfig';
import * as XLSX from 'xlsx-js-style';
import { Search, CheckCircle2, AlertCircle, User as UserIcon, Plus, FileText, X, Download, Trash2, RotateCcw, Monitor, UserCheck, Check, ChevronLeft, Printer, Loader2 } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import ReferralFormModal from './ReferralFormModal';
import FilePreviewModal from '../common/FilePreviewModal';
import ReferralEditor from './ReferralEditor';
import { compareReferralsByRequestDate } from './referralSort';
import { sanitizeExcelCell, sanitizeWorksheetStrings } from '../../utils/excelSanitize';
import { todayKST } from '../../utils/date';
import { matchesStatusFilter } from './referralStatusFilter';
import { isDesktopViewport } from './referralViewport';

// --- UI Helpers ---
const CRI_TONES: Record<string, string> = {
    a: 'bg-rose-50 text-rose-700 border-rose-200',
    b: 'bg-amber-50 text-amber-800 border-amber-200',
    c: 'bg-slate-100 text-slate-700 border-slate-200',
    d: 'bg-slate-100 text-slate-600 border-slate-200',
    e: 'bg-slate-100 text-slate-500 border-slate-200',
};

const getCriBadgeTone = (level?: string) => {
    const key = (level || 'c').toLowerCase();
    return CRI_TONES[key] || CRI_TONES.c;
};

const getAssigneeTone = (name?: string) => {
    if (!name || name === '미지정') return 'text-amber-800 bg-amber-50';
    return 'text-slate-700 bg-slate-100';
};

interface ReferralDashboardV2Props {
    allReferrals: Referral[];
    setAllReferrals: React.Dispatch<React.SetStateAction<Referral[]>>;
    unregisteredCandidates: Referral[];
    setUnregisteredCandidates: React.Dispatch<React.SetStateAction<Referral[]>>;
    currentUser: User;
    selectedTeam: Team | 'all';
    setSelectedTeam: (team: Team | 'all') => void;
    users: User[];
    onUpdateReferral: (updatedReferral: Referral, originalRefNo?: string, options?: { silent?: boolean }) => Promise<Referral | void> | void;
    onAddNewReferral: (newReferral: Omit<Referral, 'refNo' | 'clientId'>) => Promise<Referral>;
    // Pre-filled data to auto-open the new referral form (from SA transfer)
    initialFormData?: Partial<Omit<Referral, 'refNo' | 'clientId'>> | null;
    onInitialFormConsumed?: () => void;
    isLoading?: boolean;
    onOpenMhisTransfer?: (referral: Referral) => void;
    onCancelMhisQueue?: (queueId: string, referral: Referral) => void;
    onOpenOcroOrganizer?: (referral: Referral) => void;
    showToast: (message: string) => void;
}

const ReferralDashboardV2: React.FC<ReferralDashboardV2Props> = ({
    allReferrals,
    setAllReferrals,
    unregisteredCandidates,
    setUnregisteredCandidates,
    currentUser,
    selectedTeam,
    setSelectedTeam,
    users,
    onUpdateReferral,
    onAddNewReferral,
    initialFormData,
    onInitialFormConsumed,
    isLoading = false,
    onOpenMhisTransfer,
    onCancelMhisQueue,
    onOpenOcroOrganizer,
    showToast,
}) => {
    // --- State: Filters ---
    const [searchTerm, setSearchTerm] = useState('');
    const [assigneeSearch, setAssigneeSearch] = useState('');
    const [criFilter, setCriFilter] = useState<'all' | 'a' | 'b' | 'c' | 'd' | 'e'>('all');
    const [statusFilter, setStatusFilter] = useState<'all' | 'ongoing' | 'closed'>(() => {
        try {
            return localStorage.getItem('referral_hide_closed') === '1' ? 'ongoing' : 'all';
        } catch {
            return 'all';
        }
    });
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [referralPathFilter, setReferralPathFilter] = useState('all');
    const [viewMode, setViewMode] = useState<'standard' | 'unregistered' | 'trash'>('standard');
    const [selectedRefNos, setSelectedRefNos] = useState<Set<string>>(new Set());
    const unregisteredRef = useRef<Referral[]>(unregisteredCandidates);
    useEffect(() => {
        unregisteredRef.current = unregisteredCandidates;
    }, [unregisteredCandidates]);

    // [의뢰관리 정책] 모든 실무 직원이 전체팀 및 타 부서 필터를 자유롭게 선택하여 조회 가능
    const canSelectTeam = true;

    // [New] South Branch Filter Toggle
    const [showBranch, setShowBranch] = useState(true);
    const branchTeam = getSubTeamParent();

    const handleToggleHideClosed = () => {
        const next = statusFilter === 'ongoing' ? 'all' : 'ongoing';
        setStatusFilter(next);
        try {
            localStorage.setItem('referral_hide_closed', next === 'ongoing' ? '1' : '0');
        } catch {
        }
    };

    // --- State: Selection ---
    const [selectedReferralKey, setSelectedReferralKey] = useState<string | null>(null);
    const [requestedReferralId, setRequestedReferralId] = useState<string | null>(null);
    const [autoSelectFirst, setAutoSelectFirst] = useState(true);

    // --- State: Modals & Editing ---
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [isAttachmentModalOpen, setIsAttachmentModalOpen] = useState(false);
    const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
    const [includeCounselingRecords, setIncludeCounselingRecords] = useState(false);
    // Pre-filled data for transfer from SA page
    const [transferPrefill, setTransferPrefill] = useState<Partial<Referral> | null>(null);

    // Auto-open form or select referral when initialFormData is injected from outside (SA transfer or notification)
    useEffect(() => {
        if (initialFormData) {
            const anyData = initialFormData as any;
            if (anyData.targetReferralId || (anyData.referralId && !anyData.name)) {
                const targetId = anyData.targetReferralId || anyData.referralId;
                setRequestedReferralId(String(targetId));
                if (onInitialFormConsumed) onInitialFormConsumed();
                return;
            }
            console.log("[ReferralDashboardV2] Detected pending transfer data:", initialFormData.name);
            setTransferPrefill(initialFormData as any);
            setIsAddModalOpen(true);
            if (onInitialFormConsumed) {
                onInitialFormConsumed();
            }
        }
    }, [initialFormData, onInitialFormConsumed]);

    const [previewFile, setPreviewFile] = useState<Attachment | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [detailLoadError, setDetailLoadError] = useState<string | null>(null);
    const [detailReloadTick, setDetailReloadTick] = useState(0);
    const [isHydratingPrint, setIsHydratingPrint] = useState(false);

    // --- State: Trash Can ---
    const [isTrashOpen, setIsTrashOpen] = useState(false);
    const [trashItems, setTrashItems] = useState<Referral[]>([]);

    const uniqueAllReferrals = useMemo(
        () => deduplicateReferrals(allReferrals),
        [allReferrals],
    );

    const findOriginalReferral = useCallback((copy: Referral) =>
        (copy.referralId && allReferrals.find(r => r.referralId === copy.referralId))
        || (copy.refNo && !isPlaceholderRefNo(copy.refNo) && allReferrals.find(r => r.refNo === copy.refNo))
        || (copy.clientId && allReferrals.find(r => r.clientId === copy.clientId && (r.requestDate || '') === (copy.requestDate || '')))
        || (copy.clientId && allReferrals.find(r => r.clientId === copy.clientId))
        || undefined,
    [allReferrals]);

    const uniqueUnregistered = useMemo(() => {
        const fromOldCopies = unregisteredCandidates.map(copy => findOriginalReferral(copy) || copy);
        const flagged = allReferrals.filter(r => r.isUnregistered);
        const seen = new Set<Referral>();
        return [...flagged, ...fromOldCopies].filter(r => {
            if (seen.has(r)) return false;
            seen.add(r);
            return r.isUnregistered !== false;
        });
    }, [unregisteredCandidates, allReferrals, findOriginalReferral]);

    const activeDataset = useMemo(() => {
        if (viewMode === 'trash') return trashItems;
        if (viewMode === 'unregistered') return uniqueUnregistered;
        return uniqueAllReferrals;
    }, [viewMode, uniqueAllReferrals, uniqueUnregistered, trashItems]);

    const filteredReferrals = useMemo(() => {
        const baseReferrals = viewMode === 'standard'
            ? collapseSuspectedDuplicates(activeDataset)
            : activeDataset;

        return baseReferrals
            .filter(r => {
                const isBranch = Boolean(branchTeam) && r.team === branchTeam;
                let teamMatch = true;

                if (selectedTeam !== 'all') {
                    if (getTeams().includes(selectedTeam)) {
                        if (showBranch) {
                            teamMatch = r.team === selectedTeam || (isBranch && r.subTeam === selectedTeam);
                        } else {
                            teamMatch = r.team === selectedTeam;
                        }
                    } else {
                        teamMatch = r.team === selectedTeam;
                    }
                }

                const searchMatch = !searchTerm ||
                    (r.name && r.name.includes(searchTerm)) ||
                    (r.refNo && r.refNo.includes(searchTerm)) ||
                    (r.requestAgency && r.requestAgency.includes(searchTerm)) ||
                    (r.assignee && r.assignee.includes(searchTerm)) ||
                    (r.referralPath && r.referralPath.includes(searchTerm)) ||
                    (/\d{3,}/.test(searchTerm.replace(/\D/g, '')) && String(r.phone || '').replace(/\D/g, '').includes(searchTerm.replace(/\D/g, '')));

                const assigneeMatch = !assigneeSearch || (r.assignee && r.assignee.includes(assigneeSearch));

                const criMatch = criFilter === 'all' || r.criLevel === criFilter;
                const statusMatch = matchesStatusFilter(r, statusFilter);

                const dateMatch = (!startDate || r.requestDate >= startDate) && (!endDate || r.requestDate <= endDate);
                const pathMatch = referralPathFilter === 'all' || (r.referralPath && r.referralPath === referralPathFilter);

                return teamMatch && searchMatch && assigneeMatch && criMatch && statusMatch && dateMatch && pathMatch;
            })
            .sort(compareReferralsByRequestDate);
    }, [activeDataset, viewMode, selectedTeam, searchTerm, assigneeSearch, criFilter, statusFilter, startDate, endDate, referralPathFilter, showBranch, branchTeam]);

    const activeReferral = useMemo(() => {
        if (!selectedReferralKey) return null;
        return activeDataset.find(r => getReferralKey(r) === selectedReferralKey) || null;
    }, [activeDataset, selectedReferralKey]);

    const hydrateReferrals = useCallback(async (targets: Referral[]): Promise<Referral[]> => {
        const summaries = targets.filter(r => isSummaryReferral(r) && Boolean(getReferralLookupId(r)));
        if (summaries.length === 0) return targets;
        const loaded = await Promise.all(
            summaries.map(r => apiClient.getReferral(getReferralLookupId(r)))
        );
        setAllReferrals(prev => mergeFullReferralsIntoList(prev, loaded));
        setUnregisteredCandidates(prev => mergeFullReferralsIntoList(prev, loaded));
        return mergeFullReferralsIntoList(targets, loaded);
    }, [setAllReferrals, setUnregisteredCandidates]);

    useEffect(() => {
        if (!activeReferral || !isSummaryReferral(activeReferral) || viewMode === 'trash') {
            setDetailLoadError(null);
            return;
        }
        const lookupId = getReferralLookupId(activeReferral);
        if (!lookupId) return;
        let active = true;
        setDetailLoadError(null);
        apiClient.getReferral(lookupId)
            .then(full => {
                if (!active) return;
                setAllReferrals(prev => mergeFullReferralIntoList(prev, full));
                setUnregisteredCandidates(prev => mergeFullReferralIntoList(prev, full));
            })
            .catch((err: any) => {
                if (!active) return;
                setDetailLoadError(err?.message || '상세 정보를 불러오지 못했습니다.');
            });
        return () => { active = false; };
    }, [activeReferral, viewMode, detailReloadTick, setAllReferrals, setUnregisteredCandidates]);

    const siblingDuplicateReferrals = useMemo(() => {
        if (viewMode !== 'standard' || !activeReferral) return [];
        const activeKey = getReferralKey(activeReferral);
        return findSuspectedDuplicateMatches(activeReferral, uniqueAllReferrals)
            .filter(r => getReferralKey(r) !== activeKey);
    }, [viewMode, activeReferral, uniqueAllReferrals]);

    const findReferralByAnyId = useCallback((list: Referral[], id: string): Referral | undefined =>
        list.find(r => r.referralId === id)
        || list.find(r => r.clientId === id)
        || list.find(r => r.refNo === id),
    []);

    useEffect(() => {
        if (!requestedReferralId) return;
        const registered = findReferralByAnyId(uniqueAllReferrals, requestedReferralId);
        const unregistered = registered ? undefined : findReferralByAnyId(uniqueUnregistered, requestedReferralId);
        const found = registered || unregistered;
        if (found) {
            setViewMode(registered ? 'standard' : 'unregistered');
            setSelectedReferralKey(getReferralKey(found));
            setRequestedReferralId(null);
        } else if (!isLoading) {
            setRequestedReferralId(null);
            setSelectedReferralKey(null);
            setAutoSelectFirst(false);
            showToast('해당 의뢰를 목록에서 찾을 수 없습니다. 삭제되었거나 조회 권한이 없을 수 있습니다.');
        }
    }, [requestedReferralId, uniqueAllReferrals, uniqueUnregistered, isLoading, findReferralByAnyId, getReferralKey, showToast]);

    const changeViewMode = useCallback((mode: 'standard' | 'unregistered' | 'trash') => {
        setViewMode(mode);
        setSelectedReferralKey(null);
        setRequestedReferralId(null);
        setAutoSelectFirst(true);
    }, []);

    const selectedReferrals = useMemo(() => {
        return allReferrals.filter(r => selectedRefNos.has(getReferralKey(r)));
    }, [allReferrals, selectedRefNos, getReferralKey]);

    useEffect(() => {
        if (selectedReferralKey || requestedReferralId || !autoSelectFirst) return;
        if (filteredReferrals.length === 0) return;
        if (!isDesktopViewport(window.matchMedia?.bind(window))) return;
        setSelectedReferralKey(getReferralKey(filteredReferrals[0]));
    }, [filteredReferrals, selectedReferralKey, requestedReferralId, autoSelectFirst, getReferralKey]);

    useEffect(() => {
        if (viewMode === 'trash') {
            setIsProcessing(true);
            apiClient.getTrash()
                .then(data => setTrashItems(data))
                .catch(console.error)
                .finally(() => setIsProcessing(false));
        }
    }, [viewMode]);

    // --- Handlers ---
    const handleFieldChange = useCallback(async (refNo: string, field: keyof Referral, value: any) => {
        const target = activeDataset.find(r => r.refNo === refNo);
        if (target) {
            const updated = { ...target, [field]: value };
            if (viewMode === 'standard' || findOriginalReferral(target)) {
                try {
                    await onUpdateReferral(updated);
                } catch (e) {
                    console.error('Failed to update referral field', e);
                }
            } else {
                try {
                    const latestCandidate = unregisteredRef.current.find(c => c.refNo === refNo) || target;
                    const targetId = latestCandidate.referralId || latestCandidate.refNo || latestCandidate.clientId || refNo;
                    const res = await apiClient.patchUnregistered(targetId, {
                        [field]: value,
                        ...(latestCandidate.version !== undefined ? { version: latestCandidate.version } : {}),
                    });
                    const savedRecord = res?.data || res?.record || updated;
                    unregisteredRef.current = unregisteredRef.current.map(c => c.refNo === refNo ? savedRecord : c);
                    setUnregisteredCandidates(prev => prev.map(c => c.refNo === refNo ? savedRecord : c));
                } catch (e: any) {
                    console.error("Failed to update unregistered candidate", e);
                    showToast(e?.status === 409 ? '다른 직원이 먼저 수정한 항목입니다. 새로고침 후 다시 시도해주세요.' : '미등록 대상자 정보 저장에 실패했습니다.');
                }
            }
        }
    }, [activeDataset, viewMode, onUpdateReferral, setUnregisteredCandidates, findOriginalReferral]);

    const handleMoveToUnregistered = async (referral: Referral) => {
        if (isProcessing) return;
        if (!window.confirm(`'${referral.name}'을(를) 미등록 대장(모니터링)으로 표시하시겠습니까?\n('미등록' 탭에서 모아 보게 되며, 의뢰 기록은 그대로 유지됩니다.)`)) return;

        setIsProcessing(true);
        try {
            let finalRefNo = referral.refNo;
            let isIdGenerated = false;

            if (!finalRefNo || finalRefNo === 'NO ID') {
                const teamCode = getTeamCode(referral.team);
                const now = new Date();
                const yearYY = now.getFullYear().toString().slice(-2);
                const currentYearPrefix = `${teamCode}-${yearYY}-`;

                const existingIds = allReferrals
                    .map(r => r.refNo)
                    .filter(refNo => refNo && refNo.startsWith(currentYearPrefix))
                    .map(refNo => parseInt(refNo.split('-')[2], 10))
                    .filter(num => !isNaN(num));

                const maxId = existingIds.length > 0 ? Math.max(...existingIds) : 0;
                finalRefNo = `${currentYearPrefix}${String(maxId + 1).padStart(3, '0')}`;
                isIdGenerated = true;
            }

            const generatedReferralId = referral.referralId || `ref_unreg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const updatedReferral: Referral = {
                ...referral,
                referralId: generatedReferralId,
                refNo: finalRefNo,
                clientId: referral.clientId || `C${Date.now()}`,
                isUnregistered: true
            };

            const res = isIdGenerated
                ? await apiClient.createReferral(updatedReferral)
                : await apiClient.updateReferral(updatedReferral);
            const savedReferral: Referral = res?.data || updatedReferral;

            const isSameTargetReferral = (candidate: Referral) => {
                if (referral.referralId && candidate.referralId) {
                    return candidate.referralId === referral.referralId;
                }
                if (referral.refNo && candidate.refNo) {
                    return candidate.refNo === referral.refNo;
                }
                if (referral.clientId && candidate.clientId) {
                    return candidate.clientId === referral.clientId;
                }
                return candidate === referral;
            };

            setAllReferrals(prev => prev.map(r => isSameTargetReferral(r) ? savedReferral : r));

            alert(`'${referral.name}'님이 미등록 대장(모니터링)으로 이동되었습니다.${isIdGenerated ? `\n(ID가 없어 ${finalRefNo} 번호를 자동 발급했습니다.)` : ''}`);
        } catch (error: any) {
            console.error('Failed to move to unregistered', error);
            const errorMsg = String(error.message || error);
            if (errorMsg.includes('404')) {
                alert('서버 업데이트가 반영되지 않았습니다.\n(npm run dev 창이 아닌 node server.js 검은창을 껐다가 다시 켜주세요!)');
            } else {
                alert(`이동에 실패했습니다.\n사유: ${errorMsg}`);
            }
        } finally {
            setIsProcessing(false);
        }
    };

    const handleDeleteReferral = async (id: string, referral?: Referral | null) => {
        if (isProcessing) return;

        let deleteId = referral?.clientId || id;
        if ((!deleteId || deleteId === 'NO ID') && referral?.refNo) {
            deleteId = referral.refNo;
        }

        setIsProcessing(true);
        try {
            await apiClient.deleteReferral(deleteId);

            if (referral) {
                const targetKey = getReferralKey(referral);
                setAllReferrals(prev => prev.filter(r => getReferralKey(r) !== targetKey));
                setUnregisteredCandidates(prev => prev.filter(c => getReferralKey(c) !== targetKey));
            } else {
                setAllReferrals(prev => prev.filter(r => r.refNo !== deleteId && r.clientId !== deleteId));
                setUnregisteredCandidates(prev => prev.filter(c => c.refNo !== deleteId && c.clientId !== deleteId));
            }

            if (referral && selectedReferralKey === getReferralKey(referral)) {
                setSelectedReferralKey(null);
            }
            alert('삭제되었습니다.');
        } catch (error) {
            console.error('Delete failed', error);
            alert('삭제에 실패했습니다.');
        } finally {
            setIsProcessing(false);
        }
    };

    const handleRestoreToRegistry = async (candidate: Referral) => {
        if (!window.confirm(`'${candidate.name}'의 미등록 관리 상태를 해제하시겠습니까?`)) return;

        try {
            const baseCandidate = findOriginalReferral(candidate) || candidate;
            const updatedReferral = { ...baseCandidate, isUnregistered: false };
            let savedRecord: Referral = updatedReferral;
            try {
                const submissionData = { ...updatedReferral };
                if (!submissionData.assignee && (submissionData as any).counselor) {
                    submissionData.assignee = (submissionData as any).counselor;
                }

                const updateRes = await apiClient.updateReferral(submissionData);
                if (updateRes?.data) {
                    savedRecord = normalizeFullReferral(updateRes.data);
                }
            } catch (updateErr: any) {
                const errorMsg = String(updateErr.message || updateErr);
                if (errorMsg.includes('404') || errorMsg.includes('not found')) {
                    console.warn("Master record missing, recreating during restore...");
                    const recreated = await onAddNewReferral(normalizeFullReferral(updatedReferral) as any);
                    if (recreated) savedRecord = normalizeFullReferral(recreated);
                } else {
                    throw updateErr;
                }
            }

            await apiClient.deleteUnregistered(candidate.clientId || candidate.refNo);

            const candidateKey = getReferralKey(candidate);
            setAllReferrals(prev => {
                const exists = prev.some(r => getReferralKey(r) === candidateKey);
                if (exists) {
                    return prev.map(r => getReferralKey(r) === candidateKey ? savedRecord : r);
                }
                return [savedRecord, ...prev];
            });
            setUnregisteredCandidates(prev => prev.filter(c => getReferralKey(c) !== candidateKey));

            alert('관리 상태가 해제되었습니다.');
        } catch (e) {
            console.error("Restore operation failed", e);
            alert('해제 중 오류가 발생했습니다.');
        }
    };

    const toggleSelectAll = useCallback(() => {
        if (selectedRefNos.size === filteredReferrals.length && filteredReferrals.length > 0) {
            setSelectedRefNos(new Set());
        } else {
            setSelectedRefNos(new Set(filteredReferrals.map(r => getReferralKey(r))));
        }
    }, [selectedRefNos, filteredReferrals, getReferralKey]);

    const toggleSelect = useCallback((refNo: string) => {
        setSelectedRefNos(prev => {
            const next = new Set(prev);
            if (next.has(refNo)) next.delete(refNo);
            else next.add(refNo);
            return next;
        });
    }, []);

    const handleClosePrintModal = useCallback(() => {
        setIsPrintModalOpen(false);
        setIncludeCounselingRecords(false);
    }, []);

    useEffect(() => {
        if (!isPrintModalOpen || !includeCounselingRecords) return;
        if (!selectedReferrals.some(isSummaryReferral)) return;
        hydrateReferrals(selectedReferrals).catch(() => {});
    }, [isPrintModalOpen, includeCounselingRecords, selectedReferrals, hydrateReferrals]);

    const handlePrintSelected = useCallback(async () => {
        if (selectedReferrals.length === 0 || isHydratingPrint) return;
        if (includeCounselingRecords && selectedReferrals.some(isSummaryReferral)) {
            setIsHydratingPrint(true);
            try {
                await hydrateReferrals(selectedReferrals);
            } catch (err: any) {
                showToast(err?.message || '출력할 상담기록을 불러오지 못했습니다.');
                setIsHydratingPrint(false);
                return;
            }
            setIsHydratingPrint(false);
        }
        setIsPrintModalOpen(false);
        setTimeout(() => {
            requestAnimationFrame(() => {
                window.print();
            });
        }, 0);
    }, [selectedReferrals, isHydratingPrint, includeCounselingRecords, hydrateReferrals, showToast]);

    const handleExportReplyForm = async (referrals: Referral[], exportScope: string = '선택') => {
        if (referrals.length === 0) return;
        try {
            const needsHydration = referrals.some(r => isSummaryReferral(r) && !r.latestNote && (r.noteCount ?? 0) > 0);
            const exportReferrals = needsHydration ? await hydrateReferrals(referrals) : referrals;
            const headers = [
                '연번', '이름', '성별', '생년월일(나이)', '주소', '연락처', '의뢰일', '의뢰기관', '의뢰자', '상담 및 개입내용', '조치결과', '지역', '담당자', '회신 여부'
            ];

            const rows = exportReferrals.map((r, index) => {
                let noteContent = r.latestNote || '-';
                if (noteContent === '-' && r.notes && r.notes.length > 0) {
                    const sortedNotes = [...r.notes].sort((a, b) =>
                        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
                    );
                    noteContent = sortedNotes[0].content || '-';
                }

                return [
                    sanitizeExcelCell((index + 1).toString()),
                    sanitizeExcelCell(r.name),
                    sanitizeExcelCell(r.gender === '여성' ? '여' : r.gender === '남성' ? '남' : r.gender),
                    sanitizeExcelCell(r.age),
                    sanitizeExcelCell(r.address || '-'),
                    sanitizeExcelCell(r.phone || '-'),
                    sanitizeExcelCell(r.requestDate),
                    sanitizeExcelCell(r.requestAgency),
                    sanitizeExcelCell(r.requestorName || '-'),
                    sanitizeExcelCell(noteContent),
                    sanitizeExcelCell(r.actionResult || '-'),
                    sanitizeExcelCell(r.region),
                    sanitizeExcelCell(r.assignee),
                    sanitizeExcelCell(r.replyStatus || (r.reply ? '회신완료' : '회신예정'))
                ];
            });

            const currentYear = new Date().getFullYear();
            const wsData = [
                [`${currentYear}년 회신 대상자 현황`],
                [],
                headers,
                ...rows
            ];

            const ws = XLSX.utils.aoa_to_sheet(wsData);
            sanitizeWorksheetStrings(ws as any);

            ws['!rows'] = [
                { hpt: 35 },
                { hpt: 10 },
                { hpt: 25 },
                ...rows.map(row => {
                    const note = String(row[9] || '');
                    const lines = note.split('\n').length;
                    const charLines = Math.ceil(note.length / 45);
                    const estimatedLines = Math.max(lines, charLines);
                    return { hpt: Math.max(25, estimatedLines * 15 + 10) };
                })
            ];

            const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');

            for (let R = range.s.r; R <= range.e.r; ++R) {
                for (let C = range.s.c; C <= range.e.c; ++C) {
                    const cellRef = XLSX.utils.encode_cell({ r: R, c: C });
                    if (!ws[cellRef]) continue;

                    ws[cellRef].s = {
                        font: { name: '맑은 고딕', sz: 10 },
                        alignment: { vertical: 'center', horizontal: 'center', wrapText: true },
                        border: {
                            top: { style: 'thin', color: { rgb: "000000" } },
                            bottom: { style: 'thin', color: { rgb: "000000" } },
                            left: { style: 'thin', color: { rgb: "000000" } },
                            right: { style: 'thin', color: { rgb: "000000" } }
                        }
                    };

                    if (R === 0) {
                        ws[cellRef].s = {
                            font: { name: '맑은 고딕', sz: 20, bold: true },
                            alignment: { vertical: 'center', horizontal: 'center' },
                            border: {}
                        };
                    }

                    if (R === 2) {
                        ws[cellRef].s.fill = { fgColor: { rgb: "FFFFCC" } };
                        ws[cellRef].s.font.bold = true;
                    }

                    if (R > 2) {
                        if (C === 4 || C === 9) {
                            ws[cellRef].s.alignment.horizontal = 'left';
                        }
                    }
                }
            }

            ws['!merges'] = [
                { s: { r: 0, c: 0 }, e: { r: 0, c: headers.length - 1 } }
            ];

            ws['!cols'] = [
                { wch: 6 }, { wch: 12 }, { wch: 6 }, { wch: 16 }, { wch: 30 },
                { wch: 16 }, { wch: 13 }, { wch: 22 }, { wch: 10 }, { wch: 65 },
                { wch: 13 }, { wch: 10 }, { wch: 10 }, { wch: 10 }
            ];

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "회신서");

            const fileName = referrals.length === 1
                ? `${currentYear}년_회신서_${referrals[0].name}_${referrals[0].refNo}.xlsx`
                : `${currentYear}년_통합_회신서_${referrals.length}명_${todayKST()}.xlsx`;

            XLSX.writeFile(wb, fileName);

            // [Track B] 다운로드 감사 로그 기록
            try {
                const logDetails = `의뢰대장 엑셀 다운로드 [${exportScope} ${referrals.length}건] (팀: ${selectedTeam}, 검색: "${searchTerm || '없음'}")`;
                await apiClient.logActivity('의뢰 관리', '엑셀 내보내기', logDetails);
            } catch (logErr) {
                console.warn('감사 로그 전송 실패:', logErr);
            }

            alert(`${referrals.length}명의 회신서가 안전한 양식으로 다운로드되었습니다.`);
        } catch (error) {
            console.error('Excel export failed:', error);
            alert('엑셀 파일 생성 중 오류가 발생했습니다.');
        }
    };

    // --- Components ---

    // 1. Sidebar / List View
    const renderSidebarList = () => (
        <div className={`flex flex-col bg-white border-r border-slate-200 h-full shrink-0 ${selectedReferralKey ? 'w-0 hidden lg:w-[440px] lg:flex' : 'w-full lg:w-[440px] flex'}`}>
            {/* List Header & Filters */}
            <div className="flex-none px-6 py-4 space-y-3 border-b border-slate-200 bg-white sticky top-0 z-10">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2">
                        <span>의뢰 목록</span>
                        <span className="text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-1 rounded tabular-nums">{filteredReferrals.length}</span>
                    </h2>
                    <div className="flex gap-1 bg-slate-100 p-1 rounded" role="group" aria-label="의뢰 목록 보기 모드">
                        <button
                            type="button"
                            onClick={() => changeViewMode('standard')}
                            className={`px-2 py-1 rounded transition-colors flex items-center gap-1 font-semibold text-xs ${viewMode === 'standard' ? 'bg-teal-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                            title="의뢰대장"
                        >
                            <UserCheck size={14} className="shrink-0" />
                            <span>대장</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => changeViewMode('unregistered')}
                            className={`px-2 py-1 rounded transition-colors flex items-center gap-1 font-semibold text-xs ${viewMode === 'unregistered' ? 'bg-teal-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                            title="미등록 관리"
                        >
                            <Monitor size={14} className="shrink-0" />
                            <span>미등록</span>
                        </button>
                        {currentUser?.role === 'admin' && (
                            <button
                                type="button"
                                onClick={() => changeViewMode('trash')}
                                className={`px-2 py-1 rounded transition-colors flex items-center gap-1 font-semibold text-xs ${viewMode === 'trash' ? 'bg-teal-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
                                title="휴지통"
                            >
                                <Trash2 size={14} className="shrink-0" />
                                <span>휴지통</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* Search Bar */}
                <div className="relative text-slate-400 focus-within:text-slate-700">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" size={15} />
                    <input
                        className="w-full pl-10 pr-3 py-2 bg-white border border-slate-200 rounded text-xs font-medium text-slate-900 outline-none focus:border-teal-700 transition-colors placeholder:text-slate-400"
                        placeholder="이름, 번호, 기관, 담당자 검색"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                </div>

                {/* Quick Filters */}
                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={selectedTeam}
                        disabled={!canSelectTeam}
                        onChange={(e) => setSelectedTeam(e.target.value as any)}
                        title={!canSelectTeam ? `부서 선택 권한이 제한되어 소속팀(${currentUser?.team || '지정팀'})으로 고정됩니다.` : '팀 선택'}
                        className={`px-3 py-1 bg-white border border-slate-200 rounded text-xs font-medium text-slate-700 focus:border-teal-700 outline-none min-w-[88px] ${!canSelectTeam ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : ''}`}
                    >
                        {canSelectTeam && <option value="all">전체 팀</option>}
                        {getTeams().map(t => <option key={t} value={t}>{t}</option>)}
                    </select>

                    <select
                        value={criFilter}
                        onChange={(e) => setCriFilter(e.target.value as any)}
                        className="px-3 py-1 bg-white border border-slate-200 rounded text-xs font-medium text-slate-700 focus:border-teal-700 outline-none min-w-[96px]"
                    >
                        <option value="all">위험도 전체</option>
                        {Object.entries(CRI_LEVELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>

                    <button
                        type="button"
                        role="switch"
                        aria-checked={statusFilter === 'ongoing'}
                        onClick={handleToggleHideClosed}
                        className="ml-auto flex items-center gap-2 px-1 py-1 whitespace-nowrap text-xs font-medium text-slate-700 focus-visible:outline-none rounded"
                    >
                        <span>개입중만 보기</span>
                        <span className={`relative inline-flex h-6 w-10 p-1 shrink-0 items-center rounded transition-colors ${statusFilter === 'ongoing' ? 'bg-teal-700' : 'bg-slate-300'}`}>
                            <span className={`inline-block h-4 w-4 transform rounded bg-white transition-transform ${statusFilter === 'ongoing' ? 'translate-x-4' : 'translate-x-0'}`} />
                        </span>
                    </button>
                </div>
                {statusFilter === 'ongoing' && (
                    <p className="text-xs font-medium text-teal-700 tabular-nums">개입중 {filteredReferrals.length}명만 보는 중</p>
                )}
                {/* [회신서 엑셀 다운로드: 선택한 대상자만 다운로드 가능하도록 제한] */}
                {selectedRefNos.size > 0 && (
                    <div className="flex w-full gap-2 pt-1">
                        <button
                            type="button"
                            onClick={() => {
                                const selected = filteredReferrals.filter(r => selectedRefNos.has(getReferralKey(r)));
                                handleExportReplyForm(selected, '선택');
                            }}
                            className="flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                            title="선택된 대상자만 회신서 엑셀 다운로드"
                        >
                            <Download size={14} className="shrink-0" />
                            <span>선택 회신서 엑셀 ({selectedRefNos.size}건)</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setIsPrintModalOpen(true)}
                            className="flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                            title="선택된 대상자 의뢰대장 출력"
                        >
                            <Printer size={14} className="shrink-0" />
                            <span>선택 출력 ({selectedRefNos.size}건)</span>
                        </button>
                    </div>
                )}
            </div>

            {/* List Content */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-200 bg-white custom-scrollbar">
                {isLoading && uniqueAllReferrals.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 text-slate-500 gap-2">
                        <Loader2 size={20} className="animate-spin" />
                        <span className="text-xs font-medium">의뢰 데이터를 불러오는 중입니다</span>
                    </div>
                ) : filteredReferrals.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 text-slate-400 gap-2">
                        <Search size={24} />
                        <span className="text-xs font-medium text-slate-500">검색 결과가 없습니다</span>
                    </div>
                ) : (
                    filteredReferrals.map(referral => {
                        const isSelected = selectedReferralKey === getReferralKey(referral);
                        const isChecked = selectedRefNos.has(getReferralKey(referral));

                        return (
                            <div
                                key={getReferralKey(referral)}
                                onClick={() => { if (confirmLeaveWithUnsavedChanges()) setSelectedReferralKey(getReferralKey(referral)); }}
                                className={`group relative border-l-4 pl-5 pr-6 py-3 transition-colors cursor-pointer ${isSelected
                                    ? 'bg-slate-50 border-l-teal-700'
                                    : 'bg-white border-l-transparent hover:bg-slate-50'
                                    }`}
                            >
                                <div className="flex items-center justify-between gap-2 mb-1">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <button
                                            type="button"
                                            aria-label={`${referral.name || '대상자'} 선택`}
                                            aria-pressed={isChecked}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                toggleSelect(getReferralKey(referral));
                                            }}
                                            className={`w-4 h-4 p-0 rounded border flex items-center justify-center shrink-0 transition-colors ${isChecked ? 'bg-teal-700 border-teal-700 text-white' : 'bg-white border-slate-300 text-transparent hover:border-teal-700'}`}
                                        >
                                            {isChecked && <Check size={12} />}
                                        </button>
                                        <h3 className="font-semibold text-sm text-slate-900 truncate">
                                            {referral.name}
                                        </h3>
                                        <span className={`px-2 py-1 rounded text-[11px] font-medium border shrink-0 ${getCriBadgeTone(referral.criLevel)}`}>
                                            {CRI_LEVELS[referral.criLevel] || referral.criLevel}
                                        </span>
                                        <span className="px-2 py-1 rounded text-[11px] font-medium bg-slate-100 text-slate-700 shrink-0">
                                            {referral.team}
                                        </span>
                                    </div>
                                    <span className="text-xs text-slate-500 tabular-nums font-normal shrink-0">
                                        {referral.requestDate}
                                    </span>
                                </div>

                                <div className="flex items-center justify-between gap-2 text-xs text-slate-500 mb-2">
                                    <div className="flex items-center gap-2 min-w-0 tabular-nums">
                                        <span>{referral.gender === '남성' ? '남' : referral.gender === '여성' ? '여' : (referral.gender || '-')}</span>
                                        <span className="text-slate-300">·</span>
                                        <span>{referral.age}세</span>
                                        <span className="text-slate-300">·</span>
                                        <span className="truncate text-slate-600">{referral.requestAgency}</span>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                        {(referral.sourceSubmissionId || String(referral.source || '').toLowerCase() === 'online_survey') && (
                                            <span className="text-[11px] font-medium text-teal-800 bg-teal-50 px-2 py-1 rounded">온라인설문</span>
                                        )}
                                        {referral.actionResult?.includes('등록관리') && (
                                            <span className="text-[11px] font-medium text-teal-800 bg-teal-50 px-2 py-1 rounded flex items-center gap-1">
                                                <Check size={10} />
                                                <span>등록관리</span>
                                            </span>
                                        )}
                                        {referral.closureStatus && referral.closureStatus !== '미종결' && (
                                            <span className="text-[11px] font-medium text-slate-600 bg-slate-100 px-2 py-1 rounded flex items-center gap-1">
                                                <CheckCircle2 size={10} />
                                                <span>종결됨</span>
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                                    <div className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium shrink-0 ${getAssigneeTone(referral.assignee)}`}>
                                        <UserIcon size={12} className="shrink-0" />
                                        <span>{referral.assignee || '미지정'}</span>
                                    </div>
                                    {viewMode === 'standard' && (
                                        <div className="flex items-center gap-1 flex-wrap justify-end">
                                            {onOpenOcroOrganizer && (
                                                <button
                                                    type="button"
                                                    data-testid={`btn-open-ocro-${referral.refNo}`}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onOpenOcroOrganizer(referral);
                                                    }}
                                                    className="text-[11px] font-medium text-teal-700 bg-white border border-slate-200 hover:bg-slate-50 px-2 py-1 rounded transition-colors whitespace-nowrap"
                                                >
                                                    상담기록 정리
                                                </button>
                                            )}
                                            {referral.mhisTransferStatus === 'QUEUED' && referral.mhisActiveQueueId && onCancelMhisQueue && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onCancelMhisQueue(referral.mhisActiveQueueId!, referral);
                                                    }}
                                                    className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 px-2 py-1 rounded transition-colors"
                                                >
                                                    대기 취소
                                                </button>
                                            )}
                                            {onOpenMhisTransfer && (
                                                <button
                                                    type="button"
                                                    disabled
                                                    title="MHIS 옮기기 기능은 현재 준비 중입니다."
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="text-[11px] font-medium text-slate-400 bg-slate-100 border border-slate-200 px-2 py-1 rounded cursor-not-allowed whitespace-nowrap"
                                                >
                                                    {referral.mhisTransferStatus === 'CONFIRMED_SAVED'
                                                        ? 'MHIS 완료'
                                                        : referral.mhisTransferStatus === 'QUEUED'
                                                          ? 'MHIS 대기중'
                                                          : referral.mhisTransferStatus === 'SAVE_UNCERTAIN_MANUAL_CHECK'
                                                            ? 'MHIS 확인필요'
                                                            : 'MHIS 옮기기'}
                                                    {' (준비 중)'}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleMoveToUnregistered(referral);
                                                }}
                                                className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 px-2 py-1 rounded transition-colors whitespace-nowrap"
                                            >
                                                모니터링 이동
                                            </button>
                                        </div>
                                    )}
                                    {viewMode === 'unregistered' && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleRestoreToRegistry(referral);
                                            }}
                                            className="text-[11px] font-medium text-teal-700 hover:bg-teal-50 px-2 py-1 rounded transition-colors flex items-center gap-1"
                                        >
                                            <RotateCcw size={12} />
                                            <span>대장 복구</span>
                                        </button>
                                    )}
                                    {viewMode === 'trash' && (
                                        <div className="flex gap-2">
                                            <button
                                                type="button"
                                                onClick={async (e) => {
                                                    e.stopPropagation();
                                                    if (!confirm('복구하시겠습니까?')) return;
                                                    try {
                                                        await apiClient.restoreTrash(referral.clientId || referral.refNo);
                                                        setTrashItems(prev => prev.filter(t => t !== referral));
                                                        setAllReferrals(prev => [referral, ...prev]);
                                                        alert('복구되었습니다.');
                                                    } catch (err) { alert('복구 실패'); }
                                                }}
                                                className="text-[11px] font-medium text-teal-700 bg-teal-50 px-2 py-1 rounded hover:bg-teal-100 transition-colors"
                                            >
                                                복구
                                            </button>
                                            {currentUser?.role === 'admin' && (
                                                <button
                                                    type="button"
                                                    onClick={async (e) => {
                                                        e.stopPropagation();
                                                        if (!confirm('영구 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.')) return;
                                                        try {
                                                            await apiClient.permanentDelete(referral.clientId || referral.refNo);
                                                            setTrashItems(prev => prev.filter(t => t !== referral));
                                                            alert('영구 삭제되었습니다.');
                                                        } catch (err) { alert('삭제 실패'); }
                                                    }}
                                                    className="text-[11px] font-medium text-rose-700 bg-rose-50 px-2 py-1 rounded hover:bg-rose-100 transition-colors"
                                                >
                                                    영구 삭제
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* Sidebar Footer (Add Button) */}
            <div className="px-6 py-4 border-t border-slate-200 bg-white sticky bottom-0 z-10">
                <button
                    type="button"
                    onClick={() => setIsAddModalOpen(true)}
                    className="w-full flex items-center justify-center gap-2 bg-teal-700 hover:bg-teal-800 text-white px-4 py-2 rounded text-xs font-semibold transition-colors"
                >
                    <Plus size={16} className="shrink-0" />
                    <span>신규 의뢰 등록</span>
                </button>
            </div>
        </div>
    );

    // 2. Main Editor Area
    const renderMainEditor = () => (
        <div className={`flex-1 flex flex-col bg-slate-50 h-full overflow-hidden relative ${selectedReferralKey ? 'flex' : 'hidden lg:flex'}`}>
            {/* Mobile Back Button Header */}
            <div className={`lg:hidden flex items-center px-6 py-3 bg-white border-b border-slate-200 ${!selectedReferralKey ? 'hidden' : ''}`}>
                <button
                    type="button"
                    onClick={() => { if (!confirmLeaveWithUnsavedChanges()) return; setAutoSelectFirst(false); setSelectedReferralKey(null); }}
                    className="flex items-center gap-2 px-2 py-1 rounded text-slate-600 hover:text-slate-900 transition-colors"
                >
                    <ChevronLeft size={18} />
                    <span className="text-xs font-semibold">목록으로</span>
                </button>
            </div>

            {activeReferral ? (
                isSummaryReferral(activeReferral) && viewMode !== 'trash' ? (
                    <div className="flex-1 flex flex-col items-center justify-center m-6 bg-white rounded-lg border border-slate-200 p-8 text-center gap-3">
                        {detailLoadError ? (
                            <>
                                <div className="text-rose-600">
                                    <AlertCircle size={28} />
                                </div>
                                <p className="text-sm font-semibold text-slate-800">{detailLoadError}</p>
                                <button
                                    type="button"
                                    onClick={() => setDetailReloadTick(t => t + 1)}
                                    className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded text-xs font-semibold transition-colors"
                                >
                                    다시 불러오기
                                </button>
                            </>
                        ) : (
                            <div className="flex flex-col items-center gap-2 text-slate-500">
                                <Loader2 size={22} className="animate-spin" />
                                <span className="text-xs font-medium">상세 상담기록을 불러오는 중입니다</span>
                            </div>
                        )}
                    </div>
                ) : (
                    <ReferralEditor
                        key={getReferralKey(activeReferral)}
                        referralData={activeReferral}
                        currentUser={currentUser}
                        users={users}
                        isEditing={true}
                        hideCancelButton={true}
                        mode="workspace"
                        onSubmit={async (data, originalRefNo, saveOptions) => {
                            try {
                                const payload = originalRefNo ? { ...data, originalRefNo } : data;
                                const result = await onUpdateReferral(payload, originalRefNo, { silent: !!saveOptions?.autoSave });
                                return result;
                            } catch (e) {
                                console.error('ReferralEditor onSubmit error:', e);
                                throw e;
                            }
                        }}
                        onDelete={(id) => handleDeleteReferral(id, activeReferral)}
                        showToast={showToast}
                        onPreviewRequest={(file) => setPreviewFile(file)}
                        onOpenMhisTransfer={viewMode === 'standard' ? onOpenMhisTransfer : undefined}
                        onOpenOcroOrganizer={viewMode === 'standard' ? onOpenOcroOrganizer : undefined}
                        siblingReferrals={siblingDuplicateReferrals}
                        onSelectReferral={(target) => {
                            if (confirmLeaveWithUnsavedChanges()) {
                                setSelectedReferralKey(getReferralKey(target));
                            }
                        }}
                    />
                )
            ) : (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-slate-500">
                    <div className="bg-white rounded-lg border border-slate-200 p-8 flex flex-col items-center text-center max-w-sm">
                        <div className="text-slate-400 mb-3">
                            <FileText size={32} />
                        </div>
                        <h3 className="text-sm font-semibold text-slate-800 mb-1">선택된 의뢰가 없습니다</h3>
                        <p className="text-xs text-slate-500">좌측 목록에서 의뢰를 선택하거나 신규 의뢰를 등록하세요.</p>
                    </div>
                </div>
            )}
        </div>
    );

    return (
        <div className="flex flex-1 h-full w-full bg-slate-50 overflow-hidden relative">
            {renderSidebarList()}
            {renderMainEditor()}

            {/* --- Modals --- */}

            {/* Add Modal */}
            {isAddModalOpen && (
                <ReferralFormModal
                    isEditing={false}
                    isOpen={isAddModalOpen}
                    onClose={() => { setIsAddModalOpen(false); setTransferPrefill(null); }}
                    onSubmit={async (data) => {
                        try {
                            const saved = await onAddNewReferral(data);
                            if (saved) {
                                setViewMode('standard');
                                setSelectedReferralKey(getReferralKey(saved));
                            }
                            setIsAddModalOpen(false);
                            setTransferPrefill(null);
                        } catch (e) {
                            console.error('Failed to add referral in modal:', e);
                            throw e;
                        }
                    }}
                    referralData={transferPrefill as Referral | null}
                    existingReferrals={uniqueAllReferrals}
                    currentUser={currentUser}
                    showToast={showToast}
                    users={users}
                />
            )}

            {isEditModalOpen && activeReferral && !isSummaryReferral(activeReferral) && (
                <ReferralFormModal
                    isEditing={true}
                    isOpen={isEditModalOpen}
                    onClose={() => setIsEditModalOpen(false)}
                    onSubmit={async (updated, originalRefNo, saveOptions) => {
                        try {
                            const result = await onUpdateReferral(updated, originalRefNo, { silent: !!saveOptions?.autoSave });
                            if (!saveOptions?.autoSave) {
                                setIsEditModalOpen(false);
                            }
                            return result;
                        } catch (e) { 
                            console.error('Failed to update referral in modal:', e);
                            throw e;
                        }
                    }}
                    onDelete={(id) => handleDeleteReferral(id, activeReferral)}
                    referralData={activeReferral}
                    currentUser={currentUser}
                    showToast={showToast}
                    users={users}
                />
            )}

            {/* Print Options Modal */}
            {isPrintModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
                    <div className="bg-white rounded-lg border border-slate-200 shadow-md w-full max-w-md overflow-hidden flex flex-col">
                        <div className="px-5 py-4 border-b border-slate-200 flex justify-between items-center">
                            <h3 className="font-bold text-slate-900 flex items-center gap-2 text-base">
                                <Printer size={18} />
                                <span>의뢰대장 출력 옵션</span>
                            </h3>
                            <button type="button" onClick={handleClosePrintModal} className="p-1 text-slate-500 hover:text-slate-800 rounded">
                                <X size={18} />
                            </button>
                        </div>
                        <div className="p-5 space-y-4">
                            <p className="text-xs font-medium text-slate-700 leading-relaxed tabular-nums">
                                선택된 대상자 <span className="text-teal-700 font-bold">{selectedReferrals.length}명</span>을 출력합니다.
                            </p>
                            <div className="flex items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded">
                                <input
                                    type="checkbox"
                                    id="includeCounseling"
                                    checked={includeCounselingRecords}
                                    onChange={(e) => setIncludeCounselingRecords(e.target.checked)}
                                    className="w-4 h-4 p-0 rounded border-slate-300 text-teal-700 cursor-pointer"
                                />
                                <label htmlFor="includeCounseling" className="text-xs font-semibold text-slate-800 cursor-pointer select-none">
                                    상담기록 포함
                                </label>
                            </div>
                            <div className="flex items-start gap-2 p-3 bg-slate-50 border-y border-r border-slate-200 border-l-4 border-l-amber-500 rounded text-amber-800">
                                <AlertCircle size={14} className="shrink-0 mt-1" />
                                <p className="text-xs font-medium leading-relaxed">
                                    상담기록에는 민감한 내용이 포함될 수 있으므로 출력 전 반드시 확인하세요.
                                </p>
                            </div>
                        </div>
                        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={handleClosePrintModal}
                                className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded font-semibold text-xs transition-colors"
                            >
                                취소
                            </button>
                            <button
                                type="button"
                                onClick={handlePrintSelected}
                                disabled={isHydratingPrint}
                                className="px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white rounded font-semibold text-xs transition-colors flex items-center gap-2"
                            >
                                <Printer size={14} />
                                <span>{isHydratingPrint ? '기록 불러오는 중...' : '출력하기'}</span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Inline File Preview (Fallback if Sidebar preview isn't enough) */}
            {previewFile && (
                <FilePreviewModal
                    file={previewFile}
                    onClose={() => setPreviewFile(null)}
                />
            )}

            {/* Print-Only Container */}
            <div className="print-only">
                <ReferralPrintDocument
                    referrals={selectedReferrals}
                    includeCounselingRecords={includeCounselingRecords}
                />
            </div>
        </div>
    );
};

// --- Print Helpers & Components ---
function getReferralNotes(referral: any): any[] {
    const candidates = [
        referral?.notes,
        referral?.counselingRecords,
        referral?.consultations,
        referral?.history,
        referral?.records,
        referral?.caseNotes,
        referral?.상담기록,
        referral?.상담내용
    ];

    for (const candidate of candidates) {
        if (Array.isArray(candidate)) return candidate;
    }

    if (typeof referral?.memo === 'string' && referral.memo.trim()) {
        return [{ content: referral.memo }];
    }

    return [];
}

interface ReferralPrintDocumentProps {
    referrals: Referral[];
    includeCounselingRecords: boolean;
}

const ReferralPrintDocument: React.FC<ReferralPrintDocumentProps> = ({ referrals, includeCounselingRecords }) => {
    const todayStr = new Date().toLocaleString('ko-KR');

    return (
        <div className="w-full text-slate-900 bg-white">
            <div className="mb-8 border-b pb-4">
                <h1 className="text-2xl font-black mb-2 text-slate-800">의뢰대장 출력</h1>
                <div className="flex justify-between items-center text-xs text-slate-500">
                    <span>출력 일시: {todayStr}</span>
                    <span>출력 대상자 수: <strong className="text-slate-800">{referrals.length}명</strong></span>
                </div>
            </div>

            {referrals.map((ref, idx) => {
                const notes = getReferralNotes(ref);
                return (
                    <div key={ref.refNo} className="referral-print-page border-b border-slate-200 pb-8 mb-8 last:border-0 last:pb-0 last:mb-0">
                        <div className="flex justify-between items-center bg-slate-100 p-4 rounded-xl mb-4 border border-slate-200">
                            <h2 className="text-lg font-black text-slate-800">{ref.name} ({ref.gender}, {ref.age}세)</h2>
                            <span className="text-xs font-mono font-bold text-slate-500">의뢰번호: {ref.refNo}</span>
                        </div>

                        <div className="grid grid-cols-2 gap-4 text-xs mb-6">
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">연락처</span>
                                <span className="font-bold text-slate-800">{ref.phone || '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">거주 지역 / 상세 주소</span>
                                <span className="font-bold text-slate-800">{ref.region || '-'} {ref.address ? ` / ${ref.address}` : ''}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">의뢰 접수일</span>
                                <span className="font-bold text-slate-800">{ref.requestDate || '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">의뢰 기관</span>
                                <span className="font-bold text-slate-800">{ref.requestAgency || '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">의뢰 경로</span>
                                <span className="font-bold text-slate-800">{ref.referralPath || '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">의뢰 사유</span>
                                <span className="font-bold text-slate-800">{ref.reason || '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">위기 등급 (CRI)</span>
                                <span className="font-bold text-slate-800">{ref.criLevel ? ref.criLevel.toUpperCase() : '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">담당자 (부서)</span>
                                <span className="font-bold text-slate-800">{ref.assignee || '미지정'} ({ref.team})</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">진행 상태</span>
                                <span className="font-bold text-slate-800">{ref.closureStatus || '-'}</span>
                            </div>
                            <div className="border border-slate-100 p-3 rounded-xl bg-slate-50/30">
                                <span className="block font-black text-slate-400 mb-1">조치 결과</span>
                                <span className="font-bold text-slate-800">{ref.actionResult || '-'}</span>
                            </div>
                        </div>

                        {includeCounselingRecords && (
                            <div className="border border-slate-200 rounded-xl overflow-hidden mt-4">
                                <div className="bg-slate-50 px-4 py-2 border-b border-slate-200">
                                    <h3 className="text-xs font-black text-slate-700">상담 및 개입 기록</h3>
                                </div>
                                <div className="p-4 space-y-4">
                                    {notes && notes.length > 0 ? (
                                        notes.map((note: any, nIdx: number) => (
                                            <div key={note.id || nIdx} className="text-[11px] pb-3 border-b border-slate-100 last:border-0 last:pb-0">
                                                <div className="flex justify-between items-center text-slate-400 mb-1 font-semibold">
                                                    <span>작성자: {note.author || note.writer || '기록자'}</span>
                                                    <span>{note.createdAt || note.date || ''}</span>
                                                </div>
                                                <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">{note.content || note.text || note.note || note.내용 || ''}</p>
                                            </div>
                                        ))
                                    ) : (
                                        <p className="text-xs text-slate-400 text-center py-4">등록된 상담 기록이 없습니다.</p>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default ReferralDashboardV2;
