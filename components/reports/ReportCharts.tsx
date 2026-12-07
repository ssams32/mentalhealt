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

export function formatChartPercent(value: number, total: number): string {
    if (!total || total <= 0) return '0%';
    return `${Number(((value / total) * 100).toFixed(1))}%`;
}

const ChartPercentLegend: React.FC<{
    title: string;
    data: ReportChartDatum[];
    total: number;
    colorOf: (index: number) => string;
}> = ({ title, data, total, colorOf }) => (
    <div
        data-chart-legend={title}
        style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: '4px 12px',
            marginTop: 6,
            paddingTop: 6,
            borderTop: '1px solid #e2e8f0',
            fontSize: 13,
            lineHeight: 1.45,
            color: '#111827',
        }}
    >
        {data.map((item, index) => (
            <span
                key={`${item.name}-${index}`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
                <span
                    aria-hidden="true"
                    style={{
                        width: 10,
                        height: 10,
                        display: 'inline-block',
                        flexShrink: 0,
                        backgroundColor: colorOf(index),
                        border: '1px solid rgba(0, 0, 0, 0.25)',
                        WebkitPrintColorAdjust: 'exact',
                        printColorAdjust: 'exact',
                    }}
                />
                <span>
                    {item.name} {item.value}건 ({formatChartPercent(item.value, total)})
                </span>
            </span>
        ))}
    </div>
);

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
    showPercentLegend?: boolean;
    titleColor?: string;
}

