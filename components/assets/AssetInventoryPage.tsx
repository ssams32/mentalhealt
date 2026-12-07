import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, ClipboardCheck, Printer, RefreshCw } from 'lucide-react';
import { User } from '../../types';
import { apiClient } from '../../services/apiClient';
import { todayKST } from '../../utils/date';
import { isPermissionFlagGranted } from '../../utils/permissionFlags';
import { getOrgName } from '../../services/orgConfig';
import { inventoryReportOf, roomProgressOf } from '../../utils/inventoryReport';
import { assetApi } from './assetApi';
import { CheckInput, FOLLOW_UP_LABEL, PLAN_STATUS_LABEL, RESULT_LABEL, RoomItem } from './assetText';
import AssetProblemForm from './AssetProblemForm';
import RoomSpotMap, { SpotMark } from './RoomSpotMap';

interface Check {
    id: string;
    resultStatus: string;
    approvalStatus: string;
    actualRoomId?: string | null;
    memo?: string | null;
    isQrScanned?: boolean;
    followUpAction?: string | null;
}
interface Target {
    id: string;
    assetId: string;
    status: string;
    registeredLocation?: { roomId?: string | null; furnitureId?: string | null } | null;
    asset?: { name: string; assetNumber: string } | null;
    check?: Check | null;
}
interface Plan {
    id: string;
    name: string;
    status: string;
    startedAt?: string | null;
    completedAt?: string | null;
    targetCount?: number;
    targets?: Target[];
}

type Filter = 'waiting' | 'review' | 'done' | 'all';

const REFRESH_MS = 15000;
const AUDIT_FLAG = 'ASSET_AUDIT_ACCESS';
const DEFAULT_FOLLOW_UP: Record<string, string> = {
    LOCATION_MISMATCH: 'UPDATE_OFFICIAL_LOCATION',
    REPAIR_NEEDED: 'REQUEST_REPAIR',
    DAMAGED: 'REQUEST_REPAIR',
    LOST_SUSPECTED: 'MARK_LOST_SUSPECT',
    QR_DAMAGED: 'REISSUE_QR',
};

const REPORT_CELL: React.CSSProperties = { border: '1px solid #000', padding: '1.5mm 2mm', fontSize: '9.5pt' };
const REPORT_COLUMN_WIDTHS = ['6%', '17%', '18%', '14%', '12%', '19%', '14%'];

const hasAuditFlag = (user: User) => {
    const permissions = user.permissions as unknown;
    if (Array.isArray(permissions)) return permissions.includes(AUDIT_FLAG);
    if (permissions && typeof permissions === 'object') {
        return isPermissionFlagGranted((permissions as Record<string, unknown>)[AUDIT_FLAG]);
    }
    return false;
};
const isWaiting = (target: Target) => target.status === 'UNCHECKED' || target.status === 'RECHECK_REQUESTED';
const needsReview = (target: Target) => target.check?.approvalStatus === 'PENDING';
const groupOf = (target: Target): Filter => (isWaiting(target) ? 'waiting' : needsReview(target) ? 'review' : 'done');

