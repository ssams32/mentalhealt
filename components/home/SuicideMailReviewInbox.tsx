import React, { useCallback, useMemo, useState } from 'react';
import { IntakeAssignmentInfo, User as UserType } from '../../types';
import { apiClient } from '../../services/apiClient';
import { ShieldAlert, User, Phone, Building2, ChevronRight, FileInput, Trash2, X, RefreshCw } from 'lucide-react';
import MailReferralDetails from './MailReferralDetails';
import MailDocumentViewer, {
    MailDraftFieldValues,
    applyMailDraftFieldChange,
    getMailAttachmentKey,
    isPreviewableMailAttachment,
    mergeMailDraftIntoItem,
    resolveActiveMailAttachment,
} from './MailDocumentViewer';
import * as PendingAssignment from './PendingAssignment';

export interface SuicideMailCandidateItem {
    id: string;
    name: string;
    phone?: string;
    gender?: string;
    age?: string | number;
    birthDate?: string;
    address?: string;
    agency?: string;
    requesterName?: string;
    requesterPhone?: string;
    requestDate?: string;
    registrationDate?: string;
    reason?: string;
    createdAt: string;
    attachments?: { id?: string; name: string; url?: string; type?: string; size?: number; uploadedAt?: string }[];
    mail?: {
        mailKey?: string;
        from?: string;
        subject?: string;
        receivedAt?: string;
        suicideCandidate?: boolean;
        matchedKeywords?: string[];
        matchedSources?: string[];
        evidence?: Record<string, { source: string; text: string }>;
        needsCheck?: string[];
        failed?: boolean;
        files?: any[];
    };
    [key: string]: any;
}

interface SuicideMailReviewInboxProps {
    candidates: SuicideMailCandidateItem[];
    mailIntakeEnabled?: boolean;
    showWhenEmpty?: boolean;
    onDismiss: (id: string) => void;
    onRegisterToLedger: (candidate: SuicideMailCandidateItem) => void;
    currentUser: UserType;
    users: UserType[];
    assignment?: IntakeAssignmentInfo | null;
    suicideAccessScope?: 'suicide_team' | 'all_staff';
    onItemUpdated?: (item: SuicideMailCandidateItem) => void;
    onRefreshComplete?: () => void | Promise<void>;
    showToast?: (message: string) => void;
}

type InboxScope = 'all' | 'team' | 'mine';
const SCOPES: { id: InboxScope; label: string }[] = [
    { id: 'all', label: '전체' },
    { id: 'team', label: '우리 팀' },
    { id: 'mine', label: '내 담당' },
];

