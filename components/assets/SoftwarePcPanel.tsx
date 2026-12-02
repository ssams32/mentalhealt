import React, { useState } from 'react';
import { Monitor, Plus, ShieldAlert } from 'lucide-react';
import { KIND_LABEL, SOFTWARE_KINDS, SoftwareInstall, SoftwareLicense, SoftwarePc, licenseState, pcRows } from '../../utils/softwareView';
import { softwareApi } from './assetApi';
import { ExpiryText, Field, FieldsForm, Values, valuesOf } from './softwareForms';

const PC_FIELDS: Field[] = [
    { key: 'name', label: 'PC 이름', required: true, placeholder: '예: PC-01, 상담실 PC' },
    { key: 'userName', label: '사용자' },
    { key: 'place', label: '설치 장소', placeholder: '예: 1층 사무실' },
    { key: 'model', label: '제조사·모델', placeholder: '예: 삼성 DM500' },
    { key: 'cpu', label: 'CPU', placeholder: '예: i5-12400' },
    { key: 'memory', label: '메모리', placeholder: '예: 16GB' },
    { key: 'storage', label: '저장장치', placeholder: '예: SSD 512GB' },
    { key: 'purchasedOn', label: '구입일', type: 'date' },
    { key: 'notes', label: '비고', wide: true },
];

const specOf = (pc: SoftwarePc) => [pc.cpu, pc.memory, pc.storage].filter(Boolean).join(' · ');
const softwareName = (license: SoftwareLicense) => [license.name, license.version].filter(Boolean).join(' ');

interface Props {
    pcs: SoftwarePc[];
    licenses: SoftwareLicense[];
    installs: SoftwareInstall[];
    today: string;
    canWrite: boolean;
    run: (action: () => Promise<string>) => Promise<void>;
}

