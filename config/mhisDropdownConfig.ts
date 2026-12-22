import type {
    InformantKind,
    LedgerType,
    MhisAutoFillFieldKey,
    MhisDropdownSelections,
    MhisPrimaryAction,
    MhisRequiredDropdownKey,
    NormalizedMhisLedgerRow,
} from '../types/mhisTransfer';

export interface DropdownOption {
    code: string;
    label: string;
}

export interface MunicipalFallbackAddressOption {
    id: string;
    label: string;
    roadAddress: string;
    regionKeyword?: string;
}

export interface MhisDefaultDropdownCodes {
    urgency: string;
    informantSelfStatus: string;
    counselingHistory: string;
    counselingType: string;
    counselingCategory: string;
    problemType: string;
    mentalHealthProblemType: string;
    actionClosureType: string;
    infoAcquisitionRoute: string;
}

export interface MhisPortalConfig {
    byteLengthEncoding: 'UTF-8' | 'EUC-KR_APPROX';
    maxTextBytes: number;
    dropdownOptions: Record<MhisRequiredDropdownKey, DropdownOption[]>;
    defaultDropdownCodes: MhisDefaultDropdownCodes;
    fallbackMunicipalAddresses: MunicipalFallbackAddressOption[];
    matchingRules: {
        diagnosisKeywordToMentalProblemCode: Array<{
            keyword: string;
            problemCode: string;
            mentalProblemCode: string;
        }>;
        criLevelToUrgencyCode: Record<string, string>;
        policeInterventionUrgencyCode: string;
        referralOrgKeywordToUrgencyCode: Array<{ keyword: string; code: string }>;
        informantKindToSelfStatusCode: Partial<Record<InformantKind, string>>;
        registrationStatusToCounselingHistoryCode: Record<string, string>;
        referralRouteKeywordToCounselingTypeCode: Array<{ keyword: string; code: string }>;
        phoneRequestCounselingTypeCode: string;
        writtenRequestCounselingTypeCode: string;
        websiteReferralCounselingTypeCode: string;
        teamToCounselingCategoryCode: Record<string, string>;
        ledgerTypeToCounselingCategoryCode: Partial<Record<LedgerType, string>>;
        referralOrgKeywordToCounselingCategoryCode: Array<{ keyword: string; code: string }>;
        teamToProblemTypeCode: Record<string, { problemCode: string; mentalProblemCode?: string }>;
        ledgerTypeToProblemTypeCode?: Partial<Record<LedgerType, string>>;
        closureStatusToActionClosureCode: Record<string, string>;
        referralOrgKeywordToInfoAcquisitionRouteCode?: Array<{ keyword: string; code: string }>;
        selfReferralKeywordToInfoAcquisitionRouteCode?: Array<{ keyword: string; code: string }>;
        otherAgencyInfoAcquisitionRouteCode?: string;
        actionResultKeywordToPrimaryAction: Array<{
            keyword: string;
            action: MhisPrimaryAction;
            closureCode?: string;
        }>;
    };
}

function toSelfCodedOptions(labels: ReadonlyArray<string>): DropdownOption[] {
    return labels.map((label) => ({ code: label, label }));
}

