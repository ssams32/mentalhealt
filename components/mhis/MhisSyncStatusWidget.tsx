import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, CheckCircle2, Unlock, AlertCircle, ChevronDown } from 'lucide-react';
import { mhisTransferApi } from '../../services/mhisTransferApi';
import type {
    AgentReportedState,
    LedgerType,
    MhisScheduleMode,
    MhisSyncStatusSummary,
} from '../../types/mhisTransfer';
import { isValidHHMM } from '../../utils/mhisTransferUtils';

const STATE_LABEL: Record<AgentReportedState, string> = {
    CONNECTED: '연결됨',
    OFFLINE: '꺼짐',
    LOGGED_OUT: '로그인 풀림',
};

const STATE_STYLE: Record<AgentReportedState, { dot: string; badge: string }> = {
    CONNECTED: {
        dot: 'bg-emerald-500',
        badge: 'border-emerald-200 bg-emerald-50/90 text-emerald-900',
    },
    LOGGED_OUT: {
        dot: 'bg-amber-500',
        badge: 'border-amber-200 bg-amber-50/90 text-amber-900',
    },
    OFFLINE: {
        dot: 'bg-slate-400',
        badge: 'border-slate-200 bg-white text-slate-700',
    },
};

export interface MhisSyncStatusWidgetProps {
    pollIntervalMs?: number;
    refreshTrigger?: number;
    onStatusMutated?: () => void;
}

