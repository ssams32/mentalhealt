import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, AlertTriangle, CheckCircle2, X, ShieldAlert, Ban } from 'lucide-react';
import type { Referral, SuicideAttempterReferral } from '../../types';
import { ApiConflictError, mhisTransferApi } from '../../services/mhisTransferApi';
import {
    clearAutoFilledField,
    createInitialAutoFilledFieldSet,
    DEFAULT_MHIS_PORTAL_CONFIG,
    type MhisPortalConfig,
    resolveFallbackMunicipalAddress,
    suggestInitialMhisSelections,
} from '../../config/mhisDropdownConfig';
import type {
    InformantKind,
    LedgerType,
    MhisAddressPayload,
    MhisAutoFillFieldKey,
    MhisDropdownSelections,
    MhisGender,
    MhisNationality,
    MhisPrimaryAction,
    MhisRequiredDropdownKey,
    MhisScheduleMode,
    MhisTransferStatus,
} from '../../types/mhisTransfer';
import {
    areAllRequiredDropdownsSelected,
    calculateCounselingDateTimeRange,
    ENQUEUE_CONFLICT_STATUSES,
    extractInitialCounselingContent,
    getMhisByteLength,
    isValidHHMM,
    mapLedgerGenderToMhis,
    normalizeLedgerRowForMhis,
    PENDING_CONFIRMATION_DROPDOWN_KEYS,
} from '../../utils/mhisTransferUtils';

const DROPDOWN_LABELS: Record<MhisRequiredDropdownKey, string> = {
    urgency: '응급성 (*)',
    informantSelfStatus: '정보제공자/본인여부 (*)',
    counselingHistory: '상담이력 (*)',
    counselingType: '상담유형 (*)',
    counselingCategory: '상담구분 (*)',
    problemType: '문제종류 (*)',
    mentalHealthProblemType: '정신건강문제종류 (*)',
    actionClosureType: '조치/종결형태 (*)',
    infoAcquisitionRoute: '정보취득경로 (*)',
};

const PRIMARY_ACTION_OPTIONS: Array<{ value: MhisPrimaryAction; label: string }> = [
    { value: 'CONTINUOUS_COUNSELING', label: '지속상담' },
    { value: 'TREATMENT_LINKAGE', label: '치료연계' },
    { value: 'POLICE_119_REFERRAL', label: '경찰 및 119의뢰' },
    { value: 'SERVICE_LINKAGE', label: '서비스 연계' },
    { value: 'INFO_PROVISION', label: '정보제공' },
    { value: 'EMERGENCY_DISPATCH', label: '응급출동' },
    { value: 'OTHER_ACTION', label: '기타조치' },
];

const TRANSFER_STATUS_LABEL: Record<MhisTransferStatus, string> = {
    QUEUED: '전송 대기 중',
    TRANSFER_IN_PROGRESS: 'PC 에이전트 전송 중',
    CONFIRMED_SAVED: 'MHIS 저장 완료 (잠금)',
    SAVE_UNCERTAIN_MANUAL_CHECK: '성공 불확실 (수동 확인 잠금)',
    FAILED_BEFORE_SAVE: '저장 전 실패 (재시도 가능)',
    CANCELLED: '대기 취소됨',
};

const AutoFillBadge: React.FC<{ visible: boolean; field: MhisAutoFillFieldKey }> = ({
    visible,
    field,
}) => {
    if (!visible) return null;
    return (
        <span
            data-mhis-auto-badge={field}
            className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#0F766E]/10 text-[#0F766E] border border-[#0F766E]/25 text-[10px] font-bold leading-none"
        >
            자동
        </span>
    );
};

export interface MhisRowSyncPatch {
    counselingTime: string;
    counselingDurationMinutes: number | null;
    confirmedCounselingContent?: string;
    confirmedCounselingResult?: string;
    mhisTransferStatus?: MhisTransferStatus;
    mhisActiveQueueId?: string | null;
    mhisLastFailureReason?: string | null;
}

export interface MhisTransferModalProps {
    isOpen: boolean;
    ledgerType: LedgerType;
    row: Referral | SuicideAttempterReferral;
    portalConfig?: MhisPortalConfig;
    defaultScheduleMode?: MhisScheduleMode;
    onClose: () => void;
    onRowFieldsSync: (patch: MhisRowSyncPatch) => void;
    onCancelQueued?: (queueId: string) => Promise<void>;
}