const AssetInventoryPage: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const [plans, setPlans] = useState<Plan[]>([]);
    const [plan, setPlan] = useState<Plan | null>(null);
    const [rooms, setRooms] = useState<RoomItem[]>([]);
    const [staff, setStaff] = useState<User[]>([]);
    const [name, setName] = useState(() => { const [year, month] = todayKST().split('-'); return `${year}년 ${Number(month)}월 재물조사`; });
    const [roomId, setRoomId] = useState('');
    const [filter, setFilter] = useState<Filter>('waiting');
    const [roomShown, setRoomShown] = useState<string | null | undefined>(undefined);
    const [query, setQuery] = useState('');
    const [problemFor, setProblemFor] = useState<string | null>(null);
    const [followUp, setFollowUp] = useState<Record<string, string>>({});
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const [settings, setSettings] = useState({ allStaffCanSubmit: false, canSubmit: false });

    const isAdmin = currentUser.role === 'admin';
    const canSubmit = settings.canSubmit;

    const loadPlan = useCallback(async (id: string) => setPlan((await assetApi(`/inventory-plans/${id}`)).data), []);
    const loadPlans = useCallback(async () => {
        const list: Plan[] = (await assetApi('/inventory-plans')).data || [];
        setPlans(list);
        return list;
    }, []);

    useEffect(() => {
        (async () => {
            const [list, roomList, saved] = await Promise.all([loadPlans(), assetApi('/spaces?kind=room'), assetApi('/inventory-settings')]);
            setRooms(roomList.data || []);
            setSettings(saved.data);
            const running = list.find(p => p.status === 'IN_PROGRESS');
            if (running) await loadPlan(running.id);
            if (isAdmin) setStaff((await apiClient.getUsers()).filter(u => u.status === 'active' && u.role === 'user'));
        })().catch((e: Error) => setError(e.message));
    }, [loadPlans, loadPlan, isAdmin]);

    const planId = plan?.id;
    const running = plan?.status === 'IN_PROGRESS';
    useEffect(() => {
        if (!planId || !running) return undefined;
        const timer = window.setInterval(() => { loadPlan(planId).catch(() => undefined); }, REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [planId, running, loadPlan]);

    const run = async (action: () => Promise<string>) => {
        setError(''); setMessage('');
        try {
            setMessage(await action());
            await loadPlans();
        } catch (e: any) {
            setError(e.message);
        }
    };

    const start = () => run(async () => {
        const created: Plan = (await assetApi('/inventory-plans', 'POST', { name: name.trim(), roomId: roomId || undefined })).data;
        try {
            setPlan((await assetApi(`/inventory-plans/${created.id}/start`, 'POST', {})).data);
        } catch (e) {
            await assetApi(`/inventory-plans/${created.id}/cancel`, 'POST', {});
            throw e;
        }
        setFilter('waiting');
        return '재물조사를 시작했습니다. 비품의 QR을 휴대폰 카메라로 찍어 확인하세요.';
    });

    const submit = (target: Target, input: CheckInput) => run(async () => {
        await assetApi('/inventory-checks', 'POST', { planId, assetId: target.assetId, isQrScanned: false, ...input });
        setProblemFor(null);
        await loadPlan(planId as string);
        return input.resultStatus === 'NORMAL' ? `"${target.asset?.name}" 확인했습니다.` : `"${target.asset?.name}" 문제를 관리자에게 알렸습니다.`;
    });

    const review = (target: Target, decision: 'APPROVE' | 'RECHECK_REQUESTED') => run(async () => {
        const check = target.check as Check;
        await assetApi(`/inventory-checks/${check.id}/review`, 'POST', {
            decision,
            followUpAction: decision === 'APPROVE' ? (followUp[check.id] || DEFAULT_FOLLOW_UP[check.resultStatus] || 'NONE') : 'NONE',
        });
        await loadPlan(planId as string);
        return decision === 'APPROVE' ? '처리했습니다.' : '다시 조사하도록 돌려보냈습니다.';
    });

    const targets = plan?.targets || [];
    const report = useMemo(() => inventoryReportOf(targets, rooms), [targets, rooms]);
    const dateOf = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('ko-KR') : '');
    const count = (group: Filter) => targets.filter(t => groupOf(t) === group).length;
    const waitingCount = count('waiting');

    const finish = () => {
        if (waitingCount > 0 && !window.confirm(`아직 찾지 못한 비품 ${waitingCount}개를 "못 찾음"으로 기록하고 조사를 끝냅니다. 계속할까요?`)) return;
        run(async () => {
            if (waitingCount > 0) await assetApi(`/inventory-plans/${planId}/mark-unfound`, 'POST', {});
            await assetApi(`/inventory-plans/${planId}/complete`, 'POST', {});
            await loadPlan(planId as string);
            setFilter('review');
            return '재물조사를 끝냈습니다.';
        });
    };

    const cancel = () => {
        if (!window.confirm('이 재물조사를 취소할까요? 지금까지 확인한 기록은 남지만 조사는 더 진행할 수 없습니다.')) return;
        run(async () => { await assetApi(`/inventory-plans/${planId}/cancel`, 'POST', {}); await loadPlan(planId as string); return '재물조사를 취소했습니다.'; });
    };

    const toggleAllStaff = () => run(async () => {
        const saved = (await assetApi('/inventory-settings', 'PUT', { allStaffCanSubmit: !settings.allStaffCanSubmit })).data;
        setSettings(saved);
        return saved.allStaffCanSubmit ? '이제 모든 직원이 재물조사에 참여할 수 있습니다.' : '지정한 직원만 재물조사에 참여합니다.';
    });

    const toggleStaff = (user: User) => run(async () => {
        const granted = !hasAuditFlag(user);
        const updated: User = (await assetApi(`/admin/asset-audit-access/${user.id}`, 'POST', { granted })).user;
        setStaff(staff.map(u => (u.id === user.id ? { ...u, permissions: updated.permissions } : u)));
        return granted ? `${user.name} 님이 재물조사에 참여할 수 있습니다. 다시 로그인하면 적용됩니다.` : `${user.name} 님을 참여 대상에서 뺐습니다.`;
    });

    const roomName = (id?: string | null) => rooms.find(r => r.id === id)?.name || '위치 미정';
    const needle = query.trim().toLowerCase();
    const roomProgress = roomProgressOf(targets, rooms);
    const inRoomShown = (target: Target) => roomShown === undefined || (roomProgress.some(room => room.roomId === target.registeredLocation?.roomId) ? target.registeredLocation?.roomId : null) === roomShown;
    const roomMarks: SpotMark[] = roomShown ? Array.from(new Set(targets.filter(inRoomShown).map(t => t.registeredLocation?.furnitureId).filter((id): id is string => Boolean(id)))).map(furnitureId => {
        const left = targets.filter(t => inRoomShown(t) && t.registeredLocation?.furnitureId === furnitureId && isWaiting(t)).length;
        return { furnitureId, tone: left ? 'waiting' : 'done', note: left ? `${left}개 남음` : undefined };
    }) : [];
    const shown = targets.filter(t => (filter === 'all' || groupOf(t) === filter) && inRoomShown(t)
        && (!needle || `${t.asset?.name} ${t.asset?.assetNumber}`.toLowerCase().includes(needle)));
    const donePercent = targets.length ? Math.round(((targets.length - waitingCount) / targets.length) * 100) : 0;
    const field = 'px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white';
    const FILTERS: Array<[Filter, string]> = [['waiting', '아직 못 찾음'], ['review', '관리자 확인 필요'], ['done', '확인 끝'], ['all', '전체']];

    return (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <h2 className="font-bold text-slate-900">재물조사</h2>
                    <p className="text-sm text-slate-500 mt-1">비품에 붙은 QR을 휴대폰 카메라로 찍으면 바로 확인됩니다. 라벨이 없는 비품은 아래 목록에서 "확인"을 누르세요.</p>
                </div>
                {plans.length > 0 && (
                    <select aria-label="재물조사 선택" value={plan?.id || ''} onChange={(e) => (e.target.value ? loadPlan(e.target.value) : setPlan(null))} className={field}>
                        <option value="">새 재물조사</option>
                        {plans.filter(p => p.status !== 'DRAFT').map(p => <option key={p.id} value={p.id}>{p.name} ({PLAN_STATUS_LABEL[p.status] || p.status})</option>)}
                    </select>
                )}
            </div>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            {message && <p className="text-sm text-green-700" role="status">{message}</p>}

            {!plan && (isAdmin ? (
                <div className="rounded-xl bg-slate-50 p-4 flex flex-wrap items-end gap-3">
                    <label className="text-sm text-slate-700">조사 이름
                        <input value={name} onChange={(e) => setName(e.target.value)} className={`${field} mt-1 block w-64`} />
                    </label>
                    <label className="text-sm text-slate-700">조사할 곳
                        <select value={roomId} onChange={(e) => setRoomId(e.target.value)} className={`${field} mt-1 block`}>
                            <option value="">전체 비품</option>
                            {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
                        </select>
                    </label>
                    <button onClick={start} disabled={!name.trim()} className="px-5 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold flex items-center gap-1 disabled:opacity-50">
                        <ClipboardCheck size={16} />재물조사 시작
                    </button>
                </div>
            ) : <p className="text-sm text-slate-500">진행 중인 재물조사가 없습니다. 재물조사는 관리자가 시작합니다.</p>)}

            {plan && (
                <>
                    <div className="rounded-xl bg-slate-50 p-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-slate-900">{plan.name} <span className="ml-1 text-xs font-semibold text-slate-500">{PLAN_STATUS_LABEL[plan.status] || plan.status}</span></span>
                            <span className="text-sm font-bold text-slate-700">확인 {targets.length - waitingCount} / 전체 {targets.length} ({donePercent}%)</span>
                        </div>
                        <div className="h-3 rounded-full bg-slate-200 overflow-hidden" role="progressbar" aria-valuenow={donePercent} aria-valuemin={0} aria-valuemax={100}>
                            <div className="h-full bg-emerald-500" style={{ width: `${donePercent}%` }} />
                        </div>
                        <div className="flex flex-wrap gap-2 pt-1">
                            <button onClick={() => run(async () => { await loadPlan(plan.id); return ''; })} className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-semibold flex items-center gap-1"><RefreshCw size={12} />새로 고침</button>
                            <button onClick={() => window.print()} className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-semibold flex items-center gap-1"><Printer size={12} />결과표 인쇄</button>
                            {isAdmin && running && <button onClick={finish} className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-semibold">조사 끝내기</button>}
                            {isAdmin && running && <button onClick={cancel} className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-500 text-xs font-semibold">조사 취소</button>}
                        </div>
                    </div>

                    {roomProgress.length > 0 && (
                        <div className="space-y-2" aria-label="사무실별 진행">
                            <div className="flex flex-wrap gap-2">
                                <button onClick={() => setRoomShown(undefined)} aria-pressed={roomShown === undefined} className={`px-3 py-2 rounded-xl text-sm font-semibold ${roomShown === undefined ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>모든 사무실</button>
                                {roomProgress.map(room => (
                                    <button key={room.roomId || 'none'} onClick={() => setRoomShown(room.roomId)} aria-pressed={roomShown === room.roomId}
                                        className={`px-3 py-2 rounded-xl text-left text-sm font-semibold border ${roomShown === room.roomId ? 'border-slate-900 bg-white' : 'border-slate-200 bg-white'}`}>
                                        <span className="flex items-center gap-2">
                                            {room.room}
                                            <span className={`text-xs font-bold ${room.waiting ? 'text-orange-700' : 'text-emerald-700'}`}>{room.waiting ? `${room.waiting}개 남음` : '끝'}</span>
                                        </span>
                                        <span className="mt-1 block h-1.5 w-32 rounded-full bg-slate-200 overflow-hidden">
                                            <span className="block h-full bg-emerald-500" style={{ width: `${Math.round(((room.total - room.waiting) / room.total) * 100)}%` }} />
                                        </span>
                                        <span className="text-[11px] font-medium text-slate-500">확인 {room.total - room.waiting} / {room.total}</span>
                                    </button>
                                ))}
                            </div>
                            {roomShown && (
                                <div className="max-w-2xl">
                                    <RoomSpotMap roomId={roomShown} marks={roomMarks} />
                                    <p className="text-xs text-slate-500 mt-1">주황색은 아직 확인할 비품이 남은 자리, 초록색은 확인이 끝난 자리입니다. 자리가 정해지지 않은 비품은 그림에 나오지 않습니다.</p>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                        {FILTERS.map(([key, label]) => (
                            <button key={key} onClick={() => setFilter(key)} aria-pressed={filter === key}
                                className={`px-3 py-1.5 rounded-xl text-sm font-semibold ${filter === key ? 'bg-orange-600 text-white' : 'bg-slate-100 text-slate-700'}`}>
                                {label} {targets.filter(t => inRoomShown(t) && (key === 'all' || groupOf(t) === key)).length}
                            </button>
                        ))}
                        <input aria-label="비품 검색" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="품명·자산번호 검색" className={`${field} flex-1 min-w-[10rem]`} />
                    </div>

                    <ul className="max-h-[32rem] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl" aria-label="조사 대상">
                        {shown.map(target => (
                            <li key={target.id} className="p-3 space-y-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-semibold text-slate-900">{target.asset?.name || '삭제된 비품'}</span>
                                    <span className="font-mono text-xs text-slate-400">{target.asset?.assetNumber}</span>
                                    <span className="text-xs text-slate-500">· {roomName(target.registeredLocation?.roomId)}</span>
                                    <span className="ml-auto flex items-center gap-2">
                                        {groupOf(target) === 'done' && (
                                            <span className="text-xs font-bold text-emerald-700 flex items-center gap-1"><CheckCircle2 size={14} />{RESULT_LABEL[target.check?.resultStatus || 'NORMAL']}{target.check?.isQrScanned ? ' · QR' : ''}</span>
                                        )}
                                        {isWaiting(target) && running && canSubmit && problemFor !== target.id && (
                                            <>
                                                <button onClick={() => submit(target, { isLocationMatched: true, resultStatus: 'NORMAL' })} className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold">확인</button>
                                                <button onClick={() => setProblemFor(target.id)} className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">문제</button>
                                            </>
                                        )}
                                    </span>
                                </div>
                                {problemFor === target.id && (
                                    <AssetProblemForm rooms={rooms} registeredRoomId={target.registeredLocation?.roomId} onCancel={() => setProblemFor(null)} onSubmit={(input) => submit(target, input)} />
                                )}
                                {needsReview(target) && target.check && (
                                    <div className="rounded-xl bg-amber-50 p-2 flex flex-wrap items-center gap-2 text-xs">
                                        <span className="font-black text-amber-800">{RESULT_LABEL[target.check.resultStatus] || target.check.resultStatus}</span>
                                        {target.check.actualRoomId && <span className="text-amber-800">지금 있는 곳: {roomName(target.check.actualRoomId)}</span>}
                                        {target.check.memo && <span className="text-amber-700">"{target.check.memo}"</span>}
                                        {isAdmin && (
                                            <span className="ml-auto flex flex-wrap items-center gap-1">
                                                <select aria-label="조치" value={followUp[target.check.id] || DEFAULT_FOLLOW_UP[target.check.resultStatus] || 'NONE'}
                                                    onChange={(e) => setFollowUp({ ...followUp, [(target.check as Check).id]: e.target.value })} className="px-2 py-1 border border-slate-300 rounded-lg bg-white">
                                                    {Object.keys(FOLLOW_UP_LABEL).filter(key => key !== 'UPDATE_OFFICIAL_LOCATION' || target.check?.actualRoomId).map(key => <option key={key} value={key}>{FOLLOW_UP_LABEL[key]}</option>)}
                                                </select>
                                                <button onClick={() => review(target, 'APPROVE')} className="px-2 py-1 rounded-lg bg-emerald-600 text-white font-bold">처리</button>
                                                {running && <button onClick={() => review(target, 'RECHECK_REQUESTED')} className="px-2 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-bold">다시 조사</button>}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </li>
                        ))}
                        {shown.length === 0 && <li className="p-6 text-center text-sm text-slate-400">해당하는 비품이 없습니다.</li>}
                    </ul>
                </>
            )}

            {isAdmin && staff.length > 0 && (
                <details className="rounded-xl border border-slate-200 p-3">
                    <summary className="text-sm font-semibold text-slate-700 cursor-pointer">재물조사에 참여할 직원 지정</summary>
                    <label className="mt-2 flex items-center gap-2 text-sm font-semibold text-slate-800">
                        <input type="checkbox" checked={settings.allStaffCanSubmit} onChange={toggleAllStaff} />모든 직원이 참여 (한 명씩 지정하지 않아도 됨)
                    </label>
                    <p className="text-xs text-slate-500 mt-2">관리자와 팀장은 항상 참여할 수 있습니다. 한 명씩 지정한 직원은 다시 로그인해야 적용됩니다.</p>
                    <div className="flex flex-wrap gap-3 mt-2">
                        {staff.map(user => (
                            <label key={user.id} className={`text-sm flex items-center gap-1.5 ${settings.allStaffCanSubmit ? 'text-slate-400' : 'text-slate-700'}`}>
                                <input type="checkbox" disabled={settings.allStaffCanSubmit} checked={settings.allStaffCanSubmit || hasAuditFlag(user)} onChange={() => toggleStaff(user)} />{user.name} <span className="text-xs text-slate-400">{user.team}</span>
                            </label>
                        ))}
                    </div>
                </details>
            )}
            {plan && createPortal(
                <div className="print-only" style={{ fontFamily: "'맑은 고딕','Malgun Gothic',sans-serif", fontSize: '10pt', color: '#000' }}>
                    <h1 style={{ textAlign: 'center', fontSize: '18pt', fontWeight: 700, margin: '0 0 4mm' }}>재물조사 결과표</h1>
                    <p style={{ margin: '0 0 1mm' }}>{getOrgName().trim() ? `${getOrgName().trim()} · ${plan.name}` : plan.name}</p>
                    <p style={{ margin: '0 0 4mm' }}>조사 기간: {dateOf(plan.startedAt)} ~ {dateOf(plan.completedAt) || '진행 중'}</p>
                    <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '5mm', textAlign: 'center' }}>
                        <thead>
                            <tr>{['전체', '정상 확인', '문제 있음', '못 찾음', '확인 안 함'].map(title => <th key={title} style={REPORT_CELL}>{title}</th>)}</tr>
                        </thead>
                        <tbody>
                            <tr>{[report.summary.total, report.summary.normal, report.summary.problem, report.summary.notFound, report.summary.unchecked].map((value, index) => <td key={index} style={REPORT_CELL}>{value}</td>)}</tr>
                        </tbody>
                    </table>
                    <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                        <colgroup>{REPORT_COLUMN_WIDTHS.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
                        <thead>
                            <tr>{['연번', '자산번호', '품명', '등록 위치', '결과', '내용', '조치'].map(title => <th key={title} style={REPORT_CELL}>{title}</th>)}</tr>
                        </thead>
                        <tbody>
                            {report.rows.map((row, index) => (
                                <tr key={index} style={{ breakInside: 'avoid' }}>
                                    {[index + 1, row.assetNumber, row.name, row.room, row.result, row.note, row.action].map((value, cell) => <td key={cell} style={{ ...REPORT_CELL, textAlign: cell === 0 || cell === 4 ? 'center' : 'left' }}>{value}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <p style={{ marginTop: '10mm', textAlign: 'right' }}>조사자: ________________ (서명) &nbsp;&nbsp; 확인자: ________________ (서명)</p>
                </div>,
                document.body,
            )}
        </div>
    );
};

export default AssetInventoryPage;
