import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const ALLOWED_RADII = new Set(['rounded-lg', 'rounded']);

export const SCREEN_FILE_GROUPS = {
    caseAnalysis: [
        'components/layout/PageContainer.tsx',
        'components/caseAnalysis/CaseAnalysisSystem.tsx',
        'components/caseAnalysis/AnalysisDashboard.tsx',
        'components/caseAnalysis/AnalysisChart.tsx',
        'components/caseAnalysis/AnalysisDataTable.tsx',
        'components/caseAnalysis/DiagnosticsPanel.tsx',
        'components/caseAnalysis/FileUploadArea.tsx',
        'components/caseAnalysis/FilterControls.tsx',
        'components/caseAnalysis/StaffSettingsPanel.tsx',
        'components/caseAnalysis/SummaryCards.tsx',
        'components/caseAnalysis/tabs/CounselorPerformanceTab.tsx',
        'components/caseAnalysis/tabs/GeneralAnalysisTab.tsx',
        'components/caseAnalysis/tabs/MemberAnalysisTab.tsx',
        'components/caseAnalysis/tabs/ISPAnalysisTab.tsx',
        'components/caseAnalysis/tabs/BriefingTab.tsx',
    ],
    surveyManagement: [
        'components/survey/SurveyManagementPage.tsx',
        'components/survey/SurveyCharts.tsx',
        'components/survey/SurveyScaleResultsSection.tsx',
    ],
    data: [
        'components/data/DataManagementPage.tsx',
        'components/common/StatCard.tsx',
    ],
    budget: [
        'components/budget/BudgetPage.tsx',
        'components/budget/BudgetReconcileTab.tsx',
        'components/budget/ResolutionUnclassifiedPanel.tsx',
    ],
    assets: [
        'components/assets/AssetAuditLogPage.tsx',
        'components/assets/AssetDashboard.tsx',
        'components/assets/AssetDataPage.tsx',
        'components/assets/AssetHistoryList.tsx',
        'components/assets/AssetInventoryPage.tsx',
        'components/assets/AssetLabelsPage.tsx',
        'components/assets/AssetListPage.tsx',
        'components/assets/AssetOfficeMap.tsx',
        'components/assets/AssetPhoto.tsx',
        'components/assets/AssetPlacesPanel.tsx',
        'components/assets/AssetProblemForm.tsx',
        'components/assets/AssetScanPage.tsx',
        'components/assets/AssetScanPlace.tsx',
        'components/assets/RoomSpotMap.tsx',
        'components/assets/SoftwareLicensePanel.tsx',
        'components/assets/SoftwarePage.tsx',
        'components/assets/SoftwarePcPanel.tsx',
        'components/assets/SoftwarePcPrograms.tsx',
        'components/assets/officeDrawing.tsx',
        'components/assets/softwareForms.tsx',
        'components/assets/three/AvatarEditor.tsx',
        'components/assets/three/OfficeView3D.tsx',
    ],
    mhisHelperWrappers: [
        'components/ocro/OcroOrganizerWorkspace.tsx',
        'components/ocro/OcroStickyNoteHost.tsx',
        'components/mhis/MhisFillButton.tsx',
        'components/mhis/MhisSyncStatusWidget.tsx',
        'components/mhis/MhisTemplatesPanel.tsx',
        'components/mhis/MhisTransferModal.tsx',
    ],
};