export const DEFAULT_MHIS_PORTAL_CONFIG: MhisPortalConfig = {
    byteLengthEncoding: 'UTF-8',
    maxTextBytes: 4000,
    dropdownOptions: {
        urgency: toSelfCodedOptions(['비응급', '응급']),
        informantSelfStatus: toSelfCodedOptions([
            '본인',
            '가족',
            '지인',
            '기관종사자',
            '마을건강주치의',
            '기타',
        ]),
        counselingHistory: toSelfCodedOptions([
            '최초상담',
            '동일문제 재상담',
            '타문제 재상담',
            '기타',
        ]),
        counselingType: toSelfCodedOptions([
            '전화',
            '방문',
            '내소',
            '온라인',
            '이동상담',
            '문자',
            '기타',
        ]),
        // MHIS 실화면에서 상담구분이 회색 비활성 상태로 선택지 미확인(추측 주입 금지).
        // payload에는 빈값('')으로 전달되며 실제 MHIS 입력 단계에서 저장이 막힐 수 있음.
        counselingCategory: [],
        problemType: toSelfCodedOptions([
            '정신건강,정신질환 상담',
            '자살상담',
            '정신보건기관 문의',
            '정신질환자에 의한 민원(이웃,가정폭력,아동학대 등)',
            '정신보건 서비스문의',
            '정부복지 서비스문의',
            '정신질환자 인권침해, 자해 등 신고',
            '실종아동가족',
            '기타',
            '다문화가정',
            '북한이탈주민',
            '재난관련',
        ]),
        mentalHealthProblemType: toSelfCodedOptions([
            '조현병',
            '우울증',
            '조울증',
            '물질중독',
            '불안장애',
            '아동기 정신질환,정신건강문제',
            '행위중독',
            '치매',
            '기타질환',
            '구분하기 어려움',
        ]),
        actionClosureType: toSelfCodedOptions(['지속상담', '일회상담', '종결', '등록']),
        infoAcquisitionRoute: toSelfCodedOptions([
            '범정부기관',
            '대중매체',
            '홍보물',
            '행정기관',
            '의료기관',
            '정신보건기관',
            '지역사회기관',
            '기타',
        ]),
    },
    defaultDropdownCodes: {
        urgency: '비응급',
        informantSelfStatus: '본인',
        counselingHistory: '최초상담',
        counselingType: '전화',
        counselingCategory: '',
        problemType: '정신건강,정신질환 상담',
        mentalHealthProblemType: '구분하기 어려움',
        actionClosureType: '지속상담',
        infoAcquisitionRoute: '기타',
    },
    fallbackMunicipalAddresses: [
        {
            id: 'DUMMY_CITY_HALL',
            label: '관할 시청 기본주소 (더미)',
            roadAddress: '가상시 가상구 가상대로 1',
        },
    ],
    matchingRules: {
        diagnosisKeywordToMentalProblemCode: [
            { keyword: '조현병', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '조현병' },
            { keyword: '우울', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '우울증' },
            { keyword: '조울', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '조울증' },
            { keyword: '양극성', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '조울증' },
            { keyword: '물질중독', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '물질중독' },
            { keyword: '알코올', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '물질중독' },
            { keyword: '행위중독', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '행위중독' },
            { keyword: '도박', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '행위중독' },
            { keyword: '불안', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '불안장애' },
            { keyword: '공황', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '불안장애' },
            {
                keyword: '아동',
                problemCode: '정신건강,정신질환 상담',
                mentalProblemCode: '아동기 정신질환,정신건강문제',
            },
            { keyword: '치매', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '치매' },
            { keyword: '기타질환', problemCode: '정신건강,정신질환 상담', mentalProblemCode: '기타질환' },
            {
                keyword: '구분하기 어려움',
                problemCode: '정신건강,정신질환 상담',
                mentalProblemCode: '구분하기 어려움',
            },
            { keyword: '자살', problemCode: '자살상담', mentalProblemCode: '구분하기 어려움' },
            { keyword: '재난', problemCode: '재난관련', mentalProblemCode: '구분하기 어려움' },
            { keyword: '다문화', problemCode: '다문화가정', mentalProblemCode: '구분하기 어려움' },
            { keyword: '북한이탈', problemCode: '북한이탈주민', mentalProblemCode: '구분하기 어려움' },
        ],
        criLevelToUrgencyCode: {
            a: '응급',
            b: '응급',
            c: '비응급',
            d: '비응급',
            e: '비응급',
            A: '응급',
            B: '응급',
            C: '비응급',
            D: '비응급',
            E: '비응급',
        },
        policeInterventionUrgencyCode: '응급',
        referralOrgKeywordToUrgencyCode: [],
        informantKindToSelfStatusCode: {
            SELF: '본인',
            GUARDIAN: '가족',
            NEIGHBOR: '지인',
            OTHER: '기관종사자',
        },
        registrationStatusToCounselingHistoryCode: {
            기등록: '동일문제 재상담',
            기등록자: '동일문제 재상담',
            재등록: '동일문제 재상담',
        },
        referralRouteKeywordToCounselingTypeCode: [
            { keyword: '전화', code: '전화' },
            { keyword: '방문', code: '방문' },
            { keyword: '내소', code: '내소' },
            { keyword: '온라인', code: '온라인' },
            { keyword: '홈페이지', code: '온라인' },
            { keyword: '이동', code: '이동상담' },
            { keyword: '문자', code: '문자' },
        ],
        phoneRequestCounselingTypeCode: '전화',
        writtenRequestCounselingTypeCode: '기타',
        websiteReferralCounselingTypeCode: '온라인',
        teamToCounselingCategoryCode: {},
        ledgerTypeToCounselingCategoryCode: {},
        referralOrgKeywordToCounselingCategoryCode: [],
        teamToProblemTypeCode: {},
        ledgerTypeToProblemTypeCode: {
            SUICIDE_ATTEMPTER: '자살상담',
        },
        closureStatusToActionClosureCode: {
            미종결: '지속상담',
            종결: '종결',
        },
        referralOrgKeywordToInfoAcquisitionRouteCode: [
            { keyword: '정신건강복지센터', code: '정신보건기관' },
            { keyword: '자살예방센터', code: '정신보건기관' },
            { keyword: '보건소', code: '행정기관' },
            { keyword: '시청', code: '행정기관' },
            { keyword: '구청', code: '행정기관' },
            { keyword: '주민센터', code: '행정기관' },
            { keyword: '행정복지센터', code: '행정기관' },
            { keyword: '병원', code: '의료기관' },
            { keyword: '의원', code: '의료기관' },
            { keyword: '경찰', code: '범정부기관' },
            { keyword: '소방', code: '범정부기관' },
        ],
        selfReferralKeywordToInfoAcquisitionRouteCode: [{ keyword: '본인', code: '기타' }],
        otherAgencyInfoAcquisitionRouteCode: '지역사회기관',
        actionResultKeywordToPrimaryAction: [
            { keyword: '지속', action: 'CONTINUOUS_COUNSELING' },
            { keyword: '치료', action: 'TREATMENT_LINKAGE' },
            { keyword: '119', action: 'POLICE_119_REFERRAL' },
            { keyword: '경찰', action: 'POLICE_119_REFERRAL' },
            { keyword: '서비스', action: 'SERVICE_LINKAGE' },
            { keyword: '응급출동', action: 'EMERGENCY_DISPATCH' },
            { keyword: '정보제공', action: 'INFO_PROVISION' },
        ],
    },
};

