import React, { useState } from 'react';
import { Calendar, Users, Building2, Filter, ChevronDown, Check } from 'lucide-react';

const FilterChip: any = ({ label, isSelected, onClick }: any) => (
    <button
        type="button"
        onClick={onClick}
        className={`flex items-center gap-1 px-3 py-1 rounded text-xs font-semibold transition-colors border ${
            isSelected
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
        }`}
    >
        {isSelected && <Check size={12} strokeWidth={2.5} />}
        <span>{label}</span>
    </button>
);

interface FilterControlsProps {
    departments: string[];
    counselors: string[];
    selectedDepartments: string[];
    setSelectedDepartments: React.Dispatch<React.SetStateAction<string[]>>;
    selectedCounselors: string[];
    setSelectedCounselors: React.Dispatch<React.SetStateAction<string[]>>;
    dateRange: { start: string; end: string };
    setDateRange: React.Dispatch<React.SetStateAction<{ start: string; end: string }>>;
    isRestrictedUser?: boolean;
    userTeam?: string;
}

const FilterControls: React.FC<FilterControlsProps> = ({
    departments,
    counselors,
    selectedDepartments,
    setSelectedDepartments,
    selectedCounselors,
    setSelectedCounselors,
    dateRange,
    setDateRange,
    isRestrictedUser = false,
    userTeam = ''
}) => {
    const [isOpen, setIsOpen] = useState(true);

    const handleDeptChange = (dept: string) => {
        setSelectedDepartments(prev =>
            prev.includes(dept) ? prev.filter(d => d !== dept) : [...prev, dept]
        );
    };

    const handleCounselorChange = (counselor: string) => {
        setSelectedCounselors(prev =>
            prev.includes(counselor) ? prev.filter(c => c !== counselor) : [...prev, counselor]
        );
    };

    const handleDateChange = (type: 'start' | 'end', value: string) => {
        setDateRange(prev => ({ ...prev, [type]: value }));
    };

    return (
        <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
            <button
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                className="w-full flex justify-between items-center px-5 py-3 bg-white hover:bg-slate-50 transition-colors text-slate-800"
            >
                <div className="flex items-center gap-2">
                    <Filter size={15} className="shrink-0" />
                    <span className="text-sm font-bold text-slate-900">필터 및 분석 기간 설정</span>
                    <span className="text-xs font-medium text-slate-500 tabular-nums">
                        {dateRange.start} ~ {dateRange.end}
                    </span>
                </div>
                <ChevronDown size={16} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
            </button>

            {isOpen && (
                <div className="px-5 py-4 border-t border-slate-200 space-y-4">
                    <div className="space-y-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                            <Calendar size={14} className="shrink-0" />
                            <span>분석 기간</span>
                        </div>
                        <div className="inline-flex items-center gap-2 bg-slate-50 p-1 rounded border border-slate-200">
                            <input
                                type="date"
                                value={dateRange.start}
                                onChange={(e) => handleDateChange('start', e.target.value)}
                                className="bg-white border border-slate-200 text-slate-700 text-xs font-semibold rounded focus:border-teal-700 px-3 h-9 outline-none tabular-nums"
                            />
                            <span className="text-slate-400 font-semibold">~</span>
                            <input
                                type="date"
                                value={dateRange.end}
                                onChange={(e) => handleDateChange('end', e.target.value)}
                                className="bg-white border border-slate-200 text-slate-700 text-xs font-semibold rounded focus:border-teal-700 px-3 h-9 outline-none tabular-nums"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 tabular-nums">
                                    <Building2 size={14} className="shrink-0" />
                                    <span>부서 ({selectedDepartments.length})</span>
                                </div>
                                {isRestrictedUser ? (
                                    <span className="text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 px-2 py-1 rounded">
                                        소속 부서({userTeam || '지정팀'}) 전용
                                    </span>
                                ) : (
                                    <div className="flex gap-2 text-xs font-semibold">
                                        <button type="button" onClick={() => setSelectedDepartments(departments)} className="text-teal-700 hover:bg-teal-50 px-2 py-1 rounded">전체 선택</button>
                                        <button type="button" onClick={() => setSelectedDepartments([])} className="text-slate-500 hover:text-slate-800 hover:bg-slate-100 px-2 py-1 rounded">초기화</button>
                                    </div>
                                )}
                            </div>
                            <div className="flex flex-wrap gap-2 p-3 bg-slate-50 rounded border border-slate-200 min-h-[88px] max-h-[192px] overflow-y-auto custom-scrollbar content-start">
                                {departments.length === 0 && <span className="text-xs text-slate-400 p-1">데이터 없음</span>}
                                {departments.map(dept => (
                                    <FilterChip
                                        key={dept}
                                        label={dept}
                                        isSelected={selectedDepartments.includes(dept)}
                                        onClick={() => !isRestrictedUser && handleDeptChange(dept)}
                                    />
                                ))}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 tabular-nums">
                                    <Users size={14} className="shrink-0" />
                                    <span>상담사 ({selectedCounselors.length})</span>
                                </div>
                                <div className="flex gap-2 text-xs font-semibold">
                                    <button type="button" onClick={() => setSelectedCounselors(counselors)} className="text-teal-700 hover:bg-teal-50 px-2 py-1 rounded">전체 선택</button>
                                    <button type="button" onClick={() => setSelectedCounselors([])} className="text-slate-500 hover:text-slate-800 hover:bg-slate-100 px-2 py-1 rounded">초기화</button>
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-2 p-3 bg-slate-50 rounded border border-slate-200 min-h-[88px] max-h-[192px] overflow-y-auto custom-scrollbar content-start">
                                {counselors.length === 0 && <span className="text-xs text-slate-400 p-1">데이터 없음</span>}
                                {counselors.map(c => (
                                    <FilterChip
                                        key={c}
                                        label={c}
                                        isSelected={selectedCounselors.includes(c)}
                                        onClick={() => handleCounselorChange(c)}
                                    />
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default FilterControls;