function assertUnslopInvariants(groupName, files) {
    const unexpectedRadii = [];
    const invalidSpacings = [];
    const emojiHits = [];
    const slopEffects = [];
    const shoutingWeights = [];
    const purpleHits = [];

    for (const relPath of files) {
        const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');

        for (const match of src.matchAll(/\brounded(?:-[A-Za-z0-9[\]var().%-]+)?(?=\s|["'`]|$)/g)) {
            if (!ALLOWED_RADII.has(match[0])) {
                unexpectedRadii.push(`${relPath}: ${match[0]}`);
            }
        }

        for (const match of src.matchAll(/\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|space-x|space-y)-(?:\d+\.5|px|\[[^\]]+\])(?=\s|["'`]|$)/g)) {
            invalidSpacings.push(`${relPath}: ${match[0]}`);
        }

        for (const match of src.matchAll(/var\(--(?:space|card|content|modal|font|radius|brand|shadow)[^)]*\)/g)) {
            invalidSpacings.push(`${relPath}: ${match[0]}`);
        }

        const decorativeEmojiScanSrc =
            relPath === 'components/budget/BudgetPage.tsx'
                ? src
                      .replace(/const getBudgetItemEmoji = \(name: string, customMap: Record<string, string> = \{\}\) => \{[\s\S]*?\r?\n\};/, '')
                      .replace(/\{\['📁'[^\r\n]+\]\.map\(emoji => \(/, '{[].map(emoji => (')
                : src;

        if (/\p{Extended_Pictographic}/u.test(decorativeEmojiScanSrc)) {
            emojiHits.push(relPath);
        }

        for (const match of src.matchAll(/\b(?:bg-gradient-[A-Za-z0-9-]+|backdrop-blur(?:-[A-Za-z0-9]+)?|blur-(?:xl|2xl|3xl)|animate-entrance|animate-ping|animate-in|animate-bounce|shadow-xl|shadow-2xl)\b/g)) {
            slopEffects.push(`${relPath}: ${match[0]}`);
        }

        for (const match of src.matchAll(/\b(?:font-black|font-extrabold|font-mono)\b/g)) {
            shoutingWeights.push(`${relPath}: ${match[0]}`);
        }

        for (const match of src.matchAll(/\b[A-Za-z0-9:/_-]*(?:indigo|violet|purple)[A-Za-z0-9:/_-]*\b|#(6366f1|4f46e5|8b5cf6|a78bfa|7c3aed|a855f7|8884d8|eef2ff|4338ca|f5f3ff|ede9fe|5b21b6|6d28d9)\b/gi)) {
            purpleHits.push(`${relPath}: ${match[0]}`);
        }
    }

    assert.deepEqual(purpleHits, [], `[${groupName}] zero purple tokens allowed. Found: ${purpleHits.join(', ')}`);
    assert.deepEqual(unexpectedRadii, [], `[${groupName}] only rounded-lg (8px) and rounded (4px) allowed. Found: ${unexpectedRadii.join(', ')}`);
    assert.deepEqual(invalidSpacings, [], `[${groupName}] only 4px-multiple spacing allowed. Found: ${invalidSpacings.join(', ')}`);
    assert.deepEqual(emojiHits, [], `[${groupName}] zero decorative emojis allowed. Found: ${emojiHits.join(', ')}`);
    assert.deepEqual(slopEffects, [], `[${groupName}] zero gradients/glass-blur/entrance-animations/heavy-shadows allowed. Found: ${slopEffects.join(', ')}`);
    assert.deepEqual(shoutingWeights, [], `[${groupName}] zero font-black/font-extrabold/font-mono allowed. Found: ${shoutingWeights.join(', ')}`);
}

export const REPORTS_FILES = [
    'components/reports/ReportsPage.tsx',
    'components/reports/ReportCharts.tsx',
    'components/reports/PerformanceReportView.tsx',
    'components/reports/CaseMeetingReportView.tsx',
    'components/reports/CaseMeetingDocument.tsx',
    'components/reports/ReportsPrintSummary.tsx',
    'components/reports/SuicideStatsView.tsx',
];

const PURPLE_REGEX =
    /\b[A-Za-z0-9:/_-]*(?:indigo|violet|purple)[A-Za-z0-9:/_-]*\b|#(6366f1|4f46e5|8b5cf6|a78bfa|7c3aed|a855f7|8884d8|eef2ff|4338ca|f5f3ff|ede9fe|5b21b6|6d28d9)\b/gi;

describe('remaining menus unslop design invariants', () => {
        for (const [groupName, files] of Object.entries(SCREEN_FILE_GROUPS)) {
        it(`enforces unslop invariants across ${groupName} screen files`, () => {
            assertUnslopInvariants(groupName, files);
        });
    }

    it('restores BudgetPage customEmojis subject icon rendering and 34-preset emojiModal picker', () => {
        const budgetSrc = fs.readFileSync(path.join(repoRoot, 'components/budget/BudgetPage.tsx'), 'utf8');
        assert.equal(budgetSrc.includes('{getBudgetItemEmoji(row.name, customEmojis)}'), true);
        assert.equal(budgetSrc.includes('if (customMap[name] || customMap[normalizeBudgetItem(name)])'), true);
        assert.equal(budgetSrc.includes("['📁', '💰', '💸', '💵', '🏦'"), true);
        assert.equal(budgetSrc.includes("['01', '02', '03', '04', '05', '06']"), false);
    });

    it('preserves reports screen frame & zero purple while restoring HEAD graphic chart and table formats', () => {
        const purpleHits = [];
        for (const relPath of REPORTS_FILES) {
            const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
            for (const match of src.matchAll(PURPLE_REGEX)) {
                purpleHits.push(`${relPath}: ${match[0]}`);
            }
        }
        assert.deepEqual(purpleHits, [], `[reports] zero purple tokens allowed. Found: ${purpleHits.join(', ')}`);

        const reportsPageSrc = fs.readFileSync(path.join(repoRoot, 'components/reports/ReportsPage.tsx'), 'utf8');
        const reportChartsSrc = fs.readFileSync(path.join(repoRoot, 'components/reports/ReportCharts.tsx'), 'utf8');
        const suicideStatsSrc = fs.readFileSync(path.join(repoRoot, 'components/reports/SuicideStatsView.tsx'), 'utf8');

        // Screen frame & header cleanup retained
        assert.equal(reportsPageSrc.includes('Executive Intelligence'), false);
        assert.equal(reportsPageSrc.includes('backdrop-blur'), false);
        assert.equal(reportsPageSrc.includes('<header className="bg-white border-b border-slate-200'), true);

        // ReportCharts HEAD graphic styles restored (with #8884d8 -> #0f766e)
        for (const token of [
            "'#0088FE'",
            "'#00C49F'",
            "'#FFBB28'",
            "'#FF8042'",
            "'#0f766e'",
            "'#82ca9d'",
            "'#10b981'",
            'rounded-[24px]',
            'w-2.5 h-2.5 rounded-full',
            'rounded-xl bg-[#FFFBEB] border border-[#FDE68A]',
        ]) {
            assert.equal(reportChartsSrc.includes(token), true, `ReportCharts.tsx expected token: ${token}`);
        }

        // SuicideStatsView HEAD bar colors, shapes, and warm table formatting restored
        for (const token of [
            'bg-[#D6C7BC]',
            'rounded-t-[1.5px]',
            'bg-[#B45309]',
            'bg-[#1D5E9E]',
            'bg-[#786B65]',
            'bg-[#A8A29E]',
            'rounded-t-[2px]',
            'bg-[#F7F4F0] border-b border-[#E5DDD5]',
        ]) {
            assert.equal(suicideStatsSrc.includes(token), true, `SuicideStatsView.tsx expected token: ${token}`);
        }

        // ReportsPage HEAD table & card formats restored (purple replaced)
        for (const token of [
            'bg-slate-800 text-white font-black tracking-tighter',
            'bg-slate-900 text-white font-black',
            'bg-teal-700 rounded-br-2xl',
            'bg-teal-50 text-teal-700 font-bold',
            'text-emerald-600 bg-emerald-50/20',
            'text-blue-600 bg-blue-50/30',
            'text-pink-600 bg-pink-50/30',
        ]) {
            assert.equal(reportsPageSrc.includes(token), true, `ReportsPage.tsx expected token: ${token}`);
        }
    });
});
