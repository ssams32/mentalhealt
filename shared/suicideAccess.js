export const SUICIDE_PREVENTION_TEAM_KEYWORD = '자살예방';
export const SUICIDE_PREVENTION_TEAM = '자살예방팀';
export const INVALID_SUICIDE_ASSIGNEE_MESSAGE =
    '자살시도자 담당자는 자살예방팀 팀원 또는 팀장·관리자만 지정할 수 있습니다.';

export function normalizeSuicideAccessScope(value) {
    return value === 'all_staff' ? 'all_staff' : 'suicide_team';
}

export function normalizeAnonymizeDestroyedSuicide(value) {
    return value === true;
}

export function isSuicidePreventionTeam(team) {
    return typeof team === 'string' && team.includes(SUICIDE_PREVENTION_TEAM_KEYWORD);
}

export function isActiveStaffRecord(user) {
    if (!user || typeof user !== 'object' || Array.isArray(user)) {
        return false;
    }
    if (user.isSuspended === true || user.isDeleted === true) {
        return false;
    }
    if (user.status !== undefined && user.status !== null && user.status !== '') {
        if (user.status !== 'active') {
            return false;
        }
    }
    return true;
}

export function hasSuicidePreventionBusinessAssignment(assignedBusinesses) {
    if (!Array.isArray(assignedBusinesses)) {
        return false;
    }
    return assignedBusinesses.some((business) => isSuicidePreventionTeam(business));
}

export function isSuicideStatsTeamMember(user) {
    if (!isActiveStaffRecord(user)) {
        return false;
    }
    return (
        isSuicidePreventionTeam(user.team) ||
        hasSuicidePreventionBusinessAssignment(user.assignedBusinesses)
    );
}

function hasSuicideAccessByScope(user, scope) {
    if (!isActiveStaffRecord(user)) {
        return false;
    }
    const normalizedScope = normalizeSuicideAccessScope(scope);
    if (normalizedScope === 'all_staff') {
        return (
            isSuicidePreventionTeam(user.team) ||
            user.role === 'user' ||
            user.role === 'manager' ||
            user.role === 'admin'
        );
    }
    return (
        isSuicidePreventionTeam(user.team) ||
        user.role === 'manager' ||
        user.role === 'admin'
    );
}

export function canBeSuicideAssignee(user, scope = 'suicide_team') {
    return hasSuicideAccessByScope(user, scope);
}

export function canViewSuicideOverview(user, scope = 'suicide_team') {
    return hasSuicideAccessByScope(user, scope);
}

export function filterSuicideAssigneeUsers(users, scope = 'suicide_team') {
    if (!Array.isArray(users)) {
        return [];
    }
    return users.filter(
        (user) =>
            canBeSuicideAssignee(user, scope) &&
            typeof user.name === 'string' &&
            user.name.trim() !== '',
    );
}

export function getEligibleSuicideTeams(users, configuredTeams = [], scope = 'suicide_team') {
    const normalizedScope = normalizeSuicideAccessScope(scope);
    const eligible = filterSuicideAssigneeUsers(users, normalizedScope);
    const eligibleTeamSet = new Set(
        eligible
            .map((user) => (typeof user.team === 'string' ? user.team.trim() : ''))
            .filter(Boolean),
    );
    const ordered = [];
    const seen = new Set();
    const addTeam = (rawTeam) => {
        const name = typeof rawTeam === 'string' ? rawTeam.trim() : '';
        if (name && !seen.has(name)) {
            seen.add(name);
            ordered.push(name);
        }
    };

    const teamList = Array.isArray(configuredTeams) ? configuredTeams : [];
    if (normalizedScope === 'all_staff') {
        for (const team of teamList) {
            addTeam(team);
        }
        for (const team of eligibleTeamSet) {
            addTeam(team);
        }
        return ordered;
    }

    for (const team of teamList) {
        const trimmed = typeof team === 'string' ? team.trim() : '';
        if (trimmed && eligibleTeamSet.has(trimmed)) {
            addTeam(trimmed);
        }
    }
    for (const team of eligibleTeamSet) {
        addTeam(team);
    }
    return ordered;
}

export function filterSuicideAssigneesByTeam(users, selectedTeam, scope = 'suicide_team') {
    const team = typeof selectedTeam === 'string' ? selectedTeam.trim() : '';
    if (!team) {
        return [];
    }
    return filterSuicideAssigneeUsers(users, scope).filter(
        (user) => (typeof user.team === 'string' ? user.team.trim() : '') === team,
    );
}

