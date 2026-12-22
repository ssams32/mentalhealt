import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangleIcon, CheckCircle2Icon, Loader2Icon, RefreshCwIcon, ServerIcon, XCircleIcon } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { APP_VERSION } from '../../utils/releaseNotes';

type ConfigViewState =
    | { kind: 'loading' }
    | { kind: 'ready'; apiUrl: string; inProgress: boolean }
    | { kind: 'unconfigured'; apiUrl: string; code: string; message: string }
    | { kind: 'error'; message: string };

type TriggerViewState =
    | { kind: 'idle' }
    | { kind: 'requesting' }
    | { kind: 'accepted'; message: string; requestedAt: string }
    | { kind: 'restarting'; message: string }
    | { kind: 'failed'; message: string; code?: string };

interface SystemManualUpdatePanelProps {
    showToast?: (message: string) => void;
}

const NAS_ENV_SNIPPET = `WATCHTOWER_API_TOKEN=여기에_생성한_토큰_입력`;

const LINUX_TOKEN_GEN_CMD = `(umask 077 && printf 'WATCHTOWER_API_TOKEN=%s\\n' "$(openssl rand -hex 32)" >> .env)`;

const NAS_COMPOSE_SNIPPET = `services:
  app:
    environment:
      - WATCHTOWER_API_URL=\${WATCHTOWER_API_URL:-http://watchtower:8080}
      - WATCHTOWER_API_TOKEN=\${WATCHTOWER_API_TOKEN:-}

  watchtower:
    environment:
      - WATCHTOWER_HTTP_API_TOKEN=\${WATCHTOWER_API_TOKEN:-}
    command: \${WATCHTOWER_API_TOKEN:+--http-api-update --http-api-periodic-polls} referral-system-v3`;

function formatKstTimestamp(iso?: string): string {
    if (!iso) return '';
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false });
}

function isNetworkDisconnectError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const msg = err.message || '';
    return (
        msg.includes('서버 연결 실패') ||
        msg.includes('Failed to fetch') ||
        msg.includes('NetworkError') ||
        msg.includes('Load failed')
    );
}

