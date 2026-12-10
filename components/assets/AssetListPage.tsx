import React, { useState, useEffect, useCallback, useRef } from 'react';
import { User } from '../../types';
import AssetOfficeMap from './AssetOfficeMap';
import AssetLabelsPage from './AssetLabelsPage';
import AssetPlacesPanel from './AssetPlacesPanel';
import { assetApi } from './assetApi';
import { AssetItem, CategoryItem, RoomItem, STATUS_LABEL } from './assetText';
import { canTransitionOperationalStatus } from '../../utils/assetStateMachines';
import AssetInventoryPage from './AssetInventoryPage';
import AssetDataPage from './AssetDataPage';
import AssetDashboard from './AssetDashboard';
import AssetAuditLogPage from './AssetAuditLogPage';
import AssetHistoryList from './AssetHistoryList';
import AssetPhoto from './AssetPhoto';
import SoftwarePage from './SoftwarePage';
import { AssetSort, EVERYTHING, NO_ROOM, assetsInView } from '../../utils/assetListView';

const EMPTY_FORM = { name: '', categoryId: '', roomId: '', quantity: '1', assetNumber: '', manufacturer: '', modelName: '', acquisitionDate: '', acquisitionCost: '', custodianName: '', deputyCustodianName: '', notes: '' };
const SORTS: Array<[AssetSort, string]> = [['number', '자산번호 순'], ['name', '품명 순'], ['newest', '최근 등록 순']];
const plainNumber = (text: string) => text.replace(/[^0-9.]/g, '');
const peopleOf = (asset: AssetItem) => (asset.custodianName || asset.deputyCustodianName ? `${asset.custodianName || '-'} / ${asset.deputyCustodianName || '-'}` : '-');

type EditForm = { name: string; assetNumber: string; categoryId: string; roomId: string; operationalStatus: string; manufacturer: string; modelName: string; serialNumber: string; acquisitionDate: string; acquisitionCost: string; custodianName: string; deputyCustodianName: string; notes: string };

const editFormOf = (asset: AssetItem): EditForm => ({
    name: asset.name, assetNumber: asset.assetNumber, categoryId: asset.categoryId || '', roomId: asset.location?.roomId || '',
    operationalStatus: asset.operationalStatus, manufacturer: asset.manufacturer || '', modelName: asset.modelName || '',
    serialNumber: asset.serialNumber || '', acquisitionDate: asset.acquisitionDate || '', acquisitionCost: asset.acquisitionCost == null ? '' : String(asset.acquisitionCost),
    custodianName: asset.custodianName || '', deputyCustodianName: asset.deputyCustodianName || '', notes: asset.notes || '',
});

