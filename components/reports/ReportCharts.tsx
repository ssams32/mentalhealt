import React from 'react';
import {
    PieChart,
    Pie,
    Cell,
    Tooltip,
    Legend,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    ResponsiveContainer,
    LabelList,
} from 'recharts';

export interface ReportChartDatum {
    name: string;
    value: number;
}

export interface FixedChartSize {
    width: number;
    height: number;
}

export const REPORT_CHART_COLORS = [
    '#0088FE',
    '#00C49F',
    '#FFBB28',
    '#FF8042',
    '#8884d8',
    '#82ca9d',
    '#ffc658',
    '#8dd1e1',
    '#a4de6c',
    '#d0ed57',
];

export const AGE_BAR_CHART_COLOR = '#10b981';

export function truncateLabel(label: string, maxLength = 6): string {
    if (!label) return '미입력';
    const s = String(label).trim();
    return s.length > maxLength ? `${s.slice(0, maxLength)}…` : s;
}

export function shouldShowPieLabel(percent: number): boolean {
    return percent >= 0.05;
}

export const CustomTooltip = React.memo(({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
        const dataItem = payload[0];
        const name = dataItem.name || label || '미입력';
        const value = dataItem.value ?? 0;

        let percentStr = '';
        if (dataItem.percent !== undefined) {
            percentStr = ` (${(dataItem.percent * 100).toFixed(1)}%)`;
        } else if (dataItem.payload && dataItem.payload.percent !== undefined) {
            percentStr = ` (${(dataItem.payload.percent * 100).toFixed(1)}%)`;
        }

        return (
            <div className="bg-white p-3 border border-slate-200 shadow-lg rounded-xl">
                <p className="font-bold text-slate-800 text-sm mb-1">{name}</p>
                <p className="text-sm font-semibold text-indigo-600">
                    {`건수 : ${value}건${percentStr}`}
                </p>
            </div>
        );
    }
    return null;
});

export interface ReportPieChartProps {
    title: string;
    data: ReportChartDatum[];
    colorIndexOffset?: number;
    downloadImage?: (elementId: string, title: string) => void;
    downloadExcel?: (data: ReportChartDatum[], title: string) => void;
    fixedSize?: FixedChartSize;
}

export const ReportPieChart = React.memo(({
    title,
    data,
    colorIndexOffset = 0,
    downloadImage,
    downloadExcel,
    fixedSize,
}: ReportPieChartProps) => {
    const chartId = `chart-${title.replace(/\s+/g, '-')}`;
    const total = Array.isArray(data) ? data.reduce((sum, item) => sum + (item.value || 0), 0) : 0;
    const isEmpty = fixedSize ? (!data || data.length === 0 || total === 0) : (!data || data.length === 0);

    const pieChart = (
        <PieChart
            {...(fixedSize ? { width: fixedSize.width, height: fixedSize.height, style: { fontSize: 10 } } : {})}
            margin={{ top: 10, right: 10, bottom: 30, left: 10 }}
        >
            <Pie
                data={data}
                cx="50%"
                cy="40%"
                innerRadius={fixedSize ? '26%' : '35%'}
                outerRadius={fixedSize ? '44%' : '55%'}
                paddingAngle={5}
                dataKey="value"
                isAnimationActive={!fixedSize}
                label={({ name, percent }) =>
                    shouldShowPieLabel(percent ?? 0)
                        ? `${truncateLabel(String(name ?? ''), 6)} ${((percent ?? 0) * 100).toFixed(0)}%`
                        : ''
                }
                labelLine={true}
            >
                {(data || []).map((_, index) => (
                    <Cell
                        key={`cell-${index}`}
                        fill={REPORT_CHART_COLORS[(index + colorIndexOffset) % REPORT_CHART_COLORS.length]}
                    />
                ))}
            </Pie>
            <Tooltip content={<CustomTooltip />} />
            <Legend
                verticalAlign="bottom"
                align="center"
                iconSize={8}
                formatter={(value) => truncateLabel(String(value ?? ''), 8)}
                wrapperStyle={{
                    fontSize: 11,
                    paddingTop: 10,
                    lineHeight: '16px',
                }}
            />
        </PieChart>
    );

    if (fixedSize) {
        return (
            <div
                data-report-chart={title}
                className="border border-slate-300 bg-white p-2 flex flex-col"
                style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}
            >
                <h4 className="font-black text-xs text-slate-900 mb-1">{title}</h4>
                <div className="flex items-center justify-center overflow-hidden">
                    {isEmpty ? (
                        <p className="text-slate-400 text-xs py-6">표시할 통계 데이터가 없습니다.</p>
                    ) : (
                        pieChart
                    )}
                </div>
            </div>
        );
    }

    return (
        <div id={chartId} className="bg-white p-[21px] rounded-[24px] shadow-sm border border-slate-200 flex flex-col h-[400px] chart-wrapper max-w-[100vw] overflow-hidden">
            <div className="flex justify-between items-center mb-4">
                <h3 className="text-sm md:text-lg font-bold text-slate-700 truncate">{title}</h3>
                {!isEmpty && (downloadImage || downloadExcel) && (
                    <div className="flex gap-2">
                        {downloadImage && <button onClick={() => downloadImage(chartId, title)} className="text-xs text-slate-400 hover:text-slate-600">📷</button>}
                        {downloadExcel && <button onClick={() => downloadExcel(data, title)} className="text-xs text-slate-400 hover:text-slate-600">📥</button>}
                    </div>
                )}
            </div>
            <div className="flex-1 min-h-0 relative flex items-center justify-center">
                {isEmpty ? (
                    <div className="flex flex-col items-center justify-center text-slate-400 text-sm gap-2">
                        <span>📊</span>
                        <span>표시할 통계 데이터가 없습니다.</span>
                    </div>
                ) : (
                    <div className="w-full h-full">
                        <ResponsiveContainer width="100%" height="100%">
                            {pieChart}
                        </ResponsiveContainer>
                    </div>
                )}
            </div>
        </div>
    );
});