export function isEligibleSuicideAssigneeName(assigneeName, users, scope = 'suicide_team') {
    if (typeof assigneeName !== 'string') {
        return false;
    }
    const targetName = assigneeName.trim();
    if (!targetName || !Array.isArray(users)) {
        return false;
    }
    return users.some(
        (user) =>
            user &&
            typeof user.name === 'string' &&
            user.name.trim() === targetName &&
            canBeSuicideAssignee(user, scope),
    );
}

export const DESTROYED_PII_FIELDS = new Set([
    'name',
    'gender',
    'birthDate',
    'age',
    'phoneNumber',
    'address',
    'requesterInfo',
    'remarks',
    'notes',
    'attachments',
]);

export function shouldMaskDestroyedSuicideRecord(record, anonymizeEnabled = false) {
    if (!normalizeAnonymizeDestroyedSuicide(anonymizeEnabled)) {
        return false;
    }
    return Boolean(
        record &&
            typeof record === 'object' &&
            !Array.isArray(record) &&
            record.processingStatus === '개인정보파기',
    );
}

export function maskDestroyedSuicideRecordForExport(record, anonymizeEnabled = false) {
    if (!shouldMaskDestroyedSuicideRecord(record, anonymizeEnabled)) {
        return record;
    }
    return {
        ...record,
        name: '',
        gender: '',
        age: '',
        birthDate: '',
        phoneNumber: '',
        address: '',
        requesterInfo: '',
        remarks: '',
        notes: [],
        ...(Array.isArray(record.attachments) ? { attachments: [] } : {}),
    };
}

export function canReverseDestroyedSuicideStatus(
    prevRecord,
    nextProcessingStatus,
    { isAdmin = false } = {},
) {
    const prevStatus = String(prevRecord?.processingStatus ?? '').trim();
    if (prevStatus !== '개인정보파기') {
        return true;
    }
    if (nextProcessingStatus === undefined) {
        return true;
    }
    const nextStatus = String(nextProcessingStatus ?? '').trim();
    if (nextStatus === '개인정보파기') {
        return true;
    }
    return isAdmin === true;
}

export const MIN_SUICIDE_SHARE_PASSWORD_LENGTH = 8;
export const MAX_SUICIDE_SHARE_PASSWORD_LENGTH = 128;

export function validateNewSuicideSharePassword(rawPassword) {
    if (typeof rawPassword !== 'string') {
        return {
            valid: false,
            error: `공유 링크 비밀번호는 공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상 ${MAX_SUICIDE_SHARE_PASSWORD_LENGTH}자 이하로 설정해 주세요.`,
        };
    }
    const trimmed = rawPassword.trim();
    if (!trimmed) {
        return {
            valid: false,
            error: `공백만으로 된 비밀번호는 사용할 수 없습니다. 공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상으로 설정해 주세요.`,
        };
    }
    if (
        trimmed.length < MIN_SUICIDE_SHARE_PASSWORD_LENGTH ||
        rawPassword.length > MAX_SUICIDE_SHARE_PASSWORD_LENGTH
    ) {
        return {
            valid: false,
            error: `공유 링크 비밀번호는 공백 제외 ${MIN_SUICIDE_SHARE_PASSWORD_LENGTH}자 이상 ${MAX_SUICIDE_SHARE_PASSWORD_LENGTH}자 이하로 설정해 주세요.`,
        };
    }
    return { valid: true };
}

export function suicideShareTokenFromSearch(search) {
    try {
        const params = new URLSearchParams(String(search || ''));
        const token = (params.get('suicideShare') || '').trim();
        return token || null;
    } catch {
        return null;
    }
}

const kstTodayFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

export function getTodayKstDateString(now = new Date()) {
    const safeDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    return kstTodayFormatter.format(safeDate);
}

export function parseStrictBirthDateYMD(rawValue) {
    const text = String(rawValue ?? '').trim();
    if (!text) return null;

    let y = 0;
    let m = 0;
    let d = 0;
    const dashed = text.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
    if (dashed) {
        y = Number(dashed[1]);
        m = Number(dashed[2]);
        d = Number(dashed[3]);
    } else if (/^\d{8}$/.test(text)) {
        y = Number(text.slice(0, 4));
        m = Number(text.slice(4, 6));
        d = Number(text.slice(6, 8));
    } else {
        return null;
    }

    if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) {
        return null;
    }
    const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (d > maxDay) {
        return null;
    }
    return {
        year: y,
        month: m,
        day: d,
        formatted: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    };
}

