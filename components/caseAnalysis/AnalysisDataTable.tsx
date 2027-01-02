
import React from 'react';

interface Column {
    header: string;
    accessor: string;
    textAlign?: string;
}

interface AnalysisDataTableProps {
    columns: Column[];
    data: any[];
    title?: string;
}

const AnalysisDataTable: React.FC<AnalysisDataTableProps> = ({ columns, data, title }) => (
    <div className="bg-white p-5 rounded-lg border border-slate-200">
        {title && <h3 className="text-sm font-bold text-slate-900 mb-3">{title}</h3>}
        <div className="overflow-x-auto max-h-96">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 sticky top-0">
                    <tr>
                        {columns.map(col => (
                            <th key={col.header} className={`px-4 py-3 text-left font-semibold text-slate-600 whitespace-nowrap ${col.textAlign || ''}`}>
                                {col.header}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 tabular-nums">
                    {data.map((row, rowIndex) => (
                        <tr key={rowIndex} className="hover:bg-slate-50">
                            {columns.map(col => (
                                <td key={col.accessor} className={`px-4 py-3 text-slate-700 whitespace-nowrap ${col.textAlign || ''}`}>
                                    {row[col.accessor]}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    </div>
);

export default AnalysisDataTable;
