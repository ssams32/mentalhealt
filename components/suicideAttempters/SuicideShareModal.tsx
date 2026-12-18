import React, { useState, useEffect, useCallback } from 'react';
import { Link2, Copy, Check, RefreshCw, ShieldAlert, X, Lock, Power } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import {
    MIN_SUICIDE_SHARE_PASSWORD_LENGTH,
    validateNewSuicideSharePassword,
} from '../../shared/suicideAccess';

export const INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE = 'keep';

export function formatSuicideShareKeepExpiryLabel(expiresAt: string | null, isExpired = false): string {
    if (!expiresAt) {
        return '현재 설정 유지 (직접 끌 때까지 유효)';
    }
    return isExpired
        ? `현재 설정 유지 (만료됨: ${new Date(expiresAt).toLocaleString('ko-KR')})`
        : `현재 설정 유지 (만료 예정: ${new Date(expiresAt).toLocaleString('ko-KR')})`;
}

export function buildSuicideShareAdminSaveAction(input: {
    nextEnabled: boolean;
    regenerateToken?: boolean;
    hasPassword: boolean;
    passwordInput: string;
    expiryChoice: string;
}):
    | { ok: false; error: string; payload?: undefined }
    | {
          ok: true;
          error?: undefined;
          payload: {
              enabled: boolean;
              password?: string;
              regenerateToken?: boolean;
              expiresInDays?: number | null;
          };
      } {
    const hasNewPasswordAttempt = input.passwordInput.length > 0;
    if (hasNewPasswordAttempt) {
        const pwCheck = validateNewSuicideSharePassword(input.passwordInput);
        if (!pwCheck.valid) {
            return {
                ok: false,
                error:
                    pwCheck.error ||
                    `공유 링크 비밀번호는 공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상이어야 합니다.`,
            };
        }
    } else if (input.nextEnabled && !input.hasPassword) {
        return {
            ok: false,
            error: `공유 링크를 켜려면 비밀번호(공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상)를 입력해 주세요.`,
        };
    }

    const payload: {
        enabled: boolean;
        password?: string;
        regenerateToken?: boolean;
        expiresInDays?: number | null;
    } = {
        enabled: input.nextEnabled,
        regenerateToken: Boolean(input.regenerateToken),
    };
    if (hasNewPasswordAttempt) {
        payload.password = input.passwordInput.trim();
    }
    if (input.expiryChoice !== 'keep') {
        const days = Number(input.expiryChoice);
        payload.expiresInDays = days > 0 ? days : null;
    }
    return { ok: true, payload };
}

export interface SuicideShareModalProps {
    isOpen: boolean;
    onClose: () => void;
    showToast: (msg: string) => void;
    onShareStateChanged?: (enabled: boolean) => void;
}

