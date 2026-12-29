import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { transpileGraph, CASE_MEETING_DOCUMENT_FILES, CASE_MEETING_VIEW_FILES } from './caseMeetingTranspile.js';

function createZeroSizeDomEnvironment() {
    class MiniIFrame {}
    class MiniNode {
        constructor(tag, ns = null) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag : undefined;
            this.namespaceURI = ns || 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
            this._listeners = new Map();
            this.value = '';
        }
        get firstChild() {
            return this.childNodes[0] || null;
        }
        get nextSibling() {
            if (!this.parentNode) return null;
            const i = this.parentNode.childNodes.indexOf(this);
            return this.parentNode.childNodes[i + 1] || null;
        }
        set textContent(v) {
            this.childNodes = [];
            if (this.nodeType === 3) {
                this._text = String(v ?? '');
            } else if (v !== '' && v != null) {
                const t = new MiniNode('#text');
                t._text = String(v);
                t.ownerDocument = this.ownerDocument;
                this.appendChild(t);
            }
        }
        get textContent() {
            return this.nodeType === 3 ? this._text : this.childNodes.map(c => c.textContent).join('');
        }
        set nodeValue(v) {
            this._text = String(v ?? '');
        }
        get nodeValue() {
            return this._text;
        }
        appendChild(child) {
            if (child.parentNode) child.parentNode.removeChild(child);
            child.parentNode = this;
            this.childNodes.push(child);
            return child;
        }
        insertBefore(child, ref) {
            if (!ref) return this.appendChild(child);
            if (child.parentNode) child.parentNode.removeChild(child);
            const i = this.childNodes.indexOf(ref);
            child.parentNode = this;
            if (i === -1) this.childNodes.push(child);
            else this.childNodes.splice(i, 0, child);
            return child;
        }
        removeChild(child) {
            const i = this.childNodes.indexOf(child);
            if (i !== -1) {
                this.childNodes.splice(i, 1);
                child.parentNode = null;
            }
            return child;
        }
        setAttribute(k, v) {
            this.attributes.set(k, String(v));
        }
        setAttributeNS(_ns, k, v) {
            this.attributes.set(k, String(v));
        }
        removeAttribute(k) {
            this.attributes.delete(k);
        }
        getAttribute(k) {
            return this.attributes.get(k) ?? null;
        }
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        }
        removeEventListener(type, fn) {
            if (!this._listeners.has(type)) return;
            this._listeners.set(
                type,
                this._listeners.get(type).filter(f => f !== fn)
            );
        }
        getBoundingClientRect() {
            return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 };
        }
        getBBox() {
            return { x: 0, y: 0, width: 40, height: 14 };
        }
        getElementsByClassName(cls) {
            const out = [];
            for (const c of this.childNodes) {
                if (c.nodeType === 1) {
                    const classes = (c.getAttribute('class') || '').split(/\s+/);
                    if (classes.includes(cls)) out.push(c);
                    out.push(...c.getElementsByClassName(cls));
                }
            }
            return out;
        }
        querySelectorAll(tag) {
            const out = [];
            for (const c of this.childNodes) {
                if (c.nodeType === 1) {
                    if (c.tagName === tag || tag === '*') out.push(c);
                    out.push(...c.querySelectorAll(tag));
                }
            }
            return out;
        }
        get innerHTML() {
            return this.childNodes.map(c => c.outerHTML).join('');
        }
        get outerHTML() {
            if (this.nodeType === 3) return this._text;
            if (this.nodeType === 8) return '';
            const attrs = [...this.attributes.entries()].map(([k, v]) => `${k}="${v}"`).join(' ');
            const styleStr = Object.entries(this.style)
                .filter(([, val]) => val !== undefined && val !== '')
                .map(([k, val]) => `${k.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}:${val}`)
                .join(';');
            const styleAttr = styleStr ? ` style="${styleStr}"` : '';
            return `<${this.tagName}${attrs ? ' ' + attrs : ''}${styleAttr}>${this.innerHTML}</${this.tagName}>`;
        }
    }

    const keys = [
        'window',
        'document',
        'HTMLIFrameElement',
        'SVGElement',
        'HTMLElement',
        'Element',
        'Node',
        'ResizeObserver',
        'IS_REACT_ACT_ENVIRONMENT',
    ];
    const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

    const doc = {
        nodeType: 9,
        documentElement: new MiniNode('html'),
        body: new MiniNode('body'),
        activeElement: null,
        defaultView: null,
        createElement(t) {
            const n = new MiniNode(t);
            n.ownerDocument = doc;
            return n;
        },
        createElementNS(ns, t) {
            const n = new MiniNode(t, ns);
            n.ownerDocument = doc;
            return n;
        },
        createTextNode(v) {
            const n = new MiniNode('#text');
            n._text = String(v);
            n.ownerDocument = doc;
            return n;
        },
        createComment(v) {
            const n = new MiniNode('#comment');
            n._text = String(v);
            n.ownerDocument = doc;
            return n;
        },
        addEventListener() {},
        removeEventListener() {},
    };
    doc.body.ownerDocument = doc;
    doc.documentElement.ownerDocument = doc;
    const win = {
        document: doc,
        HTMLIFrameElement: MiniIFrame,
        navigator: { userAgent: 'node' },
        confirm: () => true,
        addEventListener() {},
        removeEventListener() {},
        getComputedStyle: () => ({}),
    };
    doc.defaultView = win;

    Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLIFrameElement', { value: MiniIFrame, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'SVGElement', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Node', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'ResizeObserver', {
        value: class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
        configurable: true,
        writable: true,
    });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true });

    return {
        doc,
        restore() {
            for (const [k, desc] of saved.entries()) {
                if (desc === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, desc);
            }
        },
    };
}

