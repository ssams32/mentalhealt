import React from 'react';
import { AlertTriangle, ExternalLink, Eye, Mail, Paperclip } from 'lucide-react';

interface MailFile {
    name: string;
    format?: string;
    analysed?: boolean;
    locked?: boolean;
    needsManualReview?: boolean;
    passwordSource?: 'subject' | 'body' | 'filename' | 'attachment' | null;
}

interface MailInfo {
    from?: string;
    subject?: string;
    receivedAt?: string;
    evidence?: Record<string, { source: string; text: string }>;
    needsCheck?: string[];
    failed?: boolean;
    files?: MailFile[];
}

export interface MailReferralAttachment {
    id?: string;
    name: string;
    url?: string;
    type?: string;
    size?: number;
    uploadedAt?: string;
}

interface MailReferralItem {
    mail: MailInfo;
    attachments?: MailReferralAttachment[];
    [field: string]: any;
}

interface MailReferralDetailsProps {
    item: MailReferralItem;
    activeAttachmentKey?: string | null;
    onSelectAttachment?: (att: MailReferralAttachment) => void;
    isPreviewableAttachment?: (att: MailReferralAttachment) => boolean;
    getAttachmentKey?: (att: MailReferralAttachment) => string;
    draftValues?: Record<string, string>;
    onFieldChange?: (field: string, value: string) => void;
}

const FIELD_LABELS: [string, string][] = [
    ['name', '성명'],
    ['birthDate', '생년월일'],
    ['age', '나이'],
    ['gender', '성별'],
    ['phone', '연락처'],
    ['address', '주소'],
    ['agency', '의뢰기관'],
    ['requesterName', '의뢰자'],
    ['requesterPhone', '의뢰자 연락처'],
    ['requestDate', '의뢰일'],
    ['referralPath', '의뢰경로'],
    ['reason', '의뢰사유'],
];

const FIELD_PLACEHOLDERS: Record<string, string> = {
    name: '성명 입력',
    birthDate: '예: 1988-05-14',
    age: '숫자 입력',
    phone: '예: 010-1234-5678',
    address: '거주지 주소 입력',
    agency: '의뢰기관명 입력',
    requesterName: '의뢰자 성명 입력',
    requesterPhone: '의뢰자 연락처 입력',
    requestDate: '예: 2026-12-11',
    referralPath: '예: 공문 / 메일 / 보건소',
    reason: '왼쪽 원본을 보며 의뢰 사유를 입력하세요',
};

const STANDARD_GENDERS = ['남성', '여성', '기타'];

const PASSWORD_SOURCE_LABELS = { subject: '메일 제목', body: '메일 본문', filename: '파일 이름', attachment: '첨부 문서' };

function fileNote(file?: MailFile): { text: string; warn: boolean } | null {
    if (!file) return null;
    if (file.locked) return { text: '암호를 풀지 못했습니다. 메일 본문에서 암호를 확인하세요.', warn: true };
    if (!file.analysed) return { text: '원본만 보관 (자동 분석 안 함)', warn: true };
    if (file.needsManualReview) return { text: '읽어 낸 글자가 적습니다. 원본을 확인하세요.', warn: true };
    if (file.passwordSource) return { text: `${PASSWORD_SOURCE_LABELS[file.passwordSource]}에 적힌 암호로 열었습니다.`, warn: false };
    return null;
}