export const ReportPieChart = React.memo(({
    title,
    data,
    colorIndexOffset = 0,
    downloadImage,
    downloadExcel,
    fixedSize,
    showPercentLegend = false,
    titleColor,
}: ReportPieChartProps) => {
    const chartId = `chart-${title.replace(/\s+/g, '-')}`;
    const total = Array.isArray(data) ? data.reduce((sum, item) => sum + (item.value || 0), 0) : 0;
    const isEmpty = fixedSize ? (!data || data.length === 0 || total === 0) : (!data || data.length === 0);
    const colorOf = (index: number) => REPORT_CHART_COLORS[(index + colorIndexOffset) % REPORT_CHART_COLORS.length];

    const pieChart = (
        <PieChart
            {...(fixedSize
                ? {
                      width: fixedSize.width,
                      height: fixedSize.height,
                      style: { fontSize: showPercentLegend ? 13 : 10 },
                  }
                : {})}
            margin={
                showPercentLegend
                    ? { top: 10, right: 14, bottom: 10, left: 14 }
                    : { top: 10, right: 10, bottom: 30, left: 10 }
            }
        >
            <Pie
                data={data}
                cx="50%"
                cy={showPercentLegend ? '50%' : '40%'}
                innerRadius={fixedSize ? (showPercentLegend ? '21%' : '26%') : '35%'}
                outerRadius={fixedSize ? (showPercentLegend ? '36%' : '44%') : '55%'}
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
                        fill={colorOf(index)}
                    />
                ))}
            </Pie>
            <Tooltip content={<CustomTooltip />} />
            {!showPercentLegend && (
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
            )}
        </PieChart>
    );

    if (fixedSize) {
        return (
            <div
                data-report-chart={title}
                className={showPercentLegend ? undefined : 'border border-slate-300 bg-white p-2 flex flex-col'}
                style={
                    showPercentLegend
                        ? {
                              border: '1px solid #333',
                              background: '#fff',
                              padding: '10px 10px 8px',
                              display: 'flex',
                              flexDirection: 'column',
                              breakInside: 'avoid',
                              pageBreakInside: 'avoid',
                          }
                        : { breakInside: 'avoid', pageBreakInside: 'avoid' }
                }
            >
                <h4
                    className={showPercentLegend ? undefined : 'font-black text-xs text-slate-900 mb-1'}
                    style={
                        showPercentLegend
                            ? { fontWeight: 700, fontSize: 14, color: titleColor || '#1f3864', margin: '0 0 4px' }
                            : undefined
                    }
                >
                    {title}
                </h4>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                    {isEmpty ? (
                        <p className="text-slate-400 text-xs py-6">표시할 통계 데이터가 없습니다.</p>
                    ) : (
                        pieChart
                    )}
                </div>
                {showPercentLegend && !isEmpty && (
                    <ChartPercentLegend title={title} data={data} total={total} colorOf={colorOf} />
                )}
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
    showPercentLegend?: boolean;
    titleColor?: string;
}

export const ReportBarChart = React.memo(({
    title,
    data,
    color = '#8884d8',
    downloadImage,
    downloadExcel,
    fixedSize,
    showPercentLegend = false,
    titleColor,
}: ReportBarChartProps) => {
    const chartId = `chart-${title.replace(/\s+/g, '-')}`;
    const total = Array.isArray(data) ? data.reduce((sum, item) => sum + (item.value || 0), 0) : 0;
    const isEmpty = fixedSize ? (!data || data.length === 0 || total === 0) : (!data || data.length === 0);

    const barChart = (
        <BarChart
            {...(fixedSize ? { width: fixedSize.width, height: fixedSize.height } : {})}
            data={data}
            layout="vertical"
            margin={{ top: 10, right: showPercentLegend ? 56 : fixedSize ? 48 : 45, left: 10, bottom: 10 }}
        >
            <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
            <XAxis
                type="number"
                allowDecimals={fixedSize ? false : undefined}
                tick={{ fontSize: showPercentLegend ? 13 : 10, fill: '#475569' }}
                axisLine={{ stroke: '#cbd5e1' }}
            />
            <YAxis
                dataKey="name"
                type="category"
                width={showPercentLegend ? 88 : fixedSize ? 80 : 110}
                tick={{ fontSize: showPercentLegend ? 13 : 11, fill: '#1e293b', fontWeight: 600 }}
                interval={0}
                tickFormatter={(val) => truncateLabel(String(val ?? ''), 12)}
                axisLine={{ stroke: '#cbd5e1' }}
            />
            <Tooltip content={<CustomTooltip />} />
            <Bar
                dataKey="value"
                fill={color}
                barSize={showPercentLegend ? 18 : 16}
                radius={[0, 4, 4, 0]}
                isAnimationActive={!fixedSize}
            >
                <LabelList
                    dataKey="value"
                    position="right"
                    fontSize={showPercentLegend ? 13 : 11}
                    fontWeight="bold"
                    fill="#1e293b"
                    formatter={(v: any) => `${v}건`}
                />
            </Bar>
        </BarChart>
    );

    if (fixedSize) {
        return (
            <div
                data-report-chart={title}
                className={showPercentLegend ? undefined : 'border border-slate-300 bg-white p-2 flex flex-col'}
                style={
                    showPercentLegend
                        ? {
                              border: '1px solid #333',
                              background: '#fff',
                              padding: '10px 10px 8px',
                              display: 'flex',
                              flexDirection: 'column',
                              breakInside: 'avoid',
                              pageBreakInside: 'avoid',
                          }
                        : { breakInside: 'avoid', pageBreakInside: 'avoid' }
                }
            >
                <h4
                    className={showPercentLegend ? undefined : 'font-black text-xs text-slate-900 mb-1'}
                    style={
                        showPercentLegend
                            ? { fontWeight: 700, fontSize: 14, color: titleColor || '#1f3864', margin: '0 0 4px' }
                            : undefined
                    }
                >
                    {title}
                </h4>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                    {isEmpty ? (
                        <p className="text-slate-400 text-xs py-6">표시할 통계 데이터가 없습니다.</p>
                    ) : (
                        barChart
                    )}
                </div>
                {showPercentLegend && !isEmpty && (
                    <ChartPercentLegend title={title} data={data} total={total} colorOf={() => color} />
                )}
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
