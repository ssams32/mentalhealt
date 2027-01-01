import { AlertCircleIcon, CircleUserIcon, FileIcon, HistoryIcon, HospitalIcon, ListIcon, Loader2Icon, MapPinnedIcon, PaperclipIcon, PenIcon, SquarePenIcon, Trash2Icon, XIcon } from 'lucide-react';
import React, { useState, useEffect, useCallback } from 'react';
import { SuicideAttempterReferral, ReferralNote, Attachment, User } from '../../types';
import {
    GENDER_OPTIONS,
    PROCESSING_STATUS_OPTIONS,
    DISPOSAL_REASON_OPTIONS,
    INTERVENTION_STATUS_OPTIONS,
    REGISTRATION_STATUS_OPTIONS,
    DIAGNOSIS_OPTIONS,
    INFO_TARGET_OPTIONS,
    SUICIDE_RISK_LEVEL_OPTIONS,
    SUICIDE_LINKAGE_PATH_OPTIONS,
} from '../../constants';
import * as orgConfig from '../../services/orgConfig';
import DocumentAttachmentModal from '../common/document-modal/DocumentAttachmentModal';
import { todayKST } from '../../utils/date';
import {
    DESTROYED_PII_FIELDS,
    SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS,
    SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT,
    SUICIDE_DISPOSAL_PROOF_OPTIONS,
    canReverseDestroyedSuicideStatus,
    computeSuicideAbsenceStatus,
    deriveAgeFromBirthDate,
    filterSuicideAssigneeUsers,
    filterSuicideAssigneesByTeam,
    getEligibleSuicideTeams,
    isEligibleSuicideAssigneeName,
    migrateLegacySuicidePicFields,
    normalizeAnonymizeDestroyedSuicide,
    normalizeSuicideAccessScope,
    normalizeSuicideDisposalProofMethods,
    parseStrictBirthDateYMD,
    resolveSuicideDisplayCode,
    shouldMaskDestroyedSuicideRecord,
    SuicideAccessScope,
} from '../../shared/suicideAccess';

