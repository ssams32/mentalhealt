import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { mhisApi } from '../assets/assetApi';
import { ACTION_LABEL, FIXED_SOURCE, MhisAction, MhisField, MhisStep, MhisTemplate } from './mhisTypes';

const FIELD = 'px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white';

const stepFromLabel = (label: string, fields: MhisField[]): MhisStep => {
    const field = fields.find(f => label.replace(/\s/g, '').includes(f.label.replace(/\s/g, '')));
    return { label, action: field ? 'fill' : 'manual', source: field ? field.key : null, format: 'as-is', fixedValue: null };
};

const MhisTemplatesPanel: React.FC<{ showToast?: (message: string) => void }> = ({ showToast }) => {
    const [templates, setTemplates] = useState<MhisTemplate[]>([]);
    const [fields, setFields] = useState<MhisField[]>([]);
    const [selectedId, setSelectedId] = useState('');
    const [name, setName] = useState('');
    const [steps, setSteps] = useState<MhisStep[]>([]);
    const [bulk, setBulk] = useState('');
    const [error, setError] = useState('');

    const choose = useCallback((template?: MhisTemplate) => {
        setSelectedId(template?.id || '');
        setName(template?.name || '');
        setSteps(template?.steps.map(step => ({ ...step })) || []);
        setError('');
    }, []);

    const load = useCallback(async (keepId?: string) => {
        const [list, fieldList] = await Promise.all([mhisApi('/templates'), mhisApi('/fields')]);
        setTemplates(list.data);
        setFields(fieldList.data);
        choose(list.data.find((t: MhisTemplate) => t.id === keepId) || list.data[0]);
    }, [choose]);

    useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

    const run = async (action: () => Promise<string>) => {
        setError('');
        try { showToast?.(await action()); } catch (e: any) { setError(e.message); }
    };
    const change = (index: number, patch: Partial<MhisStep>) => setSteps(steps.map((step, i) => (i === index ? { ...step, ...patch } : step)));
    const move = (index: number, by: number) => {
        const to = index + by;
        if (to < 0 || to >= steps.length) return;
        const next = [...steps];
        [next[index], next[to]] = [next[to], next[index]];
        setSteps(next);
    };
    const addBulk = () => {
        const labels = bulk.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        setSteps([...steps, ...labels.map(label => stepFromLabel(label, fields))]);
        setBulk('');
    };
    const save = () => run(async () => {
        await mhisApi(`/templates/${selectedId}`, 'PUT', { name, steps });
        await load(selectedId);
        return `"${name}" 칸 순서를 저장했습니다.`;
    });
    const addScreen = () => {
        const screen = window.prompt('새 화면 이름 (예: 개별 프로그램)');
        if (screen?.trim()) run(async () => { const created = (await mhisApi('/templates', 'POST', { name: screen.trim() })).data; await load(created.id); return `"${created.name}" 화면을 추가했습니다.`; });
    };
    const removeScreen = () => {
        if (window.confirm(`"${name}" 화면과 칸 순서를 지울까요?`)) run(async () => { await mhisApi(`/templates/${selectedId}`, 'DELETE'); await load(); return '화면을 지웠습니다.'; });
    };

    return (
        <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6 mb-4" aria-label="MHIS 칸 순서">
            <h3 className="text-lg font-black text-slate-900">MHIS 채우기 칸 순서</h3>
            <p className="text-xs font-bold text-slate-400 mt-1">
                MHIS 화면에서 첫 칸을 누르고 Tab을 누를 때마다 커서가 가는 순서대로 적습니다. 직원이 "MHIS에 채우기"를 누르면 PC 도우미가 이 순서로 칸을 채우고, 저장은 직원이 직접 합니다.
            </p>
            {error && <p className="text-sm text-red-600 mt-3" role="alert">{error}</p>}
            <div className="flex flex-wrap items-center gap-2 mt-4">
                {templates.map(t => (
                    <button key={t.id} onClick={() => choose(t)} aria-pressed={t.id === selectedId}
                        className={`px-3 py-1.5 rounded-xl text-sm font-bold ${t.id === selectedId ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>
                        {t.name} <span className="font-semibold opacity-60">{t.steps.length}칸</span>
                    </button>
                ))}
                <button onClick={addScreen} className="px-3 py-1.5 rounded-xl text-sm font-bold bg-white border border-slate-200 text-slate-600 flex items-center gap-1"><Plus size={14} />화면 추가</button>
            </div>

            {selectedId && (
                <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <label className="text-sm font-bold text-slate-700">화면 이름 <input aria-label="화면 이름" value={name} onChange={(e) => setName(e.target.value)} className={`${FIELD} ml-1`} /></label>
                        <button onClick={removeScreen} className="ml-auto text-xs font-bold text-slate-400 hover:text-rose-600">이 화면 지우기</button>
                    </div>
                    <div className="max-h-[28rem] overflow-y-auto overflow-x-auto border border-slate-200 rounded-xl">
                        <table className="w-full text-sm min-w-[46rem]" aria-label="칸 순서">
                            <thead className="bg-slate-50 text-slate-500 sticky top-0">
                                <tr>{['순서', '칸 이름 (MHIS에 보이는 이름)', '하는 일', '넣을 값', '모양', ''].map(h => <th key={h} className="text-left px-2 py-2 font-medium whitespace-nowrap">{h}</th>)}</tr>
                            </thead>
                            <tbody>
                                {steps.map((step, index) => (
                                    <tr key={index} className="border-t border-slate-100">
                                        <td className="px-2 py-1.5 text-slate-500">{index + 1}</td>
                                        <td className="px-2 py-1.5"><input aria-label={`${index + 1}번 칸 이름`} value={step.label} onChange={(e) => change(index, { label: e.target.value })} className={`${FIELD} w-full`} /></td>
                                        <td className="px-2 py-1.5">
                                            <select aria-label={`${index + 1}번 하는 일`} value={step.action} onChange={(e) => change(index, { action: e.target.value as MhisAction, source: e.target.value === 'fill' ? step.source || fields[0]?.key : null })} className={FIELD}>
                                                {(Object.keys(ACTION_LABEL) as MhisAction[]).map(action => <option key={action} value={action}>{ACTION_LABEL[action]}</option>)}
                                            </select>
                                        </td>
                                        <td className="px-2 py-1.5">
                                            {step.action === 'fill' && (
                                                <div className="flex gap-1">
                                                    <select aria-label={`${index + 1}번 넣을 값`} value={step.source || ''} onChange={(e) => change(index, { source: e.target.value })} className={FIELD}>
                                                        {fields.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
                                                        <option value={FIXED_SOURCE}>고정 글자</option>
                                                    </select>
                                                    {step.source === FIXED_SOURCE && <input aria-label={`${index + 1}번 고정 글자`} value={step.fixedValue || ''} onChange={(e) => change(index, { fixedValue: e.target.value })} placeholder="늘 넣을 글자" className={`${FIELD} w-32`} />}
                                                </div>
                                            )}
                                        </td>
                                        <td className="px-2 py-1.5">
                                            {step.action === 'fill' && (
                                                <select aria-label={`${index + 1}번 모양`} value={step.format} onChange={(e) => change(index, { format: e.target.value as MhisStep['format'] })} className={FIELD}>
                                                    <option value="as-is">그대로</option>
                                                    <option value="digits">숫자만</option>
                                                </select>
                                            )}
                                        </td>
                                        <td className="px-2 py-1.5 whitespace-nowrap">
                                            <button onClick={() => move(index, -1)} aria-label={`${index + 1}번 위로`} className="p-1 text-slate-400 hover:text-slate-700"><ArrowUp size={14} /></button>
                                            <button onClick={() => move(index, 1)} aria-label={`${index + 1}번 아래로`} className="p-1 text-slate-400 hover:text-slate-700"><ArrowDown size={14} /></button>
                                            <button onClick={() => setSteps(steps.filter((_, i) => i !== index))} aria-label={`${index + 1}번 빼기`} className="p-1 text-slate-400 hover:text-rose-600"><Trash2 size={14} /></button>
                                        </td>
                                    </tr>
                                ))}
                                {steps.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">아직 칸이 없습니다. 아래에 칸 이름을 순서대로 넣어 주세요.</td></tr>}
                            </tbody>
                        </table>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                        <label className="text-xs font-bold text-slate-600 flex-1 min-w-[16rem]">칸 이름을 한 줄에 하나씩 넣어 한꺼번에 추가 (이름이 같은 의뢰 항목은 자동으로 연결)
                            <textarea aria-label="칸 이름 여러 줄" value={bulk} onChange={(e) => setBulk(e.target.value)} rows={3} placeholder={'성명\n생년월일\n성별\n연락처'} className={`${FIELD} w-full mt-1`} />
                        </label>
                        <button onClick={addBulk} disabled={!bulk.trim()} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-bold disabled:opacity-40">추가</button>
                        <button onClick={() => setSteps([...steps, { label: '', action: 'skip', source: null, format: 'as-is', fixedValue: null }])} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-bold">빈 칸 하나 추가</button>
                        <button onClick={save} className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-bold">저장</button>
                    </div>
                </div>
            )}
        </section>
    );
};

export default MhisTemplatesPanel;
