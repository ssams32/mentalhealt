import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { WebsiteReferralSummary } from '../../types';
import { apiClient } from '../../services/apiClient';
import { filterHomeWebsiteItems } from '../../utils/homeReferralVisibility';
import { isWebsiteReferralItem } from '../../shared/referralDomain';
import {
    Globe,
    RefreshCw,
    CheckCircle2,
    Clock,
    AlertCircle,
    X,
    ChevronRight,
    Building2,
    Phone,
    Calendar,
    FileText,
    ArrowRight,
} from 'lucide-react';

interface SeptemberWebsiteReferralBannerProps {
    websiteReferralItems?: any[];
    mailIntakeEnabled?: boolean;
    onImportReferral?: (item: any) => void;
    onNavigate?: (page: string) => void;
    onSyncComplete?: () => void | Promise<void>;
    showToast?: (msg: string) => void;
}

const maskPhone = (phone?: string | null): string => {
    if (!phone) return '-';
    const digits = String(phone).replace(/[^0-9]/g, '');
    if (digits.length === 11) {
        return `${digits.slice(0, 3)}-****-${digits.slice(7)}`;
    }
    if (digits.length === 10) {
        return `${digits.slice(0, 3)}-***-${digits.slice(6)}`;
    }
    if (digits.length >= 7) {
        return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
    }
    return phone;
};

