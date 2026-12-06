import React, { useState } from 'react';
import { Download, Monitor, Plus, RefreshCw, ScanSearch, ShieldAlert } from 'lucide-react';
import { BrowserSpecs, specsFrom } from '../../utils/browserSpecs';
import { toKSTDateString } from '../../utils/date';
import { KIND_LABEL, SOFTWARE_KINDS, SoftwareInstall, SoftwareLicense, SoftwarePc, licenseForDetectedOs, licenseState, pcRows } from '../../utils/softwareView';
import { softwareApi } from './assetApi';
import { ExpiryText, Field, FieldsForm, Values, valuesOf } from './softwareForms';
import SoftwarePcPrograms from './SoftwarePcPrograms';

const PC_FIELDS: Field[] = [
    { key: 'name', label: 'PC 이름', required: true, placeholder: '예: PC-01, 상담실 PC' },
    { key: 'userName', label: '사용자' },
    { key: 'place', label: '설치 장소', placeholder: '예: 1층 사무실' },
    { key: 'model', label: '제조사·모델', placeholder: '예: 삼성 DM500' },
    { key: 'os', label: '운영체제', placeholder: '예: 윈도우 11' },
    { key: 'cpu', label: 'CPU', placeholder: '예: i5-12400' },
    { key: 'memory', label: '메모리', placeholder: '예: 16GB' },
    { key: 'storage', label: '저장장치', placeholder: '예: SSD 512GB' },
    { key: 'graphics', label: '그래픽카드' },
    { key: 'purchasedOn', label: '구입일', type: 'date' },
    { key: 'notes', label: '비고', wide: true },
];

const NEW_PC = '';
const MEMORY_SIZES = ['4GB', '8GB', '16GB', '32GB', '64GB'];

