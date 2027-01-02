import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import * as XLSX from 'xlsx';
import { saveAs } from 'file-saver';
import { FileDown, Printer, X } from 'lucide-react';
import { Referral, SuicideAttempterReferral } from '../../types';
import { getOrgName } from '../../services/orgConfig';
import { todayKST } from '../../utils/date';
import { sanitizeWorksheetStrings } from '../../utils/excelSanitize';
import {
    PerformanceReport,
    buildPerformanceReport,
    buildPerformanceReportCharts,
    performanceReportToRows,
    previousMonthRange,
} from '../../utils/performanceReport';
import { AGE_BAR_CHART_COLOR, ReportBarChart, ReportPieChart } from './ReportCharts';

const cellClass = 'border border-slate-300 px-2 py-1';
const PRINT_DONUT_SIZE = { width: 286, height: 210 };
const PRINT_AGE_BAR_WIDTH = 576;

export const ReportBody: React.FC<{ report: PerformanceReport; centerName: string }> = ({ report, centerName }) => {
    const charts = useMemo(() => buildPerformanceReportCharts(report), [report]);
    const ageBarHeight = Math.max(170, charts.age.length * 26 + 44);
    const titlePrefix = centerName.trim() ? `${centerName.trim()} ` : '';

    return (
        <div className="text-slate-900 text-xs">
            <h2 className="text-xl font-black text-center">{titlePrefix}실적 보고서</h2>
            <p className="text-center font-bold mt-1 mb-4">기간: {report.period.from} ~ {report.period.to}</p>

            <h3 className="font-black text-sm mb-1">총괄</h3>
            <table className="w-full border-collapse mb-4">
                <tbody>
                    {Array.from({ length: Math.ceil(report.summary.length / 3) }, (_, row) => (
                        <tr key={row}>
                            {report.summary.slice(row * 3, row * 3 + 3).map(item => (
                                <React.Fragment key={item.label}>
                                    <th className={`${cellClass} bg-slate-100 text-left font-bold w-[22%]`}>{item.label}</th>
                                    <td className={`${cellClass} text-right font-black w-[11%]`}>{item.value}</td>
                                </React.Fragment>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>

            <section className="mb-4" aria-label="분포 그래프">
                <h3 className="font-black text-sm mb-1">분포 그래프</h3>
                <div className="grid grid-cols-2 gap-3">
                    <ReportPieChart
                        title="의뢰경로별 분포"
                        data={charts.referralPath}
                        colorIndexOffset={0}
                        fixedSize={PRINT_DONUT_SIZE}
                    />
                    <ReportPieChart
                        title="팀별 분포"
                        data={charts.team}
                        colorIndexOffset={4}
                        fixedSize={PRINT_DONUT_SIZE}
                    />
                    <ReportPieChart
                        title="위기등급별 분포"
                        data={charts.crisisLevel}
                        colorIndexOffset={2}
                        fixedSize={PRINT_DONUT_SIZE}
                    />
                    <ReportPieChart
                        title="진단명별 분포"
                        data={charts.diagnosis}
                        colorIndexOffset={0}
                        fixedSize={PRINT_DONUT_SIZE}
                    />
                    <div className="col-span-2" style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                        <ReportBarChart
                            title="연령대별 분포"
                            data={charts.age}
                            color={AGE_BAR_CHART_COLOR}
                            fixedSize={{ width: PRINT_AGE_BAR_WIDTH, height: ageBarHeight }}
                        />
                    </div>
                </div>
            </section>

            <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                {report.sections.map(section => (
                    <section key={section.title} style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                        <h3 className="font-black text-sm mb-1">{section.title}</h3>
                        <table className="w-full border-collapse">
                            <thead>
                                <tr>{section.columns.map(column => <th key={column} className={`${cellClass} bg-slate-100 font-bold`}>{column}</th>)}</tr>
                            </thead>
                            <tbody>
                                {section.rows.map((row, index) => (
                                    <tr key={index} className={index === section.rows.length - 1 ? 'font-black bg-slate-50' : ''}>
                                        {row.map((cell, i) => <td key={i} className={`${cellClass} ${i === 0 ? 'text-left' : 'text-right'}`}>{cell}</td>)}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </section>
                ))}
            </div>
            <p className="mt-4 text-[10px] text-slate-500">
                신규 접수와 분류별 표는 의뢰일이 기간 안에 있는 의뢰 기준입니다. 상담·개입 기록은 기간 안에 작성된 기록 수이며, 담당자별 기록 수는 기록 작성자 기준입니다. 출력일: {todayKST()}
            </p>
        </div>
    );
};

interface PerformanceReportViewProps {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    isLoadingDetails?: boolean;
    onClose: () => void;
}

const PerformanceReportView: React.FC<PerformanceReportViewProps> = ({ referrals, suicideAttempters, isLoadingDetails = false, onClose }) => {
    const [period, setPeriod] = useState(() => previousMonthRange(todayKST()));
    const centerName = getOrgName();
    const report = useMemo(() => buildPerformanceReport({ referrals, suicideAttempters, ...period }), [referrals, suicideAttempters, period]);
    const validPeriod = Boolean(period.from && period.to && period.from <= period.to);

    const thisMonth = () => {
        const today = todayKST();
        setPeriod({ from: `${today.slice(0, 8)}01`, to: today });
    };

    const downloadExcel = () => {
        const sheet = XLSX.utils.aoa_to_sheet(performanceReportToRows(report, centerName));
        sanitizeWorksheetStrings(sheet as any);
        sheet['!cols'] = [{ wch: 28 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 10 }];
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, '실적 보고서');
        const out = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
        saveAs(new Blob([out], { type: 'application/octet-stream' }), `실적보고서_${period.from}_${period.to}.xlsx`);
    };

    const fieldClass = 'px-3 py-2 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 outline-none focus:border-teal-700 tabular-nums';
    const buttonClass = 'px-3 py-2 rounded text-xs font-bold flex items-center gap-1 disabled:opacity-40 transition-colors';

    return (
        <>
            <div className="fixed inset-0 bg-slate-900/50 z-50 overflow-y-auto p-4 md:p-8 no-print" role="dialog" aria-label="실적 보고서">
                <div className="bg-white rounded-lg border border-slate-200 shadow-md max-w-5xl mx-auto p-6">
                    <div className="flex flex-wrap items-center gap-2 mb-4">
                        <h2 className="text-lg font-bold text-slate-900 mr-2">실적 보고서</h2>
                        <input type="date" aria-label="시작일" value={period.from} onChange={(e) => setPeriod(prev => ({ ...prev, from: e.target.value }))} className={fieldClass} />
                        <span className="font-bold text-slate-300">~</span>
                        <input type="date" aria-label="종료일" value={period.to} onChange={(e) => setPeriod(prev => ({ ...prev, to: e.target.value }))} className={fieldClass} />
                        <button onClick={() => setPeriod(previousMonthRange(todayKST()))} className={`${buttonClass} bg-slate-100 text-slate-700 hover:bg-slate-200`}>지난달</button>
                        <button onClick={thisMonth} className={`${buttonClass} bg-slate-100 text-slate-700 hover:bg-slate-200`}>이번 달</button>
                        {isLoadingDetails && <span className="text-xs font-bold text-teal-700">상담기록 집계 불러오는 중...</span>}
                        <div className="ml-auto flex gap-2">
                            <button onClick={() => window.print()} disabled={!validPeriod} className={`${buttonClass} bg-white border border-slate-300 text-slate-700 hover:bg-slate-50`}><Printer size={15} />인쇄</button>
                            <button onClick={downloadExcel} disabled={!validPeriod} className={`${buttonClass} bg-teal-700 text-white hover:bg-teal-800`}><FileDown size={15} />엑셀</button>
                            <button onClick={onClose} aria-label="닫기" className={`${buttonClass} bg-slate-100 text-slate-600 hover:bg-slate-200`}><X size={15} /></button>
                        </div>
                    </div>
                    {validPeriod
                        ? <div className="border border-slate-200 rounded-lg p-6"><ReportBody report={report} centerName={centerName} /></div>
                        : <p className="text-sm font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded p-4">시작일이 종료일보다 늦습니다. 기간을 다시 선택하세요.</p>}
                </div>
            </div>
            {validPeriod && createPortal(<div className="print-only performance-report-print"><ReportBody report={report} centerName={centerName} /></div>, document.body)}
        </>
    );
};

export default PerformanceReportView;
