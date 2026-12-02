import React, { useEffect, useState } from 'react';
import { toKSTDateString } from '../../utils/date';
import { softwareApi } from './assetApi';

interface ProgramList { at: string; antivirus: string[]; programs: Array<{ name: string; version: string }>; }

const SoftwarePcPrograms: React.FC<{ pcId: string; version: string }> = ({ pcId, version }) => {
    const [list, setList] = useState<ProgramList | null>(null);
    const [error, setError] = useState('');
    const [query, setQuery] = useState('');

    useEffect(() => {
        let current = true;
        setList(null);
        setError('');
        softwareApi(`/pcs/${pcId}/programs`)
            .then(found => { if (current) setList(found.data); })
            .catch((e: Error) => { if (current) setError(e.message); });
        return () => { current = false; };
    }, [pcId, version]);

    if (error) return <p className="text-sm text-red-600" role="alert">{error}</p>;
    if (!list) return null;
    const needle = query.trim().toLowerCase();
    const shown = list.programs.filter(program => !needle || program.name.toLowerCase().includes(needle));

    return (
        <details className="rounded-xl border border-slate-200 p-3" aria-label="깔려 있는 프로그램">
            <summary className="text-sm font-semibold text-slate-700 cursor-pointer">
                도우미 파일이 읽은 프로그램 {list.programs.length}개 <span className="font-normal text-slate-500">({toKSTDateString(new Date(list.at))} 기준)</span>
            </summary>
            {list.antivirus.length > 0 && <p className="text-sm text-slate-600 mt-2">윈도우가 알려 준 백신: {list.antivirus.join(', ')}</p>}
            <input aria-label="프로그램 찾기" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="프로그램 이름으로 찾기" className="mt-2 w-full px-3 py-2 border border-slate-300 rounded-xl text-sm" />
            <ul className="mt-2 max-h-64 overflow-y-auto divide-y divide-slate-100">
                {shown.map(program => (
                    <li key={`${program.name}\n${program.version}`} className="py-1.5 text-sm flex justify-between gap-3">
                        <span className="text-slate-800 break-words min-w-0">{program.name}</span>
                        <span className="text-xs text-slate-500 shrink-0">{program.version}</span>
                    </li>
                ))}
                {shown.length === 0 && <li className="py-2 text-sm text-slate-400">찾는 프로그램이 없습니다.</li>}
            </ul>
        </details>
    );
};

export default SoftwarePcPrograms;
