import React, { useEffect, useRef, useState } from 'react';
import { User } from '../../types';
import { clearOcroBrowserStorage } from '../../utils/sessionCleanup';

export const OCRO_FEEDBACK_PRIVACY_NOTICE = '상담기록 내용은 적지 마세요';

export function buildOcroSessionKey(userIdentity: string, sessionEpoch: number): string {
    return `${userIdentity || 'anonymous'}-${sessionEpoch}`;
}

export function buildOcroIframeSrc(sessionKey: string): string {
    return `/ocro/?session=${encodeURIComponent(sessionKey)}`;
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
}

const OcroOrganizerWorkspace: React.FC<OcroOrganizerWorkspaceProps> = ({
    currentUser,
    active,
    visited,
    sessionEpoch,
    feedbackConfigured,
    onSubmitFeedback,
    showToast,
}) => {
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const [feedbackText, setFeedbackText] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [feedbackResult, setFeedbackResult] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

    const userIdentity = String(currentUser.id || currentUser.username || '');
    const sessionKey = buildOcroSessionKey(userIdentity, sessionEpoch);
    const iframeSrc = buildOcroIframeSrc(sessionKey);

    useEffect(() => {
        setFeedbackText('');
        setFeedbackResult(null);
        setIsSending(false);
        const mountedIframe = iframeRef.current;
        return () => {
            teardownOcroIframe(mountedIframe);
        };
    }, [sessionKey]);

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
            hidden={!active}
            data-testid="ocro-organizer-workspace"
            className={active ? 'w-full h-full flex flex-col flex-1 min-h-0' : 'hidden'}
        >
            <div className="flex-none px-4 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-700">접수상담 정리기 (브라우저 내 오프라인 처리)</span>
                <a
                    href="/ocro/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-indigo-600 hover:text-indigo-800 underline underline-offset-2 shrink-0"
                >
                    새 탭에서 열기 ↗
                </a>
            </div>

            <form
                onSubmit={handleSubmit}
                data-testid="ocro-feedback-form"
                className="flex-none px-4 py-2 bg-white border-b border-slate-200 flex flex-col gap-1.5"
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
                className="w-full h-full border-0 flex-1"
                allow="clipboard-read; clipboard-write"
                sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
            />
        </div>
    );
};

export default OcroOrganizerWorkspace;
