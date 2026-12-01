import React from 'react';
import { AlertTriangle, Mail, Paperclip } from 'lucide-react';

interface MailFile {
    name: string;
    format?: string;
    analysed?: boolean;
    locked?: boolean;
    needsManualReview?: boolean;
    passwordSource?: 'subject' | 'body' | 'filename' | null;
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

const PASSWORD_SOURCE_LABELS = { subject: '메일 제목', body: '메일 본문', filename: '파일 이름' };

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
