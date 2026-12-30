import { setUnsavedChanges } from '../../utils/unsavedChanges';
import { AlertCircleIcon } from 'lucide-react';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Referral, User, Attachment, Note, ReferralNote, Team } from '../../types';
import {
    GENDER_OPTIONS,
    DIAGNOSIS_OPTIONS,
    CRI_LEVELS,
    INTERVENTION_GUIDE_TEXT,
    ACTION_RESULT_OPTIONS,
    SUICIDE_CATEGORY_OPTIONS,
    SUICIDE_RISK_LEVEL_OPTIONS,
    SUICIDE_LINKAGE_PATH_OPTIONS,
} from '../../constants';

const CUSTOM_DIAGNOSIS = '__custom__';
import { getOrgConfig, getTeams, getRegions, getReferralPaths, getSubTeamsFor } from '../../services/orgConfig';
import {
    X, Check, Save, Share2, Printer, AlertCircle, FileText, Download, Trash2,
    MessageSquare, Clock, User as UserIcon, Phone, MapPin, Building2, Calendar,
    MoreHorizontal, ChevronDown, ChevronRight, Edit2, History, Paperclip,
    Sparkles, Eye, Loader2, Plus, Search, Star, CheckCircle2, PhoneCall,
    Filter, LayoutGrid, List, FileUp, Pencil, ArrowRightCircle, RotateCcw,
    Monitor, UserCheck, ChevronLeft
} from 'lucide-react';
import html2canvas from 'html2canvas';
import ToggleSwitch from '../common/ToggleSwitch';
import FilePreviewModal from '../common/FilePreviewModal';
import { apiClient } from '../../services/apiClient';
import { todayKST } from '../../utils/date';
import { filterStaffByTeam, formatStaffOptionLabel, matchConfiguredTeam, resolveAssigneeForTeam } from '../../utils/teamStaffFilter';
import { isAllowedPreviewUrl, safeDecodeURIComponent } from '../../utils/previewUrlGuard';
import { findSuspectedDuplicateMatches, getReferralKey, isPlaceholderRefNo, normalizeAge } from '../../utils/clientIdentity';
import { normalizeReferralPath, toKstDateString } from '../../shared/referralDomain';
import { shouldShowReferralSuicideFields } from '../../utils/suicideStats';
import MhisFillButton from '../mhis/MhisFillButton';

declare var _: any;

interface ReferralEditorProps {
    referralData?: Referral | null;
    currentUser: User;
    onSubmit: (referral: any, originalRefNo?: string, saveOptions?: { autoSave?: boolean }) => Promise<any> | void;
    onDelete?: (refNo: string) => void;
    onCancel?: () => void;
    users: User[];
    showToast: (message: string) => void;
    isEditing: boolean;
    // Optional props for layout control
    hideCancelButton?: boolean;
    mode?: 'modal' | 'workspace';
    onPreviewRequest?: (file: Attachment) => void;
    onOpenMhisTransfer?: (referral: Referral) => void;
    onOpenOcroOrganizer?: (referral: Referral) => void;
    existingReferrals?: Referral[];
    siblingReferrals?: Referral[];
    onSelectReferral?: (referral: Referral) => void;
}

const INTERVENTION_TEMPLATE = `자살시도력:
정신과 약물복용 및 치료여부:
음주여부 / 식사 및 수면:
진단명:
약물:
외래병원:
보호요인 / 지지체계:
주호소 및 개입내용:
현상황:`;

