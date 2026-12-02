import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Pencil, RotateCw, Save, Search, Smile, Sparkles, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { User } from '../../types';
import {
    FURNITURE_KINDS, FurnitureKind, LayoutObject, Level, ScenePart, WALL_HEIGHT,
    canPlace, elevationOf, facesOf, firstFreeCell, footprintOf, furnitureKind, levelOf, partsOf, sampleLayout, sceneOf, sceneParts,
} from '../../utils/officeScene';
import { apiClient } from '../../services/apiClient';
import { Avatar, avatarFromSeed, normalizeAvatar } from '../../utils/avatar';
import { assetApi } from './assetApi';
import { AssetItem, RoomItem } from './assetText';

const OfficeView3D = lazy(() => import('./three/OfficeView3D'));
const AvatarEditor = lazy(() => import('./three/AvatarEditor'));

interface PlacedAsset { id: string; name: string; assetNumber: string; furnitureId: string | null; }
interface RoomPerson { userId: string; name: string; avatar: Record<string, string> | null }
interface RoomLayout { gridWidth: number; gridDepth: number; objects: LayoutObject[]; assets: PlacedAsset[]; people: RoomPerson[]; }
interface Drag { id: string; startX: number; startY: number; cellX: number; cellY: number; }
type Found = { assetId: string; roomId: string; furnitureId: string | null };
type Project = (x: number, y: number, z?: number) => { sx: number; sy: number };

const ROOM_SIZE = { min: 4, max: 30 };
const ZOOM = { min: 0.6, max: 3, step: 0.2 };
const GROUPS = Array.from(new Set(FURNITURE_KINDS.map(kind => kind.group)));
const LEVELS: Array<[Level, string]> = [['floor', '바닥에'], ['top', '가구 위에'], ['under', '가구 밑에']];
const points = (corners: Array<{ sx: number; sy: number }>) => corners.map(c => `${c.sx},${c.sy}`).join(' ');

const PartFaces: React.FC<{ part: ScenePart; project: Project }> = ({ part, project }) => (
    <g stroke="#0f172a" strokeOpacity={0.28} strokeWidth={0.5} strokeLinejoin="round">
        {facesOf(part, project).map((face, index) => <polygon key={index} points={face.points} fill={face.fill} />)}
    </g>
);

const flatProject: Project = (x, y, z = 0) => ({ sx: (x - y) * 32, sy: (x + y) * 16 - z });

const KindPicture: React.FC<{ kind: FurnitureKind }> = ({ kind }) => {
    const parts = useMemo(() => partsOf({ id: kind.kind, kind: kind.kind, label: '', x: 0, y: 0, width: kind.width, depth: kind.depth, rotation: 0 }), [kind]);
    const left = -kind.depth * 32 - 3;
    const top = -kind.height - 3;
    return (
        <svg viewBox={`${left} ${top} ${(kind.width + kind.depth) * 32 + 6} ${(kind.width + kind.depth) * 16 + kind.height + 6}`} style={{ width: 56, height: 44 }} aria-hidden="true">
            {parts.map((part, index) => <PartFaces key={index} part={part} project={flatProject} />)}
        </svg>
    );
};

