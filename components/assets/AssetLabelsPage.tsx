import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { Printer, QrCode, RefreshCw } from 'lucide-react';
import { User } from '../../types';
import { getOrgName } from '../../services/orgConfig';
import { LABEL_SHEETS, LabelSheet, fittedFontMm, pagesOf, qrLink, sheetMargins } from '../../utils/assetLabels';
import { toKSTDateString } from '../../utils/date';
import { assetApi } from './assetApi';
import { AssetItem, RoomItem } from './assetText';

interface ActiveQr { assetId: string; publicToken: string; }
interface PlaceQr { furnitureId: string; name: string; roomId: string | null; roomName: string | null; assetCount: number; publicToken: string | null; }
type LabelKind = 'asset' | 'place';
interface AssetRecord { custodian: string; deputy: string; acquiredOn: string; room: string; surveyedOn: string; }
interface LabelSource { id: string; kind: LabelKind; title: string; caption: string; token: string; record?: AssetRecord; }
type PrintLabel = Omit<LabelSource, 'token'> & { qrImage: string };

const recordOf = (asset: AssetItem): AssetRecord => ({
    custodian: asset.custodianName || '',
    deputy: asset.deputyCustodianName || '',
    acquiredOn: asset.acquisitionDate || '',
    room: asset.roomName || '',
    surveyedOn: asset.location?.lastVerifiedAt ? toKSTDateString(new Date(asset.location.lastVerifiedAt)) : '',
});

const FormLabel: React.FC<{ label: PrintLabel; record: AssetRecord; sheet: LabelSheet; centerName: string }> = ({ label, record, sheet, centerName }) => {
    const qrSize = sheet.widthMm * 0.3;
    const rowMm = (sheet.heightMm - 7) / 8;
    const cell: React.CSSProperties = { border: '0.25mm solid #000', padding: '0 1mm', height: `${rowMm}mm`, textAlign: 'center', verticalAlign: 'middle', overflow: 'hidden' };
    const head: React.CSSProperties = { ...cell, fontWeight: 700, background: '#f1f5f9', whiteSpace: 'nowrap' };
    const rows: Array<[string, string]> = [['비품번호', label.caption], ['비품명', label.title], ['취득일자', record.acquiredOn], ['사용위치', record.room], ['재물조사일자', record.surveyedOn], ['기관명', centerName]];
    return (
        <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: `${rowMm * 0.42}mm`, lineHeight: 1.1, fontFamily: "'맑은 고딕','Malgun Gothic',sans-serif" }}>
            <colgroup><col style={{ width: '23.5%' }} /><col style={{ width: '7.5%' }} /><col /><col style={{ width: `${qrSize + 3}mm` }} /></colgroup>
            <tbody>
                <tr>
                    <td rowSpan={2} style={head}>관리책임자</td><td style={head}>정</td><td style={cell}>{record.custodian}</td>
                    <td rowSpan={8} style={{ ...cell, padding: 0 }}><img src={label.qrImage} alt="" style={{ width: `${qrSize}mm`, height: `${qrSize}mm`, display: 'block', margin: '0 auto' }} /></td>
                </tr>
                <tr><td style={head}>부</td><td style={cell}>{record.deputy}</td></tr>
                {rows.map(([name, value]) => <tr key={name}><td style={head}>{name}</td><td colSpan={2} style={cell}>{value}</td></tr>)}
            </tbody>
        </table>
    );
};

const CAPTION_STYLE: Record<LabelKind, React.CSSProperties> = {
    asset: { fontFamily: 'monospace', whiteSpace: 'nowrap' },
    place: { wordBreak: 'keep-all' },
};

const KIND_TABS: Array<[LabelKind, string]> = [['asset', '비품 라벨'], ['place', '보관함·자리 라벨']];

const SETTINGS_KEY = 'asset-label-settings';
const readSettings = (): { sheetId?: string; baseUrl?: string; offsetX?: number; offsetY?: number } => {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; }
};

const LABEL_PADDING_MM = 2;
const LABEL_GAP_MM = 1.5;

