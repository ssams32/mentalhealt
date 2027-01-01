import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Referral, User } from '../../types';
import { clearOcroBrowserStorage, registerStandaloneOcroTab } from '../../utils/sessionCleanup';

export const OCRO_FEEDBACK_PRIVACY_NOTICE = '상담기록 내용은 적지 마세요';

export interface OcroPrefillContext {
    maskedName: string;
    age: number | null;
    gender: string;
    referralSource: string;
    consultMethod: string;
    scaleSummary: string;
    modeHint?: 'AUTO' | 'TYPE_1' | 'TYPE_2' | 'TYPE_3' | 'TYPE_4' | 'TYPE_INDIVIDUAL';
}

function stripPiiDigits(raw: unknown, maxLen = 40): string {
    return String(raw ?? '')
        .replace(/\d{6}-?[1-4]\d{6}/g, '')
        .replace(/0\d{1,2}-\d{3,4}-\d{4}/g, '')
        .replace(/01[016789]\d{7,8}/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

export function maskClientNameForOcro(rawName: unknown): string {
    const cleaned = stripPiiDigits(rawName, 16)
        .replace(/\([^)]*\)/g, '')
        .trim();
    if (!cleaned) return '';
    if (/[○◯*xX_]/.test(cleaned)) return cleaned.slice(0, 10);
    const korMatch = cleaned.match(/^[가-힣]/);
    if (korMatch) return `${korMatch[0]}○○`;
    return `${cleaned[0]}○○`;
}

export function buildOcroPrefillFromReferral(referral: Partial<Referral> | null | undefined): OcroPrefillContext | null {
    if (!referral || typeof referral !== 'object') return null;

    const maskedName = maskClientNameForOcro(referral.name);
    const rawAge = Number(referral.age);
    const age = Number.isFinite(rawAge) && rawAge >= 1 && rawAge <= 120 ? Math.round(rawAge) : null;

    const g = String(referral.gender || '').trim();
    const gender = g === '남성' || g === '남' ? '남' : g === '여성' || g === '여' ? '여' : '';

    const sourceParts = [
        stripPiiDigits(referral.referralPath, 24),
        stripPiiDigits(referral.requestAgency || referral.agency, 24),
    ].filter(Boolean);
    const uniqueSourceParts = Array.from(new Set(sourceParts));
    const referralSource = uniqueSourceParts.join(' · ').slice(0, 40);

    const consultMethod = referral.phoneRequest
        ? '전화상담'
        : referral.writtenRequest
          ? '내소(대면)'
          : '';

    const scaleBits: string[] = [];
    if (referral.criLevel && /^[a-e]$/i.test(String(referral.criLevel))) {
        scaleBits.push(`CRI ${String(referral.criLevel).toUpperCase()}등급`);
    }
    if (referral.suicideRiskLevel && referral.suicideRiskLevel !== '미평가') {
        scaleBits.push(`자살위험도 ${stripPiiDigits(referral.suicideRiskLevel, 10)}`);
    }
    const scaleSummary = scaleBits.join(' · ').slice(0, 48);

    const modeHint: OcroPrefillContext['modeHint'] =
        referral.registrationStatus === '등록' ? 'TYPE_INDIVIDUAL' : 'AUTO';

    return {
        maskedName,
        age,
        gender,
        referralSource,
        consultMethod,
        scaleSummary,
        modeHint,
    };
}

export function buildOcroSessionKey(userIdentity: string, sessionEpoch: number): string {
    return `${userIdentity || 'anonymous'}-${sessionEpoch}`;
}

export function buildOcroIframeSrc(sessionKey: string): string {
    return `/ocro/?session=${encodeURIComponent(sessionKey)}&frame=1`;
}

export function buildOcroStandaloneHref(sessionKey: string): string {
    return `/ocro/?standalone=1&session=${encodeURIComponent(sessionKey)}`;
}

export function teardownOcroIframe(iframeEl: HTMLIFrameElement | null): void {
    clearOcroBrowserStorage();
    if (!iframeEl) return;
    try {
        iframeEl.contentWindow?.location?.replace('about:blank');
    } catch {}
    try {
        iframeEl.src = 'about:blank';
    } catch {}
}

export interface OcroOrganizerWorkspaceProps {
    currentUser: User;
    active: boolean;
    visited: boolean;
    sessionEpoch: number;
    feedbackConfigured: boolean;
    onSubmitFeedback: (message: string) => Promise<void>;
    showToast?: (message: string) => void;
    prefillContext?: OcroPrefillContext | null;
    prefillSeq?: number;
    onOpenStickyNote?: () => void;
    onTogglePinLock?: () => void;
    isPinLocked?: boolean;
    onIframeWindowChange?: (win: Window | null) => void;
    onOcroInboundMessage?: (data: any) => void;
}

async function writeTextToParentClipboard(text: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {}
    }
    if (typeof document !== 'undefined' && document.body && typeof document.createElement === 'function') {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', 'true');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
            document.body.removeChild(ta);
            if (ok) return true;
        } catch {}
    }
    return false;
}

