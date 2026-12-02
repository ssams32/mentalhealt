import React, { useState } from 'react';
import { Archive, CheckCircle2, MapPin } from 'lucide-react';
import { assetApi } from './assetApi';
import { RESULT_LABEL } from './assetText';
import RoomSpotMap from './RoomSpotMap';

export interface ScannedPlace {
    kind: 'place';
    place: { roomId: string | null; roomName: string | null; furnitureId: string; furnitureName: string };
    items: Array<{ id: string; name: string; assetNumber: string; shelfSlot: string | null }>;
    surveys: Array<{ planId: string; planName: string; waitingAssetIds: string[]; results: Record<string, string> }>;
    canSubmit: boolean;
}

const AssetScanPlace: React.FC<{ scan: ScannedPlace; onChecked: () => Promise<void>; onError: (message: string) => void }> = ({ scan, onChecked, onError }) => {
    const [missing, setMissing] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState<{ confirmedCount: number; missingCount: number } | null>(null);
    const survey = scan.surveys[0];
    const waiting = survey ? scan.items.filter(item => survey.waitingAssetIds.includes(item.id)) : [];
    const missingHere = waiting.filter(item => missing.includes(item.id));
    const canCheck = Boolean(survey) && scan.canSubmit && waiting.length > 0;

    const confirm = async () => {
        setBusy(true);
        onError('');
        try {
            const saved = await assetApi('/inventory-checks/place', 'POST', { planId: survey.planId, furnitureId: scan.place.furnitureId, missingAssetIds: missingHere.map(item => item.id) });
            setDone({ confirmedCount: saved.confirmedCount, missingCount: saved.missingCount });
            setMissing([]);
            await onChecked();
        } catch (e: any) {
            onError(e.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 space-y-3">
                <p className="flex items-center gap-1.5 text-xs font-black text-slate-400"><Archive size={14} />보관함·자리</p>
                <h1 className="text-2xl font-black text-slate-900">{scan.place.furnitureName}</h1>
                <p className="flex items-center gap-1.5 text-base font-black text-slate-800">
                    <MapPin size={18} className="text-orange-500" />{scan.place.roomName || '사무실 미정'} · 비품 {scan.items.length}개
                </p>
                {scan.place.roomId && <RoomSpotMap roomId={scan.place.roomId} marks={[{ furnitureId: scan.place.furnitureId, tone: 'spot' }]} />}
            </div>

            <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 space-y-3" aria-label="여기에 있는 비품">
                {survey && <p className="text-sm font-bold text-slate-500">{survey.planName}</p>}
                {done && (
                    <div className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-4" role="status">
                        <CheckCircle2 className="text-emerald-600 shrink-0" size={32} />
                        <p className="text-base font-black text-emerald-800">
                            {done.confirmedCount}개를 확인했습니다{done.missingCount > 0 ? ` · ${done.missingCount}개는 "없음"으로 기록했습니다` : ''}.
                        </p>
                    </div>
                )}
                {scan.items.length === 0 && <p className="text-sm font-bold text-slate-500">여기에 등록된 비품이 없습니다.</p>}
                <ul className="space-y-2">
                    {scan.items.map(item => {
                        const isWaiting = canCheck && survey.waitingAssetIds.includes(item.id);
                        const isMissing = missing.includes(item.id);
                        const result = survey?.results[item.id];
                        return (
                            <li key={item.id} className={`flex items-center gap-3 rounded-2xl p-3 ${isWaiting && isMissing ? 'bg-rose-50' : 'bg-slate-50'}`}>
                                <div className="min-w-0 flex-1">
                                    <p className="text-base font-black text-slate-900 break-words">{item.name}</p>
                                    <p className="text-xs font-bold text-slate-500">
                                        <span className="font-mono">{item.assetNumber}</span>{item.shelfSlot ? ` · ${item.shelfSlot}` : ''}
                                    </p>
                                </div>
                                {isWaiting && (
                                    <button onClick={() => setMissing(isMissing ? missing.filter(id => id !== item.id) : [...missing, item.id])} aria-pressed={isMissing} aria-label={`${item.name} 없음`}
                                        className={`shrink-0 px-3 py-2 rounded-xl text-sm font-black ${isMissing ? 'bg-rose-600 text-white' : 'bg-white border border-slate-300 text-slate-600'}`}>
                                        {isMissing ? '없음' : '없어요'}
                                    </button>
                                )}
                                {result && <span className={`shrink-0 text-xs font-black ${result === 'NORMAL' ? 'text-emerald-700' : 'text-rose-700'}`}>{result === 'NORMAL' ? '확인 끝' : RESULT_LABEL[result] || result}</span>}
                            </li>
                        );
                    })}
                </ul>

                {!survey && scan.items.length > 0 && <p className="text-sm font-bold text-slate-500">지금 진행 중인 재물조사가 없어 목록만 보여 드립니다.</p>}
                {survey && waiting.length > 0 && !scan.canSubmit && (
                    <p className="rounded-2xl bg-amber-50 p-4 text-sm font-bold text-amber-800">재물조사에 참여하도록 지정되지 않은 계정입니다. 관리자에게 요청해 주세요.</p>
                )}
                {canCheck && (
                    <>
                        <button disabled={busy} onClick={confirm} className="w-full py-5 rounded-2xl bg-emerald-600 text-white text-xl font-black shadow-md disabled:opacity-50">
                            {missingHere.length === 0 ? `${waiting.length}개 모두 있어요 (확인)` : `${waiting.length - missingHere.length}개 있음 · ${missingHere.length}개 없음으로 기록`}
                        </button>
                        <p className="text-xs font-bold text-slate-400">안 보이는 비품만 "없어요"를 누른 뒤 아래 단추를 누르세요. 다른 곳에 있거나 고장 난 비품은 그 비품의 QR을 찍어 따로 알려 주세요.</p>
                    </>
                )}
                {survey && scan.items.length > 0 && waiting.length === 0 && !done && (
                    <p className="flex items-center gap-2 rounded-2xl bg-emerald-50 p-4 text-base font-black text-emerald-800" role="status"><CheckCircle2 size={24} className="text-emerald-600" />여기 있는 비품은 모두 조사를 마쳤습니다.</p>
                )}
            </div>
        </>
    );
};

export default AssetScanPlace;