const FAKE_GROUPING = {
    teams: [
        { name: '증진팀', report: '나이' },
        { name: '회복팀', report: '회복' },
        { name: '아동청소년', report: '아동/청소년' },
        { name: '자살예방센터', report: '자살' },
    ],
    subTeamParent: '',
    subTeamReports: {},
};

const FAKE_REFERRALS = [
    {
        refNo: 'CM-NOV-01',
        name: '가짜대상일',
        requestDate: '2026-11-01',
        referralPath: '경찰서',
        team: '증진팀',
        criLevel: 'a',
        actionResult: '치료연계',
        diagnosisName: '우울증',
        region: '가짜동',
        age: 32,
        gender: '남성',
        assignee: '가짜담당일',
        closureStatus: '종결',
        notes: [],
    },
    {
        refNo: 'CM-NOV-02',
        name: '가짜대상이',
        requestDate: '2026-11-12',
        referralPath: '경찰서',
        team: '증진팀',
        criLevel: 'c',
        actionResult: '지속상담',
        diagnosisName: '우울증',
        region: '가짜동',
        age: 38,
        gender: '여성',
        assignee: '가짜담당일',
        closureStatus: '미종결',
        notes: [],
    },
    {
        refNo: 'CM-NOV-03',
        name: '가짜대상삼',
        requestDate: '2026-11-21',
        referralPath: '보건소',
        team: '회복팀',
        criLevel: 'c',
        actionResult: '처리중',
        diagnosisName: '조현병',
        region: '나짜동',
        age: 54,
        gender: '여성',
        assignee: '가짜담당이',
        closureStatus: '미종결',
        notes: [],
    },
    {
        refNo: 'CM-NOV-04',
        name: '가짜대상사',
        requestDate: '2026-11-30',
        referralPath: '자가의뢰',
        team: '아동청소년',
        criLevel: 'b',
        actionResult: '서비스연계',
        diagnosisName: '불안장애',
        region: '다짜동',
        age: 16,
        gender: '남성',
        assignee: '가짜담당삼',
        closureStatus: '종결',
        notes: [],
    },
    {
        refNo: 'CM-OCT-01',
        name: '시월가짜',
        requestDate: '2026-10-31',
        referralPath: '소방서',
        team: '자살예방센터',
        criLevel: 'e',
        actionResult: '종결',
        diagnosisName: '치매',
        region: '외부동',
        age: 82,
        gender: '남성',
        assignee: '외부담당',
        closureStatus: '종결',
        notes: [],
    },
    {
        refNo: 'CM-DEC-01',
        name: '십이월가짜',
        requestDate: '2026-12-01',
        referralPath: '주민센터',
        team: '자살예방센터',
        criLevel: 'd',
        actionResult: '종결',
        diagnosisName: '물질중독',
        region: '외부동',
        age: 24,
        gender: '여성',
        assignee: '외부담당',
        closureStatus: '종결',
        notes: [],
    },
];

