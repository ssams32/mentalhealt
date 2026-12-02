import React, { useState } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import { KIND_LABEL, SOFTWARE_KINDS, SoftwareInstall, SoftwareLicense, SoftwarePc, licenseState } from '../../utils/softwareView';
import { softwareApi } from './assetApi';
import { ExpiryText, Field, FieldsForm, Values, valuesOf } from './softwareForms';

const LICENSE_FIELDS: Field[] = [
    { key: 'kind', label: '종류', type: 'select', required: true, options: SOFTWARE_KINDS.map(kind => [kind, KIND_LABEL[kind]]) },
    { key: 'name', label: '이름', required: true, placeholder: '예: 윈도우 11, V3, 한글, MS 오피스' },
    { key: 'version', label: '버전', placeholder: '예: 2022, Pro' },
    { key: 'seats', label: '보유 수량', type: 'number', placeholder: '비우면 제한 없음' },
    { key: 'purchasedOn', label: '구입일', type: 'date' },
    { key: 'expiresOn', label: '만료일 (없으면 비움)', type: 'date' },
    { key: 'vendor', label: '구입처' },
    { key: 'notes', label: '비고', wide: true },
];
const KEY_FIELD: Field = { key: 'productKey', label: '제품키 (관리자만 보임)', wide: true };

const softwareName = (license: SoftwareLicense) => [license.name, license.version].filter(Boolean).join(' ');
const seatsText = (installed: number, seats: number | null) => (seats === null ? `${installed}대 설치 (제한 없음)` : `${installed} / ${seats}`);

interface Props {
    pcs: SoftwarePc[];
    licenses: SoftwareLicense[];
    installs: SoftwareInstall[];
    today: string;
    canWrite: boolean;
    isAdmin: boolean;
    run: (action: () => Promise<string>) => Promise<void>;
}

