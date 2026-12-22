export const RESULT_LABEL: Record<string, string> = {
    NORMAL: '정상',
    LOCATION_MISMATCH: '다른 곳에 있음',
    INFO_MISMATCH: '대장 내용과 다름',
    REPAIR_NEEDED: '수리 필요',
    DAMAGED: '고장·파손',
    LOST_SUSPECTED: '못 찾음',
    QR_DAMAGED: '라벨 손상',
    QR_MISATTACHED: '라벨이 잘못 붙음',
    DUPLICATE_SUSPECTED: '중복 등록 의심',
    UNVERIFIABLE: '확인 불가',
};

export const FOLLOW_UP_LABEL: Record<string, string> = {
    NONE: '기록만 남김',
    UPDATE_OFFICIAL_LOCATION: '찾은 곳으로 등록 위치 변경',
    RESTORE_ORIGINAL_LOCATION: '원래 자리로 돌려놓기',
    REQUEST_REPAIR: '수리 맡기기',
    MARK_LOST_SUSPECT: '분실 의심으로 관리',
    REISSUE_QR: '라벨 다시 만들기',
};

const UNCHECKED_LABEL = '확인 안 함';
const NO_ROOM_LABEL = '위치 미정';
const WAITING_STATUSES = ['UNCHECKED', 'RECHECK_REQUESTED'];

export interface RoomProgress { roomId: string | null; room: string; total: number; waiting: number; }

/** How far a survey is in each room that has assets to check, rooms by name and assets without a room last. */
export function roomProgressOf(targets: Array<{ status: string; registeredLocation?: { roomId?: string | null } | null }>, rooms: Array<{ id: string; name: string }>): RoomProgress[] {
    const known = [...rooms].sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(room => ({ roomId: room.id as string | null, room: room.name }));
    const roomIdOf = (target: { registeredLocation?: { roomId?: string | null } | null }) => (known.some(room => room.roomId === target.registeredLocation?.roomId) ? target.registeredLocation?.roomId as string : null);
    return [...known, { roomId: null, room: NO_ROOM_LABEL }].map(room => {
        const inRoom = targets.filter(target => roomIdOf(target) === room.roomId);
        return { ...room, total: inRoom.length, waiting: inRoom.filter(target => WAITING_STATUSES.includes(target.status)).length };
    }).filter(room => room.total > 0);
}

interface ReportTarget {
    status: string;
    registeredLocation?: { roomId?: string | null } | null;
    asset?: { name: string; assetNumber: string } | null;
    check?: {
        resultStatus: string;
        approvalStatus: string;
        actualRoomId?: string | null;
        memo?: string | null;
        isQrScanned?: boolean;
        followUpAction?: string | null;
    } | null;
}

export interface InventoryReportRow {
    assetNumber: string;
    name: string;
    room: string;
    result: string;
    note: string;
    action: string;
}

/** Printable result of one inventory survey: the counts, and one row per asset ordered by room and asset number. */
export function inventoryReportOf(targets: ReportTarget[], rooms: Array<{ id: string; name: string }>) {
    const roomName = (id?: string | null) => rooms.find(room => room.id === id)?.name || NO_ROOM_LABEL;
    const resultOf = (target: ReportTarget) => (WAITING_STATUSES.includes(target.status) || !target.check ? null : target.check.resultStatus);
    const count = (matches: (result: string | null) => boolean) => targets.filter(target => matches(resultOf(target))).length;
    const rows: InventoryReportRow[] = targets.map(target => {
        const result = resultOf(target);
        const check = result ? target.check : null;
        const settled = check?.approvalStatus === 'APPROVED';
        return {
            assetNumber: target.asset?.assetNumber || '',
            name: target.asset?.name || '',
            room: roomName(target.registeredLocation?.roomId),
            result: result ? RESULT_LABEL[result] || result : UNCHECKED_LABEL,
            note: [check?.actualRoomId ? `지금 있는 곳: ${roomName(check.actualRoomId)}` : '', check?.memo || '', result === 'NORMAL' && check?.isQrScanned ? 'QR 확인' : ''].filter(Boolean).join(' · '),
            action: !check || result === 'NORMAL' ? '' : settled ? FOLLOW_UP_LABEL[check.followUpAction || 'NONE'] || '' : '관리자 확인 전',
        };
    }).sort((a, b) => (a.room === NO_ROOM_LABEL ? 1 : 0) - (b.room === NO_ROOM_LABEL ? 1 : 0) || a.room.localeCompare(b.room, 'ko') || a.assetNumber.localeCompare(b.assetNumber, 'ko'));
    return {
        summary: {
            total: targets.length,
            normal: count(result => result === 'NORMAL'),
            problem: count(result => result !== null && result !== 'NORMAL' && result !== 'LOST_SUSPECTED'),
            notFound: count(result => result === 'LOST_SUSPECTED'),
            unchecked: count(result => result === null),
        },
        rows,
    };
}
