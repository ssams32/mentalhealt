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

export interface TopRankSummary {
    maxValue: number;
    percentText: string;
    leaderNames: Set<string>;
    leaders: string[];
    label: string;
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

const RADIAN = Math.PI / 180;

function normalizeCategoryName(label: unknown): string {
    const trimmed = String(label ?? '').trim();
    return trimmed || '미입력';
}

export function shouldShowPieLabel(percent: number): boolean {
    return percent >= 0.05;
}

export function formatChartPercent(value: number, total: number): string {
    if (!total || total <= 0 || !value || value <= 0) return '0%';
    return `${Number(((value / total) * 100).toFixed(1))}%`;
}

export function buildTopRankSummary(data: ReportChartDatum[], total: number): TopRankSummary | null {
    if (!Array.isArray(data) || data.length === 0 || total <= 0) return null;
    const positive = data
        .map((item) => ({ name: normalizeCategoryName(item.name), value: Number(item.value) || 0 }))
        .filter((item) => item.value > 0);
    if (positive.length === 0) return null;

    const maxValue = Math.max(...positive.map((item) => item.value));
    const leaders = positive.filter((item) => item.value === maxValue).map((item) => item.name);
    const uniqueLeaders = Array.from(new Set(leaders));
    const percentText = formatChartPercent(maxValue, total);
    const formattedCount = maxValue.toLocaleString();

    const label =
        uniqueLeaders.length === 1
            ? `1위: ${uniqueLeaders[0]} ${formattedCount}건 (${percentText})`
            : `1위: ${uniqueLeaders.join(' · ')} 각 ${formattedCount}건 (${percentText})`;

    const highlightNames =
        uniqueLeaders.length < positive.length || positive.length === 1
            ? new Set(uniqueLeaders)
            : new Set<string>();

    return {
        maxValue,
        percentText,
        leaderNames: highlightNames,
        leaders: uniqueLeaders,
        label,
    };
}

function splitLongAxisLabel(text: string, maxPerLine = 10): string[] {
    if (text.length <= maxPerLine) return [text];
    const spaceIdx = text.lastIndexOf(' ', maxPerLine + 1);
    if (spaceIdx >= 3) {
        return [text.slice(0, spaceIdx), text.slice(spaceIdx + 1)];
    }
    const parenIdx = text.indexOf('(');
    if (parenIdx >= 3 && parenIdx <= maxPerLine + 1) {
        return [text.slice(0, parenIdx), text.slice(parenIdx)];
    }
    const mid = Math.ceil(text.length / 2);
    return [text.slice(0, mid), text.slice(mid)];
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
        {data.map((item, index) => {
            const name = normalizeCategoryName(item.name);
            return (
                <span
                    key={`${name}-${index}`}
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
                        {name} {item.value}건 ({formatChartPercent(item.value, total)})
                    </span>
                </span>
            );
        })}
    </div>
);

const DashboardChartLegend: React.FC<{
    title: string;
    data: ReportChartDatum[];
    total: number;
    colorOf: (index: number) => string;
    leaderNames?: Set<string>;
}> = ({ title, data, total, colorOf, leaderNames }) => (
    <div
        data-chart-legend={title}
        className="mt-auto pt-3.5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-1.5"
    >
        {data.map((item, index) => {
            const name = normalizeCategoryName(item.name);
            const count = Number(item.value) || 0;
            const pct = formatChartPercent(count, total);
            const isLeader = count > 0 && Boolean(leaderNames?.has(name));
            const isZero = count === 0;

            return (
                <div
                    key={`${name}-${index}`}
                    data-legend-item={name}
                    data-legend-rank={isLeader ? '1' : undefined}
                    className={`flex items-start gap-2 rounded-xl px-2.5 py-1.5 transition-colors ${
                        isLeader
                            ? 'bg-[#FFFBEB] border border-[#FDE68A]'
                            : isZero
                              ? 'bg-white border border-dashed border-slate-200/80 opacity-60'
                              : 'bg-slate-50/80 border border-slate-100'
                    }`}
                >
                    <span
                        aria-hidden="true"
                        className="w-2.5 h-2.5 rounded-full shrink-0 mt-1"
                        style={{
                            backgroundColor: colorOf(index),
                            boxShadow: 'inset 0 0 0 1px rgba(15, 23, 42, 0.14)',
                        }}
                    />
                    <div className="min-w-0 flex-1 text-xs leading-snug break-keep">
                        <span className={isLeader ? 'font-extrabold text-slate-900' : 'font-bold text-slate-700'}>
                            {name}
                        </span>
                        <span className="text-slate-300 mx-1">·</span>
                        <span
                            className={`whitespace-nowrap tabular-nums ${
                                isLeader ? 'font-extrabold text-[#B45309]' : 'font-bold text-slate-600'
                            }`}
                        >
                            {count.toLocaleString()}건 ({pct})
                        </span>
                    </div>
                </div>
            );
        })}
    </div>
);

const DashboardCardHeader: React.FC<{
    title: string;
    subtitle?: string;
    chartId: string;
    data: ReportChartDatum[];
    total: number;
    isEmpty: boolean;
    topSummary: TopRankSummary | null;
    downloadImage?: (elementId: string, title: string) => void;
    downloadExcel?: (data: ReportChartDatum[], title: string) => void;
}> = ({ title, subtitle, chartId, data, total, isEmpty, topSummary, downloadImage, downloadExcel }) => (
    <div className="mb-3">
        <div className="flex justify-between items-start gap-3">
            <div className="min-w-0 flex-1">
                <h3 className="text-base md:text-lg font-extrabold text-slate-900 leading-snug break-keep">
                    {title}
                </h3>
                {subtitle && (
                    <p className="text-xs font-semibold text-slate-400 mt-0.5 leading-snug break-keep">
                        {subtitle}
                    </p>
                )}
            </div>
            {!isEmpty && (downloadImage || downloadExcel) && (
                <div className="flex items-center gap-1.5 shrink-0">
                    {downloadImage && (
                        <button
                            type="button"
                            onClick={() => downloadImage(chartId, title)}
                            aria-label={`${title} 이미지 다운로드`}
                            title="이미지 저장"
                            className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-xs text-slate-500 hover:text-slate-800 hover:bg-slate-50 flex items-center justify-center transition-colors"
                        >
                            📷
                        </button>
                    )}
                    {downloadExcel && (
                        <button
                            type="button"
                            onClick={() => downloadExcel(data, title)}
                            aria-label={`${title} 엑셀 다운로드`}
                            title="엑셀 저장"
                            className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-xs text-slate-500 hover:text-slate-800 hover:bg-slate-50 flex items-center justify-center transition-colors"
                        >
                            📥
                        </button>
                    )}
                </div>
            )}
        </div>
        {!isEmpty && (
            <div className="mt-3 pb-3 border-b border-slate-100 flex flex-col items-start gap-2">
                <div
                    data-chart-total={title}
                    className="text-[26px] leading-none font-black tracking-tight text-slate-900 tabular-nums"
                >
                    총 {total.toLocaleString()}건
                </div>
                {topSummary && (
                    <div
                        data-chart-top={title}
                        className="inline-flex items-center rounded-xl bg-[#FFFBEB] border border-[#FDE68A] px-3 py-1 text-xs font-extrabold text-[#B45309] leading-snug break-keep"
                    >
                        {topSummary.label}
                    </div>
                )}
            </div>
        )}
    </div>
);

export const CustomTooltip = React.memo(({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
        const dataItem = payload[0];
        const name = normalizeCategoryName(dataItem.name || dataItem.payload?.name || label);
        const value = Number(dataItem.value ?? 0);
        const itemTotal = Number(dataItem.payload?.__total ?? 0);

        let percentStr = '';
        if (itemTotal > 0) {
            percentStr = ` (${formatChartPercent(value, itemTotal)})`;
        } else if (dataItem.percent !== undefined) {
            percentStr = ` (${(dataItem.percent * 100).toFixed(1)}%)`;
        } else if (dataItem.payload && dataItem.payload.percent !== undefined) {
            percentStr = ` (${(dataItem.payload.percent * 100).toFixed(1)}%)`;
        }

        return (
            <div className="bg-white p-3 border border-slate-200 shadow-lg rounded-xl">
                <p className="font-bold text-slate-800 text-sm mb-1 break-keep">{name}</p>
                <p className="text-sm font-semibold text-[#B45309] tabular-nums">
                    {`건수 : ${value.toLocaleString()}건${percentStr}`}
                </p>
            </div>
        );
    }
    return null;
});

export interface ReportPieChartProps {
    title: string;
    subtitle?: string;
    data: ReportChartDatum[];
    colors?: string[];
    colorIndexOffset?: number;
    downloadImage?: (elementId: string, title: string) => void;
    downloadExcel?: (data: ReportChartDatum[], title: string) => void;
    fixedSize?: FixedChartSize;
    showPercentLegend?: boolean;
    titleColor?: string;
    id?: string;
    className?: string;
}

export const ReportPieChart = React.memo(({
    title,
    subtitle,
    data,
    colors,
    colorIndexOffset = 0,
    downloadImage,
    downloadExcel,
    fixedSize,
    showPercentLegend = false,
    titleColor,
    id,
    className,
}: ReportPieChartProps) => {
    const chartId = id || `chart-${title.replace(/\s+/g, '-')}`;
    const safeData = Array.isArray(data) ? data : [];
    const total = safeData.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
    const isEmpty = safeData.length === 0 || total === 0;
    const palette = Array.isArray(colors) && colors.length > 0 ? colors : REPORT_CHART_COLORS;
    const colorOf = (index: number) => palette[(index + colorIndexOffset) % palette.length];
    const topSummary = fixedSize ? null : buildTopRankSummary(safeData, total);

    if (fixedSize) {
        const fixedPieChart = (
            <PieChart
                width={fixedSize.width}
                height={fixedSize.height}
                style={{ fontSize: showPercentLegend ? 13 : 10 }}
                margin={
                    showPercentLegend
                        ? { top: 10, right: 14, bottom: 10, left: 14 }
                        : { top: 10, right: 10, bottom: 30, left: 10 }
                }
            >
                <Pie
                    data={safeData}
                    cx="50%"
                    cy={showPercentLegend ? '50%' : '40%'}
                    innerRadius={showPercentLegend ? '21%' : '26%'}
                    outerRadius={showPercentLegend ? '36%' : '44%'}
                    paddingAngle={5}
                    dataKey="value"
                    isAnimationActive={false}
                    label={({ name, percent }) => {
                        if (!shouldShowPieLabel(percent ?? 0)) return '';
                        const pctText = `${((percent ?? 0) * 100).toFixed(0)}%`;
                        return showPercentLegend ? pctText : `${normalizeCategoryName(name)} ${pctText}`;
                    }}
                    labelLine={true}
                >
                    {safeData.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={colorOf(index)} />
                    ))}
                </Pie>
                <Tooltip content={<CustomTooltip />} />
                {!showPercentLegend && (
                    <Legend
                        verticalAlign="bottom"
                        align="center"
                        iconSize={8}
                        formatter={(value) => normalizeCategoryName(value)}
                        wrapperStyle={{
                            fontSize: 11,
                            paddingTop: 10,
                            lineHeight: '16px',
                        }}
                    />
                )}
            </PieChart>
        );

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
                        fixedPieChart
                    )}
                </div>
                {showPercentLegend && !isEmpty && (
                    <ChartPercentLegend title={title} data={safeData} total={total} colorOf={colorOf} />
                )}
            </div>
        );
    }

    const pieSlices = safeData
        .map((item, index) => ({
            name: normalizeCategoryName(item.name),
            value: Number(item.value) || 0,
            __color: colorOf(index),
            __total: total,
        }))
        .filter((item) => item.value > 0);

    const renderDonutPercentLabel = (props: any) => {
        const cx = Number(props.cx) || 0;
        const cy = Number(props.cy) || 0;
        const midAngle = Number(props.midAngle) || 0;
        const innerRadius = Number(props.innerRadius) || 0;
        const outerRadius = Number(props.outerRadius) || 0;
        const value = Number(props.value) || 0;
        const ratio = total > 0 ? value / total : Number(props.percent) || 0;

        if (ratio < 0.04) return null;
        const pctLabel = formatChartPercent(value, total);

        if (ratio >= 0.08) {
            const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
            const x = cx + radius * Math.cos(-midAngle * RADIAN);
            const y = cy + radius * Math.sin(-midAngle * RADIAN);
            return (
                <text
                    x={x}
                    y={y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#ffffff"
                    stroke="rgba(15, 23, 42, 0.55)"
                    strokeWidth={2.5}
                    paintOrder="stroke"
                    style={{ fontSize: 13, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}
                >
                    {pctLabel}
                </text>
            );
        }

        const lineStart = outerRadius + 2;
        const lineEnd = outerRadius + 7;
        const labelRadius = outerRadius + 16;
        const cos = Math.cos(-midAngle * RADIAN);
        const sin = Math.sin(-midAngle * RADIAN);
        return (
            <g>
                <line
                    x1={cx + lineStart * cos}
                    y1={cy + lineStart * sin}
                    x2={cx + lineEnd * cos}
                    y2={cy + lineEnd * sin}
                    stroke="#94a3b8"
                    strokeWidth={1.2}
                />
                <text
                    x={cx + labelRadius * cos}
                    y={cy + labelRadius * sin}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#334155"
                    style={{ fontSize: 12, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}
                >
                    {pctLabel}
                </text>
            </g>
        );
    };

    return (
        <div
            id={chartId}
            data-report-card={title}
            className={`bg-white p-[21px] rounded-[24px] shadow-sm border border-slate-200 flex flex-col h-full chart-wrapper max-w-[100vw] ${className || ''}`}
        >
            <DashboardCardHeader
                title={title}
                subtitle={subtitle}
                chartId={chartId}
                data={safeData}
                total={total}
                isEmpty={isEmpty}
                topSummary={topSummary}
                downloadImage={downloadImage}
                downloadExcel={downloadExcel}
            />
            {isEmpty ? (
                <div className="flex-1 min-h-[220px] flex flex-col items-center justify-center text-slate-400 text-sm gap-2">
                    <span>📊</span>
                    <span>표시할 통계 데이터가 없습니다.</span>
                </div>
            ) : (
                <>
                    <div className="flex-1 w-full flex items-center justify-center my-1">
                        <div className="w-full h-[228px] relative flex items-center justify-center">
                            <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
                            >
                                <span className="text-[11px] font-bold text-slate-400 leading-none">합계</span>
                                <span className="text-[15px] font-black text-slate-900 tabular-nums mt-1 leading-none">
                                    총 {total.toLocaleString()}건
                                </span>
                            </div>
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart margin={{ top: 18, right: 24, bottom: 18, left: 24 }}>
                                    <Pie
                                        data={pieSlices}
                                        cx="50%"
                                        cy="50%"
                                        innerRadius={52}
                                        outerRadius={84}
                                        paddingAngle={pieSlices.length > 1 ? 2 : 0}
                                        dataKey="value"
                                        nameKey="name"
                                        isAnimationActive={false}
                                        label={renderDonutPercentLabel}
                                        labelLine={false}
                                    >
                                        {pieSlices.map((entry, index) => (
                                            <Cell key={`cell-${entry.name}-${index}`} fill={entry.__color} />
                                        ))}
                                    </Pie>
                                    <Tooltip content={<CustomTooltip />} />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                    <DashboardChartLegend
                        title={title}
                        data={safeData}
                        total={total}
                        colorOf={colorOf}
                        leaderNames={topSummary?.leaderNames}
                    />
                </>
            )}
        </div>
    );
});

export interface ReportBarChartProps {
    title: string;
    subtitle?: string;
    data: ReportChartDatum[];
    color?: string;
    downloadImage?: (elementId: string, title: string) => void;
    downloadExcel?: (data: ReportChartDatum[], title: string) => void;
    fixedSize?: FixedChartSize;
    showPercentLegend?: boolean;
    titleColor?: string;
    id?: string;
    className?: string;
}

export const ReportBarChart = React.memo(({
    title,
    subtitle,
    data,
    color = '#8884d8',
    downloadImage,
    downloadExcel,
    fixedSize,
    showPercentLegend = false,
    titleColor,
    id,
    className,
}: ReportBarChartProps) => {
    const chartId = id || `chart-${title.replace(/\s+/g, '-')}`;
    const safeData = Array.isArray(data) ? data : [];
    const total = safeData.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
    const isEmpty = safeData.length === 0 || total === 0;
    const topSummary = fixedSize ? null : buildTopRankSummary(safeData, total);

    if (fixedSize) {
        const fixedBarChart = (
            <BarChart
                width={fixedSize.width}
                height={fixedSize.height}
                data={safeData}
                layout="vertical"
                margin={{ top: 10, right: showPercentLegend ? 56 : 48, left: 10, bottom: 10 }}
            >
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
                <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fontSize: showPercentLegend ? 13 : 10, fill: '#475569' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                />
                <YAxis
                    dataKey="name"
                    type="category"
                    width={showPercentLegend ? 88 : 80}
                    tick={{ fontSize: showPercentLegend ? 13 : 11, fill: '#1e293b', fontWeight: 600 }}
                    interval={0}
                    tickFormatter={(val) => normalizeCategoryName(val)}
                    axisLine={{ stroke: '#cbd5e1' }}
                />
                <Tooltip content={<CustomTooltip />} />
                <Bar
                    dataKey="value"
                    fill={color}
                    barSize={showPercentLegend ? 18 : 16}
                    radius={[0, 4, 4, 0]}
                    isAnimationActive={false}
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
                        fixedBarChart
                    )}
                </div>
                {showPercentLegend && !isEmpty && (
                    <ChartPercentLegend title={title} data={safeData} total={total} colorOf={() => color} />
                )}
            </div>
        );
    }

    const leaderBarColor = color.toLowerCase() === '#f59e0b' ? '#B45309' : '#D97706';
    const normalizedBarData = safeData.map((item) => {
        const name = normalizeCategoryName(item.name);
        const value = Number(item.value) || 0;
        const isLeader = value > 0 && Boolean(topSummary?.leaderNames.has(name));
        return {
            name,
            value,
            __total: total,
            __isLeader: isLeader,
            __fill: isLeader ? leaderBarColor : color,
        };
    });

    const maxNameLength = Math.max(...normalizedBarData.map((item) => item.name.length), 4);
    const yAxisWidth = maxNameLength <= 6 ? 78 : maxNameLength <= 10 ? maxNameLength * 12 + 16 : 136;
    const hasMultiLineTick = normalizedBarData.some((item) => item.name.length > 10);
    const rowHeight = hasMultiLineTick ? 38 : 32;
    const chartHeight = Math.max(216, normalizedBarData.length * rowHeight + 28);

    const renderFullYAxisTick = (props: any) => {
        const x = Number(props.x) || 0;
        const y = Number(props.y) || 0;
        const rawValue = normalizeCategoryName(props.payload?.value);
        const isLeader = Boolean(topSummary?.leaderNames.has(rawValue));
        const lines = splitLongAxisLabel(rawValue, 10);

        return (
            <text
                x={x - 6}
                y={y}
                textAnchor="end"
                fill={isLeader ? '#B45309' : '#1e293b'}
                style={{ fontSize: 12, fontWeight: isLeader ? 800 : 600 }}
            >
                {lines.length === 1 ? (
                    <tspan x={x - 6} dy="0.35em">
                        {lines[0]}
                    </tspan>
                ) : (
                    lines.map((line, idx) => (
                        <tspan key={idx} x={x - 6} dy={idx === 0 ? '-0.2em' : '1.2em'}>
                            {line}
                        </tspan>
                    ))
                )}
            </text>
        );
    };

    const barColorOf = (index: number) => normalizedBarData[index]?.__fill || color;

    return (
        <div
            id={chartId}
            data-report-card={title}
            className={`bg-white p-[21px] rounded-[24px] shadow-sm border border-slate-200 flex flex-col h-full chart-wrapper max-w-[100vw] ${className || ''}`}
        >
            <DashboardCardHeader
                title={title}
                subtitle={subtitle}
                chartId={chartId}
                data={safeData}
                total={total}
                isEmpty={isEmpty}
                topSummary={topSummary}
                downloadImage={downloadImage}
                downloadExcel={downloadExcel}
            />
            {isEmpty ? (
                <div className="flex-1 min-h-[220px] flex flex-col items-center justify-center text-slate-400 text-sm gap-2">
                    <span>📊</span>
                    <span>표시할 통계 데이터가 없습니다.</span>
                </div>
            ) : (
                <>
                    <div className="flex-1 w-full flex items-center my-1">
                        <div className="w-full" style={{ height: chartHeight }}>
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart
                                data={normalizedBarData}
                                layout="vertical"
                                margin={{ top: 8, right: 94, left: 6, bottom: 8 }}
                            >
                                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
                                <XAxis
                                    type="number"
                                    allowDecimals={false}
                                    tick={{ fontSize: 11, fill: '#64748b' }}
                                    axisLine={{ stroke: '#cbd5e1' }}
                                />
                                <YAxis
                                    dataKey="name"
                                    type="category"
                                    width={yAxisWidth}
                                    interval={0}
                                    tick={renderFullYAxisTick}
                                    axisLine={{ stroke: '#cbd5e1' }}
                                />
                                <Tooltip content={<CustomTooltip />} />
                                <Bar
                                    dataKey="value"
                                    barSize={18}
                                    radius={[0, 6, 6, 0]}
                                    isAnimationActive={false}
                                >
                                    {normalizedBarData.map((entry, index) => (
                                        <Cell key={`bar-cell-${entry.name}-${index}`} fill={entry.__fill} />
                                    ))}
                                    <LabelList
                                        dataKey="value"
                                        position="right"
                                        fontSize={12}
                                        fontWeight={800}
                                        fill="#1e293b"
                                        formatter={(v: any) => {
                                            const n = Number(v) || 0;
                                            return `${n.toLocaleString()}건 (${formatChartPercent(n, total)})`;
                                        }}
                                    />
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                        </div>
                    </div>
                    <DashboardChartLegend
                        title={title}
                        data={safeData}
                        total={total}
                        colorOf={barColorOf}
                        leaderNames={topSummary?.leaderNames}
                    />
                </>
            )}
        </div>
    );
});
