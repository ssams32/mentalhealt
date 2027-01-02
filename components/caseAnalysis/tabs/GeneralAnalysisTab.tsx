import React, { useMemo } from 'react';
import { CounselorPerformance } from '../../../types';
import AnalysisChart from '../AnalysisChart';
import _ from 'lodash';

interface GeneralAnalysisTabProps {
    data: CounselorPerformance[];
    dateRange: { start: string; end: string };
}

const GeneralAnalysisTab: React.FC<GeneralAnalysisTabProps> = ({ data, dateRange }) => {

    const { processedData, totalStats } = useMemo(() => {
        const startDate = dateRange.start;
        const endDate = dateRange.end;

        let grandTotals = {
            totalGeneral: 0,
            emergency: 0,
            phone: 0,
            visit: 0,
            inOffice: 0,
            online: 0,
            message: 0,
            other: 0,
            mobile: 0
        };

        const filtered = data.map(c => {
            const validSessions = (c.allSessions || []).filter(s => {
                if (!s.date) return false;
                // 일반상담 분석은 파일 3(일반상담) 세션만 집계한다.
                // category가 없는 레거시 세션은 개별/자원조정으로 간주하므로 여기서 제외한다.
                if (s.category !== 'general') return false;
                return s.date >= startDate && s.date <= endDate;
            });

            const counts = {
                totalGeneral: validSessions.length,
                emergency: validSessions.filter(s => s.type === 'emergency').length,
                phone: validSessions.filter(s => s.type === 'phone').length,
                visit: validSessions.filter(s => s.type === 'visit').length,
                inOffice: validSessions.filter(s => s.type === 'inOffice').length,
                online: validSessions.filter(s => s.type === 'online').length,
                message: validSessions.filter(s => s.type === 'message').length,
                other: validSessions.filter(s => s.type === 'other').length,
                mobile: validSessions.filter(s => s.type === 'mobile').length,
            };

            // Accumulate Grand Totals
            grandTotals.totalGeneral += counts.totalGeneral;
            grandTotals.emergency += counts.emergency;
            grandTotals.phone += counts.phone;
            grandTotals.visit += counts.visit;
            grandTotals.inOffice += counts.inOffice;
            grandTotals.online += counts.online;
            grandTotals.message += counts.message;
            grandTotals.other += counts.other;
            grandTotals.mobile += counts.mobile;

            return {
                ...c,
                ...counts
            };
        }).sort((a, b) => b.totalGeneral - a.totalGeneral);

        const counselorCount = data.length || 1;
        const averages = {
            totalGeneral: (grandTotals.totalGeneral / counselorCount).toFixed(1),
            emergency: (grandTotals.emergency / counselorCount).toFixed(1),
            phone: (grandTotals.phone / counselorCount).toFixed(1),
            visit: (grandTotals.visit / counselorCount).toFixed(1),
            inOffice: (grandTotals.inOffice / counselorCount).toFixed(1),
            online: (grandTotals.online / counselorCount).toFixed(1),
            message: (grandTotals.message / counselorCount).toFixed(1),
            other: (grandTotals.other / counselorCount).toFixed(1),
            mobile: (grandTotals.mobile / counselorCount).toFixed(1),
        };

        return { processedData: filtered, totalStats: { totals: grandTotals, averages } };
    }, [data, dateRange]);

    const typeChartData = useMemo(() => {
        const t = totalStats.totals;
        const values = [t.phone, t.visit, t.inOffice, t.online, t.emergency, t.message, t.other, t.mobile];
        const maxVal = Math.max(...values, 0);
        const topIdx = maxVal > 0 ? values.indexOf(maxVal) : -1;
        return {
            labels: ['유선', '방문', '내소', '온라인', '응급', '문자', '기타', '이동상담'],
            datasets: [{
                label: '상담 유형',
                data: values,
                backgroundColor: values.map((_, idx) => (idx === topIdx ? '#0f766e' : '#cbd5e1')),
                borderRadius: 4,
                barPercentage: 0.6
            }]
        };
    }, [totalStats]);

    const departmentData = useMemo(() => {
        const grouped = _.groupBy(processedData, 'department');
        return {
            labels: Object.keys(grouped),
            datasets: [{
                data: Object.values(grouped).map((g: any) => _.sumBy(g, 'totalGeneral')),
                backgroundColor: ['#0f766e', '#14b8a6', '#0284c7', '#64748b', '#94a3b8'],
                borderWidth: 0
            }]
        };
    }, [processedData]);

    const counselorChartData = useMemo(() => {
        return {
            labels: processedData.map(d => d.counselorName),
            datasets: [
                { label: '유선', data: processedData.map(d => d.phone), backgroundColor: '#64748b' },
                { label: '방문', data: processedData.map(d => d.visit), backgroundColor: '#14b8a6' },
                { label: '내소', data: processedData.map(d => d.inOffice), backgroundColor: '#0f766e' },
                { label: '온라인', data: processedData.map(d => d.online), backgroundColor: '#0284c7' },
                { label: '응급', data: processedData.map(d => d.emergency), backgroundColor: '#e11d48' },
                { label: '문자', data: processedData.map(d => d.message), backgroundColor: '#94a3b8' },
                { label: '기타', data: processedData.map(d => d.other), backgroundColor: '#cbd5e1' },
                { label: '이동상담', data: processedData.map(d => d.mobile), backgroundColor: '#d97706' },
            ]
        };
    }, [processedData]);

    const chartHeight = Math.max(500, processedData.length * 40);

    // [Stabilization] Memoize Chart Options to prevent flickering/re-creation loops
    const typeChartOptions = useMemo(() => ({
        scales: {
            x: { ticks: { font: { size: 13 } } },
            y: { ticks: { font: { size: 13 } } }
        },
        plugins: {
            legend: { display: false },
            datalabels: {
                display: true,
                color: '#1e293b',
                anchor: 'end' as const,
                align: 'top' as const,
                font: { weight: 'bold' as const, size: 13 },
                formatter: (value: any) => value > 0 ? value : ''
            }
        }
    }), []);

    const departmentChartOptions = useMemo(() => ({
        plugins: {
            legend: {
                position: 'right' as const,
                labels: {
                    boxWidth: 12,
                    padding: 15,
                    font: { size: 13, weight: 600 }
                }
            },
            datalabels: {
                display: true,
                color: 'white',
                font: { weight: 'bold' as const, size: 13 },
                formatter: (value: any) => value > 0 ? value : ''
            }
        }
    }), []);

    const counselorChartOptions = useMemo(() => ({
        indexAxis: 'y' as const,
        scales: {
            x: { stacked: true, ticks: { font: { size: 13 } } },
            y: { stacked: true, ticks: { font: { size: 13 } } }
        },
        plugins: {
            legend: {
                position: 'bottom' as const,
                labels: {
                    font: { size: 13 }
                }
            },
            datalabels: {
                display: true,
                color: 'white',
                font: { weight: 'bold' as const, size: 13 },
                formatter: (value: any) => value > 0 ? value : ''
            }
        }
    }), []);

    return (
        <div className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="h-[380px]">
                    <AnalysisChart
                        title="상담 유형별 건수"
                        type="bar"
                        data={typeChartData}
                        options={typeChartOptions}
                    />
                </div>
                <div className="h-[380px]">
                    <AnalysisChart
                        title="부서별 일반상담 건수"
                        type="pie"
                        data={departmentData}
                        options={departmentChartOptions}
                    />
                </div>
            </div>

            <div style={{ height: `${chartHeight}px` }}>
                <AnalysisChart
                    title="상담사별 일반상담 실적"
                    type="bar"
                    data={counselorChartData}
                    options={counselorChartOptions}
                />
            </div>

            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
                    <h3 className="text-sm font-bold text-slate-900">상담사별 일반상담 상세 실적</h3>
                </div>

                <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                        <thead className="bg-slate-50">
                            <tr>
                                <th className="px-5 py-3 text-left font-semibold text-slate-600">상담사</th>
                                <th className="px-5 py-3 text-left font-semibold text-slate-600">부서</th>
                                <th className="px-5 py-3 text-right font-semibold text-slate-600">총 건수</th>
                                <th className="px-5 py-3 text-right font-semibold text-slate-600">응급</th>
                                <th className="px-5 py-3 text-right font-semibold text-slate-600">유선</th>
                                <th className="px-5 py-3 text-right font-semibold text-slate-600">방문</th>
                                <th className="px-5 py-3 text-right font-semibold text-slate-600">내소</th>
                                <th className="px-5 py-3 text-right font-semibold text-slate-600">온라인</th>
                            </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-slate-200 tabular-nums">
                            {processedData.map((d, idx) => (
                                <tr key={idx} className="hover:bg-slate-50 transition-colors">
                                    <td className="px-5 py-3 whitespace-nowrap font-semibold text-slate-800">{d.counselorName}</td>
                                    <td className="px-5 py-3 whitespace-nowrap text-slate-500">{d.department}</td>
                                    <td className="px-5 py-3 whitespace-nowrap font-bold text-slate-900 text-right">{d.totalGeneral}</td>
                                    <td className="px-5 py-3 whitespace-nowrap text-rose-700 text-right font-semibold">{d.emergency || '-'}</td>
                                    <td className="px-5 py-3 whitespace-nowrap text-slate-600 text-right">{d.phone || '-'}</td>
                                    <td className="px-5 py-3 whitespace-nowrap text-slate-600 text-right">{d.visit || '-'}</td>
                                    <td className="px-5 py-3 whitespace-nowrap text-slate-600 text-right">{d.inOffice || '-'}</td>
                                    <td className="px-5 py-3 whitespace-nowrap text-slate-600 text-right">{d.online || '-'}</td>
                                </tr>
                            ))}
                            {processedData.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="px-5 py-8 text-center text-slate-400">데이터가 없습니다.</td>
                                </tr>
                            )}
                        </tbody>
                        <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold tabular-nums">
                            <tr>
                                <td colSpan={2} className="px-5 py-3 text-center text-xs text-slate-700">전체 평균 (1인당)</td>
                                <td className="px-5 py-3 text-right text-xs text-teal-700 font-bold">{totalStats.averages.totalGeneral}</td>
                                <td className="px-5 py-3 text-right text-xs text-teal-700 font-bold">{totalStats.averages.emergency}</td>
                                <td className="px-5 py-3 text-right text-xs text-teal-700 font-bold">{totalStats.averages.phone}</td>
                                <td className="px-5 py-3 text-right text-xs text-teal-700 font-bold">{totalStats.averages.visit}</td>
                                <td className="px-5 py-3 text-right text-xs text-teal-700 font-bold">{totalStats.averages.inOffice}</td>
                                <td className="px-5 py-3 text-right text-xs text-teal-700 font-bold">{totalStats.averages.online}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default GeneralAnalysisTab;
