import React, { useEffect, useState } from 'react';
import { Download, Send, X } from 'lucide-react';
import { mhisApi } from '../assets/assetApi';
import { ACTION_LABEL, MhisPrepared, MhisTemplate, helperLink } from './mhisTypes';

const MhisFillButton: React.FC<{ referralId: string }> = ({ referralId }) => {
    const [open, setOpen] = useState(false);
    const [templates, setTemplates] = useState<MhisTemplate[]>([]);
    const [prepared, setPrepared] = useState<MhisPrepared | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!open) return;
        setPrepared(null);
        setError('');
        mhisApi('/templates').then(list => setTemplates(list.data)).catch((e: Error) => setError(e.message));
    }, [open]);

    const prepare = async (template: MhisTemplate) => {
        setError('');
        try { setPrepared((await mhisApi('/jobs', 'POST', { templateId: template.id, referralId })).data); } catch (e: any) { setError(e.message); }
    };
    const callOff = async () => {
        await mhisApi('/jobs/mine', 'DELETE').catch(() => undefined);
        setOpen(false);
    };

    return (
        <>
            <button
                type="button"
                disabled
                title="MHIS에 채우기 기능은 현재 준비 중입니다."
                className="flex items-center gap-1 px-2 py-1 bg-slate-100 text-slate-400 border border-slate-200 rounded font-medium text-xs cursor-not-allowed shrink-0 whitespace-nowrap"
            >
                <Send size={14} className="shrink-0" />
                <span>MHIS에 채우기</span>
                <span className="text-[11px] font-normal">(준비 중)</span>
            </button>
            {open && (
                <div className="fixed inset-0 z-[80] bg-slate-900/40 flex items-center justify-center p-4" role="dialog" aria-label="MHIS에 채우기">
                    <div className="bg-white rounded-lg border border-slate-200 shadow-md w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-4">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <h3 className="text-base font-bold text-slate-900">MHIS에 채우기</h3>
                                <p className="text-xs font-normal text-slate-500 mt-1">PC 도우미가 MHIS 칸을 차례로 채웁니다. 저장은 직접 확인한 뒤 누르세요.</p>
                            </div>
                            <button type="button" onClick={() => setOpen(false)} aria-label="닫기" className="p-1 text-slate-500 hover:text-slate-800 rounded"><X size={18} /></button>
                        </div>
                        {error && <p className="text-xs font-semibold text-rose-700" role="alert">{error}</p>}

                        {!prepared && (
                            <div className="space-y-2">
                                <p className="text-xs font-semibold text-slate-700">어느 화면에 채울까요?</p>
                                <div className="flex flex-wrap gap-2">
                                    {templates.map(t => (
                                        <button key={t.id} type="button" onClick={() => prepare(t)} className="px-4 py-2 rounded bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold disabled:opacity-40 transition-colors" disabled={t.steps.length === 0}>
                                            {t.name}{t.steps.length === 0 ? ' (칸 순서 없음)' : ''}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {prepared && (
                            <div className="space-y-3">
                                <p className="text-sm font-semibold text-slate-900">{prepared.title}</p>
                                {prepared.missing.length > 0 && <p className="text-xs font-medium text-amber-800">의뢰에 값이 없어 비워 두는 칸: {prepared.missing.join(', ')}</p>}
                                <ol className="max-h-64 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-200" aria-label="채울 내용">
                                    {prepared.steps.map((step, index) => (
                                        <li key={index} className="px-3 py-2 text-xs flex gap-3">
                                            <span className="w-6 text-slate-400 tabular-nums">{index + 1}</span>
                                            <span className="w-28 shrink-0 font-semibold text-slate-700">{step.label}</span>
                                            <span className={step.action === 'fill' && step.value ? 'text-slate-900 break-all' : 'text-slate-400'}>{step.action === 'fill' ? step.value || '(값 없음)' : ACTION_LABEL[step.action]}</span>
                                        </li>
                                    ))}
                                </ol>
                                <ol className="text-xs text-slate-600 list-decimal pl-5 space-y-1">
                                    <li>PC 도우미가 켜져 있지 않으면 아래에서 내려받아 실행하세요. (하루에 한 번이면 됩니다)</li>
                                    <li>MHIS에 로그인·인증한 뒤 해당 화면을 열고 첫 칸을 누르세요.</li>
                                    <li>F8을 누르면 한 칸씩, F9를 누르면 "직접 입력" 칸 앞까지 한 번에 채웁니다.</li>
                                    <li>내용을 눈으로 확인하고 MHIS에서 직접 저장하세요.</li>
                                </ol>
                                <p className="text-xs text-slate-500">준비한 내용은 30분 동안만 서버에 머물고, 도우미가 한 번 가져가면 지워집니다.</p>
                                <div className="flex flex-wrap gap-2">
                                    <a href={helperLink()} download="mhis-fill-helper.bat" className="px-4 py-2 rounded bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold flex items-center gap-2 transition-colors"><Download size={14} />PC 도우미 내려받기</a>
                                    <button type="button" onClick={() => setPrepared(null)} className="px-4 py-2 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors">다른 화면 고르기</button>
                                    <button type="button" onClick={callOff} className="px-4 py-2 rounded bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-semibold transition-colors">준비 취소</button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </>
    );
};

export default MhisFillButton;
