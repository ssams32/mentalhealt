import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    FileSpreadsheet,
    AlertCircle,
    AlertTriangle,
    CheckCircle2,
    Download,
    RefreshCw,
    XCircle,
    Calendar,
    Loader2,
    Play,
} from 'lucide-react';
import { downloadSampleExcelFiles } from '../../services/excelSampleService';

export const STATS_DOWNLOAD_UI_SLOTS = [
    '1.개별상담',
    '2.자원조정',
    '3.일반상담',
    '4.등퇴록대장',
    '5.ISP수립',
] as const;

export type MhisStatsSlotName = (typeof STATS_DOWNLOAD_UI_SLOTS)[number];
export type MhisStatsSlotStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'NO_DATA';
export type MhisStatsJobStatus =
    | 'QUEUED'
    | 'IN_PROGRESS'
    | 'COMPLETED'
    | 'PARTIAL_COMPLETED'
    | 'FAILED'
    | 'CANCELLED'
    | 'EXPIRED';

export interface MhisStatsSlotView {
    slot: MhisStatsSlotName;
    status: MhisStatsSlotStatus;
    statusLabel: string;
    fileName: string | null;
    sizeBytes: number | null;
    sha256: string | null;
    failureReason: string | null;
    updatedAt: string | null;
}

export interface MhisStatsJobView {
    queueId: string;
    jobType: 'STATS_DOWNLOAD';
    startDate: string;
    endDate: string;
    status: MhisStatsJobStatus;
    statusLabel: string;
    requestedBy: string | null;
    scheduledAt: string;
    createdAt: string;
    poppedAt: string | null;
    completedAt: string | null;
    cancelledAt: string | null;
    failureReason: string | null;
    files: MhisStatsSlotView[];
    summary: {
        totalSlots: number;
        successCount: number;
        failedCount: number;
        noDataCount: number;
        pendingCount: number;
    };
}

export type MhisAgentState = 'CONNECTED' | 'LOGGED_OUT' | 'OFFLINE';

interface FileUploadAreaProps {
    onFilesUpload: (files: File[]) => void;
    isLoading: boolean;
    isAdmin?: boolean;
    initialStatsJob?: MhisStatsJobView | null;
    initialMhisLoggedIn?: boolean;
    initialAgentState?: MhisAgentState;
}

export function formatLocalIsoDate(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getDefaultPeriod(now = new Date()): { startDate: string; endDate: string } {
    const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return {
        startDate: formatLocalIsoDate(firstOfMonth),
        endDate: formatLocalIsoDate(now),
    };
}

function formatBytes(bytes: number | null): string {
    if (bytes === null || !Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getApiBaseUrl(): string {
    const envBase = (import.meta as unknown as { env?: { VITE_API_BASE_URL?: string } })?.env
        ?.VITE_API_BASE_URL;
    return envBase || '/api';
}

function getSessionAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
            const saved = window.sessionStorage.getItem('currentUser');
            if (saved) {
                const user = JSON.parse(saved);
                if (user?.id) headers['x-user-id'] = String(user.id);
                if (user?.role) headers['x-user-role'] = String(user.role);
                if (user?.team) headers['x-user-team'] = encodeURIComponent(String(user.team));
            }
        }
    } catch {
        return headers;
    }
    return headers;
}

const JOB_BADGE_STYLES: Record<MhisStatsJobStatus, string> = {
    QUEUED: 'bg-teal-50 text-teal-800 border-teal-200',
    IN_PROGRESS: 'bg-teal-50 text-teal-800 border-teal-200',
    COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    PARTIAL_COMPLETED: 'bg-amber-50 text-amber-800 border-amber-300',
    FAILED: 'bg-rose-50 text-rose-700 border-rose-200',
    CANCELLED: 'bg-slate-100 text-slate-600 border-slate-300',
    EXPIRED: 'bg-slate-100 text-slate-500 border-slate-200',
};

