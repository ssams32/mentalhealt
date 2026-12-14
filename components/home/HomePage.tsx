
import React, { useMemo, useState, useEffect } from 'react';
import { IntakeAssignmentInfo, Referral, SuicideAttempterReferral, User, Team } from '../../types';
import { apiClient } from '../../services/apiClient';
import DismissedWebsiteReferrals from './DismissedWebsiteReferrals';
import { getOrgConfig, getOrgShortName } from '../../services/orgConfig';
import {
    FileText, Users, AlertTriangle, Trash2, Monitor, Bell,
    ArrowRight, TrendingUp, Clock, CheckCircle2, AlertCircle, BarChart3
} from 'lucide-react';
import { ChevronDown } from 'lucide-react';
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

const STAT_CARD_TONES = {
    blue: { ring: 'hover:ring-blue-500/20', soft: 'bg-blue-50', icon: 'text-blue-600' },
    indigo: { ring: 'hover:ring-indigo-500/20', soft: 'bg-indigo-50', icon: 'text-indigo-600' },
    rose: { ring: 'hover:ring-rose-500/20', soft: 'bg-rose-50', icon: 'text-rose-600' },
    emerald: { ring: 'hover:ring-emerald-500/20', soft: 'bg-emerald-50', icon: 'text-emerald-600' },
} as const;
type StatCardColor = keyof typeof STAT_CARD_TONES;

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
    setSelectedTeam,
    showToast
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

    const stats = useMemo(() => {
        const uniqueReferrals = collapseSuspectedDuplicates(deduplicateReferrals(referrals));
        const uniqueUnregistered = deduplicateReferrals(unregistered);

        // 자살시도자 중복 제거 (uid 기준)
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
        const currentMonthKey = todayKST().slice(0, 7);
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
    }, [referrals, suicideAttempters, unregistered, trashCount, selectedTeam]);

    const StatCard = ({
        title, value, subValue, icon: Icon, color, onClick
    }: {
        title: string; value: number; subValue?: string; icon: any; color: StatCardColor; onClick: () => void
    }) => (
        <button
            onClick={onClick}
            className={`bento-card group relative p-[var(--card-padding-md)] rounded-[var(--card-radius-lg)] text-left w-full overflow-hidden hover:ring-2 ${STAT_CARD_TONES[color].ring}`}
        >
            <div className={`absolute -right-4 -top-4 w-32 h-32 ${STAT_CARD_TONES[color].soft} rounded-full opacity-0 group-hover:opacity-100 transition-all duration-500 blur-2xl`} />
            <div className="relative z-10">
                <div className={`w-[44px] h-[44px] rounded-xl ${STAT_CARD_TONES[color].soft} flex items-center justify-center mb-4 group-hover:scale-110 transition-transform duration-300`}>
                    <Icon className={STAT_CARD_TONES[color].icon} size={24} />
                </div>
                <div className="text-[length:var(--font-3xl)] font-black text-slate-800 mb-1 tracking-tight">{value.toLocaleString()}</div>
                <div className="text-[length:var(--font-base)] font-bold text-slate-500">{title}</div>
                {subValue && <div className="text-[length:var(--font-base)] text-slate-400 mt-1 font-medium">{subValue}</div>}
            </div>
            <div className={`absolute bottom-4 right-4 w-8 h-8 rounded-full ${STAT_CARD_TONES[color].soft} flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-300 translate-y-2 group-hover:translate-y-0`}>
                <ArrowRight className={STAT_CARD_TONES[color].icon} size={14} />
            </div>
        </button>
    );

    return (
        <div className="h-full overflow-y-auto bg-transparent p-[var(--content-padding-desktop)] pb-24 md:pb-[var(--content-padding-desktop)] animate-entrance">
            {/* Header */}
            <div className="mb-[var(--space-7)] pl-1">
                <div className="flex items-center gap-3 mb-6">
                    <div className="w-12 h-12 bg-indigo-600 rounded-2xl flex items-center justify-center shadow-lg text-white font-black text-xl">
                        {(getOrgShortName().trim() || '센터').slice(0, 2)}
                    </div>
                    <div>
                        {getOrgShortName().trim() ? (
                            <h2 className="text-sm font-bold text-indigo-600 uppercase tracking-widest">{getOrgShortName().trim()}</h2>
                        ) : null}
                        <h1 className="text-[length:var(--font-3xl)] font-black text-slate-900 tracking-tight">의뢰관리 시스템 대시보드</h1>
                    </div>
                </div>
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                    <div>
                        <h2 className="text-2xl font-black text-slate-800 mb-2 tracking-tight">
                            안녕하세요, {currentUser?.name || '사용자'}님 👋
                        </h2>
                        <p className="text-[length:var(--font-lg)] text-slate-500 font-medium">오늘도 안전한 하루 되세요.</p>
                    </div>
                </div>
            </div>

            <div className="mb-[var(--space-7)] space-y-3">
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

            <div className={`grid grid-cols-1 md:grid-cols-2 ${showSuicideOverview ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-[var(--space-5)] mb-[var(--space-7)]`}>
                <StatCard
                    title="전체 의뢰"
                    value={stats.total}
                    subValue={`진행중 ${stats.ongoing} / 종결 ${stats.closed}`}
                    icon={FileText}
                    color="blue"
                    onClick={() => onNavigate('referrals')}
                />
                <StatCard
                    title="이번 달 신규"
                    value={stats.thisMonth}
                    subValue={getOrgShortName().trim() ? `${getOrgShortName().trim()} 당월 접수` : '당월 접수'}
                    icon={TrendingUp}
                    color="indigo"
                    onClick={() => onNavigate('referrals')}
                />
                {showSuicideOverview && (
                    <StatCard
                        title="자살시도자"
                        value={stats.suicideTotal}
                        subValue="집중 사례관리 대상"
                        icon={AlertTriangle}
                        color="rose"
                        onClick={() => onNavigate('suicideAttempters')}
                    />
                )}
                <StatCard
                    title="미등록 모니터링"
                    value={stats.unregisteredCount}
                    subValue="추후 관리 대상"
                    icon={Monitor}
                    color="emerald"
                    onClick={() => onNavigate('referrals')}
                />
            </div>

            <ReleaseNotesCard />

            {/* Trash (Subtle) */}
            {stats.trashCount > 0 && (
                <div className="flex justify-end">
                    <button
                        onClick={() => onNavigate('referrals')}
                        className="flex items-center gap-2 text-xs font-bold text-slate-400 hover:text-rose-500 transition-colors bg-slate-50 px-3 py-2 rounded-lg"
                    >
                        <Trash2 size={14} />
                        휴지통 ({stats.trashCount})
                    </button>
                </div>
            )}

        </div>
    );
};

export default HomePage;
