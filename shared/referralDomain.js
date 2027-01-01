const KST_TIMEZONE = 'Asia/Seoul';
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const kstDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: KST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

const kstMinuteFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: KST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});

export function toKstDateString(value = new Date()) {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return '';
        if (DATE_ONLY_PATTERN.test(trimmed)) return trimmed;
        const parsed = new Date(trimmed);
        return Number.isNaN(parsed.getTime()) ? '' : kstDateFormatter.format(parsed);
    }
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? '' : kstDateFormatter.format(d);
}

export function todayKst(now = new Date()) {
    return toKstDateString(now);
}

export function resolveReferralRefNoYearYY(rawRequestDate, now = new Date()) {
    const text = String(rawRequestDate ?? '').trim();
    if (text) {
        let y = 0;
        let m = 0;
        let d = 0;
        const sepMatch = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(text);
        if (sepMatch) {
            y = Number(sepMatch[1]);
            m = Number(sepMatch[2]);
            d = Number(sepMatch[3]);
        } else if (/^\d{8}$/.test(text)) {
            y = Number(text.slice(0, 4));
            m = Number(text.slice(4, 6));
            d = Number(text.slice(6, 8));
        } else {
            const kstStr = toKstDateString(text);
            const kstMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(kstStr);
            if (kstMatch) {
                y = Number(kstMatch[1]);
                m = Number(kstMatch[2]);
                d = Number(kstMatch[3]);
            }
        }
        if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1) {
            const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
            if (d <= maxDay) {
                return String(y).slice(-2);
            }
        }
    }
    return todayKst(now).slice(2, 4);
}

export function toKstMinuteString(value = new Date()) {
    if (value === null || value === undefined || value === '') return '';
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? '' : kstMinuteFormatter.format(d);
}

export const REFERRAL_PATH_OPTIONS = [
    '가족',
    '경찰서',
    '소방',
    '의료기관',
    '기타',
    '본인',
    '읍면동 행정복지센터',
    '의뢰기관',
    '이천시청',
    '정신보건기관',
    '보건소',
    '지역사회복지관',
    '지인',
    '게이트키퍼',
];

const REFERRAL_PATH_CANONICAL_SET = new Set(REFERRAL_PATH_OPTIONS);

const REFERRAL_PATH_ALIAS_MAP = new Map([
    ['health-center', '보건소'],
    ['medical-institution', '의료기관'],
    ['icheon-city-hall', '이천시청'],
    ['referral-agency', '의뢰기관'],
    ['other', '기타'],
    ['police', '경찰서'],
    ['police-station', '경찰서'],
    ['fire', '소방'],
    ['fire-station', '소방'],
    ['community-center', '읍면동 행정복지센터'],
    ['mental-health-agency', '정신보건기관'],
    ['welfare-center', '지역사회복지관'],
    ['family', '가족'],
    ['self', '본인'],
    ['acquaintance', '지인'],
    ['gatekeeper', '게이트키퍼'],
    ['기관의뢰', '의뢰기관'],
    ['기관', '의뢰기관'],
    ['경찰', '경찰서'],
    ['소방서', '소방'],
    ['병원', '의료기관'],
    ['의원', '의료기관'],
    ['시청', '이천시청'],
    ['행정복지센터', '읍면동 행정복지센터'],
    ['주민센터', '읍면동 행정복지센터'],
    ['정신건강복지센터', '정신보건기관'],
    ['복지관', '지역사회복지관'],
]);

const WEBSITE_PATH_LABELS = new Set(['홈페이지', '홈페이지 의뢰', '홈페이지 상담신청']);

export function normalizeReferralPath(value, options = {}) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (REFERRAL_PATH_CANONICAL_SET.has(trimmed)) return trimmed;
    const mapped = REFERRAL_PATH_ALIAS_MAP.get(trimmed) || REFERRAL_PATH_ALIAS_MAP.get(trimmed.toLowerCase());
    if (mapped) return mapped;
    if (options.allowWebsiteLabel && WEBSITE_PATH_LABELS.has(trimmed)) return '홈페이지';
    return null;
}

const AGENCY_PATH_RULES = [
    [/경찰/, '경찰서'],
    [/소방|119/, '소방'],
    [/보건소/, '보건소'],
    [/시청/, '이천시청'],
    [/행정복지센터|주민센터|읍사무소|면사무소|동사무소/, '읍면동 행정복지센터'],
    [/정신건강복지센터|정신보건|중독관리/, '정신보건기관'],
    [/병원|의원|의료원|클리닉/, '의료기관'],
    [/복지관/, '지역사회복지관'],
];

export function classifyReferralPath(agency) {
    const text = typeof agency === 'string' ? agency.trim() : '';
    if (!text) return undefined;
    for (const [pattern, path] of AGENCY_PATH_RULES) {
        if (pattern.test(text)) return path;
    }
    return '의뢰기관';
}