const LabelSheetPage: React.FC<{ labels: PrintLabel[]; sheet: LabelSheet; offsetX: number; offsetY: number; centerName: string; lastPage: boolean }> = ({ labels, sheet, offsetX, offsetY, centerName, lastPage }) => {
    const margins = sheetMargins(sheet);
    const qrSize = Math.min(sheet.heightMm - 6, sheet.widthMm * 0.38);
    const fontMm = sheet.heightMm * 0.11;
    const textWidthMm = sheet.widthMm - LABEL_PADDING_MM * 2 - LABEL_GAP_MM - qrSize;
    return (
        <div style={{ position: 'relative', width: '210mm', height: '296mm', overflow: 'hidden', breakAfter: lastPage ? 'auto' : 'page', background: 'white' }}>
            {labels.map((label, index) => (
                <div key={label.id} style={{
                    position: 'absolute', boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: `${LABEL_GAP_MM}mm`, padding: `${LABEL_PADDING_MM}mm`, overflow: 'hidden',
                    left: `${margins.leftMm + offsetX + (index % sheet.columns) * (sheet.widthMm + sheet.gapXMm)}mm`,
                    top: `${margins.topMm + offsetY + Math.floor(index / sheet.columns) * (sheet.heightMm + sheet.gapYMm)}mm`,
                    width: `${sheet.widthMm}mm`, height: `${sheet.heightMm}mm`, color: '#000',
                }}>
                    {sheet.form && label.record ? <FormLabel label={label} record={label.record} sheet={sheet} centerName={centerName} /> : (
                        <>
                            <img src={label.qrImage} alt="" style={{ width: `${qrSize}mm`, height: `${qrSize}mm`, flexShrink: 0 }} />
                            <div style={{ minWidth: 0, lineHeight: 1.25, fontFamily: "'맑은 고딕','Malgun Gothic',sans-serif" }}>
                                <div style={{ fontSize: `${fittedFontMm(centerName, textWidthMm, fontMm * 0.8)}mm`, color: '#444', whiteSpace: 'nowrap', overflow: 'hidden' }}>{centerName}</div>
                                <div style={{ fontSize: `${fontMm}mm`, fontWeight: 700, wordBreak: 'break-all', maxHeight: `${fontMm * 2.6}mm`, overflow: 'hidden' }}>{label.title}</div>
                                <div style={{ fontSize: `${fontMm * 0.9}mm`, ...CAPTION_STYLE[label.kind] }}>{label.caption}</div>
                            </div>
                        </>
                    )}
                </div>
            ))}
        </div>
    );
};

