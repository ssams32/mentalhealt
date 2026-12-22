import React, { useMemo, useState } from 'react';
import { CalendarClock, Hourglass, MailQuestion } from 'lucide-react';
import { Referral, SuicideAttempterReferral, User } from '../../types';
import { CRI_LEVELS } from '../../constants';
import { todayKST } from '../../utils/date';
import * as orgConfig from '../../services/orgConfig';
import {
    ATTEMPTER_NEGLECT_DAYS, NEGLECT_DAYS_BY_CRI, REPLY_DUE_DAYS,
    WorkQueueItem, WorkQueueScope, buildWorkQueue, filterWorkQueue,
} from '../../utils/workQueue';
import { canViewSuicideOverview, normalizeSuicideAccessScope, SuicideAccessScope } from '../../shared/suicideAccess';

const COLLAPSED_ROWS = 5;

const SCOPES: { id: WorkQueueScope; label: string }[] = [
    { id: 'mine', label: '내 담당' },
    { id: 'team', label: '우리 팀' },
    { id: 'all', label: '전체' },
];
const DEFAULT_SCOPE: Record<User['role'], WorkQueueScope> = { user: 'mine', manager: 'team', admin: 'all' };

const CRI_TONES: Record<string, string> = {
    a: 'bg-red-100 text-red-700', b: 'bg-orange-100 text-orange-700', c: 'bg-amber-100 text-amber-700',
    d: 'bg-slate-100 text-slate-600', e: 'bg-slate-100 text-slate-500',
};

interface QueueListProps {
    title: string;
    hint: string;
    icon: React.ReactNode;
    tone: string;
    items: WorkQueueItem[];
    describe: (item: WorkQueueItem) => string;
    onOpen: (item: WorkQueueItem) => void;
}

