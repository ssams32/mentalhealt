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

export { FOLLOW_UP_LABEL, RESULT_LABEL } from '../../utils/inventoryReport';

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
    custodianName?: string | null;
    deputyCustodianName?: string | null;
    photoUpdatedAt?: string | null;
    location?: { roomId?: string | null; furnitureId?: string | null; shelfSlot?: string | null; lastVerifiedAt?: string | null } | null;
    acquisitionDate?: string | null;
    acquisitionCost?: number | null;
    notes?: string | null;
    createdAt?: string;
}

export interface RoomItem { id: string; name: string; code: string; gridWidth?: number | null; gridDepth?: number | null; }
export interface CategoryItem { id: string; code: string; name: string; }

export interface CheckInput {
    isLocationMatched: boolean;
    resultStatus: string;
    actualRoomId?: string;
    memo?: string;
}
