import { FOLLOW_UP_LABEL, RESULT_LABEL } from './inventoryReport';

type Detail = Record<string, unknown>;

export const AUDIT_GROUPS = [
    { key: 'asset', label: '비품' },
    { key: 'place', label: '사무실·분류·배치' },
    { key: 'qr', label: 'QR 라벨' },
    { key: 'survey', label: '재물조사' },
    { key: 'excel', label: '엑셀' },
    { key: 'access', label: '권한·설정' },
] as const;

type GroupKey = typeof AUDIT_GROUPS[number]['key'];

const ACTIONS: Record<string, [GroupKey, string]> = {
    ASSET_CREATED: ['asset', '비품 등록'],
    ASSET_UPDATED: ['asset', '비품 고침'],
    ASSET_DELETED: ['asset', '비품을 목록에서 뺌'],
    ASSET_CUSTODIANS_SET: ['asset', '관리책임자 한꺼번에 넣기'],
    ASSET_PHOTO_SAVED: ['asset', '비품 사진 넣기'],
    ASSET_PHOTO_REMOVED: ['asset', '비품 사진 빼기'],
    ASSET_CATEGORY_CREATED: ['place', '분류 추가'],
    ASSET_CATEGORY_UPDATED: ['place', '분류 고침'],
    ASSET_CATEGORY_DELETED: ['place', '분류 뺌'],
    ASSET_SPACE_CREATED: ['place', '사무실·자리 추가'],
    ASSET_SPACE_UPDATED: ['place', '사무실·자리 고침'],
    ASSET_SPACE_DELETED: ['place', '사무실·자리 뺌'],
    FLOOR_PLAN_CREATED: ['place', '사무실 배치 만들기'],
    FLOOR_PLAN_DRAFT_SAVED: ['place', '사무실 배치 임시 저장'],
    FLOOR_PLAN_PUBLISHED: ['place', '사무실 배치 저장'],
    FLOOR_PLAN_RESTORED: ['place', '사무실 배치 되살리기'],
    FLOOR_PLAN_DELETED: ['place', '사무실 배치 지움'],
    QR_ISSUED: ['qr', 'QR 만들기'],
    QR_REISSUED: ['qr', 'QR 새로 만들기'],
    QR_BULK_ISSUED: ['qr', 'QR 한꺼번에 만들기'],
    PLACE_QR_ISSUED: ['qr', '보관함·자리 QR 만들기'],
    PLACE_QR_REISSUED: ['qr', '보관함·자리 QR 새로 만들기'],
    INVENTORY_PLAN_CREATED: ['survey', '재물조사 만들기'],
    INVENTORY_PLAN_STARTED: ['survey', '재물조사 시작'],
    INVENTORY_PLAN_COMPLETED: ['survey', '재물조사 끝'],
    INVENTORY_PLAN_CANCELLED: ['survey', '재물조사 취소'],
    INVENTORY_CHECK_SUBMITTED: ['survey', '비품 확인'],
    INVENTORY_CHECK_RESUBMITTED: ['survey', '비품 다시 확인'],
    INVENTORY_CHECK_REVIEWED: ['survey', '관리자 검토'],
    INVENTORY_LOCATION_UPDATED: ['survey', '조사 결과로 등록 위치 변경'],
    INVENTORY_UNFOUND_MARKED: ['survey', '못 찾은 비품 기록'],
    INVENTORY_PLACE_CHECKED: ['survey', '보관함 한 번에 확인'],
    IMPORT_UPLOADED: ['excel', '엑셀 올리기'],
    IMPORT_COMMITTED: ['excel', '엑셀로 등록'],
    IMPORT_ROLLED_BACK: ['excel', '엑셀 등록 되돌리기'],
    DATA_EXPORTED: ['excel', '엑셀로 내려받기'],
    ASSET_AUDIT_ACCESS_GRANTED: ['access', '재물조사 참여 직원 지정'],
    ASSET_AUDIT_ACCESS_REVOKED: ['access', '재물조사 참여 직원에서 뺌'],
    INVENTORY_SETTINGS_CHANGED: ['access', '재물조사 참여 설정 변경'],
};

const UNKNOWN_ACTION = '기타 변경';
const DECISION_LABEL: Record<string, string> = { APPROVE: '승인', REJECT: '반려', RECHECK_REQUESTED: '다시 확인 요청' };
const count = (label: string, unit = '개') => (value: unknown) => `${label} ${value}${unit}`;

const DETAIL_PARTS: Array<[string, (value: unknown) => string]> = [
    ['filename', value => `파일 ${value}`],
    ['assetNumber', value => `자산번호 ${value}`],
    ['name', value => `"${value}"`],
    ['code', value => `코드 ${value}`],
    ['assetCount', count('비품')],
    ['targetCount', count('조사 대상')],
    ['totalRows', count('전체', '줄')],
    ['validRows', count('등록 가능', '줄')],
    ['errorRows', count('오류', '줄')],
    ['insertedCount', count('새로 등록')],
    ['updatedCount', count('고침')],
    ['skippedErrorCount', count('건너뜀')],
    ['qrIssuedCount', count('QR')],
    ['insertedRolledBack', count('등록 취소')],
    ['updatedRestored', count('원래대로')],
    ['issuedCount', count('QR')],
    ['confirmedCount', count('확인')],
    ['missingCount', count('못 찾음')],
    ['markedCount', count('못 찾음')],
    ['clearedCount', count('분류가 풀린 비품')],
    ['objectCount', count('가구')],
    ['rowCount', count('내려받은 줄 수', '줄')],
    ['resultStatus', value => `결과: ${RESULT_LABEL[String(value)] || '기타'}`],
    ['decision', value => DECISION_LABEL[String(value)] || '검토'],
    ['followUpAction', value => FOLLOW_UP_LABEL[String(value)] || ''],
    ['allStaffCanSubmit', value => `모든 직원 참여: ${value ? '켬' : '끔'}`],
];

export const auditGroupOf = (action: string): GroupKey | null => (ACTIONS[action] ? ACTIONS[action][0] : null);

/** One change-log entry as plain Korean: what was done, and the details worth reading. */
export function auditText(entry: { action: string; detail?: Detail | null }): { what: string; detail: string } {
    const detail = entry.detail || {};
    return {
        what: ACTIONS[entry.action] ? ACTIONS[entry.action][1] : UNKNOWN_ACTION,
        detail: DETAIL_PARTS.filter(([key]) => detail[key] !== undefined && detail[key] !== null && detail[key] !== '')
            .map(([key, say]) => say(detail[key])).filter(Boolean).join(' · '),
    };
}
