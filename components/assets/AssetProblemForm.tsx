import React, { useState } from 'react';
import { CheckInput, RESULT_LABEL, RoomItem } from './assetText';

const PROBLEMS = ['LOCATION_MISMATCH', 'DAMAGED', 'REPAIR_NEEDED', 'INFO_MISMATCH', 'QR_DAMAGED'];
const MEMO_REQUIRED = ['INFO_MISMATCH'];

interface AssetProblemFormProps {
    rooms: RoomItem[];
    registeredRoomId?: string | null;
    onSubmit: (input: CheckInput) => void;
    onCancel: () => void;
    large?: boolean;
}

const AssetProblemForm: React.FC<AssetProblemFormProps> = ({ rooms, registeredRoomId, onSubmit, onCancel, large }) => {
    const [problem, setProblem] = useState('LOCATION_MISMATCH');
    const [actualRoomId, setActualRoomId] = useState('');
    const [memo, setMemo] = useState('');
    const elsewhere = problem === 'LOCATION_MISMATCH';
    const otherRooms = rooms.filter(room => room.id !== registeredRoomId);
    const ready = (!elsewhere || actualRoomId) && (!MEMO_REQUIRED.includes(problem) || memo.trim().length >= 2);
    const field = `w-full border border-slate-300 rounded-xl bg-white ${large ? 'px-4 py-3 text-base' : 'px-3 py-2 text-sm'}`;

    return (
        <div className="space-y-2" role="group" aria-label="문제 내용">
            <div className="flex flex-wrap gap-2">
                {PROBLEMS.map(key => (
                    <button key={key} type="button" onClick={() => setProblem(key)} aria-pressed={problem === key}
                        className={`rounded-xl font-bold ${large ? 'px-4 py-3 text-base' : 'px-3 py-1.5 text-xs'} ${problem === key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>
                        {RESULT_LABEL[key]}
                    </button>
                ))}
            </div>
            {elsewhere && (
                <select aria-label="지금 있는 곳" value={actualRoomId} onChange={(e) => setActualRoomId(e.target.value)} className={field}>
                    <option value="">지금 있는 곳을 고르세요</option>
                    {otherRooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
                </select>
            )}
            <input aria-label="메모" value={memo} onChange={(e) => setMemo(e.target.value)} className={field}
                placeholder={MEMO_REQUIRED.includes(problem) ? '무엇이 다른지 적어 주세요 (필수)' : '메모 (선택)'} />
            <div className="flex gap-2">
                <button type="button" disabled={!ready} className={`flex-1 rounded-xl bg-rose-600 text-white font-black disabled:opacity-40 ${large ? 'py-4 text-lg' : 'py-2 text-sm'}`}
                    onClick={() => onSubmit({ isLocationMatched: !elsewhere, resultStatus: problem, actualRoomId: elsewhere ? actualRoomId : undefined, memo: memo.trim() || undefined })}>
                    문제 알리기
                </button>
                <button type="button" onClick={onCancel} className={`rounded-xl bg-slate-100 text-slate-600 font-bold ${large ? 'px-5 py-4 text-lg' : 'px-4 py-2 text-sm'}`}>취소</button>
            </div>
        </div>
    );
};

export default AssetProblemForm;
