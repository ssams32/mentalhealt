import React from 'react';
import { AlertTriangle, Mail, Paperclip } from 'lucide-react';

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

interface MailReferralItem {
    mail: MailInfo;
    attachments?: { name: string; url?: string }[];
    [field: string]: any;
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

const PASSWORD_SOURCE_LABELS = { subject: '메일 제목', body: '메일 본문', filename: '파일 이름', attachment: '첨부 문서' };

function fileNote(file?: MailFile): { text: string; warn: boolean } | null {
    if (!file) return null;
    if (file.locked) return { text: '암호를 풀지 못했습니다. 메일 본문에서 암호를 확인하세요.', warn: true };
    if (!file.analysed) return { text: '원본만 보관 (자동 분석 안 함)', warn: true };
    if (file.needsManualReview) return { text: '읽어 낸 글자가 적습니다. 원본을 확인하세요.', warn: true };
    if (file.passwordSource) return { text: `${PASSWORD_SOURCE_LABELS[file.passwordSource]}에 적힌 암호로 열었습니다.`, warn: false };
    return null;
}

const MailReferralDetails: React.FC<{ item: MailReferralItem }> = ({ item }) => {
    const { mail } = item;
    const needsCheck = new Set(mail.needsCheck || []);
    const hasNoAttachment = (mail.files || []).length === 0;
    const hasNeedsCheck = needsCheck.size > 0;
    const receivedAt = mail.receivedAt ? new Date(mail.receivedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '';

    return (
        <div className="mt-3 space-y-3">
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
                <div className="p-3 bg-slate-50 rounded-xl">
                    <span className="text-[10px] font-black text-slate-400">첨부 (눌러서 열기)</span>
                    <ul className="mt-1 space-y-1">
                        {(item.attachments || []).map(att => {
                            const note = fileNote(mail.files?.find(f => f.name === att.name));
                            return (
                                <li key={att.url || att.name} className="text-xs font-bold">
                                    <a href={att.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-600 hover:underline">
                                        <Paperclip size={12} />{att.name}
                                    </a>
                                    {note && <span className={`ml-2 ${note.warn ? 'text-amber-600' : 'text-slate-400'}`}>{note.text}</span>}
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

            <div className="p-3 bg-slate-50 rounded-xl">
                <span className="text-[10px] font-black text-slate-400">자동으로 읽은 항목 · 등록 전에 원본과 대조하세요</span>
                <table className="w-full mt-1 text-xs">
                    <tbody>
                        {FIELD_LABELS.map(([field, label]) => {
                            const value = item[field];
                            const evidence = mail.evidence?.[field];
                            const missing = value === undefined || value === null || value === '';
                            return (
                                <tr key={field} className="border-t border-slate-100 align-top">
                                    <th className="py-1 pr-2 text-left font-black text-slate-500 whitespace-nowrap">{label}</th>
                                    <td className="py-1 font-bold text-slate-800 whitespace-pre-wrap">
                                        {missing
                                            ? <span className={needsCheck.has(field) ? 'text-amber-600' : 'text-slate-300'}>{needsCheck.has(field) ? '찾지 못함 · 확인 필요' : '-'}</span>
                                            : String(value)}
                                        {!missing && evidence && (
                                            <div className="text-[10px] font-medium text-slate-400 whitespace-pre-wrap">근거({evidence.source}): {evidence.text}</div>
                                        )}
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
