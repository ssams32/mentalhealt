import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { AlertTriangle, ExternalLink, Lock, StickyNote } from 'lucide-react';
import { User, Referral, SuicideAttempterReferral, Team, Page, Note, Attachment } from './types';
import { initialReferrals, initialSuicideAttempterReferrals, PAGES_CONFIG, VOICE_CALLS_VISIBLE } from './constants';
import { apiClient, registerSessionExpiredHandler, notifySessionExpired, resetSessionExpiredGuard } from './services/apiClient';
import { safeSessionStorage } from './utils/safeLocalStorage';
import { todayKST } from './utils/date';
import { clearBrowserStoredClientData, clearOcroBrowserStorage, removeLedgerCacheLeftByOlderVersions } from './utils/sessionCleanup';
import LoginScreen from './components/auth/LoginScreen';
import SetupWizard from './components/setup/SetupWizard';
import { initOrgConfig, refreshOrgConfig, subscribeOrgConfig, getOrgConfig, getTeams, getRegions, getOrgShortName, getSuicideAccessScope, getAnonymizeDestroyedSuicide } from './services/orgConfig';
import Sidebar from './components/layout/Sidebar';
import ManualLinksBar from './components/layout/ManualLinksBar';
import ReferralDashboardV2 from './components/referrals/ReferralDashboardV2';

// ...

import SuicideAttemptersPage from './components/suicideAttempters/SuicideAttemptersPage';

import InactivityTimer from './components/auth/InactivityTimer';
import Toast from './components/common/Toast';
import HomePage from './components/home/HomePage';
import MhisTransferModal, { type MhisRowSyncPatch } from './components/mhis/MhisTransferModal';
import MhisSyncStatusWidget from './components/mhis/MhisSyncStatusWidget';
import { mhisTransferApi } from './services/mhisTransferApi';
import { buildTransferredReferralDraft, DuplicateSaTransferError } from './utils/handleTransferToReferral';
import type { LedgerType } from './types/mhisTransfer';
import { PASSWORD_RECOMMENDATION_TEXT } from './utils/passwordPolicy';
import { confirmLeaveWithUnsavedChanges } from './utils/unsavedChanges';
import { mergeReferralEdits } from './utils/referralMerge';
import { lazyPage } from './utils/lazyPage';
import { qrTokenFromSearch } from './utils/assetLabels';
import { filterHomeWebsiteItems, resolveMailIntakeEnabled } from './utils/homeReferralVisibility';
import { isWebsiteReferralItem, normalizeReferralPath, toKstDateString } from './shared/referralDomain';
import {
    buildReferralTransferPrefillFromSuicide,
    canBeSuicideAssignee,
    canViewSuicideOverview,
    isEligibleSuicideAssigneeName,
    shouldMaskDestroyedSuicideRecord,
    suicideShareTokenFromSearch,
} from './shared/suicideAccess';
import {
    buildReferralCompositeIndex,
    getReferralLookupId,
    isSameReferralIdentity,
    isSummaryReferral,
    isSummarySuicideReferral,
    mergeFullReferralIntoList,
    normalizeAge,
    normalizeFullReferral,
    normalizeFullSuicideReferral,
    prepareReferralForUpdate,
} from './utils/clientIdentity';
import { loadReferralsWithGuard } from './utils/referralLoadGuard';
import OcroOrganizerWorkspace, { buildOcroPrefillFromReferral, type OcroPrefillContext } from './components/ocro/OcroOrganizerWorkspace';
import OcroStickyNoteHost, { type OcroStickyNoteHostHandle } from './components/ocro/OcroStickyNoteHost';
import { APP_VERSION } from './utils/releaseNotes';

const CaseAnalysisSystem = lazyPage(() => import('./components/caseAnalysis/CaseAnalysisSystem'));
const DataManagementPage = lazyPage(() => import('./components/data/DataManagementPage'));
const ReportsPage = lazyPage(() => import('./components/reports/ReportsPage'));
const AccountsPage = lazyPage(() => import('./components/accounts/AccountsPage'));
const BudgetPage = lazyPage(() => import('./components/budget/BudgetPage').then(m => ({ default: m.BudgetPage })));
const CallAutomationPage = lazyPage(() => import('./components/calls/CallAutomationPage').then(m => ({ default: m.CallAutomationPage })));
const SurveyManagementPage = lazyPage(() => import('./components/survey/SurveyManagementPage').then(m => ({ default: m.SurveyManagementPage })));
const AssetListPage = lazyPage(() => import('./components/assets/AssetListPage'));
const AssetScanPage = lazyPage(() => import('./components/assets/AssetScanPage'));
const SuicideSharePage = lazyPage(() => import('./components/suicideAttempters/SuicideSharePage'));

const PW_RECOMMEND_KEY = 'pwChangeRecommended';

declare var _: any;

// --- Error Boundary Component ---
interface ErrorBoundaryProps {
    children: React.ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: any;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false, error: null };
    }
    static getDerivedStateFromError(error: any) { return { hasError: true, error }; }
    componentDidCatch(error: any, errorInfo: any) { console.error("Global React Error:", error, errorInfo); }
    render() {
        if (this.state.hasError) {
            return (
                <div className="flex flex-col items-center justify-center h-screen bg-red-50 p-10 text-center">
                    <h1 className="text-2xl font-bold text-red-600 mb-4">애플리케이션 오류 발생</h1>
                    <pre className="bg-white p-4 rounded-xl border border-red-200 text-left text-xs overflow-auto max-w-2xl">
                        {this.state.error?.toString()}
                    </pre>
                    <button onClick={() => window.location.reload()} className="mt-6 px-6 py-2 bg-red-600 text-white rounded-xl font-bold">새로고침</button>
                </div>
            );
        }
        return this.props.children;
    }
}

import { isPermissionFlagGranted, hasOnlineSurveyPermissionFlag, hasActiveVoiceAiAccess } from './utils/permissionFlags';

const hasOnlineSurveyAccess = (user: User | null): boolean =>
    Boolean(user && user.status === 'active' && (
        user.role === 'admin' ||
        hasOnlineSurveyPermissionFlag(user.permissions)
    ));