describe('Case meeting report charts: 1:1 table alignment, out-of-period exclusion, empty month, and fixed-size print SVGs', () => {
    it('matches same-month performance report and table 2 November referral counts 1:1 while excluding out-of-month referrals', async () => {
        const graph = transpileGraph(
            ['utils/performanceReport.ts', 'utils/caseMeetingReport.ts'],
            { 'types.mjs': 'export {};' }
        );
        try {
            const {
                buildMonthlyReferralCharts,
                buildPerformanceReport,
                buildPerformanceReportCharts,
                monthDateRange,
            } = await graph.importModule('utils/performanceReport.mjs');
            const { buildCaseMeetingReport } = await graph.importModule('utils/caseMeetingReport.mjs');

            assert.deepEqual(monthDateRange('2026-11'), {
                from: '2026-11-01',
                to: '2026-11-30',
                monthNumber: 11,
                lastDay: 30,
            });
            assert.deepEqual(monthDateRange('2028-02'), {
                from: '2028-02-01',
                to: '2028-02-29',
                monthNumber: 2,
                lastDay: 29,
            });

            const monthly = buildMonthlyReferralCharts({ referrals: FAKE_REFERRALS, month: '2026-11' });
            const perfReport = buildPerformanceReport({
                referrals: FAKE_REFERRALS,
                suicideAttempters: [],
                from: '2026-11-01',
                to: '2026-11-30',
            });
            const perfCharts = buildPerformanceReportCharts(perfReport);
            const caseMeeting = buildCaseMeetingReport({
                referrals: FAKE_REFERRALS,
                suicideAttempters: [],
                registrations: [],
                excelEmergencies: [],
                month: '2026-11',
                grouping: FAKE_GROUPING,
            });

            assert.equal(monthly.period.label, '해당 월(11월 1일~30일) 기준');
            assert.deepEqual(monthly.charts, perfCharts);

            const table2TotalRow = caseMeeting.monthlyReferrals.find(r => r.label === '총');
            const octTableCount = table2TotalRow.counts[9];
            const novTableCount = table2TotalRow.counts[10];
            assert.equal(octTableCount, 1);
            assert.equal(novTableCount + caseMeeting.unclassifiedReferrals, 4);
            assert.equal(monthly.totalReferrals, novTableCount + caseMeeting.unclassifiedReferrals);

            for (const key of ['referralPath', 'team', 'crisisLevel', 'diagnosis', 'age']) {
                const sum = monthly.charts[key].reduce((acc, item) => acc + item.value, 0);
                assert.equal(sum, monthly.totalReferrals, `chart ${key} total mismatch`);
            }

            const serialized = JSON.stringify(monthly.charts);
            for (const leaked of ['소방서', '주민센터', '자살예방센터', '치매', '물질중독', '80대 이상', '20대']) {
                assert.equal(serialized.includes(leaked), false, `out-of-month data leaked: ${leaked}`);
            }

            const emptyMonth = buildMonthlyReferralCharts({ referrals: FAKE_REFERRALS, month: '2026-09' });
            assert.equal(emptyMonth.period.label, '해당 월(9월 1일~30일) 기준');
            assert.equal(emptyMonth.totalReferrals, 0);
            assert.deepEqual(emptyMonth.charts, {
                referralPath: [],
                team: [],
                crisisLevel: [],
                diagnosis: [],
                age: [],
            });
        } finally {
            graph.cleanup();
        }
    });

    it('renders 5 fixed-size charts in section IV between III and V in both modal preview and 0x0 .print-only portal', async () => {
        const graph = transpileGraph(CASE_MEETING_VIEW_FILES,
            {
                'types.mjs': 'export {};',
                'utils/date.mjs': "export const todayKST = () => '2026-12-07';",
                'services/orgConfig.mjs': `
                    export const getOrgName = () => '가짜정신건강복지센터';
                    export const getOrgConfig = () => (${JSON.stringify(FAKE_GROUPING)});
                `,
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getAnalysisCurrent: async () => ({
                            data: {
                                registrations: [],
                                caseMeeting: {
                                    contacts: { '2026-11': { adult: { phone: 99, visit: 55 } } },
                                    roster: [
                                        { assignee: '', name: '엑0셀', gender: '남성', program: '중증정신질환', birthDate: '1950-01-01', date: '', diagnosis: '' }
                                    ],
                                    discharges: [],
                                    emergencies: [],
                                },
                            },
                        }),
                        getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                        getUsers: async () => [],
                        getSettings: async () => null,
                        saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                    };
                `,
            }
        );
        const env = createZeroSizeDomEnvironment();
        try {
            const { default: CaseMeetingReportView } = await graph.importModule(
                'components/reports/CaseMeetingReportView.mjs'
            );

            const mountNode = env.doc.createElement('div');
            env.doc.body.appendChild(mountNode);
            const root = createRoot(mountNode);

            await act(async () => {
                root.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: FAKE_REFERRALS,
                        suicideAttempters: [],
                        onClose: () => {},
                    })
                );
            });
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 20));
            });

            const printContainers = env.doc.body.getElementsByClassName('print-only');
            assert.equal(printContainers.length, 1);
            const printContainer = printContainers[0];
            assert.equal(
                (printContainer.getAttribute('class') || '').includes('case-meeting-report-print'),
                true
            );
            assert.equal(printContainer.getElementsByClassName('recharts-responsive-container').length, 0);
            assert.equal(mountNode.getElementsByClassName('recharts-responsive-container').length, 0);

            const printSurfaces = printContainer
                .getElementsByClassName('recharts-surface')
                .filter(node => Number(node.getAttribute('width')) >= 200);
            const previewSurfaces = mountNode
                .getElementsByClassName('recharts-surface')
                .filter(node => Number(node.getAttribute('width')) >= 200);
            assert.equal(printSurfaces.length, 5);
            assert.equal(previewSurfaces.length, 5);

            const printHtml = printContainer.innerHTML;
            const previewHtml = mountNode.innerHTML;

            for (const title of [
                '의뢰경로별 분포',
                '팀별 분포',
                '위기등급별 분포',
                '진단명별 분포',
                '연령대별 분포',
            ]) {
                assert.equal(printHtml.includes(`data-report-chart="${title}"`), true, `missing print chart: ${title}`);
                assert.equal(printHtml.includes(`data-chart-legend="${title}"`), true, `missing print legend: ${title}`);
                assert.equal(previewHtml.includes(`data-report-chart="${title}"`), true, `missing preview chart: ${title}`);
            }
            assert.equal(printHtml.includes('성별 분포'), false);

            assert.equal(printHtml.includes('해당 월(11월 1일~30일) 기준'), true);
            assert.equal(printHtml.includes('…'), false);
            assert.equal(printHtml.includes('총 4건'), true);
            assert.equal(printHtml.includes('1위: 경찰서 2건 (50%)'), true);
            assert.equal(printHtml.includes('1위: 증진팀 2건 (50%)'), true);
            assert.equal(printHtml.includes('1위: 우울증 2건 (50%)'), true);
            assert.equal(printHtml.includes('1위: 30대 2건 (50%)'), true);
            assert.equal(printHtml.includes('data-legend-rank="1"'), true);
            assert.equal(printHtml.includes('경찰서 2건 (50%)'), true);
            assert.equal(printHtml.includes('보건소 1건 (25%)'), true);
            assert.equal(printHtml.includes('자가의뢰 1건 (25%)'), true);
            assert.equal(printHtml.includes('30대 2건 (50%)'), true);
            assert.equal(printHtml.includes('70대'), false);

            const idxSection3 = previewHtml.indexOf('>내용<');
            const idxTable4 = previewHtml.indexOf('4. 치료비 지원 현황');
            const idxTable5 = previewHtml.indexOf('5. 응급개입 현황');
            const idxFootnote = previewHtml.indexOf('* 난이사례 브리핑 회의 자료(수퍼비전 내용 포함)는 별도 첨부');
            const idxSection4 = previewHtml.indexOf('>분포 그래프<');
            const idxSection5 = previewHtml.indexOf('>관련사진<');
            assert.ok(idxSection3 > 0);
            assert.ok(idxTable4 > idxSection3);
            assert.ok(idxTable5 > idxTable4);
            assert.ok(idxFootnote > idxTable5);
            assert.ok(idxSection4 > idxFootnote);
            assert.ok(idxSection5 > idxSection4);

            await act(async () => {
                root.unmount();
            });
        } finally {
            env.restore();
            graph.cleanup();
        }
    });

    it('shows a staff-load warning when getUsers or getSettings fails, instead of silently marking every row unassigned', async () => {
        const graph = transpileGraph(CASE_MEETING_VIEW_FILES,
            {
                'types.mjs': 'export {};',
                'utils/date.mjs': "export const todayKST = () => '2026-12-07';",
                'services/orgConfig.mjs': `
                    export const getOrgName = () => '가짜정신건강복지센터';
                    export const getOrgConfig = () => (${JSON.stringify(FAKE_GROUPING)});
                `,
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getAnalysisCurrent: async () => ({ data: { registrations: [], caseMeeting: null } }),
                        getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                        getUsers: async () => { throw new Error('직원 목록 실패'); },
                        getSettings: async () => { throw new Error('설정 실패'); },
                        saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                    };
                `,
            }
        );
        const env = createZeroSizeDomEnvironment();
        try {
            const { default: CaseMeetingReportView } = await graph.importModule(
                'components/reports/CaseMeetingReportView.mjs'
            );

            const mountNode = env.doc.createElement('div');
            env.doc.body.appendChild(mountNode);
            const root = createRoot(mountNode);

            await act(async () => {
                root.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: FAKE_REFERRALS,
                        suicideAttempters: [],
                        onClose: () => {},
                    })
                );
            });
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 20));
            });

            assert.equal(
                mountNode.innerHTML.includes('직원 목록이나 기관 설정을 불러오지 못해 부서별 실적이 팀 미지정으로 표시될 수 있습니다.'),
                true
            );

            await act(async () => {
                root.unmount();
            });
        } finally {
            env.restore();
            graph.cleanup();
        }
    });

    it('renders "해당 월 의뢰가 없습니다" instead of empty chart boxes when the report month has 0 referrals', async () => {
        const graph = transpileGraph(CASE_MEETING_DOCUMENT_FILES,
            { 'types.mjs': 'export {};' }
        );
        const env = createZeroSizeDomEnvironment();
        try {
            const { buildMonthlyReferralCharts } = await graph.importModule('utils/performanceReport.mjs');
            const { buildCaseMeetingReport, emptyCaseManagementNumbers } = await graph.importModule(
                'utils/caseMeetingReport.mjs'
            );
            const { default: CaseMeetingDocument } = await graph.importModule(
                'components/reports/CaseMeetingDocument.mjs'
            );

            const computed = buildCaseMeetingReport({
                referrals: FAKE_REFERRALS,
                suicideAttempters: [],
                registrations: [],
                excelEmergencies: [],
                month: '2026-09',
                grouping: FAKE_GROUPING,
            });
            const monthlyCharts = buildMonthlyReferralCharts({
                referrals: FAKE_REFERRALS,
                month: '2026-09',
            });
            const emptyInput = {
                overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                caseManagement: {
                    adult: emptyCaseManagementNumbers(),
                    youth: emptyCaseManagementNumbers(),
                    suicide: emptyCaseManagementNumbers(),
                },
                emergencyRefNos: [],
                emergencyExcluded: [],
                emergencyNotes: {},
            };

            const mountNode = env.doc.createElement('div');
            env.doc.body.appendChild(mountNode);
            const root = createRoot(mountNode);

            await act(async () => {
                root.render(
                    React.createElement(CaseMeetingDocument, {
                        centerName: '가짜정신건강복지센터',
                        computed,
                        monthlyCharts,
                        input: emptyInput,
                        photos: [],
                        editable: false,
                        onInput: () => {},
                        onPhoto: () => {},
                    })
                );
            });

            const html = mountNode.innerHTML;
            assert.equal(html.includes('>분포 그래프<'), true);
            assert.equal(html.includes('해당 월(9월 1일~30일) 기준'), true);
            assert.equal(html.includes('해당 월 의뢰가 없습니다'), true);
            assert.equal(mountNode.getElementsByClassName('recharts-surface').length, 0);

            await act(async () => {
                root.unmount();
            });
        } finally {
            env.restore();
            graph.cleanup();
        }
    });

    it('loads legacy saved treatmentSupport into CaseMeetingReportView without false dirty state, edits all four inputs, updates print portal, and saves cleanly', async () => {
        globalThis.__savedReportCalls = [];
        const legacySavedReport = {
            overview: { regularMeetings: '매주 월요일', advisoryMeetings: '월 1회', place: '프로그램실', attendees: '김○○ 외 8명', method: '사례회의' },
            caseManagement: {
                adult: { ages: [0, 10, 20, 30, 40, 50], registered: 5, discharged: 2, male: 70, female: 80, phone: 100, online: 10, visit: 50, walkIn: 20, treatmentSupport: 193 },
                youth: { ages: [15, 0, 0, 0, 0, 0], registered: 2, discharged: 1, male: 8, female: 7, phone: 30, online: 5, visit: 10, walkIn: 5, treatmentSupport: 28 },
                suicide: { ages: [0, 5, 5, 5, 5, 5], registered: 1, discharged: 0, male: 12, female: 13, phone: 40, online: 2, visit: 15, walkIn: 8, treatmentSupport: 14 },
            },
            emergencyRefNos: [],
            emergencyExcluded: [],
            emergencyNotes: {},
            version: 1,
        };
        const graph = transpileGraph(CASE_MEETING_VIEW_FILES, {
            'types.mjs': 'export {};',
            'utils/date.mjs': "export const todayKST = () => '2026-12-07';",
            'services/orgConfig.mjs': `
                export const getOrgName = () => '가짜정신건강복지센터';
                export const getOrgConfig = () => (${JSON.stringify(FAKE_GROUPING)});
            `,
            'services/apiClient.mjs': `
                export const apiClient = {
                    getAnalysisCurrent: async () => ({ data: { registrations: [], caseMeeting: null, counselorPerformance: [] } }),
                    getCaseMeetingReport: async () => ({ report: ${JSON.stringify(legacySavedReport)}, carryOver: null }),
                    getUsers: async () => [],
                    getSettings: async () => ({ teams: ${JSON.stringify(FAKE_GROUPING.teams)} }),
                    saveCaseMeetingReport: async (month, input) => {
                        globalThis.__savedReportCalls.push({ month, input });
                        return { report: { ...input, version: 2 } };
                    },
                };
            `,
        });
        const env = createZeroSizeDomEnvironment();
        const getReactProps = (el) => {
            const key = Object.keys(el).find(k => k.startsWith('__reactProps$'));
            return key ? el[key] : null;
        };
        try {
            const { default: CaseMeetingReportView } = await graph.importModule('components/reports/CaseMeetingReportView.mjs');
            const mountNode = env.doc.createElement('div');
            env.doc.body.appendChild(mountNode);
            const root = createRoot(mountNode);

            await act(async () => {
                root.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: FAKE_REFERRALS,
                        suicideAttempters: [],
                        onClose: () => {},
                    })
                );
            });
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 25));
            });

            assert.equal(mountNode.textContent.includes('엑셀 자료로 다시 채우기'), false);
            assert.equal(mountNode.textContent.includes('5번 응급개입 현황에 넣을 건'), true);
            assert.equal(mountNode.textContent.includes('성인 등록대상자 사례관리 현황'), false);
            assert.equal(mountNode.textContent.includes('아동/청소년 등록대상자 사례관리 현황'), false);
            assert.equal(mountNode.textContent.includes('자살 등록대상자 사례관리 현황'), false);
            assert.equal(mountNode.textContent.includes('팀별 사례관리 현황 요약'), false);

            const buttons = mountNode.querySelectorAll('button');
            const saveBtnBefore = buttons.find(b => b.textContent.includes('저장'));
            assert.ok(saveBtnBefore);
            assert.equal(Boolean(getReactProps(saveBtnBefore).disabled), true);

            const inputs = mountNode.querySelectorAll('input');
            const findInput = (label) => inputs.find(el => el.getAttribute('aria-label') === label);
            assert.equal(getReactProps(findInput('치료비 지원 (국도비)')).value, 193);
            assert.equal(getReactProps(findInput('아동 치료비')).value, 28);
            assert.equal(getReactProps(findInput('청년 치료비')).value, '');
            assert.equal(getReactProps(findInput('자살시도자 치료비 지원')).value, 14);

            await act(async () => {
                getReactProps(findInput('치료비 지원 (국도비)')).onChange({ target: { value: '215' } });
            });
            await act(async () => {
                const refreshed = mountNode.querySelectorAll('input');
                getReactProps(refreshed.find(el => el.getAttribute('aria-label') === '청년 치료비')).onChange({ target: { value: '1040' } });
            });

            const printContainer = env.doc.body.getElementsByClassName('print-only')[0];
            assert.equal(printContainer.innerHTML.includes('팀별 사례관리 현황 요약'), false);
            assert.equal(printContainer.innerHTML.includes('4. 치료비 지원 현황'), true);
            assert.equal(printContainer.innerHTML.includes('>215<'), true);
            assert.equal(printContainer.innerHTML.includes('>28<'), true);
            assert.equal(printContainer.innerHTML.includes('>1,040<'), true);
            assert.equal(printContainer.innerHTML.includes('>14<'), true);

            const saveBtnAfter = mountNode.querySelectorAll('button').find(b => b.textContent.includes('저장'));
            assert.equal(Boolean(getReactProps(saveBtnAfter).disabled), false);
            await act(async () => {
                await getReactProps(saveBtnAfter).onClick();
            });

            assert.equal(globalThis.__savedReportCalls.length, 1);
            assert.equal(globalThis.__savedReportCalls[0].month, '2026-11');
            assert.deepEqual(globalThis.__savedReportCalls[0].input.treatmentSupport, {
                national: 215,
                child: 28,
                youngAdult: 1040,
                suicideAttempter: 14,
            });
            assert.equal(globalThis.__savedReportCalls[0].input.caseManagement.adult.registered, 5);

            await act(async () => {
                root.unmount();
            });
        } finally {
            delete globalThis.__savedReportCalls;
            env.restore();
            graph.cleanup();
        }
    });

    it('resets html/body background and removes redundant print padding in index.css @media print so the last page has no gray box below the final chart', () => {
        const css = readFileSync(resolve(process.cwd(), 'index.css'), 'utf8');
        const printStart = css.indexOf('@media print');
        assert.ok(printStart >= 0, 'expected @media print block in index.css');

        let depth = 0;
        let printEnd = -1;
        for (let i = css.indexOf('{', printStart); i < css.length; i += 1) {
            if (css[i] === '{') depth += 1;
            else if (css[i] === '}') {
                depth -= 1;
                if (depth === 0) {
                    printEnd = i + 1;
                    break;
                }
            }
        }
        assert.ok(printEnd > printStart, 'expected closed @media print block');
        const printBlock = css.slice(printStart, printEnd);

        const rootRuleMatch = printBlock.match(/html\s*,\s*body\s*\{([^}]*)\}/);
        assert.ok(rootRuleMatch, 'expected html, body reset inside @media print');
        const rootRule = rootRuleMatch[1];
        assert.match(rootRule, /background\s*:\s*(#ffffff|white)\s*!important/i);
        assert.match(rootRule, /background-color\s*:\s*(#ffffff|white)\s*!important/i);
        assert.match(rootRule, /height\s*:\s*auto\s*!important/i);
        assert.match(rootRule, /min-height\s*:\s*0\s*!important/i);
        assert.match(rootRule, /margin\s*:\s*0\s*!important/i);
        assert.match(rootRule, /padding\s*:\s*0\s*!important/i);

        const caseMeetingRuleMatch = printBlock.match(
            /body\s*>\s*\.performance-report-print\s*,\s*body\s*>\s*\.case-meeting-report-print\s*\{([^}]*)\}/
        );
        assert.ok(caseMeetingRuleMatch, 'expected static print container rule for case-meeting-report-print');
        const caseMeetingRule = caseMeetingRuleMatch[1];
        assert.match(caseMeetingRule, /position\s*:\s*static\s*!important/i);
        assert.match(caseMeetingRule, /padding\s*:\s*0\s*!important/i);
        assert.match(caseMeetingRule, /background\s*:\s*(#ffffff|white)\s*!important/i);
    });

    it('keeps Section IV print charts compact within A4 bounds with no fixed card height or trailing photo block when no photos exist', async () => {
        const graph = transpileGraph(CASE_MEETING_DOCUMENT_FILES, { 'types.mjs': 'export {};' });
        const env = createZeroSizeDomEnvironment();
        try {
            const { buildMonthlyReferralCharts } = await graph.importModule('utils/performanceReport.mjs');
            const { buildCaseMeetingReport, emptyCaseManagementNumbers } = await graph.importModule(
                'utils/caseMeetingReport.mjs'
            );
            const { default: CaseMeetingDocument } = await graph.importModule(
                'components/reports/CaseMeetingDocument.mjs'
            );

            const multiAgeReferrals = [15, 25, 35, 45, 55, 65, 75, 85, null].map((age, idx) => ({
                refNo: `AGE-26-${idx + 1}`,
                name: '김○○',
                requestDate: `2026-11-${String(idx + 1).padStart(2, '0')}`,
                referralPath: ['경찰서', '보건소', '자가의뢰', '주민센터'][idx % 4],
                team: ['증진팀', '회복팀', '아동청소년', '자살예방센터'][idx % 4],
                criLevel: ['a', 'b', 'c', 'd'][idx % 4],
                actionResult: '지속상담',
                diagnosisName: ['우울증', '조현병', '불안장애', '기타'][idx % 4],
                region: '가짜동',
                age,
                gender: idx % 2 === 0 ? '여성' : '남성',
                assignee: '박○○',
                closureStatus: '미종결',
                notes: [],
            }));

            const computed = buildCaseMeetingReport({
                referrals: multiAgeReferrals,
                suicideAttempters: [],
                registrations: [],
                excelEmergencies: [],
                month: '2026-11',
                grouping: FAKE_GROUPING,
            });
            const monthlyCharts = buildMonthlyReferralCharts({
                referrals: multiAgeReferrals,
                month: '2026-11',
            });
            const emptyInput = {
                overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                caseManagement: {
                    adult: emptyCaseManagementNumbers(),
                    youth: emptyCaseManagementNumbers(),
                    suicide: emptyCaseManagementNumbers(),
                },
                emergencyRefNos: [],
                emergencyExcluded: [],
                emergencyNotes: {},
            };

            const mountNode = env.doc.createElement('div');
            env.doc.body.appendChild(mountNode);
            const root = createRoot(mountNode);

            await act(async () => {
                root.render(
                    React.createElement(CaseMeetingDocument, {
                        centerName: '가짜정신건강복지센터',
                        computed,
                        monthlyCharts,
                        input: emptyInput,
                        photos: Array.from({ length: 4 }, () => ({ url: '', caption: '' })),
                        editable: false,
                        onInput: () => {},
                        onPhoto: () => {},
                    })
                );
            });

            const surfaces = mountNode
                .getElementsByClassName('recharts-surface')
                .filter(node => Number(node.getAttribute('width')) >= 200);
            assert.equal(surfaces.length, 5);

            const donutSurfaces = surfaces.slice(0, 4);
            for (const donut of donutSurfaces) {
                const width = Number(donut.getAttribute('width'));
                const height = Number(donut.getAttribute('height'));
                assert.ok(width >= 240 && width <= 296, `unexpected donut width: ${width}`);
                assert.ok(height >= 140 && height <= 168, `unexpected donut height: ${height}`);
            }

            const ageSurface = surfaces[4];
            const barWidth = Number(ageSurface.getAttribute('width'));
            const barHeight = Number(ageSurface.getAttribute('height'));
            assert.ok(barWidth >= 500 && barWidth <= 600, `unexpected age bar width: ${barWidth}`);
            assert.ok(barHeight >= 200 && barHeight <= 260, `expected compact 9-band age bar height, got ${barHeight}`);

            const ageCard = mountNode
                .querySelectorAll('div')
                .find(el => el.getAttribute('data-report-chart') === '연령대별 분포');
            assert.ok(ageCard, 'expected 연령대별 분포 chart card');
            assert.equal(ageCard.style.background, '#ffffff');
            assert.equal(ageCard.style.height, undefined);
            assert.equal(ageCard.style.minHeight, undefined);

            assert.equal(mountNode.innerHTML.includes('>관련사진<'), false);

            await act(async () => {
                root.unmount();
            });
        } finally {
            env.restore();
            graph.cleanup();
        }
    });
});
