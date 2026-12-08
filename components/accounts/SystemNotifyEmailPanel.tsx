import React, { useEffect, useState } from 'react';
import { BellIcon, Loader2Icon } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { getOrgConfig, refreshOrgConfig } from '../../services/orgConfig';
import { validateNotificationEmail } from '../../shared/notificationEmail';

type FeedbackState =
    | { kind: 'idle' }
    | { kind: 'error'; message: string }
    | { kind: 'saved'; email: string };

interface SystemNotifyEmailPanelProps {
    showToast?: (message: string) => void;
}

const SystemNotifyEmailPanel: React.FC<SystemNotifyEmailPanelProps> = ({ showToast }) => {
    const [email, setEmail] = useState<string>(() => getOrgConfig().notificationEmail);
    const [savedEmail, setSavedEmail] = useState<string>(() => getOrgConfig().notificationEmail);
    const [loading, setLoading] = useState<boolean>(true);
    const [saving, setSaving] = useState<boolean>(false);
    const [feedback, setFeedback] = useState<FeedbackState>({ kind: 'idle' });

    useEffect(() => {
        let cancelled = false;
        apiClient.getSettings()
            .then((raw: unknown) => {
                if (cancelled) return;
                const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
                const loaded = typeof record?.notificationEmail === 'string' ? record.notificationEmail.trim() : '';
                setEmail(loaded);
                setSavedEmail(loaded);
            })
            .catch(() => {
                if (cancelled) return;
                const cached = getOrgConfig().notificationEmail;
                setEmail(cached);
                setSavedEmail(cached);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const check = validateNotificationEmail(email);
        if (!check.ok) {
            setFeedback({ kind: 'error', message: check.error });
            return;
        }
        setSaving(true);
        setFeedback({ kind: 'idle' });
        try {
            await apiClient.updateSettings({ notificationEmail: check.email });
            await refreshOrgConfig();
            setEmail(check.email);
            setSavedEmail(check.email);
            setFeedback({ kind: 'saved', email: check.email });
            showToast?.(check.email ? '알림 메일을 저장했습니다.' : '알림 메일 설정을 해제했습니다.');
        } catch (err: unknown) {
            const message = err instanceof Error && err.message
                ? err.message
                : '알림 메일 설정을 저장하지 못했습니다.';
            setFeedback({ kind: 'error', message });
            showToast?.(message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6" aria-label="시스템 알림 메일">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <BellIcon className="w-5 h-5 text-indigo-500" />
                    <h3 className="text-lg font-black text-slate-900">시스템 알림 메일</h3>
                    <span className={`text-xs font-black px-2 py-0.5 rounded-full ${savedEmail ? 'bg-green-50 text-green-700' : 'bg-slate-100 text-slate-500'}`}>
                        {savedEmail ? '등록됨' : '미등록'}
                    </span>
                </div>
                {savedEmail && (
                    <span className="text-xs font-bold text-slate-500 truncate">{savedEmail}</span>
                )}
            </div>
            <p className="text-xs font-bold text-slate-400 mt-1">
                Watchtower 자동 업데이트 알림을 받을 이메일 주소입니다. 칸을 비우고 저장하면 알림을 받지 않습니다.
            </p>

            <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-3">
                <div className="grid gap-3 md:grid-cols-[1fr_auto] items-end">
                    <label className="block" htmlFor="system-notify-email-input">
                        <span className="block text-xs font-bold text-slate-500 mb-1 ml-1">알림 받을 이메일</span>
                        <input
                            id="system-notify-email-input"
                            type="email"
                            value={email}
                            disabled={loading || saving}
                            onChange={(e) => {
                                setEmail(e.target.value);
                                if (feedback.kind !== 'idle') {
                                    setFeedback({ kind: 'idle' });
                                }
                            }}
                            placeholder="admin@example.com"
                            autoComplete="email"
                            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                    </label>
                    <button
                        type="submit"
                        disabled={loading || saving}
                        className="px-5 py-2 bg-indigo-600 text-white rounded-xl text-sm font-black hover:bg-indigo-700 transition disabled:opacity-40 flex items-center justify-center gap-1.5 min-h-[40px]"
                    >
                        {saving && <Loader2Icon className="w-4 h-4 animate-spin" />}
                        <span>{saving ? '저장 중...' : '저장'}</span>
                    </button>
                </div>

                {feedback.kind === 'error' && (
                    <p role="alert" className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                        {feedback.message}
                    </p>
                )}

                {feedback.kind === 'saved' && (
                    <div role="status" className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-xs font-bold text-emerald-900 space-y-2">
                        <p className="font-black">저장됐습니다. NAS에서 Watchtower를 다시 켜야 적용됩니다.</p>
                        <pre className="bg-white border border-emerald-200 rounded-xl px-3 py-2 font-mono text-xs text-slate-800 overflow-x-auto select-all">sudo docker compose up -d watchtower</pre>
                    </div>
                )}
            </form>
        </section>
    );
};

export default SystemNotifyEmailPanel;
