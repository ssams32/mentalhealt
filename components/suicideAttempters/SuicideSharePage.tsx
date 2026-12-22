import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Lock, Download, Table2, BarChart3, Search, LogOut, ShieldAlert, Loader2 } from 'lucide-react';
import type { SuicideAttempterReferral } from '../../types';
import { apiClient } from '../../services/apiClient';
import { safeLocalStorage, safeSessionStorage } from '../../utils/safeLocalStorage';
import {
    migrateLegacySuicidePicFields,
    shouldMaskDestroyedSuicideRecord,
    suicideShareTokenFromSearch,
    type SuicideAccessScope,
} from '../../shared/suicideAccess';
import {
    SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY,
    computeConsentSummary,
    normalizeSuicideHiddenColumns,
    parseStoredSuicideHiddenColumns,
    resolveAvailableSuicideYears,
    type SuicideExcelColumnKey,
} from '../../shared/suicideExcelDomain';
import {
    downloadSuicideExcelWorkbook,
    downloadSuicideSelectedColumnsExcel,
} from '../../utils/suicideExcelDownload';
import SuicideExcelGrid from './SuicideExcelGrid';
import SuicideMonthlyStatsTab from './SuicideMonthlyStatsTab';
import Toast from '../common/Toast';

export { suicideShareTokenFromSearch };

function sessionStorageKeyForToken(token: string): string {
    return `imhc_sa_share_sid_${token.slice(0, 16)}`;
}

export interface SuicideSharePageProps {
    token: string;
}

