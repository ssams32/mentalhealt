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
        const cardPad = isExpanded ? 'p-4 rounded-lg' : 'p-3 rounded-lg';
        const scoreCls = isExpanded ? 'text-2xl font-bold tabular-nums' : 'text-xl font-bold tabular-nums';
        const badgePad = 'px-3 py-2 rounded';

        const bepsiDisplay = bepsi ? formatBepsiKScoreDisplay(bepsi, null) : null;
        const bepsiJudgment = bepsi ? resolveBepsiKJudgment(bepsi, null) : null;
        const sbqrEval = sbqr ? resolveSbqrEvaluation(sbqr, null) : null;
        const capeEval = cape ? resolveCape15Evaluation(cape, null) : null;
        const cesdEval = cesd ? resolveCesdEvaluation(cesd, null) : null;

        return (
            <div className={isExpanded ? 'space-y-4' : 'space-y-3'}>
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <span className={isExpanded ? 'text-sm font-bold text-slate-900' : 'text-xs font-bold text-slate-800'}>
                        선별검사 도메인별 종합 결과
                    </span>
                    <span className="text-xs px-2 py-1 rounded font-semibold bg-teal-50 text-teal-800 border border-teal-200 tabular-nums">
                        {presentMultiScales.length}개 도메인 완료
                    </span>
                </div>
                <div className={`grid grid-cols-1 ${isExpanded ? 'sm:grid-cols-2 lg:grid-cols-3 gap-4' : 'md:grid-cols-2 lg:grid-cols-3 gap-3'}`}>
                    {phq && (
                        <div className={`${cardPad} border border-slate-200 bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
                                    <Activity className="w-4 h-4 shrink-0" />
                                    <span>우울 건강선별 (PHQ-9)</span>
                                </span>
                                <span className="text-[11px] font-semibold px-2 py-1 bg-slate-100 text-slate-700 rounded">9문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2">
                                <span className={`${scoreCls} text-slate-900`}>{phq.totalScore ?? '-'}</span>
                                <span className="text-xs text-slate-500 font-semibold">점</span>
                            </div>
                            <div className={`text-xs font-semibold text-slate-800 bg-slate-50 ${badgePad} border border-slate-200`}>
                                판정: {phq.severity || phq.resultLabel || '평가 완료'}
                            </div>
                        </div>
                    )}

                    {gad && (
                        <div className={`${cardPad} border border-slate-200 bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
                                    <Activity className="w-4 h-4 shrink-0" />
                                    <span>불안 선별도구 (GAD-7)</span>
                                </span>
                                <span className="text-[11px] font-semibold px-2 py-1 bg-slate-100 text-slate-700 rounded">7문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2">
                                <span className={`${scoreCls} text-slate-900`}>{gad.totalScore ?? '-'}</span>
                                <span className="text-xs text-slate-500 font-semibold">점</span>
                            </div>
                            <div className={`text-xs font-semibold text-slate-800 bg-slate-50 ${badgePad} border border-slate-200`}>
                                판정: {gad.severity || gad.resultLabel || '평가 완료'}
                            </div>
                        </div>
                    )}

                    {isi && (
                        <div className={`${cardPad} border border-slate-200 bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
                                    <Moon className="w-4 h-4 shrink-0" />
                                    <span>불면증 심각도 (ISI-K)</span>
                                </span>
                                <span className="text-[11px] font-semibold px-2 py-1 bg-slate-100 text-slate-700 rounded">7문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2">
                                <span className={`${scoreCls} text-slate-900`}>{isi.totalScore ?? '-'}</span>
                                <span className="text-xs text-slate-500 font-semibold">점</span>
                            </div>
                            <div className={`text-xs font-semibold text-slate-800 bg-slate-50 ${badgePad} border border-slate-200`}>
                                판정: {isi.severity || isi.resultLabel || '평가 완료'}
                            </div>
                        </div>
                    )}

                    {bepsi && bepsiDisplay && bepsiJudgment && (
                        <div className={`${cardPad} border ${bepsiJudgment.isHighRisk ? 'border-rose-300 border-l-4 border-l-rose-600' : 'border-slate-200'} bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
                                    <Flame className="w-4 h-4 shrink-0" />
                                    <span>스트레스 척도 (BEPSI-K)</span>
                                </span>
                                <span className="text-[11px] font-semibold px-2 py-1 bg-slate-100 text-slate-700 rounded">5문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2 flex-wrap tabular-nums">
                                <span className={`${scoreCls} text-slate-900`}>{bepsiDisplay.meanValueOnly}</span>
                                <span className="text-xs text-slate-600 font-semibold">점 (평균 점수)</span>
                                <span className="text-[11px] text-slate-500 ml-auto font-medium">
                                    합계: {bepsiDisplay.totalLabel}
                                </span>
                            </div>
                            <div className={`text-xs font-semibold ${bepsiJudgment.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-slate-800 bg-slate-50 border-slate-200'} ${badgePad} border`}>
                                판정: {bepsiJudgment.label}
                            </div>
                        </div>
                    )}

                    {sbqr && sbqrEval && (
                        <div className={`${cardPad} border ${sbqrEval.isHighRisk ? 'border-rose-300 border-l-4 border-l-rose-600' : 'border-slate-200'} bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className={`text-xs font-bold ${sbqrEval.isHighRisk ? 'text-rose-800' : 'text-slate-800'} flex items-center gap-2`}>
                                    <ShieldAlert className="w-4 h-4 shrink-0" />
                                    <span>자살행동 선별 (SBQ-R)</span>
                                </span>
                                <span className={`text-[11px] font-semibold px-2 py-1 ${sbqrEval.isHighRisk ? 'bg-rose-50 text-rose-800' : 'bg-slate-100 text-slate-700'} rounded`}>4문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2">
                                <span className={`${scoreCls} ${sbqrEval.isHighRisk ? 'text-rose-800' : 'text-slate-900'}`}>{sbqrEval.scoreValueText}</span>
                                <span className={`text-xs ${sbqrEval.isHighRisk ? 'text-rose-700' : 'text-slate-600'} font-semibold`}>{sbqrEval.scoreUnitText}</span>
                            </div>
                            <div className={`text-xs font-semibold ${sbqrEval.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-slate-800 bg-slate-50 border-slate-200'} ${badgePad} border flex items-center justify-between gap-2`}>
                                <span>{sbqrEval.judgmentPrefix}: {sbqrEval.judgmentLabel}</span>
                                <span className="text-[11px] text-slate-500 font-normal shrink-0">{sbqrEval.footnote}</span>
                            </div>
                        </div>
                    )}

                    {cape && capeEval && (
                        <div className={`${cardPad} border ${capeEval.isHighRisk ? 'border-rose-300 border-l-4 border-l-rose-600' : 'border-slate-200'} bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
                                    <Brain className="w-4 h-4 shrink-0" />
                                    <span>정신병리 선별 (CAPE-15)</span>
                                </span>
                                <span className="text-[11px] font-semibold px-2 py-1 bg-slate-100 text-slate-700 rounded">15문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2 flex-wrap">
                                <span className={`${scoreCls} text-slate-900`}>{capeEval.scoreValueText}</span>
                                <span className="text-xs text-slate-600 font-semibold">{capeEval.scoreUnitText}</span>
                                {capeEval.subScoreText && (
                                    <span className="text-[11px] text-slate-500 ml-auto font-medium tabular-nums">{capeEval.subScoreText}</span>
                                )}
                            </div>
                            <div className={`text-xs font-semibold ${capeEval.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-slate-800 bg-slate-50 border-slate-200'} ${badgePad} border`}>
                                {capeEval.judgmentPrefix}: {capeEval.judgmentLabel}
                            </div>
                        </div>
                    )}

                    {cesd && cesdEval && (
                        <div className={`${cardPad} border ${cesdEval.isHighRisk ? 'border-rose-300 border-l-4 border-l-rose-600' : 'border-slate-200'} bg-white`}>
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-800 flex items-center gap-2">
                                    <Activity className="w-4 h-4 shrink-0" />
                                    <span>우울 역학 척도 (CES-D)</span>
                                </span>
                                <span className="text-[11px] font-semibold px-2 py-1 bg-slate-100 text-slate-700 rounded">20문항</span>
                            </div>
                            <div className="flex items-baseline gap-2 my-2">
                                <span className={`${scoreCls} text-slate-900`}>{cesdEval.scoreValueText}</span>
                                <span className="text-xs text-slate-500 font-semibold">{cesdEval.scoreUnitText}</span>
                            </div>
                            <div className={`text-xs font-semibold ${cesdEval.isHighRisk ? 'text-rose-800 bg-rose-50 border-rose-200' : 'text-slate-800 bg-slate-50 border-slate-200'} ${badgePad} border`}>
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
        : 'text-slate-800 bg-slate-50 border-slate-200';

    return (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className={`${isExpanded ? 'p-5 rounded-lg' : 'p-4 rounded-lg'} border ${evalView.isHighRisk ? 'border-rose-300 border-l-4 border-l-rose-600' : 'border-slate-200'} bg-white`}>
                <div className="flex items-center justify-between mb-2">
                    <span className={`text-xs font-bold ${evalView.isHighRisk ? 'text-rose-800' : 'text-slate-800'} flex items-center gap-2`}>
                        <TitleIcon className="w-4 h-4 shrink-0" />
                        <span>{titleMeta.name}</span>
                    </span>
                    <span className={`text-[11px] font-semibold px-2 py-1 rounded ${evalView.isHighRisk ? 'bg-rose-50 text-rose-800' : 'bg-slate-100 text-slate-700'}`}>
                        검사 완료
                    </span>
                </div>

                <div className="flex items-baseline gap-3 my-2 flex-wrap tabular-nums">
                    <span className={`${isExpanded ? 'text-3xl' : 'text-2xl'} font-bold ${evalView.isHighRisk ? 'text-rose-800' : 'text-slate-900'}`}>
                        {evalView.scoreValueText}
                    </span>
                    <span className="text-xs font-semibold text-slate-600">
                        {evalView.scoreUnitText}
                    </span>
                    {evalView.subScoreText && (
                        <span className="text-xs font-medium text-slate-500 ml-2">
                            {evalView.subScoreText}
                        </span>
                    )}
                </div>

                <div className={`mt-2 text-xs font-semibold px-3 py-2 rounded border flex items-center justify-between gap-2 ${badgeColorCls}`}>
                    <span>
                        {evalView.judgmentPrefix}: {evalView.judgmentLabel}
                    </span>
                    <span className="text-[11px] text-slate-500 font-normal shrink-0">
                        {evalView.footnote}
                    </span>
                </div>
            </div>

            {isBepsi && bepsiDisplay ? (
                <div className={`${isExpanded ? 'p-5 rounded-lg' : 'p-4 rounded-lg'} border border-slate-200 bg-slate-50`}>
                    <span className="text-xs font-bold text-slate-900 block mb-1">
                        스트레스 척도 (BEPSI-K) 세부 지표
                    </span>
                    <p className="text-xs text-slate-600 leading-relaxed mb-3">
                        BEPSI-K 척도는 5개 문항의 단순 합계(총점)와 1~5점 척도 환산 평균 점수를 구분하여 평가합니다.
                    </p>
                    <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                        <div className="bg-white p-3 rounded border border-slate-200">
                            <span className="text-[11px] text-slate-500 block">문항 합계 (Raw)</span>
                            <strong className="text-slate-900 font-bold">{bepsiDisplay.totalLabel}</strong>
                        </div>
                        <div className="bg-white p-3 rounded border border-slate-200">
                            <span className="text-[11px] text-slate-500 block">평균 점수 (Mean)</span>
                            <strong className="text-teal-700 font-bold">{bepsiDisplay.meanLabel}</strong>
                        </div>
                    </div>
                </div>
            ) : (
                <div className={`${isExpanded ? 'p-5 rounded-lg' : 'p-4 rounded-lg'} border border-slate-200 bg-slate-50 flex flex-col justify-center`}>
                    <span className="text-xs font-bold text-slate-800 block mb-1">
                        문항 응답 세부 내역
                    </span>
                    <p className="text-xs text-slate-600 leading-relaxed">
                        기관 공문 서식의 A4 선별결과지 리포트 PDF에 전체 문항 응답과 합산 점수가 기록되어 첨부됩니다.
                    </p>
                </div>
            )}
        </div>
    );
};