export const SeptemberWebsiteReferralBanner: React.FC<SeptemberWebsiteReferralBannerProps> = ({
    websiteReferralItems,
    mailIntakeEnabled = true,
    onImportReferral,
    onNavigate,
    onSyncComplete,
    showToast,
}) => {
    const [summary, setSummary] = useState<WebsiteReferralSummary | null>(null);
    const [isSyncing, setIsSyncing] = useState(false);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const triggerButtonRef = useRef<HTMLButtonElement>(null);
    const wasModalOpenRef = useRef(isModalOpen);

    const loadSummary = useCallback(async () => {
        try {
            const data = await apiClient.getWebsiteReferralsSummary();
            setSummary(data);
        } catch (err) {
            console.error('[SeptemberWebsiteReferralBanner] Failed to load summary:', err);
        }
    }, []);

    useEffect(() => {
        loadSummary();
        const timer = setInterval(loadSummary, 60_000);
        return () => clearInterval(timer);
    }, [loadSummary]);

    useEffect(() => {
        if (!isModalOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setIsModalOpen(false);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isModalOpen]);

    useEffect(() => {
        if (wasModalOpenRef.current && !isModalOpen) {
            triggerButtonRef.current?.focus();
        }
        wasModalOpenRef.current = isModalOpen;
    }, [isModalOpen]);

    const handleSync = async () => {
        if (isSyncing) return;
        setIsSyncing(true);
        try {
            const [res] = await Promise.all([
                apiClient.syncWebsiteReferrals(),
                mailIntakeEnabled
                    ? apiClient.refreshMailIntake().catch((mailErr) => {
                        console.warn('[SeptemberWebsiteReferralBanner] Mail refresh failed:', mailErr);
                        return null;
                    })
                    : Promise.resolve(null),
            ]);
            setSummary(res);
            if (onSyncComplete) await onSyncComplete();
            if (showToast) {
                showToast(
                    res.scraperDisabled
                        ? `신규 의뢰 목록을 새로 불러왔습니다 (전체 ${res.total}건, 미확인 ${res.unseen}건)`
                        : `신규 의뢰 동기화 완료: 의뢰 ${res.total}건 (미확인 ${res.unseen}건)`,
                );
            }
        } catch (err: any) {
            console.error('[SeptemberWebsiteReferralBanner] Sync error:', err);
            if (showToast) {
                showToast(`신규 의뢰 동기화 실패: ${err?.message || '네트워크 오류'}`);
            }
            await loadSummary();
        } finally {
            setIsSyncing(false);
        }
    };

    const handleOpenModal = async () => {
        setIsModalOpen(true);
        if (summary && summary.unseen > 0) {
            try {
                const updated = await apiClient.markWebsiteReferralsSeen();
                setSummary(updated);
            } catch (err) {
                console.error('[SeptemberWebsiteReferralBanner] Failed to mark seen:', err);
            }
        }
    };

    const formatDateTime = (dateStr?: string | null) => {
        if (!dateStr) return '기록 없음';
        try {
            const d = new Date(dateStr);
            if (isNaN(d.getTime())) return dateStr;
            const pad = (n: number) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        } catch {
            return dateStr;
        }
    };

    const filteredSummaryItems = useMemo(
        () => filterHomeWebsiteItems(summary?.items, mailIntakeEnabled),
        [summary?.items, mailIntakeEnabled],
    );

    const cleanWebsiteItems = useMemo(() => {
        const rawList = filterHomeWebsiteItems(
            [...(websiteReferralItems || []), ...filteredSummaryItems],
            mailIntakeEnabled,
        );

        const validItems = rawList.filter((item) =>
            isWebsiteReferralItem(item, { allowSummarySource: true, rejectSpam: true }),
        );

        const uniqueMap = new Map<string, any>();
        validItems.forEach((item, index) => {
            const canonicalKey =
                item.id ||
                item.externalIdx ||
                item.refNo ||
                item.referralId ||
                `${item.name}_${item.phone || ''}_${index}`;
            if (!uniqueMap.has(canonicalKey)) {
                uniqueMap.set(canonicalKey, item);
            }
        });

        return Array.from(uniqueMap.values());
    }, [websiteReferralItems, filteredSummaryItems, mailIntakeEnabled]);

    const excludedSummaryMailCount = mailIntakeEnabled
        ? 0
        : (summary?.items?.length || 0) - filteredSummaryItems.length;
    const adjustedSummaryTotal =
        summary?.total !== undefined ? Math.max(0, summary.total - excludedSummaryMailCount) : undefined;
    const totalCount =
        adjustedSummaryTotal !== undefined && adjustedSummaryTotal > cleanWebsiteItems.length
            ? adjustedSummaryTotal
            : cleanWebsiteItems.length;
    const hasReferrals = totalCount > 0;
    const unseenCount = mailIntakeEnabled
        ? summary?.unseen ?? cleanWebsiteItems.filter((i) => !i.isSeen).length
        : cleanWebsiteItems.filter((i) => !i.isSeen).length;
    const isSyncFailed = summary?.lastSyncStatus === 'failed';

    const registeredCount = cleanWebsiteItems.filter((i) =>
        Boolean(i.source === 'registered' || i.refNo || i.referralId || i.status === 'completed'),
    ).length;
    const unregisteredCount = cleanWebsiteItems.length - registeredCount;

    return (
        <>
            <div
                className={`rounded-lg bg-white mb-5 p-5 ${
                    hasReferrals
                        ? 'border-y border-r border-slate-200 border-l-4 border-l-amber-500'
                        : 'border border-slate-200'
                }`}
            >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                        <Globe size={18} className="shrink-0 mt-1 text-slate-800" />
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <h3 className="text-base font-semibold text-slate-900">
                                    {hasReferrals ? `신규 의뢰 ${totalCount}건` : '접수된 신규 의뢰 없음'}
                                </h3>
                                {unseenCount > 0 && (
                                    <span className="inline-flex items-center px-2 py-1 rounded text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 tabular-nums">
                                        미확인 {unseenCount}건
                                    </span>
                                )}
                            </div>

                            <p className="text-xs font-medium text-slate-600 mt-1 tabular-nums">
                                {hasReferrals
                                    ? `미확인 ${unseenCount}건, 미등록 ${unregisteredCount}건, 등록 완료 ${registeredCount}건`
                                    : '접수된 신규 의뢰가 없습니다.'}
                            </p>

                            <div className="flex items-center gap-2 mt-2 text-xs text-slate-500">
                                <Clock size={12} className="shrink-0" />
                                <span className="tabular-nums">마지막 동기화: {formatDateTime(summary?.lastSuccessfulSyncAt)}</span>
                                {isSyncFailed && (
                                    <span className="text-amber-700 font-semibold flex items-center gap-1">
                                        <AlertCircle size={12} />
                                        <span>최근 동기화 실패 (기존 집계 유지)</span>
                                    </span>
                                )}
                                {Boolean(summary && summary.failedDetailCount > 0) && (
                                    <span className="text-rose-600 font-semibold tabular-nums">
                                        상세조회 실패 {summary!.failedDetailCount}건
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            onClick={handleSync}
                            disabled={isSyncing}
                            className={`inline-flex items-center justify-center gap-2 px-3 py-2 rounded font-medium text-xs transition-colors border ${
                                isSyncing
                                    ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                                    : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                            }`}
                            title="최신 신규 의뢰를 즉시 가져옵니다"
                        >
                            <RefreshCw size={14} className={isSyncing ? 'animate-spin' : ''} />
                            <span>{isSyncing ? '동기화 중...' : '신규 의뢰 새로고침'}</span>
                        </button>

                        <button
                            ref={triggerButtonRef}
                            onClick={handleOpenModal}
                            className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded font-semibold text-xs text-white bg-teal-700 hover:bg-teal-800 transition-colors"
                        >
                            <span>신규 의뢰 확인하기</span>
                            <ChevronRight size={14} />
                        </button>
                    </div>
                </div>
            </div>

            {isModalOpen && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) {
                            setIsModalOpen(false);
                        }
                    }}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="website-referrals-modal-title"
                        className="bg-white w-[calc(100vw-24px)] sm:w-[min(720px,calc(100vw-32px))] max-h-[75vh] rounded-lg shadow-md flex flex-col overflow-hidden border border-slate-200"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
                            <div className="flex items-center gap-2">
                                <Globe size={16} className="text-slate-800 shrink-0" />
                                <h2 id="website-referrals-modal-title" className="text-base font-semibold text-slate-900">
                                    신규 의뢰 대상자 목록
                                </h2>
                                <span className="text-xs px-2 py-1 rounded bg-slate-200/70 text-slate-700 font-semibold tabular-nums">
                                    총 {cleanWebsiteItems.length}건
                                </span>
                            </div>
                            <button
                                onClick={() => setIsModalOpen(false)}
                                className="p-2 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 transition-colors shrink-0"
                                aria-label="닫기"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto p-4 space-y-3">
                            {cleanWebsiteItems.length === 0 ? (
                                <div className="text-center py-12 text-slate-500">
                                    <p className="text-sm font-medium">접수된 신규 의뢰가 없습니다.</p>
                                </div>
                            ) : (
                                cleanWebsiteItems.map((item, index) => {
                                    const isRegistered = Boolean(
                                        item.source === 'registered' || item.refNo || item.referralId || item.status === 'completed',
                                    );
                                    const itemKey =
                                        item.id || item.externalIdx || item.refNo || item.referralId || `web_ref_item_${index}`;
                                    const rawDate =
                                        item.externalReceivedAt || item.registrationDate || item.requestDate || item.createdAt || '-';
                                    const displayDate = rawDate.length > 10 ? rawDate.slice(0, 10) : rawDate;
                                    const maskedPhoneNum = maskPhone(item.phone);

                                    return (
                                        <div
                                            key={itemKey}
                                            className="bg-white rounded-lg border border-slate-200 p-4 transition-colors hover:bg-slate-50/70"
                                        >
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                                <div className="space-y-2 flex-1 min-w-0">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        {isRegistered ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold bg-teal-50 text-teal-800">
                                                                <CheckCircle2 size={12} />
                                                                <span>등록 완료</span>
                                                            </span>
                                                        ) : (
                                                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold bg-amber-50 text-amber-800">
                                                                <AlertCircle size={12} />
                                                                <span>미등록</span>
                                                            </span>
                                                        )}

                                                        {item.externalIdx && (
                                                            <span className="px-2 py-1 rounded text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
                                                                {item.externalIdx}
                                                            </span>
                                                        )}

                                                        <span className="text-xs font-normal text-slate-500 flex items-center gap-1 tabular-nums">
                                                            <Calendar size={12} />
                                                            <span>접수 {displayDate}</span>
                                                        </span>
                                                    </div>

                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <h4 className="text-sm font-semibold text-slate-900">
                                                            {item.name || '이름 미입력'}
                                                        </h4>
                                                        {(item.gender || item.age) && (
                                                            <span className="text-xs font-normal text-slate-500">
                                                                ({[item.gender, item.age ? `${item.age}세` : ''].filter(Boolean).join(', ')})
                                                            </span>
                                                        )}
                                                        {item.phone && (
                                                            <span className="text-xs font-normal text-slate-600 flex items-center gap-1 tabular-nums">
                                                                <Phone size={12} />
                                                                {maskedPhoneNum}
                                                            </span>
                                                        )}
                                                    </div>

                                                    {(item.agency || item.requestAgency || item.requesterName) && (
                                                        <div className="flex items-center gap-2 text-xs text-slate-600 truncate">
                                                            <Building2 size={12} className="shrink-0" />
                                                            <span>
                                                                의뢰기관: <strong className="font-semibold text-slate-800">{item.agency || item.requestAgency || '미상'}</strong>
                                                            </span>
                                                            {item.requesterName && (
                                                                <span>
                                                                    , 의뢰인: <strong className="font-semibold text-slate-800">{item.requesterName}</strong>
                                                                </span>
                                                            )}
                                                        </div>
                                                    )}

                                                    {(item.problem || item.reason) && (
                                                        <div className="bg-slate-50 rounded p-3 text-xs text-slate-700 space-y-1 border border-slate-200">
                                                            {item.problem && (
                                                                <p className="line-clamp-1">
                                                                    <strong className="text-slate-900 font-semibold">주문제:</strong> {item.problem}
                                                                </p>
                                                            )}
                                                            {item.reason && (
                                                                <p className="text-slate-600 line-clamp-1">
                                                                    <strong className="text-slate-900 font-semibold">의뢰이유:</strong> {item.reason}
                                                                </p>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>

                                                <div className="shrink-0 flex items-center gap-2 self-end sm:self-center">
                                                    {isRegistered ? (
                                                        <button
                                                            onClick={() => {
                                                                setIsModalOpen(false);
                                                                if (onImportReferral) {
                                                                    onImportReferral({
                                                                        targetReferralId: item.refNo || item.referralId,
                                                                        source: 'registered',
                                                                        refNo: item.refNo,
                                                                        referralId: item.referralId,
                                                                    });
                                                                } else if (onNavigate) {
                                                                    onNavigate('referrals');
                                                                }
                                                            }}
                                                            className="inline-flex items-center gap-1 px-3 py-2 rounded text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
                                                        >
                                                            <span>등록된 의뢰 보기</span>
                                                            <ArrowRight size={13} />
                                                        </button>
                                                    ) : (
                                                        <button
                                                            onClick={() => {
                                                                setIsModalOpen(false);
                                                                if (onImportReferral) {
                                                                    onImportReferral(item);
                                                                }
                                                            }}
                                                            className="inline-flex items-center gap-2 px-3 py-2 rounded text-xs font-semibold bg-teal-700 hover:bg-teal-800 text-white transition-colors"
                                                        >
                                                            <FileText size={14} />
                                                            <span>신규 의뢰 등록</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600 tabular-nums">
                            <span>
                                전체 <strong className="font-semibold text-slate-900">{cleanWebsiteItems.length}건</strong> (미등록 {unregisteredCount}건, 등록 {registeredCount}건)
                            </span>
                            <button
                                onClick={() => setIsModalOpen(false)}
                                className="px-4 py-2 rounded bg-white hover:bg-slate-100 text-slate-800 font-semibold transition-colors border border-slate-200"
                            >
                                닫기
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default SeptemberWebsiteReferralBanner;
