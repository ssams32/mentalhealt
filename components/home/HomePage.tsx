import React, { useMemo, useState, useEffect } from 'react';
import { IntakeAssignmentInfo, Referral, SuicideAttempterReferral, User, Team } from '../../types';
import { apiClient } from '../../services/apiClient';
import DismissedWebsiteReferrals from './DismissedWebsiteReferrals';
import { getOrgConfig, getOrgShortName } from '../../services/orgConfig';
import { Trash2 } from 'lucide-react';
import ReferralInbox from './ReferralInbox';
import SuicideMailReviewInbox from './SuicideMailReviewInbox';
import WorkQueuePanel from './WorkQueuePanel';
import KeyStatsPanel from './KeyStatsPanel';
import ReleaseNotesCard from './ReleaseNotesCard';
import { filterHomeWebsiteItems, resolveMailIntakeEnabled } from '../../utils/homeReferralVisibility';
import { collapseSuspectedDuplicates, deduplicateReferrals, normalizeDate, shouldDisplayUnnamedMailReferral } from '../../utils/clientIdentity';
import { todayKST } from '../../utils/date';
import { isWebsiteReferralItem } from '../../shared/referralDomain';
import { canViewSuicideOverview, normalizeSuicideAccessScope } from '../../shared/suicideAccess';

interface HomePageProps {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    unregistered: Referral[];
    trashCount: number;
    currentUser: User;
    users: User[];
    onNavigate: (page: string) => void;
    onImportReferral: (pendingData: any) => void;
    websiteReferralItems?: any[];
    setWebsiteReferralItems?: React.Dispatch<React.SetStateAction<any[]>>;
    suicideMailCandidates?: any[];
    setSuicideMailCandidates?: React.Dispatch<React.SetStateAction<any[]>>;
    mailIntakeEnabled?: boolean;
    onRegisterSuicideCandidate?: (candidate: any) => void;
    onDismissSuicideCandidate?: (id: string) => void;
    onRefreshPendingLists?: () => void | Promise<void>;
    pendingReferrals?: any[];
    setPendingReferrals?: React.Dispatch<React.SetStateAction<any[]>>;
    selectedTeam: Team | 'all';
    setSelectedTeam: (team: Team | 'all') => void;
    showToast?: (msg: string) => void;
}