const SuicideMailReviewInbox: React.FC<SuicideMailReviewInboxProps> = ({
    candidates,
    mailIntakeEnabled = true,
    showWhenEmpty = false,
    onDismiss,
    onRegisterToLedger,
    currentUser,
    users,
    assignment = null,
    suicideAccessScope,
    onItemUpdated,
    onRefreshComplete,
    showToast,
}) => {
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [selectedAttachmentByItem, setSelectedAttachmentByItem] = useState<Record<string, string | null>>({});
    const [draftEditsByItem, setDraftEditsByItem] = useState<Record<string, MailDraftFieldValues>>({});
    const [scope, setScope] = useState<InboxScope>('all');
    const [isRefreshing, setIsRefreshing] = useState(false);

    const handleDraftFieldChange = useCallback(
        (candidate: SuicideMailCandidateItem, field: string, value: string) => {
            const rowKey = String(candidate.id || '');
            if (!rowKey) return;
            setDraftEditsByItem((prev) => ({
                ...prev,
                [rowKey]: applyMailDraftFieldChange(prev[rowKey], candidate, field, value),
            }));
        },
        [],
    );

    const visibleCandidates = useMemo(
        () => (mailIntakeEnabled ? (candidates || []) : []),
        [candidates, mailIntakeEnabled]
    );

    const shownCandidates = useMemo(
        () => visibleCandidates.filter((item) => (
            scope === 'all'
            || (scope === 'team' ? item.assignedTeam === currentUser.team : item.assignedStaffId === currentUser.id)
        )),
        [visibleCandidates, scope, currentUser.team, currentUser.id]
    );

    if (!mailIntakeEnabled) return null;
    if (visibleCandidates.length === 0 && !showWhenEmpty) return null;

    const handleRefresh = async () => {
        if (isRefreshing) return;
        setIsRefreshing(true);
        try {
            await apiClient.refreshMailIntake();
            if (onRefreshComplete) await onRefreshComplete();
            showToast?.('자살시도자 대장 검토함을 새로 확인했습니다.');
        } catch (err: any) {
            showToast?.(`메일 확인 실패: ${err?.message || '네트워크 오류'}`);
        } finally {
            setIsRefreshing(false);
        }
    };

    const hasItems = visibleCandidates.length > 0;

    return (
        <section
            aria-label="자살시도자 대장 검토함"
            data-testid="suicide-mail-review-inbox"
            className={`rounded-3xl border-2 p-4 sm:p-6 shadow-lg ${hasItems
                ? 'bg-indigo-50/90 border-indigo-200'
                : 'bg-slate-50 border-slate-200'}`}
        >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
                <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-md ${hasItems ? 'bg-indigo-600' : 'bg-slate-400'}`}>
                        <ShieldAlert className="text-white" size={20} />
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <h3 className={`text-lg font-black break-keep ${hasItems ? 'text-indigo-950' : 'text-slate-700'}`}>
                                자살시도자 대장 검토함
                            </h3>
                            {hasItems && (
                                <span className="text-xs font-black text-white bg-indigo-600 px-2.5 py-0.5 rounded-full">
                                    검토 대기 {visibleCandidates.length}건
                                </span>
                            )}
                        </div>
                        <p className={`text-xs font-bold mt-0.5 break-keep ${hasItems ? 'text-indigo-800' : 'text-slate-500'}`}>
                            자살시도자 의심 메일입니다. 원본 확인 후 대장에 등록하거나 해당하지 않으면 제외하세요. 자동 등록되지 않습니다.
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={handleRefresh}
                        disabled={isRefreshing}
                        className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 whitespace-nowrap ${isRefreshing
                            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                            : 'bg-white hover:bg-indigo-50 text-indigo-800 border-indigo-200 hover:border-indigo-300 active:scale-95'}`}
                    >
                        <RefreshCw size={14} className={isRefreshing ? 'animate-spin text-indigo-600' : ''} />
                        <span>{isRefreshing ? '확인 중...' : '메일 확인'}</span>
                    </button>
                    {hasItems && (
                        <div className="flex gap-1 bg-white p-1 rounded-xl border border-indigo-200 shrink-0" role="group" aria-label="대장 검토함 보기 범위">
                            {SCOPES.map((option) => (
                                <button
                                    key={option.id}
                                    type="button"
                                    onClick={() => setScope(option.id)}
                                    aria-pressed={scope === option.id}
                                    className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-black whitespace-nowrap ${scope === option.id ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-600'}`}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            <div className="space-y-3">
                {visibleCandidates.length === 0 && (
                    <div className="bg-white/90 rounded-2xl border border-slate-200/80 px-4 py-5 text-center">
                        <p className="text-sm font-bold text-slate-500">검토 대기 중인 자살시도자 의심 메일이 없습니다</p>
                    </div>
                )}
                {visibleCandidates.length > 0 && shownCandidates.length === 0 && (
                    <p className="text-xs font-bold text-slate-500 bg-white rounded-2xl p-4 text-center">
                        이 범위에 배정된 자살시도자 의심 메일이 없습니다.
                    </p>
                )}
                {shownCandidates.map((candidate, index) => {
                    const itemKey = candidate.id || `sa_mail_${index}`;
                    const rowStateKey = String(candidate.id || itemKey);
                    const rowDraft = draftEditsByItem[rowStateKey];
                    const mergedCandidate = mergeMailDraftIntoItem(candidate, rowDraft);
                    const isExpanded = expandedId === candidate.id;
                    const matchedSources = candidate.mail?.matchedSources || [];
                    const matchedKeywords = candidate.mail?.matchedKeywords || ['자살시도'];
                    const selectedAttachmentKey = selectedAttachmentByItem[rowStateKey] ?? null;
                    const activeAttachment = resolveActiveMailAttachment(candidate.attachments, selectedAttachmentKey);
                    const activeAttachmentKey = activeAttachment ? getMailAttachmentKey(activeAttachment) : null;
                    const claimedStaffId = typeof candidate.assignedStaffId === 'string' ? candidate.assignedStaffId.trim() : '';
                    const claimedStaffName = typeof candidate.assignedStaffName === 'string' ? candidate.assignedStaffName.trim() : '';
                    const hasClaimOwner = Boolean(claimedStaffId || claimedStaffName);
                    const isClaimedByOther = hasClaimOwner && claimedStaffId !== currentUser.id;
                    const canManageClaim = PendingAssignment.canUserManageSuicideClaim
                        ? PendingAssignment.canUserManageSuicideClaim(candidate as any, currentUser, assignment)
                        : currentUser.role === 'admin';
                    const isLockedByOtherClaim = isClaimedByOther && !canManageClaim;

                    return (
                        <div
                            key={itemKey}
                            data-testid="suicide-mail-candidate-card"
                            className={`bg-white rounded-2xl border-2 transition-all duration-300 overflow-hidden ${isExpanded
                                ? 'border-indigo-500 shadow-xl'
                                : 'border-indigo-200 hover:border-indigo-400 hover:shadow-md'}`}
                        >
                            <div
                                data-testid="suicide-inbox-row-header"
                                className="p-4 cursor-pointer flex items-center justify-between gap-2"
                                onClick={() => setExpandedId(isExpanded ? null : candidate.id)}
                            >
                                <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                                    <div className="w-10 h-10 sm:w-12 sm:h-12 bg-indigo-100 rounded-xl flex items-center justify-center shrink-0">
                                        <User className="text-indigo-700" size={22} />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <span className="text-base sm:text-lg font-black text-slate-900">
                                                {mergedCandidate.name || '이름 미입력'}
                                            </span>
                                            <span
                                                data-testid="suicide-suspect-badge"
                                                className="text-[11px] font-black text-white bg-indigo-600 px-2.5 py-0.5 rounded-full"
                                            >
                                                자살시도자 의심
                                            </span>
                                            <span className="text-[10px] font-black text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full">
                                                메일
                                            </span>
                                            {PendingAssignment.AssignmentChip && <PendingAssignment.AssignmentChip item={candidate as any} />}
                                            <span className="text-xs font-bold text-slate-400">
                                                ({mergedCandidate.gender || '성별미상'}{mergedCandidate.age ? `, ${String(mergedCandidate.age).replace('세', '')}세` : ''})
                                            </span>
                                        </div>
                                        {!String(candidate.name || '').trim() && (
                                            <p className="text-[11px] font-bold text-indigo-700 mt-0.5">
                                                항목을 읽지 못했어요 · 원본 확인 후 대장에 등록하세요
                                            </p>
                                        )}
                                        <div className="flex items-center gap-2 sm:gap-3 flex-wrap text-xs font-bold text-slate-500 mt-0.5">
                                            {candidate.mail?.subject && (
                                                <span className="text-slate-700 truncate max-w-md">제목: {candidate.mail.subject}</span>
                                            )}
                                            {mergedCandidate.phone && <span className="flex items-center gap-1"><Phone size={10} />{mergedCandidate.phone}</span>}
                                            {mergedCandidate.agency && <span className="flex items-center gap-1"><Building2 size={10} />{mergedCandidate.agency}</span>}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                                    {PendingAssignment.SuicideClaimButton && (
                                        <PendingAssignment.SuicideClaimButton
                                            item={candidate as any}
                                            currentUser={currentUser}
                                            suicideAccessScope={suicideAccessScope}
                                            onUpdated={onItemUpdated as any}
                                            onConflict={onRefreshComplete}
                                            showToast={showToast}
                                        />
                                    )}
                                    <span className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 sm:px-3 py-1 rounded-full whitespace-nowrap">
                                        {candidate.registrationDate || new Date(candidate.createdAt).toLocaleDateString('ko-KR')}
                                    </span>
                                    <ChevronRight className={`text-slate-400 transition-transform ${isExpanded ? 'rotate-90' : ''}`} size={20} />
                                </div>
                            </div>

                            {isExpanded && (
                                <div className="px-4 pb-4 border-t border-indigo-100">
                                    <div
                                        data-testid="suicide-mail-split-view"
                                        className="mt-3 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
                                    >
                                        <div className="lg:col-span-7 lg:sticky lg:top-4 min-w-0">
                                            <MailDocumentViewer
                                                attachments={candidate.attachments}
                                                selectedKey={selectedAttachmentKey}
                                                onSelectAttachment={(att) =>
                                                    setSelectedAttachmentByItem((prev) => ({
                                                        ...prev,
                                                        [rowStateKey]: getMailAttachmentKey(att),
                                                    }))
                                                }
                                            />
                                        </div>
                                        <div className="lg:col-span-5 min-w-0 space-y-3">
                                            <div role="note" className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-xs text-indigo-900 space-y-1">
                                                <div className="flex items-center gap-1.5 font-black text-indigo-800">
                                                    <ShieldAlert size={14} className="shrink-0" />
                                                    <span>자살시도자 의심 · 원본 확인 후 대장에 등록하세요</span>
                                                </div>
                                                <p className="font-bold leading-relaxed text-indigo-800/90">
                                                    감지 단어({matchedKeywords.join(', ')})가 {matchedSources.length > 0 ? matchedSources.join(', ') : '메일 내용'}에서 확인되어 일반 의뢰함과 분리되었습니다. 첨부·본문 원본을 확인한 뒤 자살시도자 대장에 등록하거나, 대상이 아니면 제외하세요.
                                                </p>
                                            </div>

                                            {PendingAssignment.SuicideClaimManageControls && (
                                                <PendingAssignment.SuicideClaimManageControls
                                                    item={candidate as any}
                                                    currentUser={currentUser}
                                                    users={users}
                                                    assignment={assignment}
                                                    suicideAccessScope={suicideAccessScope}
                                                    onUpdated={onItemUpdated as any}
                                                    onConflict={onRefreshComplete}
                                                    showToast={showToast}
                                                />
                                            )}

                                            {isLockedByOtherClaim && (
                                                <div
                                                    role="alert"
                                                    data-testid="suicide-claim-locked-notice"
                                                    className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs font-bold text-amber-900"
                                                >
                                                    이미 {claimedStaffName || '다른 직원'}님이 접수하여 검토 중인 메일입니다. 중복 처리를 막기 위해 대장 등록과 제외가 잠겨 있습니다.
                                                </div>
                                            )}

                                            {candidate.mail && (
                                                <MailReferralDetails
                                                    item={candidate as any}
                                                    activeAttachmentKey={activeAttachmentKey}
                                                    onSelectAttachment={(att) =>
                                                        setSelectedAttachmentByItem((prev) => ({
                                                            ...prev,
                                                            [rowStateKey]: getMailAttachmentKey(att),
                                                        }))
                                                    }
                                                    isPreviewableAttachment={isPreviewableMailAttachment}
                                                    getAttachmentKey={getMailAttachmentKey}
                                                    draftValues={rowDraft}
                                                    onFieldChange={(field, value) =>
                                                        handleDraftFieldChange(candidate, field, value)
                                                    }
                                                />
                                            )}

                                            <div className="flex flex-wrap gap-2 pt-1">
                                                <button
                                                    type="button"
                                                    onClick={() => setExpandedId(null)}
                                                    className="px-4 py-3 bg-slate-100 text-slate-600 rounded-xl font-black text-sm hover:bg-slate-200 transition-all flex items-center justify-center gap-2 whitespace-nowrap"
                                                >
                                                    <X size={16} />
                                                    나중에
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="suicide-mail-dismiss-btn"
                                                    disabled={isLockedByOtherClaim}
                                                    onClick={() => {
                                                        if (isLockedByOtherClaim) return;
                                                        onDismiss(candidate.id);
                                                    }}
                                                    className="px-4 py-3 bg-indigo-50 text-indigo-600 border border-indigo-200 rounded-xl font-black text-sm hover:bg-indigo-100 transition-all flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                                >
                                                    <Trash2 size={16} />
                                                    제외
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="suicide-mail-register-btn"
                                                    disabled={isLockedByOtherClaim}
                                                    onClick={() => {
                                                        if (isLockedByOtherClaim) return;
                                                        onRegisterToLedger(mergedCandidate);
                                                    }}
                                                    className="flex-1 py-3 bg-indigo-600 text-white rounded-xl font-black text-sm shadow-lg shadow-indigo-200 hover:bg-indigo-700 transition-all flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                                >
                                                    <FileInput size={16} />
                                                    원본 확인 후 자살시도자 대장 등록
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </section>
    );
};

export default SuicideMailReviewInbox;
