import React from 'react';
import { User, Page } from '../../types';
import { PAGES_CONFIG, VOICE_CALLS_VISIBLE } from '../../constants';
import * as orgConfig from '../../services/orgConfig';
import { canViewSuicideOverview, normalizeSuicideAccessScope } from '../../shared/suicideAccess';
import { APP_VERSION } from '../../utils/releaseNotes';
import {
    Users,
    HeartPulse,
    FileSearch,
    Database,
    PieChart,
    UserCog,
    LogOut,
    Calculator,
    FileText,
    Map,
    Clock,
    Home,
    PhoneCall,
    ClipboardList,
    GitBranch,
    PenLine,
    StickyNote,
} from 'lucide-react';

import { NotificationBell } from '../notifications/NotificationBell';
import { hasOnlineSurveyPermissionFlag, hasActiveVoiceAiAccess } from '../../utils/permissionFlags';

interface SidebarProps {
    currentUser: User;
    activePage: Page;
    setActivePage: (page: Page) => void;
    onNavigateToReferral?: (referralId: string) => void;
    onOpenOcroSticky?: () => void;
    onLogout: () => void;
    sessionTime?: number;
    pendingCount?: number;
    voicePendingCount?: number;
    surveyPendingCount?: number;
}

const PAGE_ICONS: Record<Page, React.ElementType> = {
    home: Home,
    referrals: Users,
    suicideAttempters: HeartPulse,
    caseAnalysis: FileSearch,
    data: Database,
    reports: PieChart,
    accounts: UserCog,
    aiNotepad: FileText,
    budget: Calculator,
    assets: Map,
    voiceCalls: PhoneCall,
    surveyManagement: ClipboardList,
    genogram: GitBranch,
    mseAssistant: PenLine,
    ocroOrganizer: FileText,
};

const AdminIcon = PAGE_ICONS.accounts;