export interface MhisInitialSuggestions {
    suggestedInformantKind: InformantKind;
    suggestedDropdowns: MhisDropdownSelections;
    suggestedPrimaryAction: MhisPrimaryAction;
    suggestEnableCriScale: boolean;
}

const DROPDOWN_KEYS: ReadonlyArray<MhisRequiredDropdownKey> = [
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

const NON_AGENCY_PLACEHOLDERS = new Set(['', '-', '없음', '해당없음']);

function findFirstKeywordCode(
    text: string,
    rules: ReadonlyArray<{ keyword: string; code: string }>,
): string {
    if (!text) return '';
    for (const rule of rules) {
        if (rule.keyword && text.includes(rule.keyword)) {
            return rule.code;
        }
    }
    return '';
}

export function resolveFallbackMunicipalAddress(
    region: string | undefined,
    config: MhisPortalConfig,
): MunicipalFallbackAddressOption | undefined {
    const trimmedRegion = (region ?? '').trim();
    if (trimmedRegion) {
        const matched = config.fallbackMunicipalAddresses.find(
            (opt) => opt.regionKeyword && trimmedRegion.includes(opt.regionKeyword),
        );
        if (matched) return matched;
    }
    return config.fallbackMunicipalAddresses[0];
}

export function suggestInitialMhisSelections(
    row: NormalizedMhisLedgerRow,
    config: MhisPortalConfig,
): MhisInitialSuggestions {
    const defaults = config.defaultDropdownCodes;
    const rules = config.matchingRules;
    const trimmedReferrer = (row.referrerName ?? '').trim();
    const referralOrgText = (row.referralOrg ?? '').trim();

    let suggestedInformantKind: InformantKind = 'SELF';
    if (row.infoTarget === '자살시도자 가족' || row.infoTarget === '자살유족') {
        suggestedInformantKind = 'GUARDIAN';
    } else if (trimmedReferrer && trimmedReferrer !== row.name.trim()) {
        suggestedInformantKind = referralOrgText ? 'OTHER' : 'GUARDIAN';
    }

    let urgency = '';
    if (row.policeIntervention && rules.policeInterventionUrgencyCode) {
        urgency = rules.policeInterventionUrgencyCode;
    } else if (row.criLevel !== undefined && row.criLevel !== null) {
        const rawCri = String(row.criLevel).trim();
        const normalizedCri = rawCri.replace(/등급.*$/, '').trim().toLowerCase();
        urgency =
            rules.criLevelToUrgencyCode[rawCri] ??
            rules.criLevelToUrgencyCode[normalizedCri] ??
            '';
    }
    if (!urgency) {
        urgency = findFirstKeywordCode(referralOrgText, rules.referralOrgKeywordToUrgencyCode);
    }
    if (!urgency) {
        urgency = defaults.urgency;
    }

    const informantSelfStatus =
        rules.informantKindToSelfStatusCode[suggestedInformantKind] || defaults.informantSelfStatus;

    const registrationKey = (row.registrationStatus ?? '').trim();
    const counselingHistory =
        (registrationKey ? rules.registrationStatusToCounselingHistoryCode[registrationKey] : '') ||
        defaults.counselingHistory;

    let counselingType = '';
    if (row.phoneRequest && rules.phoneRequestCounselingTypeCode) {
        counselingType = rules.phoneRequestCounselingTypeCode;
    } else if (row.writtenRequest && rules.writtenRequestCounselingTypeCode) {
        counselingType = rules.writtenRequestCounselingTypeCode;
    } else if (row.isWebsiteReferral && rules.websiteReferralCounselingTypeCode) {
        counselingType = rules.websiteReferralCounselingTypeCode;
    }
    if (!counselingType) {
        counselingType = findFirstKeywordCode(
            row.referralRoute ?? '',
            rules.referralRouteKeywordToCounselingTypeCode,
        );
    }
    if (!counselingType) {
        counselingType = defaults.counselingType;
    }

    const teamKey = (row.team ?? '').trim();
    const counselingCategory =
        findFirstKeywordCode(referralOrgText, rules.referralOrgKeywordToCounselingCategoryCode) ||
        (teamKey ? rules.teamToCounselingCategoryCode[teamKey] : '') ||
        rules.ledgerTypeToCounselingCategoryCode[row.ledgerType] ||
        defaults.counselingCategory;

    let problemType = '';
    let mentalHealthProblemType = '';
    const diagnosisText = `${row.diagnosis ?? ''} ${row.problem ?? ''}`.trim();
    for (const rule of rules.diagnosisKeywordToMentalProblemCode) {
        if (rule.keyword && diagnosisText.includes(rule.keyword)) {
            problemType = rule.problemCode;
            mentalHealthProblemType = rule.mentalProblemCode;
            break;
        }
    }
    if (!problemType && teamKey && rules.teamToProblemTypeCode[teamKey]) {
        problemType = rules.teamToProblemTypeCode[teamKey].problemCode;
        mentalHealthProblemType =
            mentalHealthProblemType || rules.teamToProblemTypeCode[teamKey].mentalProblemCode || '';
    }
    if (rules.ledgerTypeToProblemTypeCode?.[row.ledgerType]) {
        problemType = rules.ledgerTypeToProblemTypeCode[row.ledgerType] ?? problemType;
    }
    problemType = problemType || defaults.problemType;
    mentalHealthProblemType = mentalHealthProblemType || defaults.mentalHealthProblemType;

    let suggestedPrimaryAction: MhisPrimaryAction = 'INFO_PROVISION';
    let matchedPrimaryAction = false;
    let actionClosureType = '';
    const resultText = row.actionResult ?? '';
    for (const rule of rules.actionResultKeywordToPrimaryAction) {
        if (rule.keyword && resultText.includes(rule.keyword)) {
            suggestedPrimaryAction = rule.action;
            matchedPrimaryAction = true;
            if (rule.closureCode) {
                actionClosureType = rule.closureCode;
            }
            break;
        }
    }

    if (!matchedPrimaryAction) {
        if (row.policeIntervention) {
            suggestedPrimaryAction = 'POLICE_119_REFERRAL';
        } else if (row.diagnosisProtectionRequest) {
            suggestedPrimaryAction = 'TREATMENT_LINKAGE';
        } else if (referralOrgText.includes('경찰') || referralOrgText.includes('119') || referralOrgText.includes('소방')) {
            suggestedPrimaryAction = 'POLICE_119_REFERRAL';
        }
    }

    if (!actionClosureType) {
        const closureKey = (row.closureStatus ?? '').trim();
        actionClosureType =
            (closureKey ? rules.closureStatusToActionClosureCode[closureKey] : '') ||
            defaults.actionClosureType;
    }

    let infoAcquisitionRoute = findFirstKeywordCode(
        referralOrgText,
        rules.selfReferralKeywordToInfoAcquisitionRouteCode ?? [],
    );
    if (!infoAcquisitionRoute) {
        infoAcquisitionRoute = findFirstKeywordCode(
            referralOrgText,
            rules.referralOrgKeywordToInfoAcquisitionRouteCode ?? [],
        );
    }
    if (!infoAcquisitionRoute && !NON_AGENCY_PLACEHOLDERS.has(referralOrgText)) {
        infoAcquisitionRoute = rules.otherAgencyInfoAcquisitionRouteCode || '';
    }
    if (!infoAcquisitionRoute) {
        const routeText = (row.referralRoute ?? '').trim();
        infoAcquisitionRoute =
            findFirstKeywordCode(
                routeText,
                rules.selfReferralKeywordToInfoAcquisitionRouteCode ?? [],
            ) ||
            findFirstKeywordCode(
                routeText,
                rules.referralOrgKeywordToInfoAcquisitionRouteCode ?? [],
            );
    }
    if (!infoAcquisitionRoute) {
        infoAcquisitionRoute = defaults.infoAcquisitionRoute ?? '';
    }

    const suggestedDropdowns: MhisDropdownSelections = {
        urgency,
        informantSelfStatus,
        counselingHistory,
        counselingType,
        counselingCategory,
        problemType,
        mentalHealthProblemType,
        actionClosureType,
        infoAcquisitionRoute,
    };

    return {
        suggestedInformantKind,
        suggestedDropdowns,
        suggestedPrimaryAction,
        suggestEnableCriScale: false,
    };
}

export function createInitialAutoFilledFieldSet(
    row: NormalizedMhisLedgerRow,
    suggestions: MhisInitialSuggestions,
    config: MhisPortalConfig,
    initialCounselingContent: string,
): Set<MhisAutoFillFieldKey> {
    const autoFilled = new Set<MhisAutoFillFieldKey>();

    for (const key of DROPDOWN_KEYS) {
        const suggestedCode = (suggestions.suggestedDropdowns[key] ?? '').trim();
        if (
            suggestedCode !== '' &&
            config.dropdownOptions[key].some((opt) => opt.code === suggestedCode)
        ) {
            autoFilled.add(`dropdown:${key}`);
        }
    }

    if ((row.gender ?? '').trim() !== '') {
        autoFilled.add('targetGender');
    }
    if (row.age !== undefined && row.age > 0) {
        autoFilled.add('targetAge');
    }
    if ((row.phone ?? '').trim() !== '') {
        autoFilled.add('targetMobilePhone');
    }
    if ((row.homePhone ?? '').trim() !== '') {
        autoFilled.add('targetHomePhone');
    }
    if ((row.address ?? '').trim() !== '') {
        autoFilled.add('targetAddress');
    }

    autoFilled.add('informantKind');
    if (suggestions.suggestedInformantKind !== 'SELF') {
        if ((row.referrerName ?? '').trim() !== '') {
            autoFilled.add('informantName');
        }
        if ((row.referrerPhone ?? '').trim() !== '') {
            autoFilled.add('informantMobilePhone');
        }
    }

    if (initialCounselingContent.trim() !== '') {
        autoFilled.add('counselingContent');
    }
    if ((row.actionResult ?? '').trim() !== '') {
        autoFilled.add('counselingResult');
    }

    autoFilled.add('primaryAction');

    return autoFilled;
}

export function clearAutoFilledField(
    current: ReadonlySet<MhisAutoFillFieldKey>,
    field: MhisAutoFillFieldKey,
): Set<MhisAutoFillFieldKey> {
    if (!current.has(field)) {
        return new Set(current);
    }
    const next = new Set(current);
    next.delete(field);
    return next;
}
