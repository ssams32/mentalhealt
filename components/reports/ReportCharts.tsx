import React from 'react';
import {
    PieChart,
    Pie,
    Cell,
    Tooltip,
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
    '#0f766e',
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

const PrintReportCardHeader: React.FC<{
    title: string;
    titleColor?: string;
    total: number;
    isEmpty: boolean;
    topSummary: TopRankSummary | null;
}> = ({ title, titleColor, total, isEmpty, topSummary }) => (
    <div style={{ marginBottom: 4 }}>
        <div
            style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
            }}
        >
            <h4
                style={{
                    fontWeight: 800,
                    fontSize: 14,
                    color: titleColor || '#0f172a',
                    margin: 0,
                    lineHeight: 1.35,
                    wordBreak: 'keep-all',
                }}
            >
                {title}
            </h4>
            {!isEmpty && (
                <span
                    data-chart-total={title}
                    style={{
                        fontSize: 14,
                        fontWeight: 900,
                        color: '#0f172a',
                        fontVariantNumeric: 'tabular-nums',
                        lineHeight: 1.2,
                    }}
                >
                    총 {total.toLocaleString()}건
                </span>
            )}
        </div>
        {!isEmpty && topSummary && (
            <div
                style={{
                    marginTop: 4,
                    paddingBottom: 5,
                    borderBottom: '1px solid #e2e8f0',
                }}
            >
                <span
                    data-chart-top={title}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        borderRadius: 8,
                        backgroundColor: '#FFFBEB',
                        border: '1px solid #FDE68A',
                        padding: '2px 8px',
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: '#B45309',
                        lineHeight: 1.4,
                        wordBreak: 'keep-all',
                        WebkitPrintColorAdjust: 'exact',
                        printColorAdjust: 'exact',
                    }}
                >
                    {topSummary.label}
                </span>
            </div>
        )}
    </div>
);

const PrintReportChartLegend: React.FC<{
    title: string;
    data: ReportChartDatum[];
    total: number;
    colorOf: (index: number) => string;
    leaderNames?: Set<string>;
    columns?: 2 | 3;
}> = ({ title, data, total, colorOf, leaderNames, columns = 2 }) => (
    <div
        data-chart-legend={title}
        style={{
            marginTop: 'auto',
            paddingTop: 5,
            borderTop: '1px solid #e2e8f0',
            display: 'grid',
            gridTemplateColumns: columns === 3 ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))',
            gap: '3px 6px',
        }}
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
                    style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 5,
                        borderRadius: 6,
                        padding: '2px 6px',
                        backgroundColor: isLeader ? '#FFFBEB' : isZero ? '#ffffff' : '#f8fafc',
                        border: isLeader
                            ? '1px solid #FDE68A'
                            : isZero
                              ? '1px dashed #cbd5e1'
                              : '1px solid #e2e8f0',
                        opacity: isZero ? 0.65 : 1,
                        fontSize: 11,
                        lineHeight: 1.32,
                        wordBreak: 'keep-all',
                        WebkitPrintColorAdjust: 'exact',
                        printColorAdjust: 'exact',
                    }}
                >
                    <span
                        aria-hidden="true"
                        style={{
                            width: 9,
                            height: 9,
                            borderRadius: 9999,
                            flexShrink: 0,
                            marginTop: 3,
                            backgroundColor: colorOf(index),
                            border: '1px solid rgba(15, 23, 42, 0.2)',
                            WebkitPrintColorAdjust: 'exact',
                            printColorAdjust: 'exact',
                        }}
                    />
                    <span
                        style={{
                            minWidth: 0,
                            flex: 1,
                            fontWeight: isLeader ? 800 : 700,
                            color: isLeader ? '#92400E' : '#1e293b',
                            fontVariantNumeric: 'tabular-nums',
                        }}
                    >
                        {name} {count.toLocaleString()}건 ({pct})
                    </span>
                </div>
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
    const topSummary = buildTopRankSummary(safeData, total);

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
                    style={{ fontSize: fixedSize ? 12 : 13, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}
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
                    style={{ fontSize: fixedSize ? 11 : 12, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}
                >
                    {pctLabel}
                </text>
            </g>
        );
    };

    const fixedMinDim = fixedSize ? Math.min(fixedSize.width, fixedSize.height) : 0;
    const resolvedOuterRadius = fixedSize ? Math.max(54, Math.min(78, Math.round(fixedMinDim * 0.36))) : 84;
    const resolvedInnerRadius = fixedSize ? Math.round(resolvedOuterRadius * 0.62) : 52;
    const pieMargin = fixedSize
        ? { top: 10, right: 18, bottom: 10, left: 18 }
        : { top: 18, right: 24, bottom: 18, left: 24 };

    const pieElement = (
        <Pie
            data={pieSlices}
            cx="50%"
            cy="50%"
            innerRadius={resolvedInnerRadius}
            outerRadius={resolvedOuterRadius}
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
    );

    if (fixedSize) {
        return (
            <div
                data-report-chart={title}
                style={{
                    border: titleColor ? '1px solid #333' : '1px solid #cbd5e1',
                    borderRadius: titleColor ? 6 : 12,
                    background: '#ffffff',
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    breakInside: 'avoid',
                    pageBreakInside: 'avoid',
                }}
            >
                <PrintReportCardHeader
                    title={title}
                    titleColor={titleColor}
                    total={total}
                    isEmpty={isEmpty}
                    topSummary={topSummary}
                />
                {isEmpty ? (
                    <p style={{ color: '#94a3b8', fontSize: 12, padding: '24px 0', textAlign: 'center', margin: 0 }}>
                        표시할 통계 데이터가 없습니다.
                    </p>
                ) : (
                    <>
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                overflow: 'hidden',
                                margin: '2px 0',
                            }}
                        >
                            <div
                                style={{
                                    position: 'relative',
                                    width: fixedSize.width,
                                    height: fixedSize.height,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}
                            >
                                <div
                                    aria-hidden="true"
                                    style={{
                                        pointerEvents: 'none',
                                        position: 'absolute',
                                        inset: 0,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                >
                                    <span style={{ fontSize: 10, fontWeight: 700, color: '#64748b', lineHeight: 1 }}>
                                        합계
                                    </span>
                                    <span
                                        style={{
                                            fontSize: 13,
                                            fontWeight: 900,
                                            color: '#0f172a',
                                            marginTop: 3,
                                            lineHeight: 1,
                                            fontVariantNumeric: 'tabular-nums',
                                        }}
                                    >
                                        총 {total.toLocaleString()}건
                                    </span>
                                </div>
                                <PieChart width={fixedSize.width} height={fixedSize.height} margin={pieMargin}>
                                    {pieElement}
                                    <Tooltip content={<CustomTooltip />} />
                                </PieChart>
                            </div>
                        </div>
                        <PrintReportChartLegend
                            title={title}
                            data={safeData}
                            total={total}
                            colorOf={colorOf}
                            leaderNames={topSummary?.leaderNames}
                            columns={2}
                        />
                    </>
                )}
            </div>
        );
    }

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
                                <PieChart margin={pieMargin}>
                                    {pieElement}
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
    titleColor?: string;
    id?: string;
    className?: string;
}