const SystemManualUpdatePanel: React.FC<SystemManualUpdatePanelProps> = ({ showToast }) => {
    const [configState, setConfigState] = useState<ConfigViewState>({ kind: 'loading' });
    const [triggerState, setTriggerState] = useState<TriggerViewState>({ kind: 'idle' });
    const [isConfirmOpen, setIsConfirmOpen] = useState(false);

    const loadStatus = useCallback(async () => {
        setConfigState({ kind: 'loading' });
        try {
            const status = await apiClient.getManualUpdateStatus();
            if (status.configured) {
                setConfigState({
                    kind: 'ready',
                    apiUrl: status.apiUrl,
                    inProgress: Boolean(status.inProgress),
                });
            } else {
                setConfigState({
                    kind: 'unconfigured',
                    apiUrl: status.apiUrl,
                    code: status.code,
                    message: status.message || 'NAS 설정이 필요합니다',
                });
            }
        } catch (err: unknown) {
            const message = err instanceof Error && err.message
                ? err.message
                : '수동 업데이트 설정 상태를 불러오지 못했습니다.';
            setConfigState({ kind: 'error', message });
        }
    }, []);

    useEffect(() => {
        loadStatus();
    }, [loadStatus]);

    const isRequesting = triggerState.kind === 'requesting';
    const isButtonEnabled = configState.kind === 'ready' && !configState.inProgress && !isRequesting;

    const handleOpenConfirm = () => {
        if (!isButtonEnabled) return;
        setIsConfirmOpen(true);
    };

    const handleConfirmUpdate = async () => {
        setIsConfirmOpen(false);
        setTriggerState({ kind: 'requesting' });
        try {
            const res = await apiClient.triggerManualUpdate();
            const message = res.message || 'Watchtower에 업데이트 확인·적용 요청을 전달했습니다.';
            setTriggerState({
                kind: 'accepted',
                message,
                requestedAt: res.requestedAt || new Date().toISOString(),
            });
            showToast?.('업데이트 확인·적용 요청이 접수되었습니다.');
        } catch (err: unknown) {
            if (isNetworkDisconnectError(err)) {
                const disconnectMsg = '요청 도중 서버 연결이 끊어졌습니다. 새 이미지가 적용되어 컨테이너가 재시작되는 중일 수 있으니 약 15~30초 뒤 화면을 새로고침해 버전을 확인해 주세요.';
                setTriggerState({ kind: 'restarting', message: disconnectMsg });
                showToast?.('연결이 끊어졌습니다. 잠시 후 다시 연결됩니다.');
                return;
            }
            const code = typeof (err as { code?: unknown })?.code === 'string'
                ? (err as { code: string }).code
                : undefined;
            const message = err instanceof Error && err.message
                ? err.message
                : '수동 업데이트 요청을 처리하지 못했습니다.';
            setTriggerState({ kind: 'failed', message, code });
            showToast?.(message);
            if (code === 'WATCHTOWER_TOKEN_MISSING' || code === 'INVALID_WATCHTOWER_URL') {
                loadStatus();
            }
        }
    };

    return (
        <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6 space-y-5" aria-label="시스템 수동 업데이트">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <ServerIcon className="w-5 h-5 text-indigo-600" />
                        <h3 className="text-lg font-black text-slate-900">시스템 수동 업데이트</h3>
                        {configState.kind === 'loading' && (
                            <span className="text-xs font-black px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-500">
                                상태 확인 중...
                            </span>
                        )}
                        {configState.kind === 'ready' && (
                            <span className="text-xs font-black px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                연결 준비됨
                            </span>
                        )}
                        {configState.kind === 'unconfigured' && (
                            <span className="text-xs font-black px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                                NAS 설정이 필요합니다
                            </span>
                        )}
                        {configState.kind === 'error' && (
                            <span className="text-xs font-black px-2.5 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                                상태 조회 실패
                            </span>
                        )}
                    </div>
                    <p className="text-xs font-bold text-slate-500">
                        매일 00:00 자동 업데이트를 기다리지 않고 Watchtower에 즉시 새 이미지 확인·적용을 요청합니다.
                    </p>
                </div>

                <div className="flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-slate-50 border border-slate-200">
                    <span className="text-xs font-bold text-slate-500">현재 버전</span>
                    <span className="text-sm font-black font-mono text-indigo-700" data-testid="manual-update-current-version">
                        v{APP_VERSION}
                    </span>
                </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                    <p className="text-xs font-black text-slate-800">
                        업데이트가 있으면 잠시 끊겼다 다시 연결됩니다.
                    </p>
                    <p className="text-xs font-bold text-slate-500">
                        새 이미지가 있으면 앱 컨테이너만 재시작되며 저장된 데이터(/app/data)는 그대로 유지됩니다.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={handleOpenConfirm}
                    disabled={!isButtonEnabled}
                    data-testid="manual-update-trigger-btn"
                    className="px-5 py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-black hover:bg-indigo-700 transition shadow-sm disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed flex items-center justify-center gap-2 min-h-[44px] shrink-0"
                >
                    {isRequesting ? (
                        <Loader2Icon className="w-4 h-4 animate-spin" />
                    ) : (
                        <RefreshCwIcon className="w-4 h-4" />
                    )}
                    <span>{isRequesting ? '업데이트 확인 요청 중...' : '지금 업데이트 확인·적용'}</span>
                </button>
            </div>

            {configState.kind === 'unconfigured' && (
                <div
                    role="region"
                    aria-label="NAS 설정 안내"
                    data-testid="manual-update-setup-guide"
                    className="bg-amber-50/80 border border-amber-200 rounded-2xl p-5 space-y-3.5 text-xs text-amber-950"
                >
                    <div className="flex items-start gap-2.5">
                        <AlertTriangleIcon className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                            <p className="text-sm font-black text-amber-900">NAS 설정이 필요합니다</p>
                            <p className="font-bold text-amber-800">
                                서버에 <code className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded">WATCHTOWER_API_TOKEN</code> 환경변수가 설정되어 있지 않아 수동 업데이트 버튼이 비활성 상태입니다. 아래 순서대로 NAS 설정을 한 번 반영해 주세요.
                            </p>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <p className="font-black text-amber-900">
                            1. <code className="font-mono">docker-compose.yml</code>(또는 보급용 <code className="font-mono">docker-compose.deploy.yml</code>)과 같은 폴더의 <code className="font-mono">.env</code> 파일(권한 <code className="font-mono">chmod 600 .env</code>)에 랜덤 토큰 추가
                        </p>
                        <p className="text-[11px] font-bold text-amber-800">
                            Linux·NAS에서는 아래 명령으로 화면 노출 없이 바로 추가하거나, <code className="font-mono bg-white/80 px-1.5 py-0.5 rounded border border-amber-200">openssl rand -hex 32</code>로 만든 값을 넣습니다. (Windows 원클릭 설치본은 <code className="font-mono">install-windows.bat</code>를 관리자 권한으로 다시 실행하면 자동 생성됩니다.)
                        </p>
                        <pre className="bg-white border border-amber-200 rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-800 overflow-x-auto select-all">{LINUX_TOKEN_GEN_CMD}</pre>
                        <pre className="bg-white border border-amber-200 rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-800 overflow-x-auto select-all">{NAS_ENV_SNIPPET}</pre>
                    </div>

                    <div className="space-y-2">
                        <p className="font-black text-amber-900">
                            2. <code className="font-mono">docker-compose.yml</code>의 <code className="font-mono">app</code>(보급형은 <code className="font-mono">referral</code>)과 <code className="font-mono">watchtower</code> 서비스 설정 확인
                        </p>
                        <pre className="bg-white border border-amber-200 rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-800 overflow-x-auto select-all">{NAS_COMPOSE_SNIPPET}</pre>
                        <p className="text-[11px] font-bold text-amber-800">
                            최신 보급형 <code className="font-mono">docker-compose.deploy.yml</code>에는 위 설정(<code className="font-mono">command: --schedule &quot;0 0 0 * * *&quot; $&#123;WATCHTOWER_API_TOKEN:+--http-api-update --http-api-periodic-polls&#125; referral-system</code>)이 이미 포함되어 있으므로 1번 <code className="font-mono">.env</code> 생성 후 바로 3번을 실행하면 됩니다.
                        </p>
                    </div>

                    <div className="space-y-2">
                        <p className="font-black text-amber-900">3. NAS에서 컨테이너 설정 다시 적용</p>
                        <pre className="bg-white border border-amber-200 rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-800 overflow-x-auto select-all">sudo docker compose up -d</pre>
                    </div>
                </div>
            )}

            {configState.kind === 'error' && (
                <div role="alert" className="bg-red-50 border border-red-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs font-bold text-red-800">
                    <span>{configState.message}</span>
                    <button
                        type="button"
                        onClick={loadStatus}
                        className="px-3 py-1.5 bg-white border border-red-200 rounded-xl text-xs font-black text-red-700 hover:bg-red-100 transition"
                    >
                        다시 확인
                    </button>
                </div>
            )}

            {triggerState.kind === 'accepted' && (
                <div role="status" data-testid="manual-update-result-accepted" className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-1.5 text-xs text-emerald-950">
                    <div className="flex items-center gap-2">
                        <CheckCircle2Icon className="w-4 h-4 text-emerald-600 shrink-0" />
                        <p className="font-black text-emerald-900">요청 접수 완료</p>
                        {triggerState.requestedAt && (
                            <span className="text-[11px] font-bold text-emerald-700 font-mono">
                                ({formatKstTimestamp(triggerState.requestedAt)})
                            </span>
                        )}
                    </div>
                    <p className="font-bold text-emerald-800">{triggerState.message}</p>
                    <p className="text-[11px] font-bold text-emerald-700">
                        새 버전이 적용되어 재시작된 경우 잠시 후 화면을 새로고침하면 바뀐 버전을 확인할 수 있습니다.
                    </p>
                </div>
            )}

            {triggerState.kind === 'restarting' && (
                <div role="status" data-testid="manual-update-result-restarting" className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 space-y-1.5 text-xs text-indigo-950">
                    <p className="font-black text-indigo-900">컨테이너 재시작 또는 재연결 대기 중</p>
                    <p className="font-bold text-indigo-800">{triggerState.message}</p>
                </div>
            )}

            {triggerState.kind === 'failed' && (
                <div role="alert" data-testid="manual-update-result-failed" className="bg-red-50 border border-red-200 rounded-2xl p-4 space-y-1.5 text-xs text-red-950">
                    <div className="flex items-center gap-2">
                        <XCircleIcon className="w-4 h-4 text-red-600 shrink-0" />
                        <p className="font-black text-red-900">업데이트 요청 실패</p>
                    </div>
                    <p className="font-bold text-red-800">{triggerState.message}</p>
                </div>
            )}

            {isConfirmOpen && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="manual-update-confirm-title"
                    className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-5"
                >
                    <div className="bg-white rounded-3xl shadow-2xl p-6 w-full max-w-md space-y-4 border border-slate-100">
                        <div className="space-y-1.5">
                            <h4 id="manual-update-confirm-title" className="text-lg font-black text-slate-900">
                                지금 업데이트를 확인·적용할까요?
                            </h4>
                            <p className="text-xs font-bold text-slate-500">
                                현재 버전은 <span className="font-mono font-black text-slate-800">v{APP_VERSION}</span>입니다.
                            </p>
                        </div>

                        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs font-bold text-amber-900 space-y-1">
                            <p className="font-black">업데이트가 있으면 잠시 끊겼다 다시 연결됩니다.</p>
                            <p className="text-amber-800">
                                다른 직원이 작성 중인 입력이 있을 경우 저장 후 실행하는 것을 권장합니다. 이미 최신 버전이면 재시작 없이 확인만 끝납니다.
                            </p>
                        </div>

                        <div className="flex justify-end gap-2.5 pt-2">
                            <button
                                type="button"
                                onClick={() => setIsConfirmOpen(false)}
                                className="px-4 py-2.5 bg-slate-100 text-slate-600 rounded-xl text-xs font-black hover:bg-slate-200 transition min-h-[40px]"
                            >
                                취소
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmUpdate}
                                data-testid="manual-update-confirm-submit"
                                className="px-4 py-2.5 bg-indigo-600 text-white rounded-xl text-xs font-black hover:bg-indigo-700 transition shadow-sm min-h-[40px]"
                            >
                                확인 후 업데이트 실행
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
};

export default SystemManualUpdatePanel;