function specsOfThisBrowser(): BrowserSpecs {
    const gl = document.createElement('canvas').getContext('webgl');
    const unmasked = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl ? String(gl.getParameter(unmasked ? unmasked.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : null;
    return specsFrom({ userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency, renderer });
}

const specOf = (pc: SoftwarePc) => [pc.cpu, pc.memory, pc.storage].filter(Boolean).join(' · ');
const softwareName = (license: SoftwareLicense) => [license.name, license.version].filter(Boolean).join(' ');

interface Props {
    pcs: SoftwarePc[];
    licenses: SoftwareLicense[];
    installs: SoftwareInstall[];
    today: string;
    canWrite: boolean;
    myName: string;
    run: (action: () => Promise<string>) => Promise<void>;
}

const SoftwarePcPanel: React.FC<Props> = ({ pcs, licenses, installs, today, canWrite, myName, run }) => {
    const [report, setReport] = useState<{ specs: BrowserSpecs; pcId: string; name: string; memory: string; software: Record<string, boolean> } | null>(null);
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
    const softwareOn = (pcId: string, specs: BrowserSpecs) => {
        const onPc = new Set(installs.filter(install => install.pcId === pcId).map(install => install.licenseId));
        const hasOs = licenses.some(license => license.kind === 'OS' && onPc.has(license.id));
        const guessedOs = hasOs ? null : licenseForDetectedOs(specs.os, licenses);
        return Object.fromEntries(licenses.map(license => [license.id, onPc.has(license.id) || license.id === guessedOs]));
    };
    const memoryOf = (pcId: string) => MEMORY_SIZES.find(size => size === pcs.find(pc => pc.id === pcId)?.memory) || '';
    const startReport = () => {
        const specs = specsOfThisBrowser();
        const pcId = pcs.find(pc => pc.userName === myName)?.id || NEW_PC;
        setReport({ specs, pcId, name: `${myName} PC`, memory: memoryOf(pcId), software: softwareOn(pcId, specs) });
    };
    const sendReport = () => report && run(async () => {
        const { os, cpu, graphics } = report.specs;
        const sent = await softwareApi('/pcs/self-report', 'POST', { ...(report.pcId ? { pcId: report.pcId } : { name: report.name }), os, cpu, graphics, memory: report.memory, software: report.software });
        setReport(null);
        setSelectedId(sent.data.id);
        const changed = [sent.addedCount ? `소프트웨어 ${sent.addedCount}개를 추가` : '', sent.removedCount ? `${sent.removedCount}개를 뺌` : ''].filter(Boolean).join(', ');
        return `"${sent.data.name}"에 사양을 넣었습니다.${changed ? ` (${changed})` : ''} CPU 이름·저장장치는 브라우저가 알려 주지 않아 ${canWrite ? '"고치기"에서 직접 적어 주세요.' : '관리자나 팀장이 직접 적어야 합니다.'}`;
    });
    const helperQuery = report ? new URLSearchParams(report.pcId ? { pcId: report.pcId } : { name: report.name.trim() }).toString() : '';
    const helperLink = report ? `/api/software/helper${helperQuery ? `?${helperQuery}` : ''}` : '';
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
            <div className="flex flex-wrap gap-2">
                {canWrite && !form && <button onClick={() => setForm({ id: null, values: valuesOf(PC_FIELDS) })} className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold flex items-center gap-1"><Plus size={14} />PC 등록</button>}
                {!report && <button onClick={startReport} className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold flex items-center gap-1"><ScanSearch size={14} />내 PC 사양 자동 입력</button>}
            </div>
            {report && (
                <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 space-y-3" aria-label="내 PC 사양 자동 입력">
                    <h3 className="font-bold text-slate-900">지금 쓰고 있는 이 컴퓨터에서 읽은 사양</h3>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                        <dt className="font-semibold text-slate-600">운영체제</dt><dd className="text-slate-900">{report.specs.os || '알 수 없음'}</dd>
                        <dt className="font-semibold text-slate-600">CPU</dt><dd className="text-slate-900">{report.specs.cpu || '알 수 없음'}</dd>
                        <dt className="font-semibold text-slate-600">그래픽카드</dt><dd className="text-slate-900 break-words">{report.specs.graphics || '알 수 없음'}</dd>
                    </dl>
                    <p className="text-xs text-slate-600">브라우저로는 여기까지만 알 수 있습니다. 메모리와 깔려 있는 소프트웨어는 아래에서 골라 주세요.</p>
                    {report.specs.isPhone ? (
                        <p className="text-sm font-bold text-rose-700" role="alert">지금은 휴대폰이나 태블릿으로 접속하셨습니다. 등록할 PC에서 이 단추를 눌러 주세요.</p>
                    ) : (<>
                        <label className="block text-xs font-bold text-slate-700">메모리(램)
                            <select aria-label="메모리(램)" value={report.memory} onChange={(e) => setReport({ ...report, memory: e.target.value })} className="mt-1 block px-3 py-2 border border-slate-300 rounded-xl text-sm font-normal bg-white">
                                <option value="">모르겠음 (나중에 입력)</option>
                                {MEMORY_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
                            </select>
                            <span className="block mt-1 font-normal text-slate-500">확인 방법: 키보드에서 Ctrl + Shift + Esc를 눌러 작업 관리자를 열고 "성능 → 메모리"를 보면 오른쪽 위에 크기가 나옵니다.</span>
                        </label>
                        <fieldset className="rounded-xl bg-white border border-indigo-100 p-3" aria-label="이 PC에 깔려 있는 소프트웨어">
                            <legend className="text-xs font-bold text-slate-700 px-1">이 PC에 깔려 있는 소프트웨어를 체크해 주세요</legend>
                            <p className="text-xs text-slate-500 mb-2">깔려 있는 프로그램은 브라우저가 알 수 없어 직접 체크해야 합니다.</p>
                            <div className="flex flex-wrap gap-x-5 gap-y-2">
                                {SOFTWARE_KINDS.flatMap(kind => licenses.filter(license => license.kind === kind)).map(license => (
                                    <label key={license.id} className="flex items-center gap-1.5 text-sm text-slate-800">
                                        <input type="checkbox" checked={Boolean(report.software[license.id])} onChange={(e) => setReport({ ...report, software: { ...report.software, [license.id]: e.target.checked } })} />
                                        <span className="text-xs font-bold text-slate-500">{KIND_LABEL[license.kind]}</span>{softwareName(license)}
                                    </label>
                                ))}
                                {licenses.length === 0 && <span className="text-xs text-amber-700">소프트웨어 대장에 등록된 것이 없습니다. 관리자가 먼저 등록하면 여기서 체크할 수 있습니다.</span>}
                            </div>
                        </fieldset>
                        <div className="flex flex-wrap items-end gap-2">
                            <label className="text-xs font-semibold text-slate-700">어느 PC인가요?
                                <select aria-label="어느 PC인가요" value={report.pcId} onChange={(e) => setReport({ ...report, pcId: e.target.value, memory: memoryOf(e.target.value), software: softwareOn(e.target.value, report.specs) })} className="mt-1 block px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                                    <option value={NEW_PC}>새 PC로 등록</option>
                                    {rows
                                        .filter(row => canWrite || Boolean(myName && row.pc.userName && row.pc.userName.trim().toLowerCase() === myName.trim().toLowerCase()))
                                        .map(row => <option key={row.pc.id} value={row.pc.id}>{row.pc.name}{row.pc.userName ? ` (${row.pc.userName})` : ''}</option>)}
                                </select>
                            </label>
                            {report.pcId === NEW_PC && (
                                <label className="text-xs font-semibold text-slate-700">새 PC 이름
                                    <input aria-label="새 PC 이름" value={report.name} onChange={(e) => setReport({ ...report, name: e.target.value })} className="mt-1 block px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white" />
                                </label>
                            )}
                            <button onClick={sendReport} disabled={report.pcId === NEW_PC && !report.name.trim()} className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold disabled:opacity-40">PC 대장에 넣기</button>
                        </div>
                        {report.specs.os.startsWith('Windows') && (
                            <div className="rounded-xl bg-white border border-indigo-100 p-3 space-y-2" aria-label="도우미 파일로 자세히 읽기">
                                <p className="text-sm font-bold text-slate-800">더 자세히: CPU 이름·램·디스크·깔린 프로그램까지 한 번에 읽기</p>
                                <ol className="text-xs text-slate-600 list-decimal pl-5 space-y-0.5">
                                    <li>아래 단추로 도우미 파일을 내려받아 더블클릭합니다.</li>
                                    <li>"Windows의 PC 보호" 창이 뜨면 "추가 정보"를 누른 뒤 "실행"을 누릅니다.</li>
                                    <li>검은 창에 "완료"가 나오면 이 화면에서 "새로 고침"을 누릅니다.</li>
                                </ol>
                                <p className="text-xs text-slate-500">파일은 30분 동안 한 번만 쓸 수 있습니다. 읽은 내용은 센터 서버로만 보내며, 문서나 개인 파일은 읽지 않습니다. 메모장으로 열면 하는 일을 볼 수 있습니다.</p>
                                <div className="flex flex-wrap gap-2">
                                    <a href={helperLink} download="pc-spec-helper.bat" className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold flex items-center gap-1"><Download size={14} />도우미 파일 내려받기</a>
                                    <button onClick={() => run(async () => '새로 고쳤습니다. 도우미 파일을 실행했다면 PC 목록에서 확인하세요.')} className="px-4 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-semibold flex items-center gap-1"><RefreshCw size={14} />새로 고침</button>
                                </div>
                            </div>
                        )}
                    </>)}
                    <button onClick={() => setReport(null)} className="text-xs font-semibold text-slate-500">닫기</button>
                </div>
            )}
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
                                {['PC 이름', '사용자', '설치 장소', '사양', ...SOFTWARE_KINDS.map(kind => KIND_LABEL[kind])].map(title => <th key={title} className="text-left px-3 py-2.5 font-medium whitespace-nowrap">{title}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(row => (
                                <tr key={row.pc.id} onClick={() => setSelectedId(row.pc.id)} className={`border-t border-slate-100 hover:bg-orange-50 cursor-pointer ${row.pc.id === selectedId ? 'bg-orange-50' : ''}`}>
                                    <td className="px-3 py-2.5 font-semibold text-slate-900 whitespace-nowrap">{row.pc.name}</td>
                                    <td className="px-3 py-2.5 text-slate-600">{row.pc.userName || '-'}</td>
                                    <td className="px-3 py-2.5 text-slate-600">{row.pc.place || '-'}</td>
                                    <td className="px-3 py-2.5 text-slate-600">{specOf(row.pc) || '-'}</td>
                                    {SOFTWARE_KINDS.map(kind => (
                                        <td key={kind} className="px-3 py-2.5 text-slate-600">
                                            {kind === 'ANTIVIRUS' && row.lacksAntivirus ? <span className="font-bold text-rose-700 whitespace-nowrap">없음</span> : cell(row.byKind[kind])}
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
                                    selected.pc.os && `운영체제: ${selected.pc.os}`, selected.pc.cpu && `CPU: ${selected.pc.cpu}`, selected.pc.memory && `메모리: ${selected.pc.memory}`,
                                    selected.pc.storage && `저장장치: ${selected.pc.storage}`, selected.pc.graphics && `그래픽카드: ${selected.pc.graphics}`,
                                    selected.pc.purchasedOn && `구입일: ${selected.pc.purchasedOn}`].filter(Boolean).join(' · ') || '사양이 아직 적혀 있지 않습니다.'}
                            </p>
                            {selected.pc.detectedAt && <p className="text-xs text-slate-500">자동 입력: {toKSTDateString(new Date(selected.pc.detectedAt))} · {selected.pc.detectedBy}{selected.pc.computerName ? ` · 윈도우에 적힌 이름 ${selected.pc.computerName}` : ''}</p>}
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
                    <SoftwarePcPrograms pcId={selected.pc.id} version={selected.pc.detectedAt || ''} />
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