export function deriveAgeFromBirthDate(birthDateText, referenceDate = getTodayKstDateString()) {
    const birth = parseStrictBirthDateYMD(birthDateText);
    if (!birth) return null;
    const refInput =
        referenceDate instanceof Date
            ? getTodayKstDateString(referenceDate)
            : typeof referenceDate === 'number' && Number.isFinite(referenceDate)
              ? `${Math.trunc(referenceDate)}-12-31`
              : String(referenceDate || getTodayKstDateString());
    const ref = parseStrictBirthDateYMD(refInput);
    if (!ref) return null;
    let age = ref.year - birth.year;
    if (ref.month < birth.month || (ref.month === birth.month && ref.day < birth.day)) {
        age -= 1;
    }
    return age >= 0 && age <= 130 ? age : null;
}

export function fromExcelGenderInput(input) {
    const v = String(input ?? '').trim();
    if (!v) return '';
    if (v === '남' || v === '남성') return '남성';
    if (v === '여' || v === '여성') return '여성';
    if (v === '미상' || v === '기타') return '기타';
    return v;
}

const LEGACY_PIC_UNKNOWN_PLACEHOLDER_RE = /^(미상|모름|없음|요청자미상|담당자미상|-+)$/;

export function isLegacyPicNameRecord(rawPic) {
    const text = String(rawPic ?? '').trim();
    if (!text) return false;
    if (/[가-힣ㄱ-ㅎㅏ-ㅣ○◯●]/.test(text)) return true;
    if (/^0\d{1,2}[-\s.]?\d{3,4}[-\s.]?\d{4}$/.test(text)) return true;
    if (!/\d/.test(text) && /[A-Za-z]/.test(text)) return true;
    return false;
}

export function migrateLegacySuicidePicFields(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
        return record;
    }
    const rawPic = String(record.pic ?? '').trim();
    if (!isLegacyPicNameRecord(rawPic)) {
        return record;
    }
    const existingRequester = String(record.requesterInfo ?? '').trim();
    let nextRequester = existingRequester;
    if (!existingRequester) {
        nextRequester = LEGACY_PIC_UNKNOWN_PLACEHOLDER_RE.test(rawPic) ? '' : rawPic;
    } else if (LEGACY_PIC_UNKNOWN_PLACEHOLDER_RE.test(rawPic) || existingRequester.includes(rawPic)) {
        nextRequester = existingRequester;
    } else if (rawPic.includes(existingRequester)) {
        nextRequester = rawPic;
    } else {
        nextRequester = `${existingRequester} ${rawPic}`;
    }
    return {
        ...record,
        requesterInfo: nextRequester,
        pic: '',
    };
}

