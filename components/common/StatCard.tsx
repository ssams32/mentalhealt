import { BarChart3Icon } from 'lucide-react';
import React from 'react';

interface StatCardProps {
    title: string;
    value: string | number;
    color?: string;
}

const StatCard: React.FC<StatCardProps> = ({ title, value, color = 'bg-slate-300' }) => (
    <div className="p-4 bg-white flex items-start justify-between gap-3">
        <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
                <span className={`w-1 h-4 rounded ${color}`} />
                <p className="text-xs font-semibold text-slate-500">{title}</p>
            </div>
            <p className="text-2xl font-bold text-slate-900 tabular-nums">{value}</p>
        </div>
        <span className="text-slate-400 p-1 shrink-0">
            <BarChart3Icon className="w-4 h-4" />
        </span>
    </div>
);

export default StatCard;