export const MhisSyncStatusWidget: React.FC<MhisSyncStatusWidgetProps> = ({
    pollIntervalMs = 15_000,
    refreshTrigger = 0,
    onStatusMutated,
}) => {
    const [summary, setSummary] = useState<MhisSyncStatusSummary>({
        effectiveAgentState: 'OFFLINE',
        lastHeartbeatAt: null,
        queuedCount: 0,
        issues: [],
    });
    const [isOpen, setIsOpen] = useState(false);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [retryModes, setRetryModes] = useState<Record<string, MhisScheduleMode>>({});
    const [retryClockTimes, setRetryClockTimes] = useState<Record<string, string>>({});
    const containerRef = useRef<HTMLDivElement>(null);

    const fetchSummary = useCallback(async () => {
        try {
            const data = await mhisTransferApi.getStatusSummary();
            setSummary(data);
        } catch {
            setSummary((prev) => ({ ...prev, effectiveAgentState: 'OFFLINE' }));
        }
    }, []);

    useEffect(() => {
        void fetchSummary();
        const id = window.setInterval(() => void fetchSummary(), pollIntervalMs);
        return () => window.clearInterval(id);
    }, [fetchSummary, pollIntervalMs]);

    useEffect(() => {
        if (refreshTrigger > 0) {
            void fetchSummary();
        }
    }, [refreshTrigger, fetchSummary]);

    useEffect(() => {
        if (!isOpen) return;
        const handleOutside = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleOutside);
        return () => document.removeEventListener('mousedown', handleOutside);
    }, [isOpen]);

    const onRetry = async (ledgerType: LedgerType, rowId: string) => {
        const key = `${ledgerType}:${rowId}`;
        const mode = retryModes[key] ?? 'IMMEDIATE';
        const clockTime = retryClockTimes[key] ?? '';

        if (mode === 'AT_TIME' && !isValidHHMM(clockTime)) {
            setActionError('정해진 시간 재시도는 HH:MM 형식의 시각을 입력해야 합니다.');
            return;
        }

        setBusyKey(key);
        setActionError(null);
        try {
            await mhisTransferApi.retryFailed(
                ledgerType,
                rowId,
                mode,
                mode === 'AT_TIME' ? clockTime : undefined,
            );
            await fetchSummary();
            onStatusMutated?.();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : '수동 재시도에 실패했습니다.');
        } finally {
            setBusyKey(null);
        }
    };

    const onResolve = async (
        ledgerType: LedgerType,
        rowId: string,
        decision: 'CONFIRM_SAVED' | 'UNLOCK_UNSAVED',
    ) => {
        const key = `${ledgerType}:${rowId}`;
        setBusyKey(key);
        setActionError(null);
        try {
            await mhisTransferApi.resolveUncertain(ledgerType, rowId, decision);
            await fetchSummary();
            onStatusMutated?.();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : '상태 확정 처리에 실패했습니다.');
        } finally {
            setBusyKey(null);
        }
    };

    const style = STATE_STYLE[summary.effectiveAgentState] ?? STATE_STYLE.OFFLINE;

    return (
        <div ref={containerRef} className="relative inline-block text-left">
            <button
                type="button"
                onClick={() => setIsOpen((v) => !v)}
                aria-expanded={isOpen}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs font-bold shadow-sm transition-colors ${style.badge}`}
            >
                <span className={`w-2 h-2 rounded-full shrink-0 ${style.dot}`} />
                <span>MHIS {STATE_LABEL[summary.effectiveAgentState]}</span>
                <span className="text-slate-300">|</span>
                <span className="tabular-nums">대기 {summary.queuedCount}건</span>
                {summary.issues.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black tabular-nums">
                        조치필요 {summary.issues.length}건
                    </span>
                )}
                <ChevronDown size={13} className="opacity-70" />
            </button>

            {isOpen && (
                <section
                    aria-label="MHIS 실패 및 확인 필요 목록"
                    className="absolute right-0 mt-2 w-[360px] max-w-[calc(100vw-24px)] bg-white rounded-2xl border border-slate-200 shadow-2xl z-50 overflow-hidden"
                >
                    <div className="px-4 py-3 bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-between">
                        <div>
                            <h3 className="text-xs font-black text-slate-900">
                                MHIS 동기화 상태 · 조치 필요 건
                            </h3>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                                상태: {STATE_LABEL[summary.effectiveAgentState]} · 대기열{' '}
                                <span className="tabular-nums font-bold">{summary.queuedCount}</span>건
                            </p>
                        </div>
                    </div>

                    {actionError && (
                        <div
                            role="alert"
                            className="mx-3 mt-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-bold flex items-center gap-1.5"
                        >
                            <AlertCircle size={13} className="shrink-0" />
                            <span>{actionError}</span>
                        </div>
                    )}

                    <div className="max-h-[340px] overflow-y-auto p-3 custom-scrollbar">
                        {summary.issues.length === 0 ? (
                            <p className="text-xs text-slate-500 py-6 text-center font-medium">
                                실패하거나 확인이 필요한 건이 없습니다.
                            </p>
                        ) : (
                            <ul className="space-y-2.5">
                                {summary.issues.map((item) => {
                                    const key = `${item.ledgerType}:${item.rowId}`;
                                    const disabled = busyKey === key;
                                    const selectedMode = retryModes[key] ?? 'IMMEDIATE';
                                    return (
                                        <li
                                            key={key}
                                            className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <strong className="text-xs font-black text-slate-900">
                                                    {item.clientName}
                                                </strong>
                                                <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                                                    {item.counselingDate} {item.counselingTime}
                                                </span>
                                            </div>

                                            <div className="text-[11px] font-bold">
                                                {item.status === 'FAILED_BEFORE_SAVE' ? (
                                                    <span className="text-rose-700">
                                                        상태: 저장 전 실패 (수동 재시도 가능)
                                                    </span>
                                                ) : (
                                                    <span className="text-amber-800">
                                                        상태: 성공 불확실 (MHIS 화면 육안 확인 필요)
                                                    </span>
                                                )}
                                            </div>

                                            <div className="text-[11px] text-slate-600">
                                                사유: {item.failureReason ?? '-'}
                                            </div>

                                            {item.status === 'FAILED_BEFORE_SAVE' && (
                                                <div className="pt-1 space-y-1.5">
                                                    <div className="flex items-center gap-1.5">
                                                        <select
                                                            aria-label={`${item.clientName} 재시도 실행 방식`}
                                                            value={selectedMode}
                                                            onChange={(e) =>
                                                                setRetryModes((prev) => ({
                                                                    ...prev,
                                                                    [key]: e.target
                                                                        .value as MhisScheduleMode,
                                                                }))
                                                            }
                                                            className="flex-1 px-2 py-1 bg-white border border-slate-200 rounded-lg text-[11px] font-semibold text-slate-800"
                                                        >
                                                            <option value="IMMEDIATE">바로 실행</option>
                                                            <option value="AFTER_10_MIN">
                                                                10분 뒤 실행
                                                            </option>
                                                            <option value="AT_TIME">
                                                                정해진 시간 실행
                                                            </option>
                                                        </select>
                                                        {selectedMode === 'AT_TIME' && (
                                                            <input
                                                                type="text"
                                                                placeholder="HH:MM"
                                                                value={retryClockTimes[key] ?? ''}
                                                                onChange={(e) =>
                                                                    setRetryClockTimes((prev) => ({
                                                                        ...prev,
                                                                        [key]: e.target.value,
                                                                    }))
                                                                }
                                                                className="w-20 px-2 py-1 bg-white border border-slate-200 rounded-lg text-[11px] font-semibold tabular-nums"
                                                            />
                                                        )}
                                                        <button
                                                            type="button"
                                                            disabled={disabled}
                                                            onClick={() =>
                                                                onRetry(item.ledgerType, item.rowId)
                                                            }
                                                            className="px-2.5 py-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                                                        >
                                                            <RotateCcw size={11} />
                                                            <span>재시도</span>
                                                        </button>
                                                    </div>
                                                </div>
                                            )}

                                            {item.status === 'SAVE_UNCERTAIN_MANUAL_CHECK' && (
                                                <div className="flex items-center gap-2 pt-1">
                                                    <button
                                                        type="button"
                                                        disabled={disabled}
                                                        onClick={() =>
                                                            onResolve(
                                                                item.ledgerType,
                                                                item.rowId,
                                                                'CONFIRM_SAVED',
                                                            )
                                                        }
                                                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                                                    >
                                                        <CheckCircle2 size={11} />
                                                        <span>저장 완료 확정</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={disabled}
                                                        onClick={() =>
                                                            onResolve(
                                                                item.ledgerType,
                                                                item.rowId,
                                                                'UNLOCK_UNSAVED',
                                                            )
                                                        }
                                                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-white border border-amber-400 text-amber-900 hover:bg-amber-50 text-[11px] font-bold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                                                    >
                                                        <Unlock size={11} />
                                                        <span>미저장 잠금 해제</span>
                                                    </button>
                                                </div>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                </section>
            )}
        </div>
    );
};

export default MhisSyncStatusWidget;