export function buildReferralTransferPrefillFromSuicide(
    rawSa,
    {
        anonymizeDestroyed = false,
        today = getTodayKstDateString(),
        authorName = '시스템',
        defaultTeam = '',
        noteId = `trans_${Date.now()}`,
    } = {},
) {
    if (!rawSa || typeof rawSa !== 'object') return null;
    const sa = migrateLegacySuicidePicFields(rawSa);
    if (shouldMaskDestroyedSuicideRecord(sa, anonymizeDestroyed)) {
        return null;
    }

    const mappedGender = fromExcelGenderInput(sa.gender);
    const normalizedGender =
        mappedGender === '남성' || mappedGender === '여성' || mappedGender === '기타' ? mappedGender : '기타';
    const manAge = deriveAgeFromBirthDate(sa.birthDate, today);
    const fallbackLegacyAge =
        !String(sa.birthDate || '').trim() && Number.isFinite(Number(sa.age)) && Number(sa.age) > 0
            ? Math.trunc(Number(sa.age))
            : undefined;
    const resolvedAge = manAge !== null ? manAge : fallbackLegacyAge;

    const requesterInfoText = String(sa.requesterInfo || '').trim();
    const remarksText = String(sa.remarks || '').trim();
    const metaParts = [
        `접수일: ${sa.receiptDate || '미상'}`,
        `의뢰기관: ${sa.requestAgency || '미상'}`,
        requesterInfoText ? `의뢰자 정보: ${requesterInfoText}` : '',
        sa.sn || sa.uid ? `고유번호: ${sa.sn || sa.uid}` : '',
        sa.pic ? `PIC: ${sa.pic}` : '',
        sa.birthDate ? `생년월일: ${sa.birthDate}` : '',
        sa.address ? `주소: ${sa.address}` : '',
        remarksText ? `비고: ${remarksText}` : '',
    ].filter(Boolean);

    let combinedNoteContent = `[자살시도자 이력 이전]\n${metaParts.join(' | ')}`;
    const notesList = Array.isArray(sa.notes) ? sa.notes : [];
    const lastNote = notesList.length > 0 ? notesList[notesList.length - 1] : null;
    const latestMemoText =
        (lastNote && typeof lastNote.content === 'string' && lastNote.content.trim()) ||
        (typeof sa.latestNote === 'string' && sa.latestNote.trim()) ||
        '';
    if (latestMemoText) {
        combinedNoteContent += `\n\n[상담이력 (최종본)]\n${latestMemoText}`;
    }

    const prefill = {
        name: String(sa.name || ''),
        birthDate: String(sa.birthDate || ''),
        phone: String(sa.phoneNumber || ''),
        address: String(sa.address || ''),
        gender: normalizedGender,
        requestDate: today,
        requestAgency: String(sa.requestAgency || ''),
        ...(requesterInfoText ? { requestorName: requesterInfoText, requesterName: requesterInfoText } : {}),
        region: String(sa.assignee !== undefined ? sa.region || '' : ''),
        assignee: String(sa.assignee || ''),
        team: defaultTeam,
        closureStatus: '미종결',
        criLevel: 'c',
        referralPath: '직접의뢰',
        reply: false,
        attachments: [],
        notes: [
            {
                id: noteId,
                content: combinedNoteContent,
                author: authorName || '시스템',
                createdAt: today,
            },
        ],
    };
    prefill.region = String(sa.region || '');
    if (resolvedAge !== undefined) {
        prefill.age = resolvedAge;
    }
    if (typeof sa.suicideRiskLevel === 'string' && sa.suicideRiskLevel.trim()) {
        prefill.suicideRiskLevel = sa.suicideRiskLevel.trim();
    }
    if (typeof sa.suicideLinkagePath === 'string' && sa.suicideLinkagePath.trim()) {
        prefill.suicideLinkagePath = sa.suicideLinkagePath.trim();
    }
    return prefill;
}

export function applyAutomaticSuicideClosedDate(
    prevRecord,
    nextRecord,
    todayYmd = getTodayKstDateString(),
) {
    if (!nextRecord || typeof nextRecord !== 'object' || Array.isArray(nextRecord)) {
        return nextRecord;
    }
    const prevReg = String(prevRecord?.registrationStatus ?? '').trim();
    const nextReg = String(nextRecord.registrationStatus ?? '').trim();
    const prevClosed = typeof prevRecord?.closedDate === 'string' ? prevRecord.closedDate.trim() : '';
    const hadClosedDateProp = Boolean(
        prevRecord && Object.prototype.hasOwnProperty.call(prevRecord, 'closedDate'),
    );

    const result = { ...nextRecord };
    delete result.closedDate;

    if (nextReg === '종결') {
        if (prevReg === '종결') {
            if (prevClosed) {
                result.closedDate = prevClosed;
            } else if (hadClosedDateProp) {
                result.closedDate = '';
            }
        } else {
            result.closedDate = todayYmd;
        }
    } else if (prevReg === '종결' || prevClosed || hadClosedDateProp) {
        result.closedDate = '';
    }

    return result;
}

export function resolveSuicideDisplayCode(record) {
    if (!record || typeof record !== 'object') return '';
    const sn = String(record.sn ?? '').trim();
    if (sn) return sn;
    return String(record.uid ?? '').trim();
}

export const SUICIDE_DISPOSAL_PROOF_OPTIONS = [
    '전화 확인',
    '문자·메신저',
    '우편',
    '방문',
    '공문',
    '기타',
];

export function normalizeSuicideDisposalProofMethods(rawValue) {
    if (!Array.isArray(rawValue)) return [];
    const seen = new Set();
    const extras = [];
    for (const entry of rawValue) {
        const text = String(entry ?? '').trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        if (!SUICIDE_DISPOSAL_PROOF_OPTIONS.includes(text)) {
            extras.push(text);
        }
    }
    const orderedKnown = SUICIDE_DISPOSAL_PROOF_OPTIONS.filter((opt) => seen.has(opt));
    return [...orderedKnown, ...extras];
}

export function formatSuicideDisposalProof(record) {
    if (!record || typeof record !== 'object') return '';
    if (String(record.processingStatus ?? '').trim() !== '개인정보파기') {
        return '';
    }
    const methods = normalizeSuicideDisposalProofMethods(record.disposalProofMethods);
    if (methods.length === 0) return '';
    const otherText = String(record.disposalProofOther ?? '').trim();
    return methods
        .map((m) => (m === '기타' && otherText ? `기타(${otherText})` : m))
        .join(', ');
}