export const ReportBarChart = React.memo(({
    title,
    subtitle,
    data,
    color = '#0f766e',
    downloadImage,
    downloadExcel,
    fixedSize,
    titleColor,
    id,
    className,
}: ReportBarChartProps) => {
    const chartId = id || `chart-${title.replace(/\s+/g, '-')}`;
    const safeData = Array.isArray(data) ? data : [];
    const total = safeData.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
    const isEmpty = safeData.length === 0 || total === 0;
    const topSummary = buildTopRankSummary(safeData, total);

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

    const barChartChildren = (
        <>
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
                barSize={fixedSize ? 15 : 18}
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
        </>
    );

    if (fixedSize) {
        const fixedRowHeight = hasMultiLineTick ? 36 : 24;
        const resolvedFixedHeight = Math.max(fixedSize.height, normalizedBarData.length * fixedRowHeight + 24);
        return (
            <div
                data-report-chart={title}
                style={{
                    border: titleColor ? '1px solid #333' : '1px solid #cbd5e1',
                    borderRadius: titleColor ? 6 : 12,
                    background: '#ffffff',
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    breakInside: 'avoid',
                    pageBreakInside: 'avoid',
                }}
            >
                <PrintReportCardHeader
                    title={title}
                    titleColor={titleColor}
                    total={total}
                    isEmpty={isEmpty}
                    topSummary={topSummary}
                />
                {isEmpty ? (
                    <p style={{ color: '#94a3b8', fontSize: 12, padding: '24px 0', textAlign: 'center', margin: 0 }}>
                        표시할 통계 데이터가 없습니다.
                    </p>
                ) : (
                    <>
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                overflow: 'hidden',
                                margin: '2px 0',
                            }}
                        >
                            <BarChart
                                width={fixedSize.width}
                                height={resolvedFixedHeight}
                                data={normalizedBarData}
                                layout="vertical"
                                margin={{ top: 4, right: 94, left: 6, bottom: 4 }}
                            >
                                {barChartChildren}
                            </BarChart>
                        </div>
                        <PrintReportChartLegend
                            title={title}
                            data={safeData}
                            total={total}
                            colorOf={barColorOf}
                            leaderNames={topSummary?.leaderNames}
                            columns={3}
                        />
                    </>
                )}
            </div>
        );
    }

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
                                {barChartChildren}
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
