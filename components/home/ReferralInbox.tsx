import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { IntakeAssignmentInfo, User as UserType, WebsiteReferralSummary } from '../../types';
import { apiClient } from '../../services/apiClient';
import {
    computeWebsiteReferralCounts,
    formatWebsiteReferralSummary,
    getUnseenSignature
} from '../../utils/websiteReferralSummary';
import { AlertTriangle, Bell, User, Phone, Building2, ChevronRight, FileInput, Trash2, X, RefreshCw } from 'lucide-react';
import MailReferralDetails from './MailReferralDetails';
import MailDocumentViewer, {
    MailDraftFieldValues,
    applyMailDraftFieldChange,
    getMailAttachmentKey,
    isPreviewableMailAttachment,
    mergeMailDraftIntoItem,
    resolveActiveMailAttachment,
} from './MailDocumentViewer';
import { AssignmentChip, AssignmentControls } from './PendingAssignment';
import { isWebsiteReferralItem } from '../../shared/referralDomain';

interface PendingReferral {
    id: string;
    name: string;
    phone?: string;
    gender?: string;
    age?: string | number;
    agency?: string;
    agencyPhone?: string;
    requesterName?: string;
    registrationDate?: string;
    problem?: string;
    reason?: string;
    createdAt: string;
    [key: string]: any;
}

interface ReferralInboxProps {
    pendingReferrals: PendingReferral[];
    mailIntakeEnabled?: boolean;
    onDismiss: (id: string) => void;
    onImport: (referral: PendingReferral | { targetReferralId: string; source: 'registered'; refNo?: string; referralId?: string }) => void;
    currentUser: UserType;
    users: UserType[];
    assignment: IntakeAssignmentInfo | null;
    onItemUpdated: (item: PendingReferral) => void;
    onSyncComplete?: () => void | Promise<void>;
    showToast?: (message: string) => void;
}

type InboxScope = 'all' | 'team' | 'mine';
const SCOPES: { id: InboxScope; label: string }[] = [
    { id: 'all', label: '전체' },
    { id: 'team', label: '우리 팀' },
    { id: 'mine', label: '내 담당' },
];

