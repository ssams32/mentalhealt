import React from 'react';
import type { ReportsPrintSummaryModel } from '../../utils/reportsExport';

const cellClass = 'border border-slate-300 px-2 py-1';

interface ReportsPrintSummaryProps {
    summary: ReportsPrintSummaryModel;
}

const ReportsPrintSummary: React.FC<ReportsPrintSummaryProps> = ({ summary }) => (
    <div className="text-slate-900 text-xs" data-testid="reports-print-summary">
        <h2 className="text-xl font-black text-center">{summary.title}</h2>
        <p className="text-center font-bold mt-1 mb-4">
            구분: {summary.tabLabel} · 기간: {summary.periodLabel} · 출력일: {summary.printedDate}
        </p>

        <h3 className="font-black text-sm mb-1">총괄</h3>
        <table className="w-full border-collapse mb-4">
            <tbody>
                <tr>
                    {summary.metrics.map(metric => (
                        <React.Fragment key={metric.label}>
                            <th className={`${cellClass} bg-slate-100 text-left font-bold`}>{metric.label}</th>
                            <td className={`${cellClass} text-right font-black`}>{metric.value}</td>
                        </React.Fragment>
                    ))}
                </tr>
            </tbody>
        </table>

        <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            {summary.tables.map(table => (
                <section
                    key={table.title}
                    className={table.columns.length > 3 ? 'col-span-2' : ''}
                    style={{ breakInside: 'avoid' }}
                >
                    <h3 className="font-black text-sm mb-1">{table.title}</h3>
                    <table className="w-full border-collapse">
                        <thead>
                            <tr>
                                {table.columns.map(column => (
                                    <th key={column} className={`${cellClass} bg-slate-100 font-bold`}>
                                        {column}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.map((row, rowIndex) => {
                                const isLast = table.emphasizeLastRow && rowIndex === table.rows.length - 1;
                                return (
                                    <tr key={rowIndex} className={isLast ? 'font-black bg-slate-50' : ''}>
                                        {row.map((cell, colIndex) => (
                                            <td
                                                key={colIndex}
                                                className={`${cellClass} ${colIndex === 0 ? 'text-left' : 'text-right'}`}
                                            >
                                                {cell}
                                            </td>
                                        ))}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </section>
            ))}
        </div>
    </div>
);

export default ReportsPrintSummary;