const OcroOrganizerWorkspace: React.FC<OcroOrganizerWorkspaceProps> = ({
    currentUser,
    active,
    visited,
    sessionEpoch,
    feedbackConfigured,
    onSubmitFeedback,
    showToast,
    prefillContext = null,
    prefillSeq = 0,
    onOpenStickyNote,
    onTogglePinLock,
    isPinLocked = false,
    onIframeWindowChange,
    onOcroInboundMessage,
}) => {
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const [iframeReady, setIframeReady] = useState(false);
    const [feedbackText, setFeedbackText] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [feedbackResult, setFeedbackResult] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

    const userIdentity = String(currentUser.id || currentUser.username || '');
    const sessionKey = useMemo(() => buildOcroSessionKey(userIdentity, sessionEpoch), [userIdentity, sessionEpoch]);
    const iframeSrc = useMemo(() => buildOcroIframeSrc(sessionKey), [sessionKey]);
    const standaloneHref = useMemo(() => buildOcroStandaloneHref(sessionKey), [sessionKey]);

    const postPrefillToIframe = useCallback((ctx: OcroPrefillContext | null | undefined) => {
        if (!ctx) return;
        const win = iframeRef.current?.contentWindow;
        if (!win || typeof win.postMessage !== 'function') return;
        try {
            win.postMessage(
                {
                    type: 'OCRO_PREFILL_CONTEXT',
                    payload: ctx,
                },
                '*',
            );
        } catch {}
    }, []);

    useEffect(() => {
        setFeedbackText('');
        setFeedbackResult(null);
        setIsSending(false);
        setIframeReady(false);
        onIframeWindowChange?.(null);
        const mountedIframe = iframeRef.current;
        return () => {
            onIframeWindowChange?.(null);
            teardownOcroIframe(mountedIframe);
        };
    }, [sessionKey, onIframeWindowChange]);

    useEffect(() => {
        if (!iframeReady || !prefillContext) return;
        postPrefillToIframe(prefillContext);
    }, [iframeReady, prefillContext, prefillSeq, postPrefillToIframe]);

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        const handleMessage = (ev: MessageEvent) => {
            const frameWin = iframeRef.current?.contentWindow;
            if (!frameWin || ev.source !== frameWin) return;
            const data = ev.data;
            if (!data || typeof data !== 'object') return;
            if (data.type === 'OCRO_COPY_REQUEST') {
                const text = String(data.payload?.text ?? '');
                const requestId = data.requestId;
                void writeTextToParentClipboard(text).then((ok) => {
                    try {
                        frameWin.postMessage({ type: 'OCRO_COPY_ACK', requestId, ok }, '*');
                    } catch {}
                    if (ok) {
                        showToast?.('클립보드에 복사되었습니다.');
                    }
                });
                return;
            }
            if (typeof data.type === 'string' && data.type.startsWith('OCRO_')) {
                onOcroInboundMessage?.(data);
            }
        };
        window.addEventListener('message', handleMessage);
        return () => {
            window.removeEventListener('message', handleMessage);
        };
    }, [showToast, onOcroInboundMessage]);

    if (!visited) {
        return null;
    }

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = feedbackText.trim();
        if (!feedbackConfigured || isSending || !trimmed) {
            return;
        }
        setIsSending(true);
        setFeedbackResult(null);
        try {
            await onSubmitFeedback(trimmed);
            setFeedbackText('');
            const okText = '의견을 보냈습니다. 소중한 의견 감사합니다.';
            setFeedbackResult({ tone: 'ok', text: okText });
            showToast?.(okText);
        } catch (err: any) {
            const errText = err?.message || '의견 전송에 실패했습니다. 잠시 후 다시 시도해 주세요.';
            setFeedbackResult({ tone: 'err', text: errText });
            showToast?.(errText);
        } finally {
            setIsSending(false);
        }
    };

    const unconfiguredGuide =
        currentUser.role === 'admin'
            ? '수집 주소가 설정되지 않아 보내기가 비활성화되어 있습니다. 관리자 페이지 > 기관 설정에서 수집 주소를 입력해 주세요.'
            : '수집 주소가 설정되지 않아 보내기가 비활성화되어 있습니다. 관리자에게 기관 설정 등록을 요청해 주세요.';

    const canSubmit = feedbackConfigured && !isSending && feedbackText.trim().length > 0;

    return (
        <div
            data-testid="ocro-organizer-workspace"
            data-active={active ? 'true' : 'false'}
            aria-hidden={!active}
            className={active ? 'w-full h-full flex flex-col flex-1 min-h-0' : 'block no-print'}
            style={
                active
                    ? undefined
                    : {
                          position: 'fixed',
                          bottom: 0,
                          right: 0,
                          width: '4px',
                          height: '4px',
                          opacity: 0.02,
                          pointerEvents: 'none',
                          overflow: 'hidden',
                          zIndex: 10,
                      }
            }
        >
            <div
                className={
                    active
                        ? 'no-print flex-none px-4 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs'
                        : 'hidden no-print'
                }
            >
                <span className="font-bold text-slate-700">접수상담 정리기 (브라우저 내 오프라인 처리)</span>
                <div className="flex items-center gap-2 shrink-0">
                    {onOpenStickyNote && (
                        <button
                            type="button"
                            data-testid="workspace-ocro-sticky-btn"
                            onClick={onOpenStickyNote}
                            className="px-2.5 py-1 rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 font-extrabold transition"
                        >
                            📌 스티커 메모
                        </button>
                    )}
                    {onTogglePinLock && (
                        <button
                            type="button"
                            data-testid="workspace-ocro-lock-btn"
                            onClick={onTogglePinLock}
                            className={`px-2.5 py-1 rounded-md border font-extrabold transition ${
                                isPinLocked
                                    ? 'border-teal-700 bg-teal-700 text-white'
                                    : 'border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-900'
                            }`}
                            title="상담 메모 보안 잠금 (단축키: Alt+L)"
                        >
                            {isPinLocked ? '🔒 잠김' : '🔒 잠금 (Alt+L)'}
                        </button>
                    )}
                    <a
                        href={standaloneHref}
                        target="_blank"
                        data-testid="ocro-open-standalone-tab"
                        onClick={(e) => {
                            if (typeof window !== 'undefined' && typeof window.open === 'function') {
                                e.preventDefault();
                                const opened = window.open(standaloneHref, '_blank');
                                registerStandaloneOcroTab(opened);
                            }
                        }}
                        className="font-bold text-indigo-600 hover:text-indigo-800 underline underline-offset-2"
                    >
                        새 탭에서 열기 ↗
                    </a>
                </div>
            </div>

            <form
                onSubmit={handleSubmit}
                data-testid="ocro-feedback-form"
                className={
                    active
                        ? 'no-print flex-none px-4 py-2 bg-white border-b border-slate-200 flex flex-col gap-1.5'
                        : 'hidden no-print'
                }
            >
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <label
                        htmlFor="ocro-feedback-input"
                        className="text-xs font-extrabold text-slate-700 shrink-0 flex items-center gap-1.5"
                    >
                        <span>의견 보내기</span>
                        <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-bold">
                            {OCRO_FEEDBACK_PRIVACY_NOTICE}
                        </span>
                    </label>
                    <div className="flex-1 flex items-center gap-2 min-w-0">
                        <input
                            id="ocro-feedback-input"
                            data-testid="ocro-feedback-input"
                            type="text"
                            value={feedbackText}
                            onChange={(e) => {
                                setFeedbackText(e.target.value);
                                if (feedbackResult) setFeedbackResult(null);
                            }}
                            maxLength={2000}
                            placeholder="정리기 개선 의견을 입력해 주세요 (상담기록 내용은 적지 마세요)"
                            aria-label="접수상담 정리기 의견 입력"
                            className="flex-1 min-w-0 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                        />
                        <button
                            type="submit"
                            data-testid="ocro-feedback-submit"
                            disabled={!canSubmit}
                            className="shrink-0 px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-indigo-600 text-white hover:bg-indigo-700 transition disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed"
                        >
                            {isSending ? '전송 중...' : '보내기'}
                        </button>
                    </div>
                </div>

                {!feedbackConfigured && (
                    <p
                        data-testid="ocro-feedback-unconfigured-notice"
                        className="text-[11px] font-bold text-amber-700"
                    >
                        {unconfiguredGuide}
                    </p>
                )}

                {feedbackResult && (
                    <p
                        data-testid="ocro-feedback-result"
                        role="status"
                        className={`text-[11px] font-bold ${feedbackResult.tone === 'ok' ? 'text-emerald-700' : 'text-rose-600'}`}
                    >
                        {feedbackResult.text}
                    </p>
                )}
            </form>

            <iframe
                key={sessionKey}
                ref={iframeRef}
                src={iframeSrc}
                title="접수상담 정리기"
                data-testid="ocro-organizer-iframe"
                className={active ? 'w-full h-full border-0 flex-1' : 'border-0 block'}
                style={active ? undefined : { width: '4px', height: '4px' }}
                allow="clipboard-write"
                sandbox="allow-scripts"
                onLoad={() => {
                    setIframeReady(true);
                    onIframeWindowChange?.(iframeRef.current?.contentWindow ?? null);
                    if (prefillContext) {
                        postPrefillToIframe(prefillContext);
                    }
                }}
            />
        </div>
    );
};

export default OcroOrganizerWorkspace;