const ReferralInbox: React.FC<ReferralInboxProps> = ({
    pendingReferrals,
    mailIntakeEnabled = true,
    onDismiss,
    onImport,
    currentUser,
    users,
    assignment,
    onItemUpdated,
    onSyncComplete,
    showToast,
}) => {
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [selectedAttachmentByItem, setSelectedAttachmentByItem] = useState<Record<string, string | null>>({});
    const [draftEditsByItem, setDraftEditsByItem] = useState<Record<string, MailDraftFieldValues>>({});
    const [scope, setScope] = useState<InboxScope>('all');
    const [summary, setSummary] = useState<WebsiteReferralSummary | null>(null);
    const [isSyncing, setIsSyncing] = useState(false);
    const markedSeenSignatureRef = useRef<string | null>(null);
    const prevPendingKeyRef = useRef<string | null>(null);
    const isMountedRef = useRef(true);

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    const loadSummary = useCallback(async () => {
        try {
            const data = await apiClient.getWebsiteReferralsSummary();
            setSummary(data);
        } catch (err) {
            console.error('[ReferralInbox] Failed to load summary:', err);
        }
    }, []);

    useEffect(() => {
        loadSummary();
        const timer = setInterval(loadSummary, 60_000);
        return () => clearInterval(timer);
    }, [loadSummary]);

    const cleanReferrals = useMemo(() => {
        return (pendingReferrals || []).filter(p => isWebsiteReferralItem(p, { rejectSpam: true }));
    }, [pendingReferrals]);

    const pendingIdsKey = useMemo(
        () => cleanReferrals.map(item => item.id || item.externalIdx || '').join(','),
        [cleanReferrals]
    );

    useEffect(() => {
        if (prevPendingKeyRef.current === null) {
            prevPendingKeyRef.current = pendingIdsKey;
            return;
        }
        if (prevPendingKeyRef.current !== pendingIdsKey) {
            prevPendingKeyRef.current = pendingIdsKey;
            loadSummary();
        }
    }, [pendingIdsKey, loadSummary]);

    useEffect(() => {
        const signature = getUnseenSignature(summary, mailIntakeEnabled);
        if (!signature || markedSeenSignatureRef.current === signature) return;
        markedSeenSignatureRef.current = signature;

        apiClient.markWebsiteReferralsSeen()
            .then((updated) => {
                if (isMountedRef.current) {
                    setSummary(updated);
                }
            })
            .catch((err) => {
                markedSeenSignatureRef.current = null;
                console.error('[ReferralInbox] Failed to mark seen:', err);
            });
    }, [summary, mailIntakeEnabled]);

    const handleSync = async () => {
        if (isSyncing) return;
        setIsSyncing(true);
        try {
            const [res] = await Promise.all([
                apiClient.syncWebsiteReferrals(),
                mailIntakeEnabled
                    ? apiClient.refreshMailIntake().catch((mailErr) => {
                        console.warn('[ReferralInbox] Mail refresh failed:', mailErr);
                        return null;
                    })
                    : Promise.resolve(null),
            ]);
            setSummary(res);
            if (onSyncComplete) await onSyncComplete();
            if (showToast) {
                showToast(res.scraperDisabled
                    ? `🔄 신규 의뢰 목록을 새로 불러왔습니다 (전체 ${res.total}건, 미확인 ${res.unseen}건)`
                    : `🌐 신규 의뢰 동기화 완료: 의뢰 ${res.total}건 (미확인 ${res.unseen}건)`);
            }
        } catch (err: any) {
            console.error('[ReferralInbox] Sync error:', err);
            if (showToast) {
                showToast(`⚠️ 신규 의뢰 동기화 실패: ${err?.message || '네트워크 오류'}`);
            }
            await loadSummary();
        } finally {
            setIsSyncing(false);
        }
    };

    const handleDraftFieldChange = useCallback((item: PendingReferral, field: string, value: string) => {
        const rowKey = String(item.id || item.externalIdx || '');
        if (!rowKey) return;
        setDraftEditsByItem((prev) => ({
            ...prev,
            [rowKey]: applyMailDraftFieldChange(prev[rowKey], item, field, value),
        }));
    }, []);

    const summaryCounts = useMemo(
        () => computeWebsiteReferralCounts(cleanReferrals, summary, mailIntakeEnabled),
        [cleanReferrals, summary, mailIntakeEnabled]
    );
    const summaryText = formatWebsiteReferralSummary(summaryCounts);
    const hasItems = cleanReferrals.length > 0;

    const shownReferrals = useMemo(() => cleanReferrals.filter(p => (
        scope === 'all' || (scope === 'team' ? p.assignedTeam === currentUser.team : p.assignedStaffId === currentUser.id)
    )), [cleanReferrals, scope, currentUser.team, currentUser.id]);

    return (
        <div className={`rounded-3xl border-2 p-4 sm:p-6 shadow-lg ${hasItems
            ? 'bg-gradient-to-br from-amber-50 to-orange-50 border-amber-200'
            : 'bg-gradient-to-br from-slate-50 to-blue-50 border-slate-200'}`}>
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
                <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-lg ${hasItems ? 'bg-amber-500 shadow-amber-200' : 'bg-slate-400 shadow-slate-200'
                        }`}>
                        {hasItems
                            ? <AlertTriangle className="text-white" size={20} />
                            : <Bell className="text-white" size={20} />
                        }
                    </div>
                    <div className="min-w-0">
                        <h3 className={`text-lg font-black break-keep ${hasItems ? 'text-amber-900' : 'text-slate-700'}`}>
                            알림 / 신규 의뢰
                        </h3>
                        <p className={`text-xs font-bold mt-0.5 break-keep ${hasItems ? 'text-amber-700' : 'text-slate-500'}`}>
                            {summaryText}
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={handleSync}
                        disabled={isSyncing}
                        className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 whitespace-nowrap ${isSyncing
                            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                            : hasItems
                                ? 'bg-white hover:bg-amber-50 text-amber-800 border-amber-200 hover:border-amber-300 active:scale-95'
                                : 'bg-white hover:bg-slate-50 text-slate-600 border-slate-200 hover:border-slate-300 active:scale-95'
                            }`}
                        title="최신 신규 의뢰를 즉시 가져옵니다"
                    >
                        <RefreshCw size={14} className={isSyncing ? 'animate-spin text-amber-600' : ''} />
                        <span>{isSyncing ? '동기화 중...' : '새로고침'}</span>
                    </button>
                    <div className="flex gap-1 bg-white p-1 rounded-xl border border-amber-100 shrink-0" role="group" aria-label="신규 의뢰 보기 범위">
                        {SCOPES.map(option => (
                            <button
                                key={option.id}
                                type="button"
                                onClick={() => setScope(option.id)}
                                aria-pressed={scope === option.id}
                                className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-black whitespace-nowrap ${scope === option.id ? 'bg-amber-500 text-white' : 'text-slate-400 hover:text-slate-600'}`}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            <div className="space-y-3">
                {cleanReferrals.length === 0 && (
                    <div className="bg-white/80 rounded-2xl border border-slate-200/80 px-4 py-6 text-center">
                        <p className="text-sm font-bold text-slate-500">신규 의뢰가 없습니다</p>
                    </div>
                )}
                {cleanReferrals.length > 0 && shownReferrals.length === 0 && (
                    <p className="text-xs font-bold text-slate-400 bg-white rounded-2xl p-4 text-center">이 범위에 배정된 신규 의뢰가 없습니다.</p>
                )}
                {shownReferrals.map((referral, index) => {
                    const itemKey = referral.id || referral.externalIdx || `pending_ref_${index}`;
                    const rowStateKey = String(referral.id || referral.externalIdx || itemKey);
                    const rowDraft = draftEditsByItem[rowStateKey];
                    const mergedReferral = mergeMailDraftIntoItem(referral, rowDraft);
                    const isExpanded = expandedId === referral.id;
                    const isSplitMailView = Boolean(
                        referral.source === 'mail' ||
                        referral.mail ||
                        (Array.isArray(referral.attachments) && referral.attachments.length > 0)
                    );
                    const selectedAttachmentKey = selectedAttachmentByItem[rowStateKey] ?? null;
                    const activeAttachment = resolveActiveMailAttachment(referral.attachments, selectedAttachmentKey);
                    const activeAttachmentKey = activeAttachment ? getMailAttachmentKey(activeAttachment) : null;

                    const actionButtons = (
                        <div className="flex flex-wrap gap-2 pt-1">
                            <button
                                type="button"
                                onClick={() => setExpandedId(null)}
                                className="px-4 py-3 bg-slate-100 text-slate-500 rounded-xl font-black text-sm hover:bg-slate-200 transition-all flex items-center justify-center gap-2 whitespace-nowrap"
                            >
                                <X size={16} />
                                나중에
                            </button>
                            <button
                                type="button"
                                onClick={() => onDismiss(referral.id)}
                                className="px-4 py-3 bg-rose-50 text-rose-500 rounded-xl font-black text-sm hover:bg-rose-100 transition-all flex items-center justify-center gap-2 whitespace-nowrap"
                            >
                                <Trash2 size={16} />
                                제외
                            </button>
                            {Boolean(referral.source === 'registered' || referral.refNo || referral.referralId) ? (
                                <button
                                    type="button"
                                    onClick={() => onImport({
                                        targetReferralId: referral.refNo || referral.referralId,
                                        source: 'registered',
                                        refNo: referral.refNo,
                                        referralId: referral.referralId
                                    })}
                                    className="flex-1 py-3 bg-slate-100 text-slate-700 hover:bg-slate-200 rounded-xl font-black text-sm transition-all flex items-center justify-center gap-2 whitespace-nowrap"
                                >
                                    <FileInput size={16} />
                                    등록된 의뢰 보기
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    data-testid="referral-mail-register-btn"
                                    onClick={() => onImport(mergedReferral)}
                                    className="flex-1 py-3 bg-blue-500 text-white rounded-xl font-black text-sm shadow-lg shadow-blue-200 hover:bg-blue-600 transition-all flex items-center justify-center gap-2 whitespace-nowrap"
                                >
                                    <FileInput size={16} />
                                    신규 의뢰 등록
                                </button>
                            )}
                        </div>
                    );

                    return (
                        <div
                            key={itemKey}
                            className={`bg-white rounded-2xl border-2 transition-all duration-300 overflow-hidden ${isExpanded
                                ? 'border-amber-400 shadow-xl'
                                : 'border-amber-100 hover:border-amber-300 hover:shadow-md'
                                }`}
                        >
                            <div
                                data-testid="referral-inbox-row-header"
                                className="p-4 cursor-pointer flex items-center justify-between gap-2"
                                onClick={() => setExpandedId(isExpanded ? null : referral.id)}
                            >
                                <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                                    <div className="w-10 h-10 sm:w-12 sm:h-12 bg-gradient-to-br from-amber-100 to-orange-100 rounded-xl flex items-center justify-center shrink-0">
                                        <User className="text-amber-600" size={22} />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <span className="text-base sm:text-lg font-black text-slate-900">{mergedReferral.name || '이름 미입력'}</span>
                                            {referral.source === 'mail' && (
                                                <span className="text-[10px] font-black text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full">메일</span>
                                            )}
                                            <AssignmentChip item={referral} />
                                            <span className="text-xs font-bold text-slate-400">
                                                ({mergedReferral.gender || '성별미상'}{mergedReferral.age ? `, ${String(mergedReferral.age).replace('세', '')}세` : ''})
                                            </span>
                                        </div>
                                        {referral.source === 'mail' && !String(referral.name || '').trim() && (
                                            <p className="text-[11px] font-bold text-amber-600 mt-0.5">
                                                항목을 읽지 못했어요 · 원본 확인 필요
                                            </p>
                                        )}
                                        <div className="flex items-center gap-2 sm:gap-3 flex-wrap text-xs font-bold text-slate-500">
                                            {mergedReferral.phone && <span className="flex items-center gap-1"><Phone size={10} />{mergedReferral.phone}</span>}
                                            {mergedReferral.agency && <span className="flex items-center gap-1"><Building2 size={10} />{mergedReferral.agency}</span>}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                                    <span className="text-xs font-bold text-amber-600 bg-amber-50 px-2.5 sm:px-3 py-1 rounded-full whitespace-nowrap">
                                        {referral.registrationDate || new Date(referral.createdAt).toLocaleDateString('ko-KR')}
                                    </span>
                                    <ChevronRight className={`text-slate-400 transition-transform ${isExpanded ? 'rotate-90' : ''}`} size={20} />
                                </div>
                            </div>

                            {isExpanded && (
                                <div className="px-4 pb-4 border-t border-slate-100 animate-in slide-in-from-top-2 duration-200">
                                    {isSplitMailView ? (
                                        <div
                                            data-testid="referral-mail-split-view"
                                            className="mt-3 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
                                        >
                                            <div className="lg:col-span-7 lg:sticky lg:top-4 min-w-0">
                                                <MailDocumentViewer
                                                    attachments={referral.attachments}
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
                                                {assignment && (
                                                    <AssignmentControls
                                                        item={referral}
                                                        info={assignment}
                                                        users={users}
                                                        onUpdated={onItemUpdated as any}
                                                        showToast={showToast}
                                                    />
                                                )}
                                                {referral.mail && (
                                                    <MailReferralDetails
                                                        item={referral as any}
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
                                                            handleDraftFieldChange(referral, field, value)
                                                        }
                                                    />
                                                )}
                                                {actionButtons}
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            {assignment && (
                                                <AssignmentControls
                                                    item={referral}
                                                    info={assignment}
                                                    users={users}
                                                    onUpdated={onItemUpdated as any}
                                                    showToast={showToast}
                                                />
                                            )}
                                            {referral.problem && (
                                                <div className="mt-3 p-3 bg-slate-50 rounded-xl">
                                                    <span className="text-[10px] font-black text-slate-400">주문제</span>
                                                    <p className="text-xs font-bold text-slate-700 mt-1">{referral.problem}</p>
                                                </div>
                                            )}
                                            {referral.reason && (
                                                <div className="mt-2 p-3 bg-slate-50 rounded-xl max-h-32 overflow-y-auto">
                                                    <span className="text-[10px] font-black text-slate-400">의뢰 사유</span>
                                                    <p className="text-xs font-bold text-slate-600 mt-1 whitespace-pre-wrap">{referral.reason}</p>
                                                </div>
                                            )}
                                            <div className="mt-3">{actionButtons}</div>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default ReferralInbox;
