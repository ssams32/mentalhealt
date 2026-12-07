import React, { useCallback, useEffect, useState } from 'react';
import { Loader2Icon, MailIcon, PlugZapIcon, RefreshCwIcon } from 'lucide-react';
import { MailIntakeStatus, MailProviderId, MailProviderStatus } from '../../types';
import { apiClient } from '../../services/apiClient';

const ERROR_MESSAGES: Record<string, string> = {
    AUTH_FAILED: '로그인에 실패했습니다. 계정과 앱 비밀번호(Outlook은 앱 권한·메일함 권한)를 확인하세요.',
    TOKEN_FAILED: 'Microsoft 토큰을 받지 못했습니다. 테넌트 ID·앱 ID·앱 비밀값과 관리자 동의를 확인하세요.',
    MAILBOX_NOT_FOUND: '라벨(폴더)을 찾지 못했습니다. 메일함에 보이는 이름과 똑같이 입력하세요.',
    NETWORK: 'NAS에서 메일 서버에 연결하지 못했습니다. 인터넷·방화벽을 확인하세요.',
    MAIL_ERROR: '메일 서버에서 알 수 없는 오류가 났습니다.',
    MAIL_ACCOUNT_NOT_CONFIGURED: '계정이 설정되지 않아 켤 수 없습니다.',
    INVALID_FOLDER: '라벨(폴더) 이름을 100자 이내로 입력하세요.',
    MAIL_INTAKE_OFF: '메일 연동이 꺼져 있습니다. 먼저 메일 연동을 켜세요.',
    MAIL_INTAKE_DISABLED: '켜진 계정이 없습니다. 계정을 켜고 저장한 뒤 다시 시도하세요.',
    INVALID_MAIL_INTAKE_SETTING: '메일 연동 설정 값이 올바르지 않습니다.',
    INVALID_GMAIL_USER: '올바른 Gmail 주소를 입력하세요.',
    INVALID_GMAIL_APP_PASSWORD: '앱 비밀번호는 띄어쓰기 없이 16자로 입력하세요.',
    MAIL_CREDENTIALS_MANAGED_BY_ENV: '환경변수로 설정된 계정은 화면에서 삭제할 수 없습니다.',
};
const describe = (code?: string | null) => (code ? ERROR_MESSAGES[code] || code : '');

const SETUP_GUIDES: Record<MailProviderId, { folderLabel: string; steps: string[] }> = {
    gmail: {
        folderLabel: 'Gmail 라벨 이름',
        steps: [
            'Google 계정에서 2단계 인증을 켜고 "앱 비밀번호"를 만듭니다.',
            'Gmail 필터로 의뢰 메일에 라벨(예: 의뢰서)이 붙게 합니다.',
            '아래에 계정을 입력하고 저장하세요.',
        ],
    },
    outlook: {
        folderLabel: 'Outlook 폴더 이름',
        steps: [
            '기관 Microsoft 365 관리자가 Microsoft Entra에서 앱을 등록합니다.',
            'API 권한에 Office 365 Exchange Online의 IMAP.AccessAsApp(애플리케이션)을 추가하고 관리자 동의를 합니다. 클라이언트 비밀값을 만듭니다.',
            'Exchange Online PowerShell에서 앱의 서비스 주체를 등록하고(New-ServicePrincipal), 의뢰 메일함에 권한을 줍니다(Add-MailboxPermission).',
            'Outlook 규칙으로 의뢰 메일이 폴더(예: 의뢰서)로 가게 합니다.',
            'NAS docker-compose.yml 환경변수에 아래 값을 넣고 컨테이너를 다시 띄웁니다.',
        ],
    },
};

const PROVIDER_NAMES: Record<string, string> = { gmail: 'Gmail', outlook: 'Outlook' };

type RunSummary = NonNullable<NonNullable<MailIntakeStatus['lastRun']>['summary']>;
const describeRun = (summary: RunSummary) => {
    const failedAccounts = Object.keys(summary.sourceErrors || {}).map(id => PROVIDER_NAMES[id] || id);
    const counts = `새 메일 ${summary.fetched} · 처리 ${summary.processed} · 실패 ${summary.failed}`;
    return failedAccounts.length ? `${counts} · 확인 실패: ${failedAccounts.join(', ')}` : counts;
};