const SoftwareLicensePanel: React.FC<Props> = ({ pcs, licenses, installs, today, canWrite, isAdmin, run }) => {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [form, setForm] = useState<{ id: string | null; values: Values } | null>(null);
    const [keyShown, setKeyShown] = useState(false);
    const [toInstall, setToInstall] = useState({ pcId: '', installedOn: '' });
    const fields = isAdmin ? [...LICENSE_FIELDS.slice(0, -1), KEY_FIELD, LICENSE_FIELDS[LICENSE_FIELDS.length - 1]] : LICENSE_FIELDS;
    const order = (license: SoftwareLicense) => SOFTWARE_KINDS.indexOf(license.kind);
    const listed = [...licenses].sort((a, b) => order(a) - order(b) || softwareName(a).localeCompare(softwareName(b), 'ko', { numeric: true }));
    const installsOf = (licenseId: string) => installs.filter(install => install.licenseId === licenseId);
    const stateOf = (license: SoftwareLicense) => licenseState(license, installsOf(license.id).length, today);
    const selected = licenses.find(license => license.id === selectedId) || null;
    const pcById = new Map(pcs.map(pc => [pc.id, pc]));
    const choose = (id: string | null) => { setSelectedId(id); setKeyShown(false); };

    const save = () => form && run(async () => {
        const saved = (await softwareApi(form.id ? `/licenses/${form.id}` : '/licenses', form.id ? 'PATCH' : 'POST', form.values)).data;
        setForm(null);
        choose(saved.id);
        return form.id ? `"${softwareName(saved)}"을(를) 고쳤습니다.` : `"${softwareName(saved)}"을(를) 등록했습니다.`;
    });
    const remove = (license: SoftwareLicense) => {
        const count = installsOf(license.id).length;
        if (!window.confirm(`"${softwareName(license)}"을(를) 대장에서 뺄까요?${count ? ` 설치 기록 ${count}건도 함께 지워집니다.` : ''}`)) return;
        run(async () => { await softwareApi(`/licenses/${license.id}`, 'DELETE'); choose(null); return `"${softwareName(license)}"을(를) 뺐습니다.`; });
    };
    const addInstall = (license: SoftwareLicense) => run(async () => {
        await softwareApi('/installs', 'POST', { licenseId: license.id, pcId: toInstall.pcId, installedOn: toInstall.installedOn });
        setToInstall({ pcId: '', installedOn: '' });
        return '설치 기록을 추가했습니다.';
    });
    const removeInstall = (install: SoftwareInstall) => run(async () => { await softwareApi(`/installs/${install.id}`, 'DELETE'); return `"${pcById.get(install.pcId)?.name || 'PC'}"의 설치 기록을 뺐습니다.`; });

    return (
        <div className="space-y-3">
            {canWrite && !form && <button onClick={() => setForm({ id: null, values: valuesOf(fields) })} className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold flex items-center gap-1"><Plus size={14} />소프트웨어 등록</button>}
            {form && <FieldsForm title={form.id ? '소프트웨어 고치기' : '소프트웨어 등록'} fields={fields} values={form.values} submitLabel={form.id ? '저장' : '등록'} onChange={(values) => setForm({ ...form, values })} onSubmit={save} onCancel={() => setForm(null)} />}

            <div className="bg-white rounded-2xl border border-slate-200 max-h-[55vh] overflow-y-auto" aria-label="소프트웨어 목록">
                {listed.length === 0 && <p className="p-5 text-sm text-slate-500">등록된 소프트웨어가 없습니다. "소프트웨어 등록"으로 시작하세요.</p>}
                <ul className="md:hidden divide-y divide-slate-100">
                    {listed.map(license => {
                        const state = stateOf(license);
                        return (
                            <li key={license.id}>
                                <button type="button" onClick={() => choose(license.id)} className={`w-full text-left p-3 ${license.id === selectedId ? 'bg-orange-50' : ''}`}>
                                    <span className="block text-xs font-bold text-slate-500">{KIND_LABEL[license.kind]}</span>
                                    <span className="block font-semibold text-slate-900">{softwareName(license)}</span>
                                    <span className={`block text-xs ${state.over ? 'font-bold text-rose-700' : 'text-slate-600'}`}>설치 {seatsText(state.installed, license.seats)}{state.over ? ' · 보유 수량 초과' : ''}</span>
                                    <ExpiryText expiresOn={license.expiresOn} expiry={state.expiry} daysLeft={state.daysLeft} />
                                </button>
                            </li>
                        );
                    })}
                </ul>
                {listed.length > 0 && (
                    <table className="hidden md:table w-full text-sm">
                        <thead className="bg-slate-50 text-slate-500 sticky top-0">
                            <tr>{['종류', '이름·버전', '설치 / 보유', '만료', '구입처', '제품키'].map(title => <th key={title} className="text-left px-3 py-2.5 font-medium">{title}</th>)}</tr>
                        </thead>
                        <tbody>
                            {listed.map(license => {
                                const state = stateOf(license);
                                return (
                                    <tr key={license.id} onClick={() => choose(license.id)} className={`border-t border-slate-100 hover:bg-orange-50 cursor-pointer ${license.id === selectedId ? 'bg-orange-50' : ''}`}>
                                        <td className="px-3 py-2.5 text-slate-600">{KIND_LABEL[license.kind]}</td>
                                        <td className="px-3 py-2.5 font-semibold text-slate-900">{softwareName(license)}</td>
                                        <td className={`px-3 py-2.5 ${state.over ? 'font-bold text-rose-700' : 'text-slate-600'}`}>{seatsText(state.installed, license.seats)}{state.over ? ' · 초과' : ''}</td>
                                        <td className="px-3 py-2.5"><ExpiryText expiresOn={license.expiresOn} expiry={state.expiry} daysLeft={state.daysLeft} /></td>
                                        <td className="px-3 py-2.5 text-slate-600">{license.vendor || '-'}</td>
                                        <td className="px-3 py-2.5 text-slate-600">{license.hasProductKey ? '있음' : '-'}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </div>

            {selected && (
                <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3" aria-label="소프트웨어 상세">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                            <h3 className="font-bold text-slate-900">{softwareName(selected)} <span className="text-xs font-semibold text-slate-500 ml-1">{KIND_LABEL[selected.kind]}</span></h3>
                            <p className="text-sm text-slate-600 mt-1">
                                {[`설치 ${seatsText(stateOf(selected).installed, selected.seats)}`, selected.purchasedOn && `구입일: ${selected.purchasedOn}`, selected.vendor && `구입처: ${selected.vendor}`].filter(Boolean).join(' · ')}
                                {' · '}<ExpiryText expiresOn={selected.expiresOn} expiry={stateOf(selected).expiry} daysLeft={stateOf(selected).daysLeft} />
                            </p>
                            {selected.notes && <p className="text-sm text-slate-600">비고: {selected.notes}</p>}
                            {isAdmin && selected.hasProductKey && (
                                <p className="text-sm text-slate-700 mt-1 flex flex-wrap items-center gap-2" aria-label="제품키">
                                    <KeyRound size={14} className="text-slate-500" />제품키:
                                    <span className="font-mono">{keyShown ? selected.productKey : '●●●●●-●●●●●'}</span>
                                    <button onClick={() => setKeyShown(!keyShown)} className="text-xs font-semibold text-orange-700">{keyShown ? '가리기' : '보기'}</button>
                                </p>
                            )}
                            {!isAdmin && selected.hasProductKey && <p className="text-xs text-slate-500 mt-1">제품키는 관리자만 볼 수 있습니다.</p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {canWrite && <button onClick={() => setForm({ id: selected.id, values: valuesOf(fields, selected) })} className="px-3 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold">고치기</button>}
                            {canWrite && <button onClick={() => remove(selected)} className="px-3 py-2 rounded-xl bg-red-50 text-red-700 text-sm font-semibold">대장에서 빼기</button>}
                            <button onClick={() => choose(null)} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">닫기</button>
                        </div>
                    </div>
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-56 overflow-y-auto" aria-label="설치된 PC">
                        {installsOf(selected.id).map(install => (
                            <li key={install.id} className="px-3 py-2 text-sm flex flex-wrap items-center gap-x-3">
                                <span className="font-semibold text-slate-900">{pcById.get(install.pcId)?.name || '(빠진 PC)'}</span>
                                <span className="text-slate-500">{pcById.get(install.pcId)?.userName || ''}</span>
                                {install.installedOn && <span className="text-xs text-slate-500">설치일 {install.installedOn}</span>}
                                {canWrite && <button onClick={() => removeInstall(install)} className="ml-auto text-xs text-slate-400 hover:text-red-600">빼기</button>}
                            </li>
                        ))}
                        {installsOf(selected.id).length === 0 && <li className="px-3 py-3 text-sm text-slate-400">아직 설치된 PC가 없습니다.</li>}
                    </ul>
                    {canWrite && (
                        <div className="flex flex-wrap items-end gap-2">
                            <label className="text-xs font-semibold text-slate-700 flex-1 min-w-[12rem]">설치된 PC 추가
                                <select aria-label="추가할 PC" value={toInstall.pcId} onChange={(e) => setToInstall({ ...toInstall, pcId: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                                    <option value="">PC 고르기</option>
                                    {pcs.filter(pc => !installsOf(selected.id).some(install => install.pcId === pc.id)).map(pc => <option key={pc.id} value={pc.id}>{pc.name}{pc.userName ? ` (${pc.userName})` : ''}</option>)}
                                </select>
                            </label>
                            <label className="text-xs font-semibold text-slate-700">설치일
                                <input type="date" aria-label="설치일" value={toInstall.installedOn} onChange={(e) => setToInstall({ ...toInstall, installedOn: e.target.value })} className="mt-1 block px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white" />
                            </label>
                            <button disabled={!toInstall.pcId} onClick={() => addInstall(selected)} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40">추가</button>
                            {pcs.length === 0 && <span className="text-xs text-amber-700 basis-full">먼저 "PC 대장"에서 PC를 등록해 주세요.</span>}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default SoftwareLicensePanel;
