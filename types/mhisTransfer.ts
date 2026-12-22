export type LedgerType = 'REFERRAL' | 'SUICIDE_ATTEMPTER';

export type MhisTransferStatus =
    | 'QUEUED'
    | 'TRANSFER_IN_PROGRESS'
    | 'CONFIRMED_SAVED'
    | 'SAVE_UNCERTAIN_MANUAL_CHECK'
    | 'FAILED_BEFORE_SAVE'
    | 'CANCELLED';

export type MhisScheduleMode = 'IMMEDIATE' | 'AFTER_10_MIN' | 'AT_TIME';

export type AgentReportedState = 'CONNECTED' | 'LOGGED_OUT' | 'OFFLINE';

export type MhisGender = 'MALE' | 'FEMALE' | 'OTHER';
export type MhisNationality = 'DOMESTIC' | 'FOREIGNER';

export type InformantKind = 'SELF' | 'GUARDIAN' | 'NEIGHBOR' | 'OTHER';

export type MhisPrimaryAction =
    | 'CONTINUOUS_COUNSELING'
    | 'TREATMENT_LINKAGE'
    | 'POLICE_119_REFERRAL'
    | 'SERVICE_LINKAGE'
    | 'INFO_PROVISION'
    | 'EMERGENCY_DISPATCH'
    | 'OTHER_ACTION';

export type MhisRequiredDropdownKey =
    | 'urgency'
    | 'informantSelfStatus'
    | 'counselingHistory'
    | 'counselingType'
    | 'counselingCategory'
    | 'problemType'
    | 'mentalHealthProblemType'
    | 'actionClosureType'
    | 'infoAcquisitionRoute';

export type MhisDropdownSelections = Record<MhisRequiredDropdownKey, string>;

export type MhisAutoFillFieldKey =
    | `dropdown:${MhisRequiredDropdownKey}`
    | 'targetGender'
    | 'targetAge'
    | 'targetMobilePhone'
    | 'targetHomePhone'
    | 'targetAddress'
    | 'informantKind'
    | 'informantName'
    | 'informantMobilePhone'
    | 'counselingContent'
    | 'counselingResult'
    | 'primaryAction';

export interface MhisAddressPayload {
    requiresRoadAddressPopupAutomation: true;
    rawAddress: string;
    useFallbackMunicipalAddress: boolean;
    fallbackMunicipalLabel?: string;
    resolvedSearchQuery: string;
    useDistrictOnlyCheck: boolean;
}

export interface MhisPersonInfo {
    name: string;
    gender: MhisGender;
    age: number | null;
    homePhone: string;
    mobilePhone: string;
    address: MhisAddressPayload;
}

export interface MhisTargetPersonInfo extends MhisPersonInfo {
    nationality: MhisNationality;
    useCopyFromInformantCheckbox: boolean;
}

export interface MhisDateTimeRange {
    startDate: string;
    startTime: string;
    endDate: string;
    endTime: string;
    durationMinutes: number;
}

export interface MhisLedgerRowExtension {
    counselingTime?: string;
    counselingDurationMinutes?: number | null;
    mhisTransferStatus?: MhisTransferStatus;
    mhisLastFailureReason?: string | null;
    mhisDedupeHash?: string | null;
    mhisActiveQueueId?: string | null;
}

export interface ReferralMemoItem {
    id: string;
    content: string;
    createdAt: string;
    author?: string;
}

export interface NormalizedMhisLedgerRow extends MhisLedgerRowExtension {
    rowId: string;
    ledgerType: LedgerType;
    name: string;
    gender?: string;
    birthDate?: string;
    age?: number;
    phone?: string;
    homePhone?: string;
    address?: string;
    referrerName?: string;
    referrerPhone?: string;
    diagnosis?: string;
    interventionContent?: string;
    actionResult?: string;
    referralRoute?: string;
    referralOrg?: string;
    region?: string;
    criLevel?: string | number | null;
    infoTarget?: string;
    closureStatus?: string;
    registrationStatus?: string;
    phoneRequest?: boolean;
    writtenRequest?: boolean;
    diagnosisProtectionRequest?: boolean;
    policeIntervention?: boolean;
    team?: string;
    isWebsiteReferral?: boolean;
    processingStatus?: string;
    problem?: string;
    counselingDate: string;
    notes: ReadonlyArray<ReferralMemoItem>;
}

export interface MhisQueuePayload {
    meta: {
        ledgerType: LedgerType;
        rowId: string;
        menuPath: '사례관리 > 접수상담 > 접수상담';
        requiresClickNewButtonFirst: true;
    };
    basicInfoTab: {
        dateTimeRange: MhisDateTimeRange;
        urgencyCode: string;
        informantSelfStatusCode: string;
        informantKind: InformantKind;
        informant: MhisPersonInfo;
        target: MhisTargetPersonInfo;
    };
    counselingInfoTab: {
        counselingHistoryCode: string;
        counselingTypeCode: string;
        counselingCategoryCode: string;
        infoAcquisitionRouteCode: string;
        problemTypeCode: string;
        mentalHealthProblemTypeCode: string;
        counselingContent: string;
        counselingResult: string;
        criScale: {
            enabled: boolean;
            criLevelValue?: string | number | null;
        };
        preRegistrationAssessment: {
            enabled: boolean;
        };
    };
    actionInfoTab: {
        primaryAction: MhisPrimaryAction;
        secondaryActions: MhisPrimaryAction[];
        actionClosureTypeCode: string;
    };
}

export interface MhisQueueRecord {
    queueId: string;
    ledgerType: LedgerType;
    rowId: string;
    status: 'QUEUED' | 'POPPED' | 'COMPLETED' | 'FAILED' | 'UNCERTAIN' | 'CANCELLED' | 'EXPIRED';
    dedupeHash: string;
    inputSha256: string;
    oneTimeTokenHash: string;
    scheduledAt: string;
    createdAt: string;
    expiresAt: string;
    poppedAt?: string | null;
    payload: MhisQueuePayload | null;
}

export interface EnqueueMhisTransferRequest {
    ledgerType: LedgerType;
    rowId: string;
    counselingTime: string;
    counselingDurationMinutes: number;
    scheduleMode: MhisScheduleMode;
    scheduledClockTime?: string;
    dropdowns: MhisDropdownSelections;
    informantKind: InformantKind;
    informant: MhisPersonInfo;
    target: MhisTargetPersonInfo;
    counselingContent: string;
    counselingResult: string;
    enableCriScale: boolean;
    criLevelValue?: string | number | null;
    enablePreAssessment: boolean;
    primaryAction: MhisPrimaryAction;
    secondaryActions: MhisPrimaryAction[];
}

export interface MhisActionableIssueItem {
    queueId: string | null;
    ledgerType: LedgerType;
    rowId: string;
    clientName: string;
    counselingDate: string;
    counselingTime: string;
    status: Extract<MhisTransferStatus, 'FAILED_BEFORE_SAVE' | 'SAVE_UNCERTAIN_MANUAL_CHECK'>;
    failureReason: string | null;
    updatedAt: string;
}

export interface MhisSyncStatusSummary {
    effectiveAgentState: AgentReportedState;
    mhisLoggedIn?: boolean;
    lastHeartbeatAt: string | null;
    queuedCount: number;
    issues: MhisActionableIssueItem[];
}