const AssetLabelsPage: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const saved = useMemo(readSettings, []);
    const [assets, setAssets] = useState<AssetItem[]>([]);
    const [qrs, setQrs] = useState<ActiveQr[]>([]);
    const [places, setPlaces] = useState<PlaceQr[]>([]);
    const [kind, setKind] = useState<LabelKind>('asset');
    const [rooms, setRooms] = useState<RoomItem[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [roomId, setRoomId] = useState('');
    const [query, setQuery] = useState('');
    const [sheetId, setSheetId] = useState(saved.sheetId || LABEL_SHEETS[1].id);
    const [baseUrl, setBaseUrl] = useState(saved.baseUrl || window.location.origin);
    const [offsetX, setOffsetX] = useState(saved.offsetX || 0);
    const [offsetY, setOffsetY] = useState(saved.offsetY || 0);
    const [labels, setLabels] = useState<PrintLabel[]>([]);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const isAdmin = currentUser.role === 'admin';
    const sheet = LABEL_SHEETS.find(s => s.id === sheetId) || LABEL_SHEETS[0];
    const centerName = getOrgName();

    const load = useCallback(async () => {
        const [assetList, qrList, roomList, placeList] = await Promise.all([assetApi('/assets'), assetApi('/qr-codes/active'), assetApi('/spaces?kind=room'), assetApi('/place-qr')]);
        setAssets(assetList.data || []);
        setQrs(qrList.data || []);
        setPlaces(placeList.data || []);
        setRooms(roomList.data || []);
    }, []);

    useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

    useEffect(() => {
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ sheetId, baseUrl, offsetX, offsetY })); } catch { return; }
    }, [sheetId, baseUrl, offsetX, offsetY]);

    const tokenOf = useMemo(() => new Map(qrs.map(q => [q.assetId, q.publicToken])), [qrs]);
    const withoutQr = assets.filter(a => !tokenOf.has(a.id));
    const needle = query.trim().toLowerCase();
    const visible = assets.filter(a => tokenOf.has(a.id)
        && (!roomId || a.location?.roomId === roomId)
        && (!needle || `${a.name} ${a.assetNumber}`.toLowerCase().includes(needle)));
    const placesWithoutQr = places.filter(place => !place.publicToken);
    const visiblePlaces = places.filter(place => place.publicToken
        && (!roomId || place.roomId === roomId)
        && (!needle || place.name.toLowerCase().includes(needle)));

    const sources: LabelSource[] = useMemo(() => (kind === 'asset'
        ? assets.filter(a => tokenOf.has(a.id)).map(a => ({ id: a.id, kind, title: a.name, caption: a.assetNumber, token: tokenOf.get(a.id) as string, record: recordOf(a) }))
        : places.filter(place => place.publicToken).map(place => ({ id: place.furnitureId, kind, title: place.name, caption: ['보관함', place.roomName].filter(Boolean).join(' · '), token: place.publicToken as string }))
    ), [kind, assets, places, tokenOf]);

    useEffect(() => {
        let current = true;
        Promise.all(sources.filter(source => selected.includes(source.id)).map(async ({ token, ...label }) => ({
            ...label,
            qrImage: await QRCode.toDataURL(qrLink(baseUrl, token), { margin: 0, errorCorrectionLevel: 'M', width: 400 }),
        }))).then(next => { if (current) setLabels(next); });
        return () => { current = false; };
    }, [sources, selected, baseUrl]);

    const run = async (action: () => Promise<string>) => {
        setError(''); setMessage('');
        try { setMessage(await action()); await load(); } catch (e: any) { setError(e.message); }
    };
    const issueMissing = () => run(async () => `QR ${(await assetApi('/qr-codes/issue-missing', 'POST', {})).issuedCount}개를 만들었습니다.`);
    const issueMissingPlaces = () => run(async () => `보관함·자리 QR ${(await assetApi('/place-qr/issue-missing', 'POST', {})).issuedCount}개를 만들었습니다.`);
    const reissuePlace = (place: PlaceQr) => {
        if (!window.confirm(`"${place.name}"의 QR을 새로 만듭니다. 지금 붙어 있는 라벨은 더 이상 쓸 수 없게 됩니다. 계속할까요?`)) return;
        run(async () => { await assetApi(`/place-qr/${place.furnitureId}/reissue`, 'POST', {}); return `"${place.name}"의 QR을 새로 만들었습니다. 라벨을 다시 인쇄해 붙여 주세요.`; });
    };
    const reissue = (asset: AssetItem) => {
        if (!window.confirm(`"${asset.name}"의 QR을 새로 만듭니다. 지금 붙어 있는 라벨은 더 이상 쓸 수 없게 됩니다. 계속할까요?`)) return;
        run(async () => { await assetApi(`/assets/${asset.id}/qr-codes/reissue`, 'POST', {}); return `"${asset.name}"의 QR을 새로 만들었습니다. 라벨을 다시 인쇄해 붙여 주세요.`; });
    };

    const visibleIds = kind === 'asset' ? visible.map(a => a.id) : visiblePlaces.map(place => place.furnitureId);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selected.includes(id));
    const toggleAll = () => setSelected(allVisibleSelected ? selected.filter(id => !visibleIds.includes(id)) : Array.from(new Set([...selected, ...visibleIds])));
    const toggle = (id: string) => setSelected(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
    const pages = pagesOf(labels, sheet);
    const field = 'px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white';

    return (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 className="font-bold text-slate-900">QR 라벨 인쇄</h2>
                    <p className="text-sm text-slate-500 mt-1">{kind === 'asset'
                        ? '라벨을 비품에 붙이고 휴대폰 카메라로 찍으면 그 비품의 확인 화면이 열립니다.'
                        : '서랍장·캐비닛·책상에 붙이는 라벨입니다. 찍으면 그 안에 있는 비품이 한꺼번에 나오고, 한 번에 확인할 수 있습니다.'}</p>
                </div>
                <div className="flex bg-slate-100 rounded-xl p-0.5" role="group" aria-label="라벨 종류">
                    {KIND_TABS.map(([value, label]) => (
                        <button key={value} onClick={() => setKind(value)} aria-pressed={kind === value} className={`px-3 py-1.5 rounded-lg text-sm font-bold ${kind === value ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-500'}`}>{label}</button>
                    ))}
                </div>
            </div>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            {message && <p className="text-sm text-green-700" role="status">{message}</p>}

            {kind === 'place' && placesWithoutQr.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 border border-amber-200 p-3">
                    <QrCode size={18} className="text-amber-600" />
                    <span className="text-sm font-bold text-amber-800">비품이 들어 있는데 QR이 없는 보관함·자리가 {placesWithoutQr.length}곳 있습니다.</span>
                    {isAdmin
                        ? <button onClick={issueMissingPlaces} className="px-3 py-1.5 rounded-xl bg-orange-600 text-white text-sm font-semibold">보관함·자리 QR 만들기</button>
                        : <span className="text-xs text-amber-700">QR은 관리자가 만들 수 있습니다.</span>}
                </div>
            )}
            {kind === 'place' && places.length === 0 && (
                <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">아직 비품이 들어 있는 가구가 없습니다. "사무실 배치"에서 가구를 누르고 그 자리에 비품을 두면 여기에 나타납니다.</p>
            )}

            {kind === 'asset' && withoutQr.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 border border-amber-200 p-3">
                    <QrCode size={18} className="text-amber-600" />
                    <span className="text-sm font-bold text-amber-800">QR이 아직 없는 비품이 {withoutQr.length}개 있습니다.</span>
                    {isAdmin
                        ? <button onClick={issueMissing} className="px-3 py-1.5 rounded-xl bg-orange-600 text-white text-sm font-semibold">QR 한꺼번에 만들기</button>
                        : <span className="text-xs text-amber-700">QR은 관리자가 만들 수 있습니다.</span>}
                </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3">
                <label className="text-sm text-slate-700">라벨지 종류
                    <select value={sheetId} onChange={(e) => setSheetId(e.target.value)} className={`${field} mt-1 w-full`}>
                        {LABEL_SHEETS.map(s => <option key={s.id} value={s.id}>A4 {s.name}</option>)}
                    </select>
                </label>
                <label className="text-sm text-slate-700">휴대폰이 접속하는 주소
                    <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={`${field} mt-1 w-full font-mono`} />
                </label>
                <div className="text-sm text-slate-700 md:col-span-2 flex flex-wrap items-center gap-2">
                    인쇄 위치 맞추기(mm)
                    <label className="flex items-center gap-1">오른쪽으로 <input type="number" step="0.5" value={offsetX} onChange={(e) => setOffsetX(Number(e.target.value) || 0)} className={`${field} w-20`} /></label>
                    <label className="flex items-center gap-1">아래로 <input type="number" step="0.5" value={offsetY} onChange={(e) => setOffsetY(Number(e.target.value) || 0)} className={`${field} w-20`} /></label>
                    <span className="text-xs text-slate-400">인쇄 창에서 배율 100%(실제 크기), 여백 없음으로 인쇄하세요. 먼저 일반 용지에 뽑아 라벨지와 겹쳐 보면 좋습니다.</span>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <select aria-label="사무실" value={roomId} onChange={(e) => setRoomId(e.target.value)} className={field}>
                    <option value="">모든 사무실</option>
                    {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
                </select>
                <input aria-label="라벨 검색" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={kind === 'asset' ? '품명·자산번호 검색' : '가구 이름 검색'} className={`${field} flex-1 min-w-[10rem]`} />
                <button onClick={() => window.print()} disabled={labels.length === 0} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold flex items-center gap-1 disabled:opacity-40">
                    <Printer size={16} />선택한 {labels.length}개 인쇄 ({pages.length}장)
                </button>
            </div>

            {kind === 'place' && (
                <div className="max-h-[24rem] overflow-y-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-sm">
                        <thead className="bg-slate-50 text-slate-500 sticky top-0">
                            <tr>
                                <th className="px-3 py-2 w-10"><input type="checkbox" aria-label="보이는 보관함 모두 선택" checked={allVisibleSelected} onChange={toggleAll} /></th>
                                <th className="text-left px-3 py-2 font-medium">가구 이름</th>
                                <th className="text-left px-3 py-2 font-medium">사무실</th>
                                <th className="text-right px-3 py-2 font-medium">들어 있는 비품</th>
                                {isAdmin && <th className="px-3 py-2" />}
                            </tr>
                        </thead>
                        <tbody>
                            {visiblePlaces.map(place => (
                                <tr key={place.furnitureId} className="border-t border-slate-100">
                                    <td className="px-3 py-2 text-center"><input type="checkbox" aria-label={`${place.name} 선택`} checked={selected.includes(place.furnitureId)} onChange={() => toggle(place.furnitureId)} /></td>
                                    <td className="px-3 py-2 font-medium text-slate-900">{place.name}</td>
                                    <td className="px-3 py-2 text-slate-600">{place.roomName || '-'}</td>
                                    <td className="px-3 py-2 text-right text-slate-600">{place.assetCount}개</td>
                                    {isAdmin && <td className="px-3 py-2 text-right"><button onClick={() => reissuePlace(place)} className="text-xs text-slate-500 inline-flex items-center gap-1 hover:text-orange-600"><RefreshCw size={12} />QR 새로 만들기</button></td>}
                                </tr>
                            ))}
                            {visiblePlaces.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">QR이 있는 보관함·자리가 없습니다.</td></tr>}
                        </tbody>
                    </table>
                </div>
            )}

            {kind === 'asset' && <div className="max-h-[24rem] overflow-y-auto border border-slate-200 rounded-xl">
                <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-500 sticky top-0">
                        <tr>
                            <th className="px-3 py-2 w-10"><input type="checkbox" aria-label="보이는 비품 모두 선택" checked={allVisibleSelected} onChange={toggleAll} /></th>
                            <th className="text-left px-3 py-2 font-medium">자산번호</th>
                            <th className="text-left px-3 py-2 font-medium">품명</th>
                            <th className="text-left px-3 py-2 font-medium">사무실</th>
                            {isAdmin && <th className="px-3 py-2" />}
                        </tr>
                    </thead>
                    <tbody>
                        {visible.map(asset => (
                            <tr key={asset.id} className="border-t border-slate-100">
                                <td className="px-3 py-2 text-center"><input type="checkbox" aria-label={`${asset.name} 선택`} checked={selected.includes(asset.id)} onChange={() => toggle(asset.id)} /></td>
                                <td className="px-3 py-2 font-mono text-xs">{asset.assetNumber}</td>
                                <td className="px-3 py-2 font-medium text-slate-900">{asset.name}</td>
                                <td className="px-3 py-2 text-slate-600">{asset.roomName || '-'}</td>
                                {isAdmin && <td className="px-3 py-2 text-right"><button onClick={() => reissue(asset)} className="text-xs text-slate-500 inline-flex items-center gap-1 hover:text-orange-600"><RefreshCw size={12} />QR 새로 만들기</button></td>}
                            </tr>
                        ))}
                        {visible.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">QR이 있는 비품이 없습니다.</td></tr>}
                    </tbody>
                </table>
            </div>}

            {pages.length > 0 && (
                <div>
                    <p className="text-xs text-slate-400 mb-1">미리보기 (첫 장)</p>
                    <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-100" style={{ height: '148mm' }} aria-label="라벨 미리보기">
                        <div style={{ transform: 'scale(0.5)', transformOrigin: 'top left' }}>
                            <LabelSheetPage lastPage labels={pages[0]} sheet={sheet} offsetX={offsetX} offsetY={offsetY} centerName={centerName} />
                        </div>
                    </div>
                </div>
            )}

            {createPortal(
                <div className="print-only" style={{ padding: 0 }}>
                    <style>{'@page { size: A4; margin: 0; }'}</style>
                    {pages.map((page, index) => <LabelSheetPage key={index} lastPage={index === pages.length - 1} labels={page} sheet={sheet} offsetX={offsetX} offsetY={offsetY} centerName={centerName} />)}
                </div>,
                document.body,
            )}
        </div>
    );
};

export default AssetLabelsPage;
