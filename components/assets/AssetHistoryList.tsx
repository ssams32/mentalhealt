import React, { useEffect, useState } from 'react';
import { toKSTMinuteString } from '../../utils/date';
import { assetApi } from './assetApi';
import { RESULT_LABEL } from './assetText';

interface HistoryEntry {
    kind: 'location' | 'survey';
    at: string;
    by: string | null;
    reason?: string;
    roomName?: string | null;
    furnitureName?: string | null;
    planName?: string | null;
    resultStatus?: string;
    approvalStatus?: string;
}

const MOVE_REASON: Record<string, string> = {
    ASSET_CREATED: '등록',
    ASSET_UPDATED: '위치 변경',
    LOCATION_SET: '위치 변경',
    IMPORT_PLACEMENT: '엑셀로 등록',
    INVENTORY_APPROVED: '재물조사 결과로 위치 변경',
};

const sentenceOf = (entry: HistoryEntry) => (entry.kind === 'location'
    ? `${MOVE_REASON[entry.reason || ''] || '위치 변경'} → ${[entry.roomName, entry.furnitureName].filter(Boolean).join(' · ') || '위치 미정'}`
    : `${entry.planName || '재물조사'}: ${RESULT_LABEL[entry.resultStatus || ''] || '확인'}${entry.approvalStatus === 'PENDING' ? ' (관리자 확인 전)' : ''}`);

const AssetHistoryList: React.FC<{ assetId: string; version: string }> = ({ assetId, version }) => {
    const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        let current = true;
        setEntries(null);
        setError('');
        assetApi(`/assets/${assetId}/history`)
            .then(history => { if (current) setEntries(history.data); })
            .catch((e: Error) => { if (current) setError(e.message); });
        return () => { current = false; };
    }, [assetId, version]);

    return (
        <section aria-label="비품 이력">
            <h3 className="text-sm font-bold text-slate-700">이력</h3>
            {error && <p className="text-sm text-red-600 mt-1" role="alert">{error}</p>}
            {!entries && !error && <p className="text-sm text-slate-400 mt-1">불러오는 중…</p>}
            {entries && entries.length === 0 && <p className="text-sm text-slate-400 mt-1">아직 기록이 없습니다.</p>}
            {entries && entries.length > 0 && (
                <ul className="mt-1 max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                    {entries.map((entry, index) => (
                        <li key={index} className="px-3 py-2 text-sm flex flex-wrap gap-x-3">
                            <span className="text-slate-500 whitespace-nowrap">{toKSTMinuteString(new Date(entry.at))}</span>
                            <span className="text-slate-800 font-medium">{sentenceOf(entry)}</span>
                            {entry.by && <span className="text-slate-500">{entry.by}</span>}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
};

export default AssetHistoryList;