const SuicideSharePage: React.FC<SuicideSharePageProps> = ({ token }) => {
    const [checkingStatus, setCheckingStatus] = useState<boolean>(true);
    const [linkActive, setLinkActive] = useState<boolean>(false);
    const [orgTitle, setOrgTitle] = useState<string>('');
    const [shareSessionToken, setShareSessionToken] = useState<string | null>(() =>
        safeSessionStorage.getItem(sessionStorageKeyForToken(token)),
    );
    const [password, setPassword] = useState<string>('');
    const [verifying, setVerifying] = useState<boolean>(false);
    const [authError, setAuthError] = useState<string>('');

    const [loadingLedger, setLoadingLedger] = useState<boolean>(false);
    const [records, setRecords] = useState<SuicideAttempterReferral[]>([]);
    const recordsRef = useRef<SuicideAttempterReferral[]>([]);
    useEffect(() => {
        recordsRef.current = records;
    }, [records]);
    const [eligibleUsers, setEligibleUsers] = useState<Array<{ name: string; team: string }>>([]);
    const [regions, setRegions] = useState<string[]>([]);
    const [suicideAccessScope, setSuicideAccessScope] = useState<SuicideAccessScope>('suicide_team');
    const [anonymizeDestroyed, setAnonymizeDestroyed] = useState<boolean>(false);

    const [activeView, setActiveView] = useState<'excel' | 'stats'>('excel');
    const [isFullscreen, setIsFullscreen] = useState<boolean>(true);
    const [isDockedStatsOpen, setIsDockedStatsOpen] = useState<boolean>(true);
    const [searchTerm, setSearchTerm] = useState<string>('');
    const [agencyFilter, setAgencyFilter] = useState<string>('all');
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [selectedYear, setSelectedYear] = useState<string>('2026');
    const [includeNotesInExcel, setIncludeNotesInExcel] = useState<boolean>(false);
    const [hiddenColumns, setHiddenColumns] = useState<SuicideExcelColumnKey[]>(() =>
        parseStoredSuicideHiddenColumns(safeLocalStorage.getItem(SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY)),
    );
    const [toastMessage, setToastMessage] = useState<string>('');

    const handleChangeHiddenColumns = useCallback((nextHidden: SuicideExcelColumnKey[]) => {
        const normalized = normalizeSuicideHiddenColumns(nextHidden);
        setHiddenColumns(normalized);
        safeLocalStorage.setItem(SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(normalized));
    }, []);

    const showToast = useCallback((msg: string) => {
        setToastMessage(msg);
    }, []);

    useEffect(() => {
        let cancelled = false;
        setCheckingStatus(true);
        apiClient
            .getSuicideSharePublicStatus(token)
            .then((res) => {
                if (cancelled) return;
                setLinkActive(Boolean(res.active));
                setOrgTitle(res.orgName || res.orgShortName || '정신건강복지센터');
            })
            .catch(() => {
                if (cancelled) return;
                setLinkActive(false);
            })
            .finally(() => {
                if (!cancelled) setCheckingStatus(false);
            });
        return () => {
            cancelled = true;
        };
    }, [token]);

    const handleLockSession = useCallback((reason?: string) => {
        safeSessionStorage.removeItem(sessionStorageKeyForToken(token));
        setShareSessionToken(null);
        recordsRef.current = [];
        setRecords([]);
        setPassword('');
        if (reason) setAuthError(reason);
    }, [token]);

    const loadBootstrap = useCallback(
        async (sid: string, silent = false) => {
            if (!silent) setLoadingLedger(true);
            try {
                const res = await apiClient.getSuicideShareBootstrap(token, sid);
                const sortedRecords = [...(res.records || [])]
                    .map((r) => migrateLegacySuicidePicFields(r))
                    .sort((a, b) => new Date(b.receiptDate || 0).getTime() - new Date(a.receiptDate || 0).getTime());
                recordsRef.current = sortedRecords;
                setRecords(sortedRecords);
                setEligibleUsers(res.eligibleUsers || []);
                setRegions(res.regions || []);
                setSuicideAccessScope(res.suicideAccessScope || 'suicide_team');
                setAnonymizeDestroyed(Boolean(res.anonymizeDestroyedSuicide));
                if (res.orgName || res.orgShortName) {
                    setOrgTitle(res.orgName || res.orgShortName);
                }
            } catch (err: any) {
                if (err?.status === 401 || err?.status === 403 || err?.status === 404) {
                    if (err?.code === 'SHARE_LINK_INACTIVE') {
                        setLinkActive(false);
                    }
                    handleLockSession(err?.message || '공유 링크 세션이 종료되었습니다.');
                } else if (!silent) {
                    showToast(err?.message || '대장 데이터를 불러오지 못했습니다.');
                }
            } finally {
                if (!silent) setLoadingLedger(false);
            }
        },
        [token, handleLockSession, showToast],
    );

    useEffect(() => {
        if (linkActive && shareSessionToken) {
            loadBootstrap(shareSessionToken, false);
        }
    }, [linkActive, shareSessionToken, loadBootstrap]);

    const handlePasswordSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!password.trim() || verifying) return;
        setVerifying(true);
        setAuthError('');
        try {
            const res = await apiClient.verifySuicideSharePassword(token, password);
            safeSessionStorage.setItem(sessionStorageKeyForToken(token), res.shareSessionToken);
            setIsFullscreen(true);
            setActiveView('excel');
            setShareSessionToken(res.shareSessionToken);
            setPassword('');
        } catch (err: any) {
            if (err?.code === 'SHARE_LINK_INACTIVE' || err?.status === 404) {
                setLinkActive(false);
            }
            setAuthError(err?.message || '비밀번호 확인에 실패했습니다.');
        } finally {
            setVerifying(false);
        }
    };

    const availableYears = useMemo(() => resolveAvailableSuicideYears(records, '2026'), [records]);
    useEffect(() => {
        if (availableYears.length > 0 && !availableYears.includes(selectedYear)) {
            setSelectedYear(availableYears[0]);
        }
    }, [availableYears, selectedYear]);

    const consentSummary = useMemo(() => computeConsentSummary(records), [records]);

    const filteredRecords = useMemo(() => {
        const needle = searchTerm.trim().toLowerCase();
        return records.filter((item) => {
            const masked = shouldMaskDestroyedSuicideRecord(item, anonymizeDestroyed);
            const matchesCommon =
                Boolean(item.sn && item.sn.toLowerCase().includes(needle)) ||
                item.uid.toLowerCase().includes(needle) ||
                Boolean(item.pic && item.pic.toLowerCase().includes(needle)) ||
                (!masked && Boolean(item.requesterInfo && item.requesterInfo.toLowerCase().includes(needle))) ||
                (!masked && Boolean(item.remarks && item.remarks.toLowerCase().includes(needle)));
            const matchesSearch = !needle
                ? true
                : masked
                  ? matchesCommon
                  : item.name.toLowerCase().includes(needle) || matchesCommon;
            const matchesAgency = agencyFilter === 'all' || item.requestAgency === agencyFilter;
            const matchesStatus = statusFilter === 'all' || item.processingStatus === statusFilter;
            return matchesSearch && matchesAgency && matchesStatus;
        });
    }, [records, searchTerm, agencyFilter, statusFilter, anonymizeDestroyed]);

    const handlePatchRecord = useCallback(
        async (uid: string, patch: Partial<SuicideAttempterReferral>): Promise<SuicideAttempterReferral> => {
            if (!shareSessionToken) throw new Error('공유 세션이 없습니다.');
            try {
                const current = recordsRef.current.find((r) => r.uid === uid);
                const patchWithVersion: Partial<SuicideAttempterReferral> =
                    patch.version !== undefined ? patch : { ...patch, version: current?.version ?? 1 };
                const res = await apiClient.patchSuicideShareRecord(token, shareSessionToken, uid, patchWithVersion);
                const saved = migrateLegacySuicidePicFields(res.record);
                recordsRef.current = recordsRef.current.map((r) => (r.uid === uid ? saved : r));
                setRecords((prev) => prev.map((r) => (r.uid === uid ? saved : r)));
                return saved;
            } catch (err: any) {
                if (err?.code === 'SHARE_LINK_INACTIVE') {
                    setLinkActive(false);
                    handleLockSession('관리자가 공유 링크를 비활성화했습니다.');
                } else if (err?.status === 401) {
                    handleLockSession('공유 세션이 만료되었습니다. 비밀번호를 다시 입력해 주세요.');
                }
                throw err;
            }
        },
        [shareSessionToken, token, handleLockSession],
    );

    const handleCreateRecord = useCallback(
        async (newRec: SuicideAttempterReferral): Promise<SuicideAttempterReferral> => {
            if (!shareSessionToken) throw new Error('공유 세션이 없습니다.');
            try {
                const res = await apiClient.createSuicideShareRecord(token, shareSessionToken, newRec);
                const saved = migrateLegacySuicidePicFields(res.record);
                recordsRef.current = [saved, ...recordsRef.current];
                setRecords((prev) => [saved, ...prev]);
                return saved;
            } catch (err: any) {
                if (err?.code === 'SHARE_LINK_INACTIVE') {
                    setLinkActive(false);
                    handleLockSession('관리자가 공유 링크를 비활성화했습니다.');
                } else if (err?.status === 401) {
                    handleLockSession('공유 세션이 만료되었습니다. 비밀번호를 다시 입력해 주세요.');
                }
                throw err;
            }
        },
        [shareSessionToken, token, handleLockSession],
    );

    const handleEnsureFullRecord = useCallback(
        async (uid: string): Promise<SuicideAttempterReferral | null> => {
            if (!shareSessionToken) return null;
            const res = await apiClient.getSuicideShareRecord(token, shareSessionToken, uid);
            if (res?.record) {
                const full = migrateLegacySuicidePicFields(res.record);
                recordsRef.current = recordsRef.current.map((r) => (r.uid === uid ? full : r));
                setRecords((prev) => prev.map((r) => (r.uid === uid ? full : r)));
                return full;
            }
            return null;
        },
        [shareSessionToken, token],
    );

    const handleDownloadExcel = useCallback(() => {
        downloadSuicideExcelWorkbook({
            records,
            year: selectedYear,
            regions,
            users: eligibleUsers.map((u) => ({
                name: u.name,
                team: u.team as any,
                role: 'user',
                status: 'active',
            })),
            suicideAccessScope,
            anonymizeDestroyed,
            includeNotes: includeNotesInExcel,
        });
        showToast(
            includeNotesInExcel
                ? `${selectedYear}년 경찰·소방 의뢰자 엑셀 양식(상담 메모·비고 포함)을 내려받았습니다.`
                : `${selectedYear}년 경찰·소방 의뢰자 공식 엑셀 양식을 내려받았습니다.`,
        );
    }, [records, selectedYear, regions, eligibleUsers, suicideAccessScope, anonymizeDestroyed, includeNotesInExcel, showToast]);

    const handleDownloadSelectedExcel = useCallback(() => {
        downloadSuicideSelectedColumnsExcel({
            records: filteredRecords,
            year: selectedYear,
            hiddenColumns,
            anonymizeDestroyed,
            includeNotes: includeNotesInExcel,
        });
        showToast(
            `${selectedYear}년 자살시도자 대장 선택 열 엑셀(${filteredRecords.length}건)을 내려받았습니다.`,
        );
    }, [filteredRecords, selectedYear, hiddenColumns, anonymizeDestroyed, includeNotesInExcel, showToast]);

    if (checkingStatus) {
        return (
            <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-6">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#5A6577]">
                    <Loader2 size={18} className="animate-spin text-[#1D5C4B]" />
                    <span>공유 링크 상태를 확인하는 중...</span>
                </div>
            </div>
        );
    }

    if (!linkActive) {
        return (
            <div
                data-testid="suicide-share-inactive-screen"
                className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-6"
            >
                <div className="bg-white border border-[#C8D0DC] rounded-xl shadow-sm max-w-md w-full p-7 text-center space-y-3">
                    <div className="w-12 h-12 mx-auto rounded-xl bg-[#FDF0EE] text-[#B42318] flex items-center justify-center">
                        <ShieldAlert size={24} />
                    </div>
                    <h1 className="text-lg font-bold text-[#182230]">비활성화되었거나 만료된 링크입니다</h1>
                    <p className="text-xs text-[#5A6577] leading-relaxed">
                        자살시도자 대장 담당자가 공유 링크를 껐거나 새 링크로 재발급했습니다. 팀즈에서 최신 공유 링크를 확인해 주세요.
                    </p>
                </div>
            </div>
        );
    }

    if (!shareSessionToken) {
        return (
            <div
                data-testid="suicide-share-password-screen"
                className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-6"
            >
                <div className="bg-white border border-[#C8D0DC] rounded-xl shadow-lg max-w-md w-full overflow-hidden">
                    <div className="px-6 py-5 bg-[#182230] text-white">
                        <div className="text-xs font-semibold text-[#A6F4C5]">{orgTitle}</div>
                        <h1 className="text-lg font-bold mt-0.5">자살시도자 의뢰대장 · 팀즈 공유</h1>
                        <p className="text-xs text-[#D0D7E2] mt-1">
                            로그인 없이 공유 비밀번호만 입력하면 바로 표를 열고 작성할 수 있습니다.
                        </p>
                    </div>

                    <form onSubmit={handlePasswordSubmit} className="p-6 space-y-4">
                        {authError && (
                            <div
                                data-testid="share-password-error"
                                className="p-3 rounded-lg bg-[#FDF0EE] border border-[#F1B5AD] text-xs font-semibold text-[#B42318]"
                            >
                                {authError}
                            </div>
                        )}

                        <div className="space-y-1.5">
                            <label htmlFor="suicide-share-pw" className="block text-xs font-bold text-[#182230]">
                                공유 비밀번호
                            </label>
                            <div className="relative">
                                <Lock
                                    size={15}
                                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[#667085]"
                                />
                                <input
                                    id="suicide-share-pw"
                                    data-testid="suicide-share-pw-input"
                                    type="password"
                                    autoFocus
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder="공유 비밀번호를 입력하세요"
                                    className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-[#C8D0DC] text-sm text-[#182230] focus:outline-none focus:border-[#1D5C4B] focus:ring-2 focus:ring-[#1D5C4B]/20"
                                />
                            </div>
                        </div>

                        <button
                            type="submit"
                            data-testid="suicide-share-submit-btn"
                            disabled={verifying || !password.trim()}
                            className="w-full py-2.5 rounded-lg bg-[#1D5C4B] hover:bg-[#16493B] text-white text-sm font-bold transition-colors disabled:opacity-50"
                        >
                            {verifying ? '확인 중...' : '대장 열기'}
                        </button>

                        <p className="text-[11px] text-[#667085] text-center">
                            이 링크는 자살시도자 대장 전용입니다. 다른 메뉴 및 첨부 문서에는 접근할 수 없습니다.
                        </p>
                    </form>
                </div>
            </div>
        );
    }

    const isGridFullscreen = activeView === 'excel' && isFullscreen;

    return (
        <div data-testid="suicide-share-ledger-screen" className="min-h-screen bg-[#F7F8FA] text-[#182230] flex flex-col">
            {!isGridFullscreen && (
                <header className="bg-white border-b border-[#C8D0DC] px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                        <div>
                            <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 rounded bg-[#E7F4EE] border border-[#B7DEC9] text-[11px] font-bold text-[#14533E]">
                                    팀즈 공유 링크 전용
                                </span>
                                <h1 className="text-base md:text-lg font-bold text-[#182230]">
                                    {selectedYear}년 경찰·소방 자살시도자 의뢰대장
                                </h1>
                            </div>
                        </div>

                        <div
                            data-testid="share-header-consent-bar"
                            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#F7F8FA] border border-[#C8D0DC] text-xs"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <span>
                                총 <strong>{consentSummary.total}</strong>건
                            </span>
                            <span className="text-[#C8D0DC]">|</span>
                            <span>
                                동의 <strong>{consentSummary.consented}</strong>건
                            </span>
                            <span className="text-[#C8D0DC]">|</span>
                            <span className="font-bold text-[#14533E]">
                                서비스동의율 {consentSummary.rate.toFixed(1)}%
                            </span>
                        </div>
                    </div>

                    <div className="flex items-center gap-2">
                        <div className="inline-flex rounded-lg border border-[#C8D0DC] bg-[#F7F8FA] p-0.5">
                            <button
                                type="button"
                                onClick={() => setActiveView('excel')}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                                    activeView === 'excel'
                                        ? 'bg-[#182230] text-white'
                                        : 'text-[#182230] hover:bg-white'
                                }`}
                            >
                                <Table2 size={14} />
                                <span>대장 표 (엑셀 편집)</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setActiveView('stats')}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                                    activeView === 'stats'
                                        ? 'bg-[#182230] text-white'
                                        : 'text-[#182230] hover:bg-white'
                                }`}
                            >
                                <BarChart3 size={14} />
                                <span>통계 집계 (제12조 2)</span>
                            </button>
                        </div>

                        <div className="inline-flex items-center rounded-lg border border-[#C8D0DC] bg-white overflow-hidden">
                            <label
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#182230] border-r border-[#E5E9F0] bg-[#F7F8FA] cursor-pointer select-none"
                                title="체크하면 공식 양식 맨 뒤에 상담 메모·비고 열을 함께 추가합니다 (기본: 미포함)"
                            >
                                <input
                                    type="checkbox"
                                    data-testid="share-page-export-include-notes-checkbox"
                                    checked={includeNotesInExcel}
                                    onChange={(e) => setIncludeNotesInExcel(e.target.checked)}
                                    className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B]"
                                />
                                <span>메모·비고 포함</span>
                            </label>
                            <button
                                type="button"
                                onClick={handleDownloadSelectedExcel}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#14533E] border-r border-[#E5E9F0]"
                            >
                                <Download size={14} />
                                <span>선택 열 내려받기</span>
                            </button>
                            <button
                                type="button"
                                onClick={handleDownloadExcel}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#182230]"
                            >
                                <Download size={14} />
                                <span>공식 양식 내려받기</span>
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={() => handleLockSession()}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#C8D0DC] bg-white hover:bg-[#FDF0EE] text-xs font-semibold text-[#5A6577] hover:text-[#B42318]"
                        >
                            <LogOut size={13} />
                            <span>잠그기</span>
                        </button>
                    </div>
                </header>
            )}

            <main
                className={
                    isGridFullscreen
                        ? 'flex-1 w-full'
                        : 'flex-1 p-4 md:p-6 space-y-3 max-w-[1920px] w-full mx-auto'
                }
            >
                {loadingLedger ? (
                    <div className="py-16 text-center text-sm font-semibold text-[#5A6577]">
                        대장 데이터를 불러오는 중...
                    </div>
                ) : activeView === 'excel' ? (
                    <>
                        {!isGridFullscreen && (
                            <div className="flex flex-wrap items-center gap-2 bg-white border border-[#C8D0DC] rounded-lg px-3 py-2">
                                <div className="relative flex-1 min-w-[180px] max-w-xs">
                                    <Search
                                        size={14}
                                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#667085]"
                                    />
                                    <input
                                        type="text"
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        placeholder="이름, 고유번호, PIC 번호 검색"
                                        className="w-full pl-8 pr-2.5 py-1.5 rounded-md border border-[#C8D0DC] text-xs text-[#182230] focus:outline-none focus:border-[#1D5C4B]"
                                    />
                                </div>
                                <select
                                    aria-label="의뢰기관 필터"
                                    value={agencyFilter}
                                    onChange={(e) => setAgencyFilter(e.target.value)}
                                    className="px-2.5 py-1.5 rounded-md border border-[#C8D0DC] bg-white text-xs font-semibold text-[#182230]"
                                >
                                    <option value="all">전체 의뢰기관</option>
                                    <option value="경찰">경찰</option>
                                    <option value="소방">소방</option>
                                </select>
                                <select
                                    aria-label="처리구분 필터"
                                    value={statusFilter}
                                    onChange={(e) => setStatusFilter(e.target.value)}
                                    className="px-2.5 py-1.5 rounded-md border border-[#C8D0DC] bg-white text-xs font-semibold text-[#182230]"
                                >
                                    <option value="all">전체 처리구분</option>
                                    <option value="처리중">처리중</option>
                                    <option value="서비스동의">서비스동의</option>
                                    <option value="개인정보파기">개인정보파기</option>
                                </select>
                                <span className="text-xs text-[#5A6577] ml-auto" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    표시 <strong>{filteredRecords.length}</strong> / 전체 {records.length}건
                                </span>
                            </div>
                        )}

                        {!isGridFullscreen && isDockedStatsOpen && (
                            <SuicideMonthlyStatsTab
                                variant="docked"
                                records={records}
                                year={selectedYear}
                                availableYears={availableYears}
                                onChangeYear={setSelectedYear}
                                regions={regions}
                                users={eligibleUsers}
                                suicideAccessScope={suicideAccessScope}
                                anonymizeDestroyed={anonymizeDestroyed}
                                onCollapseDocked={() => setIsDockedStatsOpen(false)}
                                onOpenFullStats={() => {
                                    setIsFullscreen(false);
                                    setActiveView('stats');
                                }}
                            />
                        )}

                        <SuicideExcelGrid
                            records={filteredRecords}
                            allRecords={records}
                            users={eligibleUsers}
                            regions={regions}
                            suicideAccessScope={suicideAccessScope}
                            anonymizeDestroyed={anonymizeDestroyed}
                            onPatchRecord={handlePatchRecord}
                            onCreateRecord={handleCreateRecord}
                            onEnsureFullRecord={handleEnsureFullRecord}
                            onReplaceLocalRecord={(latest) => {
                                const normalized = migrateLegacySuicidePicFields(latest);
                                recordsRef.current = recordsRef.current.map((r) =>
                                    r.uid === latest.uid ? normalized : r,
                                );
                                setRecords((prev) =>
                                    prev.map((r) => (r.uid === latest.uid ? normalized : r)),
                                );
                            }}
                            onRefreshRecords={() => loadBootstrap(shareSessionToken, true)}
                            showToast={showToast}
                            isShareMode={true}
                            includeNotesInExcel={includeNotesInExcel}
                            onChangeIncludeNotesInExcel={setIncludeNotesInExcel}
                            isFullscreen={isFullscreen}
                            onToggleFullscreen={() => setIsFullscreen((prev) => !prev)}
                            fullscreenMeta={{
                                badge: '팀즈 공유 전용',
                                title: `${selectedYear}년 경찰·소방 자살시도자 의뢰대장`,
                                totalCount: consentSummary.total,
                                consentedCount: consentSummary.consented,
                                consentRate: consentSummary.rate,
                            }}
                            onExportExcel={handleDownloadExcel}
                            onExportSelectedExcel={handleDownloadSelectedExcel}
                            hiddenColumns={hiddenColumns}
                            onChangeHiddenColumns={handleChangeHiddenColumns}
                            onSwitchToStats={() => {
                                setIsFullscreen(false);
                                setActiveView('stats');
                            }}
                            onLockShareSession={() => handleLockSession()}
                            dockedStatsSlot={
                                <SuicideMonthlyStatsTab
                                    variant="docked"
                                    records={records}
                                    year={selectedYear}
                                    availableYears={availableYears}
                                    onChangeYear={setSelectedYear}
                                    regions={regions}
                                    users={eligibleUsers}
                                    suicideAccessScope={suicideAccessScope}
                                    anonymizeDestroyed={anonymizeDestroyed}
                                    onCollapseDocked={() => setIsDockedStatsOpen(false)}
                                    onOpenFullStats={() => {
                                        setIsFullscreen(false);
                                        setActiveView('stats');
                                    }}
                                />
                            }
                            isDockedStatsOpen={isDockedStatsOpen}
                            onToggleDockedStats={() => setIsDockedStatsOpen((prev) => !prev)}
                        />
                    </>
                ) : (
                    <SuicideMonthlyStatsTab
                        variant="full"
                        records={records}
                        year={selectedYear}
                        availableYears={availableYears}
                        onChangeYear={setSelectedYear}
                        regions={regions}
                        users={eligibleUsers}
                        suicideAccessScope={suicideAccessScope}
                        anonymizeDestroyed={anonymizeDestroyed}
                        onBackToCombined={() => {
                            setIsDockedStatsOpen(true);
                            setActiveView('excel');
                        }}
                    />
                )}
            </main>

            <Toast message={toastMessage} onClose={() => setToastMessage('')} />
        </div>
    );
};

export default SuicideSharePage;
