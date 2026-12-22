import React, { useState, useEffect, useCallback } from 'react';
import { User } from '../../types';
import { AUDIT_GROUPS, auditGroupOf, auditText } from '../../utils/assetAuditText';
import { toKSTMinuteString } from '../../utils/date';
import { assetApi } from './assetApi';

interface AuditRow {
    id: string;
    action: string;
    entityType: string;
    entityId: string | null;
    actorId: string | null;
    actorName: string | null;
    actorRole: string | null;
    detail: any;
    createdAt: string;
}

const SHOWN_LIMIT = 500;

const AssetAuditLogPage: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const [rows, setRows] = useState<AuditRow[] | null>(null);
    const [total, setTotal] = useState(0);
    const [group, setGroup] = useState('');
    const [person, setPerson] = useState('');
    const [error, setError] = useState('');
    const isAdmin = currentUser.role === 'admin';

    const load = useCallback(async () => {
        setError('');
        try {
            const logs = await assetApi(`/audit-logs?limit=${SHOWN_LIMIT}`);
            setRows(logs.data || []);
            setTotal(logs.total || 0);
        } catch (e: any) {
            setError(e.message);
        }
    }, []);

    useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

    if (!isAdmin) return <p className="text-sm text-slate-500">변경 기록은 관리자만 볼 수 있습니다.</p>;

    const needle = person.trim();
    const shown = (rows || []).filter(row => (!group || auditGroupOf(row.action) === group) && (!needle || (row.actorName || '').includes(needle)));

    return (
        <div>
            <p className="text-sm text-slate-500 mb-3">누가 언제 무엇을 했는지 보여 줍니다. 이 기록은 고치거나 지울 수 없습니다.</p>
            <div className="flex flex-wrap gap-2 mb-3">
                <select aria-label="기록 종류" value={group} onChange={(e) => setGroup(e.target.value)} className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white">
                    <option value="">모든 종류</option>
                    {AUDIT_GROUPS.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
                </select>
                <input aria-label="한 사람 이름" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="한 사람 이름" className="px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                <button onClick={load} className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-semibold">새로 고침</button>
            </div>
            {error && <p className="text-sm text-red-600 mb-3" role="alert">{error}</p>}
            <p className="text-sm text-slate-500 mb-2">
                {rows ? `${shown.length}건${total > rows.length ? ` (전체 ${total}건 중 최근 ${rows.length}건에서 찾음)` : ''}` : '불러오는 중…'}
            </p>
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 max-h-[65vh] overflow-y-auto" aria-label="변경 기록 목록">
                <div className="hidden md:grid grid-cols-[9.5rem_7rem_13rem_1fr] gap-3 px-4 py-2 bg-slate-50 text-slate-500 text-sm font-medium sticky top-0">
                    <span>언제</span><span>누가</span><span>무엇을</span><span>내용</span>
                </div>
                <ul className="divide-y divide-slate-100">
                    {shown.map(row => {
                        const text = auditText(row);
                        return (
                            <li key={row.id} className="px-4 py-2.5 text-sm md:grid md:grid-cols-[9.5rem_7rem_13rem_1fr] md:gap-3">
                                <span className="text-slate-500 whitespace-nowrap">{toKSTMinuteString(new Date(row.createdAt))}</span>
                                <span className="text-slate-700 ml-2 md:ml-0">{row.actorName || '-'}</span>
                                <span className="block font-semibold text-slate-900 mt-1 md:mt-0">{text.what}</span>
                                <span className="block text-slate-600 break-words">{text.detail}</span>
                            </li>
                        );
                    })}
                    {rows && shown.length === 0 && <li className="px-4 py-6 text-center text-slate-400 text-sm">해당하는 기록이 없습니다.</li>}
                </ul>
            </div>
        </div>
    );
};

export default AssetAuditLogPage;