const SLOT_BADGE_STYLES: Record<MhisStatsSlotStatus, string> = {
    PENDING: 'bg-slate-100 text-slate-500 border-slate-200',
    SUCCESS: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    FAILED: 'bg-rose-50 text-rose-700 border-rose-200',
    NO_DATA: 'bg-amber-50 text-amber-700 border-amber-200',
};

const MHIS_STATUS_POLL_INTERVAL_MS = 10_000;

const FileUploadArea: React.FC<FileUploadAreaProps> = ({
    onFilesUpload,
    isLoading,
    isAdmin = false,
    initialStatsJob = null,
    initialMhisLoggedIn = false,
    initialAgentState,
}) => {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const submitLockRef = useRef(false);
    const autoAppliedQueueIdRef = useRef<string | null>(null);
    const sessionInitiatedQueueIdsRef = useRef<Set<string>>(new Set());

    const [isDragging, setIsDragging] = useState(false);
    const [period, setPeriod] = useState(() => getDefaultPeriod());
    const [statsJob, setStatsJob] = useState<MhisStatsJobView | null>(initialStatsJob);
    const [isMhisLoggedIn, setIsMhisLoggedIn] = useState<boolean>(initialMhisLoggedIn);
    const [agentState, setAgentState] = useState<MhisAgentState>(
        initialAgentState ?? (initialMhisLoggedIn ? 'CONNECTED' : 'OFFLINE'),
    );
    const [isSubmittingJob, setIsSubmittingJob] = useState(false);
    const [isCancellingJob, setIsCancellingJob] = useState(false);
    const [isDownloadingCollector, setIsDownloadingCollector] = useState(false);
    const [isLoadingFilesToParser, setIsLoadingFilesToParser] = useState(false);
    const [mhisError, setMhisError] = useState<string | null>(null);

    const isJobActive =
        statsJob !== null && (statsJob.status === 'QUEUED' || statsJob.status === 'IN_PROGRESS');
    const isImportDisabled = isLoading || isSubmittingJob || isJobActive || !isMhisLoggedIn;

    const applySucceededFilesToAnalysis = useCallback(
        async (job: MhisStatsJobView) => {
            const successSlots = job.files.filter((f) => f.status === 'SUCCESS');
            if (successSlots.length === 0) return;

            setIsLoadingFilesToParser(true);
            setMhisError(null);
            try {
                const downloadedFiles: File[] = [];
                for (const entry of successSlots) {
                    const res = await fetch(
                        `${getApiBaseUrl()}/mhis/queue/${encodeURIComponent(job.queueId)}/files/${encodeURIComponent(entry.slot)}`,
                        {
                            credentials: 'include',
                            headers: getSessionAuthHeaders(),
                        },
                    );
                    if (!res.ok) {
                        const errBody = await res.json().catch(() => ({}));
                        throw new Error(
                            errBody?.message || `${entry.slot} 파일을 불러오지 못했습니다.`,
                        );
                    }
                    const blob = await res.blob();
                    const fileName = entry.fileName || `${entry.slot}.xlsx`;
                    downloadedFiles.push(
                        new File([blob], fileName, {
                            type:
                                blob.type ||
                                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                        }),
                    );
                }
                onFilesUpload(downloadedFiles);
            } catch (err) {
                setMhisError(
                    err instanceof Error
                        ? err.message
                        : '다운로드된 통계 파일을 분석기에 전달하지 못했습니다.',
                );
            } finally {
                setIsLoadingFilesToParser(false);
            }
        },
        [onFilesUpload],
    );

    const fetchJobStatus = useCallback(
        async (queueId: string) => {
            try {
                const res = await fetch(
                    `${getApiBaseUrl()}/mhis/queue/${encodeURIComponent(queueId)}`,
                    {
                        credentials: 'include',
                        headers: getSessionAuthHeaders(),
                    },
                );
                if (!res.ok) return;
                const data = (await res.json()) as MhisStatsJobView;
                if (data && data.jobType === 'STATS_DOWNLOAD') {
                    setStatsJob(data);
                    if (
                        data.status === 'COMPLETED' &&
                        data.summary.successCount > 0 &&
                        sessionInitiatedQueueIdsRef.current.has(data.queueId) &&
                        autoAppliedQueueIdRef.current !== data.queueId
                    ) {
                        autoAppliedQueueIdRef.current = data.queueId;
                        void applySucceededFilesToAnalysis(data);
                    }
                }
            } catch {
                return;
            }
        },
        [applySucceededFilesToAnalysis],
    );

    useEffect(() => {
        let cancelled = false;
        const pollMhisStatus = async () => {
            try {
                const res = await fetch(`${getApiBaseUrl()}/mhis/status`, {
                    credentials: 'include',
                    headers: getSessionAuthHeaders(),
                });
                if (cancelled) return;
                if (!res.ok) {
                    setIsMhisLoggedIn(false);
                    setAgentState('OFFLINE');
                    return;
                }
                const summary = await res.json();
                if (cancelled) return;

                const nextAgentState: MhisAgentState =
                    summary?.effectiveAgentState === 'CONNECTED' ||
                    summary?.effectiveAgentState === 'LOGGED_OUT' ||
                    summary?.effectiveAgentState === 'OFFLINE'
                        ? summary.effectiveAgentState
                        : 'OFFLINE';
                const nextLoggedIn =
                    summary?.mhisLoggedIn === true && nextAgentState === 'CONNECTED';
                setAgentState(nextAgentState);
                setIsMhisLoggedIn(nextLoggedIn);

                if (!initialStatsJob) {
                    const latest = Array.isArray(summary?.statsJobs) ? summary.statsJobs[0] : null;
                    if (latest && latest.jobType === 'STATS_DOWNLOAD') {
                        setStatsJob((prev) => prev ?? latest);
                    }
                }
            } catch {
                if (!cancelled) {
                    setIsMhisLoggedIn(false);
                    setAgentState('OFFLINE');
                }
            }
        };

        void pollMhisStatus();
        const timer = window.setInterval(() => {
            void pollMhisStatus();
        }, MHIS_STATUS_POLL_INTERVAL_MS);

        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [initialStatsJob]);

    useEffect(() => {
        if (!statsJob || (statsJob.status !== 'QUEUED' && statsJob.status !== 'IN_PROGRESS')) {
            return;
        }
        const timer = window.setInterval(() => {
            void fetchJobStatus(statsJob.queueId);
        }, 1500);
        return () => window.clearInterval(timer);
    }, [statsJob, fetchJobStatus]);

    const handleStartMhisImport = async () => {
        if (submitLockRef.current || isLoading || isJobActive || !isMhisLoggedIn) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(period.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(period.endDate)) {
            setMhisError('조회 기간(시작일·종료일)을 YYYY-MM-DD 형식으로 선택해 주세요.');
            return;
        }
        if (period.startDate > period.endDate) {
            setMhisError('기간 시작일이 종료일보다 늦을 수 없습니다.');
            return;
        }

        submitLockRef.current = true;
        setIsSubmittingJob(true);
        setMhisError(null);
        try {
            const res = await fetch(`${getApiBaseUrl()}/mhis/queue`, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    ...getSessionAuthHeaders(),
                },
                body: JSON.stringify({
                    jobType: 'STATS_DOWNLOAD',
                    startDate: period.startDate,
                    endDate: period.endDate,
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body?.message || body?.error || `요청 실패 (HTTP ${res.status})`);
            }
            const createdJob = body as MhisStatsJobView;
            sessionInitiatedQueueIdsRef.current.add(createdJob.queueId);
            setStatsJob(createdJob);
        } catch (err) {
            setMhisError(
                err instanceof Error ? err.message : 'MHIS 통계 가져오기 작업 등록에 실패했습니다.',
            );
        } finally {
            setIsSubmittingJob(false);
            submitLockRef.current = false;
        }
    };

    const handleDownloadCollector = async () => {
        if (!isAdmin || isDownloadingCollector) return;
        setIsDownloadingCollector(true);
        setMhisError(null);
        try {
            const res = await fetch(`${getApiBaseUrl()}/mhis/collector/download`, {
                method: 'GET',
                credentials: 'include',
                headers: getSessionAuthHeaders(),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(
                    body?.message || body?.error || `수집 프로그램 다운로드 실패 (HTTP ${res.status})`,
                );
            }
            const blob = await res.blob();
            const objectUrl = window.URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = 'mhis-stats-collector.zip';
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            window.URL.revokeObjectURL(objectUrl);
        } catch (err) {
            setMhisError(
                err instanceof Error ? err.message : '수집 프로그램 다운로드에 실패했습니다.',
            );
        } finally {
            setIsDownloadingCollector(false);
        }
    };

    const handleCancelMhisImport = async () => {
        if (!statsJob || !isJobActive || isCancellingJob) return;
        setIsCancellingJob(true);
        setMhisError(null);
        try {
            const res = await fetch(
                `${getApiBaseUrl()}/mhis/queue/${encodeURIComponent(statsJob.queueId)}/cancel`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: getSessionAuthHeaders(),
                },
            );
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body?.message || body?.error || `취소 실패 (HTTP ${res.status})`);
            }
            await fetchJobStatus(statsJob.queueId);
        } catch (err) {
            setMhisError(err instanceof Error ? err.message : '작업 취소에 실패했습니다.');
        } finally {
            setIsCancellingJob(false);
        }
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files.length > 0) {
            onFilesUpload(Array.from(e.target.files));
        }
        e.target.value = '';
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(true);
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onFilesUpload(Array.from(e.dataTransfer.files));
        }
    };

    return (
        <div
            className={`rounded-lg border transition-colors ${
                isDragging
                    ? 'border-teal-700 bg-teal-50/40'
                    : 'border-slate-200 bg-white'
            }`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <div className="p-5 space-y-5">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-5">
                    <div className="flex-1 space-y-3">
                        <div className="space-y-1">
                            <h2 className="text-base font-bold text-slate-900 tracking-tight">
                                {isLoading ? '엑셀 파일 집계 중' : '통계 엑셀 파일 업로드'}
                            </h2>
                            <p className="text-slate-600 text-xs leading-relaxed max-w-2xl">
                                분석할 엑셀 파일을 이곳에 끌어놓거나 오른쪽에서 선택하세요. 개별상담내역, 자원조정내역, 일반상담(접수상담대장), ISP수립정보와 선택 항목인 등퇴록대장(성인·아동청소년·기타 통합본, 퇴록자 제외용)을 함께 올릴 수 있습니다. 양식 변경 전후 파일을 함께 올려도 중복 상담은 1회만 집계하며, 팀 구분은 아래 직원 명단을 기준으로 적용합니다.
                            </p>
                        </div>

                        <div className="flex flex-wrap gap-2">
                            {['개별상담내역', '자원조정내역', '일반상담', 'ISP수립정보', '등퇴록대장'].map((tag, i) => (
                                <span key={i} className="px-2 py-1 bg-slate-100 text-slate-600 text-[11px] font-medium rounded border border-slate-200">
                                    {tag}
                                </span>
                            ))}
                        </div>

                        <div className="flex items-start gap-2 rounded border border-slate-200 border-l-4 border-l-amber-500 bg-slate-50 px-3 py-2 text-amber-900">
                            <AlertTriangle size={14} className="shrink-0 mt-1" />
                            <p className="text-xs leading-relaxed font-medium">
                                모든 파일은 <span className="font-bold">Excel 통합 문서(*.xlsx)</span> 형식으로 저장한 뒤 업로드해 주세요. 한셀·CSV 등 다른 형식은 집계 오류가 발생할 수 있습니다.
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 pt-1">
                            <button
                                type="button"
                                onClick={downloadSampleExcelFiles}
                                className="inline-flex items-center gap-2 px-3 py-2 bg-white border border-slate-300 text-slate-700 text-xs font-semibold rounded hover:bg-slate-50 transition-colors"
                            >
                                <Download size={14} />
                                <span>샘플 양식 다운로드</span>
                            </button>
                            <span className="text-xs text-slate-500">처음 사용할 때 샘플 파일 6종으로 열 구성을 확인할 수 있습니다.</span>
                        </div>
                    </div>

                    <div className="shrink-0">
                        <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            accept=".xlsx, .xls"
                            onChange={handleFileChange}
                            className="hidden"
                            disabled={isLoading}
                        />
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={isLoading}
                            className={`flex flex-col items-center justify-center w-40 h-36 rounded-lg border transition-colors ${
                                isLoading
                                    ? 'bg-slate-100 border-slate-200 cursor-not-allowed text-slate-400'
                                    : 'bg-teal-700 border-teal-700 hover:bg-teal-800 text-white'
                            }`}
                        >
                            {isLoading ? (
                                <>
                                    <Loader2 size={24} className="animate-spin mb-2" />
                                    <span className="text-xs font-semibold">분석 중</span>
                                </>
                            ) : (
                                <>
                                    <FileSpreadsheet size={28} className="mb-2" />
                                    <span className="text-sm font-bold">파일 선택</span>
                                    <span className="text-[11px] opacity-85 mt-1">또는 끌어놓기</span>
                                </>
                            )}
                        </button>
                    </div>
                </div>

                <div
                    data-mhis-stats-panel="true"
                    className="border-t border-slate-200 pt-4 space-y-3"
                >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-slate-900">
                                MHIS 통계 5종 자동 수집
                            </span>
                            <span
                                data-mhis-login-badge="true"
                                data-mhis-logged-in={isMhisLoggedIn ? 'true' : 'false'}
                                className={`inline-flex items-center gap-2 px-2 py-1 rounded border text-[11px] font-semibold ${
                                    isMhisLoggedIn
                                        ? 'bg-teal-50 text-teal-800 border-teal-200'
                                        : 'bg-amber-50 text-amber-800 border-amber-200'
                                }`}
                            >
                                <span
                                    className={`w-2 h-2 rounded ${
                                        isMhisLoggedIn ? 'bg-teal-700' : 'bg-amber-500'
                                    }`}
                                />
                                <span>
                                    {isMhisLoggedIn
                                        ? 'MHIS 로그인 확인됨'
                                        : agentState === 'LOGGED_OUT'
                                          ? 'MHIS 로그인 필요'
                                          : 'MHIS 미로그인 · 수집 프로그램 대기'}
                                </span>
                            </span>
                            <span className="text-xs text-slate-500">
                                선택한 기간의 통계 5종을 PC 수집 프로그램으로 가져옵니다.
                            </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {isAdmin && (
                                <button
                                    type="button"
                                    data-mhis-collector-download-btn="true"
                                    onClick={handleDownloadCollector}
                                    disabled={isDownloadingCollector}
                                    className="inline-flex items-center gap-2 px-3 py-2 rounded border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors disabled:opacity-60"
                                >
                                    {isDownloadingCollector ? (
                                        <Loader2 size={14} className="animate-spin" />
                                    ) : (
                                        <Download size={14} />
                                    )}
                                    <span>수집 프로그램 다운로드</span>
                                </button>
                            )}

                            <div className="inline-flex items-center gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600">
                                <Calendar size={13} className="shrink-0" />
                                <label className="sr-only" htmlFor="mhis-stats-start-date">
                                    기간 시작일
                                </label>
                                <input
                                    id="mhis-stats-start-date"
                                    data-mhis-start-date="true"
                                    type="date"
                                    value={period.startDate}
                                    disabled={isJobActive || isSubmittingJob || isLoading}
                                    onChange={(e) =>
                                        setPeriod((prev) => ({ ...prev, startDate: e.target.value }))
                                    }
                                    className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none disabled:opacity-60 tabular-nums"
                                />
                                <span className="text-xs text-slate-400 font-semibold">~</span>
                                <label className="sr-only" htmlFor="mhis-stats-end-date">
                                    기간 종료일
                                </label>
                                <input
                                    id="mhis-stats-end-date"
                                    data-mhis-end-date="true"
                                    type="date"
                                    value={period.endDate}
                                    disabled={isJobActive || isSubmittingJob || isLoading}
                                    onChange={(e) =>
                                        setPeriod((prev) => ({ ...prev, endDate: e.target.value }))
                                    }
                                    className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none disabled:opacity-60 tabular-nums"
                                />
                            </div>

                            <button
                                type="button"
                                data-mhis-import-btn="true"
                                data-mhis-logged-in={isMhisLoggedIn ? 'true' : 'false'}
                                onClick={handleStartMhisImport}
                                disabled={isImportDisabled}
                                title={
                                    !isMhisLoggedIn
                                        ? '사무실 PC에서 MHIS에 로그인되어 있어야 합니다'
                                        : undefined
                                }
                                className={`inline-flex items-center gap-2 px-4 py-2 rounded text-xs font-semibold transition-colors ${
                                    isImportDisabled
                                        ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                                        : 'bg-teal-700 text-white hover:bg-teal-800'
                                }`}
                            >
                                {isSubmittingJob || isJobActive ? (
                                    <Loader2 size={14} className="animate-spin" />
                                ) : (
                                    <RefreshCw size={14} />
                                )}
                                <span>MHIS에서 가져오기</span>
                            </button>

                            {isJobActive && (
                                <button
                                    type="button"
                                    data-mhis-cancel-btn="true"
                                    onClick={handleCancelMhisImport}
                                    disabled={isCancellingJob}
                                    className="inline-flex items-center gap-1 px-3 py-2 rounded border border-rose-200 bg-white text-rose-700 text-xs font-semibold hover:bg-rose-50 transition-colors disabled:opacity-50"
                                >
                                    <XCircle size={14} />
                                    <span>취소</span>
                                </button>
                            )}
                        </div>
                    </div>

                    {(isSubmittingJob || isJobActive) && (
                        <div
                            role="alert"
                            data-mhis-hands-off-notice="true"
                            className="flex items-center gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900"
                        >
                            <AlertTriangle size={14} className="shrink-0" />
                            <span>
                                MHIS 창이 앞으로 올라옵니다. 끝날 때까지 마우스·키보드를 건드리지 마세요.
                            </span>
                        </div>
                    )}

                    <div
                        data-mhis-login-notice="true"
                        className={`flex items-center gap-2 rounded border px-3 py-2 text-xs font-medium ${
                            isMhisLoggedIn
                                ? 'border-slate-200 bg-slate-50 text-slate-700'
                                : 'border-amber-200 bg-amber-50 text-amber-900'
                        }`}
                    >
                        <AlertTriangle size={14} className="shrink-0" />
                        <span>
                            사무실 PC에서 MHIS에 로그인되어 있어야 합니다.
                            {!isMhisLoggedIn &&
                                ' 수집 프로그램에서 MHIS 로그인 상태가 확인되면 가져오기 단추가 활성화됩니다.'}
                        </span>
                    </div>

                    {mhisError && (
                        <div
                            data-mhis-error="true"
                            className="flex items-center gap-2 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                        >
                            <AlertCircle size={14} className="shrink-0" />
                            <span>{mhisError}</span>
                        </div>
                    )}

                    {statsJob && (
                        <div
                            data-mhis-job-box={statsJob.queueId}
                            className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span
                                        data-mhis-job-status={statsJob.status}
                                        className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-xs font-semibold ${
                                            JOB_BADGE_STYLES[statsJob.status] ||
                                            'bg-slate-100 text-slate-700 border-slate-200'
                                        }`}
                                    >
                                        {(statsJob.status === 'QUEUED' ||
                                            statsJob.status === 'IN_PROGRESS') && (
                                            <Loader2 size={12} className="animate-spin" />
                                        )}
                                        {statsJob.status === 'COMPLETED' && <CheckCircle2 size={12} />}
                                        <span>상태: {statsJob.statusLabel}</span>
                                    </span>
                                    <span className="text-xs font-semibold text-slate-700 tabular-nums">
                                        기간: {statsJob.startDate} ~ {statsJob.endDate}
                                    </span>
                                    <span className="text-xs text-slate-500 tabular-nums">
                                        성공 {statsJob.summary.successCount}/{statsJob.summary.totalSlots}
                                        {statsJob.summary.noDataCount > 0
                                            ? ` · 데이터 없음 ${statsJob.summary.noDataCount}`
                                            : ''}
                                        {statsJob.summary.failedCount > 0
                                            ? ` · 실패 ${statsJob.summary.failedCount}`
                                            : ''}
                                    </span>
                                </div>

                                {(statsJob.status === 'PARTIAL_COMPLETED' ||
                                    statsJob.status === 'COMPLETED') &&
                                    statsJob.summary.successCount > 0 && (
                                        <button
                                            type="button"
                                            data-mhis-apply-files-btn="true"
                                            disabled={isLoading || isLoadingFilesToParser}
                                            onClick={() => void applySucceededFilesToAnalysis(statsJob)}
                                            className="inline-flex items-center gap-2 px-3 py-1 rounded bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 transition-colors disabled:opacity-50"
                                        >
                                            {isLoadingFilesToParser ? (
                                                <Loader2 size={12} className="animate-spin" />
                                            ) : (
                                                <Play size={12} />
                                            )}
                                            <span>
                                                {statsJob.status === 'PARTIAL_COMPLETED'
                                                    ? `성공한 파일(${statsJob.summary.successCount}종)로 분석하기`
                                                    : '가져온 파일 다시 분석하기'}
                                            </span>
                                        </button>
                                    )}
                            </div>

                            {statsJob.failureReason && (
                                <div className="text-xs font-semibold text-rose-700">
                                    실패 사유: {statsJob.failureReason}
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                                {statsJob.files.map((slotItem) => (
                                    <div
                                        key={slotItem.slot}
                                        data-mhis-slot={slotItem.slot}
                                        data-mhis-slot-status={slotItem.status}
                                        className="rounded border border-slate-200 bg-white p-3 space-y-1"
                                    >
                                        <div className="flex items-center justify-between gap-1">
                                            <span className="text-xs font-semibold text-slate-800 truncate">
                                                {slotItem.slot}
                                            </span>
                                            <span
                                                className={`shrink-0 px-2 py-1 rounded border text-[11px] font-semibold ${
                                                    SLOT_BADGE_STYLES[slotItem.status] ||
                                                    SLOT_BADGE_STYLES.PENDING
                                                }`}
                                            >
                                                {slotItem.statusLabel}
                                            </span>
                                        </div>

                                        {slotItem.status === 'SUCCESS' && (
                                            <div className="text-[11px] text-slate-500 truncate tabular-nums">
                                                {slotItem.fileName} ({formatBytes(slotItem.sizeBytes)})
                                            </div>
                                        )}

                                        {slotItem.status === 'FAILED' && slotItem.failureReason && (
                                            <div className="text-[11px] text-rose-600 font-semibold break-words">
                                                {slotItem.failureReason}
                                            </div>
                                        )}

                                        {slotItem.status === 'NO_DATA' && (
                                            <div className="text-[11px] text-amber-700">
                                                해당 기간 조회 결과 없음
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default FileUploadArea;
