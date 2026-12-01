import React, { useCallback, useEffect, useState } from 'react';
import { User } from '../../types';
import { assetApi } from './assetApi';
import { CategoryItem, RoomItem } from './assetText';

const AssetPlacesPanel: React.FC<{ currentUser: User; onChanged: () => void }> = ({ currentUser, onChanged }) => {
    const [rooms, setRooms] = useState<RoomItem[]>([]);
    const [categories, setCategories] = useState<CategoryItem[]>([]);
    const [roomName, setRoomName] = useState('');
    const [categoryName, setCategoryName] = useState('');
    const [categoryCode, setCategoryCode] = useState('');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const isAdmin = currentUser.role === 'admin';

    const load = useCallback(async () => {
        const [roomList, categoryList] = await Promise.all([assetApi('/spaces?kind=room'), assetApi('/categories')]);
        setRooms(roomList.data || []);
        setCategories(categoryList.data || []);
    }, []);

    useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

    const run = async (action: () => Promise<string>) => {
        setError(''); setMessage('');
        try {
            setMessage(await action());
            await load();
            onChanged();
        } catch (e: any) {
            setError(e.message);
        }
    };

    const addRoom = (e: React.FormEvent) => {
        e.preventDefault();
        run(async () => { await assetApi('/rooms', 'POST', { name: roomName }); setRoomName(''); return `"${roomName.trim()}" 사무실을 추가했습니다.`; });
    };
    const renameRoom = (room: RoomItem) => {
        const next = window.prompt('사무실 이름', room.name);
        if (!next || !next.trim() || next.trim() === room.name) return;
        run(async () => { await assetApi(`/spaces/${room.id}`, 'PATCH', { name: next.trim() }); return '이름을 바꿨습니다.'; });
    };
    const removeRoom = (room: RoomItem) => {
        if (!window.confirm(`"${room.name}" 사무실을 목록에서 뺄까요? 이 사무실에 있던 비품은 "있는 곳"이 비게 됩니다.`)) return;
        run(async () => { await assetApi(`/spaces/${room.id}`, 'DELETE'); return `"${room.name}" 사무실을 뺐습니다.`; });
    };
    const editCategory = (category: CategoryItem) => {
        const name = window.prompt('분류 이름', category.name);
        if (!name || !name.trim()) return;
        const code = window.prompt('분류 기호 (자동 자산번호의 앞머리)', category.code);
        if (!code || !code.trim() || (name.trim() === category.name && code.trim() === category.code)) return;
        run(async () => { await assetApi(`/categories/${category.id}`, 'PATCH', { name: name.trim(), code: code.trim() }); return '분류를 고쳤습니다. 이미 붙은 자산번호는 바뀌지 않습니다.'; });
    };
    const removeCategory = (category: CategoryItem) => {
        if (!window.confirm(`"${category.name}" 분류를 뺄까요? 이 분류의 비품은 "분류 없음"이 됩니다.`)) return;
        run(async () => `"${category.name}" 분류를 뺐습니다. 비품 ${(await assetApi(`/categories/${category.id}`, 'DELETE')).clearedCount}개가 "분류 없음"이 되었습니다.`);
    };
    const addCategory = (e: React.FormEvent) => {
        e.preventDefault();
        run(async () => {
            await assetApi('/categories', 'POST', { name: categoryName, code: categoryCode.trim() || categoryName.trim() });
            setCategoryName(''); setCategoryCode('');
            return `"${categoryName.trim()}" 분류를 추가했습니다.`;
        });
    };

    const field = 'px-3 py-2 border border-slate-300 rounded-xl text-sm';
    const addButton = 'px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold disabled:opacity-50';

    return (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-5">
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            {message && <p className="text-sm text-green-700" role="status">{message}</p>}
            {!isAdmin && <p className="text-sm text-slate-500">사무실과 분류는 관리자가 추가할 수 있습니다.</p>}

            <section aria-label="사무실">
                <h2 className="font-bold text-slate-900">사무실 (비품이 있는 곳)</h2>
                <p className="text-sm text-slate-500 mt-1">비품을 등록하거나 재물조사를 할 때 고르는 장소입니다. 예: 1층 사무실, 상담실 1, 프로그램실, 창고</p>
                {isAdmin && (
                    <form onSubmit={addRoom} className="flex flex-wrap gap-2 mt-3">
                        <input aria-label="사무실 이름" value={roomName} onChange={(e) => setRoomName(e.target.value)} placeholder="사무실 이름" className={`${field} w-64`} />
                        <button type="submit" disabled={!roomName.trim()} className={addButton}>사무실 추가</button>
                    </form>
                )}
                <ul className="flex flex-wrap gap-2 mt-3">
                    {rooms.map(room => (
                        <li key={room.id} className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-1.5 text-sm font-semibold text-slate-800">
                            {room.name}
                            {isAdmin && <button onClick={() => renameRoom(room)} className="text-xs font-normal text-slate-500 hover:text-orange-600">이름 변경</button>}
                            {isAdmin && <button onClick={() => removeRoom(room)} className="text-xs font-normal text-slate-500 hover:text-red-600">빼기</button>}
                        </li>
                    ))}
                    {rooms.length === 0 && <li className="text-sm text-slate-400">아직 사무실이 없습니다.</li>}
                </ul>
            </section>

            <section aria-label="분류">
                <h2 className="font-bold text-slate-900">분류</h2>
                <p className="text-sm text-slate-500 mt-1">분류 기호는 자동으로 붙는 자산번호의 앞머리가 됩니다. 예: 기호가 PC이면 PC-2026-001</p>
                {isAdmin && (
                    <form onSubmit={addCategory} className="flex flex-wrap gap-2 mt-3">
                        <input aria-label="분류 이름" value={categoryName} onChange={(e) => setCategoryName(e.target.value)} placeholder="분류 이름 (예: 컴퓨터)" className={`${field} w-56`} />
                        <input aria-label="분류 기호" value={categoryCode} onChange={(e) => setCategoryCode(e.target.value)} placeholder="기호 (예: PC, 비우면 이름)" className={`${field} w-56`} />
                        <button type="submit" disabled={!categoryName.trim()} className={addButton}>분류 추가</button>
                    </form>
                )}
                <ul className="flex flex-wrap gap-2 mt-3">
                    {categories.map(category => (
                        <li key={category.id} className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-1.5 text-sm font-semibold text-slate-800">
                            {category.name} <span className="font-mono text-xs font-normal text-slate-500">{category.code}</span>
                            {isAdmin && <button onClick={() => editCategory(category)} className="text-xs font-normal text-slate-500 hover:text-orange-600">고치기</button>}
                            {isAdmin && <button onClick={() => removeCategory(category)} className="text-xs font-normal text-slate-500 hover:text-red-600">빼기</button>}
                        </li>
                    ))}
                    {categories.length === 0 && <li className="text-sm text-slate-400">아직 분류가 없습니다.</li>}
                </ul>
            </section>
        </div>
    );
};

export default AssetPlacesPanel;
