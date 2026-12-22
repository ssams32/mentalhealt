import crypto from 'crypto';

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export const STATS_DOWNLOAD_JOB_TYPE = 'STATS_DOWNLOAD';

export const STATS_DOWNLOAD_SLOTS = Object.freeze([
    '1.개별상담',
    '2.자원조정',
    '3.일반상담',
    '4.등퇴록대장',
    '5.ISP수립',
]);

export const STATS_DOWNLOAD_SLOT_SET = new Set(STATS_DOWNLOAD_SLOTS);

export const REQUIRED_DROPDOWN_KEYS = Object.freeze([
    'urgency',
    'informantSelfStatus',
    'counselingHistory',
    'counselingType',
    'counselingCategory',
    'problemType',
    'mentalHealthProblemType',
    'actionClosureType',
    'infoAcquisitionRoute',
]);

// 상담구분(counselingCategory)은 MHIS 실화면에서 회색 비활성 상태로 선택지가 미확인되어,
// 저장 검증 잠금 대상에서 제외하고 payload에는 빈값('')으로 내보낸다(실제 MHIS 입력 단계에서 막힐 수 있음).
export const PENDING_CONFIRMATION_DROPDOWN_KEYS = new Set(['counselingCategory']);

export const ENFORCED_REQUIRED_DROPDOWN_KEYS = Object.freeze(
    REQUIRED_DROPDOWN_KEYS.filter((key) => !PENDING_CONFIRMATION_DROPDOWN_KEYS.has(key)),
);

export const ENQUEUE_CONFLICT_STATUSES = new Set([
    'QUEUED',
    'TRANSFER_IN_PROGRESS',
    'CONFIRMED_SAVED',
    'SAVE_UNCERTAIN_MANUAL_CHECK',
]);

export function isValidHHMM(value) {
    if (!value || typeof value !== 'string') return false;
    return HHMM_REGEX.test(value);
}

export function getMhisByteLength(text, encoding = 'UTF-8') {
    const safe = typeof text === 'string' ? text : '';
    if (encoding === 'UTF-8') {
        return Buffer.byteLength(safe, 'utf8');
    }
    let bytes = 0;
    for (let i = 0; i < safe.length; i += 1) {
        bytes += safe.charCodeAt(i) <= 0x7f ? 1 : 2;
    }
    return bytes;
}

export function calculateCounselingDateTimeRange(counselingDate, counselingTime, durationMinutes) {
    if (!isValidHHMM(counselingTime)) {
        throw new Error('INVALID_COUNSELING_TIME');
    }
    if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
        throw new Error('INVALID_DURATION_MINUTES');
    }
    if (typeof counselingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(counselingDate.trim())) {
        throw new Error('INVALID_COUNSELING_DATE');
    }

    const [year, month, day] = counselingDate.trim().split('-').map(Number);
    const [hour, minute] = counselingTime.split(':').map(Number);

    const startUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const endUtc = new Date(startUtcMs + durationMinutes * 60 * 1000);

    const pad = (n) => String(n).padStart(2, '0');
    const endDate = `${endUtc.getUTCFullYear()}-${pad(endUtc.getUTCMonth() + 1)}-${pad(endUtc.getUTCDate())}`;
    const endTime = `${pad(endUtc.getUTCHours())}:${pad(endUtc.getUTCMinutes())}`;

    return {
        startDate: counselingDate.trim(),
        startTime: counselingTime,
        endDate,
        endTime,
        durationMinutes,
    };
}

export function areAllRequiredDropdownsSelected(selections) {
    if (!selections || typeof selections !== 'object') return false;
    return ENFORCED_REQUIRED_DROPDOWN_KEYS.every(
        (key) => typeof selections[key] === 'string' && selections[key].trim() !== '',
    );
}

export function normalizeName(name) {
    return String(name ?? '').trim().replace(/\s+/g, '').toLowerCase();
}

export function normalizeBirthOrPhone(birthDate, phone) {
    const cleanBirth = String(birthDate ?? '').replace(/[^0-9]/g, '');
    const cleanPhone = String(phone ?? '').replace(/[^0-9]/g, '');
    return `${cleanBirth}|${cleanPhone}`;
}

export async function sha256Hex(raw) {
    return crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex');
}

export async function computeBlockingDedupeHash(params) {
    if (!isValidHHMM(params?.counselingTime)) {
        throw new Error('INVALID_COUNSELING_TIME');
    }
    const canonical = [
        normalizeName(params.name),
        normalizeBirthOrPhone(params.birthDate, params.phone),
        String(params.counselingDate ?? '').trim(),
        params.counselingTime,
    ].join('::');

    return sha256Hex(canonical);
}

export async function issueLockedOneTimeToken(payload) {
    const inputSha256 = await sha256Hex(JSON.stringify(payload));
    const nonce = crypto.randomBytes(24).toString('hex');
    const rawOneTimeToken = `${nonce}.${inputSha256.slice(0, 16)}`;
    const oneTimeTokenHash = await sha256Hex(`${rawOneTimeToken}:${inputSha256}`);
    return { inputSha256, rawOneTimeToken, oneTimeTokenHash };
}

export function computeScheduledAt(mode, now, scheduledClockTime) {
    if (mode === 'IMMEDIATE') return new Date(now.getTime());
    if (mode === 'AFTER_10_MIN') return new Date(now.getTime() + 10 * 60 * 1000);
    if (mode !== 'AT_TIME' || !isValidHHMM(scheduledClockTime)) {
        throw new Error('INVALID_SCHEDULED_CLOCK_TIME');
    }
    const [hh, mm] = scheduledClockTime.split(':').map(Number);
    const target = new Date(now.getTime());
    target.setHours(hh, mm, 0, 0);
    if (target.getTime() <= now.getTime()) {
        throw new Error('PAST_SCHEDULED_CLOCK_TIME');
    }
    return target;
}

export function isValidIsoCalendarDate(value) {
    if (typeof value !== 'string') return false;
    const match = ISO_DATE_REGEX.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const utc = new Date(Date.UTC(year, month - 1, day));
    return (
        utc.getUTCFullYear() === year &&
        utc.getUTCMonth() + 1 === month &&
        utc.getUTCDate() === day
    );
}

export function resolveCanonicalSlotFileName(slot, originalFileName) {
    if (typeof slot !== 'string' || !STATS_DOWNLOAD_SLOT_SET.has(slot)) {
        throw new Error('INVALID_SLOT_NAME');
    }
    const lower = typeof originalFileName === 'string' ? originalFileName.trim().toLowerCase() : '';
    const ext = lower.endsWith('.xls') ? '.xls' : '.xlsx';
    return `${slot}${ext}`;
}

export function sha256BufferHex(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}
