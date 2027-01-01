import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { User } from '../../types';

export interface OcroStickyNoteHostHandle {
    openStickyNote: () => Promise<void>;
    toggleCounselingPinLock: () => void;
    handleOcroInboundMessage: (data: any) => void;
    closeAndDestroyAll: (silent?: boolean) => void;
}

export interface OcroStickyNoteHostProps {
    currentUser: User | null;
    getOcroIframeWindow: () => Window | null;
    ensureOcroMounted: () => void;
    onFocusFullOrganizer: () => void;
    showToast: (message: string) => void;
    onUncopiedDraftChange?: (dirty: boolean) => void;
    onPinLockedChange?: (locked: boolean) => void;
}

interface OrganizedStickyResult {
    reportTypeId: string;
    typeBadge: string;
    contentText: string;
    resultText: string;
    contentChars: number;
    resultChars: number;
    contentBytes: number;
    resultBytes: number;
    overLimit: boolean;
    reportStylePolish: boolean;
    compact4000B: boolean;
    compactDensity: 'concise' | 'detailed';
    hasUncopiedDraft: boolean;
}

const CLINICAL_SENSITIVE_PATTERNS: readonly RegExp[] = [
    /자살/,
    /자해/,
    /죽고\s*싶/,
    /환청/,
    /망상/,
    /번개탄/,
    /과량\s*복용|과다\s*복용/,
    /응급\s*입원|보호\s*입원|행정\s*입원/,
    /제\s*(?:43|44|50|64)\s*조/,
    /\bPHQ-?9\b/i,
    /\bGAD-?7\b/i,
    /\bAUDIT(?:-?[KC])?\b/i,
    /\bEPDS\b/i,
    /\bC-?SSRS\b/i,
    /(?:^|\n)\s*내담자\s*[:：]/,
    /임의\s*단약|금단\s*증상/,
];

export function hasClinicalSensitiveTermInGeneralMemo(text: string): boolean {
    const src = String(text || '');
    if (!src.trim()) return false;
    return CLINICAL_SENSITIVE_PATTERNS.some((re) => re.test(src));
}

function escapeStickyHtml(raw: unknown): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

async function copyTextInWindow(targetWin: Window | null, text: string): Promise<boolean> {
    const wins = [targetWin, typeof window !== 'undefined' ? window : null].filter(Boolean) as Window[];
    for (const w of wins) {
        try {
            if (w.navigator?.clipboard && typeof w.navigator.clipboard.writeText === 'function') {
                await w.navigator.clipboard.writeText(text);
                return true;
            }
        } catch {}
    }
    for (const w of wins) {
        try {
            const doc = w.document;
            if (!doc?.body) continue;
            const ta = doc.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', 'true');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            doc.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
            doc.body.removeChild(ta);
            if (ok) return true;
        } catch {}
    }
    return false;
}

const POSTIT_CSS = `
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: #FFFDF0;
    color: #292524;
    font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
    overflow: hidden;
  }
  .postit-shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100vh;
    background: linear-gradient(180deg, #FEF9C3 0%, #FFFDF0 28%, #FFFDF0 100%);
    color: #292524;
    position: relative;
  }
  .postit-header {
    height: 32px;
    max-height: 34px;
    background: #FDE68A;
    border-bottom: 1px solid rgba(180, 130, 20, 0.22);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 8px;
    flex-shrink: 0;
    user-select: none;
  }
  .postit-tabs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
  }
  .postit-tab {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.56);
    font-size: 12px;
    font-weight: 700;
    padding: 3px 5px;
    border-radius: 4px;
    cursor: pointer;
    font-family: inherit;
  }
  .postit-tab:hover {
    color: #292524;
  }
  .postit-tab.is-active {
    color: #292524;
    font-weight: 800;
    background: rgba(255, 253, 240, 0.72);
  }
  .postit-tab-sep {
    color: rgba(41, 37, 36, 0.28);
    font-size: 11px;
  }
  .postit-icons {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .postit-icon-btn {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.74);
    width: 24px;
    height: 24px;
    border-radius: 4px;
    font-size: 12.5px;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
  }
  .postit-icon-btn:hover,
  .postit-icon-btn.is-active {
    background: rgba(41, 37, 36, 0.09);
    color: #292524;
  }
  .pin-popover {
    background: #FEF9C3;
    border-bottom: 1px solid #FDE047;
    padding: 7px 9px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex-shrink: 0;
    font-size: 11.5px;
  }
  .pin-popover-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .pin-input {
    flex: 1;
    min-width: 0;
    height: 26px;
    border: 1px solid rgba(161, 98, 7, 0.35);
    border-radius: 4px;
    background: #FFFDF0;
    color: #292524;
    padding: 0 7px;
    font-size: 11.5px;
    font-family: inherit;
    outline: none;
  }
  .pin-select {
    height: 26px;
    border: 1px solid rgba(161, 98, 7, 0.35);
    border-radius: 4px;
    background: #FFFDF0;
    color: #292524;
    font-size: 11px;
    padding: 0 4px;
    outline: none;
  }
  .pin-save-btn {
    height: 26px;
    border: none;
    border-radius: 4px;
    background: #292524;
    color: #FFFDF0;
    font-size: 11px;
    font-weight: 700;
    padding: 0 9px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .pin-msg {
    font-size: 11px;
    color: #B91C1C;
    min-height: 0;
  }
  .postit-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .postit-textarea {
    flex: 1;
    width: 100%;
    min-height: 0;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    color: #292524;
    padding: 11px 12px;
    font-size: 13.5px;
    line-height: 1.6;
    font-family: inherit;
  }
  .postit-textarea::placeholder {
    color: rgba(41, 37, 36, 0.38);
  }
  .leak-subtle-link {
    border: none;
    border-top: 1px dashed rgba(180, 130, 20, 0.3);
    background: #FEF9C3;
    color: #9A3412;
    font-size: 11.5px;
    font-weight: 700;
    padding: 5px 10px;
    text-align: left;
    cursor: pointer;
    flex-shrink: 0;
    font-family: inherit;
  }
  .leak-subtle-link:hover {
    background: #FDE68A;
  }
  .postit-bottom-bar {
    height: 42px;
    padding: 5px 8px;
    background: rgba(253, 230, 138, 0.45);
    border-top: 1px solid rgba(180, 130, 20, 0.18);
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }
  .btn-convert-full {
    width: 100%;
    height: 32px;
    border: none;
    border-radius: 6px;
    background: #292524;
    color: #FEF9C3;
    font-size: 12.5px;
    font-weight: 800;
    cursor: pointer;
    font-family: inherit;
    letter-spacing: -0.01em;
  }
  .btn-convert-full:hover {
    background: #1C1917;
  }
  .btn-convert-full:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .postit-reader {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .reader-sec-title {
    font-size: 11px;
    font-weight: 800;
    color: #78350F;
    margin-bottom: 3px;
  }
  .reader-pre {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: inherit;
    font-size: 12.5px;
    line-height: 1.55;
    color: #292524;
  }
  .reader-divider {
    border: none;
    border-top: 1px dashed rgba(180, 130, 20, 0.32);
    margin: 0;
  }
  .btn-back-raw {
    height: 32px;
    border: 1px solid rgba(41, 37, 36, 0.24);
    border-radius: 6px;
    background: rgba(255, 253, 240, 0.85);
    color: #292524;
    font-size: 11.5px;
    font-weight: 700;
    padding: 0 8px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
  }
  .btn-back-raw:hover {
    background: #FEF9C3;
  }
  .back-copy-group {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .btn-copy-clean {
    height: 32px;
    border: none;
    border-radius: 6px;
    background: #292524;
    color: #FFFDF0;
    font-size: 11.5px;
    font-weight: 800;
    padding: 0 9px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
  }
  .btn-copy-clean:hover {
    background: #1C1917;
  }
  .btn-copy-clean.is-copied {
    background: #15803D;
    color: #FFFFFF;
  }
  .lock-center {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 16px;
    gap: 10px;
    text-align: center;
    position: relative;
  }
  .lock-dots {
    font-size: 20px;
    letter-spacing: 8px;
    color: #292524;
    font-weight: 800;
    user-select: none;
    cursor: text;
    padding: 6px 10px;
  }
  .lock-hidden-input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    border: none;
    padding: 0;
    pointer-events: none;
  }
  .lock-err {
    font-size: 11px;
    color: #B91C1C;
    min-height: 14px;
  }
  .lock-pw-link {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.68);
    font-size: 11.5px;
    text-decoration: underline;
    cursor: pointer;
    font-family: inherit;
  }
  .lock-pw-link:hover {
    color: #292524;
  }
  .lock-pw-inline {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    max-width: 230px;
  }
`;