function App() {
    const [suicideShareToken] = useState(() => suicideShareTokenFromSearch(window.location.search));
    const [currentUser, setCurrentUser] = useState<User | null>(() => {
        if (suicideShareTokenFromSearch(window.location.search)) {
            return null;
        }
        try {
            const savedUser = safeSessionStorage.getItem('currentUser');
            return savedUser ? JSON.parse(savedUser) : null;
        } catch (e) {
            console.error("Failed to parse user from sessionStorage", e);
            return null;
        }
    });



    const [users, setUsers] = useState<User[]>([]);

    const [referrals, setReferrals] = useState<Referral[]>(initialReferrals);
    const [unregisteredCandidates, setUnregisteredCandidates] = useState<Referral[]>([]);
    const [suicideAttempterReferrals, setSuicideAttempterReferrals] = useState<SuicideAttempterReferral[]>(initialSuicideAttempterReferrals);

    const [isLoadingData, setIsLoadingData] = useState(true);
    const [isReferralsLoading, setIsReferralsLoading] = useState(true);

    const [activePage, setActivePage] = useState<Page>('home');
    const [scannedQrToken, setScannedQrToken] = useState(() => qrTokenFromSearch(window.location.search));
    const [isSuicideExcelFullscreen, setIsSuicideExcelFullscreen] = useState(false);
    const [selectedTeam, setSelectedTeam] = useState<Team | 'all'>('all');

    const [toastMessage, setToastMessage] = useState('');
    const [pendingTransfer, setPendingTransfer] = useState<Partial<Omit<Referral, 'refNo' | 'clientId'>> | null>(null);
    const [pendingSuicideTransfer, setPendingSuicideTransfer] = useState<(Partial<SuicideAttempterReferral> & { pendingReferralId?: string }) | null>(null);
    const [mhisModalTarget, setMhisModalTarget] = useState<{ ledgerType: LedgerType; rowId: string } | null>(null);
    const [mhisSyncTick, setMhisSyncTick] = useState<number>(0);

    const [websiteReferralItems, setWebsiteReferralItems] = useState<any[]>([]);
    const [suicideMailCandidates, setSuicideMailCandidates] = useState<any[]>([]);
    const [mailIntakeEnabled, setMailIntakeEnabled] = useState<boolean>(true);
    const autoRefreshedUserRef = useRef<string | null>(null);
    const [voicePendingCount, setVoicePendingCount] = useState<number>(0);
    const [surveyPendingCount, setSurveyPendingCount] = useState<number>(0);
    // 🏢 기관 설정 (다센터 지원): 부팅 시 /api/settings 로드, 실패 시 constants 폴백
    const [orgReady, setOrgReady] = useState(false);
    const [needsSetup, setNeedsSetup] = useState(false);
    const [, setOrgConfigVersion] = useState(0);
    useEffect(() => subscribeOrgConfig(() => setOrgConfigVersion(v => v + 1)), []);
    useEffect(() => {
        if (suicideShareToken) {
            setNeedsSetup(false);
            setOrgReady(true);
            try {
                document.title = '자살시도자 의뢰대장 · 팀즈 공유';
            } catch {}
            return;
        }
        let cancelled = false;
        initOrgConfig().then((cfg) => {
            if (!cancelled) {
                setNeedsSetup(!cfg.setupCompleted);
                setOrgReady(true);
                try {
                    const shortName = getOrgShortName().trim();
                    document.title = shortName ? `${shortName} 의뢰관리 시스템` : '의뢰관리 시스템';
                } catch {}
            }
        }).catch(() => {
            if (!cancelled) { setNeedsSetup(false); setOrgReady(true); }
        });
        return () => { cancelled = true; };
    }, [suicideShareToken]);

    useEffect(() => {
        if (activePage !== 'suicideAttempters' && isSuicideExcelFullscreen) {
            setIsSuicideExcelFullscreen(false);
        }
    }, [activePage, isSuicideExcelFullscreen]);
    const referralsRef = useRef(referrals);
    useEffect(() => { referralsRef.current = referrals; }, [referrals]);
    const suicideAttemptersRef = useRef(suicideAttempterReferrals);
    useEffect(() => { suicideAttemptersRef.current = suicideAttempterReferrals; }, [suicideAttempterReferrals]);
    const referralCompositeIndex = useMemo(() => buildReferralCompositeIndex(referrals), [referrals]);
    const referralCompositeIndexRef = useRef(referralCompositeIndex);
    useEffect(() => { referralCompositeIndexRef.current = referralCompositeIndex; }, [referralCompositeIndex]);

    // Route guard for direct URL / hash navigation to voice features
    useEffect(() => {
        const handleRouteCheck = () => {
            const path = window.location.pathname.toLowerCase();
            const hash = window.location.hash.toLowerCase();
            const isVoiceRoute = VOICE_CALLS_VISIBLE && (path.includes('/voice') || path.includes('/recording') || path.includes('/ai-analysis') || hash.includes('voice') || hash.includes('recording'));
            if (isVoiceRoute) {
                const canAccess = hasActiveVoiceAiAccess(currentUser);
                if (canAccess) {
                    setActivePage('voiceCalls');
                } else {
                    setActivePage('home');
                    if (currentUser) {
                        showToast('음성 녹음 분석(AI) 화면에 접근할 권한이 없습니다.');
                    }
                }
            }
        };
        handleRouteCheck();
        window.addEventListener('popstate', handleRouteCheck);
        window.addEventListener('hashchange', handleRouteCheck);
        return () => {
            window.removeEventListener('popstate', handleRouteCheck);
            window.removeEventListener('hashchange', handleRouteCheck);
        };
    }, [currentUser]);

    const [isOfflineFallback, setIsOfflineFallback] = useState(false);
    const currentUserRef = useRef(currentUser);
    useEffect(() => { currentUserRef.current = currentUser; }, [currentUser]);
    const protectedLoadInFlightRef = useRef<string | null>(null);
    const referralLoadGenerationRef = useRef(0);
    const referralRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const fullReferralsLoadRef = useRef<Promise<Referral[]> | null>(null);
    const fullSuicideLoadRef = useRef<Promise<SuicideAttempterReferral[]> | null>(null);

    useEffect(() => {
        return () => {
            referralLoadGenerationRef.current += 1;
            if (referralRecoveryTimerRef.current) {
                clearTimeout(referralRecoveryTimerRef.current);
                referralRecoveryTimerRef.current = null;
            }
        };
    }, []);

    const loadSuicideAttempterDataForUser = useCallback((targetUser: User | null): Promise<void> => {
        if (!targetUser) return Promise.resolve();
        const allowed = canViewSuicideOverview(targetUser, getSuicideAccessScope());
        const loader = allowed
            ? apiClient.getSuicideAttempters({ view: 'summary' })
            : apiClient.getMyOpenSuicideWorkQueue();
        return loader.then(loadedSAs => {
            if (Array.isArray(loadedSAs)) {
                const parseUid = (uid: string) => {
                    if (!uid) return { year: 0, num: 0 };
                    const parts = uid.split('-');
                    if (parts.length < 2) return { year: 0, num: 0 };
                    let year = parseInt(parts[0]);
                    if (year < 100) year += 2000;
                    const num = parseInt(parts[1]);
                    return { year, num };
                };
                const sortedSAs = [...loadedSAs].sort((a, b) => {
                    const valA = parseUid(a.uid || "");
                    const valB = parseUid(b.uid || "");
                    if (valB.year !== valA.year) return valB.year - valA.year;
                    return valB.num - valA.num;
                });
                setSuicideAttempterReferrals(sortedSAs.length > 0 ? sortedSAs : initialSuicideAttempterReferrals);
            }
        }).catch(e => console.error("SAs fetch failed", e));
    }, []);

    const loadProtectedData = useCallback((actorOverride?: User | null) => {
        const effectiveActor = actorOverride ?? currentUserRef.current;
        const actorKey = String(effectiveActor?.id || effectiveActor?.username || 'anonymous');
        if (protectedLoadInFlightRef.current === actorKey) {
            return;
        }
        protectedLoadInFlightRef.current = actorKey;

        const usersTask = apiClient.getUsers().then(loadedUsers => {
            if (loadedUsers && Array.isArray(loadedUsers) && loadedUsers.length > 0) {
                setUsers(loadedUsers);
            } else {
                setIsOfflineFallback(true);
            }
        }).catch(e => {
            console.warn('Users fetch failed', e);
        });

        const generation = ++referralLoadGenerationRef.current;
        if (referralRecoveryTimerRef.current) {
            clearTimeout(referralRecoveryTimerRef.current);
            referralRecoveryTimerRef.current = null;
        }

        const recoveryDelaysMs = [5000, 10000, 20000];
        const runGuardedSummaryReferralLoad = async (recoveryRound = 0): Promise<void> => {
            const outcome = await loadReferralsWithGuard<Referral>({
                fetchReferrals: () => apiClient.getReferrals({ view: 'summary' }),
                getExistingReferrals: () => referralsRef.current,
                isCancelled: () => referralLoadGenerationRef.current !== generation,
                onError: (err) => console.error("Referrals fetch failed", err),
            });
            if (outcome.status === 'cancelled' || referralLoadGenerationRef.current !== generation) {
                return;
            }
            if (outcome.status === 'updated') {
                referralsRef.current = outcome.referrals;
                setReferrals(outcome.referrals);
                setIsOfflineFallback(false);
                return;
            }
            if (outcome.status === 'empty') {
                referralsRef.current = initialReferrals;
                setReferrals(initialReferrals);
                setIsOfflineFallback(false);
                return;
            }
            if (outcome.preservedExisting) {
                setIsOfflineFallback(false);
                return;
            }
            setIsOfflineFallback(true);
            if (recoveryRound < recoveryDelaysMs.length && currentUserRef.current) {
                referralRecoveryTimerRef.current = setTimeout(() => {
                    referralRecoveryTimerRef.current = null;
                    if (referralLoadGenerationRef.current === generation && currentUserRef.current) {
                        runGuardedSummaryReferralLoad(recoveryRound + 1).catch(() => {});
                    }
                }, recoveryDelaysMs[recoveryRound]);
            }
        };

        const referralsTask = runGuardedSummaryReferralLoad().finally(() => {
            if (referralLoadGenerationRef.current === generation) {
                setIsReferralsLoading(false);
            }
        });

        const suicideTask = loadSuicideAttempterDataForUser(effectiveActor);

        const unregisteredTask = apiClient.getUnregistered({ view: 'summary' }).then(loadedUnregistered => {
            if (Array.isArray(loadedUnregistered)) setUnregisteredCandidates(loadedUnregistered);
        }).catch(e => console.error("Unregistered fetch failed", e));

        Promise.allSettled([usersTask, referralsTask, suicideTask, unregisteredTask]).finally(() => {
            if (protectedLoadInFlightRef.current === actorKey) {
                protectedLoadInFlightRef.current = null;
            }
        });
    }, [loadSuicideAttempterDataForUser]);

    const ensureAllFullReferrals = useCallback(async (): Promise<Referral[]> => {
        if (!referralsRef.current.some(isSummaryReferral)) {
            return referralsRef.current;
        }
        if (fullReferralsLoadRef.current) {
            return fullReferralsLoadRef.current;
        }
        const generation = referralLoadGenerationRef.current;
        const task = (async () => {
            const outcome = await loadReferralsWithGuard<Referral>({
                fetchReferrals: () => apiClient.getReferrals(),
                getExistingReferrals: () => referralsRef.current,
                isCancelled: () => referralLoadGenerationRef.current !== generation,
                onError: (err) => console.error("Full referrals fetch failed", err),
            });
            if (outcome.status === 'updated') {
                const loadedFull = outcome.referrals.map(normalizeFullReferral);
                referralsRef.current = loadedFull;
                setReferrals(loadedFull);
                return loadedFull;
            }
            return referralsRef.current;
        })().finally(() => {
            if (fullReferralsLoadRef.current === task) {
                fullReferralsLoadRef.current = null;
            }
        });
        fullReferralsLoadRef.current = task;
        return task;
    }, []);

    const ensureAllFullSuicideAttempters = useCallback(async (): Promise<SuicideAttempterReferral[]> => {
        if (!suicideAttemptersRef.current.some(isSummarySuicideReferral)) {
            return suicideAttemptersRef.current;
        }
        if (fullSuicideLoadRef.current) {
            return fullSuicideLoadRef.current;
        }
        const generation = referralLoadGenerationRef.current;
        const task = (async () => {
            const outcome = await loadReferralsWithGuard<SuicideAttempterReferral>({
                fetchReferrals: () => apiClient.getSuicideAttempters(),
                getExistingReferrals: () => suicideAttemptersRef.current,
                isCancelled: () => referralLoadGenerationRef.current !== generation,
                onError: (err) => console.error("Full suicide attempters fetch failed", err),
            });
            if (outcome.status === 'updated') {
                const loadedFull = outcome.referrals.map(normalizeFullSuicideReferral);
                suicideAttemptersRef.current = loadedFull;
                setSuicideAttempterReferrals(loadedFull);
                return loadedFull;
            }
            return suicideAttemptersRef.current;
        })().finally(() => {
            if (fullSuicideLoadRef.current === task) {
                fullSuicideLoadRef.current = null;
            }
        });
        fullSuicideLoadRef.current = task;
        return task;
    }, []);

    useEffect(() => {
        if (suicideShareToken) {
            setIsLoadingData(false);
            setIsReferralsLoading(false);
            return;
        }
        console.log("Frontend Version: 2.2.5 (Performance Optimized)");

        const escapeHatch = setTimeout(() => {
            setIsLoadingData(prev => {
                if (prev) {
                    console.warn("[App] Emergency Escape Hatch Triggered: Loading took > 15s. Switching to offline cache.");
                    setIsOfflineFallback(true);
                    return false;
                }
                return prev;
            });
        }, 15000);

        const loadData = async () => {
            try {
                if (apiClient.isAvailable()) {
                    let verifiedUser: User | null = null;
                    try {
                        const meRes = await apiClient.getMe();
                        if (meRes && meRes.success && meRes.user) {
                            console.log('[Auth] Active session verified for user:', meRes.user.name);
                            verifiedUser = meRes.user;
                            setCurrentUser(prev => (prev && JSON.stringify(prev) === JSON.stringify(meRes.user) ? prev : meRes.user));
                            safeSessionStorage.setItem('currentUser', JSON.stringify(meRes.user));
                        } else {
                            safeSessionStorage.removeItem('currentUser');
                            setCurrentUser(null);
                        }
                    } catch (authErr) {
                        safeSessionStorage.removeItem('currentUser');
                        setCurrentUser(null);
                    }

                    if (!verifiedUser) {
                        setIsLoadingData(false);
                        setIsReferralsLoading(false);
                        return;
                    }

                    await initOrgConfig().catch(() => null);
                    setIsLoadingData(false);
                    loadProtectedData(verifiedUser);
                } else {
                    setIsLoadingData(false);
                    setIsReferralsLoading(false);
                    setIsOfflineFallback(true);
                }
            } catch (error) {
                console.error('Error loading data:', error);
                setIsLoadingData(false);
                setIsReferralsLoading(false);
                setIsOfflineFallback(true);
            }
        };

        loadData().finally(() => {
            clearTimeout(escapeHatch);
        });

        return () => {
            clearTimeout(escapeHatch);
        };
    }, [loadProtectedData]);

    const suicideAccessScope = getSuicideAccessScope();
    const canAccessSuicide = canViewSuicideOverview(currentUser, suicideAccessScope);

    const fetchPendingLists = useCallback(async () => {
        try {
            const allowSuicideCandidates = canViewSuicideOverview(currentUser, getSuicideAccessScope());
            const [rawData, rawSuicideCandidates, mailStatus] = await Promise.all([
                apiClient.getPendingReferrals(),
                allowSuicideCandidates ? apiClient.getPendingSuicideMailCandidates().catch(() => []) : Promise.resolve([]),
                apiClient.getMailIntakeEnabled().catch(() => null),
            ]);
            setMailIntakeEnabled(resolveMailIntakeEnabled(mailStatus));

            if (allowSuicideCandidates && Array.isArray(rawSuicideCandidates)) {
                const candidateMap = new Map<string, any>();
                rawSuicideCandidates.forEach((item, index) => {
                    const key = item?.id || item?.externalIdx || `sa_mail_${index}`;
                    if (!candidateMap.has(key)) candidateMap.set(key, item);
                });
                setSuicideMailCandidates(Array.from(candidateMap.values()));
            } else {
                setSuicideMailCandidates([]);
            }

            if (!Array.isArray(rawData)) {
                setWebsiteReferralItems([]);
                return;
            }

            const data = rawData.filter(p => isWebsiteReferralItem(p, { rejectSpam: true }));

            const syncResults = await Promise.all(data.map(async (pending) => {
                try {
                    const syncResult = await apiClient.syncRequest(pending, referralCompositeIndexRef.current);
                    return { pending, alert: syncResult.alert };
                } catch (syncErr) {
                    return { pending, alert: true };
                }
            }));

            const alertItems = syncResults.filter(r => r.alert).map(r => r.pending);

            const uniqueMap = new Map();
            alertItems.forEach(item => {
                const key = item.id || item.externalIdx || `${item.name}_${item.phone || ''}`;
                if (!uniqueMap.has(key)) {
                    uniqueMap.set(key, item);
                }
            });
            setWebsiteReferralItems(Array.from(uniqueMap.values()));
        } catch (err) {
            console.error("[App] Failed to periodic fetch pending website referrals", err);
        }
    }, [currentUser]);

    const prevSuicideScopeRef = useRef(suicideAccessScope);
    useEffect(() => {
        if (!orgReady) {
            prevSuicideScopeRef.current = suicideAccessScope;
            return;
        }
        if (prevSuicideScopeRef.current === suicideAccessScope) return;
        prevSuicideScopeRef.current = suicideAccessScope;
        if (!currentUser) return;
        loadSuicideAttempterDataForUser(currentUser);
        fetchPendingLists();
    }, [orgReady, suicideAccessScope, currentUser, loadSuicideAttempterDataForUser, fetchPendingLists]);

    useEffect(() => {
        if (!currentUser) return;
        fetchPendingLists();
        const interval = setInterval(fetchPendingLists, 60_000);
        return () => clearInterval(interval);
    }, [currentUser, fetchPendingLists]);

    useEffect(() => {
        if (!currentUser) {
            autoRefreshedUserRef.current = null;
            return;
        }
        const sessionUserKey = String(currentUser.id || currentUser.username || '');
        if (!sessionUserKey || autoRefreshedUserRef.current === sessionUserKey) return;
        autoRefreshedUserRef.current = sessionUserKey;

        let cancelled = false;
        (async () => {
            const status = await apiClient.getMailIntakeEnabled().catch(() => null);
            const enabled = resolveMailIntakeEnabled(status);
            if (cancelled) return;
            setMailIntakeEnabled(enabled);
            if (!enabled) return;
            const refreshed = await apiClient.refreshMailIntake().catch(() => null);
            if (!cancelled && refreshed?.ran && (refreshed.processed ?? 0) > 0) {
                await fetchPendingLists();
            }
        })();

        return () => { cancelled = true; };
    }, [currentUser, fetchPendingLists]);

    // Periodic fetch for voice call stats (voicePendingCount)
    useEffect(() => {
        if (!currentUser || !VOICE_CALLS_VISIBLE) return;

        const fetchVoiceStats = async () => {
            try {
                const s = await apiClient.getVoiceCallStats();
                if (s && typeof s.pendingClassification === 'number') {
                    setVoicePendingCount(s.pendingClassification);
                }
            } catch (e) {
                // Ignore silent fetch failures
            }
        };
        fetchVoiceStats();
        const vInterval = setInterval(fetchVoiceStats, 30000);
        return () => clearInterval(vInterval);
    }, [currentUser]);

    // Canonical fetch for the online survey sidebar badge count (red menu badge).
    // Also passed to SurveyManagementPage as refreshSidebarBadge so a manual
    // sync can refresh the badge through this exact same path.
    const fetchSurveyStats = useCallback(async () => {
        try {
            const res = await fetch('/api/surveys/status', { credentials: 'include' });
            if (res.status === 401) {
                notifySessionExpired();
                return;
            }
            if (res.ok) {
                const data = await res.json();
                if (data && typeof data.badgeCount === 'number') {
                    setSurveyPendingCount(data.badgeCount);
                } else if (data && typeof data.unassignedCount === 'number') {
                    setSurveyPendingCount(data.unassignedCount);
                }
            }
        } catch (e) {
            // Ignore silent fetch failures
        }
    }, []);

    // Periodic fetch for online survey badge count (red menu badge)
    useEffect(() => {
        if (!hasOnlineSurveyAccess(currentUser)) return;

        fetchSurveyStats();
        const sInterval = setInterval(fetchSurveyStats, 30000);
        return () => clearInterval(sInterval);
    }, [currentUser, fetchSurveyStats]);

    useEffect(() => {
        if (!currentUser || (activePage !== 'home' && activePage !== 'suicideAttempters')) return;
        let active = true;
        apiClient.getMailIntakeEnabled()
            .then(status => { if (active) setMailIntakeEnabled(resolveMailIntakeEnabled(status)); })
            .catch(() => { if (active) setMailIntakeEnabled(true); });
        return () => { active = false; };
    }, [currentUser, activePage]);

    const visibleWebsiteReferralItems = useMemo(
        () => filterHomeWebsiteItems(websiteReferralItems, mailIntakeEnabled),
        [websiteReferralItems, mailIntakeEnabled],
    );

    const visibleSuicideMailCandidates = useMemo(
        () => (mailIntakeEnabled && canAccessSuicide ? suicideMailCandidates : []),
        [suicideMailCandidates, mailIntakeEnabled, canAccessSuicide],
    );

    useEffect(() => {
        if (!canAccessSuicide) return;
        const itemId = (item: any) => String(item.id || item.externalIdx || '');
        const currentIds = visibleSuicideMailCandidates.map(itemId).filter(Boolean);
        let seenIds: string[] = [];
        try { seenIds = JSON.parse(safeSessionStorage.getItem('seenSuicideMailCandidateIds') || '[]'); } catch { seenIds = []; }
        const newItems = visibleSuicideMailCandidates.filter((item: any) => itemId(item) && !seenIds.includes(itemId(item)));
        if (newItems.length > 0) {
            setToastMessage(`자살시도자 의심 메일 ${newItems.length}건이 대장 검토함에 접수되었습니다.`);
        }
        safeSessionStorage.setItem('seenSuicideMailCandidateIds', JSON.stringify(currentIds));
    }, [visibleSuicideMailCandidates, canAccessSuicide]);

    // Notification effect when new website referrals arrive
    useEffect(() => {
        const itemId = (item: any) => String(item.id || item.externalIdx || '');
        const currentIds = visibleWebsiteReferralItems.map(itemId).filter(Boolean);
        let seenIds: string[] = [];
        try { seenIds = JSON.parse(safeSessionStorage.getItem('seenPendingReferralIds') || '[]'); } catch { seenIds = []; }
        const newItems = visibleWebsiteReferralItems.filter((item: any) => itemId(item) && !seenIds.includes(itemId(item)));
        if (newItems.length > 0) {
            const mailCount = newItems.filter((item: any) => item.source === 'mail').length;
            const channels = [newItems.length - mailCount > 0 ? `홈페이지 ${newItems.length - mailCount}건` : '', mailCount > 0 ? `메일 ${mailCount}건` : ''].filter(Boolean).join(', ');
            setToastMessage(`신규 의뢰가 접수되었습니다 (${channels}).`);
        }
        safeSessionStorage.setItem('seenPendingReferralIds', JSON.stringify(currentIds));
    }, [visibleWebsiteReferralItems]);

    useEffect(() => { removeLedgerCacheLeftByOlderVersions(); }, []);

    const showToast = useCallback((message: string) => {
        setToastMessage(message);
    }, []);

    const [visitedTools, setVisitedTools] = useState<{ genogram: boolean; mseAssistant: boolean; ocroOrganizer: boolean }>({
        genogram: false,
        mseAssistant: false,
        ocroOrganizer: false,
    });
    const [ocroSessionEpoch, setOcroSessionEpoch] = useState(1);
    const [ocroPrefillState, setOcroPrefillState] = useState<{ seq: number; context: OcroPrefillContext | null }>({
        seq: 0,
        context: null,
    });
    const ocroIframeWinRef = useRef<Window | null>(null);
    const ocroStickyHostRef = useRef<OcroStickyNoteHostHandle | null>(null);
    const [ocroHasUncopiedDraft, setOcroHasUncopiedDraft] = useState(false);
    const [isOcroPinLocked, setIsOcroPinLocked] = useState(false);
    const currentUserIdentity = currentUser ? String(currentUser.id || currentUser.username || '') : '';
    const prevOcroUserIdentityRef = useRef(currentUserIdentity);

    const ensureOcroMounted = useCallback(() => {
        if (!currentUserRef.current) return;
        setVisitedTools((prev) => (prev.ocroOrganizer ? prev : { ...prev, ocroOrganizer: true }));
    }, []);

    const handleOpenOcroSticky = useCallback(() => {
        ensureOcroMounted();
        void ocroStickyHostRef.current?.openStickyNote();
    }, [ensureOcroMounted]);

    const handleToggleOcroPinLock = useCallback(() => {
        ocroStickyHostRef.current?.toggleCounselingPinLock();
    }, []);

    const handleOcroIframeWindowChange = useCallback((win: Window | null) => {
        ocroIframeWinRef.current = win;
    }, []);

    const handleOcroInboundMessage = useCallback((data: any) => {
        ocroStickyHostRef.current?.handleOcroInboundMessage(data);
    }, []);

    useEffect(() => {
        if (!ocroHasUncopiedDraft) return;
        const onBeforeUnload = (ev: BeforeUnloadEvent) => {
            ev.preventDefault();
            ev.returnValue = '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [ocroHasUncopiedDraft]);

    useEffect(() => {
        if (prevOcroUserIdentityRef.current === currentUserIdentity) {
            return;
        }
        prevOcroUserIdentityRef.current = currentUserIdentity;
        clearOcroBrowserStorage();
        setOcroPrefillState({ seq: 0, context: null });
        setOcroSessionEpoch((prev) => prev + 1);
        setVisitedTools((prev) => {
            if (!currentUserIdentity || activePage !== 'ocroOrganizer') {
                return prev.ocroOrganizer ? { ...prev, ocroOrganizer: false } : prev;
            }
            return prev;
        });
    }, [currentUserIdentity, activePage]);

    useEffect(() => {
        if (activePage === 'genogram') {
            setVisitedTools(prev => prev.genogram ? prev : { ...prev, genogram: true });
        } else if (activePage === 'mseAssistant') {
            setVisitedTools(prev => prev.mseAssistant ? prev : { ...prev, mseAssistant: true });
        } else if (activePage === 'ocroOrganizer' && currentUser) {
            setVisitedTools(prev => prev.ocroOrganizer ? prev : { ...prev, ocroOrganizer: true });
        }
    }, [activePage, currentUser]);

    // [Wave 4.2 Keep-Alive & 유휴 백그라운드 워밍업] 로그인 세션 활성 중 유휴 시간에 샌드박스 정리기 iframe을 미리 준비해 첫 진입과 재진입 모두 0초대 전환을 제공하고, 로그아웃 시 즉시 언마운트 파기
    useEffect(() => {
        if (!currentUser || visitedTools.ocroOrganizer || isLoadingData) return;
        const timer = setTimeout(() => {
            setVisitedTools((prev) => (prev.ocroOrganizer ? prev : { ...prev, ocroOrganizer: true }));
        }, 1400);
        return () => clearTimeout(timer);
    }, [currentUser, visitedTools.ocroOrganizer, isLoadingData]);

    const handleSubmitOcroFeedback = useCallback(async (message: string) => {
        await apiClient.submitOcroFeedback({
            message,
            appVersion: APP_VERSION,
        });
    }, []);

    const handleOpenOcroFromReferral = useCallback((referral: Referral) => {
        const ctx = buildOcroPrefillFromReferral(referral);
        setOcroPrefillState((prev) => ({ seq: prev.seq + 1, context: ctx }));
        setVisitedTools((prev) => (prev.ocroOrganizer ? prev : { ...prev, ocroOrganizer: true }));
        setActivePage('ocroOrganizer');
    }, []);

    const clearClientSessionData = useCallback(() => {
        ocroStickyHostRef.current?.closeAndDestroyAll(false);
        ocroIframeWinRef.current = null;
        setOcroHasUncopiedDraft(false);
        setIsOcroPinLocked(false);
        clearBrowserStoredClientData();
        autoRefreshedUserRef.current = null;
        protectedLoadInFlightRef.current = null;
        referralLoadGenerationRef.current += 1;
        if (referralRecoveryTimerRef.current) {
            clearTimeout(referralRecoveryTimerRef.current);
            referralRecoveryTimerRef.current = null;
        }
        fullReferralsLoadRef.current = null;
        fullSuicideLoadRef.current = null;
        referralsRef.current = [];
        suicideAttemptersRef.current = [];
        setReferrals([]);
        setUnregisteredCandidates([]);
        setSuicideAttempterReferrals([]);
        setUsers([]);
        setWebsiteReferralItems([]);
        setSuicideMailCandidates([]);
        setPendingTransfer(null);
        setPendingSuicideTransfer(null);
        setIsOfflineFallback(false);
        setSurveyPendingCount(0);
        setVoicePendingCount(0);
        setVisitedTools({ genogram: false, mseAssistant: false, ocroOrganizer: false });
        setOcroSessionEpoch((prev) => prev + 1);
    }, []);

    const handleToastClose = useCallback(() => {
        setToastMessage('');
    }, []);

    // [FIX 3 (a)] 세션 만료 핸들러 등록: 마운트 시 콜백 등록 (로컬 정리만, 서버 logout 미호출)
    useEffect(() => {
        registerSessionExpiredHandler(() => {
            clearClientSessionData();
            setCurrentUser(null);
            setActivePage('referrals');
            showToast('세션이 만료되어 로그아웃되었습니다.');
        });
    }, [showToast, clearClientSessionData]);

    const [passwordChangeRecommended, setPasswordChangeRecommended] = useState<boolean>(
        () => safeSessionStorage.getItem(PW_RECOMMEND_KEY) === '1'
    );
    const [openChangePasswordOnAccounts, setOpenChangePasswordOnAccounts] = useState(false);
    useEffect(() => {
        if (!currentUser) {
            safeSessionStorage.removeItem(PW_RECOMMEND_KEY);
            setPasswordChangeRecommended(false);
        }
    }, [currentUser]);
    const dismissPasswordRecommendation = useCallback(() => {
        safeSessionStorage.removeItem(PW_RECOMMEND_KEY);
        setPasswordChangeRecommended(false);
    }, []);

    const handleLogin = async (user: User, options?: { passwordChangeRecommended?: boolean }) => {
        resetSessionExpiredGuard();
        safeSessionStorage.setItem('currentUser', JSON.stringify(user));
        if (options?.passwordChangeRecommended) {
            safeSessionStorage.setItem(PW_RECOMMEND_KEY, '1');
            setPasswordChangeRecommended(true);
        } else {
            safeSessionStorage.removeItem(PW_RECOMMEND_KEY);
            setPasswordChangeRecommended(false);
        }
        await refreshOrgConfig();
        try {
            const shortName = getOrgShortName().trim();
            document.title = shortName ? `${shortName} 의뢰관리 시스템` : '의뢰관리 시스템';
        } catch {}
        setCurrentUser(user);
        setSelectedTeam('all'); // 로그인 시 전체팀 의뢰가 기본으로 한눈에 보이도록 설정

        if (apiClient.isAvailable()) {
            setIsReferralsLoading(true);
            loadProtectedData(user);
        }
    };

    // 공통 로그아웃 로직 (무조건 로컬 완료)
    const performLogout = useCallback(async () => {
        try {
            // [Track A1] Revoke server session cookie
            try {
                await apiClient.logout();
            } catch (logoutErr) {
                console.warn('[Auth] Server logout error:', logoutErr);
            }
        } catch (err) {
            console.warn('[Auth] Error during performLogout steps:', err);
        } finally {
            clearClientSessionData();
            setCurrentUser(null);
            setActivePage('referrals');
            showToast('로그아웃 되었습니다.');
        }
    }, [currentUser, showToast, clearClientSessionData]);

    // 수동 로그아웃 핸들러
    const handleLogout = useCallback(() => {
        if (window.confirm('정말로 로그아웃 하시겠습니까?')) {
            performLogout().catch(err => console.error('[Auth] Logout failed silently:', err));
        }
    }, [performLogout]);

    // 자동 로그아웃 핸들러
    const handleAutoLogout = useCallback(() => {
        performLogout().catch(err => console.error('[Auth] Auto logout failed silently:', err));
    }, [performLogout]);

    const sortedTeamTabs = useMemo(() => {
        const teams = getTeams();
        if (!currentUser || !currentUser.team) return teams as Team[];
        const userTeam = currentUser.team;
        return [userTeam, ...teams.filter(t => t !== userTeam)] as Team[];
    }, [currentUser]);

    const handleAddNewReferral = useCallback(async (newReferral: Omit<Referral, 'refNo' | 'clientId'>): Promise<Referral> => {
        if (isOfflineFallback) {
            const msg = '현재 서버에 연결되지 않아 신규 저장이 제한됩니다. 백엔드 서버(Port 8889) 상태를 확인해주세요.';
            showToast(msg);
            throw new Error(msg);
        }

        try {
            // Send creation request to server; Server assigns refNo and referralId atomically
            const res = await apiClient.createReferral(newReferral);
            if (!res || !res.success || !res.data) {
                throw new Error('서버 저장 응답에 실패했습니다.');
            }

            const savedReferral: Referral = res.data;
            showToast(`의뢰가 등록되었습니다. [${savedReferral.refNo}]`);

            const pendingKeys = new Set(
                [(newReferral as any).pendingReferralId, (newReferral as any).externalIdx, (newReferral as any).id]
                    .filter(Boolean)
                    .map(String)
            );
            if (pendingKeys.size > 0) {
                setWebsiteReferralItems(prev =>
                    prev.filter(p => !pendingKeys.has(String(p?.id || '')) && !pendingKeys.has(String(p?.externalIdx || '')))
                );
            }

            // Survey referral link completion logic
            if ((savedReferral as any).sourceSubmissionId || (savedReferral as any).sourceSurveyId) {
                setSurveyPendingCount(prev => Math.max(0, prev - 1));
            }

            // Update UI state ONLY AFTER confirmed persistent write
            setReferrals(prev => [savedReferral, ...prev]);
            return savedReferral;
        } catch (error: any) {
            console.error('Save error:', error);
            const errMsg = error?.message || '저장에 실패했습니다.';
            showToast(errMsg);
            throw error; // Re-throw so modal/form remains open with error state
        }
    }, [isOfflineFallback, showToast]);

    const handleUpdateReferral = useCallback(async (updatedReferral: Referral, originalRefNo?: string, options?: { silent?: boolean }) => {
        if (isOfflineFallback) {
            const msg = '현재 서버에 연결되지 않아 수정이 제한됩니다.';
            showToast(msg);
            throw new Error(msg);
        }

        try {
            const updateRes = await apiClient.updateReferral(updatedReferral).catch(async (error: any) => {
                if (error?.code !== 'VERSION_CONFLICT') throw error;
                const id = getReferralLookupId(updatedReferral);
                const rawBase = referralsRef.current.find(r => isSameReferralIdentity(r, updatedReferral));
                const latest = await apiClient.getReferral(id);
                const effectiveBase = rawBase && isSummaryReferral(rawBase)
                    ? { ...latest, ...prepareReferralForUpdate(rawBase), notes: latest.notes, attachments: latest.attachments, officialDoc: latest.officialDoc } as Referral
                    : rawBase;
                const effectiveMine = isSummaryReferral(updatedReferral)
                    ? { ...latest, ...prepareReferralForUpdate(updatedReferral), notes: latest.notes, attachments: latest.attachments, officialDoc: latest.officialDoc } as Referral
                    : updatedReferral;
                const { merged, conflicts } = effectiveBase ? mergeReferralEdits(effectiveBase, effectiveMine, latest) : { merged: undefined, conflicts: ['전체'] };
                if (!merged) {
                    setReferrals(prev => mergeFullReferralIntoList(prev, latest));
                    const conflictError: any = new Error(`다른 직원이 같은 항목(${conflicts.join(', ')})을 먼저 수정했습니다. 최신 내용으로 불러왔으니 확인 후 다시 입력해 주세요.`);
                    conflictError.code = 'VERSION_CONFLICT_UNRESOLVED';
                    throw conflictError;
                }
                return apiClient.updateReferral(merged);
            });
            const saved = updateRes.data ? normalizeFullReferral(updateRes.data) : updatedReferral;
            if (!options?.silent) showToast('의뢰가 수정되었습니다.');

            setReferrals(prev => {
                if (!isSummaryReferral(saved)) {
                    return mergeFullReferralIntoList(prev, saved);
                }
                return prev.map(r => isSameReferralIdentity(r, saved) ? saved : r);
            });
            return saved;
        } catch (error: any) {
            console.error('Update error:', error);
            const errMsg = error?.code === 'VERSION_CONFLICT'
                ? '다른 사용자가 이미 의뢰를 수정했습니다. 화면을 새로고침하여 최신 정보를 확인해주세요.'
                : (error?.message || '수정에 실패했습니다.');
            showToast(errMsg);
            throw error;
        }
    }, [isOfflineFallback, showToast]);

    const handleAddNewSAReferral = useCallback(async (newReferral: SuicideAttempterReferral): Promise<SuicideAttempterReferral> => {
        try {
            const idValue = String(newReferral.uid || '');
            const pendingCandidateId = typeof (newReferral as any).pendingReferralId === 'string'
                ? (newReferral as any).pendingReferralId.trim()
                : '';
            const sanitizedReferral = {
                ...newReferral,
                ...(pendingCandidateId ? { pendingReferralId: pendingCandidateId } : {}),
                uid: idValue,
                refNo: idValue,
                id: idValue,
                name: String(newReferral.name || ''),
                age: Number(newReferral.age || 0),
                gender: String(newReferral.gender || ''),
                receiptDate: String(newReferral.receiptDate || ''),
                sn: String(newReferral.sn || ''),
                birthDate: String(newReferral.birthDate || ''),
                phoneNumber: String(newReferral.phoneNumber || ''),
                region: String(newReferral.region || ''),
                requestAgency: String(newReferral.requestAgency || ''),
                requesterInfo: String(newReferral.requesterInfo || ''),
                pic: String(newReferral.pic || ''),
                notes: newReferral.notes || [],
                attachments: (newReferral.attachments || []).map(att => {
                    const { content, data, ...rest } = att as any;
                    return rest;
                })
            };

            let savedReferral: SuicideAttempterReferral = newReferral as SuicideAttempterReferral;
            let uidReassigned = false;
            if (apiClient.isAvailable()) {
                const created = await apiClient.createSuicideAttempter(sanitizedReferral);
                if (created?.record) {
                    uidReassigned = Boolean(created.record.uid && created.record.uid !== newReferral.uid);
                    savedReferral = { ...newReferral, ...created.record };
                    if (uidReassigned) {
                        showToast(`일련번호 ${newReferral.uid}가 이미 사용 중이라 ${created.record.uid}로 등록했습니다.`);
                    }
                }
            }

            if (pendingCandidateId) {
                setSuicideMailCandidates(prev => prev.filter(item => String(item?.id || '') !== pendingCandidateId));
            }

            setSuicideAttempterReferrals(prev => [savedReferral, ...prev]);
            if (!uidReassigned) showToast('신규 자살시도자가 등록되었습니다.');
            return savedReferral;
        } catch (error) {
            console.error('[App] handleAddNewSAReferral error:', error);
            showToast(`등록 실패: ${error instanceof Error ? error.message : '서버 오류'}`);
            throw error;
        }
    }, [currentUser, showToast]);

    const mapWebsiteReferralToInitialForm = useCallback((item: any): Partial<Omit<Referral, 'refNo' | 'clientId'>> => {
        if (!item || typeof item !== 'object') return {};

        // If already registered, pass through targetReferralId
        if (item.targetReferralId || item.refNo || (item.source === 'registered' && item.referralId)) {
            return { targetReferralId: item.targetReferralId || item.refNo || item.referralId } as any;
        }

        const cleanStr = (val: any): string => {
            if (val === undefined || val === null) return '';
            const s = String(val).trim();
            if (s === 'undefined' || s === 'null' || s === '미상') return '';
            return s;
        };

        const isMail = item.source === 'mail';
        const validGender = (item.gender === '남성' || item.gender === '여성' || item.gender === '기타') ? item.gender : undefined;
        const parsedAge = normalizeAge(item.age);
        const validAge = parsedAge !== null ? parsedAge : undefined;

        const rawDate = (isMail && item.requestDate) || item.externalReceivedAt || item.registrationDate || item.createdAt || '';
        const receiptDate = toKstDateString(rawDate) || todayKST();
        const resolvedReferralPath =
            normalizeReferralPath(item.referralPath, { allowWebsiteLabel: true }) ||
            cleanStr(item.referralPath) ||
            (isMail ? '기타' : '홈페이지');

        return {
            ...(item.id ? { pendingReferralId: cleanStr(item.id) } : {}),
            externalIdx: cleanStr(item.externalIdx || item.id),
            externalReferralId: cleanStr(item.externalReferralId || (item.externalIdx ? item.externalIdx.replace(/^ext_/, '') : (item.id ? String(item.id).replace(/^ext_/, '') : ''))),
            name: cleanStr(item.name),
            phone: cleanStr(item.phone),
            ...(validGender ? { gender: validGender } : {}),
            ...(validAge !== undefined ? { age: validAge } : {}),
            birthDate: cleanStr(item.birthDate),
            address: cleanStr(item.address),
            region: cleanStr(item.region),
            agency: cleanStr(item.agency || item.requestAgency),
            requestAgency: cleanStr(item.agency || item.requestAgency),
            requesterName: cleanStr(item.requesterName || item.requestorName),
            requestorName: cleanStr(item.requesterName || item.requestorName),
            requesterPhone: cleanStr(item.requesterPhone || item.agencyPhone),
            problem: cleanStr(item.problem),
            reason: cleanStr(item.reason),
            requestDate: receiptDate,
            referralPath: resolvedReferralPath,
            isWebsiteReferral: !isMail,
            source: isMail ? 'mail' : 'website',
            ...(isMail && Array.isArray(item.attachments) ? { attachments: item.attachments } : {}),
            ...(item.assignedTeam ? { team: item.assignedTeam } : {}),
            ...(item.assignedStaffName ? { assignee: item.assignedStaffName } : {})
        };
    }, []);

    const handleInitialFormConsumed = useCallback(() => {
        setPendingTransfer(null);
    }, []);

    const transferredSaUids = useMemo(() => {
        const set = new Set<string>();
        for (const r of referrals) {
            if (r?.sourceSaUid) {
                set.add(r.sourceSaUid);
            }
        }
        return set;
    }, [referrals]);

    const handleInitialSuicideFormConsumed = useCallback(() => {
        setPendingSuicideTransfer(null);
    }, []);

    const mapSuicideCandidateToInitialForm = useCallback((item: any): Partial<SuicideAttempterReferral> & { pendingReferralId?: string } => {
        if (!item || typeof item !== 'object') return {};
        const cleanStr = (val: any): string => {
            if (val === undefined || val === null) return '';
            const s = String(val).trim();
            if (s === 'undefined' || s === 'null' || s === '미상') return '';
            return s;
        };
        const validGender = (item.gender === '남성' || item.gender === '여성' || item.gender === '기타') ? item.gender : '기타';
        const parsedAge = normalizeAge(item.age);
        const rawDate = item.requestDate || item.externalReceivedAt || item.registrationDate || item.createdAt || '';
        const receiptDate = toKstDateString(rawDate) || todayKST();
        const agency = cleanStr(item.agency || item.requestAgency) || '경찰';
        const noteLines = [
            item.mail?.subject ? `메일 제목: ${item.mail.subject}` : '',
            item.mail?.from ? `보낸 사람: ${item.mail.from}` : '',
            item.reason ? `의뢰 사유: ${cleanStr(item.reason)}` : '',
        ].filter(Boolean);

        const accessScope = getSuicideAccessScope();
        const candidateAssignee = cleanStr(item.assignedStaffName);
        const fallbackAssignee = canBeSuicideAssignee(currentUser, accessScope) ? cleanStr(currentUser?.name) : '';
        const resolvedAssignee = isEligibleSuicideAssigneeName(candidateAssignee, users, accessScope)
            ? candidateAssignee
            : fallbackAssignee;
        const candidateTeam = cleanStr(item.assignedTeam);

        return {
            ...(item.id ? { pendingReferralId: cleanStr(item.id) } : {}),
            ...(candidateTeam ? { team: candidateTeam } : {}),
            name: cleanStr(item.name),
            phoneNumber: cleanStr(item.phone),
            birthDate: cleanStr(item.birthDate),
            ...(parsedAge !== null ? { age: parsedAge } : {}),
            gender: validGender,
            receiptDate,
            privacyAcquisitionDate: receiptDate,
            requestAgency: agency,
            requesterInfo: [cleanStr(item.requesterName || item.requestorName), cleanStr(item.requesterPhone || item.agencyPhone)]
                .filter(Boolean)
                .join(' '),
            pic: cleanStr(item.pic),
            assignee: resolvedAssignee,
            region: cleanStr(item.region),
            processingStatus: '처리중',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            attachments: Array.isArray(item.attachments) ? item.attachments : [],
            notes: noteLines.length > 0 ? [{
                id: `mail_sa_note_${Date.now()}`,
                content: `[메일 의뢰 검토]\n${noteLines.join('\n')}`,
                author: currentUser?.name || '시스템',
                createdAt: new Date().toLocaleString('ko-KR'),
            }] : [],
        };
    }, [currentUser, users]);

    const handleRegisterSuicideCandidate = useCallback((candidate: any) => {
        setPendingSuicideTransfer(mapSuicideCandidateToInitialForm(candidate));
        setActivePage('suicideAttempters');
    }, [mapSuicideCandidateToInitialForm]);

    const handleDismissSuicideCandidate = useCallback(async (id: string) => {
        if (!window.confirm('이 메일을 자살시도자 대장 검토함에서 제외하시겠습니까?')) return;
        try {
            await apiClient.deletePendingReferral(id);
            setSuicideMailCandidates(prev => prev.filter(item => item.id !== id));
            showToast('자살시도자 대장 검토함에서 제외했습니다.');
        } catch (err: any) {
            showToast(`제외하지 못했습니다: ${err?.message || '네트워크 오류'}`);
        }
    }, [showToast]);

    const handleTransferToReferral = useCallback((sa: SuicideAttempterReferral) => {
        const anonymizeDestroyed = getAnonymizeDestroyedSuicide();
        if (shouldMaskDestroyedSuicideRecord(sa, anonymizeDestroyed)) {
            showToast('개인정보가 파기된 건은 의뢰대장으로 이동할 수 없습니다.');
            return;
        }
        const today = todayKST();
        const defaultTeam = (currentUser?.team || getTeams()[0] || '자살예방센터') as Team;
        const actorName = currentUser?.name || '시스템';
        try {
            const draft = buildTransferredReferralDraft(sa, {
                existingReferrals: referrals,
                defaultTeam,
                actorName,
                combineIntoTransferNote: true,
            });
            const enrichedPrefill = buildReferralTransferPrefillFromSuicide(sa, {
                anonymizeDestroyed,
                today,
                authorName: actorName,
                defaultTeam,
            });
            const transferData: Partial<Omit<Referral, 'refNo' | 'clientId'>> = {
                ...draft,
                ...(enrichedPrefill
                    ? {
                          gender: enrichedPrefill.gender as Referral['gender'],
                          ...(enrichedPrefill.age !== undefined ? { age: enrichedPrefill.age } : {}),
                          ...(enrichedPrefill.requestorName ? { requestorName: enrichedPrefill.requestorName } : {}),
                          ...(enrichedPrefill.requesterName ? { requesterName: enrichedPrefill.requesterName } : {}),
                          ...(enrichedPrefill.suicideRiskLevel
                              ? { suicideRiskLevel: enrichedPrefill.suicideRiskLevel as Referral['suicideRiskLevel'] }
                              : {}),
                          ...(enrichedPrefill.suicideLinkagePath
                              ? { suicideLinkagePath: enrichedPrefill.suicideLinkagePath as Referral['suicideLinkagePath'] }
                              : {}),
                          notes: enrichedPrefill.notes,
                      }
                    : {}),
                requestDate: draft.requestDate || today,
                sourceSaUid: draft.sourceSaUid,
            };
            setPendingTransfer(transferData);
            setActivePage('referrals');
            showToast(`${sa.name || sa.sn || sa.uid}님의 정보를 의뢰대장 등록 창으로 불러왔습니다.`);
        } catch (err) {
            if (err instanceof DuplicateSaTransferError) {
                showToast(err.message);
                return;
            }
            showToast(err instanceof Error ? err.message : '의뢰대장 이전에 실패했습니다.');
        }
    }, [referrals, currentUser, showToast]);

    const handleOpenMhisTransferReferral = useCallback(async (referral: Referral) => {
        const rowId = referral.referralId || referral.refNo;
        if (isSummaryReferral(referral) && apiClient.isAvailable()) {
            const lookupId = getReferralLookupId(referral);
            if (lookupId) {
                try {
                    const detail = await apiClient.getReferral(lookupId);
                    if (detail) {
                        const normalized = normalizeFullReferral(detail);
                        setReferrals((prev) => mergeFullReferralIntoList(prev, normalized));
                    }
                } catch (err) {
                    console.warn('[MHIS] Failed to load full referral before opening modal:', err);
                }
            }
        }
        setMhisModalTarget({ ledgerType: 'REFERRAL', rowId });
    }, []);

    const handleOpenMhisTransferSuicide = useCallback(async (sa: SuicideAttempterReferral) => {
        if (isSummarySuicideReferral(sa) && apiClient.isAvailable() && sa.uid) {
            try {
                const detail = await apiClient.getSuicideAttempter(sa.uid);
                if (detail) {
                    const normalized = normalizeFullSuicideReferral(detail);
                    setSuicideAttempterReferrals((prev) =>
                        prev.map((item) => (item.uid === sa.uid ? normalized : item)),
                    );
                }
            } catch (err) {
                console.warn('[MHIS] Failed to load full suicide record before opening modal:', err);
            }
        }
        setMhisModalTarget({ ledgerType: 'SUICIDE_ATTEMPTER', rowId: sa.uid });
    }, []);

    const refreshLedgersAfterMhisChange = useCallback(async () => {
        try {
            const referralOutcome = await loadReferralsWithGuard<Referral>({
                fetchReferrals: () => apiClient.getReferrals({ view: 'summary' }),
                getExistingReferrals: () => referralsRef.current,
                isCancelled: () => false,
                onError: (err) => console.error('[MHIS] Referrals summary refresh failed:', err),
            });
            if (referralOutcome.status === 'updated') {
                referralsRef.current = referralOutcome.referrals;
                setReferrals(referralOutcome.referrals);
            }
            await loadSuicideAttempterDataForUser(currentUserRef.current);
        } catch (err) {
            console.error('[MHIS] Failed to refresh ledgers after status change:', err);
        }
    }, [loadSuicideAttempterDataForUser]);

    const handleCancelMhisQueue = useCallback(async (queueId: string) => {
        try {
            await mhisTransferApi.cancel(queueId);
            setReferrals((prev) =>
                prev.map((r) =>
                    r.mhisActiveQueueId === queueId
                        ? {
                              ...r,
                              mhisTransferStatus: 'CANCELLED',
                              mhisDedupeHash: null,
                              mhisActiveQueueId: null,
                          }
                        : r,
                ),
            );
            setSuicideAttempterReferrals((prev) =>
                prev.map((sa) =>
                    sa.mhisActiveQueueId === queueId
                        ? {
                              ...sa,
                              mhisTransferStatus: 'CANCELLED',
                              mhisDedupeHash: null,
                              mhisActiveQueueId: null,
                          }
                        : sa,
                ),
            );
            setMhisSyncTick((t) => t + 1);
            showToast('MHIS 전송 대기 건을 취소했습니다.');
        } catch (err) {
            showToast(err instanceof Error ? err.message : '대기열 취소에 실패했습니다.');
            throw err;
        }
    }, [showToast]);

    const activeMhisRow = useMemo(() => {
        if (!mhisModalTarget) return null;
        if (mhisModalTarget.ledgerType === 'REFERRAL') {
            return (
                referrals.find(
                    (r) => (r.referralId || r.refNo) === mhisModalTarget.rowId,
                ) ?? null
            );
        }
        return (
            suicideAttempterReferrals.find((sa) => sa.uid === mhisModalTarget.rowId) ?? null
        );
    }, [mhisModalTarget, referrals, suicideAttempterReferrals]);

    const handleMhisRowFieldsSync = useCallback(
        (patch: MhisRowSyncPatch) => {
            if (!mhisModalTarget) return;
            const { ledgerType, rowId } = mhisModalTarget;

            if (ledgerType === 'REFERRAL') {
                let linkedSaUid: string | null | undefined = null;
                setReferrals((prev) =>
                    prev.map((r) => {
                        if ((r.referralId || r.refNo) !== rowId) return r;
                        linkedSaUid = r.sourceSaUid;
                        return {
                            ...r,
                            counselingTime: patch.counselingTime,
                            counselingDurationMinutes: patch.counselingDurationMinutes,
                            ...(patch.confirmedCounselingContent !== undefined
                                ? { interventionContent: patch.confirmedCounselingContent }
                                : {}),
                            ...(patch.confirmedCounselingResult !== undefined
                                ? { actionResult: patch.confirmedCounselingResult }
                                : {}),
                            ...(patch.mhisTransferStatus !== undefined
                                ? { mhisTransferStatus: patch.mhisTransferStatus }
                                : {}),
                            ...(patch.mhisActiveQueueId !== undefined
                                ? { mhisActiveQueueId: patch.mhisActiveQueueId }
                                : {}),
                            ...(patch.mhisLastFailureReason !== undefined
                                ? { mhisLastFailureReason: patch.mhisLastFailureReason }
                                : {}),
                            ...(patch.mhisTransferStatus === 'QUEUED' && r.version !== undefined
                                ? { version: r.version + 1 }
                                : {}),
                        };
                    }),
                );
                if (linkedSaUid) {
                    setSuicideAttempterReferrals((prev) =>
                        prev.map((sa) =>
                            sa.uid !== linkedSaUid
                                ? sa
                                : {
                                      ...sa,
                                      counselingTime: patch.counselingTime,
                                      counselingDurationMinutes: patch.counselingDurationMinutes,
                                      ...(patch.mhisTransferStatus !== undefined
                                          ? { mhisTransferStatus: patch.mhisTransferStatus }
                                          : {}),
                                      ...(patch.mhisActiveQueueId !== undefined
                                          ? { mhisActiveQueueId: patch.mhisActiveQueueId }
                                          : {}),
                                      ...(patch.mhisLastFailureReason !== undefined
                                          ? { mhisLastFailureReason: patch.mhisLastFailureReason }
                                          : {}),
                                  },
                        ),
                    );
                }
            } else {
                setSuicideAttempterReferrals((prev) =>
                    prev.map((sa) => {
                        if (sa.uid !== rowId) return sa;
                        let nextNotes = sa.notes || [];
                        if (
                            patch.confirmedCounselingContent !== undefined &&
                            patch.confirmedCounselingContent.trim() !== ''
                        ) {
                            if (nextNotes.length > 0) {
                                nextNotes = [
                                    ...nextNotes.slice(0, -1),
                                    {
                                        ...nextNotes[nextNotes.length - 1],
                                        content: patch.confirmedCounselingContent,
                                    },
                                ];
                            } else {
                                nextNotes = [
                                    {
                                        id: `note_mhis_${Date.now()}`,
                                        content: patch.confirmedCounselingContent,
                                        createdAt: new Date().toISOString(),
                                        author: currentUser?.name || '상담원',
                                    },
                                ];
                            }
                        }
                        return {
                            ...sa,
                            notes: nextNotes,
                            ...(patch.confirmedCounselingContent !== undefined &&
                            patch.confirmedCounselingContent.trim() !== ''
                                ? { latestNote: patch.confirmedCounselingContent }
                                : {}),
                            counselingTime: patch.counselingTime,
                            counselingDurationMinutes: patch.counselingDurationMinutes,
                            ...(patch.mhisTransferStatus !== undefined
                                ? { mhisTransferStatus: patch.mhisTransferStatus }
                                : {}),
                            ...(patch.mhisActiveQueueId !== undefined
                                ? { mhisActiveQueueId: patch.mhisActiveQueueId }
                                : {}),
                            ...(patch.mhisLastFailureReason !== undefined
                                ? { mhisLastFailureReason: patch.mhisLastFailureReason }
                                : {}),
                        };
                    }),
                );
                setReferrals((prev) =>
                    prev.map((r) =>
                        r.sourceSaUid !== rowId
                            ? r
                            : {
                                  ...r,
                                  counselingTime: patch.counselingTime,
                                  counselingDurationMinutes: patch.counselingDurationMinutes,
                                  ...(patch.mhisTransferStatus !== undefined
                                      ? { mhisTransferStatus: patch.mhisTransferStatus }
                                      : {}),
                                  ...(patch.mhisActiveQueueId !== undefined
                                      ? { mhisActiveQueueId: patch.mhisActiveQueueId }
                                      : {}),
                                  ...(patch.mhisLastFailureReason !== undefined
                                      ? { mhisLastFailureReason: patch.mhisLastFailureReason }
                                      : {}),
                                  ...(patch.mhisTransferStatus === 'QUEUED' &&
                                  r.version !== undefined
                                      ? { version: r.version + 1 }
                                      : {}),
                              },
                    ),
                );
            }

            if (patch.mhisTransferStatus === 'QUEUED') {
                setMhisSyncTick((t) => t + 1);
                showToast('원본 행을 저장하고 MHIS 전송 대기열에 적재했습니다.');
            }
        },
        [mhisModalTarget, currentUser, showToast],
    );

    const handleUpdateSAReferral = useCallback(async (updatedReferral: SuicideAttempterReferral): Promise<SuicideAttempterReferral> => {
        let savedRecord: SuicideAttempterReferral = updatedReferral;
        try {
            if (apiClient.isAvailable()) {
                const currentStored = suicideAttemptersRef.current.find(r => r.uid === updatedReferral.uid);
                const sanitizedReferral = {
                    ...updatedReferral,
                    version: updatedReferral.version ?? currentStored?.version ?? 1,
                    attachments: updatedReferral.attachments?.map(att => {
                        const { content, data, ...rest } = att as any;
                        return rest;
                    }) || []
                };
                const res = await apiClient.updateSuicideAttempter(sanitizedReferral);
                if (res?.record) {
                    savedRecord = { ...updatedReferral, ...res.record };
                }
            }
        } catch (error) {
            console.error('[App] handleUpdateSAReferral error:', error);
            showToast(`저장 실패: ${error instanceof Error ? error.message : '서버 오류'} (변경 내용이 저장되지 않았습니다)`);
            throw error;
        }

        setSuicideAttempterReferrals(prev => prev.map(r => r.uid === savedRecord.uid ? savedRecord : r));

        return savedRecord;
    }, [currentUser, showToast]);

    const handleDeleteSAReferral = useCallback(async (uid: string): Promise<boolean> => {
        if (!window.confirm('정말로 이 정보를 삭제하시겠습니까?')) {
            return false;
        }
        try {
            if (apiClient.isAvailable()) {
                await apiClient.deleteSuicideAttempter(uid);
            }
            setSuicideAttempterReferrals(prev => prev.filter(r => r.uid !== uid));
            showToast('자살시도자 정보가 삭제되었습니다.');
            return true;
        } catch (error) {
            console.error('Delete error:', error);
            showToast(`삭제 실패: ${error}`);
            throw error;
        }
    }, [showToast]);

    if (suicideShareToken) {
        return (
            <ErrorBoundary>
                <Suspense fallback={<div className="p-10 text-sm font-bold text-slate-500">공유 대장을 불러오는 중...</div>}>
                    <SuicideSharePage token={suicideShareToken} />
                </Suspense>
            </ErrorBoundary>
        );
    }

    if (isLoadingData) {
        return (
            <div className="flex items-center justify-center h-screen bg-slate-100">
                <div className="text-center">
                    <div className="inline-block animate-spin rounded-full h-16 w-16 border-b-4 border-blue-600 mb-4"></div>
                    <p className="text-xl font-bold text-slate-700">데이터 로딩 중...</p>
                    <p className="text-sm text-slate-500 mt-2">Google Sheets에서 데이터를 가져오고 있습니다</p>
                </div>
            </div>
        );
    }

    if (!orgReady) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <div className="text-center">
                    <div className="inline-block animate-spin rounded-full h-16 w-16 border-b-4 border-blue-600 mb-4"></div>
                    <p className="text-xl font-bold text-slate-700">시스템 준비 중...</p>
                </div>
            </div>
        );
    }

    // 🏢 초기 설정 미완료(신규 설치) → 설정 마법사 표시
    if (needsSetup) {
        return <SetupWizard onComplete={() => window.location.reload()} />;
    }

    if (!currentUser) {
        return <LoginScreen onLogin={handleLogin} users={users} />;
    }

    if (scannedQrToken) {
        const closeScan = () => {
            window.history.replaceState(null, '', window.location.pathname);
            setScannedQrToken(null);
            setActivePage('assets');
        };
        return (
            <Suspense fallback={<div className="p-10 text-sm font-bold text-slate-400">화면을 불러오는 중...</div>}>
                <AssetScanPage token={scannedQrToken} onClose={closeScan} />
            </Suspense>
        );
    }

    const renderPage = () => {
        switch (activePage) {
            case 'home':
                return <HomePage
                    referrals={referrals}
                    suicideAttempters={suicideAttempterReferrals}
                    unregistered={unregisteredCandidates}
                    trashCount={0}
                    currentUser={currentUser}
                    users={users}
                    onNavigate={(page) => setActivePage(page as Page)}
                    onImportReferral={(pendingData) => {
                        const prefill = mapWebsiteReferralToInitialForm(pendingData);
                        setPendingTransfer(prefill);
                        setActivePage('referrals');
                    }}
                    websiteReferralItems={visibleWebsiteReferralItems}
                    setWebsiteReferralItems={setWebsiteReferralItems}
                    suicideMailCandidates={visibleSuicideMailCandidates}
                    setSuicideMailCandidates={setSuicideMailCandidates}
                    mailIntakeEnabled={mailIntakeEnabled}
                    onRegisterSuicideCandidate={handleRegisterSuicideCandidate}
                    onDismissSuicideCandidate={handleDismissSuicideCandidate}
                    onRefreshPendingLists={fetchPendingLists}
                    selectedTeam={selectedTeam}
                    setSelectedTeam={setSelectedTeam}
                    showToast={showToast}
                />;
            case 'referrals':
                return <ReferralDashboardV2
                    allReferrals={referrals}
                    setAllReferrals={setReferrals}
                    unregisteredCandidates={unregisteredCandidates}
                    setUnregisteredCandidates={setUnregisteredCandidates}
                    currentUser={currentUser}
                    selectedTeam={selectedTeam}
                    setSelectedTeam={setSelectedTeam}
                    users={users}
                    onUpdateReferral={handleUpdateReferral}
                    onAddNewReferral={handleAddNewReferral}
                    initialFormData={pendingTransfer}
                    onInitialFormConsumed={handleInitialFormConsumed}
                    isLoading={isReferralsLoading}
                    onOpenMhisTransfer={(referral) => {
                        void handleOpenMhisTransferReferral(referral);
                    }}
                    onCancelMhisQueue={(queueId) => {
                        void handleCancelMhisQueue(queueId);
                    }}
                    onOpenOcroOrganizer={handleOpenOcroFromReferral}
                    showToast={showToast}
                />;
            case 'suicideAttempters':
                if (!canAccessSuicide) {
                    return (
                        <div className="flex flex-col items-center justify-center h-full p-12 text-center bg-slate-50">
                            <div className="w-16 h-16 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mb-4 text-2xl font-bold">
                                403
                            </div>
                            <h2 className="text-xl font-bold text-slate-800 mb-2">접근 권한 제한</h2>
                            <p className="text-slate-500 text-sm mb-6">자살시도자 대장은 자살예방팀과 관리자만 접근할 수 있습니다.</p>
                            <button
                                onClick={() => setActivePage('home')}
                                className="px-5 py-2 bg-slate-800 text-white rounded text-sm font-bold hover:bg-slate-700"
                            >
                                홈으로 돌아가기
                            </button>
                        </div>
                    );
                }
                return <SuicideAttemptersPage
                    allReferrals={suicideAttempterReferrals}
                    setAllReferrals={setSuicideAttempterReferrals}
                    onAddNewSAReferral={handleAddNewSAReferral}
                    onUpdateSAReferral={handleUpdateSAReferral}
                    onDeleteSAReferral={handleDeleteSAReferral}
                    currentUser={currentUser}
                    showToast={showToast}
                    users={users}
                    onTransferToReferral={handleTransferToReferral}
                    onOpenMhisTransfer={(sa) => {
                        void handleOpenMhisTransferSuicide(sa);
                    }}
                    onCancelMhisQueue={(queueId) => {
                        void handleCancelMhisQueue(queueId);
                    }}
                    transferredSaUids={transferredSaUids}
                    suicideMailCandidates={visibleSuicideMailCandidates}
                    mailIntakeEnabled={mailIntakeEnabled}
                    onDismissSuicideCandidate={handleDismissSuicideCandidate}
                    onRegisterSuicideCandidate={handleRegisterSuicideCandidate}
                    onSuicideCandidateUpdated={(item) => setSuicideMailCandidates(prev => prev.map(p => (p.id === item.id ? { ...p, ...item } : p)))}
                    onRefreshSuicideCandidates={fetchPendingLists}
                    initialFormData={pendingSuicideTransfer}
                    onInitialFormConsumed={handleInitialSuicideFormConsumed}
                    isExcelFullscreen={isSuicideExcelFullscreen}
                    onExcelFullscreenChange={setIsSuicideExcelFullscreen}
                />;
            case 'caseAnalysis':
                return <CaseAnalysisSystem currentUser={currentUser} />;
            case 'data':
                if (currentUser.role !== 'admin') {
                    return (
                        <div className="flex flex-col items-center justify-center h-full p-12 text-center bg-slate-50">
                            <div className="w-16 h-16 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mb-4 text-2xl font-bold">
                                403
                            </div>
                            <h2 className="text-xl font-bold text-slate-800 mb-2">접근 권한 제한</h2>
                            <p className="text-slate-500 text-sm mb-6">데이터 관리 및 일괄 백업 화면은 관리자만 접근할 수 있습니다.</p>
                            <button
                                onClick={() => setActivePage('home')}
                                className="px-5 py-2 bg-slate-800 text-white rounded text-sm font-bold hover:bg-slate-700"
                            >
                                홈으로 돌아가기
                            </button>
                        </div>
                    );
                }
                return <DataManagementPage
                    referrals={referrals}
                    suicideAttempterReferrals={suicideAttempterReferrals}
                    activePage={activePage}
                    currentUser={currentUser}
                    onEnsureFullReferrals={ensureAllFullReferrals}
                    onEnsureFullSuicideAttempters={ensureAllFullSuicideAttempters}
                />;
            case 'reports':
                return <ReportsPage
                    referrals={referrals}
                    suicideAttempterReferrals={suicideAttempterReferrals}
                    sortedTeamTabs={sortedTeamTabs}
                    users={users}
                    currentUser={currentUser}
                    onEnsureFullReferrals={ensureAllFullReferrals}
                    onEnsureFullSuicideAttempters={ensureAllFullSuicideAttempters}
                />;

            case 'budget':
                return <BudgetPage currentUser={currentUser} showToast={showToast} />;
            case 'voiceCalls': {
                const isVoiceAiPermitted = hasActiveVoiceAiAccess(currentUser);

                if (!isVoiceAiPermitted) {
                    setTimeout(() => {
                        showToast('음성 녹음 분석(AI) 기능에 접근할 권한이 없습니다.');
                        setActivePage('home');
                    }, 0);
                    return (
                        <div className="flex flex-col items-center justify-center h-full p-12 text-center bg-slate-50">
                            <div className="w-16 h-16 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mb-4 text-2xl font-bold">
                                403
                            </div>
                            <h2 className="text-xl font-bold text-slate-800 mb-2">접근 권한 제한</h2>
                            <p className="text-slate-500 text-sm mb-6">음성 녹음 분석(AI) 기능은 관리자 또는 승인된 사용자만 접근할 수 있습니다.</p>
                            <button
                                onClick={() => setActivePage('home')}
                                className="px-5 py-2 bg-slate-800 text-white rounded text-sm font-bold hover:bg-slate-700"
                            >
                                홈으로 돌아가기
                            </button>
                        </div>
                    );
                }

                return <CallAutomationPage
                    currentUser={currentUser}
                    referrals={referrals}
                    users={users}
                    onNavigateToReferrals={(initialData) => {
                        setPendingTransfer(initialData);
                        setActivePage('referrals');
                    }}
                    showToast={showToast}
                />;
            }
            case 'surveyManagement': {
                const isSurveyPermitted = hasOnlineSurveyAccess(currentUser);

                if (!isSurveyPermitted) {
                    setTimeout(() => {
                        showToast('온라인 설문 기능에 접근할 권한이 없습니다.');
                        setActivePage('home');
                    }, 0);
                    return (
                        <div className="flex flex-col items-center justify-center h-full p-12 text-center bg-slate-50">
                            <div className="w-16 h-16 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mb-4 text-2xl font-bold">
                                403
                            </div>
                            <h2 className="text-xl font-bold text-slate-800 mb-2">접근 권한 제한</h2>
                            <p className="text-slate-500 text-sm mb-6">온라인 설문 기능은 관리자 또는 승인된 사용자만 접근할 수 있습니다.</p>
                            <button
                                onClick={() => setActivePage('home')}
                                className="px-5 py-2 bg-slate-800 text-white rounded text-sm font-bold hover:bg-slate-700"
                            >
                                홈으로 돌아가기
                            </button>
                        </div>
                    );
                }

                return <SurveyManagementPage
                    currentUser={currentUser}
                    onNavigateToReferrals={(initialData) => {
                        setPendingTransfer(initialData);
                        setActivePage('referrals');
                    }}
                    showToast={showToast}
                    refreshSidebarBadge={fetchSurveyStats}
                />;
            }
            case 'assets':
                return <AssetListPage currentUser={currentUser} />;
            case 'accounts':
                return <AccountsPage
                    users={users}
                    setUsers={setUsers}
                    currentUser={currentUser}
                    onForceLogout={handleAutoLogout}
                    showToast={showToast}
                    autoOpenChangePassword={openChangePasswordOnAccounts}
                    onAutoOpenChangePasswordHandled={() => setOpenChangePasswordOnAccounts(false)}
                />;
            case 'genogram':
            case 'mseAssistant':
            case 'ocroOrganizer':
                return null;
            default:
                return <HomePage
                    referrals={referrals}
                    suicideAttempters={suicideAttempterReferrals}
                    unregistered={unregisteredCandidates}
                    trashCount={0}
                    currentUser={currentUser}
                    users={users}
                    onNavigate={(page) => setActivePage(page as Page)}
                    onImportReferral={(pendingData) => {
                        const prefill = mapWebsiteReferralToInitialForm(pendingData);
                        setPendingTransfer(prefill);
                        setActivePage('referrals');
                    }}
                    websiteReferralItems={visibleWebsiteReferralItems}
                    setWebsiteReferralItems={setWebsiteReferralItems}
                    suicideMailCandidates={visibleSuicideMailCandidates}
                    setSuicideMailCandidates={setSuicideMailCandidates}
                    mailIntakeEnabled={mailIntakeEnabled}
                    onRegisterSuicideCandidate={handleRegisterSuicideCandidate}
                    onDismissSuicideCandidate={handleDismissSuicideCandidate}
                    onRefreshPendingLists={fetchPendingLists}
                    selectedTeam={selectedTeam}
                    setSelectedTeam={setSelectedTeam}
                    showToast={showToast}
                />;
        }
    };

    const hideChromeForSuicideFullscreen = activePage === 'suicideAttempters' && isSuicideExcelFullscreen;

    return (
        <ErrorBoundary>
            <div className="flex h-screen supports-[height:100dvh]:h-[100dvh] bg-slate-50 text-slate-800 font-sans overflow-hidden">
                <InactivityTimer onLogout={handleAutoLogout} />
                {!hideChromeForSuicideFullscreen && (
                    <Sidebar
                        currentUser={currentUser}
                        activePage={activePage}
                        setActivePage={(page: Page) => { if (confirmLeaveWithUnsavedChanges()) setActivePage(page); }}
                        onNavigateToReferral={(targetReferralId) => {
                            setPendingTransfer({ targetReferralId } as any);
                            setActivePage('referrals');
                        }}
                        onOpenOcroSticky={handleOpenOcroSticky}
                        onLogout={handleLogout}
                        pendingCount={visibleWebsiteReferralItems.length}
                        voicePendingCount={voicePendingCount}
                        surveyPendingCount={surveyPendingCount}
                    />
                )}
                <main className="flex-1 flex flex-col min-w-0 min-h-0 relative overflow-hidden text-left">
                    {!hideChromeForSuicideFullscreen && isOfflineFallback && (
                        <div className="bg-amber-600 text-white px-6 py-2 text-xs font-semibold flex items-center justify-between border-b border-amber-700 z-40">
                            <span className="flex items-center gap-2">
                                <AlertTriangle size={14} className="shrink-0" />
                                <span>[서버 연결 불가] 서버에서 데이터를 불러오지 못했습니다. 데이터 무결성을 위해 신규 저장/수정이 제한됩니다. 잠시 후 다시 연결해 주세요.</span>
                            </span>
                            <button
                                onClick={() => {
                                    if (currentUser) {
                                        protectedLoadInFlightRef.current = null;
                                        setIsReferralsLoading(true);
                                        loadProtectedData(currentUser);
                                    } else {
                                        window.location.reload();
                                    }
                                }}
                                className="bg-amber-700 hover:bg-amber-800 px-3 py-1 rounded text-[11px] font-semibold transition-colors"
                            >
                                서버 재연결 시도
                            </button>
                        </div>
                    )}
                    {!hideChromeForSuicideFullscreen && passwordChangeRecommended && (
                        <div className="bg-teal-800 text-white px-6 py-2 text-xs font-semibold flex flex-wrap items-center justify-between gap-2 border-b border-teal-900 z-40">
                            <span className="flex items-center gap-2">
                                <Lock size={14} className="shrink-0" />
                                <span>현재 비밀번호가 단순합니다(숫자만 사용 또는 8자 미만). 개인정보 보호를 위해 {PASSWORD_RECOMMENDATION_TEXT}</span>
                            </span>
                            <span className="flex items-center gap-2">
                                <button
                                    onClick={() => {
                                        setOpenChangePasswordOnAccounts(true);
                                        setActivePage('accounts');
                                    }}
                                    className="bg-white text-teal-800 hover:bg-teal-50 px-3 py-1 rounded text-[11px] font-semibold transition-colors"
                                >
                                    지금 변경하기
                                </button>
                                <button
                                    onClick={dismissPasswordRecommendation}
                                    className="bg-teal-900 hover:bg-teal-950 px-3 py-1 rounded text-[11px] font-semibold transition-colors"
                                >
                                    나중에
                                </button>
                            </span>
                        </div>
                    )}
                    {!hideChromeForSuicideFullscreen && (
                        <div className="flex-none px-4 py-2 md:px-6 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 z-30 no-print">
                            <ManualLinksBar currentUser={currentUser} />
                            <div className="flex items-center gap-2 ml-auto">
                                <button
                                    type="button"
                                    data-testid="topbar-ocro-sticky-btn"
                                    onClick={handleOpenOcroSticky}
                                    className="px-3 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-900 text-xs font-medium flex items-center gap-2 transition-colors"
                                    title="바탕화면 항상 위 스티커 메모장 (일반 업무 메모, 보안 상담 메모 분리)"
                                >
                                    <StickyNote size={14} className="shrink-0" />
                                    <span>스티커 메모</span>
                                </button>
                                <MhisSyncStatusWidget
                                    refreshTrigger={mhisSyncTick}
                                    onStatusMutated={() => {
                                        void refreshLedgersAfterMhisChange();
                                    }}
                                />
                            </div>
                        </div>
                    )}
                    <div className="flex-1 flex flex-col min-h-0 relative overflow-hidden">
                        <Suspense fallback={<div className="p-10 text-sm font-bold text-slate-400">화면을 불러오는 중...</div>}>
                            {renderPage()}
                        </Suspense>
                        {(activePage === 'genogram' || activePage === 'mseAssistant') && (
                            <header className="no-print flex-none px-4 py-3 md:px-6 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-baseline gap-3">
                                    <h1 className="text-base font-bold text-slate-900 tracking-tight">
                                        {activePage === 'mseAssistant' ? 'MSE 보조도구' : '가계도 보조도구'}
                                    </h1>
                                    <span className="text-xs font-medium text-slate-500">
                                        {activePage === 'mseAssistant'
                                            ? '정신상태검사 관찰 항목을 선택하여 상담기록 문안을 작성합니다 (브라우저 내 로컬 처리).'
                                            : '가족 관계 및 지지체계를 도식화하여 가계도를 작성합니다 (브라우저 내 로컬 처리).'}
                                    </span>
                                </div>
                                <a
                                    href={activePage === 'mseAssistant' ? '/mse/index.html' : '/TalkFile.html'}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-3 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                                >
                                    <ExternalLink size={13} />
                                    <span>새 탭에서 열기</span>
                                </a>
                            </header>
                        )}
                        {visitedTools.genogram && (
                            <iframe
                                src="/TalkFile.html"
                                title="가계도 보조도구"
                                hidden={activePage !== 'genogram'}
                                className={activePage === 'genogram' ? 'w-full h-full border-0 flex-1' : 'hidden'}
                                sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                            />
                        )}
                        {visitedTools.mseAssistant && (
                            <iframe
                                src="/mse/index.html"
                                title="MSE 보조도구"
                                hidden={activePage !== 'mseAssistant'}
                                className={activePage === 'mseAssistant' ? 'w-full h-full border-0 flex-1' : 'hidden'}
                                sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                            />
                        )}
                        <OcroOrganizerWorkspace
                            currentUser={currentUser}
                            active={activePage === 'ocroOrganizer'}
                            visited={visitedTools.ocroOrganizer}
                            sessionEpoch={ocroSessionEpoch}
                            feedbackConfigured={Boolean(getOrgConfig()?.ocroFeedbackConfigured || getOrgConfig()?.ocroFeedbackUrl)}
                            onSubmitFeedback={handleSubmitOcroFeedback}
                            showToast={showToast}
                            prefillContext={ocroPrefillState.context}
                            prefillSeq={ocroPrefillState.seq}
                            onOpenStickyNote={handleOpenOcroSticky}
                            onTogglePinLock={handleToggleOcroPinLock}
                            isPinLocked={isOcroPinLocked}
                            onIframeWindowChange={handleOcroIframeWindowChange}
                            onOcroInboundMessage={handleOcroInboundMessage}
                        />
                    </div>
                </main>
                <OcroStickyNoteHost
                    ref={ocroStickyHostRef}
                    currentUser={currentUser}
                    getOcroIframeWindow={() => ocroIframeWinRef.current}
                    ensureOcroMounted={ensureOcroMounted}
                    onFocusFullOrganizer={() => setActivePage('ocroOrganizer')}
                    showToast={showToast}
                    onUncopiedDraftChange={setOcroHasUncopiedDraft}
                    onPinLockedChange={setIsOcroPinLocked}
                />
                {mhisModalTarget && activeMhisRow && (
                    <MhisTransferModal
                        isOpen={true}
                        ledgerType={mhisModalTarget.ledgerType}
                        row={activeMhisRow}
                        onClose={() => setMhisModalTarget(null)}
                        onRowFieldsSync={handleMhisRowFieldsSync}
                        onCancelQueued={handleCancelMhisQueue}
                    />
                )}
                <Toast message={toastMessage} onClose={handleToastClose} />
            </div>
        </ErrorBoundary>
    );
}

export default App;
