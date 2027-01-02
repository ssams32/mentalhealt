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
    a: 'bg-rose-50 text-rose-700',
    b: 'bg-amber-50 text-amber-800',
    c: 'bg-slate-100 text-slate-700',
    d: 'bg-slate-100 text-slate-600',
    e: 'bg-slate-100 text-slate-500',
};

interface QueueListProps {
    title: string;
    hint: string;
    icon: React.ReactNode;
    items: WorkQueueItem[];
    describe: (item: WorkQueueItem) => string;
    onOpen: (item: WorkQueueItem) => void;
}

const QueueList: React.FC<QueueListProps> = ({ title, hint, icon, items, describe, onOpen }) => {
    const [expanded, setExpanded] = useState(false);
    const shown = expanded ? items : items.slice(0, COLLAPSED_ROWS);

    return (
        <section className="bg-white rounded-lg border border-slate-200 p-5 flex flex-col min-w-0" aria-label={title}>
            <div className="flex items-center gap-2 text-slate-900">
                {icon}
                <h4 className="text-sm font-semibold">{title}</h4>
                <span className={`ml-auto text-sm font-bold tabular-nums ${items.length > 0 ? 'text-slate-900' : 'text-slate-400'}`}>{items.length}건</span>
            </div>
            <p className="text-xs text-slate-500 mt-1">{hint}</p>
            {items.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">해당 건이 없습니다.</p>
            ) : (
                <ul className="mt-3 divide-y divide-slate-100 max-h-72 overflow-y-auto">
                    {shown.map(item => (
                        <li key={`${item.kind}-${item.key}`}>
                            <button
                                onClick={() => onOpen(item)}
                                className="w-full text-left py-2 px-2 -mx-2 rounded hover:bg-slate-50 flex items-center gap-2 min-w-0"
                            >
                                <span className="text-sm font-semibold text-slate-800 truncate">{item.name || '이름 미입력'}</span>
                                {item.kind === 'suicideAttempter' && (
                                    <span className="text-[11px] font-semibold px-2 py-1 rounded bg-teal-50 text-teal-800 shrink-0">자살시도자</span>
                                )}
                                {item.criLevel && (
                                    <span className={`text-[11px] font-medium px-2 py-1 rounded shrink-0 ${CRI_TONES[item.criLevel] || CRI_TONES.e}`}>
                                        {CRI_LEVELS[item.criLevel as keyof typeof CRI_LEVELS]?.split('(')[0] || item.criLevel}
                                    </span>
                                )}
                                <span className="text-xs text-slate-500 truncate">{item.assignee || '담당자 없음'}</span>
                                <span className="ml-auto text-xs font-medium text-slate-600 shrink-0 tabular-nums">{describe(item)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {items.length > COLLAPSED_ROWS && (
                <button onClick={() => setExpanded(prev => !prev)} className="mt-2 text-xs font-semibold text-teal-700 hover:text-teal-900 self-start">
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

const WorkQueuePanel: React.FC<WorkQueuePanelProps> = ({
    referrals,
    suicideAttempters,
    currentUser,
    users,
    suicideAccessScope,
    onOpenReferral,
    onOpenSuicideAttempters,
}) => {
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
        <section aria-label="오늘 할 일" className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-base font-semibold text-slate-900">오늘 할 일</h3>
                <div className="ml-auto flex gap-1 bg-slate-200/70 p-1 rounded" role="group" aria-label="보기 범위">
                    {SCOPES.map(option => (
                        <button
                            key={option.id}
                            onClick={() => setScope(option.id)}
                            aria-pressed={scope === option.id}
                            className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${scope === option.id ? 'bg-teal-700 text-white' : 'text-slate-600 hover:text-slate-900'}`}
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
                    icon={<CalendarClock size={16} className="shrink-0" />}
                    items={visible.followUps}
                    describe={item => (item.days === 0 ? '오늘' : `${item.days}일 지남`)}
                    onOpen={open}
                />
                <QueueList
                    title="기록 없는 건"
                    hint={showSuicideOverview
                        ? `미종결 기준: A/B ${NEGLECT_DAYS_BY_CRI.a}일, C ${NEGLECT_DAYS_BY_CRI.c}일, D/E ${NEGLECT_DAYS_BY_CRI.d}일, 자살시도자 ${ATTEMPTER_NEGLECT_DAYS}일`
                        : `미종결 기준: A/B ${NEGLECT_DAYS_BY_CRI.a}일, C ${NEGLECT_DAYS_BY_CRI.c}일, D/E ${NEGLECT_DAYS_BY_CRI.d}일`}
                    icon={<Hourglass size={16} className="shrink-0" />}
                    items={visible.neglected}
                    describe={item => (item.noRecord ? `접수 후 ${item.days}일, 기록 없음` : `마지막 기록 ${item.days}일 전`)}
                    onOpen={open}
                />
                <QueueList
                    title="미회신"
                    hint={`기관 의뢰 접수 후 ${REPLY_DUE_DAYS}일이 지나도록 회신 표시가 없는 건`}
                    icon={<MailQuestion size={16} className="shrink-0" />}
                    items={visible.unanswered}
                    describe={item => `접수 후 ${item.days}일`}
                    onOpen={open}
                />
            </div>
        </section>
    );
};

export default WorkQueuePanel;