const SPAM_PROBE_PATTERN = /sparrow|dast|<script|onload\s*=|javascript:|alert\(/i;

export function isSpamReferralProbe(item) {
    if (!item || typeof item !== 'object') return false;
    const combined = `${item.name ?? ''} ${item.phone ?? ''} ${item.problem ?? ''} ${item.reason ?? ''} ${item.requesterName ?? ''}`;
    return SPAM_PROBE_PATTERN.test(combined);
}

const EXPLICIT_WEB_SOURCES = new Set(['website', 'homepage', 'web', 'homepage-api']);
const SUMMARY_SOURCES = new Set(['pending', 'registered']);
const EXPLICIT_WEB_SOURCE_TYPES = new Set(['website', 'homepage']);

export function isSuicideMailCandidateItem(item) {
    if (!item || typeof item !== 'object') return false;
    return Boolean(
        item.isSuicideCandidate === true ||
        item.intakeTarget === 'suicide_attempter' ||
        item.mail?.suicideCandidate === true
    );
}

export function isWebsiteReferralItem(item, options = {}) {
    if (!item || typeof item !== 'object') return false;

    if (isSuicideMailCandidateItem(item)) return false;

    if (item.source === 'online_survey') return false;
    if (item.surveySubmissionId || item.submissionId || item.sourceSurveyId || item.sourceSubmissionId) return false;
    if (item.referralPath === '온라인설문' || item.requestAgency === '온라인 자가검진') return false;

    if (
        item.source === 'voice_call' ||
        item.source === 'voiceCalls' ||
        item.voiceCallId ||
        item.referralPath === '음성통화' ||
        item.referralPath === '음성접수'
    ) {
        return false;
    }

    if (item.isSbqrQuarantined || item.quarantinedAt) return false;

    if (options.rejectSpam && isSpamReferralProbe(item)) return false;

    const isExplicitWebSource =
        EXPLICIT_WEB_SOURCES.has(item.source) ||
        (Boolean(options.allowSummarySource) && SUMMARY_SOURCES.has(item.source)) ||
        EXPLICIT_WEB_SOURCE_TYPES.has(item.sourceType);
    const isExplicitWebPath =
        WEBSITE_PATH_LABELS.has(item.referralPath) ||
        item.requestAgency === '홈페이지';
    const isExplicitWebFlag = item.isWebsiteReferral === true;

    return isExplicitWebSource || isExplicitWebPath || isExplicitWebFlag;
}

export function normalizeSurveyGender(input) {
    const raw =
        typeof input === 'string'
            ? input
            : (input && typeof input === 'object'
                ? (input.gender ?? input.contact?.gender ?? input.identity?.gender)
                : null);
    if (typeof raw !== 'string') return '미상';
    const trimmed = raw.trim();
    if (!trimmed) return '미상';
    const upper = trimmed.toUpperCase();
    if (upper === 'MALE' || upper === 'M' || trimmed === '남성' || trimmed === '남자' || trimmed === '남') {
        return '남성';
    }
    if (upper === 'FEMALE' || upper === 'F' || trimmed === '여성' || trimmed === '여자' || trimmed === '여') {
        return '여성';
    }
    if (upper === 'OTHER' || trimmed === '기타') {
        return '기타';
    }
    return '미상';
}

const NO_REPLY_MAIL_TOKEN_PATTERN = /(?:^|[^a-z])(?:no[-_.]?reply|do[-_.]?not[-_.]?reply)(?:$|[^a-z])/i;
const MAIL_SUBJECT_PREFIX_PATTERN =
    /^(?:(?:re|fw|fwd|전달(?:\s*메일)?|답장|회신)\s*[:：]|\[(?:re|fw|fwd|전달(?:\s*메일)?|답장|회신)\])\s*/i;

export const MAIL_REFERRAL_SIGNAL_PATTERN = /의뢰|협진|연계|팩스|fax/i;
export const ADMIN_MAIL_SUBJECT_PATTERN =
    /제출\s*요청|자료\s*제출|현황|명단|교육\s*이수|교육\s*신청|회의|간담회|워크숍|세미나|안내|공지|협조\s*요청|조사|실적|보고|공문\s*전달|지침|예산|정산/i;

export function isNoReplyMailAddress(from) {
    if (typeof from !== 'string' || from.length === 0) return false;
    const addresses = from.match(/[^\s<>,"'();:]+@[^\s<>,"'();:]+/g);
    if (!addresses) return false;
    return addresses.some((address) => {
        const [local, domain = ''] = address.split('@');
        return NO_REPLY_MAIL_TOKEN_PATTERN.test(local) || NO_REPLY_MAIL_TOKEN_PATTERN.test(domain);
    });
}

export function normalizeMailSubject(subject) {
    let text = String(subject ?? '').trim();
    while (MAIL_SUBJECT_PREFIX_PATTERN.test(text)) {
        text = text.replace(MAIL_SUBJECT_PREFIX_PATTERN, '').trim();
    }
    return text;
}

export function hasMailReferralSignal({ subject = '', fileNames = [] } = {}) {
    const rawSubject = String(subject ?? '');
    const normalizedSubject = normalizeMailSubject(rawSubject);
    if (MAIL_REFERRAL_SIGNAL_PATTERN.test(normalizedSubject) || MAIL_REFERRAL_SIGNAL_PATTERN.test(rawSubject)) {
        return true;
    }
    return (
        Array.isArray(fileNames) &&
        fileNames.some((fileName) => MAIL_REFERRAL_SIGNAL_PATTERN.test(String(fileName ?? '')))
    );
}

export function isAdministrativeMailSubject(subject) {
    const normalized = normalizeMailSubject(subject);
    if (!normalized) return false;
    return ADMIN_MAIL_SUBJECT_PATTERN.test(normalized);
}

export function hasIdentifiedReferralPerson(fields) {
    if (!fields || typeof fields !== 'object') return false;
    return (
        String(fields.name ?? '').trim().length > 0 ||
        String(fields.birthDate ?? '').trim().length > 0
    );
}

export function hasLockedMailAttachment(entries = []) {
    return Array.isArray(entries) && entries.some((entry) => entry?.locked === true);
}

export function isAdministrativeNonReferralMail({
    subject = '',
    fileNames = [],
    fields = null,
    attachments = [],
    locked = false,
    isSuicideCandidate = false,
    failed = false,
} = {}) {
    if (isSuicideCandidate || failed || locked) return false;
    if (hasLockedMailAttachment(attachments)) return false;
    if (hasIdentifiedReferralPerson(fields)) return false;
    if (hasMailReferralSignal({ subject, fileNames })) return false;
    return isAdministrativeMailSubject(subject);
}