const Sidebar: React.FC<SidebarProps> = ({
    currentUser,
    activePage,
    setActivePage,
    onNavigateToReferral,
    onOpenOcroSticky,
    onLogout,
    sessionTime,
    pendingCount,
    voicePendingCount,
    surveyPendingCount = 0,
}) => {
    const formatTime = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
    };

    const orgShort = orgConfig.getOrgShortName().trim();
    const navItemBase = 'w-full flex items-center justify-start gap-3 px-3 py-2 rounded transition-colors';
    const navItemActive = 'bg-teal-50 text-teal-800 font-semibold';
    const navItemInactive = 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 font-medium';

    return (
        <>
            <aside className="hidden md:flex w-64 h-screen bg-white border-r border-slate-200 z-30 shrink-0">
                <div className="flex flex-col w-full h-full">
                    <div className="px-3 py-3 border-b border-slate-200">
                        <div className="flex items-center justify-between gap-2 px-3">
                            <div className="flex items-center gap-3 min-w-0">
                                <div className="w-7 h-7 bg-teal-700 rounded flex items-center justify-center text-white font-bold text-xs shrink-0">
                                    {(orgShort || '센터').slice(0, 2)}
                                </div>
                                <h2 className="text-sm font-bold text-slate-900 tracking-tight truncate">
                                    {orgShort ? `${orgShort} 의뢰관리` : '의뢰관리'}
                                </h2>
                            </div>
                            <NotificationBell onNavigate={setActivePage} onNavigateToReferral={onNavigateToReferral} />
                        </div>
                    </div>

                    <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto custom-scrollbar">
                        {(['home', 'referrals', 'suicideAttempters', 'caseAnalysis', 'voiceCalls', 'surveyManagement', 'data', 'reports', 'budget', 'assets', 'accounts'] as Page[]).filter(p => {
                            if (p === 'accounts') return currentUser.role !== 'admin';
                            if (p === 'suicideAttempters') {
                                const scope = normalizeSuicideAccessScope(
                                    typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig()?.suicideAccessScope : undefined,
                                );
                                return canViewSuicideOverview(currentUser, scope);
                            }
                            if (p === 'caseAnalysis') return true;
                            if (p === 'voiceCalls') {
                                if (!VOICE_CALLS_VISIBLE) return false;
                                return hasActiveVoiceAiAccess(currentUser);
                            }
                            if (p === 'surveyManagement') {
                                if (!currentUser || currentUser.status !== 'active') return false;
                                if (currentUser.role === 'admin') return true;
                                return hasOnlineSurveyPermissionFlag(currentUser.permissions);
                            }
                            if (p === 'data') return currentUser.role === 'admin';
                            return true;
                        }).map((page) => {
                            const config = PAGES_CONFIG[page];
                            const pageTitle = page === 'voiceCalls' ? '음성 녹음 분석(AI)' : (config?.title || '');
                            const isActive = activePage === page;
                            const IconComponent = PAGE_ICONS[page];

                            return (
                                <button
                                    key={page}
                                    onClick={() => setActivePage(page)}
                                    className={`${navItemBase} ${isActive ? navItemActive : navItemInactive}`}
                                >
                                    <IconComponent size={16} className="shrink-0" />
                                    <span className="text-sm truncate">{pageTitle}</span>

                                    {page === 'home' && pendingCount !== undefined && pendingCount > 0 && (
                                        <span className="ml-auto min-w-5 h-5 px-1 bg-teal-700 text-white text-[11px] font-semibold rounded flex items-center justify-center tabular-nums">
                                            {pendingCount > 9 ? '9+' : pendingCount}
                                        </span>
                                    )}

                                    {page === 'voiceCalls' && voicePendingCount !== undefined && voicePendingCount > 0 && (
                                        <span className="ml-auto min-w-5 h-5 px-1 bg-amber-600 text-white text-[11px] font-semibold rounded flex items-center justify-center tabular-nums">
                                            {voicePendingCount > 99 ? '99+' : voicePendingCount}
                                        </span>
                                    )}

                                    {page === 'surveyManagement' && surveyPendingCount !== undefined && surveyPendingCount > 0 && (
                                        <span
                                            className="ml-auto min-w-5 h-5 px-1 bg-teal-700 text-white text-[11px] font-semibold rounded flex items-center justify-center tabular-nums"
                                            aria-label={`내게 배정된 미등록 온라인 설문 ${surveyPendingCount > 99 ? '99+' : surveyPendingCount}건`}
                                        >
                                            {surveyPendingCount > 99 ? '99+' : surveyPendingCount}
                                        </span>
                                    )}
                                </button>
                            );
                        })}

                        <div className="pt-3 mt-3 border-t border-slate-200 space-y-1">
                            <p className="px-3 pb-1 text-xs font-semibold text-slate-500">엠히스 보조도구</p>
                            {(['mseAssistant', 'genogram', 'ocroOrganizer'] as Page[]).map((page) => {
                                const config = PAGES_CONFIG[page];
                                const pageTitle = config?.title || '';
                                const isActive = activePage === page;
                                const IconComponent = PAGE_ICONS[page];
                                return (
                                    <button
                                        key={page}
                                        onClick={() => setActivePage(page)}
                                        className={`${navItemBase} ${isActive ? navItemActive : navItemInactive}`}
                                    >
                                        <IconComponent size={16} className="shrink-0" />
                                        <span className="text-sm truncate">{pageTitle}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </nav>

                    <div className="px-3 py-3 border-t border-slate-200 space-y-1 mt-auto">
                        {onOpenOcroSticky && (
                            <button
                                type="button"
                                data-testid="sidebar-ocro-sticky-btn"
                                onClick={onOpenOcroSticky}
                                className="w-full flex items-center justify-between px-3 py-2 rounded hover:bg-slate-100/80 text-slate-600 hover:text-slate-900 transition-colors"
                                title="바탕화면 항상 위 스티커 메모장 열기 (일반 업무 메모, 보안 상담 메모 분리)"
                            >
                                <span className="flex items-center gap-3 text-xs font-medium">
                                    <StickyNote size={16} className="shrink-0" />
                                    <span>스티커 메모</span>
                                </span>
                                <span className="text-[11px] font-medium px-2 py-1 rounded bg-slate-100 text-slate-600">
                                    일반/상담 분리
                                </span>
                            </button>
                        )}

                        {currentUser.role === 'admin' && (
                            <button
                                onClick={() => setActivePage('accounts')}
                                className={`w-full flex items-center justify-start gap-3 px-3 py-2 rounded transition-colors ${
                                    activePage === 'accounts'
                                        ? 'bg-teal-50 text-teal-900'
                                        : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                                }`}
                            >
                                <AdminIcon size={16} className="shrink-0" />
                                <span className="flex flex-col items-start leading-snug min-w-0">
                                    <span className="text-xs font-semibold">관리자 페이지</span>
                                    <span className="text-[11px] text-slate-500 truncate">계정, 홈페이지 API, 기관 설정</span>
                                </span>
                            </button>
                        )}

                        <div className="pt-2 mt-1 border-t border-slate-100 px-3">
                            {sessionTime !== undefined && (
                                <div className={`flex items-center gap-2 mb-2 text-xs font-semibold tabular-nums ${sessionTime < 300 ? 'text-rose-600' : 'text-slate-500'}`}>
                                    <Clock size={12} className="shrink-0" />
                                    <span>{formatTime(sessionTime)}</span>
                                </div>
                            )}

                            <div className="flex items-center gap-3">
                                <div className="w-7 h-7 rounded bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 font-semibold text-xs shrink-0">
                                    {currentUser.name[0]}
                                </div>
                                <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-slate-900 truncate">{currentUser.name}</p>
                                    <p className="text-[11px] text-slate-500 truncate">{currentUser.team}</p>
                                </div>
                                <button
                                    onClick={onLogout}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors text-xs font-medium shrink-0"
                                >
                                    <LogOut size={14} className="shrink-0" />
                                    <span>로그아웃</span>
                                </button>
                            </div>

                            <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                                <span>v{APP_VERSION} Pro</span>
                            </div>
                        </div>
                    </div>
                </div>
            </aside>

            <div className="md:hidden fixed bottom-4 left-4 right-4 bg-white border border-slate-200 shadow-md rounded-lg z-50 px-2 py-1">
                <nav className="flex items-center justify-around h-14">
                    {(['home', 'referrals', 'suicideAttempters', 'reports', 'budget', 'assets'] as Page[]).filter(page => {
                        if (page === 'suicideAttempters') {
                            const scope = normalizeSuicideAccessScope(
                                typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig()?.suicideAccessScope : undefined,
                            );
                            return canViewSuicideOverview(currentUser, scope);
                        }
                        return true;
                    }).map((page) => {
                        const config = PAGES_CONFIG[page];
                        const isActive = activePage === page;
                        const IconComponent = PAGE_ICONS[page];

                        return (
                            <button
                                key={page}
                                onClick={() => setActivePage(page)}
                                aria-label={config?.title || page}
                                className={`flex flex-col items-center justify-center w-11 h-11 rounded transition-colors ${isActive ? 'text-teal-800 bg-teal-50' : 'text-slate-500'}`}
                            >
                                <IconComponent size={18} />
                            </button>
                        );
                    })}
                    <button onClick={onLogout} className="flex flex-col items-center justify-center w-11 h-11 rounded text-slate-400 hover:text-rose-600">
                        <LogOut size={18} />
                    </button>
                </nav>
            </div>
        </>
    );
};

export default Sidebar;