const AssetListPage: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const [assets, setAssets] = useState<AssetItem[]>([]);
    const [categories, setCategories] = useState<CategoryItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [query, setQuery] = useState('');
    const [searching, setSearching] = useState(false);
    const [selected, setSelected] = useState<AssetItem | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [rooms, setRooms] = useState<RoomItem[]>([]);
    const [form, setForm] = useState(EMPTY_FORM);
    const [formError, setFormError] = useState('');
    const [formMessage, setFormMessage] = useState('');
    const [edit, setEdit] = useState<EditForm | null>(null);
    const [editError, setEditError] = useState('');
    const [tab, setTab] = useState<'list' | 'map' | 'qr' | 'inventory' | 'software' | 'places' | 'data' | 'dashboard' | 'auditlog'>('list');
    const [picked, setPicked] = useState<string[]>([]);
    const [people, setPeople] = useState({ custodianName: '', deputyCustodianName: '' });
    const [peopleMessage, setPeopleMessage] = useState('');
    const [view, setView] = useState(EVERYTHING);
    const detail = useRef<HTMLDivElement>(null);

    const canWrite = currentUser.role === 'admin' || currentUser.role === 'manager';
    const canDelete = currentUser.role === 'admin';
    const fieldClass = 'mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl text-sm';

    const loadList = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [assetList, categoryList, roomList] = await Promise.all([assetApi('/assets'), assetApi('/categories'), assetApi('/spaces?kind=room')]);
            setAssets(assetList.data || []);
            setCategories(categoryList.data || []);
            setRooms(roomList.data || []);
        } catch (e: any) {
            setError(e.message || '자산 목록을 불러오지 못했습니다.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { if (tab === 'list') loadList(); }, [tab, loadList]);

    const handleSearch = async () => {
        if (!query.trim()) { setSearching(false); loadList(); return; }
        setSearching(true);
        setError('');
        try {
            const res = await fetch(`/api/assets-v2/assets/search?q=${encodeURIComponent(query.trim())}`, { credentials: 'include' });
            if (!res.ok) throw new Error('검색에 실패했습니다.');
            const json = await res.json();
            setAssets(json.data || []);
        } catch (e: any) {
            setError(e.message || '검색에 실패했습니다.');
        }
    };

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError('');
        setFormMessage('');
        try {
            const { roomId, quantity, ...fields } = form;
            const created: AssetItem[] = (await assetApi('/assets', 'POST', { ...fields, acquisitionCost: plainNumber(fields.acquisitionCost), quantity: Number(quantity), location: roomId ? { roomId } : undefined })).created;
            if (currentUser.role === 'admin') await assetApi('/qr-codes/issue-missing', 'POST', {});
            const numbers = created.length > 1 ? `${created[0].assetNumber} ~ ${created[created.length - 1].assetNumber}` : created[0].assetNumber;
            setFormMessage(`"${form.name}" ${created.length}개를 등록했습니다 (${numbers}). 같은 분류·사무실로 이어서 등록할 수 있습니다.`);
            setForm({ ...EMPTY_FORM, categoryId: form.categoryId, roomId: form.roomId, custodianName: form.custodianName, deputyCustodianName: form.deputyCustodianName });
            loadList();
        } catch (e: any) {
            setFormError(e.message || '자산 생성에 실패했습니다.');
        }
    };

    const select = (asset: AssetItem | null) => { setSelected(asset); setEdit(null); setEditError(''); };
    const selectedId = selected?.id;
    useEffect(() => { if (selectedId) detail.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [selectedId]);
    const replaceAsset = (saved: AssetItem) => { setAssets(current => current.map(a => (a.id === saved.id ? saved : a))); setSelected(saved); };

    const listed = assetsInView(assets, view);
    const pickedShown = listed.filter(a => picked.includes(a.id));
    const allPicked = listed.length > 0 && pickedShown.length === listed.length;
    const togglePick = (id: string) => setPicked(picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id]);
    const setPeopleOfPicked = async (event: React.FormEvent) => {
        event.preventDefault();
        setError(''); setPeopleMessage('');
        try {
            const names = { custodianName: people.custodianName.trim(), deputyCustodianName: people.deputyCustodianName.trim() };
            const shownIds = new Set(pickedShown.map(a => a.id));
            const saved = await assetApi('/assets/custodians', 'POST', { assetIds: [...shownIds], ...names });
            const changed = Object.fromEntries(Object.entries(names).filter(([, name]) => name));
            setAssets(assets.map(a => (shownIds.has(a.id) ? { ...a, ...changed } : a)));
            if (selected && shownIds.has(selected.id)) setSelected({ ...selected, ...changed });
            setPicked(picked.filter(id => !shownIds.has(id)));
            setPeopleMessage(`비품 ${saved.updatedCount}개의 관리책임자를 넣었습니다.`);
        } catch (e: any) {
            setError(e.message);
        }
    };
    const handleSaveEdit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selected || !edit) return;
        setEditError('');
        try {
            const { roomId, ...fields } = edit;
            const roomChanged = roomId !== (selected.location?.roomId || '');
            const saved: AssetItem = (await assetApi(`/assets/${selected.id}`, 'PATCH', { ...fields, acquisitionCost: plainNumber(fields.acquisitionCost), ...(roomChanged ? { location: { roomId: roomId || undefined } } : {}) })).data;
            select(saved);
            loadList();
        } catch (err: any) {
            setEditError(err.message);
        }
    };

    const handleDelete = async (id: string) => {
        if (!window.confirm('이 비품을 목록에서 뺄까요? 기록은 지워지지 않고 보관됩니다.')) return;
        try {
            const res = await fetch(`/api/assets-v2/assets/${id}`, {
                method: 'DELETE',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: '목록 페이지에서 삭제' }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.error || '삭제에 실패했습니다.');
            select(null);
            loadList();
        } catch (e: any) {
            setError(e.message || '삭제에 실패했습니다.');
        }
    };

    return (
        <div className="flex-1 w-full min-h-0 overflow-y-auto">
        <div className={`p-4 md:p-6 mx-auto ${tab === 'map' ? 'max-w-[100rem]' : 'max-w-6xl'}`}>
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 mb-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h1 className="text-xl font-bold text-slate-900">자산 관리</h1>
                        <p className="text-sm text-slate-500 mt-1">비품을 등록하고 QR 라벨을 붙여, 휴대폰으로 찍어 재물조사를 합니다.</p>
                    </div>
                    {canWrite && tab === 'list' && (
                        <button onClick={() => setShowForm(!showForm)} className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold hover:bg-orange-700">
                            {showForm ? '등록 닫기' : '+ 비품 등록'}
                        </button>
                    )}
                </div>

                <div className="flex flex-wrap gap-2 mt-4">
                    {([
                        ['list', '비품 목록'],
                        ['map', '사무실 배치'],
                        ['qr', 'QR 라벨'],
                        ['inventory', '재물조사'],
                        ['software', 'PC·소프트웨어'],
                        ['places', '사무실·분류'],
                        ['data', '엑셀'],
                        ['dashboard', '현황'],
                        ...(canDelete ? [['auditlog', '변경 기록']] : []),
                    ] as Array<[typeof tab, string]>).map(([key, label]) => (
                        <button key={key} onClick={() => setTab(key)} className={`px-3 py-2 rounded-xl text-sm font-semibold ${tab === key ? 'bg-orange-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{label}</button>
                    ))}
                </div>

                {tab === 'map' && <div className="mt-4"><AssetOfficeMap currentUser={currentUser} onChanged={loadList} /></div>}
                {tab === 'qr' && <div className="mt-4"><AssetLabelsPage currentUser={currentUser} /></div>}
                {tab === 'places' && <div className="mt-4"><AssetPlacesPanel currentUser={currentUser} onChanged={loadList} /></div>}
                {tab === 'inventory' && <div className="mt-4"><AssetInventoryPage currentUser={currentUser} /></div>}
                {tab === 'software' && <div className="mt-4"><SoftwarePage currentUser={currentUser} /></div>}
                {tab === 'data' && <div className="mt-4"><AssetDataPage currentUser={currentUser} /></div>}
                {tab === 'dashboard' && <div className="mt-4"><AssetDashboard currentUser={currentUser} /></div>}
                {tab === 'auditlog' && <div className="mt-4"><AssetAuditLogPage currentUser={currentUser} /></div>}

                {tab === 'list' && (<div className="flex gap-2 mt-4">
                    <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleSearch(); }}
                        placeholder="자산번호·품명·관리책임자·사무실·자리·제조사·모델·시리얼 검색"
                        className="flex-1 px-3 py-2 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-200"
                    />
                    <button onClick={handleSearch} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold">검색</button>
                    {searching && <button onClick={() => { setQuery(''); setSearching(false); loadList(); }} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">전체 보기</button>}
                </div>)}
                {tab === 'list' && (
                    <div className="flex flex-wrap items-center gap-2 mt-2" aria-label="목록 고르기">
                        <select aria-label="사무실로 고르기" value={view.roomId} onChange={(e) => setView({ ...view, roomId: e.target.value })} className="px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                            <option value="">모든 사무실</option>
                            {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
                            <option value={NO_ROOM}>사무실 미정</option>
                        </select>
                        <select aria-label="분류로 고르기" value={view.categoryId} onChange={(e) => setView({ ...view, categoryId: e.target.value })} className="px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                            <option value="">모든 분류</option>
                            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        <select aria-label="상태로 고르기" value={view.status} onChange={(e) => setView({ ...view, status: e.target.value })} className="px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                            <option value="">모든 상태</option>
                            {Object.entries(STATUS_LABEL).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                        </select>
                        <select aria-label="정렬" value={view.sort} onChange={(e) => setView({ ...view, sort: e.target.value as AssetSort })} className="px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white">
                            {SORTS.map(([sort, label]) => <option key={sort} value={sort}>{label}</option>)}
                        </select>
                        <span className="text-sm text-slate-500" role="status">{listed.length}개{listed.length !== assets.length ? ` (전체 ${assets.length}개 중)` : ''}</span>
                    </div>
                )}
                {tab === 'list' && error && <p className="mt-3 text-sm text-red-600">{error}</p>}
            </div>

            {tab === 'list' && showForm && canWrite && (
                <form onSubmit={handleCreate} className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 mb-4 space-y-3" aria-label="비품 등록">
                    <h2 className="font-bold text-slate-900">비품 등록</h2>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <label className="text-sm text-slate-700 md:col-span-2">품명 *
                            <input required autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={fieldClass} placeholder="예: 노트북, 회의용 의자" />
                        </label>
                        <label className="text-sm text-slate-700">수량
                            <input type="number" min={1} max={50} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className={fieldClass} />
                        </label>
                        <label className="text-sm text-slate-700">분류
                            <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} className={`${fieldClass} bg-white`}>
                                <option value="">분류 없음</option>
                                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                        </label>
                        <label className="text-sm text-slate-700">있는 곳(사무실)
                            <select value={form.roomId} onChange={(e) => setForm({ ...form, roomId: e.target.value })} className={`${fieldClass} bg-white`}>
                                <option value="">정하지 않음</option>
                                {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
                            </select>
                        </label>
                        <label className="text-sm text-slate-700">취득일
                            <input type="date" value={form.acquisitionDate} onChange={(e) => setForm({ ...form, acquisitionDate: e.target.value })} className={fieldClass} />
                        </label>
                        <label className="text-sm text-slate-700">취득가(원)
                            <input inputMode="numeric" value={form.acquisitionCost} onChange={(e) => setForm({ ...form, acquisitionCost: e.target.value })} className={fieldClass} placeholder="예: 1,250,000" />
                        </label>
                        <label className="text-sm text-slate-700">자산번호
                            <input value={form.assetNumber} disabled={Number(form.quantity) > 1} onChange={(e) => setForm({ ...form, assetNumber: e.target.value })} className={`${fieldClass} disabled:bg-slate-100`} placeholder="비워 두면 자동으로 붙습니다" />
                        </label>
                        <label className="text-sm text-slate-700">제조사
                            <input value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} className={fieldClass} />
                        </label>
                        <label className="text-sm text-slate-700">모델명
                            <input value={form.modelName} onChange={(e) => setForm({ ...form, modelName: e.target.value })} className={fieldClass} />
                        </label>
                        <label className="text-sm text-slate-700">관리책임자(정)
                            <input value={form.custodianName} onChange={(e) => setForm({ ...form, custodianName: e.target.value })} className={fieldClass} placeholder="이름" />
                        </label>
                        <label className="text-sm text-slate-700">관리책임자(부)
                            <input value={form.deputyCustodianName} onChange={(e) => setForm({ ...form, deputyCustodianName: e.target.value })} className={fieldClass} placeholder="이름" />
                        </label>
                        <label className="text-sm text-slate-700 md:col-span-3">비고
                            <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={fieldClass} />
                        </label>
                    </div>
                    {(rooms.length === 0 || categories.length === 0) && <p className="text-xs text-amber-700">사무실이나 분류가 아직 없습니다. "사무실·분류" 탭에서 먼저 추가하면 고를 수 있습니다.</p>}
                    {formError && <p className="text-sm text-red-600" role="alert">{formError}</p>}
                    {formMessage && <p className="text-sm text-green-700" role="status">{formMessage}</p>}
                    <button type="submit" className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold hover:bg-orange-700">등록</button>
                </form>
            )}

            {tab === 'list' && peopleMessage && <p className="text-sm text-green-700 mb-2" role="status">{peopleMessage}</p>}
            {tab === 'list' && canWrite && pickedShown.length > 0 && (
                <form onSubmit={setPeopleOfPicked} className="bg-orange-50 border border-orange-200 rounded-2xl p-3 mb-3 flex flex-wrap items-end gap-2" aria-label="관리책임자 한꺼번에 넣기">
                    <span className="text-sm font-bold text-orange-900 self-center">고른 비품 {pickedShown.length}개</span>
                    <label className="text-xs font-semibold text-slate-700">관리책임자(정)
                        <input value={people.custodianName} onChange={(e) => setPeople({ ...people, custodianName: e.target.value })} className="mt-1 block w-32 px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white" placeholder="이름" />
                    </label>
                    <label className="text-xs font-semibold text-slate-700">관리책임자(부)
                        <input value={people.deputyCustodianName} onChange={(e) => setPeople({ ...people, deputyCustodianName: e.target.value })} className="mt-1 block w-32 px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white" placeholder="이름" />
                    </label>
                    <button type="submit" disabled={!people.custodianName.trim() && !people.deputyCustodianName.trim()} className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold disabled:opacity-40">한꺼번에 넣기</button>
                    <button type="button" onClick={() => setPicked([])} className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-600 text-sm">선택 풀기</button>
                    <span className="text-xs text-slate-500 basis-full">빈칸으로 둔 쪽은 지금 적혀 있는 이름을 그대로 둡니다.</span>
                </form>
            )}

            {tab === 'list' && (<div className="bg-white rounded-2xl shadow-sm border border-slate-200 max-h-[60vh] overflow-y-auto" aria-label="비품 목록">
                {loading ? (
                    <p className="p-5 text-sm text-slate-500">불러오는 중…</p>
                ) : assets.length === 0 ? (
                    <p className="p-5 text-sm text-slate-500">등록된 비품이 없습니다.</p>
                ) : listed.length === 0 ? (
                    <p className="p-5 text-sm text-slate-500">고른 조건에 맞는 비품이 없습니다.</p>
                ) : (<>
                    <ul className="md:hidden divide-y divide-slate-100">
                        {listed.map((a) => (
                            <li key={a.id} className={`flex items-start gap-3 p-3 ${selected?.id === a.id ? 'bg-orange-50' : ''}`}>
                                {canWrite && <input type="checkbox" className="mt-1.5" aria-label={`${a.name} ${a.assetNumber} 고르기`} checked={picked.includes(a.id)} onChange={() => togglePick(a.id)} />}
                                <button type="button" onClick={() => select(a)} className="flex-1 min-w-0 text-left">
                                    <span className="block font-semibold text-slate-900 break-words">{a.name}</span>
                                    <span className="block font-mono text-xs text-slate-500">{a.assetNumber}</span>
                                    <span className="block text-xs text-slate-600 mt-0.5">{[a.roomName || '사무실 미정', STATUS_LABEL[a.operationalStatus] || a.operationalStatus, a.categoryName].filter(Boolean).join(' · ')}</span>
                                    {peopleOf(a) !== '-' && <span className="block text-xs text-slate-500">관리책임자 {peopleOf(a)}</span>}
                                </button>
                            </li>
                        ))}
                    </ul>
                    <table className="hidden md:table w-full text-sm">
                        <thead className="bg-slate-50 text-slate-500 sticky top-0">
                            <tr>
                                {canWrite && <th className="px-3 py-3 w-10"><input type="checkbox" aria-label="보이는 비품 모두 고르기" checked={allPicked} onChange={() => setPicked(allPicked ? [] : listed.map(a => a.id))} /></th>}
                                <th className="text-left px-4 py-3 font-medium">자산번호</th>
                                <th className="text-left px-4 py-3 font-medium">품명</th>
                                <th className="text-left px-4 py-3 font-medium">분류</th>
                                <th className="text-left px-4 py-3 font-medium">상태</th>
                                <th className="text-left px-4 py-3 font-medium">있는 곳</th>
                                <th className="text-left px-4 py-3 font-medium">관리책임자 (정 / 부)</th>
                            </tr>
                        </thead>
                        <tbody>
                            {listed.map((a) => (
                                <tr key={a.id} onClick={() => select(a)} className={`border-t border-slate-100 hover:bg-orange-50 cursor-pointer ${selected?.id === a.id ? 'bg-orange-50' : ''}`}>
                                    {canWrite && <td className="px-3 py-3 text-center" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`${a.name} ${a.assetNumber} 고르기`} checked={picked.includes(a.id)} onChange={() => togglePick(a.id)} /></td>}
                                    <td className="px-4 py-3 font-mono text-xs">{a.assetNumber}</td>
                                    <td className="px-4 py-3 font-medium text-slate-900">{a.name}</td>
                                    <td className="px-4 py-3 text-slate-600">{a.categoryName || '-'}</td>
                                    <td className="px-4 py-3 text-slate-600">{STATUS_LABEL[a.operationalStatus] || a.operationalStatus}</td>
                                    <td className="px-4 py-3 text-slate-600">{a.roomName || '-'}</td>
                                    <td className="px-4 py-3 text-slate-600">{peopleOf(a)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </>)}
            </div>)}

            {tab === 'list' && selected && (
                <div ref={detail} className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 mt-4" aria-label="비품 상세">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                            <h2 className="font-bold text-slate-900">{selected.name} <span className="font-mono text-xs text-slate-500 ml-1">{selected.assetNumber}</span></h2>
                            <p className="text-sm text-slate-600 mt-2">
                                상태: {STATUS_LABEL[selected.operationalStatus] || selected.operationalStatus}
                                {selected.team ? ` · 팀: ${selected.team}` : ''}
                                {selected.manufacturer ? ` · 제조사: ${selected.manufacturer}` : ''}
                                {selected.modelName ? ` · 모델: ${selected.modelName}` : ''}
                                {selected.roomName ? ` · 사무실: ${selected.roomName}` : ''}
                                {selected.custodianName || selected.deputyCustodianName ? ` · 관리책임자: 정 ${selected.custodianName || '-'} / 부 ${selected.deputyCustodianName || '-'}` : ''}
                                {selected.acquisitionDate ? ` · 취득일: ${selected.acquisitionDate}` : ''}
                                {selected.acquisitionCost != null ? ` · 취득가: ${selected.acquisitionCost.toLocaleString('ko-KR')}원` : ''}
                            </p>
                            {selected.notes && <p className="text-sm text-slate-600 mt-1">비고: {selected.notes}</p>}
                        </div>
                        <div className="flex flex-wrap gap-2 shrink-0">
                            {canWrite && !edit && <button onClick={() => setEdit(editFormOf(selected))} className="px-3 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold">고치기</button>}
                            {canDelete && <button onClick={() => handleDelete(selected.id)} className="px-3 py-2 rounded-xl bg-red-50 text-red-700 text-sm font-semibold">목록에서 빼기</button>}
                            <button onClick={() => select(null)} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">닫기</button>
                        </div>
                    </div>
                    {edit && (
                        <form onSubmit={handleSaveEdit} className="mt-4 pt-4 border-t border-slate-100 space-y-3" aria-label="비품 고치기">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                <label className="text-sm text-slate-700 md:col-span-2">품명 *
                                    <input required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">자산번호 *
                                    <input required value={edit.assetNumber} onChange={(e) => setEdit({ ...edit, assetNumber: e.target.value })} className={`${fieldClass} font-mono`} />
                                </label>
                                <label className="text-sm text-slate-700">분류
                                    <select value={edit.categoryId} onChange={(e) => setEdit({ ...edit, categoryId: e.target.value })} className={`${fieldClass} bg-white`}>
                                        <option value="">분류 없음</option>
                                        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                    </select>
                                </label>
                                <label className="text-sm text-slate-700">있는 곳(사무실)
                                    <select value={edit.roomId} onChange={(e) => setEdit({ ...edit, roomId: e.target.value })} className={`${fieldClass} bg-white`}>
                                        <option value="">정하지 않음</option>
                                        {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
                                    </select>
                                </label>
                                <label className="text-sm text-slate-700">상태
                                    <select value={edit.operationalStatus} onChange={(e) => setEdit({ ...edit, operationalStatus: e.target.value })} className={`${fieldClass} bg-white`}>
                                        {Object.keys(STATUS_LABEL).filter((status) => canTransitionOperationalStatus(selected.operationalStatus as any, status as any)).map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
                                    </select>
                                </label>
                                <label className="text-sm text-slate-700">제조사
                                    <input value={edit.manufacturer} onChange={(e) => setEdit({ ...edit, manufacturer: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">모델·규격
                                    <input value={edit.modelName} onChange={(e) => setEdit({ ...edit, modelName: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">시리얼번호
                                    <input value={edit.serialNumber} onChange={(e) => setEdit({ ...edit, serialNumber: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">취득일
                                    <input type="date" value={edit.acquisitionDate} onChange={(e) => setEdit({ ...edit, acquisitionDate: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">취득가(원)
                                    <input inputMode="numeric" value={edit.acquisitionCost} onChange={(e) => setEdit({ ...edit, acquisitionCost: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">관리책임자(정)
                                    <input value={edit.custodianName} onChange={(e) => setEdit({ ...edit, custodianName: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700">관리책임자(부)
                                    <input value={edit.deputyCustodianName} onChange={(e) => setEdit({ ...edit, deputyCustodianName: e.target.value })} className={fieldClass} />
                                </label>
                                <label className="text-sm text-slate-700 md:col-span-2">비고
                                    <input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} className={fieldClass} />
                                </label>
                            </div>
                            {edit.roomId !== (selected.location?.roomId || '') && <p className="text-xs text-amber-700">사무실을 바꾸면 사무실 배치에서 정해 둔 자리(가구)는 풀립니다.</p>}
                            {editError && <p className="text-sm text-red-600" role="alert">{editError}</p>}
                            <div className="flex gap-2">
                                <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold">저장</button>
                                <button type="button" onClick={() => { setEdit(null); setEditError(''); }} className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">취소</button>
                            </div>
                        </form>
                    )}
                    <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-[minmax(0,20rem)_1fr] gap-4">
                        <AssetPhoto asset={selected} canChange={canWrite} onChanged={replaceAsset} />
                        <AssetHistoryList assetId={selected.id} version={`${selected.location?.roomId || ''}:${selected.location?.lastVerifiedAt || ''}`} />
                    </div>
                </div>
            )}
        </div>
        </div>
    );
};

export default AssetListPage;
