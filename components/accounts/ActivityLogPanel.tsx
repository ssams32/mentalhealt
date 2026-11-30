import React, { useEffect, useState } from 'react';
import { ActivityEntry, ActivityFilters, User } from '../../types';
import { apiClient } from '../../services/apiClient';

const PAGE_SIZE = 300;

const KIND_LABELS: Record<ActivityEntry['kind'], string> = { access: '접속', work: '작업' };

const actionTone = (entry: ActivityEntry) => {
    if (entry.kind === 'access') return 'bg-slate-100 text-slate-500';
    if (entry.action.includes('삭제')) return 'bg-red-50 text-red-600';
    if (entry.action.includes('등록') || entry.action.includes('추가') || entry.action.includes('복원')) return 'bg-green-50 text-green-600';
    if (entry.action.includes('수정') || entry.action.includes('변경') || entry.action.includes('저장')) return 'bg-blue-50 text-blue-600';
    return 'bg-amber-50 text-amber-700';
};

const formatAt = (iso: string) => new Date(iso).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

const fieldCls = 'px-3 py-2 bg-slate-50 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500/20';

interface ActivityLogPanelProps {
    users: User[];
    userFilter: string;
    onUserFilterChange: (userId: string) => void;
}

const ActivityLogPanel: React.FC<ActivityLogPanelProps> = ({ users, userFilter, onUserFilterChange }) => {
    const [kind, setKind] = useState<ActivityFilters['kind']>('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [searchInput, setSearchInput] = useState('');
    const [q, setQ] = useState('');
    const [limit, setLimit] = useState(PAGE_SIZE);
    const [result, setResult] = useState<{ total: number; entries: ActivityEntry[] } | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        let isCurrent = true;
        setError('');
        apiClient.getActivity({ user: userFilter, kind, q, from, to, limit })
            .then(r => { if (isCurrent) setResult(r); })
            .catch((e: Error) => { if (isCurrent) setError(e.message || '기록을 불러오지 못했습니다.'); });
        return () => { isCurrent = false; };
    }, [userFilter, kind, q, from, to, limit]);

    useEffect(() => setLimit(PAGE_SIZE), [userFilter, kind, q, from, to]);

    const resetFilters = () => {
        onUserFilterChange('');
        setKind(''); setFrom(''); setTo(''); setSearchInput(''); setQ('');
    };

    return (
        <div className="space-y-4" data-testid="activity-log-panel">
            <div className="bg-white p-5 rounded-[2rem] shadow-sm border border-slate-100 flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-xs font-bold text-slate-400">사용자
                    <select className={fieldCls} value={userFilter} onChange={e => onUserFilterChange(e.target.value)} aria-label="사용자">
                        <option value="">전체 사용자</option>
                        {users.map(u => <option key={u.id} value={u.id}>{u.name} ({u.id})</option>)}
                    </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-bold text-slate-400">구분
                    <select className={fieldCls} value={kind} onChange={e => setKind(e.target.value as ActivityFilters['kind'])} aria-label="구분">
                        <option value="">접속 + 작업</option>
                        <option value="work">작업 기록만</option>
                        <option value="access">접속 기록만</option>
                    </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-bold text-slate-400">시작일
                    <input type="date" className={fieldCls} value={from} onChange={e => setFrom(e.target.value)} aria-label="시작일" />
                </label>
                <label className="flex flex-col gap-1 text-xs font-bold text-slate-400">종료일
                    <input type="date" className={fieldCls} value={to} onChange={e => setTo(e.target.value)} aria-label="종료일" />
                </label>
                <form className="flex items-end gap-2 flex-1 min-w-[220px]" onSubmit={e => { e.preventDefault(); setQ(searchInput.trim()); }}>
                    <label className="flex flex-col gap-1 text-xs font-bold text-slate-400 flex-1">검색 (대상자·작업·내용)
                        <input className={fieldCls} value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="예: 홍길동, 담당자, 삭제" aria-label="검색어" />
                    </label>
                    <button type="submit" className="px-4 py-2 bg-slate-800 text-white rounded-xl text-sm font-bold hover:bg-slate-900">검색</button>
                </form>
                <button onClick={resetFilters} className="px-4 py-2 bg-slate-100 text-slate-500 rounded-xl text-sm font-bold hover:bg-slate-200">초기화</button>
            </div>

            <div className="bg-white rounded-[2rem] shadow-sm border border-slate-100 overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 text-sm font-bold text-slate-500">
                    {error ? <span className="text-red-500">{error}</span>
                        : !result ? '불러오는 중...'
                            : `총 ${result.total.toLocaleString()}건${result.total > result.entries.length ? ` · 최근 ${result.entries.length.toLocaleString()}건 표시` : ''} (최신순)`}
                </div>
                <div className="overflow-x-auto overflow-y-auto max-h-[60vh] custom-scrollbar">
                    <table className="w-full text-sm text-left text-slate-600">
                        <thead className="bg-slate-50 sticky top-0 z-10 text-xs text-slate-400 font-extrabold border-b border-slate-100">
                            <tr>
                                <th className="px-5 py-3 whitespace-nowrap">시간</th>
                                <th className="px-5 py-3 whitespace-nowrap">사용자</th>
                                <th className="px-5 py-3 whitespace-nowrap">메뉴</th>
                                <th className="px-5 py-3 whitespace-nowrap">작업</th>
                                <th className="px-5 py-3 whitespace-nowrap">대상</th>
                                <th className="px-5 py-3">내용</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50">
                            {result?.entries.map((entry, i) => (
                                <tr key={`${entry.at}-${i}`} className="hover:bg-slate-50/80">
                                    <td className="px-5 py-3 text-slate-400 font-mono text-xs whitespace-nowrap">{formatAt(entry.at)}</td>
                                    <td className="px-5 py-3 whitespace-nowrap">
                                        <button onClick={() => onUserFilterChange(entry.userId)} disabled={!entry.userId} className="font-bold text-slate-900 hover:text-blue-600 hover:underline disabled:no-underline disabled:text-slate-900" title="이 사용자 기록만 보기">
                                            {entry.user || entry.userId || '-'}
                                        </button>
                                        {entry.userId && entry.user !== entry.userId && <span className="ml-1 text-xs text-slate-400">{entry.userId}</span>}
                                    </td>
                                    <td className="px-5 py-3 whitespace-nowrap text-slate-500">{entry.menu || KIND_LABELS[entry.kind]}</td>
                                    <td className="px-5 py-3 whitespace-nowrap">
                                        <span className={`px-2.5 py-1 text-[11px] font-extrabold rounded-lg ${actionTone(entry)}`}>{entry.action}</span>
                                    </td>
                                    <td className="px-5 py-3 whitespace-nowrap font-bold text-slate-700">{entry.target}</td>
                                    <td className="px-5 py-3 text-slate-500">{entry.details}</td>
                                </tr>
                            ))}
                            {result && result.entries.length === 0 && (
                                <tr><td colSpan={6} className="px-6 py-16 text-center text-slate-400 font-bold">조건에 맞는 기록이 없습니다.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
                {result && result.total > result.entries.length && (
                    <div className="p-4 border-t border-slate-100 text-center">
                        <button onClick={() => setLimit(l => l + PAGE_SIZE)} className="px-5 py-2 bg-slate-100 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200">이전 기록 더 보기</button>
                    </div>
                )}
            </div>
        </div>
    );
};

export default ActivityLogPanel;