const formatAt = (iso?: string) => (iso ? new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) : '-');

const STATUS_LABELS: Record<string, string> = {
    parsed: '분석 완료',
    needs_review: '확인 필요',
    not_referral: '의뢰 아님',
    failed: '실패',
    new: '대기',
};

interface ProviderCardProps {
    provider: MailProviderStatus;
    disabled?: boolean;
    onSaved: (provider: MailProviderStatus) => void;
    showToast?: (message: string) => void;
}

const ProviderCard: React.FC<ProviderCardProps> = ({ provider, disabled = false, onSaved, showToast }) => {
    const [enabled, setEnabled] = useState(provider.enabled);
    const [folder, setFolder] = useState(provider.folder);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
    const [gmailUser, setGmailUser] = useState('');
    const [gmailAppPassword, setGmailAppPassword] = useState('');
    const [editingCreds, setEditingCreds] = useState(false);
    const [savingCreds, setSavingCreds] = useState(false);
    const [deletingCreds, setDeletingCreds] = useState(false);
    const isGmail = provider.id === 'gmail';
    const guide = SETUP_GUIDES[provider.id];
    const dirty = enabled !== provider.enabled || folder.trim() !== provider.folder;

    useEffect(() => {
        setEnabled(provider.enabled);
        setFolder(provider.folder);
    }, [provider.enabled, provider.folder]);

    useEffect(() => {
        if (!provider.configured || provider.source === 'env') {
            setEditingCreds(false);
        }
    }, [provider.configured, provider.source]);

    const save = async () => {
        setSaving(true);
        try {
            const saved = await apiClient.saveMailProvider(provider.id, { enabled, folder });
            onSaved(saved);
            showToast?.(`${provider.label} 설정을 저장했습니다.`);
        } catch (err: any) {
            showToast?.(describe(err?.message) || '저장하지 못했습니다.');
        } finally {
            setSaving(false);
        }
    };

    const saveCredentials = async (e: React.FormEvent) => {
        e.preventDefault();
        setSavingCreds(true);
        setTestResult(null);
        try {
            const saved = await apiClient.saveGmailCredentials({ user: gmailUser, appPassword: gmailAppPassword });
            onSaved({
                ...provider,
                configured: saved.configured,
                missing: [],
                account: saved.account,
                source: saved.source,
            });
            setGmailUser('');
            setGmailAppPassword('');
            setEditingCreds(false);
            showToast?.('Gmail 계정을 저장했습니다.');
        } catch (err: any) {
            showToast?.(describe(err?.message) || 'Gmail 계정을 저장하지 못했습니다.');
        } finally {
            setSavingCreds(false);
        }
    };

    const deleteCredentials = async () => {
        setDeletingCreds(true);
        setTestResult(null);
        try {
            const updated = await apiClient.deleteGmailCredentials();
            onSaved(updated);
            setGmailUser('');
            setGmailAppPassword('');
            setEditingCreds(false);
            showToast?.('저장된 Gmail 계정을 삭제했습니다.');
        } catch (err: any) {
            showToast?.(describe(err?.message) || 'Gmail 계정을 삭제하지 못했습니다.');
        } finally {
            setDeletingCreds(false);
        }
    };

    const test = async () => {
        setTesting(true);
        setTestResult(null);
        try {
            const result = await apiClient.testMailProvider(provider.id);
            setTestResult(result.ok
                ? { ok: true, text: `연결됨 · "${provider.folder}"에 메일 ${result.messages ?? 0}통` }
                : { ok: false, text: describe(result.error) });
        } catch (err: any) {
            setTestResult({ ok: false, text: describe(err?.message) || '연결 시험을 하지 못했습니다.' });
        } finally {
            setTesting(false);
        }
    };

    const chip = !provider.configured
        ? { text: isGmail ? '계정 설정 필요' : 'NAS 설정 필요', cls: 'bg-slate-100 text-slate-500' }
        : provider.lastError
            ? { text: '오류', cls: 'bg-red-50 text-red-600' }
            : provider.enabled
                ? { text: '켜짐', cls: 'bg-green-50 text-green-600' }
                : { text: '꺼짐', cls: 'bg-slate-100 text-slate-500' };

    const showGmailForm = isGmail && (!provider.configured || (provider.source === 'ui' && editingCreds));

    return (
        <section
            className={`bg-white rounded-3xl border border-slate-100 shadow-sm p-6 transition-opacity ${disabled ? 'opacity-50 pointer-events-none select-none' : ''}`}
            aria-label={`${provider.label} 연동`}
            aria-disabled={disabled || undefined}
        >
            <fieldset disabled={disabled} className="space-y-4 min-w-0">
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                    <MailIcon className="w-5 h-5 text-indigo-500" />
                    <h3 className="text-lg font-black text-slate-900">{provider.label}</h3>
                    <span className={`text-xs font-black px-2 py-0.5 rounded-full ${chip.cls}`}>{chip.text}</span>
                </div>
                <span className="text-xs font-bold text-slate-400 truncate">{provider.account || '계정 미설정'}</span>
            </div>

            {provider.lastError && <p className="text-xs font-bold text-red-600 bg-red-50 rounded-xl p-3">마지막 확인 실패: {describe(provider.lastError)}</p>}

            {!provider.configured && !isGmail && (
                <div className="bg-amber-50 rounded-2xl p-4 text-xs font-bold text-amber-900 space-y-2">
                    <p className="font-black">처음 한 번 NAS에서 설정해야 합니다. 비밀값은 이 화면에 입력하지 않습니다.</p>
                    <ol className="list-decimal ml-4 space-y-1">{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
                    <p>빠진 설정: {provider.missing.map(name => <code key={name} className="mx-0.5 px-1.5 py-0.5 bg-white rounded">{name}</code>)}</p>
                </div>
            )}

            {isGmail && !provider.configured && (
                <div className="bg-amber-50 rounded-2xl p-4 text-xs font-bold text-amber-900 space-y-2">
                    <p className="font-black">Gmail 계정 연동 안내</p>
                    <ol className="list-decimal ml-4 space-y-1">{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
                </div>
            )}

            {isGmail && provider.configured && provider.source === 'env' && (
                <div className="bg-slate-50 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                    <span className="px-2 py-0.5 bg-white text-slate-600 rounded-full font-black border border-slate-200">환경변수에서 설정됨</span>
                    <span className="text-slate-700">{provider.account}</span>
                </div>
            )}

            {isGmail && provider.configured && provider.source === 'ui' && !editingCreds && (
                <div className="bg-indigo-50/70 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                    <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 bg-white text-indigo-700 rounded-full font-black">화면에서 설정됨</span>
                        <span className="text-slate-800">{provider.account}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setEditingCreds(true)}
                            disabled={deletingCreds}
                            className="px-3 py-1.5 bg-white text-slate-700 border border-slate-200 rounded-xl text-xs font-black disabled:opacity-40"
                        >
                            변경
                        </button>
                        <button
                            type="button"
                            onClick={deleteCredentials}
                            disabled={deletingCreds}
                            className="px-3 py-1.5 bg-white text-red-600 border border-red-200 rounded-xl text-xs font-black disabled:opacity-40"
                        >
                            {deletingCreds ? '삭제 중...' : '삭제'}
                        </button>
                    </div>
                </div>
            )}

            {showGmailForm && (
                <form onSubmit={saveCredentials} className="bg-slate-50 rounded-2xl p-4 space-y-3" aria-label="Gmail 계정 입력">
                    <div className="grid gap-3 md:grid-cols-2">
                        <label className="block">
                            <span className="block text-xs font-bold text-slate-500 mb-1 ml-1">Gmail 주소</span>
                            <input
                                type="email"
                                value={gmailUser}
                                onChange={(e) => setGmailUser(e.target.value)}
                                placeholder="example@gmail.com"
                                autoComplete="username"
                                required
                                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </label>
                        <label className="block">
                            <span className="block text-xs font-bold text-slate-500 mb-1 ml-1">앱 비밀번호</span>
                            <input
                                type="password"
                                value={gmailAppPassword}
                                onChange={(e) => setGmailAppPassword(e.target.value)}
                                placeholder="앱 비밀번호 16자, 띄어쓰기 없이"
                                autoComplete="new-password"
                                required
                                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="submit"
                            disabled={savingCreds || !gmailUser.trim() || !gmailAppPassword.trim()}
                            className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-black disabled:opacity-40"
                        >
                            {savingCreds ? '저장 중...' : '계정 저장'}
                        </button>
                        {editingCreds && (
                            <button
                                type="button"
                                onClick={() => { setEditingCreds(false); setGmailUser(''); setGmailAppPassword(''); }}
                                disabled={savingCreds}
                                className="px-4 py-2 bg-white text-slate-600 border border-slate-200 rounded-xl text-sm font-black disabled:opacity-40"
                            >
                                취소
                            </button>
                        )}
                    </div>
                </form>
            )}

            <div className="grid gap-3 md:grid-cols-[1fr_auto] items-end">
                <label className="block">
                    <span className="block text-xs font-bold text-slate-400 mb-1 ml-1">{guide.folderLabel}</span>
                    <input
                        value={folder}
                        onChange={(e) => setFolder(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-50 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                </label>
                <label className={`flex items-center gap-2 text-sm font-bold ${provider.configured ? 'text-slate-700' : 'text-slate-300'}`}>
                    <input type="checkbox" checked={enabled} disabled={!provider.configured} onChange={(e) => setEnabled(e.target.checked)} className="w-4 h-4" />
                    메일 가져오기 사용
                </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <button onClick={save} disabled={!dirty || saving} className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-black disabled:opacity-40">
                    {saving ? '저장 중...' : '저장'}
                </button>
                <button onClick={test} disabled={!provider.configured || testing || dirty} className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-sm font-black disabled:opacity-40 flex items-center gap-1">
                    {testing ? <Loader2Icon className="w-4 h-4 animate-spin" /> : <PlugZapIcon className="w-4 h-4" />}연결 시험
                </button>
                {dirty && <span className="text-xs font-bold text-slate-400">저장한 뒤 연결 시험을 할 수 있습니다.</span>}
                {testResult && <span className={`text-xs font-bold ${testResult.ok ? 'text-green-600' : 'text-red-600'}`}>{testResult.text}</span>}
            </div>
            </fieldset>
        </section>
    );
};

const MailIntakePanel: React.FC<{ showToast?: (message: string) => void }> = ({ showToast }) => {
    const [status, setStatus] = useState<MailIntakeStatus | null>(null);
    const [error, setError] = useState('');
    const [running, setRunning] = useState(false);
    const [togglingMaster, setTogglingMaster] = useState(false);

    const load = useCallback(async () => {
        try {
            setStatus(await apiClient.getMailIntakeStatus());
            setError('');
        } catch (err: any) {
            setError(err?.message || '메일 연동 상태를 불러오지 못했습니다.');
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const toggleMaster = async () => {
        if (!status || togglingMaster) return;
        const nextEnabled = status.enabled === false;
        setTogglingMaster(true);
        try {
            const saved = await apiClient.saveMailIntakeEnabled(nextEnabled);
            setStatus(prev => (prev ? { ...prev, enabled: saved.enabled } : prev));
            showToast?.(saved.enabled ? '메일 연동을 켰습니다.' : '메일 연동을 껐습니다.');
        } catch (err: any) {
            showToast?.(describe(err?.message) || '메일 연동 설정을 저장하지 못했습니다.');
        } finally {
            setTogglingMaster(false);
        }
    };

    const runNow = async () => {
        setRunning(true);
        try {
            const run = await apiClient.runMailIntake();
            const summary = run?.summary;
            showToast?.(summary ? `메일 확인 완료: ${describeRun(summary)}` : describe(run?.error));
            await load();
        } catch (err: any) {
            showToast?.(describe(err?.message) || '메일을 확인하지 못했습니다.');
        } finally {
            setRunning(false);
        }
    };

    if (error) return <p className="text-sm font-bold text-red-600 bg-red-50 rounded-2xl p-4">{error}</p>;
    if (!status) return <p className="text-sm font-bold text-slate-400 p-4">불러오는 중...</p>;

    const masterEnabled = status.enabled !== false;
    const anyActive = masterEnabled && status.providers.some(p => p.configured && p.enabled);
    const summary = status.lastRun?.summary;
    const counts = Object.entries(status.counts);

    return (
        <div className="space-y-4">
            <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <h3 className="text-lg font-black text-slate-900">메일 연동</h3>
                            {!masterEnabled && (
                                <span className="text-xs font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">꺼짐</span>
                            )}
                        </div>
                        <p className="text-xs font-bold text-slate-400 mt-1">
                            켜진 계정의 라벨(폴더)을 {status.intervalMinutes}분마다 확인합니다. 새 의뢰는 홈 화면 "신규 의뢰"에 메일 배지로 올라옵니다.
                        </p>
                    </div>
                    <button onClick={runNow} disabled={!anyActive || running || status.running} className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-black disabled:opacity-40 flex items-center gap-1 shrink-0">
                        {running ? <Loader2Icon className="w-4 h-4 animate-spin" /> : <RefreshCwIcon className="w-4 h-4" />}지금 확인
                    </button>
                </div>

                <div className="mt-4 bg-slate-50 border border-slate-200/80 rounded-2xl px-4 py-3.5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                        <div id="mail-intake-master-label" className="text-sm font-black text-slate-900">메일 연동 사용</div>
                        <p className="text-xs font-bold text-slate-500 mt-0.5">
                            끄면 메일을 가져오지 않습니다. 이미 받은 의뢰는 그대로 둡니다.
                        </p>
                    </div>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={masterEnabled}
                        aria-labelledby="mail-intake-master-label"
                        disabled={togglingMaster}
                        onClick={toggleMaster}
                        className={`relative inline-flex items-center h-7 w-12 shrink-0 rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-50 ${masterEnabled ? 'bg-indigo-600' : 'bg-slate-300'}`}
                    >
                        <span
                            className={`inline-block w-5 h-5 transform bg-white rounded-full shadow transition-transform duration-200 ${masterEnabled ? 'translate-x-6' : 'translate-x-1'}`}
                        />
                    </button>
                </div>

                {!masterEnabled && (
                    <div role="status" className="mt-3 bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 text-sm font-black text-amber-900">
                        메일 연동이 꺼져 있습니다
                    </div>
                )}

                <dl className="mt-4 grid gap-2 sm:grid-cols-3 text-xs font-bold">
                    <div className="bg-slate-50 rounded-xl p-3"><dt className="text-slate-400">마지막 확인</dt><dd className="text-slate-800 mt-1">{formatAt(status.lastRun?.finishedAt)}</dd></div>
                    <div className="bg-slate-50 rounded-xl p-3"><dt className="text-slate-400">마지막 결과</dt><dd className="text-slate-800 mt-1">{summary ? describeRun(summary) : (status.lastRun?.error ? describe(status.lastRun.error) : '-')}</dd></div>
                    <div className="bg-slate-50 rounded-xl p-3">
                        <dt className="text-slate-400">지금까지 받은 메일</dt>
                        <dd className="text-slate-800 mt-1">
                            <div>{counts.length ? counts.map(([key, n]) => `${STATUS_LABELS[key] || key} ${n}`).join(' · ') : '없음'}</div>
                            {(status.counts.not_referral ?? 0) > 0 && (
                                <p className="text-[11px] font-medium text-slate-500 mt-1.5 leading-relaxed">
                                    항목이 하나도 안 뽑힌 메일과 noreply 메일은 여기에 들어갑니다. 의뢰서 파일을 첨부하거나 본문에 항목을 적어 보내면 읽힙니다.
                                </p>
                            )}
                        </dd>
                    </div>
                </dl>
            </section>
            {status.providers.map(provider => (
                <ProviderCard
                    key={provider.id}
                    provider={provider}
                    disabled={!masterEnabled}
                    showToast={showToast}
                    onSaved={(saved) => setStatus(prev => prev && { ...prev, providers: prev.providers.map(p => (p.id === saved.id ? saved : p)) })}
                />
            ))}
        </div>
    );
};

export default MailIntakePanel;