const AssetOfficeMap: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const [rooms, setRooms] = useState<RoomItem[]>([]);
    const [allAssets, setAllAssets] = useState<AssetItem[]>([]);
    const [roomId, setRoomId] = useState('');
    const [layout, setLayout] = useState<RoomLayout | null>(null);
    const [objects, setObjects] = useState<LayoutObject[]>([]);
    const [grid, setGrid] = useState({ width: 12, depth: 10 });
    const [editing, setEditing] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [found, setFound] = useState<Found | null>(null);
    const [query, setQuery] = useState('');
    const [assetToPlace, setAssetToPlace] = useState('');
    const [group, setGroup] = useState(GROUPS[0]);
    const [kindQuery, setKindQuery] = useState('');
    const [zoom, setZoom] = useState(1);
    const [showAllNames, setShowAllNames] = useState(false);
    const [view, setView] = useState<'3d' | '2d'>('3d');
    const [staff, setStaff] = useState<User[]>([]);
    const [myAvatar, setMyAvatar] = useState<Avatar | null>(null);
    const [dressing, setDressing] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const svgRef = useRef<SVGSVGElement>(null);
    const drag = useRef<Drag | null>(null);

    const isAdmin = currentUser.role === 'admin';
    const canMoveAssets = isAdmin || currentUser.role === 'manager';

    const loadAssets = useCallback(async () => setAllAssets((await assetApi('/assets')).data || []), []);
    const loadRoom = useCallback(async (id: string) => {
        const data: RoomLayout = (await assetApi(`/rooms/${id}/layout`)).data;
        setLayout(data);
        setObjects(data.objects);
        setGrid({ width: data.gridWidth, depth: data.gridDepth });
        setDirty(false);
    }, []);

    useEffect(() => {
        (async () => {
            const roomList: RoomItem[] = (await assetApi('/spaces?kind=room')).data || [];
            setRooms(roomList);
            if (roomList[0]) setRoomId(roomList[0].id);
            const saved = (await assetApi('/avatars/me')).data;
            setMyAvatar(saved ? normalizeAvatar(saved) : avatarFromSeed(String(currentUser.id)));
            if (currentUser.role === 'admin') setStaff((await apiClient.getUsers()).filter(user => (user.status || 'active') === 'active'));
            await loadAssets();
        })().catch((e: Error) => setError(e.message));
    }, [loadAssets, currentUser.id, currentUser.role]);

    useEffect(() => {
        if (!roomId) return;
        setSelectedId(null);
        setEditing(false);
        loadRoom(roomId).catch((e: Error) => setError(e.message));
    }, [roomId, loadRoom]);

    const run = async (action: () => Promise<string>) => {
        setError(''); setMessage('');
        try { setMessage(await action()); } catch (e: any) { setError(e.message); }
    };

    const scene = useMemo(() => sceneOf(grid.width, grid.depth), [grid]);
    const painted = useMemo(() => sceneParts(objects), [objects]);
    const objectById = useMemo(() => new Map(objects.map(object => [object.id, object])), [objects]);
    const selected = objects.find(o => o.id === selectedId) || null;
    const assetsOn = (furnitureId?: string | null) => (furnitureId ? (layout?.assets || []).filter(a => a.furnitureId === furnitureId) : []);
    const looseAssets = (layout?.assets || []).filter(a => !a.furnitureId);

    const change = (next: LayoutObject[]) => { setObjects(next); setDirty(true); };
    const update = (id: string, patch: Partial<LayoutObject>) => {
        const current = objects.find(o => o.id === id);
        if (!current) return;
        const candidate = { ...current, ...patch };
        if (!canPlace(candidate, objects, grid.width, grid.depth)) { setError('그렇게는 놓을 수 없습니다. 같은 높이의 다른 가구와 겹치거나 방 밖입니다.'); return; }
        setError('');
        change(objects.map(o => (o.id === id ? candidate : o)));
    };
    const addFurniture = (spec: FurnitureKind) => {
        const piece = { width: spec.width, depth: spec.depth, level: spec.level };
        const onSelected = selected && spec.level !== 'floor' && canPlace({ id: '', rotation: 0, ...piece, x: selected.x, y: selected.y }, objects, grid.width, grid.depth) ? { x: selected.x, y: selected.y } : null;
        const cell = onSelected || firstFreeCell(piece, objects, grid.width, grid.depth);
        if (!cell) { setError('빈 자리가 없습니다. 방 크기를 키우거나 가구를 옮겨 주세요.'); return; }
        setError('');
        const sameKind = objects.filter(o => o.kind === spec.kind).length;
        const added: LayoutObject = { id: crypto.randomUUID(), kind: spec.kind, label: `${spec.name} ${sameKind + 1}`, x: cell.x, y: cell.y, width: spec.width, depth: spec.depth, rotation: 0, level: spec.level };
        change([...objects, added]);
        setSelectedId(added.id);
    };
    const fillSample = () => {
        change(sampleLayout(grid.width, grid.depth).map(piece => ({ ...piece, id: crypto.randomUUID() })));
        setSelectedId(null);
        setMessage('샘플 배치를 넣었습니다. 옮기거나 빼서 우리 사무실에 맞게 고친 뒤 저장하세요.');
    };
    const resizeRoom = (key: 'width' | 'depth', value: number) => {
        const next = { ...grid, [key]: Math.max(ROOM_SIZE.min, Math.min(ROOM_SIZE.max, value || ROOM_SIZE.min)) };
        if (!objects.every(o => canPlace(o, objects, next.width, next.depth))) { setError('가구가 방 밖으로 나가게 됩니다. 가구를 먼저 옮겨 주세요.'); return; }
        setError('');
        setGrid(next);
        setDirty(true);
    };

    const save = () => run(async () => {
        const data: RoomLayout = (await assetApi(`/rooms/${roomId}/layout`, 'PUT', { gridWidth: grid.width, gridDepth: grid.depth, objects })).data;
        setLayout(data);
        setObjects(data.objects);
        setDirty(false);
        setEditing(false);
        return '사무실 배치를 저장했습니다.';
    });
    const cancelEdit = () => {
        if (dirty && !window.confirm('저장하지 않은 배치 변경을 버릴까요?')) return;
        setEditing(false);
        loadRoom(roomId).catch((e: Error) => setError(e.message));
    };

    const moveAsset = (assetId: string, furnitureId: string | null) => run(async () => {
        await assetApi(`/assets/${assetId}`, 'PATCH', { location: { roomId, furnitureId: furnitureId || undefined } });
        setAssetToPlace('');
        await Promise.all([loadRoom(roomId), loadAssets()]);
        return furnitureId ? '비품을 이 자리에 두었습니다.' : '비품을 이 자리에서 뺐습니다.';
    });

    const cellOfPointer = (event: React.PointerEvent) => {
        const rect = (svgRef.current as SVGSVGElement).getBoundingClientRect();
        const scale = scene.width / rect.width;
        return scene.pointAt((event.clientX - rect.left) * scale, (event.clientY - rect.top) * scale);
    };
    const onPointerDown = (event: React.PointerEvent, object: LayoutObject) => {
        setSelectedId(object.id);
        if (!editing) return;
        const cell = cellOfPointer(event);
        drag.current = { id: object.id, startX: object.x, startY: object.y, cellX: cell.x, cellY: cell.y };
        (event.currentTarget as Element).setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: React.PointerEvent) => {
        const current = drag.current;
        if (!current) return;
        const cell = cellOfPointer(event);
        const x = current.startX + Math.round(cell.x - current.cellX);
        const y = current.startY + Math.round(cell.y - current.cellY);
        const object = objects.find(o => o.id === current.id);
        if (!object || (object.x === x && object.y === y) || !canPlace({ ...object, x, y }, objects, grid.width, grid.depth)) return;
        change(objects.map(o => (o.id === current.id ? { ...o, x, y } : o)));
    };
    const onPointerUp = () => { drag.current = null; };
    const moveTo = (id: string, x: number, y: number) => {
        const object = objects.find(o => o.id === id);
        if (!object || (object.x === x && object.y === y) || !canPlace({ ...object, x, y }, objects, grid.width, grid.depth)) return;
        change(objects.map(o => (o.id === id ? { ...o, x, y } : o)));
    };
    const seatOwner = (userId: string) => change(objects.map(o => (o.id === selectedId ? { ...o, userId: userId || null } : o.userId && o.userId === userId ? { ...o, userId: null } : o)));
    const saveAvatar = async (avatar: Avatar) => {
        await assetApi('/avatars/me', 'PUT', { avatar });
        setMyAvatar(avatar);
        setDressing(false);
        setMessage('내 캐릭터를 저장했습니다.');
        if (roomId && !dirty) await loadRoom(roomId);
    };

    const needle = query.trim().toLowerCase();
    const matches = needle ? allAssets.filter(a => `${a.name} ${a.assetNumber}`.toLowerCase().includes(needle)).slice(0, 8) : [];
    const locate = (asset: AssetItem) => {
        const location = asset.location as { roomId?: string | null; furnitureId?: string | null } | null | undefined;
        setQuery('');
        if (!location?.roomId) { setFound(null); setError(`"${asset.name}"은(는) 있는 곳이 등록되어 있지 않습니다.`); return; }
        setError('');
        setFound({ assetId: asset.id, roomId: location.roomId, furnitureId: location.furnitureId || null });
        setRoomId(location.roomId);
    };
    const foundHere = found && found.roomId === roomId ? found : null;
    const foundAsset = foundHere ? allAssets.find(a => a.id === foundHere.assetId) : null;
    const foundObject = foundHere?.furnitureId ? objects.find(o => o.furnitureId === foundHere.furnitureId) : null;
    useEffect(() => { if (foundObject) setSelectedId(foundObject.id); }, [foundObject?.id]);

    const kindNeedle = kindQuery.trim().toLowerCase();
    const shownKinds = FURNITURE_KINDS.filter(kind => (kindNeedle ? kind.name.toLowerCase().includes(kindNeedle) : kind.group === group));
    const floor = [scene.project(0, 0), scene.project(grid.width, 0), scene.project(grid.width, grid.depth), scene.project(0, grid.depth)];
    const windowFrom = Math.max(0.5, grid.width / 2 - 1.2);
    const doorFrom = Math.max(0.3, grid.depth - 2.4);
    const field = 'px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white';
    const small = 'px-2.5 py-1.5 rounded-xl text-xs font-semibold';
    const placeable = selected?.furnitureId ? allAssets.filter(a => (a.location as any)?.furnitureId !== selected.furnitureId) : [];
    const topOf = (object: LayoutObject) => {
        const size = footprintOf(object);
        return scene.project(object.x + size.width / 2, object.y + size.depth / 2, elevationOf(object, objects) + furnitureKind(object.kind).height);
    };
    const hasOwnName = (object: LayoutObject) => !object.label.startsWith(furnitureKind(object.kind).name);
    const personOf = (userId: string) => {
        const known = layout?.people.find(person => person.userId === userId);
        const name = known?.name || staff.find(user => String(user.id) === userId)?.name || '';
        const avatar = userId === String(currentUser.id) && myAvatar ? myAvatar : known?.avatar ? normalizeAvatar(known.avatar) : avatarFromSeed(userId);
        return { userId, name, avatar };
    };
    const people = useMemo(() => objects.filter(object => object.userId).map(object => ({ objectId: object.id, ...personOf(object.userId as string) })), [objects, layout, staff, myAvatar]);
    const named = objects.filter(object => showAllNames || hasOwnName(object) || object.id === selectedId || object.id === foundObject?.id || assetsOn(object.furnitureId).length > 0);

    return (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 className="font-bold text-slate-900">사무실 배치</h2>
                    <p className="text-sm text-slate-500 mt-1">비품을 검색하면 어느 사무실 어느 자리에 있는지 그림에서 알려 줍니다.</p>
                </div>
                <div className="relative w-full md:w-80">
                    <Search size={16} className="absolute left-3 top-3 text-slate-400" />
                    <input aria-label="비품 찾기" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="비품 찾기 (품명·자산번호)" className={`${field} w-full pl-9`} />
                    {matches.length > 0 && (
                        <ul className="absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden" aria-label="찾은 비품">
                            {matches.map(asset => (
                                <li key={asset.id}>
                                    <button onClick={() => locate(asset)} className="w-full text-left px-3 py-2 text-sm hover:bg-orange-50">
                                        <span className="font-semibold text-slate-900">{asset.name}</span>
                                        <span className="font-mono text-xs text-slate-400 ml-2">{asset.assetNumber}</span>
                                        <span className="text-xs text-slate-500 ml-2">{asset.roomName || '위치 미정'}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>

            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            {message && <p className="text-sm text-green-700" role="status">{message}</p>}
            {rooms.length === 0 && <p className="text-sm text-slate-500">아직 사무실이 없습니다. "사무실·분류" 탭에서 사무실을 먼저 추가해 주세요.</p>}

            {foundHere && foundAsset && (
                <p className="flex items-center gap-2 rounded-xl bg-orange-50 border border-orange-200 px-3 py-2 text-sm font-bold text-orange-800" role="status" aria-label="찾은 위치">
                    <MapPin size={16} />"{foundAsset.name}" ({foundAsset.assetNumber}) — {rooms.find(r => r.id === roomId)?.name}
                    {foundObject ? ` · ${foundObject.label}` : ' · 자리는 정해지지 않았습니다'}
                    <button onClick={() => setFound(null)} className="ml-auto text-xs font-semibold text-orange-600">표시 끄기</button>
                </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
                {rooms.map(room => (
                    <button key={room.id} onClick={() => (!dirty || window.confirm('저장하지 않은 배치 변경을 버릴까요?')) && setRoomId(room.id)} aria-pressed={room.id === roomId}
                        className={`px-3 py-1.5 rounded-xl text-sm font-semibold ${room.id === roomId ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>{room.name}</button>
                ))}
                {layout && (
                    <span className="ml-auto flex flex-wrap items-center gap-2">
                        <span className="flex bg-slate-100 rounded-xl p-0.5" role="group" aria-label="보기 방식">
                            {(['3d', '2d'] as const).map(mode => (
                                <button key={mode} onClick={() => setView(mode)} aria-pressed={view === mode} className={`px-2.5 py-1 rounded-lg text-xs font-black ${view === mode ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`}>{mode === '3d' ? '3D' : '2.5D'}</button>
                            ))}
                        </span>
                        <button onClick={() => setDressing(true)} disabled={!myAvatar} className={`${small} bg-pink-50 text-pink-700 flex items-center gap-1`}><Smile size={14} />내 캐릭터</button>
                        <label className="text-xs text-slate-600 flex items-center gap-1" title="끄면 이름을 따로 붙인 가구와 비품이 있는 자리만 이름이 보입니다"><input type="checkbox" checked={showAllNames} onChange={(e) => setShowAllNames(e.target.checked)} />이름표 모두</label>
                        {view === '2d' && <button onClick={() => setZoom(Math.max(ZOOM.min, Math.round((zoom - ZOOM.step) * 10) / 10))} aria-label="작게 보기" className={`${small} bg-slate-100 text-slate-700`}><ZoomOut size={14} /></button>}
                        {view === '2d' && <button onClick={() => setZoom(1)} className={`${small} bg-slate-100 text-slate-700`} aria-label="화면에 맞추기">{Math.round(zoom * 100)}%</button>}
                        {view === '2d' && <button onClick={() => setZoom(Math.min(ZOOM.max, Math.round((zoom + ZOOM.step) * 10) / 10))} aria-label="크게 보기" className={`${small} bg-slate-100 text-slate-700`}><ZoomIn size={14} /></button>}
                        {isAdmin && !editing && <button onClick={() => setEditing(true)} className={`${small} bg-orange-600 text-white flex items-center gap-1`}><Pencil size={12} />배치 고치기</button>}
                        {isAdmin && editing && <button onClick={save} disabled={!dirty} className={`${small} bg-emerald-600 text-white flex items-center gap-1 disabled:opacity-40`}><Save size={12} />저장</button>}
                        {isAdmin && editing && <button onClick={cancelEdit} className={`${small} bg-slate-100 text-slate-600`}>취소</button>}
                    </span>
                )}
            </div>

            {editing && (
                <div className="rounded-xl bg-slate-50 p-3 space-y-2" aria-label="가구 넣기">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-slate-500">가구·기기 넣기 ({FURNITURE_KINDS.length}종)</span>
                        {GROUPS.map(name => (
                            <button key={name} onClick={() => { setGroup(name); setKindQuery(''); }} aria-pressed={!kindNeedle && group === name}
                                className={`${small} ${!kindNeedle && group === name ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700'}`}>{name}</button>
                        ))}
                        <input aria-label="가구 종류 검색" value={kindQuery} onChange={(e) => setKindQuery(e.target.value)} placeholder="종류 검색 (예: 듀얼)" className={`${field} py-1.5 w-44`} />
                    </div>
                    <div className="flex flex-wrap gap-2 max-h-56 overflow-y-auto" aria-label="가구 종류">
                        {shownKinds.map(kind => (
                            <button key={kind.kind} onClick={() => addFurniture(kind)} title={`${kind.name} 넣기`} className="w-24 rounded-xl bg-white border border-slate-200 hover:border-orange-400 px-1 py-1.5 flex flex-col items-center gap-1">
                                <KindPicture kind={kind} />
                                <span className="text-[11px] font-semibold text-slate-700 leading-tight text-center">{kind.name}</span>
                            </button>
                        ))}
                        {shownKinds.length === 0 && <span className="text-xs text-slate-400 py-2">해당하는 종류가 없습니다.</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <span className="font-bold text-slate-500">방 크기(칸)</span>
                        <label className="flex items-center gap-1">가로 <input type="number" min={ROOM_SIZE.min} max={ROOM_SIZE.max} value={grid.width} onChange={(e) => resizeRoom('width', Number(e.target.value))} className={`${field} w-20 py-1`} /></label>
                        <label className="flex items-center gap-1">세로 <input type="number" min={ROOM_SIZE.min} max={ROOM_SIZE.max} value={grid.depth} onChange={(e) => resizeRoom('depth', Number(e.target.value))} className={`${field} w-20 py-1`} /></label>
                        <span className="text-slate-400">가구를 누른 채 끌면 옮겨집니다. 책상을 고른 뒤 모니터·화분 같은 것을 넣으면 그 책상 위에 올라갑니다.</span>
                        {objects.length === 0 && <button onClick={fillSample} className={`${small} bg-indigo-600 text-white flex items-center gap-1`}><Sparkles size={12} />샘플 배치 넣기</button>}
                    </div>
                </div>
            )}

            {layout && (
                <div className={`grid grid-cols-1 gap-4 ${view === '2d' ? 'lg:grid-cols-[minmax(0,1fr)_18rem]' : ''}`}>
                    {view === '3d' && (
                        <Suspense fallback={<p className="text-sm font-bold text-slate-400 p-6">3D 화면을 불러오는 중...</p>}>
                            <div>
                                <OfficeView3D grid={grid} objects={objects} people={people} selectedId={selectedId} foundId={foundObject?.id || null} editing={editing}
                                    labels={named.map(object => ({ objectId: object.id, text: `${object.label}${assetsOn(object.furnitureId).length ? ` (${assetsOn(object.furnitureId).length})` : ''}` }))}
                                    onSelect={setSelectedId} onMove={moveTo} onUnsupported={() => { setView('2d'); setMessage('이 컴퓨터에서는 3D를 쓸 수 없어 2.5D로 보여 드립니다.'); }} />
                                <p className="text-[11px] font-bold text-slate-400 mt-1">마우스로 끌면 돌려 볼 수 있고, 휠로 확대·축소합니다. 오른쪽 버튼으로 끌면 옆으로 움직입니다.</p>
                            </div>
                        </Suspense>
                    )}
                    <div className="overflow-auto rounded-2xl border border-slate-200" style={{ background: 'linear-gradient(180deg,#eef2ff 0%,#f8fafc 60%)', maxHeight: '75vh', display: view === '2d' ? 'block' : 'none' }}>
                        <svg ref={svgRef} viewBox={`0 0 ${scene.width} ${scene.height}`} style={{ width: `${zoom * 100}%`, display: 'block', margin: '0 auto', touchAction: editing ? 'none' : 'auto' }}
                            role="img" aria-label="사무실 배치도" onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp}>
                            <polygon points={points([scene.project(0, 0), scene.project(0, grid.depth), scene.project(0, grid.depth, WALL_HEIGHT), scene.project(0, 0, WALL_HEIGHT)])} fill="#d9e2f1" stroke="#b9c6dc" />
                            <polygon points={points([scene.project(0, 0), scene.project(grid.width, 0), scene.project(grid.width, 0, WALL_HEIGHT), scene.project(0, 0, WALL_HEIGHT)])} fill="#e8eef8" stroke="#b9c6dc" />
                            <polygon points={points([scene.project(0, 0), scene.project(0, grid.depth), scene.project(0, grid.depth, 6), scene.project(0, 0, 6)])} fill="#b9c6dc" />
                            <polygon points={points([scene.project(0, 0), scene.project(grid.width, 0), scene.project(grid.width, 0, 6), scene.project(0, 0, 6)])} fill="#c9d4e6" />
                            <polygon points={points([scene.project(windowFrom, 0, 30), scene.project(windowFrom + 2.4, 0, 30), scene.project(windowFrom + 2.4, 0, 68), scene.project(windowFrom, 0, 68)])} fill="#bfe3fb" stroke="#ffffff" strokeWidth={3} />
                            <line x1={scene.project(windowFrom + 1.2, 0, 30).sx} y1={scene.project(windowFrom + 1.2, 0, 30).sy} x2={scene.project(windowFrom + 1.2, 0, 68).sx} y2={scene.project(windowFrom + 1.2, 0, 68).sy} stroke="#ffffff" strokeWidth={2} />
                            <polygon points={points([scene.project(0, doorFrom, 0), scene.project(0, doorFrom + 1.4, 0), scene.project(0, doorFrom + 1.4, 64), scene.project(0, doorFrom, 64)])} fill="#b98a5a" stroke="#8b6a44" strokeWidth={2} />
                            <circle cx={scene.project(0, doorFrom + 0.25, 30).sx} cy={scene.project(0, doorFrom + 0.25, 30).sy} r={2.5} fill="#f5d48a" />
                            <polygon points={points(floor)} fill="#f3ead9" stroke="#cdbfa6" />
                            {Array.from({ length: grid.width * grid.depth }, (_, i) => {
                                const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
                                return (x + y) % 2 === 0 ? null : <polygon key={i} points={points([scene.project(x, y), scene.project(x + 1, y), scene.project(x + 1, y + 1), scene.project(x, y + 1)])} fill="#eadfc9" />;
                            })}

                            {objects.map(object => {
                                const size = footprintOf(object);
                                const isSelected = object.id === selectedId;
                                const isFound = object.id === foundObject?.id;
                                return (
                                    <g key={object.id} aria-label={object.label} data-level={levelOf(object)} data-object-id={object.id} onPointerDown={(event) => onPointerDown(event, object)} style={{ cursor: editing ? 'grab' : 'pointer' }}>
                                        <polygon points={points([scene.project(object.x, object.y), scene.project(object.x + size.width, object.y), scene.project(object.x + size.width, object.y + size.depth), scene.project(object.x, object.y + size.depth)])}
                                            fill={isFound ? '#fdba74' : isSelected ? '#fde68a' : '#0f172a'} fillOpacity={isFound || isSelected ? 0.9 : levelOf(object) === 'floor' ? 0.08 : 0} stroke={isFound ? '#ea580c' : isSelected ? '#d97706' : 'none'} strokeWidth={2}>
                                            {isFound && <animate attributeName="fill-opacity" values="0.9;0.3;0.9" dur="1s" repeatCount="indefinite" />}
                                        </polygon>
                                    </g>
                                );
                            })}

                            {painted.map(({ objectId, part }, index) => {
                                const object = objectById.get(objectId) as LayoutObject;
                                return (
                                    <g key={index} data-object-id={objectId} onPointerDown={(event) => onPointerDown(event, object)} style={{ cursor: editing ? 'grab' : 'pointer' }}>
                                        <PartFaces part={part} project={scene.project} />
                                    </g>
                                );
                            })}

                            {named.map(object => {
                                const top = topOf(object);
                                const count = assetsOn(object.furnitureId).length;
                                return (
                                    <text key={object.id} x={top.sx} y={top.sy - 6} textAnchor="middle" fontSize={12} fontWeight={700} fill="#1e293b" stroke="#ffffff" strokeWidth={3} paintOrder="stroke" style={{ pointerEvents: 'none', userSelect: 'none' }}>
                                        {object.label}{count > 0 ? ` (${count})` : ''}
                                    </text>
                                );
                            })}
                            {foundObject && (
                                <g style={{ pointerEvents: 'none' }} aria-label="찾은 자리 표시">
                                    <animateTransform attributeName="transform" type="translate" values="0 0; 0 -8; 0 0" dur="0.8s" repeatCount="indefinite" />
                                    <polygon points={`${topOf(foundObject).sx - 9},${topOf(foundObject).sy - 40} ${topOf(foundObject).sx + 9},${topOf(foundObject).sy - 40} ${topOf(foundObject).sx},${topOf(foundObject).sy - 24}`} fill="#ea580c" stroke="#ffffff" strokeWidth={2} />
                                </g>
                            )}
                        </svg>
                    </div>

                    <aside className="space-y-3 text-sm" aria-label="자리 정보">
                        {!selected && <p className="rounded-xl bg-slate-50 p-3 text-slate-500">가구를 누르면 그 자리에 있는 비품이 보입니다.</p>}
                        {selected && (
                            <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                                {editing ? (
                                    <>
                                        <input aria-label="가구 이름" value={selected.label} onChange={(e) => change(objects.map(o => (o.id === selected.id ? { ...o, label: e.target.value } : o)))} className={`${field} w-full font-semibold`} />
                                        <label className="flex items-center gap-2 text-xs font-bold text-slate-600">자리 주인
                                            <select aria-label="자리 주인" value={selected.userId || ''} onChange={(e) => seatOwner(e.target.value)} className={`${field} flex-1 min-w-0 py-1.5`}>
                                                <option value="">없음</option>
                                                {staff.map(user => <option key={user.id} value={String(user.id)}>{user.name} ({user.team})</option>)}
                                            </select>
                                        </label>
                                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="놓는 높이">
                                            {LEVELS.map(([level, label]) => (
                                                <button key={level} onClick={() => update(selected.id, { level })} aria-pressed={levelOf(selected) === level}
                                                    className={`${small} ${levelOf(selected) === level ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>{label}</button>
                                            ))}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <button onClick={() => update(selected.id, { rotation: (selected.rotation + 90) % 360 })} className={`${small} bg-slate-100 text-slate-700 flex items-center gap-1`}><RotateCw size={12} />돌리기</button>
                                            <label className="flex items-center gap-1 text-xs text-slate-600">가로 <input type="number" min={1} max={8} value={selected.width} onChange={(e) => update(selected.id, { width: Math.max(1, Number(e.target.value) || 1) })} className={`${field} w-14 py-1`} /></label>
                                            <label className="flex items-center gap-1 text-xs text-slate-600">세로 <input type="number" min={1} max={8} value={selected.depth} onChange={(e) => update(selected.id, { depth: Math.max(1, Number(e.target.value) || 1) })} className={`${field} w-14 py-1`} /></label>
                                            <button onClick={() => { change(objects.filter(o => o.id !== selected.id)); setSelectedId(null); }} className={`${small} bg-red-50 text-red-700 flex items-center gap-1`}><Trash2 size={12} />빼기</button>
                                        </div>
                                    </>
                                ) : (
                                    <h3 className="font-bold text-slate-900">{selected.label} <span className="text-xs font-semibold text-slate-400">{furnitureKind(selected.kind).name}</span>{selected.userId && <span className="ml-2 text-xs font-black text-pink-600">{personOf(selected.userId).name} 자리</span>}</h3>
                                )}
                                <ul className="space-y-1" aria-label="이 자리에 있는 비품">
                                    {assetsOn(selected.furnitureId).map(asset => (
                                        <li key={asset.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${foundHere?.assetId === asset.id ? 'bg-orange-100' : 'bg-slate-50'}`}>
                                            <span className="font-semibold text-slate-800">{asset.name}</span>
                                            <span className="font-mono text-[11px] text-slate-400">{asset.assetNumber}</span>
                                            {canMoveAssets && !editing && <button onClick={() => moveAsset(asset.id, null)} className="ml-auto text-xs text-slate-400 hover:text-red-600">빼기</button>}
                                        </li>
                                    ))}
                                    {assetsOn(selected.furnitureId).length === 0 && <li className="text-xs text-slate-400">이 자리에 등록된 비품이 없습니다.</li>}
                                </ul>
                                {canMoveAssets && !editing && selected.furnitureId && (
                                    <div className="flex gap-2">
                                        <select aria-label="이 자리에 둘 비품" value={assetToPlace} onChange={(e) => setAssetToPlace(e.target.value)} className={`${field} flex-1 min-w-0`}>
                                            <option value="">이 자리에 둘 비품 고르기</option>
                                            {placeable.map(asset => <option key={asset.id} value={asset.id}>{asset.name} ({asset.assetNumber}){asset.roomName ? ` · ${asset.roomName}` : ''}</option>)}
                                        </select>
                                        <button disabled={!assetToPlace} onClick={() => moveAsset(assetToPlace, selected.furnitureId as string)} className={`${small} bg-orange-600 text-white disabled:opacity-40`}>두기</button>
                                    </div>
                                )}
                                {!selected.furnitureId && <p className="text-xs text-amber-700">저장한 뒤에 이 자리에 비품을 둘 수 있습니다.</p>}
                            </div>
                        )}
                        {looseAssets.length > 0 && (
                            <div className="rounded-xl border border-slate-200 p-3">
                                <h3 className="text-xs font-bold text-slate-500">자리가 정해지지 않은 비품 ({looseAssets.length})</h3>
                                <ul className="mt-1 space-y-1 max-h-48 overflow-y-auto">
                                    {looseAssets.map(asset => (
                                        <li key={asset.id} className={`rounded-lg px-2 py-1 ${foundHere?.assetId === asset.id ? 'bg-orange-100' : ''}`}>
                                            <span className="text-slate-800">{asset.name}</span> <span className="font-mono text-[11px] text-slate-400">{asset.assetNumber}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </aside>
                </div>
            )}
            {dressing && myAvatar && (
                <Suspense fallback={null}>
                    <AvatarEditor initial={myAvatar} seed={String(currentUser.id)} onSave={saveAvatar} onClose={() => setDressing(false)} />
                </Suspense>
            )}
        </div>
    );
};

export default AssetOfficeMap;