const OcroStickyNoteHost = forwardRef<OcroStickyNoteHostHandle, OcroStickyNoteHostProps>(
    (
        {
            currentUser,
            getOcroIframeWindow,
            ensureOcroMounted,
            onFocusFullOrganizer,
            showToast,
            onUncopiedDraftChange,
            onPinLockedChange,
        },
        ref,
    ) => {
        const stickyWinRef = useRef<Window | null>(null);
        const closingForLogoutRef = useRef(false);
        const activeTabRef = useRef<'general' | 'counseling'>('general');
        const subViewRef = useRef<'edit' | 'result'>('edit');

        // [일반] 탭 상태 (본인 계정 자동 저장)
        const generalTextRef = useRef('');
        const generalSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // [상담🔒] 탭 상태 (100% Zero-Storage 클로저 휘발성 · 서버 전송 0 Byte)
        const counselingRawRef = useRef('');
        const organizedResRef = useRef<OrganizedStickyResult | null>(null);
        const isOrganizingRef = useRef(false);
        const autoCompactingPassRef = useRef(false);
        const hasUncopiedDraftRef = useRef(false);
        const copiedButtonFlashRef = useRef<'content' | 'result' | null>(null);
        const copiedFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // [4자리 PIN] 상태 (해시만 계정 연동)
        const hasPinRef = useRef(false);
        const isPinLockedRef = useRef(false);
        const autoLockMinutesRef = useRef<number>(5);
        const pinPopoverOpenRef = useRef(false);
        const lockAfterPinSaveRef = useRef(false);
        const pinPopoverMsgRef = useRef('');
        const pinBufferRef = useRef('');
        const pinErrorRef = useRef('');
        const pinCooldownSecRef = useRef(0);
        const pinCooldownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
        const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
        const showPwRecoveryRef = useRef(false);
        const pendingOrganizeWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // 본체 정리기에서 [비밀번호로 해제] 요청 시 부모 모달
        const [parentRecoveryOpen, setParentRecoveryOpen] = useState(false);
        const [recoveryPassword, setRecoveryPassword] = useState('');
        const [recoveryNewPin, setRecoveryNewPin] = useState('');
        const [recoveryError, setRecoveryError] = useState('');
        const [isRecovering, setIsRecovering] = useState(false);

        const postToOcro = useCallback(
            (msg: any): boolean => {
                const win = getOcroIframeWindow();
                if (!win || typeof win.postMessage !== 'function') return false;
                try {
                    window.setTimeout(() => {
                        try {
                            const targetWin = getOcroIframeWindow();
                            targetWin?.postMessage(msg, '*');
                        } catch {}
                    }, 0);
                    return true;
                } catch {
                    return false;
                }
            },
            [getOcroIframeWindow],
        );

        const updateGeneralLeakLinkOnly = () => {
            const w = stickyWinRef.current;
            if (!w || w.closed) return;
            const linkBtn = w.document.getElementById('btnMoveGeneralToCounseling');
            if (linkBtn) {
                linkBtn.style.display = hasClinicalSensitiveTermInGeneralMemo(generalTextRef.current)
                    ? 'block'
                    : 'none';
            }
        };

        const flushGeneralMemoSave = useCallback(async (textToSave: string) => {
            if (generalSaveTimerRef.current) {
                clearTimeout(generalSaveTimerRef.current);
                generalSaveTimerRef.current = null;
            }
            try {
                await fetch('/api/auth/general-memo', {
                    method: 'PUT',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ text: textToSave }),
                });
            } catch {}
        }, []);

        const scheduleGeneralMemoSave = useCallback(
            (nextText: string) => {
                updateGeneralLeakLinkOnly();
                if (generalSaveTimerRef.current) {
                    clearTimeout(generalSaveTimerRef.current);
                }
                generalSaveTimerRef.current = setTimeout(() => {
                    generalSaveTimerRef.current = null;
                    void flushGeneralMemoSave(nextText);
                }, 300);
            },
            [flushGeneralMemoSave],
        );

        const engageSynchronizedPinLock = useCallback(() => {
            isPinLockedRef.current = true;
            pinPopoverOpenRef.current = false;
            pinBufferRef.current = '';
            pinErrorRef.current = '';
            showPwRecoveryRef.current = false;
            onPinLockedChange?.(true);
            postToOcro({
                type: 'OCRO_PIN_LOCK_CMD',
                payload: { action: 'lock', autoLockMinutes: autoLockMinutesRef.current },
            });
            renderStickyDom();
        }, [onPinLockedChange, postToOcro]);

        const resetInactivityAutoLock = useCallback(() => {
            if (inactivityTimerRef.current) {
                clearTimeout(inactivityTimerRef.current);
                inactivityTimerRef.current = null;
            }
            if (!hasPinRef.current || isPinLockedRef.current || autoLockMinutesRef.current <= 0) return;
            if (!counselingRawRef.current.trim() && !organizedResRef.current) return;
            inactivityTimerRef.current = setTimeout(() => {
                inactivityTimerRef.current = null;
                if (hasPinRef.current && !isPinLockedRef.current) {
                    engageSynchronizedPinLock();
                }
            }, autoLockMinutesRef.current * 60 * 1000);
        }, [engageSynchronizedPinLock]);

        const startStickyCooldownCountdown = useCallback((seconds: number) => {
            if (pinCooldownTimerRef.current) {
                clearInterval(pinCooldownTimerRef.current);
                pinCooldownTimerRef.current = null;
            }
            pinCooldownSecRef.current = Math.max(1, seconds);
            pinErrorRef.current = `5회 오류 (${pinCooldownSecRef.current}초 대기)`;
            renderStickyDom();
            pinCooldownTimerRef.current = setInterval(() => {
                pinCooldownSecRef.current = Math.max(0, pinCooldownSecRef.current - 1);
                if (pinCooldownSecRef.current <= 0) {
                    if (pinCooldownTimerRef.current) {
                        clearInterval(pinCooldownTimerRef.current);
                        pinCooldownTimerRef.current = null;
                    }
                    pinErrorRef.current = '';
                } else {
                    pinErrorRef.current = `5회 오류 (${pinCooldownSecRef.current}초 대기)`;
                }
                renderStickyDom();
            }, 1000);
        }, []);

        const handlePinUnlockDigit = useCallback(
            async (token: string) => {
                if (!isPinLockedRef.current || pinCooldownSecRef.current > 0) return;
                if (token === 'clear') {
                    pinBufferRef.current = '';
                    pinErrorRef.current = '';
                    renderStickyDom();
                    return;
                }
                if (token === 'back') {
                    pinBufferRef.current = pinBufferRef.current.slice(0, -1);
                    pinErrorRef.current = '';
                    renderStickyDom();
                    return;
                }
                if (!/^\d$/.test(token) || pinBufferRef.current.length >= 4) return;
                pinBufferRef.current += token;
                pinErrorRef.current = '';
                renderStickyDom();

                if (pinBufferRef.current.length < 4) return;
                const code = pinBufferRef.current;
                pinBufferRef.current = '';

                try {
                    const res = await fetch('/api/auth/ocro-pin/verify', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ pin: code }),
                    });
                    const data = await res.json();
                    if (res.status === 429) {
                        startStickyCooldownCountdown(Number(data?.retryAfterSec || 30));
                        return;
                    }
                    if (!res.ok || !data.verified) {
                        pinErrorRef.current = `PIN 불일치 (${data?.failCount || 1}/5)`;
                        renderStickyDom();
                        return;
                    }
                    isPinLockedRef.current = false;
                    showPwRecoveryRef.current = false;
                    pinErrorRef.current = '';
                    onPinLockedChange?.(false);
                    postToOcro({
                        type: 'OCRO_PIN_LOCK_CMD',
                        payload: { action: 'forceUnlockAndReset', newPin: code },
                    });
                    if (counselingRawRef.current) {
                        postToOcro({
                            type: 'OCRO_STICKY_INPUT_SYNC',
                            payload: { rawText: counselingRawRef.current, immediateLiveNav: false },
                        });
                    }
                    resetInactivityAutoLock();
                    renderStickyDom();
                } catch {
                    pinErrorRef.current = '통신 오류';
                    renderStickyDom();
                }
            },
            [onPinLockedChange, postToOcro, resetInactivityAutoLock, startStickyCooldownCountdown],
        );

        const handleSavePinPopover = useCallback(
            async (newPinRaw: string, currentPinRaw: string, nextAutoLock: number) => {
                const cleanPin = newPinRaw.trim();
                const bodyPayload: Record<string, any> = {
                    autoLockMinutes: [0, 3, 5, 10].includes(nextAutoLock) ? nextAutoLock : 5,
                };
                if (cleanPin || !hasPinRef.current) {
                    if (!/^\d{4}$/.test(cleanPin)) {
                        pinPopoverMsgRef.current = '4자리 숫자를 입력해 주세요.';
                        renderStickyDom();
                        return;
                    }
                    bodyPayload.pin = cleanPin;
                    if (hasPinRef.current) {
                        bodyPayload.currentPin = currentPinRaw.trim();
                    }
                }
                try {
                    const res = await fetch('/api/auth/ocro-pin/set', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(bodyPayload),
                    });
                    const data = await res.json();
                    if (!res.ok || !data.success) {
                        pinPopoverMsgRef.current = data?.error?.message || 'PIN 설정 실패';
                        renderStickyDom();
                        return;
                    }
                    hasPinRef.current = Boolean(data.hasPin);
                    autoLockMinutesRef.current = bodyPayload.autoLockMinutes;
                    pinPopoverOpenRef.current = false;
                    pinPopoverMsgRef.current = '';
                    if (bodyPayload.pin) {
                        postToOcro({
                            type: 'OCRO_PIN_LOCK_CMD',
                            payload: {
                                action: 'setPin',
                                pin: bodyPayload.pin,
                                lockNow: false,
                                autoLockMinutes: autoLockMinutesRef.current,
                            },
                        });
                    }
                    if (lockAfterPinSaveRef.current && hasPinRef.current) {
                        lockAfterPinSaveRef.current = false;
                        engageSynchronizedPinLock();
                        return;
                    }
                    lockAfterPinSaveRef.current = false;
                    resetInactivityAutoLock();
                    renderStickyDom();
                } catch {
                    pinPopoverMsgRef.current = '통신 오류';
                    renderStickyDom();
                }
            },
            [engageSynchronizedPinLock, postToOcro, resetInactivityAutoLock],
        );

        const executePasswordPinReset = useCallback(
            async (password: string, newPinOptional: string): Promise<{ ok: boolean; errorMsg?: string }> => {
                try {
                    const payload: Record<string, string> = { password };
                    if (newPinOptional.trim()) {
                        payload.newPin = newPinOptional.trim();
                    }
                    const res = await fetch('/api/auth/ocro-pin/reset-with-password', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    const data = await res.json();
                    if (!res.ok || !data.success) {
                        return { ok: false, errorMsg: data?.error?.message || '비밀번호 확인 실패' };
                    }
                    if (pinCooldownTimerRef.current) {
                        clearInterval(pinCooldownTimerRef.current);
                        pinCooldownTimerRef.current = null;
                    }
                    pinCooldownSecRef.current = 0;
                    hasPinRef.current = Boolean(data.hasPin);
                    isPinLockedRef.current = false;
                    showPwRecoveryRef.current = false;
                    pinErrorRef.current = '';
                    onPinLockedChange?.(false);
                    postToOcro({
                        type: 'OCRO_PIN_LOCK_CMD',
                        payload: {
                            action: 'forceUnlockAndReset',
                            ...(newPinOptional.trim() ? { newPin: newPinOptional.trim() } : { clearPin: true }),
                        },
                    });
                    if (counselingRawRef.current) {
                        postToOcro({
                            type: 'OCRO_STICKY_INPUT_SYNC',
                            payload: { rawText: counselingRawRef.current, immediateLiveNav: false },
                        });
                    }
                    renderStickyDom();
                    return { ok: true };
                } catch {
                    return { ok: false, errorMsg: '서버 통신 오류' };
                }
            },
            [onPinLockedChange, postToOcro],
        );

        const dispatchStickyOrganizeRequest = useCallback(
            (opts: { reformatOnly?: boolean; compact4000B?: boolean } = {}) => {
                ensureOcroMounted();
                const raw = counselingRawRef.current.trim();
                if (!opts.reformatOnly && !raw) return;
                const reqId = `sticky_req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                if (!opts.reformatOnly) {
                    autoCompactingPassRef.current = false;
                }
                isOrganizingRef.current = true;
                renderStickyDom();

                const trySend = (attempt = 0) => {
                    const sent = postToOcro({
                        type: 'OCRO_STICKY_ORGANIZE_REQ',
                        requestId: reqId,
                        payload: {
                            rawText: counselingRawRef.current,
                            reformatOnly: Boolean(opts.reformatOnly),
                            compact4000B: typeof opts.compact4000B === 'boolean' ? opts.compact4000B : false,
                            compactDensity: 'detailed',
                        },
                    });
                    if (!sent && attempt < 25) {
                        pendingOrganizeWaitTimerRef.current = setTimeout(() => trySend(attempt + 1), 120);
                    } else if (!sent) {
                        isOrganizingRef.current = false;
                        autoCompactingPassRef.current = false;
                        renderStickyDom();
                    }
                };
                trySend(0);
            },
            [ensureOcroMounted, postToOcro],
        );

        const renderStickyDom = useCallback(() => {
            const w = stickyWinRef.current;
            if (!w || w.closed) return;
            const doc = w.document;
            const mount = doc.getElementById('stickyAppMount');
            if (!mount) return;

            const activeTab = activeTabRef.current;

            const popoverHtml = pinPopoverOpenRef.current
                ? `<div class="pin-popover" id="stickyPinPopover">
                     <div class="pin-popover-row">
                       ${
                           hasPinRef.current
                               ? `<input type="password" id="stickyCurrentPinInput" class="pin-input" maxlength="4" inputmode="numeric" placeholder="현재 PIN" />`
                               : ''
                       }
                       <input type="password" id="stickyPinSetupInput" class="pin-input" maxlength="4" inputmode="numeric" placeholder="${
                           hasPinRef.current ? '새 4자리 PIN' : '4자리 숫자 PIN'
                       }" />
                       <select id="stickyAutoLockSelect" class="pin-select" title="자동 잠금">
                         <option value="0"${autoLockMinutesRef.current === 0 ? ' selected' : ''}>수동</option>
                         <option value="3"${autoLockMinutesRef.current === 3 ? ' selected' : ''}>3분</option>
                         <option value="5"${autoLockMinutesRef.current === 5 ? ' selected' : ''}>5분</option>
                         <option value="10"${autoLockMinutesRef.current === 10 ? ' selected' : ''}>10분</option>
                       </select>
                       <button type="button" id="btnStickySavePin" class="pin-save-btn">저장</button>
                     </div>
                     ${
                         pinPopoverMsgRef.current
                             ? `<div class="pin-msg" id="stickyPinPopoverMsg">${escapeStickyHtml(pinPopoverMsgRef.current)}</div>`
                             : ''
                     }
                   </div>`
                : '';

            let bodyHtml = '';
            if (activeTab === 'general') {
                const showLeakLink = hasClinicalSensitiveTermInGeneralMemo(generalTextRef.current);
                bodyHtml = `
                  <div class="postit-body" id="stickyGeneralPane">
                    <textarea id="stickyGeneralTextarea" class="postit-textarea" placeholder="자유롭게 메모하세요. (내 계정에 자동 저장)">${escapeStickyHtml(generalTextRef.current)}</textarea>
                    <button type="button" id="btnMoveGeneralToCounseling" class="leak-subtle-link" style="display:${showLeakLink ? 'block' : 'none'};">↪ 상담 메모로 옮기고 지우기</button>
                  </div>
                `;
            } else if (isPinLockedRef.current) {
                const dotsText = [0, 1, 2, 3]
                    .map((i) => (i < pinBufferRef.current.length ? '●' : '○'))
                    .join(' ');
                const pwHtml = showPwRecoveryRef.current
                    ? `<div class="lock-pw-inline" id="stickyPwResetBox">
                         <input type="password" id="stickyRecoveryPassword" class="pin-input" placeholder="로그인 비밀번호" />
                         <button type="button" id="btnStickySubmitPwReset" class="pin-save-btn">해제</button>
                       </div>`
                    : `<button type="button" id="btnStickyForgotPin" class="lock-pw-link">비밀번호로 해제</button>`;
                bodyHtml = `
                  <div class="postit-body" id="stickyCounselingPane" data-counseling-locked="true">
                    <div class="lock-center" id="stickyPinLockCenter">
                      <input type="password" id="stickyPinHiddenInput" class="lock-hidden-input" inputmode="numeric" maxlength="4" autocomplete="off" ${
                          pinCooldownSecRef.current > 0 ? 'disabled' : ''
                      } />
                      <div class="lock-dots" id="stickyPinDots" title="4자리 숫자 PIN 입력">${dotsText}</div>
                      ${
                          pinErrorRef.current
                              ? `<div class="lock-err" id="stickyPinError">${escapeStickyHtml(pinErrorRef.current)}</div>`
                              : ''
                      }
                      ${pwHtml}
                    </div>
                  </div>
                `;
            } else if (subViewRef.current === 'edit') {
                bodyHtml = `
                  <div class="postit-body" id="stickyCounselingPane" data-counseling-locked="false" data-side="front">
                    <textarea id="stickyCounselingInput" class="postit-textarea" placeholder="상담 내용을 편하게 받아적으세요. (무저장 · Ctrl+Enter 원클릭 변환)">${escapeStickyHtml(counselingRawRef.current)}</textarea>
                    <div class="postit-bottom-bar" id="stickyFrontBar">
                      <button type="button" id="btnStickyOrganize" class="btn-convert-full"${isOrganizingRef.current ? ' disabled' : ''}>${
                          isOrganizingRef.current ? '변환 중...' : '⚡ 원클릭 변환'
                      }</button>
                    </div>
                  </div>
                `;
            } else {
                const org = organizedResRef.current;
                const cCopied = copiedButtonFlashRef.current === 'content';
                const rCopied = copiedButtonFlashRef.current === 'result';
                bodyHtml = `
                  <div class="postit-body" id="stickyCounselingPane" data-counseling-locked="false" data-side="back">
                    <div class="postit-reader" id="stickyResultReader">
                      <div>
                        <div class="reader-sec-title">[상담내용]</div>
                        <pre id="stickyMhisContentPreview" class="reader-pre">${escapeStickyHtml(org?.contentText || '')}</pre>
                      </div>
                      <hr class="reader-divider" />
                      <div>
                        <div class="reader-sec-title">[상담결과]</div>
                        <pre id="stickyMhisResultPreview" class="reader-pre">${escapeStickyHtml(org?.resultText || '')}</pre>
                      </div>
                    </div>
                    <div class="postit-bottom-bar" id="stickyBackBar">
                      <button type="button" id="btnStickyBackEdit" class="btn-back-raw">↩ 원문 돌아가기</button>
                      <div class="back-copy-group">
                        <button type="button" id="btnStickyCopyContent" class="btn-copy-clean${cCopied ? ' is-copied' : ''}">${
                            cCopied ? '✓ 복사됨' : '내용 복사'
                        }</button>
                        <button type="button" id="btnStickyCopyResult" class="btn-copy-clean${rCopied ? ' is-copied' : ''}">${
                            rCopied ? '✓ 복사됨' : '결과 복사'
                        }</button>
                      </div>
                    </div>
                  </div>
                `;
            }

            mount.innerHTML = `
              <div class="postit-shell" data-tab="${activeTab}">
                <div class="postit-header" id="stickyPostitHeader">
                  <div class="postit-tabs">
                    <button type="button" id="stickyTabGeneral" class="postit-tab${activeTab === 'general' ? ' is-active' : ''}">일반</button>
                    <span class="postit-tab-sep">|</span>
                    <button type="button" id="stickyTabCounseling" class="postit-tab${activeTab === 'counseling' ? ' is-active' : ''}">상담🔒</button>
                  </div>
                  <div class="postit-icons">
                    <button type="button" id="btnStickyLockNow" class="postit-icon-btn" title="상담 메모 잠금 (Alt+L)">🔒</button>
                    <button type="button" id="btnStickyPinGear" class="postit-icon-btn${pinPopoverOpenRef.current ? ' is-active' : ''}" title="4자리 PIN 설정">⚙</button>
                    <button type="button" id="btnStickyOpenFull" class="postit-icon-btn" title="접수상담 정리기 큰 화면 열기">↗</button>
                  </div>
                </div>
                ${popoverHtml}
                ${bodyHtml}
              </div>
            `;

            // CSP 준수 이벤트 바인딩 (인라인 on*= 0건)
            doc.getElementById('stickyTabGeneral')?.addEventListener('click', () => {
                activeTabRef.current = 'general';
                pinPopoverOpenRef.current = false;
                renderStickyDom();
            });
            doc.getElementById('stickyTabCounseling')?.addEventListener('click', () => {
                activeTabRef.current = 'counseling';
                renderStickyDom();
            });

            doc.getElementById('btnStickyLockNow')?.addEventListener('click', () => {
                activeTabRef.current = 'counseling';
                if (!hasPinRef.current) {
                    pinPopoverOpenRef.current = true;
                    lockAfterPinSaveRef.current = true;
                    pinPopoverMsgRef.current = '';
                    renderStickyDom();
                    (doc.getElementById('stickyPinSetupInput') as HTMLInputElement | null)?.focus();
                    return;
                }
                if (!isPinLockedRef.current) {
                    engageSynchronizedPinLock();
                } else {
                    renderStickyDom();
                }
            });

            doc.getElementById('btnStickyPinGear')?.addEventListener('click', () => {
                pinPopoverOpenRef.current = !pinPopoverOpenRef.current;
                lockAfterPinSaveRef.current = false;
                pinPopoverMsgRef.current = '';
                renderStickyDom();
                if (pinPopoverOpenRef.current) {
                    (doc.getElementById('stickyPinSetupInput') as HTMLInputElement | null)?.focus();
                }
            });

            doc.getElementById('btnStickySavePin')?.addEventListener('click', () => {
                const newPinEl = doc.getElementById('stickyPinSetupInput') as HTMLInputElement | null;
                const curPinEl = doc.getElementById('stickyCurrentPinInput') as HTMLInputElement | null;
                const selEl = doc.getElementById('stickyAutoLockSelect') as HTMLSelectElement | null;
                void handleSavePinPopover(
                    newPinEl?.value || '',
                    curPinEl?.value || '',
                    Number(selEl?.value ?? autoLockMinutesRef.current),
                );
            });
            doc.getElementById('stickyPinSetupInput')?.addEventListener('keydown', (ev) => {
                if ((ev as KeyboardEvent).key === 'Enter') {
                    ev.preventDefault();
                    doc.getElementById('btnStickySavePin')?.click();
                }
            });

            doc.getElementById('btnStickyOpenFull')?.addEventListener('click', () => {
                window.focus();
                onFocusFullOrganizer();
            });

            const genTa = doc.getElementById('stickyGeneralTextarea') as HTMLTextAreaElement | null;
            if (genTa) {
                genTa.addEventListener('input', () => {
                    generalTextRef.current = genTa.value;
                    scheduleGeneralMemoSave(genTa.value);
                });
                genTa.addEventListener('blur', () => {
                    if (generalSaveTimerRef.current) {
                        void flushGeneralMemoSave(generalTextRef.current);
                    }
                });
            }

            doc.getElementById('btnMoveGeneralToCounseling')?.addEventListener('click', async () => {
                const moving = generalTextRef.current.trim();
                if (!moving) return;
                counselingRawRef.current = counselingRawRef.current.trim()
                    ? `${counselingRawRef.current.trim()}\n${moving}`
                    : moving;
                generalTextRef.current = '';
                await flushGeneralMemoSave('');
                activeTabRef.current = 'counseling';
                subViewRef.current = 'edit';
                if (!isPinLockedRef.current) {
                    ensureOcroMounted();
                    postToOcro({
                        type: 'OCRO_STICKY_INPUT_SYNC',
                        payload: { rawText: counselingRawRef.current, immediateLiveNav: false },
                    });
                }
                renderStickyDom();
            });

            const hiddenPinInput = doc.getElementById('stickyPinHiddenInput') as HTMLInputElement | null;
            if (hiddenPinInput) {
                hiddenPinInput.addEventListener('input', () => {
                    const digits = hiddenPinInput.value.replace(/\D/g, '');
                    hiddenPinInput.value = '';
                    for (const ch of digits) {
                        void handlePinUnlockDigit(ch);
                    }
                });
            }
            doc.getElementById('stickyPinLockCenter')?.addEventListener('click', (ev) => {
                const t = ev.target as HTMLElement | null;
                if (t && (t.tagName === 'BUTTON' || t.tagName === 'INPUT')) return;
                hiddenPinInput?.focus();
            });
            if (hiddenPinInput && isPinLockedRef.current && !showPwRecoveryRef.current && !pinPopoverOpenRef.current) {
                hiddenPinInput.focus();
            }

            doc.getElementById('btnStickyForgotPin')?.addEventListener('click', () => {
                showPwRecoveryRef.current = true;
                renderStickyDom();
                (doc.getElementById('stickyRecoveryPassword') as HTMLInputElement | null)?.focus();
            });
            doc.getElementById('btnStickySubmitPwReset')?.addEventListener('click', async () => {
                const pwEl = doc.getElementById('stickyRecoveryPassword') as HTMLInputElement | null;
                const out = await executePasswordPinReset(pwEl?.value || '', '');
                if (!out.ok) {
                    pinErrorRef.current = out.errorMsg || '확인 실패';
                    renderStickyDom();
                }
            });
            doc.getElementById('stickyRecoveryPassword')?.addEventListener('keydown', (ev) => {
                if ((ev as KeyboardEvent).key === 'Enter') {
                    ev.preventDefault();
                    doc.getElementById('btnStickySubmitPwReset')?.click();
                }
            });

            const cTa = doc.getElementById('stickyCounselingInput') as HTMLTextAreaElement | null;
            if (cTa) {
                cTa.addEventListener('input', () => {
                    counselingRawRef.current = cTa.value;
                    ensureOcroMounted();
                    postToOcro({
                        type: 'OCRO_STICKY_INPUT_SYNC',
                        payload: { rawText: cTa.value, immediateLiveNav: false },
                    });
                    resetInactivityAutoLock();
                });
                cTa.addEventListener('keydown', (ev: KeyboardEvent) => {
                    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                        ev.preventDefault();
                        dispatchStickyOrganizeRequest({});
                    }
                });
            }

            doc.getElementById('btnStickyOrganize')?.addEventListener('click', () => {
                dispatchStickyOrganizeRequest({});
            });

            doc.getElementById('btnStickyBackEdit')?.addEventListener('click', () => {
                subViewRef.current = 'edit';
                renderStickyDom();
                const ta = doc.getElementById('stickyCounselingInput') as HTMLTextAreaElement | null;
                if (ta) {
                    ta.focus();
                    ta.setSelectionRange(ta.value.length, ta.value.length);
                }
            });

            const triggerCleanCopy = async (kind: 'content' | 'result') => {
                const txt =
                    kind === 'content'
                        ? organizedResRef.current?.contentText || ''
                        : organizedResRef.current?.resultText || '';
                if (!txt.trim()) return;
                const ok = await copyTextInWindow(w, txt);
                if (!ok) return;
                hasUncopiedDraftRef.current = false;
                onUncopiedDraftChange?.(false);
                postToOcro({ type: 'OCRO_STICKY_COPY_MARK' });
                if (copiedFlashTimerRef.current) {
                    clearTimeout(copiedFlashTimerRef.current);
                }
                copiedButtonFlashRef.current = kind;
                renderStickyDom();
                copiedFlashTimerRef.current = setTimeout(() => {
                    copiedFlashTimerRef.current = null;
                    copiedButtonFlashRef.current = null;
                    renderStickyDom();
                }, 1200);
            };

            doc.getElementById('btnStickyCopyContent')?.addEventListener('click', () => {
                void triggerCleanCopy('content');
            });
            doc.getElementById('btnStickyCopyResult')?.addEventListener('click', () => {
                void triggerCleanCopy('result');
            });
        }, [
            dispatchStickyOrganizeRequest,
            engageSynchronizedPinLock,
            ensureOcroMounted,
            executePasswordPinReset,
            flushGeneralMemoSave,
            handlePinUnlockDigit,
            handleSavePinPopover,
            onFocusFullOrganizer,
            onUncopiedDraftChange,
            postToOcro,
            resetInactivityAutoLock,
            scheduleGeneralMemoSave,
        ]);

        const loadAccountMemoAndPinStatus = useCallback(async () => {
            if (!currentUser) return;
            try {
                const [memoRes, pinRes] = await Promise.all([
                    fetch('/api/auth/general-memo', { credentials: 'include' }),
                    fetch('/api/auth/ocro-pin/status', { credentials: 'include' }),
                ]);
                if (memoRes.ok) {
                    const mJson = await memoRes.json();
                    generalTextRef.current = typeof mJson.text === 'string' ? mJson.text : '';
                }
                if (pinRes.ok) {
                    const pJson = await pinRes.json();
                    hasPinRef.current = Boolean(pJson.hasPin);
                    autoLockMinutesRef.current = [0, 3, 5, 10].includes(Number(pJson.autoLockMinutes))
                        ? Number(pJson.autoLockMinutes)
                        : 5;
                    if (pJson.isCoolingDown && Number(pJson.cooldownRemainingSec) > 0) {
                        startStickyCooldownCountdown(Number(pJson.cooldownRemainingSec));
                    }
                }
                renderStickyDom();
            } catch {}
        }, [currentUser, renderStickyDom, startStickyCooldownCountdown]);

        const closeAndDestroyAll = useCallback(
            (silent = true) => {
                closingForLogoutRef.current = true;
                if (generalSaveTimerRef.current) {
                    clearTimeout(generalSaveTimerRef.current);
                    generalSaveTimerRef.current = null;
                }
                if (inactivityTimerRef.current) {
                    clearTimeout(inactivityTimerRef.current);
                    inactivityTimerRef.current = null;
                }
                if (pinCooldownTimerRef.current) {
                    clearInterval(pinCooldownTimerRef.current);
                    pinCooldownTimerRef.current = null;
                }
                if (pendingOrganizeWaitTimerRef.current) {
                    clearTimeout(pendingOrganizeWaitTimerRef.current);
                    pendingOrganizeWaitTimerRef.current = null;
                }
                if (copiedFlashTimerRef.current) {
                    clearTimeout(copiedFlashTimerRef.current);
                    copiedFlashTimerRef.current = null;
                }
                counselingRawRef.current = '';
                organizedResRef.current = null;
                generalTextRef.current = '';
                pinBufferRef.current = '';
                pinErrorRef.current = '';
                pinPopoverOpenRef.current = false;
                lockAfterPinSaveRef.current = false;
                autoCompactingPassRef.current = false;
                copiedButtonFlashRef.current = null;
                hasUncopiedDraftRef.current = false;
                isPinLockedRef.current = false;
                hasPinRef.current = false;
                setParentRecoveryOpen(false);
                setRecoveryPassword('');
                setRecoveryNewPin('');
                setRecoveryError('');
                const w = stickyWinRef.current;
                stickyWinRef.current = null;
                if (w && !w.closed) {
                    try {
                        if (w.document?.body) w.document.body.innerHTML = '';
                    } catch {}
                    try {
                        w.close();
                    } catch {}
                }
                if (!silent) {
                    onUncopiedDraftChange?.(false);
                    onPinLockedChange?.(false);
                }
            },
            [onPinLockedChange, onUncopiedDraftChange],
        );

        useEffect(() => {
            if (!currentUser) {
                closeAndDestroyAll(false);
                return;
            }
            closingForLogoutRef.current = false;
            void loadAccountMemoAndPinStatus();
        }, [currentUser?.id, closeAndDestroyAll, loadAccountMemoAndPinStatus]);

        useEffect(() => {
            if (typeof window === 'undefined') return;
            (window as any).__ocroGetStickyWindow = () => stickyWinRef.current;
            const onKeyDown = (ev: KeyboardEvent) => {
                if (!currentUser) return;
                if (ev.altKey && (ev.code === 'KeyL' || ev.key === 'l' || ev.key === 'L')) {
                    ev.preventDefault();
                    if (hasPinRef.current && !isPinLockedRef.current) {
                        engageSynchronizedPinLock();
                    }
                }
            };
            window.addEventListener('keydown', onKeyDown);
            return () => {
                window.removeEventListener('keydown', onKeyDown);
                delete (window as any).__ocroGetStickyWindow;
            };
        }, [currentUser, engageSynchronizedPinLock]);

        const openStickyNote = useCallback(async () => {
            if (!currentUser) return;
            ensureOcroMounted();
            if (stickyWinRef.current && !stickyWinRef.current.closed) {
                stickyWinRef.current.focus();
                renderStickyDom();
                return;
            }
            closingForLogoutRef.current = false;
            let openedWin: Window | null = null;
            const pipApi = typeof window !== 'undefined' ? (window as any).documentPictureInPicture : null;
            if (pipApi && typeof pipApi.requestWindow === 'function' && window.isSecureContext) {
                try {
                    openedWin = await pipApi.requestWindow({ width: 320, height: 420 });
                } catch {
                    openedWin = null;
                }
            }
            if (!openedWin) {
                openedWin = window.open(
                    '',
                    'ocro_sticky_note',
                    'popup=yes,width=320,height=420,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=no',
                );
            }
            if (!openedWin) {
                showToast('브라우저 팝업 차단을 해제한 뒤 [스티커 메모]를 다시 눌러 주세요.');
                return;
            }

            stickyWinRef.current = openedWin;
            const doc = openedWin.document;
            doc.open();
            doc.write(
                `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>메모</title><style>${POSTIT_CSS}</style></head><body><div id="stickyAppMount"></div></body></html>`,
            );
            doc.close();

            openedWin.addEventListener('keydown', (ev: KeyboardEvent) => {
                if (ev.altKey && (ev.code === 'KeyL' || ev.key === 'l' || ev.key === 'L')) {
                    ev.preventDefault();
                    if (hasPinRef.current && !isPinLockedRef.current) {
                        engageSynchronizedPinLock();
                    }
                    return;
                }
                const activeEl = doc.activeElement as HTMLElement | null;
                const activeId = activeEl?.id || '';
                const inEditableField =
                    activeEl &&
                    activeId !== 'stickyPinHiddenInput' &&
                    (activeEl.tagName === 'INPUT' ||
                        activeEl.tagName === 'TEXTAREA' ||
                        activeEl.tagName === 'SELECT');
                if (!inEditableField && activeTabRef.current === 'counseling' && isPinLockedRef.current) {
                    if (/^\d$/.test(ev.key)) {
                        ev.preventDefault();
                        void handlePinUnlockDigit(ev.key);
                    } else if (ev.key === 'Backspace') {
                        ev.preventDefault();
                        void handlePinUnlockDigit('back');
                    } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        void handlePinUnlockDigit('clear');
                    }
                }
            });

            openedWin.addEventListener('pagehide', () => {
                if (stickyWinRef.current === openedWin) {
                    stickyWinRef.current = null;
                }
                if (
                    !closingForLogoutRef.current &&
                    (hasUncopiedDraftRef.current || counselingRawRef.current.trim().length > 0)
                ) {
                    showToast('작성 중인 상담 메모는 접수상담 정리기에 안전하게 유지됩니다.');
                }
            });

            await loadAccountMemoAndPinStatus();
            renderStickyDom();
        }, [
            currentUser,
            engageSynchronizedPinLock,
            ensureOcroMounted,
            handlePinUnlockDigit,
            loadAccountMemoAndPinStatus,
            renderStickyDom,
            showToast,
        ]);

        const toggleCounselingPinLock = useCallback(() => {
            ensureOcroMounted();
            if (!hasPinRef.current) {
                activeTabRef.current = 'counseling';
                pinPopoverOpenRef.current = true;
                lockAfterPinSaveRef.current = true;
                void openStickyNote();
                return;
            }
            if (!isPinLockedRef.current) {
                engageSynchronizedPinLock();
            } else {
                activeTabRef.current = 'counseling';
                void openStickyNote();
            }
        }, [engageSynchronizedPinLock, ensureOcroMounted, openStickyNote]);

        const handleOcroInboundMessage = useCallback(
            (data: any) => {
                if (!data || typeof data !== 'object') return;
                if (data.type === 'OCRO_DRAFT_DIRTY_STATE') {
                    const dirty = Boolean(data.payload?.hasUncopiedDraft);
                    hasUncopiedDraftRef.current = dirty;
                    onUncopiedDraftChange?.(dirty);
                    return;
                }
                if (data.type === 'OCRO_PIN_STATE_SYNC') {
                    const locked = Boolean(data.payload?.isLocked);
                    if (locked && !isPinLockedRef.current) {
                        isPinLockedRef.current = true;
                        hasPinRef.current = true;
                        onPinLockedChange?.(true);
                        renderStickyDom();
                    } else if (!locked && isPinLockedRef.current) {
                        isPinLockedRef.current = false;
                        onPinLockedChange?.(false);
                        renderStickyDom();
                    }
                    return;
                }
                if (data.type === 'OCRO_PIN_RECOVERY_REQ') {
                    setRecoveryPassword('');
                    setRecoveryNewPin('');
                    setRecoveryError('');
                    setParentRecoveryOpen(true);
                    return;
                }
                if (data.type === 'OCRO_STICKY_ORGANIZE_RES') {
                    if (data.ok && data.payload) {
                        const resPayload = data.payload as OrganizedStickyResult;
                        const exceeds4000B =
                            Number(resPayload.contentBytes || 0) > 4000 ||
                            Number(resPayload.resultBytes || 0) > 4000 ||
                            Boolean(resPayload.overLimit);
                        if (exceeds4000B && !resPayload.compact4000B && !autoCompactingPassRef.current) {
                            autoCompactingPassRef.current = true;
                            dispatchStickyOrganizeRequest({ reformatOnly: true, compact4000B: true });
                            return;
                        }
                        autoCompactingPassRef.current = false;
                        isOrganizingRef.current = false;
                        organizedResRef.current = resPayload;
                        hasUncopiedDraftRef.current = Boolean(resPayload.hasUncopiedDraft);
                        onUncopiedDraftChange?.(hasUncopiedDraftRef.current);
                        copiedButtonFlashRef.current = null;
                        subViewRef.current = 'result';
                        renderStickyDom();
                        return;
                    }
                    autoCompactingPassRef.current = false;
                    isOrganizingRef.current = false;
                    renderStickyDom();
                }
            },
            [dispatchStickyOrganizeRequest, onPinLockedChange, onUncopiedDraftChange, renderStickyDom],
        );

        useImperativeHandle(
            ref,
            () => ({
                openStickyNote,
                toggleCounselingPinLock,
                handleOcroInboundMessage,
                closeAndDestroyAll,
            }),
            [closeAndDestroyAll, handleOcroInboundMessage, openStickyNote, toggleCounselingPinLock],
        );

        const handleParentRecoverySubmit = async (e: React.FormEvent) => {
            e.preventDefault();
            if (!recoveryPassword || isRecovering) return;
            setIsRecovering(true);
            setRecoveryError('');
            const res = await executePasswordPinReset(recoveryPassword, recoveryNewPin);
            setIsRecovering(false);
            if (!res.ok) {
                setRecoveryError(res.errorMsg || '비밀번호 확인에 실패했습니다.');
                return;
            }
            setParentRecoveryOpen(false);
            setRecoveryPassword('');
            setRecoveryNewPin('');
            showToast('본인 확인이 완료되어 보안 상담 잠금이 해제되었습니다.');
        };

        if (!parentRecoveryOpen) return null;

        return (
            <div
                data-testid="ocro-parent-pin-recovery-modal"
                role="dialog"
                aria-modal="true"
                className="fixed inset-0 z-[9999] bg-slate-900/70 flex items-center justify-center p-4"
            >
                <form
                    onSubmit={handleParentRecoverySubmit}
                    className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-2xl p-5 flex flex-col gap-3"
                >
                    <h3 className="text-base font-extrabold text-slate-900">
                        보안 상담 메모 PIN 해제 (로그인 비밀번호 확인)
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                        의뢰대장 로그인 비밀번호로 본인 확인을 완료하면 작성 중이던 상담 메모 손실 없이 즉시 잠금이 해제됩니다.
                    </p>
                    <input
                        type="password"
                        data-testid="ocro-recovery-password-input"
                        value={recoveryPassword}
                        onChange={(e) => setRecoveryPassword(e.target.value)}
                        placeholder="현재 로그인 비밀번호"
                        className="px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium"
                        autoFocus
                    />
                    <input
                        type="text"
                        data-testid="ocro-recovery-newpin-input"
                        value={recoveryNewPin}
                        onChange={(e) => setRecoveryNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        maxLength={4}
                        inputMode="numeric"
                        placeholder="새 4자리 숫자 PIN (선택)"
                        className="px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium"
                    />
                    {recoveryError && <p className="text-xs font-bold text-rose-600">{recoveryError}</p>}
                    <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={() => setParentRecoveryOpen(false)}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700"
                        >
                            취소
                        </button>
                        <button
                            type="submit"
                            data-testid="ocro-recovery-submit-btn"
                            disabled={isRecovering || !recoveryPassword}
                            className="px-3.5 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-extrabold disabled:opacity-50"
                        >
                            {isRecovering ? '확인 중...' : '잠금 해제'}
                        </button>
                    </div>
                </form>
            </div>
        );
    },
);

OcroStickyNoteHost.displayName = 'OcroStickyNoteHost';

export default OcroStickyNoteHost;
