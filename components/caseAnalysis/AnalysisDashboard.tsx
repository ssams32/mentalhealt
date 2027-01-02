import React, { useState } from 'react';
import { AnalysisResult, User } from '../../types';
import { StaffEntry } from './StaffSettingsPanel';
import SummaryCards from './SummaryCards';
import DiagnosticsPanel from './DiagnosticsPanel';
import CounselorPerformanceTab from './tabs/CounselorPerformanceTab';
import GeneralAnalysisTab from './tabs/GeneralAnalysisTab';
import ISPAnalysisTab from './tabs/ISPAnalysisTab';
import MemberAnalysisTab from './tabs/MemberAnalysisTab';
import BriefingTab from './tabs/BriefingTab';
import { PieChart, Users, FileText, Target, ClipboardList } from 'lucide-react';

interface AnalysisDashboardProps {
    analysisResult: AnalysisResult;
    dateRange: { start: string; end: string };
    currentUser?: User;
    systemStaff?: StaffEntry[];
    extraStaff?: StaffEntry[];
}

const TabButton: any = ({ label, icon: Icon, isActive, onClick }: any) => (
    <button
        type="button"
        onClick={onClick}
        className={`flex items-center gap-2 px-4 py-3 border-b-2 transition-colors font-semibold text-xs whitespace-nowrap ${
            isActive
                ? 'border-teal-700 text-teal-800 bg-teal-50/50'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
        }`}
    >
        <Icon size={15} className="shrink-0" />
        <span>{label}</span>
    </button>
);

const AnalysisDashboard: React.FC<AnalysisDashboardProps> = ({
    analysisResult: initialResult,
    dateRange,
    currentUser,
    systemStaff,
    extraStaff
}) => {
    const TABS = [
        { id: 'counselor', label: '상담사별 분석', icon: Users },
        { id: 'general', label: '일반상담 분석', icon: PieChart },
        { id: 'member', label: '회원/월별 분석', icon: FileText },
        { id: 'isp', label: 'ISP 수립률', icon: Target },
        { id: 'briefing', label: '풀브리핑 회의', icon: ClipboardList },
    ];
    const [activeTabId, setActiveTabId] = useState(TABS[0].id);

    return (
        <div className="space-y-5">
            <SummaryCards counselorData={initialResult.counselorPerformance} />

            <DiagnosticsPanel analysisResult={initialResult} dateRange={dateRange} />

            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden min-h-[480px]">
                <div className="flex overflow-x-auto border-b border-slate-200 px-4 bg-white custom-scrollbar">
                    {TABS.map(tab => (
                        <TabButton
                            key={tab.id}
                            label={tab.label}
                            icon={tab.icon}
                            isActive={activeTabId === tab.id}
                            onClick={() => setActiveTabId(tab.id)}
                        />
                    ))}
                </div>

                <div className="p-5">
                    {activeTabId === 'counselor' && <CounselorPerformanceTab data={initialResult.counselorPerformance} dateRange={dateRange} />}
                    {activeTabId === 'general' && <GeneralAnalysisTab data={initialResult.counselorPerformance} dateRange={dateRange} />}
                    {activeTabId === 'member' && <MemberAnalysisTab data={initialResult.memberPerformance} dateRange={dateRange} />}
                    {activeTabId === 'isp' && <ISPAnalysisTab analysisResult={initialResult} dateRange={dateRange} />}
                    {activeTabId === 'briefing' && (
                        <BriefingTab
                            analysisResult={initialResult}
                            dateRange={dateRange}
                            currentUser={currentUser}
                            systemStaff={systemStaff}
                            extraStaff={extraStaff}
                        />
                    )}
                </div>
            </div>
        </div>
    );
};

export default AnalysisDashboard;
