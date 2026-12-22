import React from 'react';
import { Activity, Flame, Moon, ShieldAlert, Brain } from 'lucide-react';
import {
    extractNestedScaleMap,
    formatBepsiKScoreDisplay,
    resolveBepsiKJudgment,
    resolveCape15Evaluation,
    resolveCesdEvaluation,
    resolveSbqrEvaluation,
    resolveSingleScaleEvaluation,
} from '../../utils/surveyDisplay';

interface SurveyScaleResultsSectionProps {
    item: Record<string, any>;
    detailAssessment?: Record<string, any> | null;
    variant?: 'compact' | 'expanded';
    getAssessmentTitle: (scaleId?: string) => {
        name: string;
        icon: any;
        color: string;
        bg: string;
    };
}

export const SurveyScaleResultsSection: React.FC<SurveyScaleResultsSectionProps> = ({
    item,
    detailAssessment,
    variant = 'compact',
    getAssessmentTitle,
}) => {
    const isExpanded = variant === 'expanded';
    const nestedMap = extractNestedScaleMap(detailAssessment);
    const phq = nestedMap['phq-9'];
    const gad = nestedMap['gad-7'];
    const isi = nestedMap['isi-k'];
    const bepsi = nestedMap['bepsi-k'];
    const sbqr = nestedMap['sbq-r'];
    const cape = nestedMap['cape-15'];
    const cesd = nestedMap['ces-d'];

    const presentMultiScales = [phq, gad, isi, bepsi, sbqr, cape, cesd].filter(Boolean);
    const hasMultiScales =
        Boolean(phq && gad && isi && bepsi && sbqr)
        || (String(item?.assessmentId || '').toLowerCase() === 'icheon-screening-23' && presentMultiScales.length > 0)
        || presentMultiScales.length >= 2;

    if (hasMultiScales) {
        const cardPad = isExpanded ? 'p-4 rounded-2xl' : 'p-3 rounded-xl';
        const scoreCls = isExpanded ? 'text-3xl font-black' : 'text-xl font-black';
        const badgePad = isExpanded ? 'px-2.5 py-1.5 rounded-lg' : 'px-2 py-1 rounded-lg';

        const bepsiDisplay = bepsi ? formatBepsiKScoreDisplay(bepsi, null) : null;
        const bepsiJudgment = bepsi ? resolveBepsiKJudgment(bepsi, null) : null;
        const sbqrEval = sbqr ? resolveSbqrEvaluation(sbqr, null) : null;
        const capeEval = cape ? resolveCape15Evaluation(cape, null) : null;
        const cesdEval = cesd ? resolveCesdEvaluation(cesd, null) : null;

        return (
            <div className={isExpanded ? 'space-y-4' : 'space-y-3'}>
                <div className={`flex items-center justify-between ${isExpanded ? 'pb-2 border-b border-slate-200' : 'pb-1.5 border-b border-slate-100'}`}>
                    <span className={isExpanded ? 'text-sm font-black text-slate-800' : 'text-xs font-bold text-slate-700'}>
                        선별검사 도메인별 종합 결과
                    </span>
                    <span className={`${isExpanded ? 'text-xs px-2.5 py-1 rounded-lg' : 'text-[10px] px-2 py-0.5 rounded-md'} font-bold bg-indigo-100 text-indigo-800`}>
                        {presentMultiScales.length}개 도메인 완료
                    </span>
                </div>
                <div className={`grid grid-cols-1 ${isExpanded ? 'sm:grid-cols-2 lg:grid-cols-3 gap-4' : 'md:grid-cols-2 lg:grid-cols-3 gap-2.5'}`}>
                    {phq && (
                        <div className={`${cardPad} border border-blue-200 bg-gradient-to-br from-blue-50/70 to-white shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                    <Activity className="w-4 h-4 text-blue-600" />
                                    우울 건강선별 (PHQ-9)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 bg-blue-100 text-blue-800 rounded">9문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5">
                                <span className={`${scoreCls} text-slate-900`}>{phq.totalScore ?? '-'}</span>
                                <span className="text-xs text-slate-500 font-bold">점</span>
                            </div>
                            <div className={`text-xs font-bold text-blue-700 bg-blue-50 ${badgePad} border border-blue-100`}>
                                판정: {phq.severity || phq.resultLabel || '평가 완료'}
                            </div>
                        </div>
                    )}

                    {gad && (
                        <div className={`${cardPad} border border-emerald-200 bg-gradient-to-br from-emerald-50/70 to-white shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                    <Activity className="w-4 h-4 text-emerald-600" />
                                    불안 선별도구 (GAD-7)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 bg-emerald-100 text-emerald-800 rounded">7문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5">
                                <span className={`${scoreCls} text-slate-900`}>{gad.totalScore ?? '-'}</span>
                                <span className="text-xs text-slate-500 font-bold">점</span>
                            </div>
                            <div className={`text-xs font-bold text-emerald-700 bg-emerald-50 ${badgePad} border border-emerald-100`}>
                                판정: {gad.severity || gad.resultLabel || '평가 완료'}
                            </div>
                        </div>
                    )}

                    {isi && (
                        <div className={`${cardPad} border border-indigo-200 bg-gradient-to-br from-indigo-50/70 to-white shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                    <Moon className="w-4 h-4 text-indigo-600" />
                                    불면증 심각도 (ISI-K)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 bg-indigo-100 text-indigo-800 rounded">7문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5">
                                <span className={`${scoreCls} text-slate-900`}>{isi.totalScore ?? '-'}</span>
                                <span className="text-xs text-slate-500 font-bold">점</span>
                            </div>
                            <div className={`text-xs font-bold text-indigo-700 bg-indigo-50 ${badgePad} border border-indigo-100`}>
                                판정: {isi.severity || isi.resultLabel || '평가 완료'}
                            </div>
                        </div>
                    )}

                    {bepsi && bepsiDisplay && bepsiJudgment && (
                        <div className={`${cardPad} border border-amber-200 bg-gradient-to-br from-amber-50/70 to-white shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-black text-amber-900 flex items-center gap-1.5">
                                    <Flame className="w-4 h-4 text-amber-600" />
                                    스트레스 척도 (BEPSI-K)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded">5문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5 flex-wrap">
                                <span className={`${scoreCls} text-amber-700`}>{bepsiDisplay.meanValueOnly}</span>
                                <span className="text-xs text-amber-800 font-bold">점 (평균 점수)</span>
                                <span className="text-[11px] text-slate-500 ml-auto font-medium">
                                    [합계: {bepsiDisplay.totalLabel}]
                                </span>
                            </div>
                            <div className={`text-xs font-bold ${bepsiJudgment.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-amber-800 bg-amber-50 border-amber-100'} ${badgePad} border`}>
                                판정: {bepsiJudgment.label}
                            </div>
                        </div>
                    )}

                    {sbqr && sbqrEval && (
                        <div className={`${cardPad} border ${sbqrEval.isHighRisk ? 'border-rose-300 bg-gradient-to-br from-rose-50/80 to-white' : 'border-purple-200 bg-gradient-to-br from-purple-50/70 to-white'} shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className={`text-xs font-black ${sbqrEval.isHighRisk ? 'text-rose-900' : 'text-purple-900'} flex items-center gap-1.5`}>
                                    <ShieldAlert className={`w-4 h-4 ${sbqrEval.isHighRisk ? 'text-rose-600' : 'text-purple-600'}`} />
                                    자살행동 선별 (SBQ-R)
                                </span>
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 ${sbqrEval.isHighRisk ? 'bg-rose-100 text-rose-800' : 'bg-purple-100 text-purple-800'} rounded`}>4문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5">
                                <span className={`${scoreCls} ${sbqrEval.isHighRisk ? 'text-rose-900' : 'text-purple-900'}`}>{sbqrEval.scoreValueText}</span>
                                <span className={`text-xs ${sbqrEval.isHighRisk ? 'text-rose-700' : 'text-purple-600'} font-bold`}>{sbqrEval.scoreUnitText}</span>
                            </div>
                            <div className={`text-xs font-bold ${sbqrEval.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-purple-700 bg-purple-50 border-purple-100'} ${badgePad} border flex items-center justify-between gap-2`}>
                                <span>{sbqrEval.judgmentPrefix}: {sbqrEval.judgmentLabel}</span>
                                <span className="text-[10px] text-slate-400 font-normal shrink-0">{sbqrEval.footnote}</span>
                            </div>
                        </div>
                    )}

                    {cape && capeEval && (
                        <div className={`${cardPad} border border-violet-200 bg-gradient-to-br from-violet-50/70 to-white shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                    <Brain className="w-4 h-4 text-violet-600" />
                                    정신병리 선별 (CAPE-15)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 bg-violet-100 text-violet-800 rounded">15문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5 flex-wrap">
                                <span className={`${scoreCls} text-slate-900`}>{capeEval.scoreValueText}</span>
                                <span className="text-xs text-slate-600 font-bold">{capeEval.scoreUnitText}</span>
                                {capeEval.subScoreText && (
                                    <span className="text-[11px] text-slate-500 ml-auto font-medium">{capeEval.subScoreText}</span>
                                )}
                            </div>
                            <div className={`text-xs font-bold ${capeEval.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-violet-800 bg-violet-50 border-violet-100'} ${badgePad} border`}>
                                {capeEval.judgmentPrefix}: {capeEval.judgmentLabel}
                            </div>
                        </div>
                    )}

                    {cesd && cesdEval && (
                        <div className={`${cardPad} border border-cyan-200 bg-gradient-to-br from-cyan-50/70 to-white shadow-sm`}>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                                    <Activity className="w-4 h-4 text-cyan-700" />
                                    우울 역학 척도 (CES-D)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 bg-cyan-100 text-cyan-800 rounded">20문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-1.5">
                                <span className={`${scoreCls} text-slate-900`}>{cesdEval.scoreValueText}</span>
                                <span className="text-xs text-slate-500 font-bold">{cesdEval.scoreUnitText}</span>
                            </div>
                            <div className={`text-xs font-bold ${cesdEval.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-cyan-800 bg-cyan-50 border-cyan-100'} ${badgePad} border`}>
                                {cesdEval.judgmentPrefix}: {cesdEval.judgmentLabel}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        );
    }

    const scaleId = String(item?.assessmentId || detailAssessment?.assessmentId || '').toLowerCase();
    const titleMeta = getAssessmentTitle(item?.assessmentId || detailAssessment?.assessmentId);
    const TitleIcon = titleMeta.icon || Activity;
    const evalView = resolveSingleScaleEvaluation(scaleId, item, detailAssessment);
    const isBepsi = evalView.scaleId === 'bepsi-k';
    const bepsiDisplay = isBepsi ? formatBepsiKScoreDisplay(item, detailAssessment) : null;
    const badgeColorCls = evalView.isHighRisk
        ? 'text-rose-800 bg-rose-50 border-rose-200'
        : 'text-slate-800 bg-slate-100 border-slate-200';

    return (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className={`${isExpanded ? 'p-5 rounded-2xl' : 'p-3 rounded-xl'} border ${evalView.isHighRisk ? 'border-rose-300 bg-gradient-to-br from-rose-50/60 to-white' : 'border-slate-200 bg-gradient-to-br from-slate-50 to-white'}`}>
                <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                        <TitleIcon className={`w-4 h-4 ${evalView.isHighRisk ? 'text-rose-600' : titleMeta.color}`} />
                        {titleMeta.name}
                    </span>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${evalView.isHighRisk ? 'bg-rose-100 text-rose-800' : 'bg-slate-200 text-slate-700'}`}>
                        검사 완료
                    </span>
                </div>

                <div className="flex items-baseline gap-3 my-1.5 flex-wrap">
                    <span className={`${isExpanded ? 'text-3xl' : 'text-2xl'} font-black ${isBepsi ? 'text-amber-700' : evalView.isHighRisk ? 'text-rose-900' : 'text-slate-900'}`}>
                        {evalView.scoreValueText}
                    </span>
                    <span className={`text-xs font-bold ${isBepsi ? 'text-amber-800' : 'text-slate-500'}`}>
                        {evalView.scoreUnitText}
                    </span>
                    {evalView.subScoreText && (
                        <span className="text-xs font-semibold text-slate-500 ml-2">
                            {evalView.subScoreText}
                        </span>
                    )}
                </div>

                <div className={`mt-1.5 text-xs font-bold px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 ${badgeColorCls}`}>
                    <span>
                        {evalView.judgmentPrefix}: {evalView.judgmentLabel}
                    </span>
                    <span className="text-[10px] text-slate-500 font-normal shrink-0">
                        {evalView.footnote}
                    </span>
                </div>
            </div>

            {isBepsi && bepsiDisplay ? (
                <div className={`${isExpanded ? 'p-5 rounded-2xl' : 'p-3 rounded-xl'} border border-amber-200 bg-amber-50/40`}>
                    <span className="text-xs font-black text-amber-900 block mb-1">
                        스트레스 척도 (BEPSI-K) 세부 지표
                    </span>
                    <p className="text-xs text-slate-600 leading-relaxed mb-2">
                        BEPSI-K 척도는 5개 문항의 단순 합계(총점)와 1~5점 척도 환산 평균 점수를 분별하여 평가합니다.
                    </p>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="bg-white p-2 rounded-lg border border-amber-200/70">
                            <span className="text-[10px] text-slate-400 block">문항 합계 (Raw)</span>
                            <strong className="text-slate-800 font-bold">{bepsiDisplay.totalLabel}</strong>
                        </div>
                        <div className="bg-white p-2 rounded-lg border border-amber-200/70">
                            <span className="text-[10px] text-slate-400 block">평균 점수 (Mean)</span>
                            <strong className="text-amber-700 font-bold">{bepsiDisplay.meanLabel}</strong>
                        </div>
                    </div>
                </div>
            ) : (
                <div className={`${isExpanded ? 'p-5 rounded-2xl' : 'p-3 rounded-xl'} border border-slate-200 bg-slate-50/50 flex flex-col justify-center`}>
                    <span className="text-xs font-bold text-slate-700 block mb-1">
                        문항 응답 세부 내역
                    </span>
                    <p className="text-xs text-slate-500 leading-relaxed">
                        기관 공문 서식의 A4 선별결과지 리포트 PDF에 전 문항의 응답 레이블 및 합산 점수가 안전하게 출력되어 첨부되었습니다.
                    </p>
                </div>
            )}
        </div>
    );
};