export function nextSuicideAttempterUid(
    allReferrals: readonly { uid?: string | null }[],
    preferredYear?: number | string,
): string {
    const year = String(preferredYear ?? todayKST().slice(0, 4));
    const taken = new Set(allReferrals.map(r => String(r?.uid ?? '').trim()).filter(Boolean));
    let maxSeq = 0;
    for (const id of taken) {
        if (!id.startsWith(`${year}-`)) continue;
        const seq = parseInt(id.slice(year.length + 1), 10);
        if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
    let nextSeq = maxSeq + 1;
    let candidate = `${year}-${String(nextSeq).padStart(3, '0')}`;
    while (taken.has(candidate)) {
        nextSeq += 1;
        candidate = `${year}-${String(nextSeq).padStart(3, '0')}`;
    }
    return candidate;
}

export function parseEightDigitBirthDate(
    rawValue: unknown,
    referenceDate: number | string = todayKST(),
): { valid: boolean; age?: number; formatted?: string } {
    const text = String(rawValue ?? '').trim();
    if (!text) return { valid: true };
    const strict = parseStrictBirthDateYMD(text) || (() => {
        const digits = text.replace(/[^0-9]/g, '');
        return digits.length === 8 && /^[\d\s./-]+$/.test(text) ? parseStrictBirthDateYMD(digits) : null;
    })();
    if (!strict) return { valid: false };
    const age = deriveAgeFromBirthDate(strict.formatted, referenceDate);
    if (age === null) return { valid: false };
    return {
        valid: true,
        age,
        formatted: strict.formatted,
    };
}


interface SuicideAttempterFormModalProps {
    isOpen: boolean;
    isEditing: boolean;
    onClose: () => void;
    onSubmit: (referral: any) => void;
    onDelete?: (uid: string) => Promise<boolean> | void;
    referralData?: SuicideAttempterReferral | null;
    initialData?: (Partial<SuicideAttempterReferral> & { pendingReferralId?: string }) | null;
    allReferrals: SuicideAttempterReferral[];
    currentUser: User;
    showToast: (message: string) => void;
    users: User[];
    teams?: readonly string[];
    suicideAccessScope?: SuicideAccessScope;
    anonymizeDestroyed?: boolean;
}

function resolveTeamOfEligibleAssignee(assigneeName: unknown, eligibleList: readonly User[]): string {
    if (typeof assigneeName !== 'string') return '';
    const trimmed = assigneeName.trim();
    if (!trimmed) return '';
    const matched = eligibleList.find(u => u && typeof u.name === 'string' && u.name.trim() === trimmed);
    return matched && typeof matched.team === 'string' ? matched.team.trim() : '';
}

const SuicideAttempterFormModal: React.FC<SuicideAttempterFormModalProps> = ({
    isOpen,
    isEditing,
    onClose,
    onSubmit,
    onDelete,
    referralData,
    initialData,
    allReferrals,
    currentUser,
    showToast,
    users,
    teams,
    suicideAccessScope,
    anonymizeDestroyed,
}) => {
    const rawOrgCfg = typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig() : undefined;
    const effectiveScope = normalizeSuicideAccessScope(suicideAccessScope ?? rawOrgCfg?.suicideAccessScope);
    const effectiveAnonymize = normalizeAnonymizeDestroyedSuicide(
        anonymizeDestroyed ?? rawOrgCfg?.anonymizeDestroyedSuicide,
    );
    const regions = typeof orgConfig.getRegions === 'function' ? orgConfig.getRegions() : [];
    const configuredTeams = teams ?? (typeof orgConfig.getTeams === 'function' ? orgConfig.getTeams() : []);
    const eligibleUsers = filterSuicideAssigneeUsers(users, effectiveScope);
    const eligibleTeams = getEligibleSuicideTeams(users, configuredTeams, effectiveScope);

    const computeInitialState = useCallback(() => {
        if (!isOpen) {
            return { data: {} as Partial<SuicideAttempterReferral>, genderCustom: false, agencyCustom: false };
        }
        if (isEditing && referralData) {
            const migratedReferral = migrateLegacySuicidePicFields(referralData);
            const explicitTeam = typeof migratedReferral.team === 'string' ? migratedReferral.team.trim() : '';
            const inferredTeam = explicitTeam || resolveTeamOfEligibleAssignee(migratedReferral.assignee, eligibleUsers);
            return {
                data: { ...migratedReferral, ...(inferredTeam ? { team: inferredTeam } : {}) },
                genderCustom: Boolean(migratedReferral.gender && !GENDER_OPTIONS.includes(migratedReferral.gender as any)),
                agencyCustom: Boolean(migratedReferral.requestAgency && !['경찰', '소방'].includes(migratedReferral.requestAgency)),
            };
        }
        if (initialData) {
            const defaultNew: Partial<SuicideAttempterReferral> = {
                sn: '',
                receiptDate: todayKST(),
                privacyAcquisitionDate: todayKST(),
                gender: '기타',
                region: '',
                processingStatus: '처리중',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                requestAgency: '경찰',
                notes: [],
                attachments: [],
            };
            const merged = migrateLegacySuicidePicFields({ ...defaultNew, ...initialData });
            const safeInitialAssignee = isEligibleSuicideAssigneeName(merged.assignee, users, effectiveScope)
                ? merged.assignee
                : '';
            const explicitTeam = typeof merged.team === 'string' ? merged.team.trim() : '';
            const inferredTeam = explicitTeam || resolveTeamOfEligibleAssignee(safeInitialAssignee, eligibleUsers);
            const uidConflict = !merged.uid || allReferrals.some(r => r.uid === merged.uid);
            const safeUid = uidConflict
                ? nextSuicideAttempterUid(allReferrals, (/^(\d{4})-/.exec(String(merged.uid || '')) || [])[1])
                : merged.uid;
            return {
                data: {
                    ...merged,
                    uid: safeUid,
                    assignee: safeInitialAssignee,
                    ...(inferredTeam ? { team: inferredTeam } : {}),
                },
                genderCustom: Boolean(merged.gender && !GENDER_OPTIONS.includes(merged.gender as any)),
                agencyCustom: Boolean(merged.requestAgency && !['경찰', '소방'].includes(merged.requestAgency)),
            };
        }

        let recovered: Partial<SuicideAttempterReferral> | null = null;
        if (typeof sessionStorage !== 'undefined') {
            const saved = sessionStorage.getItem('pending_sa_registration');
            if (saved) {
                try {
                    const parsed = JSON.parse(saved);
                    if (parsed && typeof parsed === 'object') {
                        recovered = parsed;
                    }
                } catch (e) {
                    console.error('Failed to recover form data', e);
                }
            }
        }
        if (recovered) {
            const migratedRecovered = migrateLegacySuicidePicFields(recovered);
            const safeRecoveredAssignee = isEligibleSuicideAssigneeName(migratedRecovered.assignee, users, effectiveScope)
                ? migratedRecovered.assignee
                : '';
            const explicitTeam = typeof migratedRecovered.team === 'string' ? migratedRecovered.team.trim() : '';
            const inferredTeam = explicitTeam || resolveTeamOfEligibleAssignee(safeRecoveredAssignee, eligibleUsers);
            const uidConflict = !migratedRecovered.uid || allReferrals.some(r => r.uid === migratedRecovered.uid);
            const safeUid = uidConflict
                ? nextSuicideAttempterUid(allReferrals, (/^(\d{4})-/.exec(String(migratedRecovered.uid || '')) || [])[1])
                : migratedRecovered.uid;
            return {
                data: {
                    ...migratedRecovered,
                    uid: safeUid,
                    assignee: safeRecoveredAssignee,
                    ...(inferredTeam ? { team: inferredTeam } : {}),
                },
                genderCustom: Boolean(migratedRecovered.gender && !GENDER_OPTIONS.includes(migratedRecovered.gender as any)),
                agencyCustom: Boolean(migratedRecovered.requestAgency && !['경찰', '소방'].includes(migratedRecovered.requestAgency)),
            };
        }

        const newCaseId = nextSuicideAttempterUid(allReferrals);
        return {
            data: {
                uid: newCaseId,
                sn: '',
                receiptDate: todayKST(),
                gender: '기타',
                region: '',
                team: '',
                assignee: '',
                processingStatus: '처리중',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                requestAgency: '경찰',
                notes: [],
                attachments: [],
            } as Partial<SuicideAttempterReferral>,
            genderCustom: false,
            agencyCustom: false,
        };
    }, [isOpen, isEditing, referralData, initialData, allReferrals, users, effectiveScope, eligibleUsers]);

    const [formData, setFormData] = useState<Partial<SuicideAttempterReferral>>(() => computeInitialState().data);
    const [error, setError] = useState('');
    const [currentNote, setCurrentNote] = useState('');
    const [isAttachmentModalOpen, setIsAttachmentModalOpen] = useState(false);

    const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
    const [editedNoteContent, setEditedNoteContent] = useState('');

    const [isGenderCustom, setIsGenderCustom] = useState(() => computeInitialState().genderCustom);
    const [isRequestAgencyCustom, setIsRequestAgencyCustom] = useState(() => computeInitialState().agencyCustom);
    const [isInitialized, setIsInitialized] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    useEffect(() => {
        if (!isOpen) {
            setIsInitialized(false);
            return;
        }

        if (!isInitialized) {
            const init = computeInitialState();
            setFormData(init.data);
            setIsGenderCustom(init.genderCustom);
            setIsRequestAgencyCustom(init.agencyCustom);
            setIsInitialized(true);
        }

        setError('');
    }, [isOpen, isInitialized, computeInitialState]);

    useEffect(() => {
        if (isOpen && !isEditing && Object.keys(formData).length > 0 && typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('pending_sa_registration', JSON.stringify(formData));
        }
    }, [formData, isOpen, isEditing]);

    const handleModalClose = () => {
        if (!isEditing && typeof sessionStorage !== 'undefined') sessionStorage.removeItem('pending_sa_registration');
        onClose();
    };

    if (!isOpen) return null;

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target;

        if (name === 'gender') {
            if (value === 'direct_input') {
                setIsGenderCustom(true);
                setFormData(prev => ({ ...prev, gender: '' }));
            } else {
                setIsGenderCustom(false);
                setFormData(prev => ({ ...prev, gender: value }));
            }
        } else if (name === 'requestAgencyDropdown') {
            if (value === 'direct_input') {
                setIsRequestAgencyCustom(true);
                setFormData(prev => ({ ...prev, requestAgency: '' }));
            } else {
                setIsRequestAgencyCustom(false);
                setFormData(prev => ({ ...prev, requestAgency: value }));
            }
        } else if (
            name === 'absenceCompletedCount' ||
            name === 'absenceTargetCount' ||
            name === 'absencePeriodDays'
        ) {
            const minVal = name === 'absenceCompletedCount' ? 0 : 1;
            const parsed =
                value === ''
                    ? undefined
                    : Math.max(minVal, Math.trunc(Number(value) || 0));
            setFormData(prev => ({ ...prev, [name]: parsed }));
        } else if (name === 'birthDate') {
            const trimmed = value.trim();
            const parsedBirth = parseEightDigitBirthDate(trimmed);
            const nextAge = !trimmed
                ? 0
                : parsedBirth.valid && parsedBirth.age !== undefined
                  ? parsedBirth.age
                  : formData.age;
            setFormData(prev => ({ ...prev, [name]: value, age: nextAge }));
        } else if (name === 'team') {
            const nextTeamStaff = filterSuicideAssigneesByTeam(users, value, effectiveScope);
            setFormData(prev => {
                const currentAssignee = (prev.assignee || '').trim();
                const stillInTeam = Boolean(currentAssignee) && nextTeamStaff.some(u => u.name.trim() === currentAssignee);
                return {
                    ...prev,
                    team: value,
                    assignee: stillInTeam ? prev.assignee : '',
                };
            });
        } else if (name === 'processingStatus') {
            const updates: Partial<SuicideAttempterReferral> = { processingStatus: value as SuicideAttempterReferral['processingStatus'] };
            if (value === '서비스동의') {
                updates.interventionStatus = '자살위기지원서비스(등록_미등록)';
            }
            if (value !== '개인정보파기' && value !== '거부' && formData.disposalReason) {
                updates.disposalReason = '';
            }
            setFormData(prev => ({ ...prev, ...updates }));
        } else {
            setFormData(prev => ({ ...prev, [name]: value }));
        }
    };

    const [isSubmitting, setIsSubmitting] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;

        setError('');

        const isMaskedNow = shouldMaskDestroyedSuicideRecord(formData, effectiveAnonymize);
        const requiredFields = isMaskedNow && isEditing
            ? [
                { key: 'uid', label: '의뢰번호' },
                { key: 'receiptDate', label: '접수 일자' },
                { key: 'assignee', label: '담당자' },
            ]
            : [
                { key: 'uid', label: '의뢰번호' },
                { key: 'name', label: '대상자 성명' },
                { key: 'receiptDate', label: '접수 일자' },
                { key: 'assignee', label: '담당자' },
                { key: 'age', label: '나이' },
            ];

        for (const field of requiredFields) {
            const value = formData[field.key as keyof SuicideAttempterReferral];
            if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) {
                setError(`${field.label}은(는) 필수 항목입니다.`);
                return;
            }
            if (field.key === 'age' && isNaN(Number(value))) {
                setError('나이는 숫자만 입력 가능합니다.');
                return;
            }
        }

        let normalizedBirthDate = formData.birthDate;
        let normalizedAge = formData.age;
        if (!isMaskedNow && formData.birthDate && String(formData.birthDate).trim()) {
            const birthCheck = parseEightDigitBirthDate(formData.birthDate);
            if (!birthCheck.valid) {
                setError('생년월일은 8자리 연월일(예: 19900101 또는 1990-01-01)로 유효한 날짜를 입력해 주세요.');
                return;
            }
            normalizedBirthDate = birthCheck.formatted;
            if (birthCheck.age !== undefined) {
                normalizedAge = birthCheck.age;
            }
        }

        let resolvedUid = formData.uid;
        const isDuplicate = allReferrals.some(
            r => r.uid === resolvedUid && r.uid !== referralData?.uid
        );
        if (isDuplicate) {
            if (!isEditing) {
                const preferredYear = (/^(\d{4})-/.exec(String(resolvedUid || '')) || [])[1];
                resolvedUid = nextSuicideAttempterUid(allReferrals, preferredYear);
                setFormData(prev => ({ ...prev, uid: resolvedUid }));
            } else {
                setError('이미 사용 중인 의뢰번호입니다.');
                return;
            }
        }

        const isDestroyedStatus = formData.processingStatus === '개인정보파기';
        const normalizedProofMethods = isDestroyedStatus
            ? normalizeSuicideDisposalProofMethods(formData.disposalProofMethods)
            : [];
        const normalizedProofOther =
            isDestroyedStatus && normalizedProofMethods.includes('기타')
                ? String(formData.disposalProofOther ?? '').trim()
                : '';

        const finalFormData: Record<string, any> = {
            ...formData,
            uid: resolvedUid,
            ...(isEditing ? { version: formData.version ?? referralData?.version ?? 1 } : {}),
            ...(!isMaskedNow ? { birthDate: normalizedBirthDate, age: normalizedAge } : {}),
            ...(isDestroyedStatus ||
            (Array.isArray(formData.disposalProofMethods) && formData.disposalProofMethods.length > 0) ||
            Boolean(String(formData.disposalProofOther ?? '').trim())
                ? {
                      disposalProofMethods: normalizedProofMethods,
                      disposalProofOther: normalizedProofOther,
                  }
                : {}),
        };
        if (!isMaskedNow && currentNote.trim()) {
            const newNote: ReferralNote = {
                id: `note_${Date.now()}`,
                content: currentNote,
                createdAt: new Date().toLocaleString('ko-KR'),
                author: currentUser.name,
            };
            finalFormData.notes = [...(finalFormData.notes || []), newNote];
        }
        if (isMaskedNow && isEditing && currentUser.role !== 'admin') {
            for (const piiField of DESTROYED_PII_FIELDS) {
                delete finalFormData[piiField];
            }
        }

        setIsSubmitting(true);
        try {
            await onSubmit(finalFormData);
            if (!isEditing && typeof sessionStorage !== 'undefined') sessionStorage.removeItem('pending_sa_registration');
            onClose();
        } catch (err) {
            console.error('Submit error:', err);
            setError(`저장 중 오류가 발생했습니다: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setIsSubmitting(false);
        }
    };


    const handleDelete = async () => {
        if (onDelete && formData.uid && !isDeleting) {
            setIsDeleting(true);
            try {
                const deleted = await onDelete(formData.uid);
                if (deleted === false) {
                    setIsDeleting(false);
                    return;
                }
                if (!isEditing) sessionStorage.removeItem('pending_sa_registration');
                onClose();
            } catch (err) {
                console.error('Delete error:', err);
                showToast('삭제 중 오류가 발생했습니다.');
                setIsDeleting(false);
            }
        }
    };

    const handleUpdateAttachments = useCallback((uid: string, updatedAttachments: Attachment[]) => {
        setFormData(prev => ({ ...prev, attachments: updatedAttachments }));
    }, []);

    const handleToggleDisposalProofMethod = (method: string) => {
        setFormData(prev => {
            const current = normalizeSuicideDisposalProofMethods(prev.disposalProofMethods);
            const exists = current.includes(method);
            const next = exists
                ? current.filter(item => item !== method)
                : normalizeSuicideDisposalProofMethods([...current, method]);
            return {
                ...prev,
                disposalProofMethods: next,
                ...(next.includes('기타') ? {} : { disposalProofOther: '' }),
            };
        });
    };

    const handleStepAbsenceCompleted = (delta: number) => {
        setFormData(prev => {
            const current = Number.isFinite(Number(prev.absenceCompletedCount))
                ? Math.max(0, Math.trunc(Number(prev.absenceCompletedCount)))
                : 0;
            const next = Math.max(0, current + delta);
            return { ...prev, absenceCompletedCount: next };
        });
    };

    const handleEditStart = (note: ReferralNote) => {
        setEditingNoteId(note.id);
        setEditedNoteContent(note.content);
    };

    const handleEditCancel = () => {
        setEditingNoteId(null);
        setEditedNoteContent('');
    };

    const handleEditSave = () => {
        if (!editingNoteId || !editedNoteContent.trim()) return;

        const updatedNotes = (formData.notes || []).map(n =>
            n.id === editingNoteId
                ? { ...n, content: editedNoteContent, createdAt: `${n.createdAt} (수정됨)` }
                : n
        );

        setFormData(prev => ({ ...prev, notes: updatedNotes }));
        setEditingNoteId(null);
        setEditedNoteContent('');
    };

    const handleDeleteNote = (noteId: string) => {
        if (!confirm('정말 이 노트를 삭제하시겠습니까?')) return;
        const updatedNotes = (formData.notes || []).filter(n => n.id !== noteId);
        setFormData(prev => ({ ...prev, notes: updatedNotes }));
    };

    if (!isOpen) return null;

    const isDestroyedMasked = shouldMaskDestroyedSuicideRecord(formData, effectiveAnonymize);
    const rawSelectedTeam = typeof formData.team === 'string' ? formData.team.trim() : '';
    const selectedTeam = eligibleTeams.includes(rawSelectedTeam) ? rawSelectedTeam : '';
    const teamStaffList = filterSuicideAssigneesByTeam(users, selectedTeam, effectiveScope).map((u, idx) => ({
        key: u.id || `${u.name}-${u.team}-${idx}`,
        name: u.name,
        team: u.team,
    }));

    const inputClass = "w-full p-4 rounded-2xl border-2 border-slate-200 bg-white text-sm font-bold focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 outline-none transition-all placeholder:text-slate-300";
    const labelClass = "block text-[11px] font-black text-slate-500 mb-2 uppercase tracking-widest pl-1";
    const sectionHeaderClass = "col-span-12 mt-6 mb-2 flex items-center gap-3";
    const sectionTitleClass = "text-sm font-black uppercase tracking-tight px-4 py-2 rounded-xl shadow-sm border-b-2";

    return (
        <>
            <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-[var(--modal-padding)] transition-opacity duration-300">
                <div className="bg-white rounded-3xl shadow-2xl w-full max-w-[var(--modal-w-2xl)] max-h-[var(--modal-max-h)] overflow-hidden flex flex-col transform transition-all duration-300 scale-100">
                    <div className="p-[var(--modal-padding)] border-b border-slate-100 flex flex-col gap-3 md:flex-row md:justify-between md:items-center bg-white sticky top-0 z-10">
                        <div className="w-full md:w-auto min-w-0">
                            <h2 className="text-2xl font-black text-slate-900 tracking-tight break-keep">
                                {isEditing ? '자살시도자 정보 수정' : '자살시도자 신규 등록'}
                            </h2>
                            <p className="text-sm text-slate-500 mt-1 font-medium break-keep">
                                {isEditing ? '등록된 정보를 수정하고 관리합니다.' : '새로운 자살시도자 정보를 등록합니다.'}
                            </p>
                        </div>
                        <div className="flex items-center justify-between md:justify-end gap-2 md:gap-3 w-full md:w-auto">
                            <div className="flex flex-wrap items-center gap-1.5 md:gap-2 bg-slate-50 p-1 rounded-2xl border border-slate-200/50 shadow-sm md:mr-2">
                                <button
                                    type="button"
                                    onClick={() => setIsAttachmentModalOpen(true)}
                                    className="flex items-center gap-2 px-3 md:px-4 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded-xl font-bold text-xs transition-all border border-indigo-100 shrink-0 whitespace-nowrap"
                                >
                                    <PaperclipIcon className="inline-block w-[1em] h-[1em] shrink-0" />
                                    첨부파일 관리
                                    {formData.attachments && formData.attachments.length > 0 && (
                                        <span className="bg-indigo-600 text-white text-[10px] w-5 h-5 flex items-center justify-center rounded-full border-2 border-white font-black">
                                            {formData.attachments.length}
                                        </span>
                                    )}
                                </button>

                                <div className="hidden md:block h-6 w-px bg-slate-200 mx-1"></div>

                                {isEditing && currentUser.role === 'admin' && (
                                    <button type="button" onClick={handleDelete} disabled={isDeleting} className="px-3 md:px-4 py-2 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl font-black transition-all text-xs border border-rose-100 disabled:opacity-50 shrink-0 whitespace-nowrap">
                                        {isDeleting ? '삭제 중...' : '삭제'}
                                    </button>
                                )}
                                <button type="button" onClick={handleModalClose} disabled={isSubmitting} className="px-3 md:px-4 py-2 bg-slate-200 text-slate-600 hover:bg-slate-300 rounded-xl font-black transition-all text-xs border border-slate-300/50 disabled:opacity-50 shrink-0 whitespace-nowrap">
                                    취소
                                </button>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.preventDefault();
                                        const form = e.currentTarget.closest('div')?.parentElement?.parentElement?.nextElementSibling as HTMLFormElement;
                                        if (form) form.requestSubmit();
                                    }}
                                    disabled={isSubmitting}
                                    className="px-4 md:px-6 py-2 bg-slate-900 text-white hover:bg-slate-800 rounded-xl font-black shadow-lg shadow-slate-900/10 transition-all text-xs border border-slate-900 disabled:bg-slate-500 disabled:border-slate-500 flex items-center gap-2 shrink-0 whitespace-nowrap"
                                >
                                    {isSubmitting && <Loader2Icon className="inline-block w-[1em] h-[1em] animate-spin" />}
                                    {isSubmitting ? '저장 중...' : '저장하기'}
                                </button>
                            </div>

                            <button type="button" onClick={handleModalClose} className="p-2 hover:bg-slate-100 rounded-full transition-colors shrink-0">
                                <XIcon className="inline-block w-[1em] h-[1em] text-slate-400 text-xl" />
                            </button>
                        </div>
                    </div>
                    <form onSubmit={handleSubmit} className="space-y-0 p-10 overflow-y-auto flex-grow bg-slate-50/30">
                        {error && <div className="bg-red-50 p-5 rounded-3xl border-2 border-red-100 mb-8 animation-shake"><p className="text-red-600 font-black text-sm flex items-center gap-2"><AlertCircleIcon className="inline-block w-[1em] h-[1em]" /> {error}</p></div>}

                        <div className="grid grid-cols-12 gap-x-5 gap-y-6">

                            <div className={sectionHeaderClass}>
                                <span className={`${sectionTitleClass} bg-blue-600 text-white border-blue-800`}><CircleUserIcon className="inline-block w-[1em] h-[1em] mr-2" /> 대상자 인적사항</span>
                                <div className="h-0.5 flex-1 bg-gradient-to-r from-blue-100 to-transparent rounded-full"></div>
                            </div>

                            <div className="col-span-12 md:col-span-2">
                                <label className={labelClass}>고유번호</label>
                                <input
                                    type="text"
                                    name="sn"
                                    data-testid="sa-modal-code-input"
                                    value={formData.sn || ''}
                                    onChange={handleInputChange}
                                    className={`${inputClass} !bg-slate-100 !border-slate-300 focus:!bg-white focus:!border-indigo-500`}
                                    placeholder={formData.uid || '예: 2026-001'}
                                    title="비워 두면 자동 부여된 의뢰번호가 고유번호로 표시됩니다"
                                />
                            </div>
                            {isDestroyedMasked ? (
                                <div
                                    data-testid="destroyed-identity-masked"
                                    className="col-span-12 md:col-span-10 p-4 rounded-2xl border-2 border-slate-200 bg-slate-100/80 text-slate-600 text-xs font-bold flex items-center"
                                >
                                    개인정보파기 상태이므로 일련번호(SN) 외 성명·생년월일·나이·성별·연락처는 표시되지 않습니다.
                                </div>
                            ) : (
                                <>
                                    <div className="col-span-12 md:col-span-2">
                                        <label className={labelClass}>대상자 성명 <span className="text-red-500">*</span></label>
                                        <input type="text" name="name" value={formData.name || ''} onChange={handleInputChange} className={inputClass} required />
                                    </div>
                                    <div className="col-span-12 md:col-span-2">
                                        <label className={labelClass}>생년월일</label>
                                        <input type="text" name="birthDate" value={formData.birthDate || ''} onChange={handleInputChange} placeholder="YYYY-MM-DD" className={inputClass} />
                                    </div>
                                    <div className="col-span-12 md:col-span-2">
                                        <label className={labelClass}>나이 <span className="text-red-500">*</span></label>
                                        <input type="number" name="age" min={0} max={130} value={formData.age ?? ''} onChange={handleInputChange} className={`${inputClass} !text-[16px] !bg-indigo-50 !border-indigo-200 focus:!bg-white focus:!border-indigo-500`} required />
                                    </div>
                                    <div className="col-span-12 md:col-span-2">
                                        <label className={labelClass}>성별</label>
                                        <select name="gender"
                                            value={isGenderCustom ? 'direct_input' : (formData.gender || '기타')}
                                            onChange={handleInputChange}
                                            className={inputClass}>
                                            {GENDER_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                            <option value="direct_input">직접 입력</option>
                                        </select>
                                    </div>
                                    <div className="col-span-12 md:col-span-2">
                                        <label className={labelClass}>연락처</label>
                                        <input type="text" name="phoneNumber" value={formData.phoneNumber || ''} onChange={handleInputChange} className={inputClass} placeholder="010-0000-0000" />
                                    </div>
                                </>
                            )}

                            <div className={sectionHeaderClass}>
                                <span className={`${sectionTitleClass} bg-emerald-600 text-white border-emerald-800`}><HospitalIcon className="inline-block w-[1em] h-[1em] mr-2" /> 의뢰 및 담당자 정보</span>
                                <div className="h-0.5 flex-1 bg-gradient-to-r from-emerald-100 to-transparent rounded-full"></div>
                            </div>
                            <div className="col-span-12 md:col-span-3">
                                <label className={labelClass}>의뢰기관명</label>
                                <select name="requestAgencyDropdown"
                                    value={isRequestAgencyCustom ? 'direct_input' : (formData.requestAgency || '경찰')}
                                    onChange={handleInputChange}
                                    className={inputClass}>
                                    <option value="경찰">경찰</option>
                                    <option value="소방">소방</option>
                                    <option value="direct_input">직접 입력</option>
                                </select>
                                {isRequestAgencyCustom && (
                                    <input type="text" name="requestAgency" value={formData.requestAgency || ''} onChange={handleInputChange} className={`${inputClass} mt-1`} placeholder="의뢰기관명 입력" />
                                )}
                            </div>

                            <div className="col-span-12 md:col-span-3">
                                <label className={labelClass}>
                                    의뢰자 정보 (담당자/연락처)
                                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-800">
                                        재단 보고 제외
                                    </span>
                                </label>
                                {isDestroyedMasked ? (
                                    <div
                                        data-testid="destroyed-requester-masked"
                                        className="w-full p-4 rounded-2xl border-2 border-slate-200 bg-slate-100/80 text-slate-500 text-xs font-bold"
                                    >
                                        개인정보파기 상태 비공개
                                    </div>
                                ) : (
                                    <input type="text" name="requesterInfo" value={formData.requesterInfo || ''} onChange={handleInputChange} className={inputClass} placeholder="예: 김○○ 010-0000-0000" />
                                )}
                            </div>

                            <div className="col-span-12 md:col-span-3">
                                <label className={labelClass}>PIC (고유번호)</label>
                                <input type="text" name="pic" value={formData.pic || ''} onChange={handleInputChange} className={inputClass} placeholder="예: 26-10421" />
                            </div>

                            <div className="col-span-12 md:col-span-3">
                                <label className={labelClass}>정보제공 대상</label>
                                <select name="infoTarget" value={formData.infoTarget || ''} onChange={handleInputChange} className={inputClass}>
                                    <option value="">선택</option>
                                    {INFO_TARGET_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                </select>
                            </div>

                            <div className="col-span-12 md:col-span-6">
                                <label className={labelClass}>담당팀</label>
                                <select
                                    name="team"
                                    aria-label="담당팀"
                                    value={selectedTeam}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    <option value="">담당팀 선택</option>
                                    {eligibleTeams.map(teamName => (
                                        <option key={teamName} value={teamName}>{teamName}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="col-span-12 md:col-span-6">
                                <label className={labelClass}>센터 담당자 <span className="text-red-500">*</span></label>
                                {(() => {
                                    const preservedAssignee = isEditing && typeof referralData?.assignee === 'string'
                                        ? referralData.assignee.trim()
                                        : '';
                                    const showPreservedOption =
                                        Boolean(preservedAssignee) &&
                                        !teamStaffList.some(staff => staff.name.trim() === preservedAssignee) &&
                                        (formData.assignee || '').trim() === preservedAssignee;
                                    const isPreservedEligible =
                                        showPreservedOption &&
                                        isEligibleSuicideAssigneeName(preservedAssignee, users, effectiveScope);
                                    return (
                                        <select
                                            name="assignee"
                                            aria-label="센터 담당자"
                                            value={formData.assignee || ''}
                                            onChange={handleInputChange}
                                            className={inputClass}
                                            required
                                        >
                                            <option value="">{selectedTeam ? '담당자 선택' : '담당팀을 먼저 선택하세요'}</option>
                                            {showPreservedOption && (
                                                <option value={formData.assignee || preservedAssignee} disabled={!isPreservedEligible}>
                                                    {preservedAssignee} (기존 배정)
                                                </option>
                                            )}
                                            {teamStaffList.map(staff => (
                                                <option key={staff.key} value={staff.name}>{staff.name}</option>
                                            ))}
                                        </select>
                                    );
                                })()}
                            </div>

                            <div className={sectionHeaderClass}>
                                <span className={`${sectionTitleClass} bg-indigo-600 text-white border-indigo-800`}><MapPinnedIcon className="inline-block w-[1em] h-[1em] mr-2" /> 거주지 및 서비스 상태</span>
                                <div className="h-0.5 flex-1 bg-gradient-to-r from-indigo-100 to-transparent rounded-full"></div>
                            </div>
                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>주소(읍면동)</label>
                                <select
                                    name="region"
                                    data-testid="sa-modal-region-select"
                                    value={formData.region ?? ''}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    <option value=""></option>
                                    {Boolean(formData.region && !regions.includes(formData.region)) && (
                                        <option value={formData.region}>{formData.region}</option>
                                    )}
                                    {regions.map(r => (
                                        <option key={r} value={r}>{r}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>개인정보 취득일자 <span className="text-red-500">*</span></label>
                                <input type="date" name="privacyAcquisitionDate" value={formData.privacyAcquisitionDate || ''} onChange={handleInputChange} className={inputClass} required />
                            </div>

                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>다음 연락일</label>
                                <input type="date" name="nextContactDate" value={formData.nextContactDate || ''} onChange={handleInputChange} className={inputClass} />
                            </div>

                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>서비스 동의여부 (처리구분)</label>
                                {(() => {
                                    const canChangeProcessingStatus =
                                        !isEditing ||
                                        canReverseDestroyedSuicideStatus(referralData, '처리중', {
                                            isAdmin: currentUser.role === 'admin',
                                        });
                                    return (
                                        <select
                                            name="processingStatus"
                                            value={formData.processingStatus || '처리중'}
                                            disabled={!canChangeProcessingStatus}
                                            onChange={handleInputChange}
                                            title={
                                                canChangeProcessingStatus
                                                    ? undefined
                                                    : '개인정보파기 상태 해제는 관리자만 수행할 수 있습니다.'
                                            }
                                            className={`${inputClass} !bg-violet-50 !border-violet-200 !text-violet-900 !ring-violet-500/10 ${
                                                canChangeProcessingStatus ? '' : 'opacity-60 cursor-not-allowed'
                                            }`}
                                        >
                                            {PROCESSING_STATUS_OPTIONS.map((o) => (
                                                <option key={o} value={o}>
                                                    {o}
                                                </option>
                                            ))}
                                        </select>
                                    );
                                })()}
                            </div>

                            <div className={sectionHeaderClass}>
                                <span className={`${sectionTitleClass} bg-slate-700 text-white border-slate-900`}><ListIcon className="inline-block w-[1em] h-[1em] mr-2" /> 개입 경로 및 사후 상태</span>
                                <div className="h-0.5 flex-1 bg-gradient-to-r from-slate-200 to-transparent rounded-full"></div>
                            </div>
                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>등록 경로 (개입현황)</label>
                                <select name="interventionStatus" value={formData.interventionStatus || ''} onChange={handleInputChange} className={inputClass}>
                                    <option value="">선택</option>
                                    {INTERVENTION_STATUS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                </select>
                            </div>
                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>등록 상태</label>
                                <select name="registrationStatus" value={formData.registrationStatus || '미등록'} onChange={handleInputChange} className={inputClass}>
                                    {REGISTRATION_STATUS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                </select>
                            </div>
                            <div className="col-span-12 md:col-span-4">
                                <label className={labelClass}>미동의/미연계 사유</label>
                                <select name="disposalReason" value={formData.disposalReason || ''} onChange={handleInputChange} className={inputClass}>
                                    <option value="">선택</option>
                                    {DISPOSAL_REASON_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                </select>
                            </div>

                            {formData.processingStatus === '개인정보파기' && (() => {
                                const selectedProofMethods = normalizeSuicideDisposalProofMethods(
                                    formData.disposalProofMethods,
                                );
                                const hasOtherProof = selectedProofMethods.includes('기타');
                                return (
                                    <div
                                        data-testid="modal-disposal-proof-section"
                                        className="col-span-12 p-4 rounded-2xl border-2 border-slate-200 bg-white space-y-3"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <label className="text-[11px] font-black text-slate-600 uppercase tracking-widest">
                                                파기 증빙자료 (다중 선택)
                                            </label>
                                            <span className="text-[11px] font-bold text-slate-400">
                                                처리구분이 개인정보파기일 때만 표시됩니다
                                            </span>
                                        </div>
                                        <div className="flex flex-wrap gap-2.5">
                                            {SUICIDE_DISPOSAL_PROOF_OPTIONS.map((opt) => {
                                                const checked = selectedProofMethods.includes(opt);
                                                return (
                                                    <label
                                                        key={opt}
                                                        data-testid={`modal-proof-label-${opt}`}
                                                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border-2 text-xs font-bold cursor-pointer select-none transition-all ${
                                                            checked
                                                                ? 'bg-emerald-50 border-emerald-500 text-emerald-900'
                                                                : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                                                        }`}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            data-testid={`modal-proof-checkbox-${opt}`}
                                                            checked={checked}
                                                            onChange={() => handleToggleDisposalProofMethod(opt)}
                                                            className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                                        />
                                                        <span>{opt}</span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                        {hasOtherProof && (
                                            <div>
                                                <input
                                                    type="text"
                                                    name="disposalProofOther"
                                                    data-testid="modal-proof-other-input"
                                                    value={formData.disposalProofOther || ''}
                                                    onChange={handleInputChange}
                                                    placeholder="기타 증빙수단을 직접 입력하세요 (예: 녹취 파일 보관)"
                                                    className={inputClass}
                                                />
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            {(() => {
                                const absenceStatus = computeSuicideAbsenceStatus(formData);
                                const completedCount = Number.isFinite(Number(formData.absenceCompletedCount))
                                    ? Math.max(0, Math.trunc(Number(formData.absenceCompletedCount)))
                                    : 0;
                                const statusBadgeTone =
                                    absenceStatus.status === 'completed'
                                        ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
                                        : absenceStatus.status === 'overdue'
                                          ? 'bg-rose-100 border-rose-300 text-rose-900'
                                          : absenceStatus.status === 'active'
                                            ? 'bg-amber-100 border-amber-300 text-amber-900'
                                            : 'bg-slate-100 border-slate-200 text-slate-600';
                                return (
                                    <div
                                        data-testid="modal-absence-intervention-section"
                                        className="col-span-12 p-4 rounded-2xl border-2 border-amber-200/80 bg-amber-50/40 space-y-3"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <span className="text-xs font-black text-slate-800">
                                                부재자 개입 관리 (기본 30일 · 주 3회 · 총 12회)
                                            </span>
                                            <span
                                                data-testid="modal-absence-status-summary"
                                                className={`px-3 py-1 rounded-full border text-xs font-bold ${statusBadgeTone}`}
                                            >
                                                {absenceStatus.hasAbsenceTracking
                                                    ? absenceStatus.summaryText
                                                    : '미진행 (부재 시작일 또는 완료 회차 입력 시 집계)'}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-12 gap-3">
                                            <div className="col-span-12 md:col-span-3">
                                                <label className={labelClass}>부재 시작일</label>
                                                <input
                                                    type="date"
                                                    name="absenceStartDate"
                                                    data-testid="modal-absence-start-date"
                                                    value={formData.absenceStartDate || ''}
                                                    onChange={handleInputChange}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div className="col-span-12 md:col-span-3">
                                                <label className={labelClass}>완료 회차</label>
                                                <div className="flex items-center gap-1.5">
                                                    <button
                                                        type="button"
                                                        data-testid="modal-absence-dec-btn"
                                                        disabled={completedCount <= 0}
                                                        onClick={() => handleStepAbsenceCompleted(-1)}
                                                        className="w-11 h-12 rounded-xl border-2 border-slate-200 bg-white hover:bg-slate-100 font-black text-base text-slate-700 disabled:opacity-40 shrink-0"
                                                        aria-label="완료 회차 1 내리기"
                                                    >
                                                        -
                                                    </button>
                                                    <input
                                                        type="number"
                                                        name="absenceCompletedCount"
                                                        data-testid="modal-absence-completed-input"
                                                        min={0}
                                                        max={999}
                                                        value={completedCount}
                                                        onChange={handleInputChange}
                                                        className={`${inputClass} !p-3 text-center`}
                                                    />
                                                    <button
                                                        type="button"
                                                        data-testid="modal-absence-inc-btn"
                                                        onClick={() => handleStepAbsenceCompleted(1)}
                                                        className="w-11 h-12 rounded-xl border-2 border-indigo-200 bg-indigo-50 hover:bg-indigo-100 font-black text-base text-indigo-700 shrink-0"
                                                        aria-label="완료 회차 1 올리기"
                                                    >
                                                        +
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="col-span-6 md:col-span-3">
                                                <label className={labelClass}>목표 회차 (기본 12)</label>
                                                <input
                                                    type="number"
                                                    name="absenceTargetCount"
                                                    data-testid="modal-absence-target-input"
                                                    min={1}
                                                    max={365}
                                                    value={formData.absenceTargetCount ?? SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT}
                                                    onChange={handleInputChange}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div className="col-span-6 md:col-span-3">
                                                <label className={labelClass}>기간 일수 (기본 30일)</label>
                                                <input
                                                    type="number"
                                                    name="absencePeriodDays"
                                                    data-testid="modal-absence-period-input"
                                                    min={1}
                                                    max={3650}
                                                    value={formData.absencePeriodDays ?? SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS}
                                                    onChange={handleInputChange}
                                                    className={inputClass}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                );
                            })()}
                            <div className="col-span-12 md:col-span-3">
                                <label htmlFor="sa-suicide-risk-level" className={labelClass}>위험도 (선택)</label>
                                <select
                                    id="sa-suicide-risk-level"
                                    data-testid="sa-suicide-risk-level"
                                    name="suicideRiskLevel"
                                    value={formData.suicideRiskLevel || '미평가'}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    {SUICIDE_RISK_LEVEL_OPTIONS.map(o => (
                                        <option key={o} value={o}>{o === '미평가' ? '미평가 (기본)' : o}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="col-span-12 md:col-span-3">
                                <label htmlFor="sa-suicide-linkage-path" className={labelClass}>연계 경로 (선택)</label>
                                <select
                                    id="sa-suicide-linkage-path"
                                    data-testid="sa-suicide-linkage-path"
                                    name="suicideLinkagePath"
                                    value={formData.suicideLinkagePath || '미지정'}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    {SUICIDE_LINKAGE_PATH_OPTIONS.map(o => (
                                        <option key={o} value={o}>{o === '미지정' ? '미지정 (기본)' : o}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="col-span-12 md:col-span-6">
                                <label className={labelClass}>비고 (파기사유 기타 내용 등)</label>
                                {isDestroyedMasked ? (
                                    <div
                                        data-testid="destroyed-remarks-masked"
                                        className="w-full p-4 rounded-2xl border-2 border-slate-200 bg-slate-100/80 text-slate-500 text-xs font-bold"
                                    >
                                        개인정보파기 상태로 비고는 표시되지 않습니다.
                                    </div>
                                ) : (
                                    <input
                                        type="text"
                                        name="remarks"
                                        value={formData.remarks || ''}
                                        onChange={handleInputChange}
                                        className={inputClass}
                                        placeholder="예: 정신과 입원, 주소 오류 등"
                                    />
                                )}
                            </div>

                            <div className="hidden">
                                <input type="date" name="receiptDate" value={formData.receiptDate || ''} readOnly />
                                <input type="text" name="uid" value={formData.uid || ''} readOnly />
                                <select name="requestAgency" value={formData.requestAgency} onChange={() => { }}></select>
                                <select name="assignee" value={formData.assignee} onChange={() => { }}></select>
                            </div>

                            <div className={sectionHeaderClass}>
                                <span className={`${sectionTitleClass} bg-amber-500 text-white border-amber-700`}><SquarePenIcon className="inline-block w-[1em] h-[1em] mr-2" /> 상담/개입내역 기록</span>
                                <div className="h-0.5 flex-1 bg-gradient-to-r from-amber-100 to-transparent rounded-full"></div>
                            </div>

                            <div className="col-span-12 md:col-span-12 flex flex-col h-full pt-2">
                                {isDestroyedMasked ? (
                                    <div
                                        data-testid="destroyed-notes-masked"
                                        className="p-4 rounded-2xl border-2 border-slate-200 bg-slate-100/80 text-slate-600 text-xs font-bold"
                                    >
                                        개인정보파기 상태이므로 상담/개입내역은 표시되지 않습니다.
                                    </div>
                                ) : (
                                    <>
                                        <label className="flex items-center justify-between text-[11px] font-black text-slate-400 mb-3 uppercase pl-1">
                                            <span><HistoryIcon className="inline-block w-[1em] h-[1em] mr-1 opacity-50" /> 과거 기록 아카이브</span>
                                            <span className="font-bold">기록 담당: {currentUser.name}</span>
                                        </label>

                                        <div className="flex-grow flex flex-col gap-3">
                                            {(formData.notes && formData.notes.length > 0) && (
                                                <div className="bg-amber-50 rounded-xl p-3 border border-amber-100 max-h-[120px] overflow-y-auto custom-scrollbar">
                                                    <ul className="space-y-2">
                                                        {formData.notes.map((note) => (
                                                            <li key={note.id} className="text-sm bg-white p-2.5 rounded-lg border border-amber-200/50 shadow-sm relative group">
                                                                <div className="flex justify-between items-center mb-1">
                                                                    <div className="text-xs font-bold text-amber-600/80">{note.author} <span className="text-slate-400 font-normal ml-1">{note.createdAt}</span></div>
                                                                    {editingNoteId !== note.id && (
                                                                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                                                            <button type="button" onClick={() => handleEditStart(note)} className="text-slate-400 hover:text-blue-500"><PenIcon className="inline-block w-[1em] h-[1em] text-[10px]" /></button>
                                                                            <button type="button" onClick={() => handleDeleteNote(note.id)} className="text-slate-400 hover:text-red-500"><Trash2Icon className="inline-block w-[1em] h-[1em] text-[10px]" /></button>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                                {editingNoteId === note.id ? (
                                                                    <div className="space-y-2">
                                                                        <textarea value={editedNoteContent} onChange={(e) => setEditedNoteContent(e.target.value)} className="w-full p-2 text-sm border border-blue-300 rounded" rows={2} />
                                                                        <div className="flex justify-end gap-1"><button type="button" onClick={handleEditCancel} className="text-xs bg-slate-200 px-2 py-1 rounded">취소</button><button type="button" onClick={handleEditSave} className="text-xs bg-blue-500 text-white px-2 py-1 rounded">저장</button></div>
                                                                    </div>
                                                                ) : (
                                                                    <p className="text-slate-700 whitespace-pre-line text-xs">{note.content}</p>
                                                                )}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </div>
                                            )}

                                            <textarea
                                                value={currentNote}
                                                onChange={(e) => setCurrentNote(e.target.value)}
                                                className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all flex-grow min-h-[140px] resize-none border-slate-300 focus:border-indigo-500"
                                                placeholder="상담/개입 내용을 입력하세요..."
                                            />
                                        </div>
                                    </>
                                )}
                            </div>

                        </div>

                        <div className="col-span-12 mt-6">
                            <div className={`${sectionHeaderClass} bg-slate-50/50 p-4 rounded-2xl border border-slate-100`}>
                                <div className="flex items-center gap-3">
                                    <span className={`${sectionTitleClass} bg-indigo-600 text-white border-indigo-800`}>
                                        <PaperclipIcon className="inline-block w-[1em] h-[1em] mr-2" /> 첨부파일 일람
                                    </span>
                                    {formData.attachments && formData.attachments.length > 0 ? (
                                        <div className="flex flex-wrap gap-2 ml-4">
                                            {formData.attachments.map(att => (
                                                <span key={att.id} className="px-2 py-1 bg-white border border-slate-200 rounded-lg text-[10px] font-bold text-slate-500 shadow-sm flex items-center gap-1">
                                                    <FileIcon className="inline-block w-[1em] h-[1em] text-indigo-400" />
                                                    {att.name}
                                                </span>
                                            ))}
                                        </div>
                                    ) : (
                                        <span className="text-xs text-slate-300 font-medium italic pl-4">첨부된 파일이 없습니다.</span>
                                    )}
                                </div>
                            </div>
                        </div>

                    </form>

                    {isAttachmentModalOpen && (
                        <DocumentAttachmentModal
                            isOpen={isAttachmentModalOpen}
                            onClose={() => setIsAttachmentModalOpen(false)}
                            referralId={formData.uid || 'new-sa'}
                            currentUser={currentUser}
                            onUpdateAttachments={(updated) => handleUpdateAttachments(formData.uid || 'new-sa', updated)}
                            initialAttachments={formData.attachments || []}
                             initialNotes={isDestroyedMasked ? [] : (formData.notes || [])}
                            onUpdateNotes={(updated) => setFormData(prev => ({ ...prev, notes: updated }))}
                            folderType="suicideAttempter"
                            referralName={isDestroyedMasked ? resolveSuicideDisplayCode(formData) : formData.name}
                        />
                    )}
                </div>
            </div>
        </>
    );
};

export default SuicideAttempterFormModal;