const SuicideShareModal: React.FC<SuicideShareModalProps> = ({
    isOpen,
    onClose,
    showToast,
    onShareStateChanged,
}) => {
    const [loading, setLoading] = useState<boolean>(true);
    const [saving, setSaving] = useState<boolean>(false);
    const [enabled, setEnabled] = useState<boolean>(false);
    const [hasPassword, setHasPassword] = useState<boolean>(false);
    const [token, setToken] = useState<string | null>(null);
    const [expiresAt, setExpiresAt] = useState<string | null>(null);
    const [isExpired, setIsExpired] = useState<boolean>(false);
    const [passwordInput, setPasswordInput] = useState<string>('');
    const [expiryChoice, setExpiryChoice] = useState<string>(INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE);
    const [copied, setCopied] = useState<boolean>(false);
    const [errorMsg, setErrorMsg] = useState<string>('');

    const loadStatus = useCallback(async () => {
        setLoading(true);
        setErrorMsg('');
        try {
            const res = await apiClient.getSuicideShareAdmin();
            setEnabled(Boolean(res.enabled));
            setHasPassword(Boolean(res.hasPassword));
            setToken(res.token || null);
            setExpiresAt(res.expiresAt || null);
            setIsExpired(Boolean(res.isExpired));
            setExpiryChoice(INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE);
            onShareStateChanged?.(Boolean(res.enabled));
        } catch (err: any) {
            setErrorMsg(err?.message || '공유 링크 설정을 불러오지 못했습니다.');
        } finally {
            setLoading(false);
        }
    }, [onShareStateChanged]);

    useEffect(() => {
        if (isOpen) {
            setPasswordInput('');
            setExpiryChoice(INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE);
            setCopied(false);
            loadStatus();
        }
    }, [isOpen, loadStatus]);

    if (!isOpen) return null;

    const shareUrl =
        token && typeof window !== 'undefined'
            ? `${window.location.origin}${window.location.pathname}?suicideShare=${encodeURIComponent(token)}`
            : '';

    const currentExpiryKeepLabel = formatSuicideShareKeepExpiryLabel(expiresAt, isExpired);

    const handleSaveSettings = async (nextEnabled: boolean, regenerateToken = false) => {
        setErrorMsg('');
        const action = buildSuicideShareAdminSaveAction({
            nextEnabled,
            regenerateToken,
            hasPassword,
            passwordInput,
            expiryChoice,
        });
        if (!action.ok || !action.payload) {
            setErrorMsg(action.error || '공유 링크 설정 값을 확인해 주세요.');
            return;
        }
        setSaving(true);
        try {
            const res = await apiClient.updateSuicideShareAdmin(action.payload);
            setEnabled(Boolean(res.enabled));
            setHasPassword(Boolean(res.hasPassword));
            setToken(res.token || null);
            setExpiresAt(res.expiresAt || null);
            setIsExpired(Boolean(res.isExpired));
            setPasswordInput('');
            setExpiryChoice(INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE);
            onShareStateChanged?.(Boolean(res.enabled));
            showToast(
                regenerateToken
                    ? '새 팀즈 공유 링크가 발급되었습니다. 기존 링크는 즉시 무효화되었습니다.'
                    : res.enabled
                      ? '팀즈 공유 링크 설정이 저장되었습니다.'
                      : '팀즈 공유 링크를 껐습니다. 열려 있던 공유 세션이 즉시 차단되었습니다.',
            );
        } catch (err: any) {
            setErrorMsg(err?.message || '공유 링크 설정 저장에 실패했습니다.');
        } finally {
            setSaving(false);
        }
    };

    const handleCopyLink = async () => {
        if (!shareUrl) return;
        try {
            await navigator.clipboard.writeText(shareUrl);
            setCopied(true);
            showToast('팀즈 공유 링크가 클립보드에 복사되었습니다.');
            setTimeout(() => setCopied(false), 2000);
        } catch {
            showToast('복사에 실패했습니다. 링크 주소를 직접 선택해 복사해 주세요.');
        }
    };

    return (
        <div
            role="dialog"
            aria-modal="true"
            data-testid="suicide-share-admin-modal"
            className="fixed inset-0 z-50 bg-[#182230]/50 flex items-center justify-center p-4"
        >
            <div className="bg-white border border-[#C8D0DC] rounded-xl shadow-2xl w-full max-w-lg overflow-hidden">
                <div className="flex items-center justify-between px-5 py-4 border-b border-[#C8D0DC] bg-[#F7F8FA]">
                    <div className="flex items-center gap-2.5">
                        <div className="p-2 rounded-lg bg-[#E7F4EE] text-[#1D5C4B]">
                            <Link2 size={18} />
                        </div>
                        <div>
                            <h2 className="text-base font-bold text-[#182230]">팀즈(Teams) 공유 링크 설정</h2>
                            <p className="text-xs text-[#5A6577]">
                                자살시도자 대장 전용 링크 · 비밀번호 한 번으로 표 편집 및 새 행 추가
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-[#5A6577] hover:bg-[#E8ECEF]"
                        aria-label="닫기"
                    >
                        <X size={18} />
                    </button>
                </div>

                <div className="p-5 space-y-4">
                    {loading ? (
                        <div className="py-8 text-center text-xs font-semibold text-[#5A6577]">
                            공유 설정을 불러오는 중...
                        </div>
                    ) : (
                        <>
                            {errorMsg && (
                                <div className="p-3 rounded-lg bg-[#FDF0EE] border border-[#F1B5AD] text-xs font-semibold text-[#B42318]">
                                    {errorMsg}
                                </div>
                            )}

                            <div className="flex items-center justify-between p-3.5 rounded-lg border border-[#C8D0DC] bg-[#F7F8FA]">
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span
                                            className={`inline-block w-2.5 h-2.5 rounded-full ${
                                                enabled ? 'bg-[#1D5C4B]' : 'bg-[#98A2B3]'
                                            }`}
                                        />
                                        <span className="text-sm font-bold text-[#182230]">
                                            {enabled ? '공유 링크 켜짐' : '공유 링크 꺼짐'}
                                        </span>
                                    </div>
                                    <p className="text-xs text-[#5A6577] mt-0.5">
                                        {enabled
                                            ? expiresAt
                                                ? `만료 예정: ${new Date(expiresAt).toLocaleString('ko-KR')}`
                                                : '직접 끄기 전까지 유효'
                                            : '링크를 끄면 기존 주소로 접근할 수 없습니다.'}
                                    </p>
                                </div>

                                <button
                                    type="button"
                                    data-testid="share-toggle-btn"
                                    disabled={saving}
                                    onClick={() => handleSaveSettings(!enabled, false)}
                                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-50 ${
                                        enabled
                                            ? 'bg-[#FDF0EE] border border-[#F1B5AD] text-[#B42318] hover:bg-[#FCE4E1]'
                                            : 'bg-[#1D5C4B] text-white hover:bg-[#16493B]'
                                    }`}
                                >
                                    <Power size={14} />
                                    <span>{enabled ? '링크 끄기' : '링크 켜기'}</span>
                                </button>
                            </div>

                            <div className="space-y-1.5">
                                <label className="block text-xs font-bold text-[#182230]">
                                    <Lock size={12} className="inline mr-1" />
                                    공유 링크 비밀번호{' '}
                                    {hasPassword
                                        ? `(설정됨 — 기존 비밀번호 유지, 변경 시에만 공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상 입력)`
                                        : `(필수 · 공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상)`}
                                </label>
                                <div className="flex items-center gap-2">
                                    <input
                                        type="password"
                                        data-testid="share-password-input"
                                        value={passwordInput}
                                        onChange={(e) => setPasswordInput(e.target.value)}
                                        placeholder={
                                            hasPassword
                                                ? '비워 두면 기존 비밀번호가 그대로 유지됩니다'
                                                : `팀즈 공유용 비밀번호 입력 (공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상)`
                                        }
                                        className="flex-1 px-3 py-2 rounded-lg border border-[#C8D0DC] text-sm text-[#182230] focus:outline-none focus:border-[#1D5C4B]"
                                    />
                                    <button
                                        type="button"
                                        data-testid="share-save-password-btn"
                                        disabled={saving || (passwordInput.length === 0 && expiryChoice === 'keep')}
                                        onClick={() => handleSaveSettings(enabled || Boolean(passwordInput.trim()), false)}
                                        className="px-3.5 py-2 rounded-lg bg-[#182230] hover:bg-[#2A374B] text-white text-xs font-bold disabled:opacity-40"
                                    >
                                        {enabled ? (passwordInput.length > 0 ? '비밀번호 저장' : '유효 기간 저장') : '저장 후 켜기'}
                                    </button>
                                </div>
                            </div>

                            <div className="space-y-1.5">
                                <label className="block text-xs font-bold text-[#182230]">링크 유효 기간</label>
                                <select
                                    data-testid="share-expiry-select"
                                    value={expiryChoice}
                                    onChange={(e) => setExpiryChoice(e.target.value)}
                                    className="w-full px-3 py-2 rounded-lg border border-[#C8D0DC] bg-white text-xs font-semibold text-[#182230]"
                                >
                                    <option value="keep">{currentExpiryKeepLabel}</option>
                                    <option value="0">제한 없음 (직접 끌 때까지)</option>
                                    <option value="7">7일 후 자동 만료</option>
                                    <option value="30">30일 후 자동 만료</option>
                                    <option value="90">90일 후 자동 만료</option>
                                </select>
                            </div>

                            {enabled && shareUrl && (
                                <div className="space-y-2 p-3.5 rounded-lg bg-[#E7F4EE]/60 border border-[#B7DEC9]">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-bold text-[#14533E]">팀즈 공유 주소</span>
                                        <button
                                            type="button"
                                            onClick={() => handleSaveSettings(true, true)}
                                            disabled={saving}
                                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#5A6577] hover:text-[#182230]"
                                        >
                                            <RefreshCw size={11} />
                                            <span>새 주소 재발급 (기존 링크 무효화)</span>
                                        </button>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="text"
                                            readOnly
                                            data-testid="share-url-display"
                                            value={shareUrl}
                                            className="flex-1 px-2.5 py-1.5 rounded border border-[#C8D0DC] bg-white text-xs text-[#182230] font-mono"
                                        />
                                        <button
                                            type="button"
                                            onClick={handleCopyLink}
                                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white text-xs font-bold"
                                        >
                                            {copied ? <Check size={13} /> : <Copy size={13} />}
                                            <span>{copied ? '복사됨' : '복사'}</span>
                                        </button>
                                    </div>
                                </div>
                            )}

                            <div className="flex items-start gap-2 p-3 rounded-lg bg-[#F7F8FA] border border-[#E5E9F0] text-[11px] text-[#5A6577] leading-relaxed">
                                <ShieldAlert size={14} className="shrink-0 mt-0.5 text-[#1D5C4B]" />
                                <div>
                                    비밀번호는 서버에 암호화 해시로만 저장됩니다. 공유 링크에서는 자살시도자 표와 집계 탭만 열리며,
                                    개인정보파기 익명 처리·자살 담당 범위 규칙·비밀번호 5회 오류 잠금이 동일하게 적용됩니다.
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default SuicideShareModal;