export const SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT = 12;
export const SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS = 30;

function normalizePositiveIntOrFallback(rawValue, fallback) {
    if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
    const num = Number(rawValue);
    if (!Number.isFinite(num) || num < 1) return fallback;
    return Math.trunc(num);
}

function normalizeNonNegativeInt(rawValue, fallback = 0) {
    if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
    const num = Number(rawValue);
    if (!Number.isFinite(num) || num < 0) return fallback;
    return Math.trunc(num);
}

export function computeSuicideAbsenceStatus(
    record,
    referenceDate = getTodayKstDateString(),
) {
    const targetCount = normalizePositiveIntOrFallback(
        record?.absenceTargetCount,
        SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT,
    );
    const completedCount = normalizeNonNegativeInt(record?.absenceCompletedCount, 0);
    const periodDays = normalizePositiveIntOrFallback(
        record?.absencePeriodDays,
        SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS,
    );
    const rawStartText = String(record?.absenceStartDate ?? '').trim();
    const parsedStart = parseStrictBirthDateYMD(rawStartText);
    const startDate = parsedStart ? parsedStart.formatted : '';
    const hasAbsenceTracking = Boolean(startDate) || completedCount > 0;
    const progressText = `${completedCount}/${targetCount}`;

    if (!hasAbsenceTracking) {
        return {
            hasAbsenceTracking: false,
            startDate: '',
            targetCount,
            completedCount,
            periodDays,
            progressText,
            elapsedDays: null,
            remainingDays: null,
            dDayText: '',
            status: 'none',
            statusLabel: '',
            summaryText: '',
        };
    }

    const isCompleted = completedCount >= targetCount;
    const refInput =
        referenceDate instanceof Date
            ? getTodayKstDateString(referenceDate)
            : String(referenceDate || getTodayKstDateString());
    const parsedRef = parseStrictBirthDateYMD(refInput);

    let elapsedDays = null;
    let remainingDays = null;
    let dDayText = '';

    if (parsedStart && parsedRef) {
        const startUtcMs = Date.UTC(parsedStart.year, parsedStart.month - 1, parsedStart.day);
        const refUtcMs = Date.UTC(parsedRef.year, parsedRef.month - 1, parsedRef.day);
        const rawDiffDays = Math.floor((refUtcMs - startUtcMs) / 86_400_000);
        elapsedDays = Math.max(0, rawDiffDays);
        remainingDays = periodDays - rawDiffDays;
        if (remainingDays > 0) {
            dDayText = `D-${remainingDays}`;
        } else if (remainingDays === 0) {
            dDayText = 'D-Day';
        } else {
            dDayText = `D+${Math.abs(remainingDays)}`;
        }
    }

    if (isCompleted) {
        const summaryText =
            elapsedDays !== null
                ? `${progressText} · 완료 (${elapsedDays}일 경과)`
                : `${progressText} · 완료`;
        return {
            hasAbsenceTracking: true,
            startDate,
            targetCount,
            completedCount,
            periodDays,
            progressText,
            elapsedDays,
            remainingDays,
            dDayText,
            status: 'completed',
            statusLabel: '완료',
            summaryText,
        };
    }

    if (remainingDays !== null && remainingDays < 0) {
        const summaryText = `${progressText} · ${elapsedDays}일 경과 · ${dDayText} (기간 지남)`;
        return {
            hasAbsenceTracking: true,
            startDate,
            targetCount,
            completedCount,
            periodDays,
            progressText,
            elapsedDays,
            remainingDays,
            dDayText,
            status: 'overdue',
            statusLabel: '기간 지남',
            summaryText,
        };
    }

    let summaryText = `${progressText}회`;
    if (elapsedDays !== null && remainingDays !== null) {
        const remainLabel = remainingDays === 0 ? '오늘 마감' : `${remainingDays}일 남음`;
        summaryText = `${progressText} · ${elapsedDays}일 경과 · ${dDayText} (${remainLabel})`;
    } else {
        summaryText = progressText;
    }

    return {
        hasAbsenceTracking: true,
        startDate,
        targetCount,
        completedCount,
        periodDays,
        progressText,
        elapsedDays,
        remainingDays,
        dDayText,
        status: 'active',
        statusLabel: '진행중',
        summaryText,
    };
}