export interface ReportBarChartProps {
    title: string;
    data: ReportChartDatum[];
    color?: string;
    downloadImage?: (elementId: string, title: string) => void;
    downloadExcel?: (data: ReportChartDatum[], title: string) => void;
    fixedSize?: FixedChartSize;
}

export const ReportBarChart = React.memo(({
    title,
    data,
    color = '#8884d8',
    downloadImage,
    downloadExcel,
    fixedSize,
}: ReportBarChartProps) => {
    const chartId = `chart-${title.replace(/\s+/g, '-')}`;
    const total = Array.isArray(data) ? data.reduce((sum, item) => sum + (item.value || 0), 0) : 0;
    const isEmpty = fixedSize ? (!data || data.length === 0 || total === 0) : (!data || data.length === 0);

    const barChart = (
        <BarChart
            {...(fixedSize ? { width: fixedSize.width, height: fixedSize.height } : {})}
            data={data}
            layout="vertical"
            margin={{ top: 10, right: fixedSize ? 48 : 45, left: 10, bottom: 10 }}
        >
            <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
            <XAxis
                type="number"
                allowDecimals={fixedSize ? false : undefined}
                tick={{ fontSize: 10, fill: '#64748b' }}
                axisLine={{ stroke: '#cbd5e1' }}
            />
            <YAxis
                dataKey="name"
                type="category"
                width={fixedSize ? 80 : 110}
                tick={{ fontSize: 11, fill: '#475569', fontWeight: 600 }}
                interval={0}
                tickFormatter={(val) => truncateLabel(String(val ?? ''), 12)}
                axisLine={{ stroke: '#cbd5e1' }}
            />
            <Tooltip content={<CustomTooltip />} />
            <Bar
                dataKey="value"
                fill={color}
                barSize={16}
                radius={[0, 4, 4, 0]}
                isAnimationActive={!fixedSize}
            >
                <LabelList
                    dataKey="value"
                    position="right"
                    fontSize={11}
                    fontWeight="bold"
                    fill="#334155"
                    formatter={(v: any) => `${v}건`}
                />
            </Bar>
        </BarChart>
    );

    if (fixedSize) {
        return (
            <div
                data-report-chart={title}
                className="border border-slate-300 bg-white p-2 flex flex-col"
                style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}
            >
                <h4 className="font-black text-xs text-slate-900 mb-1">{title}</h4>
                <div className="flex items-center justify-center overflow-hidden">
                    {isEmpty ? (
                        <p className="text-slate-400 text-xs py-6">표시할 통계 데이터가 없습니다.</p>
                    ) : (
                        barChart
                    )}
                </div>
            </div>
        );
    }

    return (
        <div id={chartId} className="bg-white p-[21px] rounded-[24px] shadow-sm border border-slate-200 flex flex-col h-[400px]">
            <div className="flex justify-between items-center mb-4">
                <h3 className="text-sm md:text-lg font-bold text-slate-700 truncate">{title}</h3>
                {!isEmpty && (downloadImage || downloadExcel) && (
                    <div className="flex gap-2">
                        {downloadImage && <button onClick={() => downloadImage(chartId, title)} className="text-xs text-slate-400 hover:text-slate-600">📷</button>}
                        {downloadExcel && <button onClick={() => downloadExcel(data, title)} className="text-xs text-slate-400 hover:text-slate-600">📥</button>}
                    </div>
                )}
            </div>
            <div className="flex-1 min-h-0 relative flex items-center justify-center">
                {isEmpty ? (
                    <div className="flex flex-col items-center justify-center text-slate-400 text-sm gap-2">
                        <span>📊</span>
                        <span>표시할 통계 데이터가 없습니다.</span>
                    </div>
                ) : (
                    <div className="w-full h-full">
                        <ResponsiveContainer width="100%" height="100%">
                            {barChart}
                        </ResponsiveContainer>
                    </div>
                )}
            </div>
        </div>
    );
});