export const MhisTransferModal: React.FC<MhisTransferModalProps> = ({
    isOpen,
    ledgerType,
    row,
    portalConfig = DEFAULT_MHIS_PORTAL_CONFIG,
    defaultScheduleMode = 'AFTER_10_MIN',
    onClose,
    onRowFieldsSync,
    onCancelQueued,
}) => {
    const submitLockRef = useRef<boolean>(false);

    const normalizedRow = useMemo(
        () => normalizeLedgerRowForMhis(ledgerType, row),
        [ledgerType, row],
    );

    const initialSuggestions = useMemo(
        () => suggestInitialMhisSelections(normalizedRow, portalConfig),
        [normalizedRow, portalConfig],
    );

    const initialCounselingContent = useMemo(
        () => extractInitialCounselingContent(ledgerType, normalizedRow),
        [ledgerType, normalizedRow],
    );

    const [autoFilledFields, setAutoFilledFields] = useState<Set<MhisAutoFillFieldKey>>(() =>
        createInitialAutoFilledFieldSet(
            normalizedRow,
            initialSuggestions,
            portalConfig,
            initialCounselingContent,
        ),
    );

    const [counselingTime, setCounselingTime] = useState<string>(
        () => normalizedRow.counselingTime ?? '',
    );
    const [durationRaw, setDurationRaw] = useState<string>(() =>
        normalizedRow.counselingDurationMinutes
            ? String(normalizedRow.counselingDurationMinutes)
            : '',
    );

    const [dropdowns, setDropdowns] = useState<MhisDropdownSelections>(
        () => initialSuggestions.suggestedDropdowns,
    );
    const [primaryAction, setPrimaryAction] = useState<MhisPrimaryAction>(
        () => initialSuggestions.suggestedPrimaryAction,
    );
    const [secondaryActions, setSecondaryActions] = useState<MhisPrimaryAction[]>([]);

    const [targetGender, setTargetGender] = useState<MhisGender>(() =>
        mapLedgerGenderToMhis(normalizedRow.gender),
    );
    const [targetNationality, setTargetNationality] = useState<MhisNationality>('DOMESTIC');
    const [targetAgeRaw, setTargetAgeRaw] = useState<string>(() =>
        normalizedRow.age !== undefined && normalizedRow.age > 0 ? String(normalizedRow.age) : '',
    );
    const [targetHomePhone, setTargetHomePhone] = useState<string>(
        () => normalizedRow.homePhone ?? '',
    );
    const [targetMobilePhone, setTargetMobilePhone] = useState<string>(
        () => normalizedRow.phone ?? '',
    );
    const [targetAddressText, setTargetAddressText] = useState<string>(
        () => normalizedRow.address ?? '',
    );
    const [targetUseMunicipalAddr, setTargetUseMunicipalAddr] = useState<boolean>(false);
    const [targetDistrictOnly, setTargetDistrictOnly] = useState<boolean>(false);

    const [informantKind, setInformantKind] = useState<InformantKind>(
        () => initialSuggestions.suggestedInformantKind,
    );
    const [informantName, setInformantName] = useState<string>(
        () => normalizedRow.referrerName ?? '',
    );
    const [informantGender, setInformantGender] = useState<MhisGender>('OTHER');
    const [informantAgeRaw, setInformantAgeRaw] = useState<string>('');
    const [informantHomePhone, setInformantHomePhone] = useState<string>('');
    const [informantMobilePhone, setInformantMobilePhone] = useState<string>(
        () => normalizedRow.referrerPhone ?? '',
    );
    const [informantAddressText, setInformantAddressText] = useState<string>('');
    const [informantUseMunicipalAddr, setInformantUseMunicipalAddr] = useState<boolean>(true);
    const [informantDistrictOnly, setInformantDistrictOnly] = useState<boolean>(false);

    const [counselingContent, setCounselingContent] = useState<string>(
        () => initialCounselingContent,
    );
    const [counselingResult, setCounselingResult] = useState<string>(
        () => normalizedRow.actionResult ?? '',
    );

    const [enableCriScale, setEnableCriScale] = useState<boolean>(
        () => initialSuggestions.suggestEnableCriScale,
    );
    const [enablePreAssessment, setEnablePreAssessment] = useState<boolean>(false);

    const [scheduleMode, setScheduleMode] = useState<MhisScheduleMode>(defaultScheduleMode);
    const [scheduledClockTime, setScheduledClockTime] = useState<string>('');

    const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
    const [isCancelling, setIsCancelling] = useState<boolean>(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    const rowIdentityKey = `${ledgerType}:${normalizedRow.rowId}`;
    useEffect(() => {
        submitLockRef.current = false;
        setCounselingTime(normalizedRow.counselingTime ?? '');
        setDurationRaw(
            normalizedRow.counselingDurationMinutes
                ? String(normalizedRow.counselingDurationMinutes)
                : '',
        );
        setDropdowns(initialSuggestions.suggestedDropdowns);
        setPrimaryAction(initialSuggestions.suggestedPrimaryAction);
        setSecondaryActions([]);
        setTargetGender(mapLedgerGenderToMhis(normalizedRow.gender));
        setTargetNationality('DOMESTIC');
        setTargetAgeRaw(
            normalizedRow.age !== undefined && normalizedRow.age > 0
                ? String(normalizedRow.age)
                : '',
        );
        setTargetHomePhone(normalizedRow.homePhone ?? '');
        setTargetMobilePhone(normalizedRow.phone ?? '');
        setTargetAddressText(normalizedRow.address ?? '');
        setTargetUseMunicipalAddr(false);
        setTargetDistrictOnly(false);
        setInformantKind(initialSuggestions.suggestedInformantKind);
        setInformantName(normalizedRow.referrerName ?? '');
        setInformantGender('OTHER');
        setInformantAgeRaw('');
        setInformantHomePhone('');
        setInformantMobilePhone(normalizedRow.referrerPhone ?? '');
        setInformantAddressText('');
        setInformantUseMunicipalAddr(true);
        setInformantDistrictOnly(false);
        setCounselingContent(initialCounselingContent);
        setCounselingResult(normalizedRow.actionResult ?? '');
        setAutoFilledFields(
            createInitialAutoFilledFieldSet(
                normalizedRow,
                initialSuggestions,
                portalConfig,
                initialCounselingContent,
            ),
        );
        setEnableCriScale(initialSuggestions.suggestEnableCriScale);
        setEnablePreAssessment(false);
        setScheduleMode(defaultScheduleMode);
        setScheduledClockTime('');
        setIsSubmitting(false);
        setIsCancelling(false);
        setErrorMessage(null);
    }, [rowIdentityKey]);

    if (!isOpen) return null;

    const defaultMunicipal = resolveFallbackMunicipalAddress(normalizedRow.region, portalConfig);
    const buildAddressPayload = (
        rawText: string,
        useFallback: boolean,
        useDistrictOnly: boolean,
    ): MhisAddressPayload => ({
        requiresRoadAddressPopupAutomation: true,
        rawAddress: rawText,
        useFallbackMunicipalAddress: useFallback,
        fallbackMunicipalLabel: useFallback ? defaultMunicipal?.label : undefined,
        resolvedSearchQuery: useFallback
            ? (defaultMunicipal?.roadAddress ?? rawText)
            : rawText.trim(),
        useDistrictOnlyCheck: useDistrictOnly,
    });

    const parsedDuration =
        durationRaw.trim() === '' ? null : Number.parseInt(durationRaw.trim(), 10);
    const isDurationValid =
        parsedDuration !== null && !Number.isNaN(parsedDuration) && parsedDuration > 0;
    const isTimeValid = isValidHHMM(counselingTime);
    const hasValidCounselingDate = /^\d{4}-\d{2}-\d{2}$/.test(
        normalizedRow.counselingDate.trim(),
    );

    const computedRange =
        hasValidCounselingDate && isTimeValid && isDurationValid
            ? calculateCounselingDateTimeRange(
                  normalizedRow.counselingDate,
                  counselingTime,
                  parsedDuration,
              )
            : null;

    const contentBytes = getMhisByteLength(counselingContent, portalConfig.byteLengthEncoding);
    const resultBytes = getMhisByteLength(counselingResult, portalConfig.byteLengthEncoding);
    const isContentOverLimit = contentBytes > portalConfig.maxTextBytes;
    const isResultOverLimit = resultBytes > portalConfig.maxTextBytes;

    const targetAddrPayload = buildAddressPayload(
        targetAddressText,
        targetUseMunicipalAddr,
        targetDistrictOnly,
    );
    const informantAddrPayload =
        informantKind === 'SELF'
            ? targetAddrPayload
            : buildAddressPayload(
                  informantAddressText,
                  informantUseMunicipalAddr,
                  informantDistrictOnly,
              );

    const isTargetPersonValid =
        normalizedRow.name.trim() !== '' &&
        targetAddrPayload.resolvedSearchQuery !== '' &&
        (targetMobilePhone.trim() !== '' || targetHomePhone.trim() !== '');

    const isInformantValid =
        informantKind === 'SELF' ||
        (informantName.trim() !== '' &&
            informantAddrPayload.resolvedSearchQuery !== '' &&
            (informantMobilePhone.trim() !== '' || informantHomePhone.trim() !== ''));

    const isAlreadyLocked =
        !!normalizedRow.mhisTransferStatus &&
        ENQUEUE_CONFLICT_STATUSES.has(normalizedRow.mhisTransferStatus);

    // 상담구분(counselingCategory)은 선택지 미확인 상태이므로 해당 칸이 비어 있어도 전체 저장을 잠그지 않는다.
    // 단 payload에는 빈값('')으로 전달되며, 실제 MHIS 입력 단계에서 필수 검증에 막힐 수 있다.
    const isDropdownPendingConfirmation = (key: MhisRequiredDropdownKey) =>
        PENDING_CONFIRMATION_DROPDOWN_KEYS.has(key) &&
        portalConfig.dropdownOptions[key].length === 0;

    const isDropdownsComplete =
        areAllRequiredDropdownsSelected(dropdowns) &&
        (Object.keys(DROPDOWN_LABELS) as MhisRequiredDropdownKey[]).every(
            (k) => isDropdownPendingConfirmation(k) || (dropdowns[k] ?? '').trim() !== '',
        );
    const hasUnconfiguredDropdowns = (
        Object.keys(DROPDOWN_LABELS) as MhisRequiredDropdownKey[]
    ).some(
        (k) =>
            !PENDING_CONFIRMATION_DROPDOWN_KEYS.has(k) &&
            portalConfig.dropdownOptions[k].length === 0,
    );

    const isSaveDisabled =
        isSubmitting ||
        isAlreadyLocked ||
        hasUnconfiguredDropdowns ||
        !hasValidCounselingDate ||
        !isTimeValid ||
        !isDurationValid ||
        !isDropdownsComplete ||
        !isTargetPersonValid ||
        !isInformantValid ||
        !counselingContent.trim() ||
        !counselingResult.trim() ||
        isContentOverLimit ||
        isResultOverLimit ||
        (scheduleMode === 'AT_TIME' && !isValidHHMM(scheduledClockTime));

    const markFieldEdited = (field: MhisAutoFillFieldKey) => {
        setAutoFilledFields((prev) => clearAutoFilledField(prev, field));
    };

    const handleCounselingTimeChange = (next: string) => {
        setCounselingTime(next);
        onRowFieldsSync({
            counselingTime: next,
            counselingDurationMinutes: isDurationValid ? parsedDuration : null,
        });
    };

    const handleDurationChange = (nextRaw: string) => {
        setDurationRaw(nextRaw);
        const parsed = nextRaw.trim() === '' ? null : Number.parseInt(nextRaw.trim(), 10);
        onRowFieldsSync({
            counselingTime,
            counselingDurationMinutes: parsed && !Number.isNaN(parsed) && parsed > 0 ? parsed : null,
        });
    };

    const toggleSecondaryAction = (action: MhisPrimaryAction) => {
        setSecondaryActions((prev) =>
            prev.includes(action) ? prev.filter((a) => a !== action) : [...prev, action],
        );
    };

    const handleCancelActiveQueue = async () => {
        if (!normalizedRow.mhisActiveQueueId || !onCancelQueued || isCancelling) return;
        setIsCancelling(true);
        setErrorMessage(null);
        try {
            await onCancelQueued(normalizedRow.mhisActiveQueueId);
            onRowFieldsSync({
                counselingTime,
                counselingDurationMinutes: isDurationValid ? parsedDuration : null,
                mhisTransferStatus: 'CANCELLED',
                mhisActiveQueueId: null,
            });
            onClose();
        } catch (err) {
            setErrorMessage(err instanceof Error ? err.message : '대기열 취소에 실패했습니다.');
        } finally {
            setIsCancelling(false);
        }
    };

    const handleSave = async () => {
        if (submitLockRef.current) return;
        submitLockRef.current = true;
        setIsSubmitting(true);
        setErrorMessage(null);

        if (!isValidHHMM(counselingTime) || !parsedDuration || parsedDuration <= 0) {
            setErrorMessage('지정 상담시간(HH:MM)과 소요시간(분)을 직접 입력해 주세요.');
            setIsSubmitting(false);
            submitLockRef.current = false;
            return;
        }

        const targetAge = targetAgeRaw.trim() ? Number.parseInt(targetAgeRaw, 10) : null;
        const informantAge = informantAgeRaw.trim() ? Number.parseInt(informantAgeRaw, 10) : null;

        const targetPerson = {
            name: normalizedRow.name,
            gender: targetGender,
            age: targetAge !== null && !Number.isNaN(targetAge) ? targetAge : null,
            homePhone: targetHomePhone,
            mobilePhone: targetMobilePhone,
            nationality: targetNationality,
            address: targetAddrPayload,
            useCopyFromInformantCheckbox: informantKind === 'SELF',
        };

        const informantPerson =
            informantKind === 'SELF'
                ? {
                      name: targetPerson.name,
                      gender: targetPerson.gender,
                      age: targetPerson.age,
                      homePhone: targetPerson.homePhone,
                      mobilePhone: targetPerson.mobilePhone,
                      address: targetPerson.address,
                  }
                : {
                      name: informantName,
                      gender: informantGender,
                      age:
                          informantAge !== null && !Number.isNaN(informantAge)
                              ? informantAge
                              : null,
                      homePhone: informantHomePhone,
                      mobilePhone: informantMobilePhone,
                      address: informantAddrPayload,
                  };

        try {
            const res = await mhisTransferApi.enqueue({
                ledgerType,
                rowId: normalizedRow.rowId,
                counselingTime,
                counselingDurationMinutes: parsedDuration,
                scheduleMode,
                scheduledClockTime: scheduleMode === 'AT_TIME' ? scheduledClockTime : undefined,
                dropdowns,
                informantKind,
                informant: informantPerson,
                target: targetPerson,
                counselingContent,
                counselingResult,
                enableCriScale,
                criLevelValue: enableCriScale ? (normalizedRow.criLevel ?? null) : null,
                enablePreAssessment,
                primaryAction,
                secondaryActions,
            });

            onRowFieldsSync({
                counselingTime,
                counselingDurationMinutes: parsedDuration,
                confirmedCounselingContent: counselingContent,
                confirmedCounselingResult: counselingResult,
                mhisTransferStatus: res.status,
                mhisActiveQueueId: res.queueId,
                mhisLastFailureReason: null,
            });
            onClose();
        } catch (err) {
            if (err instanceof ApiConflictError) {
                setErrorMessage(err.message);
            } else {
                setErrorMessage(err instanceof Error ? err.message : '전송 대기열 적재 실패');
                submitLockRef.current = false;
            }
            setIsSubmitting(false);
        }
    };

    const inputClass =
        'w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 disabled:bg-slate-100 disabled:text-slate-400';
    const labelClass = 'block text-xs font-bold text-slate-700 mb-1';

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="mhis-modal-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-3 md:p-5"
            onClick={(e) => {
                if (e.target === e.currentTarget && !isSubmitting) onClose();
            }}
        >
            <div className="bg-white w-full max-w-[912px] max-h-[calc(100vh-48px)] rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden text-left">
                <header className="px-5 py-4 bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded bg-[#0F766E] text-white text-[11px] font-bold">
                                전용 전송
                            </span>
                            <h2 id="mhis-modal-title" className="text-base md:text-lg font-black text-slate-900">
                                MHIS 옮기기 — 사례관리 &gt; 접수상담
                            </h2>
                        </div>
                        <p className="text-xs text-slate-600 mt-1 font-medium">
                            대상자: <strong className="text-slate-900">{normalizedRow.name}</strong>
                            {normalizedRow.birthDate ? ` (${normalizedRow.birthDate})` : ''} · 상담일자:{' '}
                            <span className="tabular-nums font-bold text-slate-800">
                                {normalizedRow.counselingDate || '미입력'}
                            </span>{' '}
                            · 대장: {ledgerType === 'REFERRAL' ? '의뢰관리' : '자살시도자'}
                        </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        {normalizedRow.mhisTransferStatus && (
                            <span className="px-2.5 py-1 rounded-lg text-xs font-bold border bg-slate-100 text-slate-800 border-slate-200">
                                {TRANSFER_STATUS_LABEL[normalizedRow.mhisTransferStatus]}
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={isSubmitting}
                            aria-label="팝업 닫기"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/70 transition-colors"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </header>

                <div className="flex-1 overflow-y-auto p-5 space-y-5 custom-scrollbar">
                    {isAlreadyLocked && (
                        <div
                            role="alert"
                            className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 flex items-center justify-between gap-3"
                        >
                            <div className="flex items-center gap-2.5 text-xs font-bold">
                                <ShieldAlert size={16} className="text-amber-700 shrink-0" />
                                <span>
                                    현재 이 행은{' '}
                                    <strong>
                                        {normalizedRow.mhisTransferStatus
                                            ? TRANSFER_STATUS_LABEL[normalizedRow.mhisTransferStatus]
                                            : ''}
                                    </strong>{' '}
                                    상태로 중복 적재가 잠겨 있습니다.
                                </span>
                            </div>
                            {normalizedRow.mhisTransferStatus === 'QUEUED' &&
                                normalizedRow.mhisActiveQueueId &&
                                onCancelQueued && (
                                    <button
                                        type="button"
                                        onClick={handleCancelActiveQueue}
                                        disabled={isCancelling}
                                        className="px-3 py-1.5 rounded-lg bg-white border border-amber-400 text-amber-900 hover:bg-amber-100 text-xs font-bold shrink-0 flex items-center gap-1"
                                    >
                                        <Ban size={13} />
                                        <span>{isCancelling ? '취소 중...' : '대기 중 취소'}</span>
                                    </button>
                                )}
                        </div>
                    )}

                    <section className="p-4 rounded-xl border-2 border-[#0F766E]/30 bg-[#0F766E]/[0.04]">
                        <div className="flex items-center gap-2 mb-3">
                            <Clock size={16} className="text-[#0F766E]" />
                            <h3 className="text-sm font-black text-slate-900">
                                상담일시 지정 (필수 · 빈칸 시 저장 비활성화)
                            </h3>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
                            <div>
                                <label htmlFor="mhis-time" className={labelClass}>
                                    지정 상담시간 (HH:MM, 필수)
                                </label>
                                <input
                                    id="mhis-time"
                                    type="text"
                                    placeholder="직접 입력 (예: 14:30)"
                                    value={counselingTime}
                                    onChange={(e) => handleCounselingTimeChange(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                                {counselingTime === '' && (
                                    <p className="text-[11px] text-amber-800 font-semibold mt-1">
                                        상담시간은 자동 입력되지 않습니다. HH:MM을 직접 지정하세요.
                                    </p>
                                )}
                                {counselingTime !== '' && !isTimeValid && (
                                    <p role="alert" className="text-[11px] text-rose-700 font-bold mt-1">
                                        상담시간은 HH:MM 형식(00:00~23:59)으로 입력해야 합니다.
                                    </p>
                                )}
                            </div>

                            <div>
                                <label htmlFor="mhis-duration" className={labelClass}>
                                    소요시간 (분, 필수)
                                </label>
                                <input
                                    id="mhis-duration"
                                    type="number"
                                    min={1}
                                    placeholder="예: 30"
                                    value={durationRaw}
                                    onChange={(e) => handleDurationChange(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>

                            <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 min-h-[60px] flex flex-col justify-center">
                                <span className="text-[11px] font-bold text-slate-500">
                                    MHIS 입력 예정 일시 범위
                                </span>
                                {computedRange ? (
                                    <p className="text-xs font-black text-[#0F766E] tabular-nums mt-0.5">
                                        {computedRange.startDate} {computedRange.startTime} ~{' '}
                                        {computedRange.endDate} {computedRange.endTime} (
                                        {computedRange.durationMinutes}분)
                                    </p>
                                ) : (
                                    <p className="text-xs text-slate-400 font-medium mt-0.5">
                                        상담시간과 소요시간을 입력하면 자동 계산됩니다.
                                    </p>
                                )}
                            </div>
                        </div>
                    </section>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                        <fieldset className="border border-slate-200 rounded-xl p-4 space-y-4">
                            <legend className="px-2 text-xs font-black text-slate-900">
                                1. 기본정보 — 대상자 및 정보제공자 (*)
                            </legend>

                            <div className="space-y-2.5">
                                <div className="text-xs font-bold text-slate-800">
                                    대상자 인적사항 (주민등록번호 미수집)
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                    <div>
                                        <div className="flex items-center justify-between gap-1 mb-1">
                                            <span className="text-[11px] font-bold text-slate-600">성별</span>
                                            <AutoFillBadge
                                                visible={autoFilledFields.has('targetGender')}
                                                field="targetGender"
                                            />
                                        </div>
                                        <select
                                            aria-label="대상자 성별"
                                            value={targetGender}
                                            onChange={(e) => {
                                                setTargetGender(e.target.value as MhisGender);
                                                markFieldEdited('targetGender');
                                            }}
                                            className={inputClass}
                                        >
                                            <option value="MALE">남</option>
                                            <option value="FEMALE">여</option>
                                            <option value="OTHER">기타</option>
                                        </select>
                                    </div>
                                    <div>
                                        <span className="block text-[11px] font-bold text-slate-600 mb-1">
                                            내외국인
                                        </span>
                                        <select
                                            aria-label="대상자 내외국인"
                                            value={targetNationality}
                                            onChange={(e) =>
                                                setTargetNationality(e.target.value as MhisNationality)
                                            }
                                            className={inputClass}
                                        >
                                            <option value="DOMESTIC">내국인</option>
                                            <option value="FOREIGNER">외국인</option>
                                        </select>
                                    </div>
                                    <div>
                                        <div className="flex items-center justify-between gap-1 mb-1">
                                            <span className="text-[11px] font-bold text-slate-600">나이</span>
                                            <AutoFillBadge
                                                visible={autoFilledFields.has('targetAge')}
                                                field="targetAge"
                                            />
                                        </div>
                                        <input
                                            aria-label="대상자 나이"
                                            type="number"
                                            placeholder="나이"
                                            value={targetAgeRaw}
                                            onChange={(e) => {
                                                setTargetAgeRaw(e.target.value);
                                                markFieldEdited('targetAge');
                                            }}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                    <div>
                                        <div className="flex items-center justify-between gap-1 mb-1">
                                            <span className="text-[11px] font-bold text-slate-600">
                                                휴대전화
                                            </span>
                                            <AutoFillBadge
                                                visible={autoFilledFields.has('targetMobilePhone')}
                                                field="targetMobilePhone"
                                            />
                                        </div>
                                        <input
                                            aria-label="대상자 휴대전화"
                                            type="text"
                                            placeholder="휴대전화 (H.P)"
                                            value={targetMobilePhone}
                                            onChange={(e) => {
                                                setTargetMobilePhone(e.target.value);
                                                markFieldEdited('targetMobilePhone');
                                            }}
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <div className="flex items-center justify-between gap-1 mb-1">
                                            <span className="text-[11px] font-bold text-slate-600">
                                                자택전화
                                            </span>
                                            <AutoFillBadge
                                                visible={autoFilledFields.has('targetHomePhone')}
                                                field="targetHomePhone"
                                            />
                                        </div>
                                        <input
                                            aria-label="대상자 자택전화"
                                            type="text"
                                            placeholder="자택전화"
                                            value={targetHomePhone}
                                            onChange={(e) => {
                                                setTargetHomePhone(e.target.value);
                                                markFieldEdited('targetHomePhone');
                                            }}
                                            className={inputClass}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-1.5 bg-slate-50 p-2.5 rounded-lg border border-slate-200/80">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="block text-[11px] font-bold text-slate-600">
                                            도로명주소 검색 팝업 검색어 (*)
                                        </span>
                                        <AutoFillBadge
                                            visible={autoFilledFields.has('targetAddress')}
                                            field="targetAddress"
                                        />
                                    </div>
                                    <input
                                        aria-label="대상자 도로명주소 검색어"
                                        type="text"
                                        disabled={targetUseMunicipalAddr}
                                        placeholder="도로명주소 입력"
                                        value={targetAddressText}
                                        onChange={(e) => {
                                            setTargetAddressText(e.target.value);
                                            markFieldEdited('targetAddress');
                                        }}
                                        className={inputClass}
                                    />
                                    <div className="flex flex-wrap gap-3 pt-1 text-xs font-semibold text-slate-700">
                                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={targetUseMunicipalAddr}
                                                onChange={(e) => {
                                                    setTargetUseMunicipalAddr(e.target.checked);
                                                    markFieldEdited('targetAddress');
                                                }}
                                            />
                                            <span>
                                                시청·주민센터 기본 주소 ({defaultMunicipal?.label ?? '미설정'})
                                            </span>
                                        </label>
                                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={targetDistrictOnly}
                                                onChange={(e) => setTargetDistrictOnly(e.target.checked)}
                                            />
                                            <span>구단위 주소</span>
                                        </label>
                                    </div>
                                </div>
                            </div>

                            <div className="pt-3 border-t border-slate-200 space-y-2.5">
                                <div className="flex items-center justify-between gap-2 mb-1">
                                    <label
                                        htmlFor="mhis-informant-kind"
                                        className="block text-xs font-bold text-slate-700"
                                    >
                                        정보제공자 구분
                                    </label>
                                    <AutoFillBadge
                                        visible={autoFilledFields.has('informantKind')}
                                        field="informantKind"
                                    />
                                </div>
                                <select
                                    id="mhis-informant-kind"
                                    value={informantKind}
                                    onChange={(e) => {
                                        setInformantKind(e.target.value as InformantKind);
                                        markFieldEdited('informantKind');
                                    }}
                                    className={inputClass}
                                >
                                    <option value="SELF">본인 (대상자 정보 자동 복사)</option>
                                    <option value="GUARDIAN">보호자</option>
                                    <option value="NEIGHBOR">이웃주민</option>
                                    <option value="OTHER">기타 (의뢰기관 담당자 등)</option>
                                </select>

                                {informantKind !== 'SELF' && (
                                    <div className="space-y-2 pt-1">
                                        <div className="grid grid-cols-3 gap-2">
                                            <div>
                                                <div className="flex items-center justify-between gap-1 mb-1">
                                                    <span className="text-[11px] font-bold text-slate-600">
                                                        성명 (*)
                                                    </span>
                                                    <AutoFillBadge
                                                        visible={autoFilledFields.has('informantName')}
                                                        field="informantName"
                                                    />
                                                </div>
                                                <input
                                                    aria-label="정보제공자 성명"
                                                    type="text"
                                                    placeholder="성명 (*)"
                                                    value={informantName}
                                                    onChange={(e) => {
                                                        setInformantName(e.target.value);
                                                        markFieldEdited('informantName');
                                                    }}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <span className="block text-[11px] font-bold text-slate-600 mb-1">
                                                    성별
                                                </span>
                                                <select
                                                    aria-label="정보제공자 성별"
                                                    value={informantGender}
                                                    onChange={(e) =>
                                                        setInformantGender(e.target.value as MhisGender)
                                                    }
                                                    className={inputClass}
                                                >
                                                    <option value="MALE">남</option>
                                                    <option value="FEMALE">여</option>
                                                    <option value="OTHER">미상/기타</option>
                                                </select>
                                            </div>
                                            <div>
                                                <span className="block text-[11px] font-bold text-slate-600 mb-1">
                                                    나이
                                                </span>
                                                <input
                                                    aria-label="정보제공자 나이"
                                                    type="number"
                                                    placeholder="나이"
                                                    value={informantAgeRaw}
                                                    onChange={(e) => setInformantAgeRaw(e.target.value)}
                                                    className={`${inputClass} tabular-nums`}
                                                />
                                            </div>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2">
                                            <div>
                                                <div className="flex items-center justify-between gap-1 mb-1">
                                                    <span className="text-[11px] font-bold text-slate-600">
                                                        휴대전화
                                                    </span>
                                                    <AutoFillBadge
                                                        visible={autoFilledFields.has(
                                                            'informantMobilePhone',
                                                        )}
                                                        field="informantMobilePhone"
                                                    />
                                                </div>
                                                <input
                                                    aria-label="정보제공자 휴대전화"
                                                    type="text"
                                                    placeholder="휴대전화 (H.P)"
                                                    value={informantMobilePhone}
                                                    onChange={(e) => {
                                                        setInformantMobilePhone(e.target.value);
                                                        markFieldEdited('informantMobilePhone');
                                                    }}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <span className="block text-[11px] font-bold text-slate-600 mb-1">
                                                    자택전화
                                                </span>
                                                <input
                                                    aria-label="정보제공자 자택전화"
                                                    type="text"
                                                    placeholder="자택전화"
                                                    value={informantHomePhone}
                                                    onChange={(e) => setInformantHomePhone(e.target.value)}
                                                    className={inputClass}
                                                />
                                            </div>
                                        </div>
                                        <input
                                            aria-label="정보제공자 주소 검색어"
                                            type="text"
                                            disabled={informantUseMunicipalAddr}
                                            placeholder="정보제공자 도로명주소 검색어"
                                            value={informantAddressText}
                                            onChange={(e) => setInformantAddressText(e.target.value)}
                                            className={inputClass}
                                        />
                                        <div className="flex flex-wrap gap-3 text-xs font-semibold text-slate-700">
                                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={informantUseMunicipalAddr}
                                                    onChange={(e) =>
                                                        setInformantUseMunicipalAddr(e.target.checked)
                                                    }
                                                />
                                                <span>시청·주민센터 기본 주소 사용</span>
                                            </label>
                                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={informantDistrictOnly}
                                                    onChange={(e) =>
                                                        setInformantDistrictOnly(e.target.checked)
                                                    }
                                                />
                                                <span>구단위 주소</span>
                                            </label>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </fieldset>

                        <fieldset className="border border-slate-200 rounded-xl p-4 space-y-3">
                            <legend className="px-2 text-xs font-black text-slate-900">
                                2. MHIS 필수 분류 선택 (9종 *)
                            </legend>
                            {hasUnconfiguredDropdowns && (
                                <p className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                                    MHIS 공통코드 목록이 아직 주입되지 않은 항목이 있습니다. 설정 주입 전까지 저장이 잠깁니다.
                                </p>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {(Object.keys(DROPDOWN_LABELS) as MhisRequiredDropdownKey[]).map(
                                    (key) => {
                                        const fieldKey: MhisAutoFillFieldKey = `dropdown:${key}`;
                                        const isPendingConfirmation =
                                            isDropdownPendingConfirmation(key);
                                        return (
                                            <div key={key}>
                                                <div className="flex items-center justify-between gap-1.5 mb-1">
                                                    <label
                                                        htmlFor={`mhis-dd-${key}`}
                                                        className="block text-xs font-bold text-slate-700"
                                                    >
                                                        {DROPDOWN_LABELS[key]}
                                                    </label>
                                                    {isPendingConfirmation ? (
                                                        <span
                                                            data-mhis-pending-options={key}
                                                            className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold leading-none"
                                                        >
                                                            선택지 확인 필요
                                                        </span>
                                                    ) : (
                                                        <AutoFillBadge
                                                            visible={autoFilledFields.has(fieldKey)}
                                                            field={fieldKey}
                                                        />
                                                    )}
                                                </div>
                                                <select
                                                    id={`mhis-dd-${key}`}
                                                    value={dropdowns[key]}
                                                    disabled={isPendingConfirmation}
                                                    onChange={(e) => {
                                                        setDropdowns((prev) => ({
                                                            ...prev,
                                                            [key]: e.target.value,
                                                        }));
                                                        markFieldEdited(fieldKey);
                                                    }}
                                                    className={inputClass}
                                                >
                                                    <option value="">
                                                        {isPendingConfirmation
                                                            ? '선택지 확인 필요'
                                                            : '선택하세요'}
                                                    </option>
                                                    {portalConfig.dropdownOptions[key].map((opt) => (
                                                        <option key={opt.code} value={opt.code}>
                                                            {opt.label}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        );
                                    },
                                )}
                            </div>
                        </fieldset>
                    </div>

                    <fieldset className="border border-slate-200 rounded-xl p-4 space-y-4">
                        <legend className="px-2 text-xs font-black text-slate-900">
                            3. 상담정보 — 본문 및 선택 척도 (*)
                        </legend>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                            <div>
                                <div className="flex items-center justify-between mb-1">
                                    <div className="flex items-center gap-1.5">
                                        <label
                                            htmlFor="mhis-content"
                                            className="text-xs font-bold text-slate-700"
                                        >
                                            상담내용 (개입 내용 · 최신 메모) *
                                        </label>
                                        <AutoFillBadge
                                            visible={autoFilledFields.has('counselingContent')}
                                            field="counselingContent"
                                        />
                                    </div>
                                    <span
                                        className={`text-[11px] font-bold tabular-nums ${
                                            isContentOverLimit ? 'text-rose-700' : 'text-slate-500'
                                        }`}
                                    >
                                        {contentBytes} / {portalConfig.maxTextBytes} byte
                                    </span>
                                </div>
                                <textarea
                                    id="mhis-content"
                                    rows={6}
                                    value={counselingContent}
                                    onChange={(e) => {
                                        setCounselingContent(e.target.value);
                                        markFieldEdited('counselingContent');
                                    }}
                                    className={`${inputClass} leading-relaxed resize-y`}
                                />
                                {isContentOverLimit && (
                                    <p role="alert" className="text-[11px] text-rose-700 font-bold mt-1">
                                        상담내용이 {portalConfig.maxTextBytes} byte를 초과해 저장할 수 없습니다. 내용을 줄여 주세요.
                                    </p>
                                )}
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1">
                                    <div className="flex items-center gap-1.5">
                                        <label
                                            htmlFor="mhis-result"
                                            className="text-xs font-bold text-slate-700"
                                        >
                                            상담결과 (조치 결과) *
                                        </label>
                                        <AutoFillBadge
                                            visible={autoFilledFields.has('counselingResult')}
                                            field="counselingResult"
                                        />
                                    </div>
                                    <span
                                        className={`text-[11px] font-bold tabular-nums ${
                                            isResultOverLimit ? 'text-rose-700' : 'text-slate-500'
                                        }`}
                                    >
                                        {resultBytes} / {portalConfig.maxTextBytes} byte
                                    </span>
                                </div>
                                <textarea
                                    id="mhis-result"
                                    rows={6}
                                    value={counselingResult}
                                    onChange={(e) => {
                                        setCounselingResult(e.target.value);
                                        markFieldEdited('counselingResult');
                                    }}
                                    className={`${inputClass} leading-relaxed resize-y`}
                                />
                                {isResultOverLimit && (
                                    <p role="alert" className="text-[11px] text-rose-700 font-bold mt-1">
                                        상담결과가 {portalConfig.maxTextBytes} byte를 초과해 저장할 수 없습니다. 내용을 줄여 주세요.
                                    </p>
                                )}
                            </div>
                        </div>

                        <div className="flex flex-wrap gap-5 pt-2 border-t border-slate-100 text-xs font-semibold text-slate-700">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={enableCriScale}
                                    onChange={(e) => setEnableCriScale(e.target.checked)}
                                />
                                <span>
                                    위기분류척도(CRI-SF) 활성화 (필요한 경우에만 선택 · 현재 등급:{' '}
                                    {normalizedRow.criLevel
                                        ? String(normalizedRow.criLevel).toUpperCase()
                                        : '없음'}
                                    )
                                </span>
                            </label>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={enablePreAssessment}
                                    onChange={(e) => setEnablePreAssessment(e.target.checked)}
                                />
                                <span>등록전 사정평가 활성화 (필요한 경우에만 선택)</span>
                            </label>
                        </div>
                    </fieldset>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                        <fieldset className="border border-slate-200 rounded-xl p-4 space-y-3">
                            <legend className="px-2 text-xs font-black text-slate-900">
                                <span className="inline-flex items-center gap-1.5">
                                    <span>4. 조치정보 — 주요조치분류 1순위 (*) 및 2순위</span>
                                    <AutoFillBadge
                                        visible={autoFilledFields.has('primaryAction')}
                                        field="primaryAction"
                                    />
                                </span>
                            </legend>
                            <div className="flex flex-wrap gap-2.5 text-xs font-semibold text-slate-800">
                                {PRIMARY_ACTION_OPTIONS.map((opt) => (
                                    <label
                                        key={opt.value}
                                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                                            primaryAction === opt.value
                                                ? 'border-[#0F766E] bg-[#0F766E]/10 text-[#0F766E] font-bold'
                                                : 'border-slate-200 bg-white'
                                        }`}
                                    >
                                        <input
                                            type="radio"
                                            name="mhisPrimaryAction"
                                            checked={primaryAction === opt.value}
                                            onChange={() => {
                                                setPrimaryAction(opt.value);
                                                markFieldEdited('primaryAction');
                                            }}
                                        />
                                        <span>{opt.label}</span>
                                    </label>
                                ))}
                            </div>

                            <div className="pt-2 border-t border-slate-100">
                                <span className="block text-[11px] font-bold text-slate-500 mb-1.5">
                                    2순위 조치 (선택)
                                </span>
                                <div className="flex flex-wrap gap-2.5 text-xs text-slate-700">
                                    {PRIMARY_ACTION_OPTIONS.map((opt) => (
                                        <label
                                            key={`sec-${opt.value}`}
                                            className="inline-flex items-center gap-1 cursor-pointer"
                                        >
                                            <input
                                                type="checkbox"
                                                checked={secondaryActions.includes(opt.value)}
                                                onChange={() => toggleSecondaryAction(opt.value)}
                                            />
                                            <span>{opt.label}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>
                        </fieldset>

                        <fieldset className="border border-slate-200 rounded-xl p-4 space-y-3">
                            <legend className="px-2 text-xs font-black text-slate-900">
                                5. 실행 방식 선택
                            </legend>
                            <div className="space-y-2 text-xs font-semibold text-slate-800">
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="radio"
                                        name="mhisScheduleMode"
                                        checked={scheduleMode === 'AFTER_10_MIN'}
                                        onChange={() => setScheduleMode('AFTER_10_MIN')}
                                    />
                                    <span>10분 뒤 실행 (기본 · 대기 중 취소 가능)</span>
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="radio"
                                        name="mhisScheduleMode"
                                        checked={scheduleMode === 'IMMEDIATE'}
                                        onChange={() => setScheduleMode('IMMEDIATE')}
                                    />
                                    <span>바로 실행</span>
                                </label>
                                <div className="flex items-center gap-3">
                                    <label className="flex items-center gap-2 cursor-pointer shrink-0">
                                        <input
                                            type="radio"
                                            name="mhisScheduleMode"
                                            checked={scheduleMode === 'AT_TIME'}
                                            onChange={() => setScheduleMode('AT_TIME')}
                                        />
                                        <span>정해진 시간 실행</span>
                                    </label>
                                    {scheduleMode === 'AT_TIME' && (
                                        <input
                                            aria-label="실행 예정 시각(HH:MM)"
                                            type="text"
                                            placeholder="HH:MM (예: 18:10)"
                                            value={scheduledClockTime}
                                            onChange={(e) => setScheduledClockTime(e.target.value)}
                                            className={`${inputClass} !w-40 tabular-nums`}
                                        />
                                    )}
                                </div>
                            </div>
                        </fieldset>
                    </div>

                    {errorMessage && (
                        <div
                            role="alert"
                            className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-2"
                        >
                            <AlertTriangle size={15} className="shrink-0" />
                            <span>{errorMessage}</span>
                        </div>
                    )}
                </div>

                <footer className="px-5 py-3.5 bg-[#F8FAFC] border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
                    <span className="text-[11px] text-slate-500 font-medium">
                        전용 팝업 [저장]은 원본 행 확정 저장과 MHIS 전송 대기열 적재를 함께 수행합니다.
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={isSubmitting}
                            className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-bold"
                        >
                            닫기
                        </button>
                        <button
                            type="button"
                            onClick={handleSave}
                            disabled={isSaveDisabled}
                            className="px-5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-xs font-black flex items-center gap-1.5 transition-colors"
                        >
                            <CheckCircle2 size={14} />
                            <span>{isSubmitting ? '대기열 적재 중...' : '저장'}</span>
                        </button>
                    </div>
                </footer>
            </div>
        </div>
    );
};

export default MhisTransferModal;