const MailReferralDetails: React.FC<MailReferralDetailsProps> = ({
    item,
    activeAttachmentKey = null,
    onSelectAttachment,
    isPreviewableAttachment,
    getAttachmentKey,
    draftValues,
    onFieldChange,
}) => {
    const { mail } = item;
    const needsCheck = new Set(mail.needsCheck || []);
    const hasNoAttachment = (mail.files || []).length === 0;
    const hasNeedsCheck = needsCheck.size > 0;
    const receivedAt = mail.receivedAt ? new Date(mail.receivedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '';

    const resolveFieldValue = (field: string): string => {
        if (draftValues && Object.prototype.hasOwnProperty.call(draftValues, field)) {
            return draftValues[field];
        }
        const raw = item[field];
        return raw === undefined || raw === null ? '' : String(raw);
    };

    const remainingNeedsCheckCount = Array.from(needsCheck).filter(
        (field) => resolveFieldValue(field).trim() === '',
    ).length;

    return (
        <div className="space-y-3">
            <div className="p-3 bg-indigo-50 rounded-xl text-xs font-bold text-slate-700 space-y-1">
                <div className="flex items-center gap-1 text-indigo-700 font-black"><Mail size={12} />받은 메일</div>
                <div>보낸 사람: {mail.from || '-'}</div>
                <div>제목: {mail.subject || '-'}</div>
                <div>받은 시각: {receivedAt || '-'}</div>
            </div>

            {mail.failed && (
                <div className="p-3 bg-rose-50 rounded-xl text-xs font-bold text-rose-700 flex items-center gap-2">
                    <AlertTriangle size={14} />메일을 자동으로 분석하지 못했습니다. 첨부된 메일 원본을 직접 확인하세요.
                </div>
            )}

            {(item.attachments || []).length > 0 && (
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/70">
                    <span className="text-[11px] font-black text-slate-500">
                        {onSelectAttachment
                            ? '첨부 문서 (PDF·그림·한글 클릭 시 왼쪽에 크게 표시)'
                            : '첨부 (눌러서 열기)'}
                    </span>
                    <ul className="mt-1.5 space-y-1.5">
                        {(item.attachments || []).map((att) => {
                            const note = fileNote(mail.files?.find((f) => f.name === att.name));
                            const attKey = getAttachmentKey
                                ? getAttachmentKey(att)
                                : String(att.url || att.id || att.name || '');
                            const canPreview = Boolean(onSelectAttachment && isPreviewableAttachment?.(att));
                            const isActive = Boolean(canPreview && activeAttachmentKey && attKey === activeAttachmentKey);

                            return (
                                <li key={attKey} className="text-xs font-bold">
                                    {canPreview ? (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <button
                                                type="button"
                                                data-testid="mail-attachment-preview-btn"
                                                aria-pressed={isActive}
                                                onClick={() => onSelectAttachment?.(att)}
                                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-left transition-colors ${
                                                    isActive
                                                        ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                                                        : 'bg-white text-slate-800 border-slate-200 hover:border-slate-400 hover:bg-slate-100'
                                                }`}
                                            >
                                                <Eye size={12} className={isActive ? 'text-sky-300 shrink-0' : 'text-blue-600 shrink-0'} />
                                                <span className="break-all">{att.name}</span>
                                                <span
                                                    className={`text-[10px] font-black px-1.5 py-0.5 rounded whitespace-nowrap ${
                                                        isActive
                                                            ? 'bg-sky-500/20 text-sky-200'
                                                            : 'bg-blue-50 text-blue-700'
                                                    }`}
                                                >
                                                    {isActive ? '왼쪽에 표시 중' : '왼쪽에 보기'}
                                                </span>
                                            </button>
                                            {att.url && (
                                                <a
                                                    href={att.url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 transition-colors whitespace-nowrap"
                                                >
                                                    <ExternalLink size={11} />
                                                    <span>새 탭</span>
                                                </a>
                                            )}
                                        </div>
                                    ) : (
                                        <a
                                            href={att.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            data-testid="mail-attachment-external-link"
                                            className="inline-flex items-center gap-1.5 text-blue-600 hover:underline"
                                        >
                                            <Paperclip size={12} className="shrink-0" />
                                            <span className="break-all">{att.name}</span>
                                            {onSelectAttachment && (
                                                <span className="inline-flex items-center gap-0.5 text-[10px] font-black text-slate-600 bg-slate-200/80 px-1.5 py-0.5 rounded no-underline whitespace-nowrap">
                                                    <span>새 탭 열기</span>
                                                    <ExternalLink size={10} />
                                                </span>
                                            )}
                                        </a>
                                    )}
                                    {note && (
                                        <div className={`mt-0.5 text-[11px] ${note.warn ? 'text-amber-600' : 'text-slate-400'}`}>
                                            {note.text}
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}

            {hasNoAttachment ? (
                <div role="note" className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
                    <div className="flex items-center gap-1.5 font-black text-amber-800">
                        <AlertTriangle size={14} className="shrink-0" />
                        <span>의뢰서 파일이 첨부되지 않았어요.</span>
                    </div>
                    <p className="font-bold leading-relaxed text-amber-800/90">
                        메일 본문에서도 항목을 찾지 못했습니다. 보낸 기관에 의뢰서 파일(HWP·PDF)을 첨부해 다시 보내달라고 요청하세요. 본문에 '성명: 홍길동'처럼 항목을 적어 보내도 읽을 수 있습니다.
                    </p>
                </div>
            ) : hasNeedsCheck ? (
                <div role="note" className="px-3 py-2 bg-amber-50/70 border border-amber-200/80 rounded-xl text-xs font-bold text-amber-800 leading-relaxed">
                    메일이 읽히려면: 의뢰서 파일(HWP·HWPX·PDF)을 첨부하거나, 본문에 '성명: / 생년월일: / 연락처: / 의뢰기관: / 의뢰사유:'처럼 항목을 적어 보내주세요.
                </div>
            ) : null}

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/70">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <span className="text-[11px] font-black text-slate-600">
                        {onFieldChange
                            ? '접수 항목 대조 · 못 읽은 칸은 왼쪽 원본을 보고 직접 입력하세요'
                            : '자동으로 읽은 항목 · 등록 전에 원본과 대조하세요'}
                    </span>
                    {onFieldChange && hasNeedsCheck && (
                        <span
                            className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                                remainingNeedsCheckCount > 0
                                    ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                    : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            }`}
                        >
                            {remainingNeedsCheckCount > 0
                                ? `수기 확인 필요 ${remainingNeedsCheckCount}건`
                                : '빈 항목 입력됨'}
                        </span>
                    )}
                </div>
                <table className="w-full mt-1 text-xs">
                    <tbody>
                        {FIELD_LABELS.map(([field, label]) => {
                            const rawValue = item[field];
                            const ocrString = rawValue === undefined || rawValue === null ? '' : String(rawValue);
                            const currentValue = resolveFieldValue(field);
                            const evidence = mail.evidence?.[field];
                            const missing = currentValue.trim() === '';
                            const hasDraftOverride = Boolean(
                                draftValues && Object.prototype.hasOwnProperty.call(draftValues, field),
                            );
                            const isManuallyEdited = hasDraftOverride && currentValue !== ocrString && !missing;
                            const isFlaggedMissing = missing && needsCheck.has(field);

                            if (!onFieldChange) {
                                return (
                                    <tr key={field} className="border-t border-slate-100 align-top">
                                        <th className="py-1 pr-2 text-left font-black text-slate-500 whitespace-nowrap">{label}</th>
                                        <td className="py-1 font-bold text-slate-800 whitespace-pre-wrap">
                                            {missing
                                                ? <span className={needsCheck.has(field) ? 'text-amber-600' : 'text-slate-300'}>{needsCheck.has(field) ? '찾지 못함 · 확인 필요' : '-'}</span>
                                                : currentValue}
                                            {!missing && evidence && (
                                                <div className="text-[10px] font-medium text-slate-400 whitespace-pre-wrap">근거({evidence.source}): {evidence.text}</div>
                                            )}
                                        </td>
                                    </tr>
                                );
                            }

                            const inputToneClass = isFlaggedMissing
                                ? 'border-amber-300 bg-amber-50/70 text-slate-900 placeholder:text-amber-700/70 focus:border-amber-500 focus:bg-white'
                                : isManuallyEdited
                                    ? 'border-sky-400 bg-sky-50/40 text-slate-900 focus:border-sky-600 focus:bg-white'
                                    : 'border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:border-slate-500';

                            return (
                                <tr key={field} className="border-t border-slate-200/70 align-top">
                                    <th className="py-1.5 pr-2.5 text-left font-black text-slate-600 whitespace-nowrap w-24">
                                        <label htmlFor={`mail-intake-${item.id || 'row'}-${field}`} className="cursor-pointer">
                                            {label}
                                        </label>
                                    </th>
                                    <td className="py-1.5 font-bold text-slate-800">
                                        {field === 'gender' ? (
                                            <select
                                                id={`mail-intake-${item.id || 'row'}-${field}`}
                                                name={field}
                                                aria-label={label}
                                                data-testid={`mail-field-input-${field}`}
                                                value={currentValue}
                                                onChange={(e) => onFieldChange(field, e.target.value)}
                                                className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-bold outline-none transition-colors ${inputToneClass}`}
                                            >
                                                <option value="">{isFlaggedMissing ? '찾지 못함 · 성별 선택' : '선택 안 함'}</option>
                                                {currentValue && !STANDARD_GENDERS.includes(currentValue) && (
                                                    <option value={currentValue}>{currentValue}</option>
                                                )}
                                                {STANDARD_GENDERS.map((opt) => (
                                                    <option key={opt} value={opt}>{opt}</option>
                                                ))}
                                            </select>
                                        ) : field === 'reason' ? (
                                            <textarea
                                                id={`mail-intake-${item.id || 'row'}-${field}`}
                                                name={field}
                                                aria-label={label}
                                                data-testid={`mail-field-input-${field}`}
                                                rows={2}
                                                value={currentValue}
                                                placeholder={
                                                    isFlaggedMissing
                                                        ? '찾지 못함 · 왼쪽 원본을 보고 직접 입력'
                                                        : FIELD_PLACEHOLDERS[field] || ''
                                                }
                                                onChange={(e) => onFieldChange(field, e.target.value)}
                                                className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-bold outline-none transition-colors resize-y ${inputToneClass}`}
                                            />
                                        ) : (
                                            <input
                                                id={`mail-intake-${item.id || 'row'}-${field}`}
                                                type="text"
                                                name={field}
                                                aria-label={label}
                                                data-testid={`mail-field-input-${field}`}
                                                value={currentValue}
                                                placeholder={
                                                    isFlaggedMissing
                                                        ? '찾지 못함 · 왼쪽 원본을 보고 직접 입력'
                                                        : FIELD_PLACEHOLDERS[field] || ''
                                                }
                                                onChange={(e) => onFieldChange(field, e.target.value)}
                                                className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-bold outline-none transition-colors ${inputToneClass}`}
                                            />
                                        )}
                                        <div className="flex flex-wrap items-center gap-2 mt-0.5">
                                            {isFlaggedMissing && (
                                                <span className="text-[10px] font-black text-amber-600">
                                                    찾지 못함 · 확인 필요
                                                </span>
                                            )}
                                            {isManuallyEdited && (
                                                <span className="text-[10px] font-black text-sky-700">
                                                    수기 입력됨
                                                </span>
                                            )}
                                            {ocrString.trim() !== '' && evidence && (
                                                <span className="text-[10px] font-medium text-slate-400 whitespace-pre-wrap">
                                                    근거({evidence.source}): {evidence.text}
                                                </span>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default MailReferralDetails;