const QueueList: React.FC<QueueListProps> = ({ title, hint, icon, tone, items, describe, onOpen }) => {
    const [expanded, setExpanded] = useState(false);
    const shown = expanded ? items : items.slice(0, COLLAPSED_ROWS);

    return (
        <section className="bg-white rounded-2xl border border-slate-100 p-4 flex flex-col min-w-0" aria-label={title}>
            <div className="flex items-center gap-2">
                <span className={`w-8 h-8 rounded-xl flex items-center justify-center ${tone}`}>{icon}</span>
                <h4 className="text-sm font-black text-slate-900">{title}</h4>
                <span className={`ml-auto text-sm font-black ${items.length > 0 ? 'text-slate-900' : 'text-slate-300'}`}>{items.length}건</span>
            </div>
            <p className="text-[11px] font-bold text-slate-400 mt-1">{hint}</p>
            {items.length === 0 ? (
                <p className="text-xs font-bold text-slate-300 py-4 text-center">해당 건이 없습니다.</p>
            ) : (
                <ul className="mt-2 divide-y divide-slate-50 max-h-72 overflow-y-auto">
                    {shown.map(item => (
                        <li key={`${item.kind}-${item.key}`}>
                            <button onClick={() => onOpen(item)} className="w-full text-left py-2 px-1 rounded-lg hover:bg-slate-50 flex items-center gap-2 min-w-0">
                                <span className="text-sm font-black text-slate-800 truncate">{item.name || '이름 미입력'}</span>
                                {item.kind === 'suicideAttempter' && <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-600 shrink-0">자살시도자</span>}
                                {item.criLevel && <span className={`text-[10px] font-black px-1.5 py-0.5 rounded-full shrink-0 ${CRI_TONES[item.criLevel] || CRI_TONES.e}`}>{CRI_LEVELS[item.criLevel as keyof typeof CRI_LEVELS]?.split('(')[0] || item.criLevel}</span>}
                                <span className="text-[11px] font-bold text-slate-400 truncate">{item.assignee || '담당자 없음'}</span>
                                <span className="ml-auto text-[11px] font-black text-slate-600 shrink-0">{describe(item)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {items.length > COLLAPSED_ROWS && (
                <button onClick={() => setExpanded(prev => !prev)} className="mt-2 text-xs font-black text-indigo-600 self-start">
                    {expanded ? '접기' : `전체 ${items.length}건 보기`}
                </button>
            )}
        </section>
    );
};

interface WorkQueuePanelProps {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    currentUser: User;
    users?: User[];
    suicideAccessScope?: SuicideAccessScope;
    onOpenReferral: (refNo: string) => void;
    onOpenSuicideAttempters: () => void;
}

const WorkQueuePanel: React.FC<WorkQueuePanelProps> = ({ referrals, suicideAttempters, currentUser, users, suicideAccessScope, onOpenReferral, onOpenSuicideAttempters }) => {
    const [scope, setScope] = useState<WorkQueueScope>(DEFAULT_SCOPE[currentUser.role] || 'mine');
    const effectiveAccessScope = normalizeSuicideAccessScope(
        suicideAccessScope ?? (typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig()?.suicideAccessScope : undefined),
    );
    const showSuicideOverview = canViewSuicideOverview(currentUser, effectiveAccessScope);
    const queue = useMemo(
        () => buildWorkQueue({
            referrals,
            suicideAttempters,
            today: todayKST(),
            users,
            includeSuicideAttempters: showSuicideOverview ? true : { assigneeOnly: currentUser.name },
        }),
        [referrals, suicideAttempters, users, showSuicideOverview, currentUser.name],
    );
    const visible = useMemo(() => filterWorkQueue(queue, { scope, userName: currentUser.name, team: currentUser.team }), [queue, scope, currentUser.name, currentUser.team]);
    const open = (item: WorkQueueItem) => (item.kind === 'referral' ? onOpenReferral(item.key) : onOpenSuicideAttempters());

    return (
        <div className="rounded-3xl border-2 border-indigo-100 bg-gradient-to-br from-indigo-50/60 to-white p-6 mb-6">
            <div className="flex flex-wrap items-center gap-3 mb-4">
                <h3 className="text-lg font-black text-slate-900">오늘 할 일</h3>
                <div className="ml-auto flex gap-1 bg-white p-1 rounded-xl border border-slate-100" role="group" aria-label="보기 범위">
                    {SCOPES.map(option => (
                        <button
                            key={option.id}
                            onClick={() => setScope(option.id)}
                            aria-pressed={scope === option.id}
                            className={`px-3 py-1 rounded-lg text-xs font-black ${scope === option.id ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-600'}`}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
                <QueueList
                    title="연락 예정"
                    hint="다음 연락일이 오늘이거나 지난 건"
                    icon={<CalendarClock size={16} />}
                    tone="bg-indigo-100 text-indigo-600"
                    items={visible.followUps}
                    describe={item => (item.days === 0 ? '오늘' : `${item.days}일 지남`)}
                    onOpen={open}
                />
                <QueueList
                    title="기록 없는 건"
                    hint={showSuicideOverview
                        ? `미종결인데 기록이 없는 기간: A·B ${NEGLECT_DAYS_BY_CRI.a}일, C ${NEGLECT_DAYS_BY_CRI.c}일, D·E ${NEGLECT_DAYS_BY_CRI.d}일, 자살시도자 ${ATTEMPTER_NEGLECT_DAYS}일`
                        : `미종결인데 기록이 없는 기간: A·B ${NEGLECT_DAYS_BY_CRI.a}일, C ${NEGLECT_DAYS_BY_CRI.c}일, D·E ${NEGLECT_DAYS_BY_CRI.d}일`}
                    icon={<Hourglass size={16} />}
                    tone="bg-amber-100 text-amber-600"
                    items={visible.neglected}
                    describe={item => (item.noRecord ? `접수 후 ${item.days}일 · 기록 없음` : `마지막 기록 ${item.days}일 전`)}
                    onOpen={open}
                />
                <QueueList
                    title="미회신"
                    hint={`기관 의뢰인데 접수 후 ${REPLY_DUE_DAYS}일이 지나도록 회신 표시가 없는 건`}
                    icon={<MailQuestion size={16} />}
                    tone="bg-emerald-100 text-emerald-600"
                    items={visible.unanswered}
                    describe={item => `접수 후 ${item.days}일`}
                    onOpen={open}
                />
            </div>
        </div>
    );
};

export default WorkQueuePanel;
