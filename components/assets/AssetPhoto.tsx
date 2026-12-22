import React, { useRef, useState } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import { assetApi } from './assetApi';
import { AssetItem } from './assetText';

const LONGEST_SIDE_PX = 1280;
const JPEG_QUALITY = 0.8;

export const photoUrlOf = (asset: Pick<AssetItem, 'id' | 'photoUpdatedAt'>) => (asset.photoUpdatedAt ? `/api/assets-v2/assets/${asset.id}/photo?v=${encodeURIComponent(asset.photoUpdatedAt)}` : null);

export async function shrunkJpeg(file: Blob): Promise<string> {
    const picture = await createImageBitmap(file);
    try {
        const scale = Math.min(1, LONGEST_SIDE_PX / Math.max(picture.width, picture.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(picture.width * scale);
        canvas.height = Math.round(picture.height * scale);
        (canvas.getContext('2d') as CanvasRenderingContext2D).drawImage(picture, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    } finally {
        picture.close();
    }
}

const AssetPhoto: React.FC<{ asset: AssetItem; canChange: boolean; onChanged: (asset: AssetItem) => void }> = ({ asset, canChange, onChanged }) => {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const picker = useRef<HTMLInputElement>(null);
    const url = photoUrlOf(asset);

    const run = async (change: () => Promise<{ data: AssetItem }>) => {
        setBusy(true);
        setError('');
        try {
            onChanged((await change()).data);
        } catch (e: any) {
            setError(e.message || '사진을 처리하지 못했습니다.');
        } finally {
            setBusy(false);
        }
    };
    const choose = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) run(async () => assetApi(`/assets/${asset.id}/photo`, 'PUT', { image: await shrunkJpeg(file) }));
    };
    const remove = () => {
        if (window.confirm('이 비품의 사진을 뺄까요?')) run(() => assetApi(`/assets/${asset.id}/photo`, 'DELETE'));
    };

    if (!url && !canChange) return null;
    return (
        <section aria-label="비품 사진" className="space-y-2">
            {url && <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`${asset.name} 사진`} className="w-full max-w-xs max-h-56 object-contain rounded-xl border border-slate-200 bg-slate-50" /></a>}
            {canChange && (
                <div className="flex flex-wrap items-center gap-2">
                    <input ref={picker} type="file" accept="image/*" capture="environment" aria-label="사진 파일" onChange={choose} className="hidden" />
                    <button type="button" disabled={busy} onClick={() => picker.current?.click()} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-semibold flex items-center gap-1 disabled:opacity-50">
                        <Camera size={14} />{busy ? '처리하는 중…' : url ? '사진 바꾸기' : '사진 넣기'}
                    </button>
                    {url && <button type="button" disabled={busy} onClick={remove} className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-500 text-sm flex items-center gap-1"><Trash2 size={14} />사진 빼기</button>}
                </div>
            )}
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </section>
    );
};

export default AssetPhoto;