const ReferralEditor: React.FC<ReferralEditorProps> = ({
    referralData,
    currentUser,
    onSubmit,
    onDelete,
    onCancel,
    users,
    showToast,
    isEditing,
    hideCancelButton = false,
    mode = 'modal',
    onPreviewRequest,
    onOpenMhisTransfer,
    onOpenOcroOrganizer,
    existingReferrals,
    siblingReferrals,
    onSelectReferral
}) => {
    // 폼 전체 데이터를 관리하는 상태
    const [formData, setFormData] = useState<Partial<Referral>>({});
    const [diagnosisTypedByHand, setDiagnosisTypedByHand] = useState(false);
    const diagnosisRecordKey = formData.referralId || formData.clientId || '';
    useEffect(() => setDiagnosisTypedByHand(false), [diagnosisRecordKey]);
    const isCustomDiagnosis = diagnosisTypedByHand || (!!formData.diagnosisName && !DIAGNOSIS_OPTIONS.includes(formData.diagnosisName));
    const [previewFile, setPreviewFile] = useState<Attachment | null>(null);
    const [error, setError] = useState('');
    const [currentNote, setCurrentNote] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const suspectedDuplicateMatches = useMemo(() => {
        if (isEditing || !existingReferrals?.length) return [];
        return findSuspectedDuplicateMatches(formData, existingReferrals);
    }, [isEditing, existingReferrals, formData]);

    const summaryRef = useRef<HTMLDivElement>(null);
    const [isGeneratingImage, setIsGeneratingImage] = useState(false);

    // [NEW] Editing State
    const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
    const [editedNoteContent, setEditedNoteContent] = useState('');
    const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

    // Debounced Auto-Save
    const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null);
    // In-flight save guard to prevent concurrent race conditions between auto-save & manual save
    const isSavingRef = useRef<boolean>(false);

    // Ref to track the last referralData we initialized from (prevents re-init on every render)
    const lastInitializedRef = useRef<string | null>(null);
    const keepDraftOnReloadRef = useRef(false);
    const [reloadToken, setReloadToken] = useState(0);

    const latestFormDataRef = useRef<Partial<Referral>>({});
    const lastSyncedNotesJsonRef = useRef<string>('[]');
    useEffect(() => {
        latestFormDataRef.current = formData;
    }, [formData]);

    const currentInitId =
        referralData?.refNo ||
        (referralData as any)?.sourceSaUid ||
        (referralData as any)?.externalIdx ||
        (referralData as any)?.id ||
        (referralData ? 'external_prefill' : 'new_blank');

    useEffect(() => {
        const initId = currentInitId;
        if (lastInitializedRef.current === initId) {
            if (
                referralData &&
                ((referralData.version !== undefined && referralData.version !== formData.version) ||
                    referralData.mhisTransferStatus !== formData.mhisTransferStatus ||
                    referralData.counselingTime !== formData.counselingTime ||
                    referralData.counselingDurationMinutes !== formData.counselingDurationMinutes ||
                    referralData.mhisActiveQueueId !== formData.mhisActiveQueueId)
            ) {
                const incomingNotes = referralData.notes;
                setFormData(prev => {
                    const localNotesJson = JSON.stringify(prev.notes || []);
                    const hasLocalUnsavedNotes = localNotesJson !== lastSyncedNotesJsonRef.current;
                    const nextNotes = (!hasLocalUnsavedNotes && Array.isArray(incomingNotes)) ? incomingNotes : prev.notes;
                    if (!hasLocalUnsavedNotes && Array.isArray(incomingNotes)) {
                        lastSyncedNotesJsonRef.current = JSON.stringify(incomingNotes);
                    }
                    return {
                        ...prev,
                        version: referralData.version ?? prev.version,
                        notes: nextNotes,
                        updatedAt: referralData.updatedAt ?? prev.updatedAt,
                        counselingTime: referralData.counselingTime,
                        counselingDurationMinutes: referralData.counselingDurationMinutes,
                        mhisTransferStatus: referralData.mhisTransferStatus,
                        mhisLastFailureReason: referralData.mhisLastFailureReason,
                        mhisDedupeHash: referralData.mhisDedupeHash,
                        mhisActiveQueueId: referralData.mhisActiveQueueId,
                    };
                });
                const currentLatestNotesJson = JSON.stringify(latestFormDataRef.current.notes || []);
                const hasLatestUnsavedNotes = currentLatestNotesJson !== lastSyncedNotesJsonRef.current;
                latestFormDataRef.current = {
                    ...latestFormDataRef.current,
                    version: referralData.version ?? latestFormDataRef.current.version,
                    notes: (!hasLatestUnsavedNotes && Array.isArray(incomingNotes)) ? incomingNotes : latestFormDataRef.current.notes,
                    updatedAt: referralData.updatedAt ?? latestFormDataRef.current.updatedAt,
                    counselingTime: referralData.counselingTime,
                    counselingDurationMinutes: referralData.counselingDurationMinutes,
                    mhisTransferStatus: referralData.mhisTransferStatus,
                    mhisLastFailureReason: referralData.mhisLastFailureReason,
                    mhisDedupeHash: referralData.mhisDedupeHash,
                    mhisActiveQueueId: referralData.mhisActiveQueueId,
                };
            }
            return;
        }
        lastInitializedRef.current = initId;

        setError('');
        if (keepDraftOnReloadRef.current) keepDraftOnReloadRef.current = false;
        else setCurrentNote('');

        if (referralData) {
            // Auto-detect region from address
            let detectedRegion = referralData.region;
            const _regions = getRegions();
            if (referralData.address && (!detectedRegion || detectedRegion === _regions[_regions.length - 1] || detectedRegion === _regions[0])) {
                const found = _regions.find(r => r !== '기타' && referralData.address?.includes(r));
                if (found) detectedRegion = found;
            }

            // Consolidate available external fields into a summary block (missing fields remain blank, no fabricated text)
            const summaryParts = [
                `[${referralData.source === 'mail' ? '메일' : '홈페이지'} 의뢰 상세 정보]`,
                referralData.externalIdx ? `등록번호: ${referralData.externalIdx}` : '',
                referralData.problem ? `주문제: ${referralData.problem}` : '',
                referralData.medicalInsurance ? `의료보장: ${referralData.medicalInsurance}` : '',
                referralData.disabilityStatus ? `장애등록여부: ${referralData.disabilityStatus}` : '',
                referralData.guardianPresence ? `보호자유무: ${referralData.guardianPresence}` : '',
                referralData.guardianName ? `보호자: ${referralData.guardianName}${referralData.guardianRelation ? ` (${referralData.guardianRelation})` : ''}${referralData.guardianPhone ? ` / ${referralData.guardianPhone}` : ''}` : '',
                referralData.guardianNotes ? `보호자 비고: ${referralData.guardianNotes}` : '',
                referralData.consentToReferral ? `의뢰동의여부: ${referralData.consentToReferral}${referralData.consentNotes ? ` (${referralData.consentNotes})` : ''}` : '',
                (referralData.agency || referralData.requesterName || referralData.requesterPhone) ? `\n[의뢰인 정보]` : '',
                referralData.agency ? `의뢰처: ${referralData.agency}` : '',
                referralData.requesterName ? `의뢰인: ${referralData.requesterName}${referralData.requesterPhone ? ` (${referralData.requesterPhone})` : ''}` : '',
                referralData.requesterFax ? `팩스: ${referralData.requesterFax}` : '',
                referralData.requesterEmail ? `이메일: ${referralData.requesterEmail}` : '',
                referralData.reason ? `\n[의뢰이유]\n${referralData.reason}` : ''
            ].filter(Boolean).join('\n');

            const isExternalSource = !!(
                referralData.externalIdx ||
                referralData.source === 'website' ||
                referralData.source === 'homepage' ||
                referralData.source === 'web' ||
                referralData.source === 'mail'
            );
            const isMarkedNew = !!(referralData.externalIdx || referralData.isWebsiteReferral);
            const initialNotes: ReferralNote[] = (referralData.reason || isExternalSource) && summaryParts ? [{
                id: `note_${Date.now()}`,
                content: summaryParts,
                createdAt: new Date().toISOString(),
                author: currentUser?.name || '시스템'
            }] : [];

            const validGender = (referralData.gender === '남성' || referralData.gender === '여성' || referralData.gender === '기타') ? referralData.gender : '';
            const normalizedAge = normalizeAge(referralData.age);
            const validAge = normalizedAge !== null ? normalizedAge : '';

            const configuredTeams = getTeams();
            const defaultTeam = (matchConfiguredTeam(currentUser?.team, configuredTeams) || configuredTeams[0]) as Team;
            const availablePaths = getReferralPaths();
            const defaultReferralPath = availablePaths.includes('기타') ? '기타' : (availablePaths[0] || '기타');
            const normalizedIncomingPath =
                normalizeReferralPath(referralData.referralPath, { allowWebsiteLabel: true }) ||
                (typeof referralData.referralPath === 'string' && referralData.referralPath.trim() ? referralData.referralPath.trim() : '');
            const resolvedReferralPath = normalizedIncomingPath || defaultReferralPath;
            const resolvedRequestDate =
                (typeof referralData.requestDate === 'string' && referralData.requestDate.trim())
                    ? referralData.requestDate.trim()
                    : (toKstDateString(referralData.externalReceivedAt) || todayKST());

            const resolvedInitialNotes = (referralData.notes && referralData.notes.length > 0) ? referralData.notes : initialNotes;
            lastSyncedNotesJsonRef.current = JSON.stringify(resolvedInitialNotes || []);
            setFormData({
                diagnosisProtectionRequest: false,
                writtenRequest: false,
                phoneRequest: false,
                policeIntervention: false,
                reply: false,
                isWebsiteReferral: isMarkedNew,
                attachments: [],
                ...referralData,
                requestDate: resolvedRequestDate,
                referralPath: resolvedReferralPath,
                team: (matchConfiguredTeam(referralData.team, configuredTeams) || referralData.team || defaultTeam) as Team,
                closureStatus: referralData.closureStatus || '미종결',
                criLevel: referralData.criLevel || 'c',
                gender: validGender as any,
                age: validAge as any,
                notes: resolvedInitialNotes,
                requestAgency: referralData.requestAgency || referralData.agency || '',
                requesterName: referralData.requesterName || (referralData as any).requestorName || '',
                requestorName: referralData.requesterName || (referralData as any).requestorName || '',
                region: detectedRegion || referralData.region || getRegions()[0] || ''
            });

            setPreviewFile(null);

            const hasExistingSummary = referralData.attachments?.some((a: any) => a.name && a.name.startsWith('[홈페이지의뢰요약]'));
            if (referralData.externalIdx && referralData.source !== 'mail' && !hasExistingSummary && (!isEditing || !referralData.refNo)) {
                setTimeout(() => setIsGeneratingImage(true), 1000);
            }
        } else if (!isEditing) {
            lastSyncedNotesJsonRef.current = '[]';
            const configuredTeams = getTeams();
            const defaultTeam = (matchConfiguredTeam(currentUser?.team, configuredTeams) || configuredTeams[0]) as Team;
            const availablePaths = getReferralPaths();
            const defaultReferralPath = availablePaths.includes('기타') ? '기타' : (availablePaths[0] || '기타');
            setFormData({
                requestDate: todayKST(),
                referralPath: defaultReferralPath,
                team: defaultTeam,
                region: getRegions()[0] || '',
                closureStatus: '미종결',
                diagnosisProtectionRequest: false,
                writtenRequest: false,
                phoneRequest: false,
                policeIntervention: false,
                reply: false,
                criLevel: 'c',
                attachments: [],
                notes: []
            });
        }
    }, [isEditing, referralData, currentUser, reloadToken]);

    // [NEW] Effect to capture the hidden summary div and convert to PNG
    useEffect(() => {
        if (isGeneratingImage && summaryRef.current) {
            const capture = async () => {
                try {
                    const canvas = await html2canvas(summaryRef.current!, {
                        backgroundColor: '#ffffff',
                        scale: 2, // High quality
                        logging: false,
                        useCORS: true
                    });

                    const base64 = canvas.toDataURL('image/png');
                    const fileName = `[홈페이지의뢰요약]_${formData.name || '미상'}.png`;

                    const newAttachment: Attachment = {
                        id: `summary_img_${Date.now()}`,
                        name: fileName,
                        type: 'image/png',
                        size: Math.round(base64.length * 0.75),
                        content: base64, // Keep in memory for preview
                        uploadedAt: new Date().toISOString(),
                        url: '#'
                    };

                    setFormData(prev => {
                        // Prevent duplicates if it was already generated
                        const exists = prev.attachments?.some(a => a.name && a.name.startsWith('[홈페이지의뢰요약]'));
                        if (exists) return prev;

                        return {
                            ...prev,
                            attachments: [...(prev.attachments || []), newAttachment]
                        };
                    });

                    console.log("PNG Summary generated successfully");
                } catch (err) {
                    console.error("Failed to generate PNG summary", err);
                } finally {
                    setIsGeneratingImage(false);
                }
            };
            capture();
        }
    }, [isGeneratingImage]);

    const performSave = async (dataToSave: Partial<Referral> = latestFormDataRef.current) => {
        if (!isEditing || !dataToSave.refNo) return;

        // Clear timer if exists
        if (autoSaveTimerRef.current) {
            clearTimeout(autoSaveTimerRef.current);
            autoSaveTimerRef.current = null;
        }

        // B3: 성명 필수 검증 (빈 값이면 저장 차단 + 알림)
        if (!dataToSave.name || !dataToSave.name.trim()) {
            setSaveStatus('error');
            if (showToast) showToast('성명을 입력해야 저장됩니다');
            return;
        }

        if (isSavingRef.current) {
            // 이미 저장 진행 중이면 잠시 후 재시도
            autoSaveTimerRef.current = setTimeout(() => performSave(latestFormDataRef.current), 500);
            return;
        }

        isSavingRef.current = true;
        setSaveStatus('saving');
        try {
            const sentNotesJson = JSON.stringify(dataToSave.notes || []);
            const saved = await onSubmit(dataToSave, dataToSave.refNo, { autoSave: true });

            if (saved && saved.version !== undefined) {
                const serverNotes = saved.notes || dataToSave.notes || [];
                lastSyncedNotesJsonRef.current = JSON.stringify(serverNotes);
                setFormData(prev => {
                    const prevNotesJson = JSON.stringify(prev.notes || []);
                    const nextNotes = prevNotesJson === sentNotesJson ? (saved.notes || prev.notes) : prev.notes;
                    return {
                        ...prev,
                        version: saved.version,
                        notes: nextNotes,
                        updatedAt: saved.updatedAt
                    };
                });
                const latestNotesJson = JSON.stringify(latestFormDataRef.current.notes || []);
                latestFormDataRef.current = {
                    ...latestFormDataRef.current,
                    version: saved.version,
                    notes: latestNotesJson === sentNotesJson ? (saved.notes || latestFormDataRef.current.notes) : latestFormDataRef.current.notes,
                    updatedAt: saved.updatedAt
                };
            }

            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2500);
            return saved;
        } catch (err: any) {
            console.error("Auto-save failed", err);
            setSaveStatus('error');
            if (err?.code === 'VERSION_CONFLICT_UNRESOLVED') {
                lastInitializedRef.current = null;
                keepDraftOnReloadRef.current = true;
                setReloadToken(t => t + 1);
                setSaveStatus('idle');
            }
        } finally {
            isSavingRef.current = false;
        }
    };

    const triggerAutoSave = (dataToSave: Partial<Referral>, immediate: boolean = false) => {
        // Only autosave existing records, not new ones
        if (!isEditing || !dataToSave.refNo) return;

        if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);

        // B3: 성명 필수 검증 (빈 값이면 저장 차단 + 알림)
        if (!dataToSave.name || !dataToSave.name.trim()) {
            setSaveStatus('error');
            if (showToast) showToast('성명을 입력해야 저장됩니다');
            return;
        }

        if (immediate) {
            performSave(dataToSave);
        } else {
            setSaveStatus('saving');
            // 변경사항 입력이 멈춘 후 1초(1000ms) 뒤에 서버 동기화를 수행합니다.
            autoSaveTimerRef.current = setTimeout(() => performSave(dataToSave), 1000);
        }
    };

    // [NEW] Cleanup effect to ensure pending saves are completed
    useEffect(() => {
        return () => {
            if (autoSaveTimerRef.current) {
                console.log("[ReferralEditor] Unmount: Triggering pending auto-save");
                performSave(latestFormDataRef.current);
            }
        };
    }, []);

    const handleCancelWithSave = async () => {
        if (autoSaveTimerRef.current) {
            showToast('변경사항 저장 중...');
            await performSave(latestFormDataRef.current);
        }
        if (onCancel) onCancel();
    };

    const staffList = users.map(u => ({
        id: u.id,
        name: u.name,
        team: u.team,
        assignedBusinesses: u.assignedBusinesses,
    }));
    const configuredTeams = getTeams();
    const orgConfig = getOrgConfig();
    const matchedFormTeam = matchConfiguredTeam(formData.team, configuredTeams);
    const effectiveTeam = matchedFormTeam || configuredTeams[0] || formData.team || '';
    const filteredStaffList = filterStaffByTeam(staffList, effectiveTeam, configuredTeams);
    const suicideVisibilityGrouping = useMemo(
        () => ({
            teams: orgConfig.teams,
            subTeamParent: orgConfig.subTeamParent,
            subTeamReports: orgConfig.subTeamReports,
        }),
        [orgConfig],
    );
    const isFormSynced = lastInitializedRef.current === currentInitId;
    const defaultTeamForVisibility = matchConfiguredTeam(currentUser?.team, configuredTeams) || configuredTeams[0] || '';
    const suicideVisibilityCandidate = isFormSynced
        ? {
              ...formData,
              team: formData.team || effectiveTeam,
          }
        : referralData
            ? {
                  ...referralData,
                  team: matchConfiguredTeam(referralData.team, configuredTeams) || referralData.team || defaultTeamForVisibility,
              }
            : {
                  team: defaultTeamForVisibility,
              };
    const showSuicideFields = shouldShowReferralSuicideFields(
        suicideVisibilityCandidate,
        suicideVisibilityGrouping,
    );

    // Official Document Attachment Handlers
    const officialDocInputRef = useRef<HTMLInputElement>(null);

    const handleOfficialDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        showToast('의뢰공문 업로드 중...');

        let folder = formData.clientId;
        if (!folder) {
            folder = `C-${Date.now()}`;
        }

        try {
            const reader = new FileReader();
            const uploadedFile = await new Promise<Attachment>((resolve, reject) => {
                reader.onload = async (event) => {
                    try {
                        const base64 = (event.target?.result as string).split(',')[1];
                        const result = await apiClient.uploadFile({
                            base64: base64,
                            filename: file.name,
                            mimeType: file.type,
                            folderType: folder
                        });

                        if (result && result.status === 'success') {
                            resolve({
                                id: result.fileId,
                                name: result.filename,
                                type: file.type,
                                size: file.size,
                                url: result.fileUrl,
                                uploadedAt: new Date().toISOString()
                            });
                        } else {
                            reject(new Error(result?.message || result?.error || '업로드 실패'));
                        }
                    } catch (err) {
                        reject(err);
                    }
                };
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });

            setFormData(prev => {
                const updated = {
                    ...prev,
                    clientId: prev.clientId || folder,
                    officialDoc: uploadedFile
                };
                setPreviewFile(uploadedFile); // 신규 첨부 시에만 팝업 노출
                triggerAutoSave(updated);
                return updated;
            });
            showToast('의뢰공문 첨부 완료');
        } catch (error) {
            console.error('Official doc upload error:', error);
            showToast('의뢰공문 첨부에 실패했습니다.');
        }

        if (officialDocInputRef.current) {
            officialDocInputRef.current.value = '';
        }
    };

    const handleOfficialDocDelete = async () => {
        if (!formData.officialDoc) return;
        if (!confirm('의뢰공문을 삭제하시겠습니까?')) return;

        try {
            const file = formData.officialDoc;
            let folder = formData.refNo?.replace(/[^a-z0-9-]/gi, '_') || 'unsorted';
            let fileId = file.id;

            if (file.url && file.url.startsWith('/attachments/')) {
                const parts = file.url.split('/');
                if (parts.length >= 4) {
                    folder = safeDecodeURIComponent(parts[2]);
                    fileId = safeDecodeURIComponent(parts[3].split('?')[0]);
                }
            }

            if (!file.id.startsWith('local_')) {
                await apiClient.deleteFile(folder, fileId);
            }

            setFormData(prev => {
                const updated = { ...prev };
                delete updated.officialDoc;
                triggerAutoSave(updated);
                return updated;
            });

            if (previewFile?.id === file.id) {
                setPreviewFile(null);
            }
            showToast('의뢰공문 삭제 완료');
        } catch (error) {
            console.error('Delete official doc error:', error);
            alert('의뢰공문 삭제 중 오류가 발생했습니다.');
        }
    };


    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target;

        setFormData(prev => {
            const updated = { ...prev, [name]: value };

            if (name === 'referralPath' && (value === '가족' || value === '본인')) {
                updated.requestAgency = value;
            }

            if (name === 'team') {
                if (getSubTeamsFor(value).length === 0) {
                    updated.subTeam = '';
                }
                updated.assignee = resolveAssigneeForTeam(prev.assignee, value, staffList, configuredTeams);
            }

            if (isEditing) {
                triggerAutoSave(updated);
            }
            return updated;
        });
    };

    // 토글 스위치 값 변경 핸들러
    const handleToggleChange = (name: keyof Referral, checked: boolean) => {
        setFormData(prev => {
            const updated = { ...prev, [name]: checked };
            if (isEditing) {
                triggerAutoSave(updated);
            }
            return updated;
        });
    };

    // 폼 제출 핸들러
    const handleSubmit = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        if (isSubmitting) return;

        const requiredFields = [
            { key: 'name', label: '대상자 성명' },
            { key: 'phone', label: '연락처' },
            { key: 'gender', label: '성별' },
            { key: 'region', label: '거주 지역' },
            { key: 'diagnosisName', label: '주 진단명' },
            { key: 'requestAgency', label: '의뢰 기관' },
            { key: 'team', label: '담당팀' },
            { key: 'actionResult', label: '조치 결과' },
            { key: 'closureStatus', label: '종결 상태' },
            { key: 'requestDate', label: '의뢰 접수일' },
            { key: 'assignee', label: '담당자' },
            { key: 'criLevel', label: 'CRI (위험도)' },
        ];

        for (const field of requiredFields) {
            const value = formData[field.key as keyof Referral];
            if (typeof value === 'string' && !value.trim()) {
                setError(`${field.label} 은(는) 필수 항목입니다.`);
                return;
            }
            if (value === null || value === undefined || value === '') {
                setError(`${field.label} 은(는) 필수 항목입니다.`);
                return;
            }
        }

        if (!isEditing && suspectedDuplicateMatches.length > 0) {
            const summary = suspectedDuplicateMatches
                .map(match => `${match.name || '-'} · 의뢰일 ${match.requestDate || '-'} · 담당자 ${match.assignee || '미지정'}`)
                .join('\n');
            if (!window.confirm(`이미 등록된 분이 있어요.\n${summary}\n\n그래도 등록을 진행하시겠습니까?`)) {
                return;
            }
        }

        setError('');
        setIsSubmitting(true);

        try {
            // 진행 중인 디바운스 자동저장 타이머 즉시 취소
            if (autoSaveTimerRef.current) {
                clearTimeout(autoSaveTimerRef.current);
                autoSaveTimerRef.current = null;
            }

            const submissionData: Partial<Referral> = { ...formData };
            if (submissionData.referralStatus === 'PENDING_STAFF_REVIEW') {
                submissionData.referralStatus = 'REGISTERED';
            }
            if (currentNote.trim()) {
                const timestamp = new Date().toLocaleString('ko-KR');
                const newNote: ReferralNote = {
                    id: `note_${Date.now()}`,
                    content: currentNote,
                    createdAt: timestamp,
                    author: currentUser.name,
                };
                submissionData.notes = [newNote, ...(submissionData.notes || [])];
                submissionData.latestNote = currentNote;
                submissionData.latestNoteDate = timestamp;
            }

            const originalRefNo = isEditing && referralData && referralData.refNo !== submissionData.refNo
                ? referralData.refNo
                : undefined;

            isSavingRef.current = true;
            const saved = await onSubmit(submissionData, originalRefNo);

            // [CRITICAL] 수동 저장 성공 후에도 최신 version 및 갱신 상태 즉시 반영
            if (saved && saved.version !== undefined) {
                setFormData(prev => ({
                    ...prev,
                    ...submissionData,
                    version: saved.version,
                    notes: saved.notes || submissionData.notes,
                    updatedAt: saved.updatedAt
                }));
                latestFormDataRef.current = {
                    ...latestFormDataRef.current,
                    ...submissionData,
                    version: saved.version,
                    notes: saved.notes || submissionData.notes,
                    updatedAt: saved.updatedAt
                };
            }

            setCurrentNote(''); // Clear note after manual save
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2500);

        } catch (err: any) {
            console.error('Submit error in editor:', err);
            setSaveStatus('error');
            setError(err?.message || '저장 중 오류가 발생했습니다. 다시 시도해주세요.');
        } finally {
            isSavingRef.current = false;
            setIsSubmitting(false);
        }
    };

    const handleDelete = () => {
        if (!confirm('정말 이 의뢰 기록을 삭제하시겠습니까?')) return;
        if (onDelete && formData.refNo) {
            onDelete(formData.refNo);
        }
    }

    const handleDeleteAttachment = async (file: Attachment) => {
        if (!confirm(`'${file.name}' 파일을 삭제하시겠습니까?`)) return;

        try {
            // 1. If it's a server file (has 'nas_' prefix or proper structure), call API
            // Note: server.js expects folder/fileId. Folder is usually referralId (refNo) or 'unsorted'
            // But we might need to parse it from the URL if we lost track.
            // URL format: /attachments/{folder}/{filename}
            // Or we use referralData.refNo if available.

            // Try to extract folder from URL if possible, otherwise guess.
            let folder = referralData?.refNo?.replace(/[^a-z0-9-]/gi, '_') || 'unsorted';
            let fileId = file.id;

            // Heuristic to check if it's a real server file
            if (file.url && file.url.startsWith('/attachments/')) {
                const parts = file.url.split('/');
                if (parts.length >= 4) {
                    folder = safeDecodeURIComponent(parts[2]);
                    fileId = safeDecodeURIComponent(parts[3].split('?')[0]);
                }
            }

            // Only call server if it looks like a server ID (not local_mock)
            if (!file.id.startsWith('local_')) {
                await apiClient.deleteFile(folder, fileId);
            }

            setFormData(prev => {
                const updated = { ...prev, attachments: prev.attachments?.filter(att => att.id !== file.id) };
                if (isEditing) triggerAutoSave(updated, true);
                return updated;
            });

            if (previewFile?.id === file.id) {
                setPreviewFile(null);
            }
            showToast('파일이 삭제되었습니다.');

        } catch (error) {
            console.error('Delete file error:', error);
            alert('파일 삭제 중 오류가 발생했습니다.');
        }
    };

    const handleUpdateAttachments = (updatedAttachments: Attachment[]) => {
        setFormData(prev => ({ ...prev, attachments: updatedAttachments }));
    };

    // Note Editing Handlers
    const handleEditStart = (note: ReferralNote) => {
        setEditingNoteId(note.id);
        setEditedNoteContent(note.content);
    };

    const handleEditCancel = () => {
        setEditingNoteId(null);
        setEditedNoteContent('');
    };

    const handleEditSave = () => {
        if (!editingNoteId) return;

        setFormData(prev => {
            const updatedNotes = prev.notes?.map(note =>
                note.id === editingNoteId
                    ? { ...note, content: editedNoteContent }
                    : note
            );
            const updatedData = { ...prev, notes: updatedNotes };
            if (isEditing) triggerAutoSave(updatedData, true); // Immediate save on note edit
            return updatedData;
        });

        setEditingNoteId(null);
        setEditedNoteContent('');
        showToast('내용이 수정 및 자동 저장되었습니다.');
    };

    const handleDeleteNote = (noteId: string) => {
        if (!confirm('정말 이 상담 내용을 삭제하시겠습니까?')) return;

        setFormData(prev => {
            const updatedData = {
                ...prev,
                notes: prev.notes?.filter(n => n.id !== noteId)
            };
            if (isEditing) triggerAutoSave(updatedData, true); // Immediate save on note delete
            return updatedData;
        });
    };

    useEffect(() => {
        const reason = currentNote.trim()
            ? '작성 중인 상담 기록이 아직 추가되지 않았습니다.'
            : saveStatus === 'error' ? '마지막 변경 내용이 저장되지 않았습니다.' : null;
        setUnsavedChanges(reason);
    }, [currentNote, saveStatus]);

    useEffect(() => () => setUnsavedChanges(null), []);

    const handleAddNewNote = async () => {
        if (!currentNote.trim()) {
            showToast('기록할 내용을 입력해주세요.');
            return;
        }

        const timestamp = new Date().toLocaleString('ko-KR');
        const newNote: ReferralNote = {
            id: `note_${Date.now()}`,
            content: currentNote,
            createdAt: timestamp,
            author: currentUser.name,
        };

        const updatedData = {
            ...latestFormDataRef.current,
            notes: [newNote, ...(latestFormDataRef.current.notes || [])],
            latestNote: currentNote,
            latestNoteDate: timestamp
        };
        setFormData(updatedData);
        latestFormDataRef.current = updatedData;
        setCurrentNote('');
        if (!isEditing) return;
        const saved = await performSave(updatedData);
        showToast(saved ? '기록이 추가되어 저장되었습니다.' : '기록을 저장하지 못했습니다. 상단의 저장 버튼을 눌러 다시 저장해 주세요.');
    };

    const inputClass = "w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 font-bold focus:ring-2 focus:ring-blue-500/10 focus:bg-white transition-all outline-none text-xs";
    const labelClass = "block text-[10px] font-black text-slate-400 uppercase tracking-tight mb-1 ml-0.5";

    // CRI 등급에 따른 헤더 테마 색상 결정
    const getHeaderTheme = (level?: string) => {
        const lv = (level || 'c').toLowerCase();
        switch (lv) {
            case 'a': return { bg: 'bg-red-50', border: 'border-red-200', divider: 'border-red-200/60', badgeBorder: 'border-red-200/50', text: 'text-red-900', accent: 'bg-red-500', badge: 'bg-red-100 text-red-600' };
            case 'b': return { bg: 'bg-orange-50', border: 'border-orange-200', divider: 'border-orange-200/60', badgeBorder: 'border-orange-200/50', text: 'text-orange-900', accent: 'bg-orange-500', badge: 'bg-orange-100 text-orange-600' };
            case 'c': return { bg: 'bg-amber-50', border: 'border-amber-200', divider: 'border-amber-200/60', badgeBorder: 'border-amber-200/50', text: 'text-amber-900', accent: 'bg-amber-500', badge: 'bg-amber-100 text-amber-600' };
            case 'd':
            case 'e': return { bg: 'bg-emerald-50', border: 'border-emerald-200', divider: 'border-emerald-200/60', badgeBorder: 'border-emerald-200/50', text: 'text-emerald-900', accent: 'bg-emerald-500', badge: 'bg-emerald-100 text-emerald-600' };
            default: return { bg: 'bg-slate-50', border: 'border-slate-200', divider: 'border-slate-200/60', badgeBorder: 'border-slate-200/50', text: 'text-slate-900', accent: 'bg-slate-500', badge: 'bg-slate-100 text-slate-600' };
        }
    };

    const theme = getHeaderTheme(formData.criLevel);

    return (
        <form onSubmit={handleSubmit} className={`relative flex flex-col flex-1 h-full bg-white ${mode === 'workspace' ? '' : 'rounded-[2.5rem] overflow-hidden'}`}>
            {/* Header / Command Bar - Unified for Workspace or Modal */}
            <div className={`relative z-30 ${theme.bg} border-b ${theme.border} shadow-sm flex flex-col px-6 py-4 shrink-0 transition-all duration-500`}>
                <div className={`flex flex-col gap-3 md:flex-row md:items-center md:justify-between mb-3 border-b ${theme.divider} pb-3`}>
                    <div className={`flex items-center gap-3 w-full md:w-auto min-w-0 ${mode === 'modal' ? 'pr-10 md:pr-0' : ''}`}>
                        <div className={`w-1.5 h-5 ${theme.accent} rounded-full shadow-sm shrink-0`}></div>
                        <h2 className="text-xl font-black text-slate-800 leading-tight md:leading-none break-keep">
                            {isEditing ? (formData.name || '대상자 정보') : '신규 의뢰 등록'}
                            {isEditing && (
                                <div className="inline-flex flex-wrap items-center gap-1.5 ml-3 align-middle">
                                    <span className={`px-2 py-0.5 ${theme.badge} text-[10px] font-bold rounded-md shadow-sm border ${theme.badgeBorder}`}>
                                        의뢰번호: {formData.refNo || 'NO ID'}
                                    </span>
                                    {formData.externalIdx && (
                                        <span className="px-2 py-0.5 bg-indigo-50 text-indigo-600 border border-indigo-100 text-[10px] font-black rounded-md shadow-sm">
                                            홈페이지 일련번호: {formData.externalIdx}
                                        </span>
                                    )}
                                    {formData.referralStatus === 'PENDING_STAFF_REVIEW' && (
                                        <span className="px-2 py-0.5 bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black rounded-md shadow-sm">
                                            온라인검진 자동접수 (검토대기)
                                        </span>
                                    )}
                                </div>
                            )}
                        </h2>
                    </div>
                    <div className={`flex flex-wrap items-center justify-end md:items-start gap-2 md:pt-1 md:h-[56px] w-full md:w-auto ${mode === 'modal' ? 'md:pr-12' : ''}`}>
                        <div className="hidden md:flex flex-col items-end justify-center mr-2 h-[38px]">
                            {/* Status moved below manual save button */}
                        </div>

                        {isEditing && onOpenOcroOrganizer && (
                            <button
                                type="button"
                                data-testid="btn-detail-open-ocro"
                                onClick={() => onOpenOcroOrganizer({ ...(referralData || {}), ...(formData as Referral) } as Referral)}
                                className="flex items-center gap-1.5 px-3 py-1.5 h-10 bg-teal-50 border border-teal-200 text-teal-700 hover:bg-teal-100 rounded-xl font-black text-xs transition-all shrink-0 whitespace-nowrap"
                            >
                                <FileText size={14} className="shrink-0" />
                                <span>상담기록 정리</span>
                            </button>
                        )}
                        {isEditing && referralData?.refNo && onOpenMhisTransfer && (
                            <button
                                type="button"
                                disabled
                                title="MHIS 옮기기 기능은 현재 준비 중입니다."
                                className="flex items-center gap-1.5 px-3 py-1.5 h-10 bg-slate-100 border border-slate-200 text-slate-400 rounded-xl font-black text-xs cursor-not-allowed shrink-0 whitespace-nowrap"
                            >
                                <Share2 size={14} className="shrink-0" />
                                <span>MHIS 옮기기</span>
                                <span className="text-[10px] font-bold text-slate-400">(준비 중)</span>
                            </button>
                        )}
                        {isEditing && currentUser?.role === 'admin' && (
                            <button
                                type="button"
                                onClick={handleDelete}
                                className={`flex items-center gap-1.5 px-3 py-1.5 h-9 ${theme.text} hover:bg-white/50 rounded-lg font-black text-xs transition-all shrink-0 whitespace-nowrap`}
                            >
                                <Trash2 size={14} className="shrink-0" />
                                <span>기록 삭제</span>
                            </button>
                        )}
                        {isEditing && (formData.referralId || formData.refNo) && <MhisFillButton referralId={(formData.referralId || formData.refNo) as string} />}
                        {onCancel && (
                            <button
                                type="button"
                                onClick={handleCancelWithSave}
                                className="px-4 py-1.5 h-9 text-slate-500 hover:bg-slate-100/50 rounded-lg font-black text-xs transition-all shrink-0 whitespace-nowrap"
                            >
                                취소
                            </button>
                        )}
                        <div className="relative flex flex-col items-center justify-start md:ml-2 w-[130px] shrink-0">
                            <button
                                type="submit"
                                disabled={isSubmitting}
                                className={`flex items-center justify-center gap-1.5 px-3 h-10 ${isSubmitting ? 'bg-blue-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700 active:scale-95'} text-white rounded-xl shadow-xl shadow-blue-200 transition-all w-full shrink-0 relative z-10`}
                            >
                                {isSubmitting ? (
                                    <Loader2 size={16} className="animate-spin shrink-0" />
                                ) : (
                                    <Check size={16} className="shrink-0" />
                                )}
                                <span className="font-black text-sm whitespace-nowrap">
                                    {isSubmitting ? '저장 중...' : (isEditing ? '수동 저장' : '등록')}
                                </span>
                            </button>
                            {isEditing && (
                                <div className="absolute top-full left-0 right-0 flex items-center justify-center text-[11px] font-black tracking-tight w-full whitespace-nowrap mt-1.5 opacity-90 z-20">
                                    {saveStatus === 'idle' && <span className="text-slate-400 flex items-center gap-1"><Check size={10} strokeWidth={3} /> 자동저장 준비됨</span>}
                                    {saveStatus === 'saving' && <span className="text-indigo-600 flex items-center gap-1 animate-pulse"><Loader2 size={12} className="animate-spin" /> 입력 중...</span>}
                                    {saveStatus === 'saved' && <span className="text-emerald-500 flex items-center gap-1"><Check size={12} strokeWidth={3} /> 자동 저장됨</span>}
                                    {saveStatus === 'error' && <span className="text-rose-500 flex items-center gap-1"><AlertCircle size={12} strokeWidth={3} /> 저장 실패</span>}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Inline Basic Info in Header */}
                <div className="grid grid-cols-6 lg:grid-cols-12 gap-3 pb-1">
                    <div className="col-span-3 lg:col-span-2">
                        <label className={`${labelClass} text-rose-800`}>대상자 성명 <span className="text-rose-500">*</span></label>
                        <input type="text" name="name" value={formData.name || ''} onChange={handleInputChange} className={`${inputClass} border-rose-200 focus:ring-rose-500/20 shadow-sm`} required placeholder="성명" />
                    </div>
                    <div className="col-span-3 lg:col-span-2">
                        <label className={`${labelClass} text-rose-800`}>연락처 <span className="text-rose-500">*</span></label>
                        <input type="tel" name="phone" value={formData.phone || ''} onChange={handleInputChange} className={`${inputClass} border-rose-200 focus:ring-rose-500/20 shadow-sm`} placeholder="010-0000-0000" />
                    </div>
                    <div className="col-span-2 lg:col-span-1">
                        <label className={`${labelClass} text-rose-800`}>성별 <span className="text-rose-500">*</span></label>
                        <select name="gender" value={formData.gender || ''} onChange={handleInputChange} className={`${inputClass} border-rose-200 focus:ring-rose-500/20 shadow-sm`}>
                            <option value="">성별 선택</option>
                            {GENDER_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                        </select>
                    </div>
                    <div className="col-span-2 lg:col-span-1">
                        <label className={`${labelClass} text-rose-800`}>연령 <span className="text-rose-500">*</span></label>
                        <input type="number" name="age" value={formData.age ?? ''} onChange={handleInputChange} className={`${inputClass} border-rose-200 focus:ring-rose-500/20 shadow-sm`} placeholder="세" />
                    </div>
                    <div className="col-span-2 lg:col-span-2">
                        <label className={`${labelClass} text-rose-800`}>거주 지역 <span className="text-rose-500">*</span></label>
                        <select name="region" value={formData.region || getRegions()[0] || ''} onChange={handleInputChange} className={`${inputClass} border-rose-200 focus:ring-rose-500/20 shadow-sm`}>
                            {getRegions().length > 0 ? getRegions().map(r => <option key={r} value={r}>{r}</option>) : <option value="">미지정</option>}
                        </select>
                    </div>

                    <div className="col-span-6 lg:col-span-4">
                        <label className={`${labelClass} text-rose-800`}>주 진단명 <span className="text-rose-500">*</span></label>
                        <div className="flex gap-2">
                            <select
                                name="diagnosisName"
                                value={isCustomDiagnosis ? CUSTOM_DIAGNOSIS : (formData.diagnosisName || '')}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    const typedByHand = val === CUSTOM_DIAGNOSIS;
                                    setDiagnosisTypedByHand(typedByHand);
                                    setFormData(prev => {
                                        const updated = { ...prev, diagnosisName: typedByHand ? '' : val };
                                        if (isEditing) triggerAutoSave(updated);
                                        return updated;
                                    });
                                }}
                                className={`${inputClass} !w-1/2 border-rose-200 focus:ring-rose-500/20 shadow-sm`}
                            >
                                <option value="" disabled>선택하세요</option>
                                {DIAGNOSIS_OPTIONS.map(d => <option key={d} value={d}>{d}</option>)}
                                <option value={CUSTOM_DIAGNOSIS}>직접 입력…</option>
                            </select>
                            {isCustomDiagnosis && (
                                <input
                                    type="text"
                                    value={formData.diagnosisName || ''}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setFormData(prev => {
                                            const updated = { ...prev, diagnosisName: val };
                                            if (isEditing) triggerAutoSave(updated);
                                            return updated;
                                        });
                                    }}
                                    className={`${inputClass} !flex-1 animate-in slide-in-from-left-2 border-rose-200 focus:ring-rose-500/20 shadow-sm`}
                                    placeholder="진단명 직접 입력"
                                />
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-4 bg-slate-50/20">
                {isEditing && siblingReferrals && siblingReferrals.length > 0 && (
                    <div data-testid="collapsed-duplicate-notice" className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3 space-y-2">
                        <p className="text-indigo-950 text-xs font-black flex items-center gap-1.5">
                            <AlertCircle size={14} className="text-indigo-600 shrink-0" />
                            <span>같은 분 기록이 {siblingReferrals.length}건 더 있어요</span>
                        </p>
                        <div className="space-y-1.5">
                            {siblingReferrals.map((sibling) => (
                                <div key={getReferralKey(sibling)} className="flex flex-wrap items-center justify-between gap-2 bg-white/90 border border-indigo-100 rounded-lg px-3 py-2 text-xs">
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-700 font-bold">
                                        {!isPlaceholderRefNo(sibling.refNo) && (
                                            <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px] font-black">{sibling.refNo}</span>
                                        )}
                                        <span>의뢰일: {sibling.requestDate || '-'}</span>
                                        <span className="text-slate-300">·</span>
                                        <span>담당자: {sibling.assignee || '미지정'}</span>
                                    </div>
                                    {onSelectReferral && (
                                        <button
                                            type="button"
                                            onClick={() => onSelectReferral(sibling)}
                                            className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-black transition-colors shrink-0"
                                        >
                                            기록 열기
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {!isEditing && suspectedDuplicateMatches.length > 0 && (
                    <div data-testid="duplicate-registration-warning" role="status" className="bg-amber-50 border border-amber-300 rounded-xl p-3 space-y-2">
                        <div className="flex items-start gap-2">
                            <AlertCircle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                            <div className="space-y-0.5">
                                <p className="text-amber-950 text-xs font-black">이미 등록된 분이 있어요</p>
                                <p className="text-amber-800 text-[11px] font-semibold">같은 이름·연령·연락처·의뢰일 기록이 있습니다. 확인 후 계속 등록할 수 있습니다.</p>
                            </div>
                        </div>
                        <div className="space-y-1.5">
                            {suspectedDuplicateMatches.map((match) => (
                                <div key={getReferralKey(match)} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 bg-white/90 border border-amber-200 rounded-lg px-3 py-2 text-xs font-bold text-slate-700">
                                    {!isPlaceholderRefNo(match.refNo) && (
                                        <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded text-[10px] font-black">{match.refNo}</span>
                                    )}
                                    <span>이름: {match.name || '-'}</span>
                                    <span className="text-slate-300">·</span>
                                    <span>의뢰일: {match.requestDate || '-'}</span>
                                    <span className="text-slate-300">·</span>
                                    <span>담당자: {match.assignee || '미지정'}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {error && <div className="bg-red-50 p-3 rounded-xl border border-red-100 animate-shake"><p className="text-red-600 text-[11px] font-bold flex items-center gap-2"><AlertCircleIcon className="inline-block w-[1em] h-[1em]" /> {error}</p></div>}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4">
                    {/* 의뢰 상세가 앞으로 옴 */}

                    {/* 의뢰 상세 */}
                    <div className="space-y-3">
                        <div className="flex items-center gap-2 border-b border-slate-50 pb-2">
                            <div className="w-1 h-3 bg-indigo-500 rounded-full"></div>
                            <h3 className="text-sm font-black text-slate-900">의뢰 상세</h3>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className={labelClass}>의뢰 접수일 <span className="text-red-500">*</span></label>
                                <input type="date" name="requestDate" value={formData.requestDate || ''} onChange={handleInputChange} className={inputClass} required />
                            </div>
                            <div>
                                <label className={labelClass}>의뢰 경로</label>
                                <select name="referralPath" value={formData.referralPath || '기타'} onChange={handleInputChange} className={inputClass}>
                                    {getReferralPaths().map(o => <option key={o} value={o}>{o}</option>)}
                                    {formData.referralPath && !getReferralPaths().includes(formData.referralPath) && (
                                        <option value={formData.referralPath}>{formData.referralPath}</option>
                                    )}
                                </select>
                            </div>
                        </div>
                        <div>
                            <label className={labelClass}>의뢰 기관 (직접 입력) <span className="text-red-500">*</span></label>
                            <input type="text" name="requestAgency" value={formData.requestAgency || ''} onChange={handleInputChange} className={inputClass} placeholder="기관명 입력" />
                        </div>

                        <div className="grid grid-cols-2 gap-x-6 gap-y-2 bg-slate-50/50 p-3 rounded-2xl border border-slate-100">
                            <div className="flex items-center justify-between py-1 border-b border-slate-100/50">
                                <span className="text-[11px] font-black text-slate-700">진단.보호 의뢰서</span>
                                <ToggleSwitch checked={!!formData.diagnosisProtectionRequest} onChange={(val) => handleToggleChange('diagnosisProtectionRequest', val)} />
                            </div>
                            <div className="flex items-center justify-between py-1 border-b border-slate-100/50">
                                <span className="text-[11px] font-black text-slate-700">공문 접수</span>
                                <ToggleSwitch checked={!!formData.writtenRequest} onChange={(val) => handleToggleChange('writtenRequest', val)} />
                            </div>
                            <div className="flex items-center justify-between py-1">
                                <span className="text-[11px] font-black text-slate-700">전화 접수</span>
                                <ToggleSwitch checked={!!formData.phoneRequest} onChange={(val) => handleToggleChange('phoneRequest', val)} />
                            </div>
                            <div className="flex items-center justify-between py-1">
                                <span className="text-[11px] font-black text-slate-700">경찰 동행</span>
                                <ToggleSwitch checked={!!formData.policeIntervention} onChange={(val) => handleToggleChange('policeIntervention', val)} />
                            </div>
                            <div className="flex items-center justify-between py-1">
                                <span className="text-[11px] font-black text-indigo-700">신규 의뢰로 표시</span>
                                <ToggleSwitch checked={!!formData.isWebsiteReferral} onChange={(val) => handleToggleChange('isWebsiteReferral', val)} />
                            </div>
                        </div>

                    </div>

                    {/* 조치 결과 (오밀조밀하게 우측 배치) */}
                    <div className="space-y-3">
                        <div className="flex items-center gap-2 border-b border-slate-50 pb-2">
                            <div className="w-1 h-3 bg-emerald-500 rounded-full"></div>
                            <h3 className="text-sm font-black text-slate-900">개입 결과</h3>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className={labelClass}>담당팀 <span className="text-red-500">*</span></label>
                                <select name="team" value={effectiveTeam} onChange={handleInputChange} className={inputClass}>
                                    {configuredTeams.map(t => <option key={t} value={t}>{t}</option>)}
                                </select>
                            </div>
                            {getSubTeamsFor(effectiveTeam).length > 0 && (
                                <div className="animate-in slide-in-from-top-1 duration-300">
                                    <label className={labelClass}>{effectiveTeam} 세부 분류 <span className="text-red-500">*</span></label>
                                    <select name="subTeam" value={formData.subTeam || ''} onChange={handleInputChange} className={`${inputClass} border-indigo-200 bg-indigo-50/30`}>
                                        <option value="">분류 선택</option>
                                        {getSubTeamsFor(effectiveTeam).map(st => <option key={st} value={st}>{st}</option>)}
                                    </select>
                                </div>
                            )}
                            <div>
                                <label className={labelClass}>담당자 <span className="text-red-500">*</span></label>
                                <select name="assignee" value={formData.assignee || ''} onChange={handleInputChange} className={inputClass} required>
                                    <option value="">담당자 선택</option>
                                    {filteredStaffList.map(s => (
                                        <option key={s.id || s.name} value={s.name}>
                                            {formatStaffOptionLabel(s)}
                                        </option>
                                    ))}
                                    {formData.assignee && !filteredStaffList.some(s => s.name === formData.assignee) && (
                                        <option value={formData.assignee}>
                                            {(() => {
                                                const matched = staffList.find(s => s.name === formData.assignee);
                                                return matched ? formatStaffOptionLabel(matched) : formData.assignee;
                                            })()}
                                        </option>
                                    )}
                                </select>
                            </div>
                            <div>
                                <label className={labelClass}>CRI <span className="text-red-500">*</span></label>
                                <select name="criLevel" value={formData.criLevel || 'c'} onChange={handleInputChange} className={inputClass} required>
                                    {Object.entries(CRI_LEVELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className={labelClass}>조치 결과 <span className="text-red-500">*</span></label>
                                <select
                                    name="actionResult"
                                    value={formData.actionResult || ''}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setFormData(prev => {
                                            const updated = {
                                                ...prev,
                                                actionResult: val,
                                                ...(val.includes('종결') ? { closureStatus: '종결' as const } : {})
                                            };
                                            if (isEditing) triggerAutoSave(updated);
                                            return updated;
                                        });
                                    }}
                                    className={inputClass}
                                >
                                    <option value="">선택</option>
                                    {ACTION_RESULT_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className={labelClass}>다음 연락일</label>
                                <input type="date" name="nextContactDate" value={formData.nextContactDate || ''} onChange={handleInputChange} className={inputClass} />
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-x-6 gap-y-2 bg-emerald-50/30 p-3 rounded-2xl border border-emerald-100">
                            <div className="flex items-center justify-between py-1">
                                <span className="text-[11px] font-black text-slate-700">회신 여부</span>
                                <div className="flex items-center gap-2">
                                    <span className={`text-[10px] font-black ${formData.reply ? 'text-emerald-600' : 'text-slate-400'}`}>
                                        {formData.reply ? '진행' : '없음'}
                                    </span>
                                    <ToggleSwitch checked={!!formData.reply} onChange={(val) => handleToggleChange('reply', val)} />
                                </div>
                            </div>
                            <div className="flex items-center justify-between py-1">
                                <span className="text-[11px] font-black text-slate-700">종결 상태</span>
                                <div className="flex items-center gap-2">
                                    <span className={`text-[10px] font-black ${formData.closureStatus === '종결' ? 'text-blue-600' : 'text-slate-400'}`}>
                                        {formData.closureStatus === '종결' ? '종결' : '미종결'}
                                    </span>
                                    <ToggleSwitch
                                        checked={formData.closureStatus === '종결'}
                                        onChange={(checked) => setFormData(prev => {
                                            const updated = { ...prev, closureStatus: checked ? '종결' as const : '미종결' as const };
                                            if (isEditing) triggerAutoSave(updated);
                                            return updated;
                                        })}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {showSuicideFields && (
                    <div
                        data-testid="referral-suicide-fields-section"
                        className={`p-3.5 rounded-2xl border transition-colors ${
                            formData.suicideCategory && formData.suicideCategory !== '해당없음'
                                ? 'bg-rose-50/50 border-rose-200'
                                : 'bg-slate-50/60 border-slate-200/80'
                        }`}
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                            <div className="flex items-center gap-2">
                                <div className="w-1 h-3.5 bg-rose-500 rounded-full"></div>
                                <h3 className="text-xs font-black text-slate-900">자살 전용 항목 (선택)</h3>
                                {formData.suicideCategory && formData.suicideCategory !== '해당없음' && (
                                    <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black">
                                        자살 통계 집계 대상
                                    </span>
                                )}
                            </div>
                            <span className="text-[10px] font-bold text-slate-400">
                                자살 구분을 지정하면 자살 통계(퇴원 연계·고위험군 서비스 등록율·65세 이상 의뢰)에 반영됩니다.
                            </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                                <label htmlFor="referral-suicide-category" className={labelClass}>자살 구분</label>
                                <select
                                    id="referral-suicide-category"
                                    data-testid="referral-suicide-category"
                                    name="suicideCategory"
                                    value={formData.suicideCategory || '해당없음'}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    {SUICIDE_CATEGORY_OPTIONS.map((opt) => (
                                        <option key={opt} value={opt}>
                                            {opt === '해당없음' ? '해당없음 (기본)' : opt}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label htmlFor="referral-suicide-risk-level" className={labelClass}>위험도 (자살)</label>
                                <select
                                    id="referral-suicide-risk-level"
                                    data-testid="referral-suicide-risk-level"
                                    name="suicideRiskLevel"
                                    value={formData.suicideRiskLevel || '미평가'}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    {SUICIDE_RISK_LEVEL_OPTIONS.map((opt) => (
                                        <option key={opt} value={opt}>
                                            {opt === '미평가' ? '미평가 (기본)' : opt}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label htmlFor="referral-suicide-linkage-path" className={labelClass}>연계 경로 (자살)</label>
                                <select
                                    id="referral-suicide-linkage-path"
                                    data-testid="referral-suicide-linkage-path"
                                    name="suicideLinkagePath"
                                    value={formData.suicideLinkagePath || '미지정'}
                                    onChange={handleInputChange}
                                    className={inputClass}
                                >
                                    {SUICIDE_LINKAGE_PATH_OPTIONS.map((opt) => (
                                        <option key={opt} value={opt}>
                                            {opt === '미지정' ? '미지정 (기본)' : opt}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                    </div>
                )}

                <div className="space-y-3 pt-4 border-t border-slate-100">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <div className="w-1.5 h-4 bg-slate-900 rounded-full"></div>
                            <h3 className="text-base font-black text-slate-900">상담/개입 이력</h3>
                        </div>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={() => setCurrentNote(prev => prev ? prev + '\n' + INTERVENTION_TEMPLATE : INTERVENTION_TEMPLATE)}
                                className="px-3 py-1.5 text-xs font-black text-slate-500 bg-slate-100 hover:bg-slate-200 rounded-lg transition-all"
                            >
                                템플릿
                            </button>
                            <button
                                type="button"
                                onClick={handleAddNewNote}
                                className="px-4 py-1.5 bg-slate-900 text-white rounded-xl text-xs font-black shadow-lg transition-all hover:bg-slate-800 active:scale-95"
                            >
                                기록 추가
                            </button>
                        </div>
                    </div>

                    {/* Inline Add Note Form */}
                    <div className="relative">
                        <textarea
                            value={currentNote}
                            onChange={(e) => {
                                setCurrentNote(e.target.value);
                            }}
                            className="w-full p-4 bg-white border-2 border-slate-200 rounded-2xl text-sm font-bold text-slate-700 min-h-[100px] focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10 transition-all outline-none resize-none shadow-sm"
                            placeholder="변경하거나 추가할 내용을 입력하세요..."
                        />
                    </div>

                    <div className="grid grid-cols-1 gap-2">
                        {formData.notes?.map((note) => (
                            <div key={note.id} className="bg-slate-50/50 border border-slate-100 rounded-xl p-3 hover:bg-white hover:shadow-sm transition-all group">
                                {editingNoteId === note.id ? (
                                    <div className="space-y-2">
                                        <textarea
                                            value={editedNoteContent}
                                            onChange={(e) => setEditedNoteContent(e.target.value)}
                                            className="w-full p-2 bg-white border border-blue-200 rounded-lg text-xs font-bold text-slate-700 min-h-[100px] outline-none"
                                        />
                                        <div className="flex justify-end gap-2">
                                            <button
                                                type="button"
                                                onClick={handleEditCancel}
                                                className="px-2 py-1 text-[10px] font-bold text-slate-500 hover:bg-slate-100 rounded"
                                            >
                                                취소
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleEditSave}
                                                className="px-2 py-1 text-[10px] font-black bg-indigo-600 text-white rounded hover:bg-indigo-700"
                                            >
                                                내용수정 완료
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className="flex justify-between items-center mb-2">
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm font-black text-slate-900">{note.author}</span>
                                                <span className="text-[11px] font-bold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">{note.createdAt}</span>
                                            </div>
                                            <div className="flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                                <button type="button" onClick={() => handleEditStart(note)} className="p-1.5 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all"><Edit2 size={14} /></button>
                                                <button type="button" onClick={() => handleDeleteNote(note.id)} className="p-1.5 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-all"><Trash2 size={14} /></button>
                                            </div>
                                        </div>
                                        <p className="text-[13px] font-bold text-slate-700 whitespace-pre-wrap leading-relaxed bg-white border border-slate-100 rounded-lg p-3 shadow-sm">{note.content}</p>
                                    </>
                                )}
                            </div>
                        ))}
                    </div>
                </div>

                {/* 첨부파일 목록 (스크롤 끝에 표시) */}
                <div className="pt-4 border-t border-slate-100 pb-10">
                    <div className="flex items-center gap-2 mb-3">
                        <div className="w-1 h-3 bg-blue-500 rounded-full"></div>
                        <h3 className="text-sm font-black text-slate-900">첨부된 파일</h3>
                    </div>
                    {formData.attachments && formData.attachments.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {formData.attachments.map((file) => (
                                <div key={file.id} className="group flex items-center justify-between p-2 bg-white border border-slate-100 rounded-xl hover:border-blue-200 hover:shadow-sm transition-all">
                                    <div
                                        className="flex items-center gap-2 flex-1 cursor-pointer overflow-hidden"
                                        onClick={() => setPreviewFile(file)}
                                    >
                                        <div className="p-1.5 bg-blue-50 text-blue-600 rounded-lg">
                                            {file.type?.startsWith('image/') ? <Sparkles size={14} /> : <FileText size={14} />}
                                        </div>
                                        <div className="flex flex-col min-w-0">
                                            <span className="text-[11px] font-bold text-slate-700 truncate">{file.name}</span>
                                            <span className="text-[9px] text-slate-400 font-medium">{(file.size / 1024).toFixed(1)}KB</span>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                        <button type="button" onClick={() => setPreviewFile(file)} className="p-1.5 text-slate-400 hover:text-blue-600 transition-all"><Eye size={12} /></button>
                                        <button type="button" onClick={() => handleDeleteAttachment(file)} className="p-1.5 text-slate-400 hover:text-rose-600 transition-all"><Trash2 size={12} /></button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="p-6 bg-slate-50/50 rounded-2xl border border-dashed border-slate-200 flex flex-col items-center justify-center text-slate-400">
                            <Paperclip size={24} className="mb-2 opacity-20" />
                            <span className="text-[10px] font-bold">첨부된 파일이 없습니다</span>
                        </div>
                    )}
                </div>
            </div>

            {/* Sticky Attachment Footer */}
            <div className="sticky bottom-0 z-40 bg-white border-t border-slate-200 px-6 py-2.5 flex items-center justify-between shadow-[0_-4px_12px_rgba(0,0,0,0.03)]">
                <div className="flex items-center gap-2">
                    <div className="w-1.5 h-4 bg-blue-600 rounded-full shadow-sm shadow-blue-100"></div>
                    <h3 className="text-xs font-black text-slate-900 tracking-tight">공식문서 / 첨부파일</h3>
                    {formData.attachments && formData.attachments.length > 0 && (
                        <span className="px-1.5 py-0.5 bg-blue-50 text-[10px] font-black text-blue-600 rounded-md ml-1 border border-blue-100">
                            {formData.attachments.length}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-3">
                    <input
                        type="file"
                        id="direct-file-upload"
                        className="hidden"
                        accept=".pdf"
                        onChange={async (e) => {
                            const files = e.target.files;
                            if (!files || files.length === 0) return;
                            const file = files[0];
                            if (file.size > 50 * 1024 * 1024) {
                                alert(`${file.name} 파일이 50MB를 초과합니다.`);
                                return;
                            }
                            const reader = new FileReader();
                            reader.onload = async (ev) => {
                                const base64Content = ev.target?.result as string;
                                const base64Data = base64Content.split(',')[1];
                                try {
                                    showToast('파일 업로드 중...');
                                    const response = await apiClient.uploadFile({
                                        base64: base64Data,
                                        filename: file.name,
                                        mimeType: file.type,
                                        referralId: formData.refNo || referralData?.refNo || `C-${Date.now()}`,
                                        referralName: formData.name || 'unknown'
                                    });
                                    if (response && response.success) {
                                        const newAttachment: Attachment = {
                                            id: response.fileId || `nas_${Date.now()}`,
                                            name: file.name,
                                            type: file.type,
                                            size: file.size,
                                            url: response.fileUrl,
                                            uploadedAt: new Date().toISOString()
                                        };
                                        setFormData(prev => {
                                            const updated = { ...prev, attachments: [...(prev.attachments || []), newAttachment] };
                                            if (isEditing) triggerAutoSave(updated);
                                            return updated;
                                        });
                                        setPreviewFile({ ...newAttachment, content: base64Content });
                                        showToast('파일이 업로드되었습니다.');
                                    } else {
                                        alert('파일 업로드 실패: ' + (response?.error || 'Unknown error'));
                                    }
                                } catch (error: any) {
                                    alert(`파일 업로드 중 오류가 발생했습니다: ${error?.message || '네트워크 오류'}`);
                                }
                            };
                            reader.readAsDataURL(file);
                            e.target.value = '';
                        }}
                    />
                    <button
                        type="button"
                        onClick={() => document.getElementById('direct-file-upload')?.click()}
                        className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 text-white hover:bg-blue-700 rounded-xl font-black text-xs transition-all shadow-lg shadow-blue-100 active:scale-95"
                    >
                        <Plus size={14} strokeWidth={3} />
                        <span>파일 추가</span>
                    </button>
                </div>

                {/* Inline Previewer (Slide-up from footer) */}
                {previewFile && (
                    <div className="absolute bottom-[calc(100%+8px)] left-4 right-4 bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-300 z-50 ring-1 ring-black/5">
                        <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <div className="p-1 bg-blue-100 text-blue-600 rounded">
                                    <Eye size={12} />
                                </div>
                                <span className="text-[11px] font-black text-slate-700 truncate max-w-[250px]">{previewFile.name}</span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setPreviewFile(null)}
                                className="p-1 hover:bg-slate-200 rounded-full text-slate-400 transition-colors"
                            >
                                <X size={14} />
                            </button>
                        </div>
                        <div className="aspect-[16/10] w-full bg-slate-100 relative">
                            {(() => {
                                const isPdf = previewFile.type === 'application/pdf' || previewFile.type?.includes('pdf') || previewFile.name.toLowerCase().endsWith('.pdf');
                                const isImage = Boolean(previewFile.type?.startsWith('image/') || previewFile.name.toLowerCase().match(/\.(jpg|jpeg|png|gif|webp)$/));

                                let candidateUrl = previewFile.url || '';
                                if (previewFile.content) {
                                    if (previewFile.content.startsWith('data:')) {
                                        candidateUrl = previewFile.content;
                                    } else if (isPdf) {
                                        candidateUrl = `data:application/pdf;base64,${previewFile.content}`;
                                    } else if (isImage && previewFile.type) {
                                        candidateUrl = `data:${previewFile.type};base64,${previewFile.content}`;
                                    }
                                }
                                const safePreviewUrl = isAllowedPreviewUrl(candidateUrl) ? candidateUrl : '';
                                const safeDownloadUrl = previewFile.url && isAllowedPreviewUrl(previewFile.url) ? previewFile.url : '';

                                if (isImage && safePreviewUrl) {
                                    return (
                                        <div className="w-full h-full bg-slate-50 flex items-center justify-center overflow-auto p-4">
                                            <img src={safePreviewUrl} alt={previewFile.name} className="max-w-full max-h-full object-contain shadow-md rounded-lg" />
                                        </div>
                                    );
                                }

                                if (isPdf && safePreviewUrl) {
                                    return (
                                        <div className="w-full h-full bg-slate-50 flex flex-col overflow-hidden">
                                            <iframe src={safePreviewUrl} className="w-full h-full border-none" title="PDF Preview" />
                                        </div>
                                    );
                                }
                                return (
                                    <div className="flex flex-col items-center justify-center h-full bg-slate-50 text-slate-400 p-8 rounded-2xl">
                                        <p className="mb-4 font-bold text-center text-xs">미리보기를 불러올 수 없거나 허용되지 않는 경로입니다.</p>
                                        {safeDownloadUrl && (
                                            <a href={safeDownloadUrl} download={previewFile.name} className="flex items-center gap-2 px-6 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors font-bold text-xs shadow-lg">
                                                <Download size={14} /> 파일 다운로드
                                            </a>
                                        )}
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                )}
                </div>


            {/* FilePreviewModal is now only for modal mode if needed, but we keep it here as a safety fallback or remove if we prefer purely inline.
                Let's keep it but only trigger if NOT in workspace mode?
                Actually, the user wants it inline, so we can hide the global modal in workspace mode.
            */}
            {mode !== 'workspace' && <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />}

            {/* [NEW] Hidden Summary Renderer for PNG Export */}
            <div className="fixed -left-[9999px] top-0 pointer-events-none">
                <div
                    ref={summaryRef}
                    style={{
                        width: '600px',
                        padding: '40px',
                        background: '#ffffff',
                        fontFamily: 'sans-serif'
                    }}
                >
                    <div style={{ padding: '40px', border: '2px solid #e2e8f0', borderRadius: '16px', boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '30px', borderBottom: '4px solid #6366f1', paddingBottom: '15px' }}>
                            <h1 style={{ fontSize: '28px', fontWeight: '900', color: '#0f172a', margin: 0 }}>홈페이지 의뢰 상세</h1>
                            <div style={{ background: '#eef2ff', color: '#4338ca', padding: '6px 12px', borderRadius: '8px', fontSize: '13px', fontWeight: '800' }}>홈페이지 연동 건</div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginBottom: '30px' }}>
                            <div>
                                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: '800', display: 'block', marginBottom: '4px' }}>대상자 성명</label>
                                <div style={{ fontSize: '18px', fontWeight: '900', color: '#1e293b' }}>{formData.name || '미상'}</div>
                            </div>
                            <div>
                                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: '800', display: 'block', marginBottom: '4px' }}>의뢰번호</label>
                                <div style={{ fontSize: '18px', fontWeight: '900', color: '#1e293b' }}>{formData.externalIdx || '-'}</div>
                            </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginBottom: '30px', background: '#f8fafc', padding: '15px', borderRadius: '12px' }}>
                            <div>
                                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: '800', display: 'block', marginBottom: '4px' }}>연락처</label>
                                <div style={{ fontSize: '14px', fontWeight: '700', color: '#1e293b' }}>{formData.phone || '미상'}</div>
                            </div>
                            <div>
                                <label style={{ fontSize: '11px', color: '#64748b', fontWeight: '800', display: 'block', marginBottom: '4px' }}>성별/연령</label>
                                <div style={{ fontSize: '14px', fontWeight: '700', color: '#1e293b' }}>{formData.gender}/{formData.age}세</div>
                            </div>
                        </div>

                        <div style={{ marginBottom: '30px' }}>
                            <label style={{ fontSize: '11px', color: '#64748b', fontWeight: '800', display: 'block', marginBottom: '4px' }}>주소</label>
                            <div style={{ fontSize: '14px', fontWeight: '700', color: '#1e293b' }}>{formData.address || '미상'}</div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '15px', marginBottom: '30px' }}>
                            <div style={{ background: '#fff7ed', padding: '10px', borderRadius: '8px', border: '1px solid #ffedd5' }}>
                                <label style={{ fontSize: '10px', color: '#9a3412', fontWeight: '800' }}>의료보장</label>
                                <div style={{ fontSize: '13px', fontWeight: '700', color: '#c2410c' }}>{formData.medicalInsurance || '미상'}</div>
                            </div>
                            <div style={{ background: '#f0fdf4', padding: '10px', borderRadius: '8px', border: '1px solid #dcfce7' }}>
                                <label style={{ fontSize: '10px', color: '#166534', fontWeight: '800' }}>장애여부</label>
                                <div style={{ fontSize: '13px', fontWeight: '700', color: '#15803d' }}>{formData.disabilityStatus || '미상'}</div>
                            </div>
                            <div style={{ background: '#f5f3ff', padding: '10px', borderRadius: '8px', border: '1px solid #ede9fe' }}>
                                <label style={{ fontSize: '10px', color: '#5b21b6', fontWeight: '800' }}>의뢰동의</label>
                                <div style={{ fontSize: '13px', fontWeight: '700', color: '#6d28d9' }}>{formData.consentToReferral || '미상'}</div>
                            </div>
                        </div>

                        {formData.guardianName && (
                            <div style={{ marginBottom: '30px', padding: '15px', background: '#f1f5f9', borderRadius: '12px' }}>
                                <label style={{ fontSize: '11px', color: '#475569', fontWeight: '800', display: 'block', marginBottom: '8px' }}>보호자 정보 (유무: {formData.guardianPresence})</label>
                                <div style={{ fontSize: '14px', fontWeight: '700', color: '#1e293b' }}>
                                    {formData.guardianName} ({formData.guardianRelation || '관계미상'}) / {formData.guardianPhone || '연락처없음'}
                                </div>
                                {formData.guardianNotes && <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>비고: {formData.guardianNotes}</div>}
                            </div>
                        )}

                        <div style={{ marginBottom: '30px' }}>
                            <label style={{ fontSize: '11px', color: '#64748b', fontWeight: '800', display: 'block', marginBottom: '10px', borderLeft: '3px solid #6366f1', paddingLeft: '8px' }}>의뢰 사유 및 정보</label>
                            <div style={{ fontSize: '13px', fontWeight: '700', color: '#334155', lineHeight: '1.6', background: '#f8fafc', padding: '15px', borderRadius: '12px', whiteSpace: 'pre-wrap' }}>
                                {formData.reason || '내용없음'}
                            </div>
                        </div>

                        <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '15px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '700' }}>의뢰 기관/담당자</div>
                                <div style={{ fontSize: '13px', fontWeight: '800', color: '#475569' }}>{formData.agency || '미상'} / {formData.requesterName || '미상'}</div>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                                <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '700' }}>수집 일시</div>
                                <div style={{ fontSize: '13px', fontWeight: '800', color: '#475569' }}>{new Date().toLocaleString()}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </form>
    );
};

export default ReferralEditor;
