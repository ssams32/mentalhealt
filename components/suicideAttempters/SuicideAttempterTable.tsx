import { InboxIcon } from 'lucide-react';
import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import _ from 'lodash';
import { SuicideAttempterReferral, User, ReferralNote } from '../../types';
import {
    PROCESSING_STATUS_OPTIONS, REGISTRATION_STATUS_OPTIONS,
    INFO_TARGET_OPTIONS, DISPOSAL_REASON_OPTIONS, INTERVENTION_STATUS_OPTIONS
} from '../../constants';
import * as orgConfig from '../../services/orgConfig';
import { buildNextSuicideAttempterNotes, resolveNoteSyncStatus } from '../../utils/suicideAttempterNoteDraft';
import { isSummarySuicideReferral } from '../../utils/clientIdentity';
import {
    canReverseDestroyedSuicideStatus,
    computeSuicideAbsenceStatus,
    filterSuicideAssigneeUsers,
    formatSuicideDisposalProof,
    migrateLegacySuicidePicFields,
    normalizeAnonymizeDestroyedSuicide,
    normalizeSuicideAccessScope,
    resolveSuicideDisplayCode,
    shouldMaskDestroyedSuicideRecord,
    SuicideAccessScope,
} from '../../shared/suicideAccess';
import {
    Phone, Building2, User as UserIcon, MapPin, Tag, FileText, Edit2, Trash2,
    MoreHorizontal, CheckCircle2, AlertCircle, Plus, Paperclip, Calendar,
    ClipboardList, Briefcase, Search, Loader2, ChevronDown, Settings, ArrowRightCircle
} from 'lucide-react';

interface SuicideAttempterTableProps {
    data: SuicideAttempterReferral[];
    onEdit: (referral: SuicideAttempterReferral) => void;
    onOpenNotes: (referral: SuicideAttempterReferral) => void;
    selectedIds: Set<string>;
    onToggleSelect: (id: string) => void;
    onToggleSelectAll: () => void;
    onOpenAttachments: (referral: SuicideAttempterReferral) => void;
    onUpdateField?: (uid: string, field: keyof SuicideAttempterReferral, value: any) => Promise<unknown> | void;
    currentUser?: User;
    users?: User[];
    suicideAccessScope?: SuicideAccessScope;
    anonymizeDestroyed?: boolean;
    onTransferToReferral?: (sa: SuicideAttempterReferral) => void;
    onOpenMhisTransfer?: (sa: SuicideAttempterReferral) => void;
    onCancelMhisQueue?: (queueId: string, sa: SuicideAttempterReferral) => void;
    transferredSaUids?: ReadonlySet<string>;
    onEnsureFullRecord?: (uid: string) => Promise<SuicideAttempterReferral | null>;
    isFullscreen?: boolean;
    hiddenColumns?: readonly string[];
}