const SoftwarePcPanel: React.FC<Props> = ({ pcs, licenses, installs, today, canWrite, run }) => {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [form, setForm] = useState<{ id: string | null; values: Values } | null>(null);
    const [toInstall, setToInstall] = useState({ licenseId: '', installedOn: '' });
    const rows = pcRows(pcs, licenses, installs);
    const selected = rows.find(row => row.pc.id === selectedId) || null;
    const countOf = (licenseId: string) => installs.filter(install => install.licenseId === licenseId).length;

    const save = () => form && run(async () => {
        const saved = (await softwareApi(form.id ? `/pcs/${form.id}` : '/pcs', form.id ? 'PATCH' : 'POST', form.values)).data;
        setForm(null);
        setSelectedId(saved.id);
        return form.id ? `"${saved.name}"을(를) 고쳤습니다.` : `"${saved.name}"을(를) 등록했습니다. 아래에서 깔려 있는 소프트웨어를 추가하세요.`;
    });
    const remove = (pc: SoftwarePc) => {
        if (!window.confirm(`"${pc.name}"을(를) PC 대장에서 뺄까요? 이 PC의 설치 기록도 함께 지워집니다.`)) return;
        run(async () => { await softwareApi(`/pcs/${pc.id}`, 'DELETE'); setSelectedId(null); return `"${pc.name}"을(를) 뺐습니다.`; });
    };
    const addInstall = (pc: SoftwarePc) => run(async () => {
        await softwareApi('/installs', 'POST', { licenseId: toInstall.licenseId, pcId: pc.id, installedOn: toInstall.installedOn });
        setToInstall({ licenseId: '', installedOn: '' });
        return '설치 기록을 추가했습니다.';
    });
    const removeInstall = (installId: string, name: string) => run(async () => { await softwareApi(`/installs/${installId}`, 'DELETE'); return `"${name}" 설치 기록을 뺐습니다.`; });

    const installedIds = selected ? new Set(SOFTWARE_KINDS.flatMap(kind => selected.byKind[kind].map(item => item.license.id))) : new Set<string>();
    const cell = (items: Array<{ license: SoftwareLicense }>) => items.map(item => softwareName(item.license)).join(', ') || '-';

    return (
        <div className="space-y-3">
            {canWrite && !form && <button onClick={() => setForm({ id: null, values: valuesOf(PC_FIELDS) })} className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold flex items-center gap-1"><Plus size={14} />PC 등록</button>}
            {form && <FieldsForm title={form.id ? 'PC 고치기' : 'PC 등록'} fields={PC_FIELDS} values={form.values} submitLabel={form.id ? '저장' : '등록'} onChange={(values) => setForm({ ...form, values })} onSubmit={save} onCancel={() => setForm(null)} />}

            <div className="bg-white rounded-2xl border border-slate-200 max-h-[55vh] overflow-y-auto" aria-label="PC 목록">
                {rows.length === 0 && <p className="p-5 text-sm text-slate-500">등록된 PC가 없습니다. "PC 등록"으로 시작하세요.</p>}
                <ul className="md:hidden divide-y divide-slate-100">
                    {rows.map(row => (
                        <li key={row.pc.id}>
                            <button type="button" onClick={() => setSelectedId(row.pc.id)} className={`w-full text-left p-3 ${row.pc.id === selectedId ? 'bg-orange-50' : ''}`}>
                                <span className="block font-semibold text-slate-900">{row.pc.name}{row.pc.userName ? <span className="font-normal text-slate-500"> · {row.pc.userName}</span> : null}</span>
                                <span className="block text-xs text-slate-600">{[row.pc.place, specOf(row.pc)].filter(Boolean).join(' · ') || '사양 미입력'}</span>
                                <span className="block text-xs text-slate-500">{SOFTWARE_KINDS.flatMap(kind => row.byKind[kind].map(item => softwareName(item.license))).join(', ') || '설치 기록 없음'}</span>
                                {row.lacksAntivirus && <span className="text-xs font-bold text-rose-700">백신 없음</span>}
                            </button>
                        </li>
                    ))}
                </ul>
                {rows.length > 0 && (
                    <table className="hidden md:table w-full text-sm">
                        <thead className="bg-slate-50 text-slate-500 sticky top-0">
                            <tr>
                                {['PC 이름', '사용자', '설치 장소', '사양', ...SOFTWARE_KINDS.map(kind => KIND_LABEL[kind])].map(title => <th key={title} className="text-left px-3 py-2.5 font-medium">{title}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(row => (
                                <tr key={row.pc.id} onClick={() => setSelectedId(row.pc.id)} className={`border-t border-slate-100 hover:bg-orange-50 cursor-pointer ${row.pc.id === selectedId ? 'bg-orange-50' : ''}`}>
                                    <td className="px-3 py-2.5 font-semibold text-slate-900">{row.pc.name}</td>
                                    <td className="px-3 py-2.5 text-slate-600">{row.pc.userName || '-'}</td>
                                    <td className="px-3 py-2.5 text-slate-600">{row.pc.place || '-'}</td>
                                    <td className="px-3 py-2.5 text-slate-600">{specOf(row.pc) || '-'}</td>
                                    {SOFTWARE_KINDS.map(kind => (
                                        <td key={kind} className="px-3 py-2.5 text-slate-600">
                                            {kind === 'ANTIVIRUS' && row.lacksAntivirus ? <span className="font-bold text-rose-700">없음</span> : cell(row.byKind[kind])}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>

            {selected && (
                <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3" aria-label="PC 상세">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                            <h3 className="font-bold text-slate-900 flex items-center gap-1.5"><Monitor size={16} className="text-slate-500" />{selected.pc.name}</h3>
                            <p className="text-sm text-slate-600 mt-1">
                                {[selected.pc.userName && `사용자: ${selected.pc.userName}`, selected.pc.place && `장소: ${selected.pc.place}`, selected.pc.model && `모델: ${selected.pc.model}`,
                                    selected.pc.cpu && `CPU: ${selected.pc.cpu}`, selected.pc.memory && `메모리: ${selected.pc.memory}`, selected.pc.storage && `저장장치: ${selected.pc.storage}`,
                                    selected.pc.purchasedOn && `구입일: ${selected.pc.purchasedOn}`].filter(Boolean).join(' · ') || '사양이 아직 적혀 있지 않습니다.'}
                            </p>
                            {selected.pc.notes && <p className="text-sm text-slate-600">비고: {selected.pc.notes}</p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {canWrite && <button onClick={() => setForm({ id: selected.pc.id, values: valuesOf(PC_FIELDS, selected.pc) })} className="px-3 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold">고치기</button>}
                            {canWrite && <button onClick={() => remove(selected.pc)} className="px-3 py-2 rounded-xl bg-red-50 text-red-700 text-sm font-semibold">대장에서 빼기</button>}
                            <button onClick={() => setSelectedId(null)} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">닫기</button>
                        </div>
                    </div>
                    {selected.lacksAntivirus && <p className="flex items-center gap-1.5 text-sm font-bold text-rose-700"><ShieldAlert size={16} />이 PC에는 백신 설치 기록이 없습니다.</p>}
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl" aria-label="이 PC에 깔린 소프트웨어">
                        {SOFTWARE_KINDS.flatMap(kind => selected.byKind[kind]).map(item => {
                            const state = licenseState(item.license, countOf(item.license.id), today);
                            return (
                                <li key={item.installId} className="px-3 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span className="text-xs font-bold text-slate-500 w-16">{KIND_LABEL[item.license.kind]}</span>
                                    <span className="font-semibold text-slate-900">{softwareName(item.license)}</span>
                                    <ExpiryText expiresOn={item.license.expiresOn} expiry={state.expiry} daysLeft={state.daysLeft} />
                                    {canWrite && <button onClick={() => removeInstall(item.installId, softwareName(item.license))} className="ml-auto text-xs text-slate-400 hover:text-red-600">빼기</button>}
                                </li>
                            );
                        })}
                        {installedIds.size === 0 && <li className="px-3 py-3 text-sm text-slate-400">설치 기록이 없습니다.</li>}
                    </ul>
                    {canWrite && (
                        <div className="flex flex-wrap items-end gap-2">
                            <label className="text-xs font-semibold text-slate-700 flex-1 min-w-[12rem]">깔려 있는 소프트웨어 추가
                                <select aria-label="추가할 소프트웨어" value={toInstall.licenseId} onChange={(e) => setToInstall({ ...toInstall, licenseId: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                                    <option value="">소프트웨어 고르기</option>
                                    {licenses.filter(license => !installedIds.has(license.id)).map(license => {
                                        const state = licenseState(license, countOf(license.id), today);
                                        return <option key={license.id} value={license.id}>[{KIND_LABEL[license.kind]}] {softwareName(license)}{state.remaining === null ? '' : ` (남은 수량 ${state.remaining})`}</option>;
                                    })}
                                </select>
                            </label>
                            <label className="text-xs font-semibold text-slate-700">설치일
                                <input type="date" aria-label="설치일" value={toInstall.installedOn} onChange={(e) => setToInstall({ ...toInstall, installedOn: e.target.value })} className="mt-1 block px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white" />
                            </label>
                            <button disabled={!toInstall.licenseId} onClick={() => addInstall(selected.pc)} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40">추가</button>
                            {licenses.length === 0 && <span className="text-xs text-amber-700 basis-full">먼저 "소프트웨어 대장"에서 소프트웨어를 등록해 주세요.</span>}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default SoftwarePcPanel;
