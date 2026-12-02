import React, { useEffect, useMemo, useState } from 'react';
import { LayoutObject, sceneOf, sceneParts } from '../../utils/officeScene';
import { assetApi } from './assetApi';
import { PartFaces, RoomShell, SpotArrow, footprintPoints, topOf } from './officeDrawing';

interface RoomPicture { gridWidth: number; gridDepth: number; objects: LayoutObject[]; }

const RoomSpotMap: React.FC<{ roomId: string; furnitureId: string | null }> = ({ roomId, furnitureId }) => {
    const [room, setRoom] = useState<RoomPicture | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        let current = true;
        setRoom(null);
        setError('');
        assetApi(`/rooms/${roomId}/layout`)
            .then(layout => { if (current) setRoom(layout.data); })
            .catch((e: Error) => { if (current) setError(e.message); });
        return () => { current = false; };
    }, [roomId]);

    const scene = useMemo(() => (room ? sceneOf(room.gridWidth, room.gridDepth) : null), [room]);
    const painted = useMemo(() => (room ? sceneParts(room.objects) : []), [room]);

    if (error) return <p className="text-xs font-bold text-slate-400">사무실 그림을 불러오지 못했습니다. ({error})</p>;
    if (!room || !scene || room.objects.length === 0) return null;
    const spot = furnitureId ? room.objects.find(object => object.furnitureId === furnitureId) : undefined;
    const top = spot ? topOf(spot, room.objects, scene.project) : null;

    return (
        <div className="rounded-2xl border border-slate-200 overflow-hidden" style={{ background: 'linear-gradient(180deg,#eef2ff 0%,#f8fafc 60%)' }}>
            <svg viewBox={`0 0 ${scene.width} ${scene.height}`} style={{ width: '100%', display: 'block' }} role="img" aria-label={spot ? `사무실 그림: ${spot.label} 자리 표시` : '사무실 그림'}>
                <RoomShell scene={scene} grid={{ width: room.gridWidth, depth: room.gridDepth }} />
                {spot && (
                    <polygon data-spot={spot.furnitureId} points={footprintPoints(spot, scene.project)} fill="#fdba74" stroke="#ea580c" strokeWidth={3}>
                        <animate attributeName="fill-opacity" values="0.9;0.3;0.9" dur="1s" repeatCount="indefinite" />
                    </polygon>
                )}
                {painted.map(({ part }, index) => <PartFaces key={index} part={part} project={scene.project} />)}
                {spot && top && (
                    <>
                        <polygon points={footprintPoints(spot, scene.project)} fill="none" stroke="#ea580c" strokeWidth={3} strokeDasharray="6 4" />
                        <text x={top.sx} y={top.sy - 8} textAnchor="middle" fontSize={22} fontWeight={800} fill="#9a3412" stroke="#ffffff" strokeWidth={5} paintOrder="stroke">{spot.label}</text>
                        <SpotArrow at={{ sx: top.sx, sy: top.sy - 10 }} size={1.8} />
                    </>
                )}
            </svg>
        </div>
    );
};

export default RoomSpotMap;
