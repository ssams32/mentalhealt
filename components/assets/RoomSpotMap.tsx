import React, { useEffect, useMemo, useState } from 'react';
import { LayoutObject, sceneOf, sceneParts } from '../../utils/officeScene';
import { assetApi } from './assetApi';
import { PartFaces, RoomShell, SpotArrow, footprintPoints, topOf } from './officeDrawing';

interface RoomPicture { gridWidth: number; gridDepth: number; objects: LayoutObject[]; }

type Tone = 'spot' | 'waiting' | 'done';
export interface SpotMark { furnitureId: string; tone: Tone; note?: string; }

const TONE_COLORS: Record<Tone, { fill: string; line: string; text: string }> = {
    spot: { fill: '#fdba74', line: '#ea580c', text: '#9a3412' },
    waiting: { fill: '#fdba74', line: '#ea580c', text: '#9a3412' },
    done: { fill: '#86efac', line: '#16a34a', text: '#166534' },
};

const RoomSpotMap: React.FC<{ roomId: string; marks: SpotMark[] }> = ({ roomId, marks }) => {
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
    const marked = marks.flatMap(mark => {
        const object = room.objects.find(candidate => candidate.furnitureId === mark.furnitureId);
        return object ? [{ ...mark, object, colors: TONE_COLORS[mark.tone], top: topOf(object, room.objects, scene.project) }] : [];
    });
    const spot = marked.find(mark => mark.tone === 'spot');

    return (
        <div className="rounded-2xl border border-slate-200 overflow-hidden" style={{ background: 'linear-gradient(180deg,#eef2ff 0%,#f8fafc 60%)' }}>
            <svg viewBox={`0 0 ${scene.width} ${scene.height}`} style={{ width: '100%', display: 'block' }} role="img" aria-label={spot ? `사무실 그림: ${spot.object.label} 자리 표시` : '사무실 그림'}>
                <RoomShell scene={scene} grid={{ width: room.gridWidth, depth: room.gridDepth }} />
                {marked.map(({ furnitureId, tone, object, colors }) => (
                    <polygon key={furnitureId} data-spot={furnitureId} data-tone={tone} points={footprintPoints(object, scene.project)} fill={colors.fill} stroke={colors.line} strokeWidth={3}>
                        {tone === 'spot' && <animate attributeName="fill-opacity" values="0.9;0.3;0.9" dur="1s" repeatCount="indefinite" />}
                    </polygon>
                ))}
                {painted.map(({ part }, index) => <PartFaces key={index} part={part} project={scene.project} />)}
                {marked.map(({ furnitureId, tone, note, object, colors, top }) => (
                    <g key={furnitureId}>
                        <polygon points={footprintPoints(object, scene.project)} fill="none" stroke={colors.line} strokeWidth={3} strokeDasharray={tone === 'done' ? undefined : '6 4'} />
                        {tone !== 'done' && <text x={top.sx} y={top.sy - 8} textAnchor="middle" fontSize={tone === 'spot' ? 22 : 16} fontWeight={800} fill={colors.text} stroke="#ffffff" strokeWidth={5} paintOrder="stroke">{[object.label, note].filter(Boolean).join(' · ')}</text>}
                        {tone === 'spot' && <SpotArrow at={{ sx: top.sx, sy: top.sy - 10 }} size={1.8} />}
                    </g>
                ))}
            </svg>
        </div>
    );
};

export default RoomSpotMap;
