import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, MapPin, X } from 'lucide-react';
import { getOrgName } from '../../services/orgConfig';
import { toKSTDateString } from '../../utils/date';
import { assetApi } from './assetApi';
import { AssetItem, CheckInput, RESULT_LABEL, RoomItem, STATUS_LABEL } from './assetText';
import AssetProblemForm from './AssetProblemForm';
import { photoUrlOf } from './AssetPhoto';
import AssetScanPlace, { ScannedPlace } from './AssetScanPlace';
import RoomSpotMap from './RoomSpotMap';

interface Survey {
    planId: string;
    planName: string;
    status: string;
    check: { resultStatus: string } | null;
    remaining: { unchecked: number; total: number };
    nearby: Array<{ assetId: string; name: string; assetNumber: string; furnitureName: string | null; shelfSlot: string | null }>;
}

interface ScannedAsset {
    kind: 'asset';
    asset: AssetItem;
    place: { roomId: string | null; roomName: string | null; furnitureId: string | null; furnitureName: string | null; shelfSlot: string | null };
    surveys: Survey[];
    canSubmit: boolean;
}

const WAITING = ['UNCHECKED', 'RECHECK_REQUESTED'];
const NEARBY_SHOWN = 8;

const AssetScanPage: React.FC<{ token: string; onClose: () => void }> = ({ token, onClose }) => {
    const [scan, setScan] = useState<ScannedAsset | ScannedPlace | null>(null);
    const [rooms, setRooms] = useState<RoomItem[]>([]);
    const [error, setError] = useState('');
    const [reporting, setReporting] = useState(false);
    const [justConfirmed, setJustConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        const [scanned, roomList] = await Promise.all([assetApi(`/qr/${token}`), assetApi('/spaces?kind=room')]);
        setScan(scanned.data);
        setRooms(roomList.data || []);
    }, [token]);

    useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

    const result = scan?.kind === 'asset' ? scan : null;

    const submit = async (survey: Survey, input: CheckInput) => {
        if (!result) return;
        setBusy(true);
        setError('');
        try {
            await assetApi('/inventory-checks', 'POST', { planId: survey.planId, assetId: result.asset.id, isQrScanned: true, ...input });
            setReporting(false);
            setJustConfirmed(true);
            await load();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    };

    const asset = result?.asset;
    const place = result?.place;
    const survey = result?.surveys[0];

    return (
        <div className="min-h-screen bg-slate-100 p-4 flex flex-col items-center" role="main" aria-label="비품 확인">
            <div className="w-full max-w-md space-y-3">
                <div className="flex items-center justify-between">
                    <span className="text-sm font-black text-slate-500">{getOrgName().trim() ? `${getOrgName().trim()} · 비품 확인` : '비품 확인'}</span>
                    <button onClick={onClose} aria-label="닫기" className="p-2 rounded-xl bg-white text-slate-500 shadow-sm"><X size={20} /></button>
                </div>

                {error && (
                    <div className="bg-white rounded-3xl p-5 shadow-sm border border-rose-200 flex gap-3 items-start" role="alert">
                        <AlertTriangle className="text-rose-500 shrink-0" size={24} />
                        <p className="text-base font-bold text-rose-700">{error}</p>
                    </div>
                )}

                {!scan && !error && <p className="text-center text-slate-400 font-bold py-10">불러오는 중...</p>}

                {scan?.kind === 'place' && <AssetScanPlace scan={scan} onChecked={load} onError={setError} />}

                {asset && place && (
                    <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 space-y-3">
                        <div>
                            <p className="font-mono text-xs text-slate-400">{asset.assetNumber}</p>
                            <h1 className="text-2xl font-black text-slate-900 mt-1">{asset.name}</h1>
                            <p className="text-sm font-bold text-slate-500 mt-1">
                                {[asset.categoryName, STATUS_LABEL[asset.operationalStatus] || asset.operationalStatus, asset.modelName].filter(Boolean).join(' · ')}
                            </p>
                        </div>
                        {photoUrlOf(asset) && <img src={photoUrlOf(asset) as string} alt={`${asset.name} 사진`} className="w-full max-h-56 object-contain rounded-2xl border border-slate-200 bg-slate-50" />}
                        <p className="flex items-start gap-1.5 text-base font-black text-slate-800" aria-label="등록된 위치">
                            <MapPin size={18} className="text-orange-500 shrink-0 mt-0.5" />
                            <span>등록된 위치: {[place.roomName, place.furnitureName, place.shelfSlot].filter(Boolean).join(' · ') || '정해지지 않음'}</span>
                        </p>
                        {place.roomId && !place.furnitureName && <p className="text-xs font-bold text-slate-400">어느 자리인지는 아직 정해지지 않았습니다. "사무실 배치"에서 자리에 두면 그림에 표시됩니다.</p>}
                        {place.roomId && <RoomSpotMap roomId={place.roomId} marks={place.furnitureId ? [{ furnitureId: place.furnitureId, tone: 'spot' }] : []} />}
                        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm" aria-label="비품 정보">
                            <dt className="font-bold text-slate-500">관리책임자</dt>
                            <dd className="font-bold text-slate-800">{asset.custodianName || asset.deputyCustodianName ? `정 ${asset.custodianName || '-'} · 부 ${asset.deputyCustodianName || '-'}` : '정해지지 않음'}</dd>
                            <dt className="font-bold text-slate-500">마지막 재물조사</dt>
                            <dd className="font-bold text-slate-800">{asset.location?.lastVerifiedAt ? `${toKSTDateString(new Date(asset.location.lastVerifiedAt))} 확인` : '확인한 기록 없음'}</dd>
                        </dl>
                    </div>
                )}

                {result && !survey && (
                    <p className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 text-sm font-bold text-slate-500">
                        지금 이 비품을 확인하는 재물조사가 진행되고 있지 않습니다.
                    </p>
                )}

                {result && survey && (
                    <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 space-y-3" aria-label="재물조사">
                        <div className="flex items-center justify-between text-sm font-bold text-slate-500">
                            <span>{survey.planName}</span>
                            <span>남은 비품 {survey.remaining.unchecked} / {survey.remaining.total}</span>
                        </div>

                        {!WAITING.includes(survey.status) && (
                            <div className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-4" role="status">
                                <CheckCircle2 className="text-emerald-600 shrink-0" size={32} />
                                <div>
                                    <p className="text-lg font-black text-emerald-800">{justConfirmed ? '확인했습니다' : '이미 확인한 비품입니다'}</p>
                                    <p className="text-sm font-bold text-emerald-700">
                                        결과: {RESULT_LABEL[survey.check?.resultStatus || 'NORMAL']} · 다음 비품의 QR을 카메라로 찍어 주세요.
                                    </p>
                                </div>
                            </div>
                        )}

                        {WAITING.includes(survey.status) && !result.canSubmit && (
                            <p className="rounded-2xl bg-amber-50 p-4 text-sm font-bold text-amber-800">
                                재물조사에 참여하도록 지정되지 않은 계정입니다. 관리자에게 요청해 주세요.
                            </p>
                        )}

                        {WAITING.includes(survey.status) && result.canSubmit && !reporting && (
                            <>
                                <button disabled={busy} onClick={() => submit(survey, { isLocationMatched: true, resultStatus: 'NORMAL' })}
                                    className="w-full py-5 rounded-2xl bg-emerald-600 text-white text-xl font-black shadow-md disabled:opacity-50">
                                    여기 있어요 (확인)
                                </button>
                                <button disabled={busy} onClick={() => setReporting(true)} className="w-full py-3 rounded-2xl bg-slate-100 text-slate-700 text-base font-black">
                                    다른 곳에 있거나 문제가 있어요
                                </button>
                            </>
                        )}

                        {WAITING.includes(survey.status) && result.canSubmit && reporting && (
                            <AssetProblemForm large rooms={rooms} registeredRoomId={asset?.location?.roomId} onCancel={() => setReporting(false)} onSubmit={(input) => submit(survey, input)} />
                        )}
                    </div>
                )}

                {survey && survey.nearby.length > 0 && (
                    <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200" aria-label="이 사무실에 남은 비품">
                        <h2 className="text-sm font-black text-slate-700">이 사무실에서 아직 확인하지 않은 비품 {survey.nearby.length}개</h2>
                        <ul className="mt-2 space-y-1.5">
                            {survey.nearby.slice(0, NEARBY_SHOWN).map(item => (
                                <li key={item.assetId} className="flex items-baseline justify-between gap-3 text-sm">
                                    <span className="font-bold text-slate-900 break-words">{item.name} <span className="font-mono text-[11px] text-slate-400">{item.assetNumber}</span></span>
                                    <span className="shrink-0 text-xs font-bold text-orange-700">{[item.furnitureName, item.shelfSlot].filter(Boolean).join(' · ') || '자리 미정'}</span>
                                </li>
                            ))}
                        </ul>
                        {survey.nearby.length > NEARBY_SHOWN && <p className="mt-2 text-xs font-bold text-slate-400">외 {survey.nearby.length - NEARBY_SHOWN}개</p>}
                    </div>
                )}

                <button onClick={onClose} className="w-full py-3 rounded-2xl bg-white text-slate-600 text-sm font-black shadow-sm border border-slate-200">자산관리 화면으로</button>
            </div>
        </div>
    );
};

export default AssetScanPage;