const HomePage: React.FC<HomePageProps> = ({
    referrals,
    suicideAttempters,
    unregistered,
    trashCount,
    currentUser,
    users,
    onNavigate,
    onImportReferral,
    websiteReferralItems,
    setWebsiteReferralItems,
    suicideMailCandidates = [],
    setSuicideMailCandidates,
    mailIntakeEnabled: mailIntakeEnabledProp,
    onRegisterSuicideCandidate,
    onDismissSuicideCandidate,
    onRefreshPendingLists,
    pendingReferrals,
    setPendingReferrals,
    selectedTeam,
    showToast,
}) => {
    const activeWebsiteItems = websiteReferralItems || pendingReferrals || [];
    const updateWebsiteItems = setWebsiteReferralItems || setPendingReferrals || (() => {});
    const suicideAccessScope = normalizeSuicideAccessScope(getOrgConfig()?.suicideAccessScope);
    const showSuicideOverview = canViewSuicideOverview(currentUser, suicideAccessScope);

    const [assignment, setAssignment] = useState<IntakeAssignmentInfo | null>(null);
    const [mailIntakeEnabled, setMailIntakeEnabled] = useState(mailIntakeEnabledProp ?? true);
    useEffect(() => {
        apiClient.getIntakeAssignment().then(setAssignment).catch(() => setAssignment(null));
    }, []);
    useEffect(() => {
        if (typeof mailIntakeEnabledProp === 'boolean') {
            setMailIntakeEnabled(mailIntakeEnabledProp);
            return;
        }
        let active = true;
        apiClient.getMailIntakeEnabled()
            .then(status => {
                if (active) setMailIntakeEnabled(resolveMailIntakeEnabled(status));
            })
            .catch(() => {
                if (active) setMailIntakeEnabled(true);
            });
        return () => { active = false; };
    }, [mailIntakeEnabledProp]);

    const visibleWebsiteItems = useMemo(
        () => filterHomeWebsiteItems(activeWebsiteItems, mailIntakeEnabled),
        [activeWebsiteItems, mailIntakeEnabled],
    );

    const handleDismissReferral = async (id: string) => {
        if (!window.confirm('이 신규 의뢰를 목록에서 제외하시겠습니까?\n(홈 화면 아래 "제외한 신규 의뢰"에서 다시 되살릴 수 있습니다.)')) return;
        try {
            await apiClient.deletePendingReferral(id);
            updateWebsiteItems(prev => prev.filter(p => p.id !== id));
        } catch (err: any) {
            showToast?.(`신규 의뢰를 제외하지 못했습니다: ${err?.message || '네트워크 오류'}`);
        }
    };

    const handleImportReferral = async (pending: any) => {
        onImportReferral(pending);
    };

    const today = todayKST();
    const [todayYear, todayMonth, todayDay] = today.split('-');
    const todayLabel = `${todayYear}년 ${Number(todayMonth)}월 ${Number(todayDay)}일`;

    const stats = useMemo(() => {
        const uniqueReferrals = collapseSuspectedDuplicates(deduplicateReferrals(referrals));
        const uniqueUnregistered = deduplicateReferrals(unregistered);

        const seenSuicide = new Set();
        const uniqueSuicide = suicideAttempters.filter(r => {
            if (!r.uid) return true;
            if (seenSuicide.has(r.uid)) return false;
            seenSuicide.add(r.uid);
            return true;
        });

        const filteredByTeam = selectedTeam === 'all'
            ? uniqueReferrals
            : uniqueReferrals.filter(r => r.team === selectedTeam);

        const ongoing = filteredByTeam.filter(r => r.closureStatus === '미종결').length;
        const closed = filteredByTeam.filter(r => r.closureStatus !== '미종결').length;
        const currentMonthKey = today.slice(0, 7);
        const thisMonth = filteredByTeam.filter(r => normalizeDate(r.requestDate).slice(0, 7) === currentMonthKey).length;

        return {
            total: filteredByTeam.length,
            ongoing,
            closed,
            thisMonth,
            suicideTotal: uniqueSuicide.length,
            unregisteredCount: uniqueUnregistered.length,
            trashCount,
            uniqueReferrals,
            uniqueSuicide,
        };
    }, [referrals, suicideAttempters, unregistered, trashCount, selectedTeam, today]);

    const SummaryMetric = ({
        title,
        value,
        subValue,
        onClick,
    }: {
        title: string;
        value: number;
        subValue?: string;
        onClick: () => void;
    }) => (
        <button
            type="button"
            onClick={onClick}
            className="px-5 py-3 text-left w-full transition-colors hover:bg-slate-50 focus:outline-none focus:bg-slate-50"
        >
            <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">{value.toLocaleString()}</div>
            <div className="text-xs font-semibold text-slate-700 mt-1">{title}</div>
            {subValue && <div className="text-xs text-slate-500 mt-1 tabular-nums">{subValue}</div>}
        </button>
    );

    const orgShort = getOrgShortName().trim();

    return (
        <div className="h-full overflow-y-auto bg-slate-50 px-4 py-4 md:px-6 pb-24 md:pb-6 space-y-5">
            <header className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 pb-3 border-b border-slate-200">
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                    {orgShort ? `${orgShort} 업무 현황` : '업무 현황'}
                </h1>
                <p className="text-xs font-medium text-slate-500 tabular-nums">
                    {todayLabel} 기준, {currentUser?.team ? `${currentUser.team} ` : ''}{currentUser?.name || '사용자'}
                </p>
            </header>

            <section
                aria-label="전체 원장 요약"
                className={`bg-white rounded-lg border border-slate-200 overflow-hidden grid grid-cols-1 md:grid-cols-2 ${showSuicideOverview ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} divide-y md:divide-y-0 md:divide-x divide-slate-200`}
            >
                <SummaryMetric
                    title="전체 의뢰"
                    value={stats.total}
                    subValue={`진행중 ${stats.ongoing} / 종결 ${stats.closed}`}
                    onClick={() => onNavigate('referrals')}
                />
                <SummaryMetric
                    title="이번 달 신규"
                    value={stats.thisMonth}
                    subValue="이번 달 접수 건수"
                    onClick={() => onNavigate('referrals')}
                />
                {showSuicideOverview && (
                    <SummaryMetric
                        title="자살시도자"
                        value={stats.suicideTotal}
                        subValue="집중 사례관리 대상"
                        onClick={() => onNavigate('suicideAttempters')}
                    />
                )}
                <SummaryMetric
                    title="미등록 모니터링"
                    value={stats.unregisteredCount}
                    subValue="등록 보류 관리"
                    onClick={() => onNavigate('referrals')}
                />
            </section>

            <div className="space-y-3">
                <ReferralInbox
                    pendingReferrals={visibleWebsiteItems}
                    mailIntakeEnabled={mailIntakeEnabled}
                    onDismiss={handleDismissReferral}
                    onImport={handleImportReferral}
                    currentUser={currentUser}
                    users={users}
                    assignment={assignment}
                    onItemUpdated={(item) => updateWebsiteItems(prev => prev.map(p => (p.id === item.id ? { ...p, ...item, assignedTeam: item.assignedTeam, assignedStaffId: item.assignedStaffId, assignedStaffName: item.assignedStaffName } : p)))}
                    onSyncComplete={async () => {
                        if (onRefreshPendingLists) {
                            await onRefreshPendingLists();
                            return;
                        }
                        try {
                            const [raw, rawSuicide] = await Promise.all([
                                apiClient.getPendingReferrals(),
                                showSuicideOverview ? apiClient.getPendingSuicideMailCandidates().catch(() => []) : Promise.resolve([]),
                            ]);
                            const uniqueMap = new Map();
                            (Array.isArray(raw) ? raw : []).forEach((item: any) => {
                                if (!isWebsiteReferralItem(item, { rejectSpam: true })) return;
                                if (!String(item?.name || '').trim() && !shouldDisplayUnnamedMailReferral(item)) return;
                                const key = item.id || item.externalIdx || `${item.name}_${item.phone || ''}`;
                                if (!uniqueMap.has(key)) uniqueMap.set(key, item);
                            });
                            updateWebsiteItems(Array.from(uniqueMap.values()));
                            if (setSuicideMailCandidates) {
                                setSuicideMailCandidates(Array.isArray(rawSuicide) ? rawSuicide : []);
                            }
                        } catch (e) {
                            console.error('Failed to reload pending after sync', e);
                        }
                    }}
                    showToast={showToast}
                />

                {showSuicideOverview && onDismissSuicideCandidate && onRegisterSuicideCandidate && (
                    <SuicideMailReviewInbox
                        candidates={suicideMailCandidates}
                        mailIntakeEnabled={mailIntakeEnabled}
                        showWhenEmpty={false}
                        onDismiss={onDismissSuicideCandidate}
                        onRegisterToLedger={onRegisterSuicideCandidate}
                        currentUser={currentUser}
                        users={users}
                        assignment={assignment}
                        suicideAccessScope={suicideAccessScope}
                        onItemUpdated={(item) => setSuicideMailCandidates?.(prev => prev.map(p => (p.id === item.id ? { ...p, ...item } : p)))}
                        onRefreshComplete={onRefreshPendingLists}
                        showToast={showToast}
                    />
                )}

                <DismissedWebsiteReferrals
                    onRestored={(item) => {
                        const isSuicideItem =
                            item?.isSuicideCandidate === true
                            || item?.intakeTarget === 'suicide_attempter'
                            || item?.mail?.suicideCandidate === true;
                        if (isSuicideItem) {
                            setSuicideMailCandidates?.(prev => [item, ...prev.filter(p => p.id !== item.id)]);
                        } else {
                            updateWebsiteItems(prev => [item, ...prev.filter(p => p.id !== item.id)]);
                        }
                    }}
                    showToast={showToast}
                />
            </div>

            <KeyStatsPanel referrals={stats.uniqueReferrals} suicideAttempters={stats.uniqueSuicide} currentUser={currentUser} />

            {getOrgConfig().homeWorkQueueVisible && (
                <WorkQueuePanel
                    referrals={referrals}
                    suicideAttempters={suicideAttempters}
                    currentUser={currentUser}
                    users={users}
                    suicideAccessScope={suicideAccessScope}
                    onOpenReferral={(refNo) => onImportReferral({ targetReferralId: refNo, source: 'registered' })}
                    onOpenSuicideAttempters={() => {
                        if (showSuicideOverview) onNavigate('suicideAttempters');
                    }}
                />
            )}

            <ReleaseNotesCard />

            {stats.trashCount > 0 && (
                <div className="flex justify-end">
                    <button
                        onClick={() => onNavigate('referrals')}
                        className="flex items-center gap-2 text-xs font-semibold text-slate-600 hover:text-rose-600 transition-colors bg-white border border-slate-200 px-3 py-2 rounded"
                    >
                        <Trash2 size={14} className="shrink-0" />
                        휴지통 ({stats.trashCount})
                    </button>
                </div>
            )}
        </div>
    );
};

export default HomePage;
