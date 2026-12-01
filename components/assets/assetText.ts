export const STATUS_LABEL: Record<string, string> = {
    IN_USE: '사용중',
    IN_STORAGE: '보관중',
    RENTED: '대여중',
    REPAIRING: '수리중',
    EXTERNAL_OUT: '외부반출',
    DISPOSAL_PLANNED: '폐기예정',
    DISPOSED: '폐기완료',
    LOST: '분실',
    UNVERIFIED: '미확인',
};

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

export const PLAN_STATUS_LABEL: Record<string, string> = {
    DRAFT: '준비 중',
    IN_PROGRESS: '진행 중',
    COMPLETED: '완료',
    CANCELLED: '취소됨',
};

export interface AssetItem {
    id: string;
    assetNumber: string;
    name: string;
    categoryId?: string | null;
    categoryName?: string | null;
    manufacturer?: string | null;
    modelName?: string | null;
    serialNumber?: string | null;
    operationalStatus: string;
    team?: string | null;
    roomName?: string | null;
    location?: { roomId?: string | null } | null;
    acquisitionDate?: string | null;
    acquisitionCost?: number | null;
    notes?: string | null;
    createdAt?: string;
}

export interface RoomItem { id: string; name: string; code: string; }
export interface CategoryItem { id: string; code: string; name: string; }

export interface CheckInput {
    isLocationMatched: boolean;
    resultStatus: string;
    actualRoomId?: string;
    memo?: string;
}
