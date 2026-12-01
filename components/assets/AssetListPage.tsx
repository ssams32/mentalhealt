import React, { useState, useEffect, useCallback } from 'react';
import { User } from '../../types';
import AssetOfficeMap from './AssetOfficeMap';
import AssetLabelsPage from './AssetLabelsPage';
import AssetPlacesPanel from './AssetPlacesPanel';
import { assetApi } from './assetApi';
import { AssetItem, CategoryItem, RoomItem, STATUS_LABEL } from './assetText';
import AssetInventoryPage from './AssetInventoryPage';
import AssetDataPage from './AssetDataPage';
import AssetDashboard from './AssetDashboard';
import AssetAuditLogPage from './AssetAuditLogPage';

const EMPTY_FORM = { name: '', categoryId: '', roomId: '', quantity: '1', assetNumber: '', manufacturer: '', modelName: '', acquisitionDate: '', notes: '' };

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
    const [tab, setTab] = useState<'list' | 'map' | 'qr' | 'inventory' | 'places' | 'data' | 'dashboard' | 'auditlog'>('list');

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
            const created: AssetItem[] = (await assetApi('/assets', 'POST', { ...fields, quantity: Number(quantity), location: roomId ? { roomId } : undefined })).created;
            if (currentUser.role === 'admin') await assetApi('/qr-codes/issue-missing', 'POST', {});
            const numbers = created.length > 1 ? `${created[0].assetNumber} ~ ${created[created.length - 1].assetNumber}` : created[0].assetNumber;
            setFormMessage(`"${form.name}" ${created.length}개를 등록했습니다 (${numbers}). 같은 분류·사무실로 이어서 등록할 수 있습니다.`);
            setForm({ ...EMPTY_FORM, categoryId: form.categoryId, roomId: form.roomId });
            loadList();
        } catch (e: any) {
            setFormError(e.message || '자산 생성에 실패했습니다.');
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
            setSelected(null);
            loadList();
        } catch (e: any) {
            setError(e.message || '삭제에 실패했습니다.');
        }
    };

    return (
        <div className="p-4 md:p-6 max-w-6xl mx-auto">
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
                        ['places', '사무실·분류'],
                        ['data', '엑셀'],
                        ['dashboard', '현황'],
                        ...(canDelete ? [['auditlog', '변경 기록']] : []),
                    ] as Array<[typeof tab, string]>).map(([key, label]) => (
                        <button key={key} onClick={() => setTab(key)} className={`px-3 py-2 rounded-xl text-sm font-semibold ${tab === key ? 'bg-orange-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{label}</button>
                    ))}
                </div>

                {tab === 'map' && <div className="mt-4"><AssetOfficeMap currentUser={currentUser} /></div>}
                {tab === 'qr' && <div className="mt-4"><AssetLabelsPage currentUser={currentUser} /></div>}
                {tab === 'places' && <div className="mt-4"><AssetPlacesPanel currentUser={currentUser} onChanged={loadList} /></div>}
                {tab === 'inventory' && <div className="mt-4"><AssetInventoryPage currentUser={currentUser} /></div>}
                {tab === 'data' && <div className="mt-4"><AssetDataPage currentUser={currentUser} /></div>}
                {tab === 'dashboard' && <div className="mt-4"><AssetDashboard currentUser={currentUser} /></div>}
                {tab === 'auditlog' && <div className="mt-4"><AssetAuditLogPage currentUser={currentUser} /></div>}

                {tab === 'list' && (<div className="flex gap-2 mt-4">
                    <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleSearch(); }}
                        placeholder="자산번호·품명·제조사·모델·시리얼 검색"
                        className="flex-1 px-3 py-2 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-200"
                    />
                    <button onClick={handleSearch} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold">검색</button>
                    {searching && <button onClick={() => { setQuery(''); setSearching(false); loadList(); }} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">전체 보기</button>}
                </div>)}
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
                        <label className="text-sm text-slate-700">자산번호
                            <input value={form.assetNumber} disabled={Number(form.quantity) > 1} onChange={(e) => setForm({ ...form, assetNumber: e.target.value })} className={`${fieldClass} disabled:bg-slate-100`} placeholder="비워 두면 자동으로 붙습니다" />
                        </label>
                        <label className="text-sm text-slate-700">제조사
                            <input value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} className={fieldClass} />
                        </label>
                        <label className="text-sm text-slate-700">모델명
                            <input value={form.modelName} onChange={(e) => setForm({ ...form, modelName: e.target.value })} className={fieldClass} />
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

            {tab === 'list' && (<div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                {loading ? (
                    <p className="p-5 text-sm text-slate-500">불러오는 중…</p>
                ) : assets.length === 0 ? (
                    <p className="p-5 text-sm text-slate-500">등록된 비품이 없습니다.</p>
                ) : (
                    <table className="w-full text-sm">
                        <thead className="bg-slate-50 text-slate-500">
                            <tr>
                                <th className="text-left px-4 py-3 font-medium">자산번호</th>
                                <th className="text-left px-4 py-3 font-medium">품명</th>
                                <th className="text-left px-4 py-3 font-medium">분류</th>
                                <th className="text-left px-4 py-3 font-medium">상태</th>
                                <th className="text-left px-4 py-3 font-medium">있는 곳</th>
                            </tr>
                        </thead>
                        <tbody>
                            {assets.map((a) => (
                                <tr key={a.id} onClick={() => setSelected(a)} className="border-t border-slate-100 hover:bg-orange-50 cursor-pointer">
                                    <td className="px-4 py-3 font-mono text-xs">{a.assetNumber}</td>
                                    <td className="px-4 py-3 font-medium text-slate-900">{a.name}</td>
                                    <td className="px-4 py-3 text-slate-600">{a.categoryName || '-'}</td>
                                    <td className="px-4 py-3 text-slate-600">{STATUS_LABEL[a.operationalStatus] || a.operationalStatus}</td>
                                    <td className="px-4 py-3 text-slate-600">{a.roomName || '-'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>)}

            {tab === 'list' && selected && (
                <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 mt-4">
                    <div className="flex items-start justify-between gap-3">
                        <div>
                            <h2 className="font-bold text-slate-900">{selected.name} <span className="font-mono text-xs text-slate-500 ml-1">{selected.assetNumber}</span></h2>
                            <p className="text-sm text-slate-600 mt-2">
                                상태: {STATUS_LABEL[selected.operationalStatus] || selected.operationalStatus}
                                {selected.team ? ` · 팀: ${selected.team}` : ''}
                                {selected.manufacturer ? ` · 제조사: ${selected.manufacturer}` : ''}
                                {selected.modelName ? ` · 모델: ${selected.modelName}` : ''}
                                {selected.roomName ? ` · 사무실: ${selected.roomName}` : ''}
                            </p>
                            {selected.notes && <p className="text-sm text-slate-600 mt-1">비고: {selected.notes}</p>}
                        </div>
                        <div className="flex gap-2 shrink-0">
                            {canDelete && <button onClick={() => handleDelete(selected.id)} className="px-3 py-2 rounded-xl bg-red-50 text-red-700 text-sm font-semibold">목록에서 빼기</button>}
                            <button onClick={() => setSelected(null)} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm">닫기</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AssetListPage;