const SuicideAttempterTable: React.FC<SuicideAttempterTableProps> = React.memo(({
    data,
    onEdit,
    onOpenNotes,
    selectedIds,
    onToggleSelect,
    onToggleSelectAll,
    onOpenAttachments,
    onUpdateField,
    currentUser,
    users = [],
    suicideAccessScope,
    anonymizeDestroyed,
    onTransferToReferral,
    onOpenMhisTransfer,
    onCancelMhisQueue,
    transferredSaUids,
    onEnsureFullRecord,
    isFullscreen = false,
    hiddenColumns = ['requestAgency', 'requesterInfo'],
}) => {
    const rawOrgCfg = typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig() : undefined;
    const effectiveScope = normalizeSuicideAccessScope(suicideAccessScope ?? rawOrgCfg?.suicideAccessScope);
    const effectiveAnonymize = normalizeAnonymizeDestroyedSuicide(
        anonymizeDestroyed ?? rawOrgCfg?.anonymizeDestroyedSuicide,
    );
    const eligibleUsers = useMemo(
        () => filterSuicideAssigneeUsers(users, effectiveScope),
        [users, effectiveScope],
    );
    const [newNotes, setNewNotes] = useState<Record<string, string>>({});
    const [syncedDraftContent, setSyncedDraftContent] = useState<Record<string, string>>({});
    const [isSavingNote, setIsSavingNote] = useState<Record<string, boolean>>({});
    const [isTyping, setIsTyping] = useState<Record<string, boolean>>({});
    const typingTimers = useRef<Record<string, NodeJS.Timeout>>({});
    const draftNoteIdsRef = useRef<Record<string, string>>({});
    const latestItemsByUidRef = useRef<Record<string, SuicideAttempterReferral>>({});

    useEffect(() => {
        const nextMap: Record<string, SuicideAttempterReferral> = {};
        data.forEach(item => {
            nextMap[item.uid] = item;
        });
        latestItemsByUidRef.current = nextMap;
    }, [data]);

    const getOrCreateDraftNoteId = useCallback((uid: string) => {
        if (!draftNoteIdsRef.current[uid]) {
            draftNoteIdsRef.current[uid] = `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        }
        return draftNoteIdsRef.current[uid];
    }, []);

    const resetDraftSession = useCallback((uid: string) => {
        const pendingSaver = noteSaversRef.current.get(uid);
        if (pendingSaver) pendingSaver.cancel();
        delete draftNoteIdsRef.current[uid];
        setNewNotes(prev => {
            const next = { ...prev };
            delete next[uid];
            return next;
        });
        setSyncedDraftContent(prev => {
            const next = { ...prev };
            delete next[uid];
            return next;
        });
        setIsTyping(prev => ({ ...prev, [uid]: false }));
        setIsSavingNote(prev => ({ ...prev, [uid]: false }));
    }, []);

    const saveNote = useCallback(
        async (uid: string, content: string) => {
            const trimmed = content.trim();
            if (!trimmed) {
                setIsSavingNote(prev => ({ ...prev, [uid]: false }));
                return;
            }

            let targetItem = latestItemsByUidRef.current[uid];
            if (!targetItem) return;
            if (isSummarySuicideReferral(targetItem) && onEnsureFullRecord) {
                const hydrated = await onEnsureFullRecord(uid);
                if (hydrated) targetItem = hydrated;
            }
            if (isSummarySuicideReferral(targetItem)) {
                setIsSavingNote(prev => ({ ...prev, [uid]: false }));
                return;
            }

            const draftNoteId = getOrCreateDraftNoteId(uid);
            const author = currentUser?.name || '상담원';
            const now = new Date().toLocaleString('ko-KR');

            const { shouldSave, updatedNotes } = buildNextSuicideAttempterNotes({
                existingNotes: targetItem.notes || [],
                draftNoteId,
                content: trimmed,
                author,
                now,
            });
            if (!shouldSave) return;

            setIsSavingNote(prev => ({ ...prev, [uid]: true }));
            try {
                if (onUpdateField) {
                    await onUpdateField(uid, 'notes', updatedNotes);
                }
                setSyncedDraftContent(prev => ({ ...prev, [uid]: trimmed }));
            } catch {
            } finally {
                setTimeout(() => {
                    setIsSavingNote(prev => ({ ...prev, [uid]: false }));
                }, 600);
            }
        },
        [onUpdateField, onEnsureFullRecord, currentUser, getOrCreateDraftNoteId]
    );
    const saveNoteRef = useRef(saveNote);
    saveNoteRef.current = saveNote;
    const noteSaversRef = useRef(new Map<string, ReturnType<typeof _.debounce>>());
    const debouncedSave = useCallback((uid: string, content: string) => {
        let saver = noteSaversRef.current.get(uid);
        if (!saver) {
            saver = _.debounce((targetUid: string, text: string) => saveNoteRef.current(targetUid, text), 800);
            noteSaversRef.current.set(uid, saver);
        }
        saver(uid, content);
    }, []);
    useEffect(() => {
        const savers = noteSaversRef.current;
        return () => savers.forEach(saver => saver.flush());
    }, []);

    const duplicates = useMemo(() => {
        const groups = new Map<string, SuicideAttempterReferral[]>();
        data.forEach(r => {
            if (shouldMaskDestroyedSuicideRecord(r, effectiveAnonymize)) return;
            const key = `${r.name}-${r.birthDate}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(r);
        });

        const dupSet = new Set<string>();
        groups.forEach((group) => {
            if (group.length > 1) {
                group.forEach(r => dupSet.add(r.uid));
            }
        });

        return dupSet;
    }, [data, effectiveAnonymize]);

    const handleFieldChange = (uid: string, field: keyof SuicideAttempterReferral, value: any) => {
        if (onUpdateField) {
            Promise.resolve(onUpdateField(uid, field, value)).catch(() => {});
        }
    };

    if (data.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-20 bg-slate-50/50 rounded-3xl border border-slate-100 border-dashed">
                <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mb-4"><InboxIcon className="inline-block w-[1em] h-[1em] text-slate-300 text-2xl" /></div>
                <p className="text-slate-500 font-bold text-lg">등록된 자살시도자가 없습니다.</p>
                <p className="text-slate-400 text-sm mt-1">새로운 사례를 등록해주세요.</p>
            </div>
        );
    }

    const getStatusColor = (field: string, value: string) => {
        if (field === 'processingStatus') {
            switch (value) {
                case '처리중': return 'bg-blue-100 text-blue-700 border-blue-200';
                case '개인정보파기': return 'bg-slate-100 text-slate-600 border-slate-200';
                case '거부': return 'bg-rose-100 text-rose-700 border-rose-200';
                case '서비스동의': return 'bg-emerald-100 text-emerald-700 border-emerald-200';
                default: return 'bg-slate-50 text-slate-500 border-slate-100';
            }
        }
        if (field === 'registrationStatus') {
            switch (value) {
                case '등록': return 'bg-indigo-100 text-indigo-700 border-indigo-200';
                case '종결': return 'bg-teal-100 text-teal-700 border-teal-200';
                case '미등록': return 'bg-slate-100 text-slate-500 border-slate-200';
                default: return 'bg-slate-50 text-slate-500 border-slate-100';
            }
        }
        return 'bg-slate-50 text-slate-500 border-slate-100';
    };

    return (
        <div
            className={`w-full pb-4 px-2 flex flex-col gap-3 ${
                isFullscreen ? '' : 'max-h-[75vh] overflow-y-auto custom-scrollbar'
            }`}
        >
            {data.map((rawItem) => {
                const item = migrateLegacySuicidePicFields(rawItem);
                const isSelected = selectedIds.has(item.uid);
                const isDuplicate = duplicates.has(item.uid);
                const isMasked = shouldMaskDestroyedSuicideRecord(item, effectiveAnonymize);
                const displayCode = resolveSuicideDisplayCode(item);
                const showRequestAgency = !hiddenColumns.includes('requestAgency');
                const showRequesterInfo = !hiddenColumns.includes('requesterInfo');
                const showPic = !hiddenColumns.includes('pic');
                const agencyMetaParts = [
                    showRequestAgency && item.requestAgency ? item.requestAgency : '',
                    !isMasked && showRequesterInfo && item.requesterInfo ? item.requesterInfo : '',
                    showPic && item.pic ? `PIC ${item.pic}` : '',
                ].filter(Boolean);
                const absenceStatus = computeSuicideAbsenceStatus(item);
                const disposalProofText = formatSuicideDisposalProof(item);
                const trimmedRegion = String(item.region ?? '').trim();

                return (
                    <div
                        key={item.uid}
                        className={`group relative bg-white rounded-[24px] border transition-all duration-300 hover:shadow-[0_15px_40px_rgba(0,0,0,0.06)] flex ${isSelected ? 'border-indigo-500 shadow-[0_10px_30px_rgba(79,70,229,0.08)] ring-1 ring-indigo-500/20' : 'border-slate-100 shadow-sm'}`}
                        onClick={() => onToggleSelect(item.uid)}
                    >
                        <div className={`absolute left-0 top-4 bottom-4 w-1.5 rounded-r-lg transition-all duration-300 ${item.processingStatus === '서비스동의' ? 'bg-emerald-500' :
                            item.processingStatus === '처리중' ? 'bg-blue-600' :
                                item.processingStatus === '거부' ? 'bg-rose-500' :
                                    item.processingStatus === '개인정보파기' ? 'bg-slate-400' :
                                        'bg-slate-200'
                            }`} />

                        <div className="flex w-full min-h-[120px] items-center relative overflow-hidden">
                            <div className="w-[240px] px-5 flex flex-col justify-center gap-1 shrink-0">
                                <div className="flex flex-col gap-0.5">
                                    <div className="flex items-center gap-1.5 h-5">
                                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-tight shrink-0">고유번호:</span>
                                        <input
                                            type="text"
                                            value={String(item.sn ?? '').trim() ? (item.sn ?? '') : (item.uid ?? '')}
                                            placeholder={item.uid}
                                            onChange={(e) => { e.stopPropagation(); handleFieldChange(item.uid, 'sn', e.target.value); }}
                                            className="w-24 h-5 bg-transparent border-none rounded text-[10px] font-bold text-slate-500 focus:ring-1 focus:ring-indigo-400 focus:bg-white transition-all uppercase px-1 -ml-1 cursor-text"
                                            onClick={(e) => e.stopPropagation()}
                                            title="고유번호 수정 (비우면 의뢰번호 표시)"
                                        />
                                    </div>
                                    {isMasked ? (
                                        <div className="flex items-center gap-2">
                                            <h3
                                                data-testid="destroyed-card-sn"
                                                className="text-[15px] font-extrabold tracking-tight text-slate-600 truncate"
                                            >
                                                {displayCode}
                                            </h3>
                                            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-lg whitespace-nowrap">
                                                익명 처리됨
                                            </span>
                                        </div>
                                    ) : (
                                        <div className="flex items-center gap-2">
                                            <h3 className={`text-[16px] font-extrabold tracking-tight truncate ${isDuplicate ? 'text-rose-600 underline decoration-rose-200 underline-offset-4' : 'text-slate-800'}`}>{item.name}</h3>
                                            <span className="text-[12px] font-semibold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded-lg whitespace-nowrap">
                                                [{item.gender || '미상'} / {item.age || '??'}세]
                                            </span>
                                            {isDuplicate && (
                                                <span title="중복 대상자 (!)">
                                                    <AlertCircle size={15} className="text-rose-500 shrink-0 animate-pulse" />
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </div>
                                {!isMasked && (
                                    <div className="flex items-center gap-2 text-[11px] text-slate-500 font-semibold whitespace-nowrap mt-1">
                                        <Phone size={10} className="text-indigo-400" />
                                        <span>{item.phoneNumber || '연락처 미상'}</span>
                                    </div>
                                )}
                                {agencyMetaParts.length > 0 && (
                                    <div className="flex items-center gap-2 text-[11px] text-slate-400 font-medium">
                                        <Building2 size={10} className="text-slate-300" />
                                        <span className="truncate max-w-[180px]">
                                            {agencyMetaParts.join(' · ')}
                                        </span>
                                    </div>
                                )}
                                {absenceStatus.hasAbsenceTracking && (
                                    <div
                                        data-testid={`card-absence-badge-${item.uid}`}
                                        className={`text-[10px] font-bold px-2 py-0.5 rounded w-fit truncate max-w-[200px] ${
                                            absenceStatus.status === 'completed'
                                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                : absenceStatus.status === 'overdue'
                                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                                        }`}
                                        title={absenceStatus.summaryText}
                                    >
                                        부재개입 {absenceStatus.summaryText}
                                    </div>
                                )}
                                {disposalProofText && (
                                    <div
                                        data-testid={`card-disposal-proof-${item.uid}`}
                                        className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600 w-fit truncate max-w-[200px]"
                                        title={`파기 증빙: ${disposalProofText}`}
                                    >
                                        증빙: {disposalProofText}
                                    </div>
                                )}
                                <div className="flex items-center gap-2 mt-1">
                                    {trimmedRegion && (
                                        <div className="text-[10px] text-indigo-600 font-bold flex items-center gap-1 bg-indigo-50 px-1.5 py-0.5 rounded whitespace-nowrap shrink-0">
                                            <MapPin size={9} />
                                            <span className="whitespace-nowrap">{trimmedRegion}</span>
                                        </div>
                                    )}
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            resetDraftSession(item.uid);
                                            onEdit(item);
                                        }}
                                        className="text-[9px] px-2 py-0.5 bg-slate-800 text-white rounded font-bold hover:bg-slate-700 transition-colors uppercase tracking-tight shrink-0"
                                    >
                                        상세보기
                                    </button>
                                </div>
                            </div>

                            <div className="w-[420px] flex items-center px-4 border-l border-slate-50 shrink-0">
                                <div className="grid grid-cols-3 grid-rows-2 gap-1.5 w-full">
                                    {(() => {
                                        const canChangeProcessingStatus = canReverseDestroyedSuicideStatus(
                                            item,
                                            '처리중',
                                            { isAdmin: currentUser?.role === 'admin' },
                                        );
                                        return (
                                            <select
                                                value={item.processingStatus}
                                                disabled={!canChangeProcessingStatus}
                                                onChange={(e) => {
                                                    e.stopPropagation();
                                                    handleFieldChange(item.uid, 'processingStatus', e.target.value);
                                                }}
                                                className={`w-full pl-2 pr-6 py-1.5 rounded-lg border text-[10px] font-bold shadow-sm appearance-none ${getStatusColor('processingStatus', item.processingStatus)} ${
                                                    canChangeProcessingStatus ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'
                                                }`}
                                                title={
                                                    canChangeProcessingStatus
                                                        ? '서비스 동의 (처리구분)'
                                                        : '개인정보파기 상태 해제는 관리자만 수행할 수 있습니다'
                                                }
                                            >
                                                {PROCESSING_STATUS_OPTIONS.map((o) => (
                                                    <option key={o} value={o}>
                                                        {o}
                                                    </option>
                                                ))}
                                            </select>
                                        );
                                    })()}

                                    <select
                                        value={item.registrationStatus}
                                        onChange={(e) => { e.stopPropagation(); handleFieldChange(item.uid, 'registrationStatus', e.target.value); }}
                                        className={`w-full pl-2 pr-6 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer shadow-sm appearance-none ${getStatusColor('registrationStatus', item.registrationStatus)}`}
                                        title="등록 상태"
                                    >
                                        {REGISTRATION_STATUS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                    </select>

                                    <select
                                        value={item.interventionStatus || ''}
                                        onChange={(e) => { e.stopPropagation(); handleFieldChange(item.uid, 'interventionStatus', e.target.value); }}
                                        className="w-full pl-2 pr-6 py-1.5 rounded-lg border border-slate-200 bg-white text-[10px] font-bold text-slate-700 cursor-pointer shadow-sm appearance-none"
                                        title="개입 현황 (진행상태)"
                                    >
                                        <option value="">개입현황 미정</option>
                                        {INTERVENTION_STATUS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                    </select>

                                    <div className="relative">
                                        {(() => {
                                            const currentAssignee = (item.assignee || '').trim();
                                            const hasLegacyAssignee =
                                                Boolean(currentAssignee) &&
                                                !eligibleUsers.some(u => u.name.trim() === currentAssignee);
                                            return (
                                                <select
                                                    value={item.assignee || ''}
                                                    onChange={(e) => { e.stopPropagation(); handleFieldChange(item.uid, 'assignee', e.target.value); }}
                                                    className="w-full pl-2 pr-6 py-1.5 rounded-lg border border-indigo-100 bg-indigo-50 text-[10px] font-bold text-indigo-700 cursor-pointer shadow-sm appearance-none"
                                                    title="센터 담당자"
                                                >
                                                    <option value="">담당자 미정</option>
                                                    {hasLegacyAssignee && (
                                                        <option value={item.assignee || currentAssignee} disabled>
                                                            {currentAssignee} (기존 배정)
                                                        </option>
                                                    )}
                                                    {eligibleUsers.map((u, idx) => (
                                                        <option key={u.id || `${u.name}-${u.team}-${idx}`} value={u.name}>{u.name}</option>
                                                    ))}
                                                </select>
                                            );
                                        })()}
                                        <ChevronDown size={8} className="absolute right-2 top-1/2 -translate-y-1/2 text-indigo-400 pointer-events-none" />
                                    </div>

                                    <div className="relative">
                                        <select
                                            value={item.infoTarget || ''}
                                            onChange={(e) => { e.stopPropagation(); handleFieldChange(item.uid, 'infoTarget', e.target.value); }}
                                            className="w-full pl-2 pr-6 py-1.5 rounded-lg border border-slate-100 bg-slate-50 text-[10px] font-bold text-slate-600 cursor-pointer shadow-sm appearance-none"
                                            title="대상 구분 (정보제공대상)"
                                        >
                                            <option value="">구분 미정</option>
                                            {INFO_TARGET_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                        </select>
                                        <ChevronDown size={8} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                                    </div>

                                    <select
                                        value={item.disposalReason || ''}
                                        onChange={(e) => { e.stopPropagation(); handleFieldChange(item.uid, 'disposalReason', e.target.value); }}
                                        disabled={item.processingStatus !== '거부' && item.processingStatus !== '개인정보파기'}
                                        className={`w-full pl-2 pr-6 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer shadow-sm appearance-none transition-all ${(item.processingStatus === '거부' || item.processingStatus === '개인정보파기')
                                            ? 'bg-rose-50 border-rose-200 text-rose-700'
                                            : 'bg-slate-50 border-slate-100 text-slate-300 opacity-50 cursor-not-allowed'
                                            }`}
                                        title="미동의/미연계 사유"
                                    >
                                        <option value="">미연계 사유</option>
                                        {DISPOSAL_REASON_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                    </select>
                                </div>
                            </div>

                            <div className="flex-grow px-3 flex flex-col justify-center gap-1 relative h-full border-l border-slate-100 group/editor min-w-[160px] max-w-[560px]">
                                {isMasked ? (
                                    <div
                                        data-testid="destroyed-card-notes-masked"
                                        className="w-full px-3 py-3 rounded-xl bg-slate-50 border border-slate-100 text-[11px] font-bold text-slate-400 text-center"
                                    >
                                        개인정보 파기로 상담 메모 비공개
                                    </div>
                                ) : (() => {
                                    const activeDraftId = draftNoteIdsRef.current[item.uid];
                                    const isSummaryItem = isSummarySuicideReferral(item);
                                    const savedHistory = (item.notes || []).filter(n => n && n.id !== activeDraftId);
                                    const latestSaved = savedHistory.length > 0 ? savedHistory[savedHistory.length - 1] : null;
                                    const historyCount = isSummaryItem ? (item.noteCount ?? savedHistory.length) : savedHistory.length;
                                    const latestPreview = latestSaved
                                        ? { author: latestSaved.author, content: latestSaved.content }
                                        : (isSummaryItem && item.latestNote
                                            ? { author: item.latestNoteAuthor || '', content: item.latestNote }
                                            : null);
                                    const draftText = newNotes[item.uid] ?? '';
                                    const syncStatus = resolveNoteSyncStatus({
                                        draftContent: draftText,
                                        isTyping: isTyping[item.uid],
                                        isSaving: isSavingNote[item.uid],
                                        lastSyncedContent: syncedDraftContent[item.uid],
                                    });

                                    return (
                                        <>
                                            {latestPreview && historyCount > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); onOpenNotes(item); }}
                                                    className="w-full text-left px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-indigo-50/60 border border-slate-100 flex items-center justify-between gap-2 transition-colors"
                                                    title="기존 상담 메모 열람"
                                                >
                                                    <span className="text-[11px] text-slate-600 truncate">
                                                        {latestPreview.author && <strong className="text-slate-700 mr-1">{latestPreview.author}</strong>}
                                                        {latestPreview.content}
                                                    </span>
                                                    <span className="text-[9px] font-bold text-indigo-500 shrink-0">
                                                        기록 {historyCount}건
                                                    </span>
                                                </button>
                                            )}
                                            <div className="relative w-full">
                                                <textarea
                                                    value={draftText}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        setNewNotes(prev => ({ ...prev, [item.uid]: val }));
                                                        if (typingTimers.current[item.uid]) clearTimeout(typingTimers.current[item.uid]);
                                                        if (!val.trim()) {
                                                            const pendingSaver = noteSaversRef.current.get(item.uid);
                                                            if (pendingSaver) pendingSaver.cancel();
                                                            setIsTyping(prev => ({ ...prev, [item.uid]: false }));
                                                            setIsSavingNote(prev => ({ ...prev, [item.uid]: false }));
                                                            return;
                                                        }
                                                        getOrCreateDraftNoteId(item.uid);
                                                        setIsTyping(prev => ({ ...prev, [item.uid]: true }));
                                                        typingTimers.current[item.uid] = setTimeout(() => setIsTyping(prev => ({ ...prev, [item.uid]: false })), 900);
                                                        debouncedSave(item.uid, val);
                                                    }}
                                                    className="w-full h-[64px] bg-slate-50 group-hover/editor:bg-white rounded-xl px-3 py-2 border border-slate-200 focus:border-indigo-400 focus:bg-white outline-none resize-none text-[12.5px] font-medium text-slate-700 placeholder:text-slate-400 transition-all focus:shadow-md leading-[1.5] tracking-tight custom-scrollbar shadow-inner"
                                                    placeholder="신규 상담 메모 추가..."
                                                    onClick={(e) => e.stopPropagation()}
                                                />
                                                <div className="absolute right-2 -bottom-1 flex items-center gap-1.5 pointer-events-none transition-opacity duration-300">
                                                    {syncStatus === 'saving' && (
                                                        <div className="flex items-center gap-1 bg-white/90 backdrop-blur-sm px-1.5 py-0.5 rounded-full border border-slate-100 shadow-sm">
                                                            <div className="w-1 h-1 rounded-full bg-amber-500 animate-pulse" />
                                                            <span className="text-[8.5px] font-bold text-amber-600 tracking-tight whitespace-nowrap italic">저장 중...</span>
                                                        </div>
                                                    )}
                                                    {syncStatus === 'synced' && (
                                                        <div className="flex items-center gap-1 bg-white/90 backdrop-blur-sm px-1.5 py-0.5 rounded-full border border-slate-100 shadow-sm">
                                                            <div className="w-1 h-1 rounded-full bg-emerald-500" />
                                                            <span className="text-[8.5px] font-bold text-emerald-600 tracking-tight whitespace-nowrap">동기화 완료</span>
                                                        </div>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={(e) => { e.stopPropagation(); resetDraftSession(item.uid); onEdit(item); }}
                                                        className="opacity-0 group-hover/editor:opacity-100 w-5 h-5 rounded bg-slate-900 text-white flex items-center justify-center hover:bg-slate-800 transition-all pointer-events-auto"
                                                        title="상세설정"
                                                    >
                                                        <Settings size={11} />
                                                    </button>
                                                </div>
                                            </div>
                                        </>
                                    );
                                })()}
                            </div>
                        </div>

                        {(onTransferToReferral || onOpenMhisTransfer) && !isMasked && (
                            <div className="shrink-0 w-[108px] px-1.5 py-2 flex flex-col items-center justify-center gap-1.5 border-l border-slate-100 h-full">
                                {onOpenMhisTransfer && (
                                    <button
                                        type="button"
                                        disabled
                                        title="MHIS 옮기기 기능은 현재 준비 중입니다."
                                        onClick={(e) => e.stopPropagation()}
                                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 bg-slate-100 text-slate-400 text-[10px] font-black leading-tight text-center cursor-not-allowed"
                                    >
                                        <span className="block">
                                            {item.mhisTransferStatus === 'CONFIRMED_SAVED'
                                                ? 'MHIS 완료'
                                                : item.mhisTransferStatus === 'QUEUED'
                                                  ? 'MHIS 대기중'
                                                  : item.mhisTransferStatus === 'SAVE_UNCERTAIN_MANUAL_CHECK'
                                                    ? 'MHIS 확인필요'
                                                    : 'MHIS 옮기기'}
                                        </span>
                                        <span className="block text-[9px] font-bold text-slate-400">
                                            (준비 중)
                                        </span>
                                    </button>
                                )}
                                {item.mhisTransferStatus === 'QUEUED' &&
                                    item.mhisActiveQueueId &&
                                    onCancelMhisQueue && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onCancelMhisQueue(item.mhisActiveQueueId!, item);
                                            }}
                                            className="w-full px-2 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10px] font-bold leading-tight text-center transition-colors"
                                        >
                                            대기 취소
                                        </button>
                                    )}
                                {onTransferToReferral && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            if (transferredSaUids?.has(item.uid)) {
                                                onTransferToReferral(item);
                                                return;
                                            }
                                            if (window.confirm(`'${item.name}'을(를) 의뢰대장으로 이동하여 신규 의뢰를 작성하시겠습니까?`)) {
                                                onTransferToReferral(item);
                                            }
                                        }}
                                        className={`w-full flex flex-col items-center gap-1 px-2 py-1.5 rounded-xl transition-all group/transfer ${
                                            transferredSaUids?.has(item.uid)
                                                ? 'text-slate-400 bg-slate-50'
                                                : 'text-indigo-600 hover:bg-indigo-50 hover:text-indigo-800'
                                        }`}
                                        title={
                                            transferredSaUids?.has(item.uid)
                                                ? '이미 의뢰대장으로 이전됨'
                                                : '의뢰대장으로 의뢰 작성'
                                        }
                                    >
                                        <ArrowRightCircle size={18} strokeWidth={2} className="group-hover/transfer:scale-110 transition-transform" />
                                        <span className="text-[10px] font-black leading-tight text-center">
                                            {transferredSaUids?.has(item.uid) ? (
                                                '의뢰대장 이전됨'
                                            ) : (
                                                <>
                                                    의뢰대장으로
                                                    <br />
                                                    작성하기
                                                </>
                                            )}
                                        </span>
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
});

export default SuicideAttempterTable;
