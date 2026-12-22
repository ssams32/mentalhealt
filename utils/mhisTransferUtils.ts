import type { Referral, SuicideAttempterReferral } from '../types';
import type {
    LedgerType,
    MhisDateTimeRange,
    MhisDropdownSelections,
    MhisGender,
    MhisQueuePayload,
    MhisRequiredDropdownKey,
    MhisScheduleMode,
    MhisTransferStatus,
    NormalizedMhisLedgerRow,
    ReferralMemoItem,
} from '../types/mhisTransfer';

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const REQUIRED_DROPDOWN_KEYS: ReadonlyArray<MhisRequiredDropdownKey> = [
    'urgency',
    'informantSelfStatus',
    'counselingHistory',
    'counselingType',
    'counselingCategory',
    'problemType',
    'mentalHealthProblemType',
    'actionClosureType',
    'infoAcquisitionRoute',
];

// 상담구분(counselingCategory)은 MHIS 실화면에서 회색 비활성 상태로 선택지가 미확인되어,
// 팝업·서버 저장 잠금 대상에서 제외하고 payload에는 빈값('')으로 내보낸다(실제 MHIS 입력 단계에서 막힐 수 있음).
export const PENDING_CONFIRMATION_DROPDOWN_KEYS: ReadonlySet<MhisRequiredDropdownKey> = new Set([
    'counselingCategory',
]);

export const ENFORCED_REQUIRED_DROPDOWN_KEYS: ReadonlyArray<MhisRequiredDropdownKey> =
    REQUIRED_DROPDOWN_KEYS.filter((key) => !PENDING_CONFIRMATION_DROPDOWN_KEYS.has(key));

export const ENQUEUE_CONFLICT_STATUSES: ReadonlySet<MhisTransferStatus> = new Set([
    'QUEUED',
    'TRANSFER_IN_PROGRESS',
    'CONFIRMED_SAVED',
    'SAVE_UNCERTAIN_MANUAL_CHECK',
]);

export function isValidHHMM(value: string | undefined | null): value is string {
    if (!value) return false;
    return HHMM_REGEX.test(value);
}

export function getMhisByteLength(
    text: string,
    encoding: 'UTF-8' | 'EUC-KR_APPROX' = 'UTF-8',
): number {
    if (encoding === 'UTF-8') {
        return new TextEncoder().encode(text).length;
    }
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
        bytes += text.charCodeAt(i) <= 0x7f ? 1 : 2;
    }
    return bytes;
}

export function calculateCounselingDateTimeRange(
    counselingDate: string,
    counselingTime: string,
    durationMinutes: number,
): MhisDateTimeRange {
    if (!isValidHHMM(counselingTime)) {
        throw new Error('INVALID_COUNSELING_TIME');
    }
    if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
        throw new Error('INVALID_DURATION_MINUTES');
    }

    const [year, month, day] = counselingDate.split('-').map(Number);
    const [hour, minute] = counselingTime.split(':').map(Number);

    const startUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const endUtc = new Date(startUtcMs + durationMinutes * 60 * 1000);

    const pad = (n: number) => String(n).padStart(2, '0');
    const endDate = `${endUtc.getUTCFullYear()}-${pad(endUtc.getUTCMonth() + 1)}-${pad(endUtc.getUTCDate())}`;
    const endTime = `${pad(endUtc.getUTCHours())}:${pad(endUtc.getUTCMinutes())}`;

    return {
        startDate: counselingDate,
        startTime: counselingTime,
        endDate,
        endTime,
        durationMinutes,
    };
}

export function extractLatestMemoContent(
    ledgerType: LedgerType,
    notes: ReadonlyArray<ReferralMemoItem> | undefined | null,
): string {
    if (!notes || notes.length === 0) return '';
    return ledgerType === 'REFERRAL'
        ? (notes[0]?.content ?? '')
        : (notes[notes.length - 1]?.content ?? '');
}

export function normalizeLedgerRowForMhis(
    ledgerType: LedgerType,
    row: Referral | SuicideAttempterReferral,
): NormalizedMhisLedgerRow {
    if (ledgerType === 'REFERRAL') {
        const r = row as Referral;
        return {
            rowId: r.referralId || r.refNo,
            ledgerType: 'REFERRAL',
            name: r.name || '',
            gender: r.gender,
            birthDate: r.birthDate,
            age: r.age,
            phone: r.phone || '',
            homePhone: '',
            address: r.address || '',
            referrerName: r.requestorName || r.requesterName || '',
            referrerPhone: r.requesterPhone || '',
            diagnosis: r.diagnosisName || '',
            interventionContent: r.interventionContent || '',
            actionResult: r.actionResult || '',
            referralRoute: r.referralPath || '',
            referralOrg: r.requestAgency || '',
            region: r.region || '',
            criLevel: r.criLevel ?? null,
            closureStatus: r.closureStatus,
            registrationStatus: r.registrationStatus,
            phoneRequest: Boolean(r.phoneRequest),
            writtenRequest: Boolean(r.writtenRequest),
            diagnosisProtectionRequest: Boolean(r.diagnosisProtectionRequest),
            policeIntervention: Boolean(r.policeIntervention),
            team: r.team || '',
            isWebsiteReferral: Boolean(r.isWebsiteReferral),
            problem: r.problem || '',
            counselingDate: r.requestDate || '',
            notes: r.notes || [],
            counselingTime: r.counselingTime,
            counselingDurationMinutes: r.counselingDurationMinutes,
            mhisTransferStatus: r.mhisTransferStatus,
            mhisLastFailureReason: r.mhisLastFailureReason,
            mhisDedupeHash: r.mhisDedupeHash,
            mhisActiveQueueId: r.mhisActiveQueueId,
        };
    }

    const sa = row as SuicideAttempterReferral;
    return {
        rowId: sa.uid,
        ledgerType: 'SUICIDE_ATTEMPTER',
        name: sa.name || '',
        gender: sa.gender,
        birthDate: sa.birthDate || '',
        age: sa.age,
        phone: sa.phoneNumber || '',
        homePhone: '',
        address: sa.address || '',
        referrerName: sa.pic || '',
        referrerPhone: '',
        diagnosis: '',
        interventionContent: '',
        actionResult: sa.interventionStatus || sa.processingStatus || '',
        referralRoute: sa.requestAgency || '',
        referralOrg: sa.requestAgency || '',
        region: sa.region || '',
        criLevel: null,
        infoTarget: sa.infoTarget,
        closureStatus:
            sa.registrationStatus === '종결' ||
            sa.processingStatus === '거부' ||
            sa.processingStatus === '개인정보파기'
                ? '종결'
                : '미종결',
        registrationStatus: sa.registrationStatus,
        processingStatus: sa.processingStatus,
        counselingDate: sa.receiptDate || '',
        notes: sa.notes || [],
        counselingTime: sa.counselingTime,
        counselingDurationMinutes: sa.counselingDurationMinutes,
        mhisTransferStatus: sa.mhisTransferStatus,
        mhisLastFailureReason: sa.mhisLastFailureReason,
        mhisDedupeHash: sa.mhisDedupeHash,
        mhisActiveQueueId: sa.mhisActiveQueueId,
    };
}

export function extractInitialCounselingContent(
    ledgerType: LedgerType,
    row: NormalizedMhisLedgerRow,
): string {
    if (row.interventionContent && row.interventionContent.trim() !== '') {
        return row.interventionContent;
    }
    return extractLatestMemoContent(ledgerType, row.notes);
}

export function mapLedgerGenderToMhis(gender?: string): MhisGender {
    if (gender === '남성') return 'MALE';
    if (gender === '여성') return 'FEMALE';
    return 'OTHER';
}

export function areAllRequiredDropdownsSelected(selections: MhisDropdownSelections): boolean {
    return ENFORCED_REQUIRED_DROPDOWN_KEYS.every((key) => (selections?.[key] ?? '').trim() !== '');
}

export function normalizeName(name: string): string {
    return name.trim().replace(/\s+/g, '').toLowerCase();
}

export function normalizeBirthOrPhone(birthDate?: string, phone?: string): string {
    const cleanBirth = (birthDate ?? '').replace(/[^0-9]/g, '');
    const cleanPhone = (phone ?? '').replace(/[^0-9]/g, '');
    return `${cleanBirth}|${cleanPhone}`;
}

export async function sha256Hex(raw: string): Promise<string> {
    const encoded = new TextEncoder().encode(raw);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

export async function computeBlockingDedupeHash(params: {
    name: string;
    birthDate?: string;
    phone?: string;
    counselingDate: string;
    counselingTime: string;
}): Promise<string> {
    if (!isValidHHMM(params.counselingTime)) {
        throw new Error('INVALID_COUNSELING_TIME');
    }
    const canonical = [
        normalizeName(params.name),
        normalizeBirthOrPhone(params.birthDate, params.phone),
        params.counselingDate.trim(),
        params.counselingTime,
    ].join('::');

    return sha256Hex(canonical);
}

export async function issueLockedOneTimeToken(payload: MhisQueuePayload): Promise<{
    inputSha256: string;
    rawOneTimeToken: string;
    oneTimeTokenHash: string;
}> {
    const inputSha256 = await sha256Hex(JSON.stringify(payload));
    const randomBytes = new Uint8Array(24);
    globalThis.crypto.getRandomValues(randomBytes);
    const nonce = Array.from(randomBytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

    const rawOneTimeToken = `${nonce}.${inputSha256.slice(0, 16)}`;
    const oneTimeTokenHash = await sha256Hex(`${rawOneTimeToken}:${inputSha256}`);

    return { inputSha256, rawOneTimeToken, oneTimeTokenHash };
}

export function computeScheduledAt(
    mode: MhisScheduleMode,
    now: Date,
    scheduledClockTime?: string,
): Date {
    if (mode === 'IMMEDIATE') return new Date(now.getTime());
    if (mode === 'AFTER_10_MIN') return new Date(now.getTime() + 10 * 60 * 1000);
    if (!isValidHHMM(scheduledClockTime)) {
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
