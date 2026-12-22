import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import * as XLSX from 'xlsx';
import { transpileGraph, CASE_MEETING_VIEW_FILES } from './caseMeetingTranspile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

if (typeof globalThis.FileReader === 'undefined') {
    globalThis.FileReader = class FileReader {
        readAsArrayBuffer(blob) {
            blob.arrayBuffer().then(
                buf => {
                    this.result = buf;
                    if (typeof this.onload === 'function') this.onload({ target: { result: buf } });
                },
                err => {
                    this.error = err;
                    if (typeof this.onerror === 'function') this.onerror();
                },
            );
        }
    };
}

function makeXlsxFile(fileName, sheetsByName) {
    const wb = XLSX.utils.book_new();
    for (const [sheetName, rows] of Object.entries(sheetsByName)) {
        const ws = XLSX.utils.aoa_to_sheet(rows);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
    }
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    return new File([buf], fileName, {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
}

function createMiniDom() {
    class MiniIFrame {}
    class MiniNode {
        constructor(tag, ns = null) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag.toUpperCase() : undefined;
            this._rawTag = this.nodeType === 1 ? tag : undefined;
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
        get id() {
            return this.attributes.get('id') || '';
        }
        set id(v) {
            this.attributes.set('id', String(v));
        }
        get children() {
            return this.childNodes.filter(c => c.nodeType === 1);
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
        get innerText() {
            return this.textContent;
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
        hasAttribute(k) {
            return this.attributes.has(k);
        }
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        }
        removeEventListener(type, fn) {
            if (!this._listeners.has(type)) return;
            this._listeners.set(type, this._listeners.get(type).filter(f => f !== fn));
        }
        getBoundingClientRect() {
            return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 };
        }
        getBBox() {
            return { x: 0, y: 0, width: 40, height: 14 };
        }
        getElementsByTagName(tag) {
            const upper = tag.toUpperCase();
            const out = [];
            for (const c of this.childNodes) {
                if (c.nodeType === 1) {
                    if (upper === '*' || c.tagName === upper) out.push(c);
                    out.push(...c.getElementsByTagName(tag));
                }
            }
            return out;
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
            return this.getElementsByTagName(tag);
        }
        get innerHTML() {
            return this.childNodes.map(c => c.outerHTML).join('');
        }
        get outerHTML() {
            if (this.nodeType === 3) return this._text;
            if (this.nodeType === 8) return '';
            const rawTag = this._rawTag || this.tagName.toLowerCase();
            const attrs = [...this.attributes.entries()].map(([k, v]) => `${k}="${v}"`).join(' ');
            return `<${rawTag}${attrs ? ' ' + attrs : ''}>${this.innerHTML}</${rawTag}>`;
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
        getElementById(id) {
            const all = doc.body.getElementsByTagName('*');
            return all.find(el => el.getAttribute('id') === id) || null;
        },
        addEventListener() {},
        removeEventListener() {},
    };
    doc.body.ownerDocument = doc;
    doc.documentElement.ownerDocument = doc;

    const activeTimers = new Set();
    const win = {
        document: doc,
        HTMLIFrameElement: MiniIFrame,
        navigator: { userAgent: 'node' },
        confirm: () => true,
        setTimeout: (fn, ms) => {
            const id = globalThis.setTimeout(() => {
                activeTimers.delete(id);
                fn();
            }, ms);
            activeTimers.add(id);
            return id;
        },
        clearTimeout: id => {
            activeTimers.delete(id);
            globalThis.clearTimeout(id);
        },
        addEventListener() {},
        removeEventListener() {},
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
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
            for (const id of activeTimers) {
                globalThis.clearTimeout(id);
            }
            activeTimers.clear();
            for (const [k, desc] of saved.entries()) {
                if (desc === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, desc);
            }
        },
    };
}

function extractTableMatrix(tableNode) {
    const trs = tableNode.getElementsByTagName('tr');
    return trs.map(tr =>
        tr.children
            .filter(cell => cell.tagName === 'TH' || cell.tagName === 'TD')
            .map(cell => cell.textContent.replace(/\s+/g, ' ').trim()),
    );
}

async function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(err => (err ? reject(err) : resolve(port)));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise(r => setTimeout(r, 80));
    }
    throw new Error(`Server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

describe('Case-meeting department ledger, counseling, and multi-area tables', () => {
    it('extracts team-level registered, discharged, and end-of-period active headcount from a single 등퇴록대장 Excel file and matches center totals', async () => {
        const excelGraph = transpileGraph(
            ['services/excelAnalysisService.ts', 'utils/caseMeetingReport.ts'],
            {
                'types.mjs': 'export {};',
                '__pkg__/file-saver.mjs': 'export const saveAs = () => {};',
            },
            'dept-ledger-excel-',
        );
        try {
            const { analyzeAllFiles } = await excelGraph.importModule('services/excelAnalysisService.mjs');
            const {
                UNASSIGNED_TEAM,
                buildCaseManagementAuto,
                buildDepartmentLedgerSummary,
                caseManagementTotals,
            } = await excelGraph.importModule('utils/caseMeetingReport.mjs');

            const individualHeader = [
                'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
                '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상', '상담형태',
                '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역', '욕구항목',
                '상담주제', '상담내용', '상담자',
            ];
            const resourceHeader = [
                'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
                '관련기관', '상담일자', '상담시작시간', '상담종료시간', '소요시간', '상담대상', '상담형태',
                'ISP관리구분', '부재여부', '응급개입', '관리구분', '문제영역', '욕구항목',
                '상담주제', '상담내용', '상담자',
            ];
            const generalHeader = new Array(36).fill('');
            generalHeader[3] = '상담일자';
            generalHeader[13] = '상담자';
            generalHeader[33] = '상담유형(대분류)';

            const ispHeader = [
                'No', 'ISP수립기관', '회원등록번호', '이름', '성별', '나이', '수립일자', '등록자', '관리구분',
            ];

            const indivRow = new Array(24).fill('');
            indivRow[0] = 1;
            indivRow[3] = '가○○';
            indivRow[8] = '2026-11-05 10:00';
            indivRow[14] = '전화';
            indivRow[23] = '김○○';

            const indivFile = makeXlsxFile('1.개별상담.xlsx', {
                개별상담내역: [individualHeader, indivRow],
            });
            const resourceFile = makeXlsxFile('2.자원조정.xlsx', {
                자원조정내역: [resourceHeader],
            });
            const generalFile = makeXlsxFile('3.일반상담.xlsx', {
                접수상담대장: [generalHeader],
            });
            const ispFile = makeXlsxFile('5.ISP수립.xlsx', {
                ISP: [
                    ispHeader,
                    [1, '푸른시센터', '202600000102', '나○○', '여성', 46, '2026-04-12', '이○○', '집중관리'],
                ],
            });

            const ledgerFile = makeXlsxFile('4.등퇴록대장.xlsx', {
                '기준일 회원수_리스트': [
                    ['No', '기관명', '사례관리자', '회원등록번호', '신규사업구분', '회원명', '생년월일', '성별'],
                    [1, '푸른시센터', '김○○', '202600000101', '청년정신건강', '가○○', '1999-04-10', '남성'],
                    [2, '푸른시센터', '', '202600000102', '중증정신질환', '나○○', '1980-06-15', '여성'],
                    [3, '푸른시센터', '박○○', '202600000103', '자살예방사업', '다○○', '1970-02-01', '남성'],
                    [4, '푸른시센터', '', '202600000104', '중증정신질환', '라○○', '1975-09-09', '여성'],
                    [5, '푸른시센터', '외부미등록', '202600000105', '청년정신건강', '마○○', '1995-12-12', '남성'],
                ],
                '기준일 회원수_합계': [['구분', '인원'], ['합계', 5]],
                등록_리스트: [
                    ['No', '기관명', '등록처리자', '회원등록번호', '신규사업구분', '회원명', '생년월일', '성별', '1순위 진단명', '등록일'],
                    [1, '푸른시센터', '김○○', '202600000101', '청년정신건강', '가○○', '1999-04-10', '남성', '우울장애', '2026-11-03'],
                    [2, '푸른시센터', '이○○', '202600000104', '중증정신질환', '라○○', '1975-09-09', '여성', '조현병', '2026-10-10'],
                    [3, '푸른시센터', '박○○', '202600000103', '자살예방사업', '다○○', '1970-02-01', '남성', '적응장애', '2026-11-18'],
                    [4, '푸른시센터', '', '202600000109', '중증정신질환', '바○○', '1988-03-03', '여성', '불안장애', '2026-11-24'],
                ],
                등록_합계: [['구분', '인원']],
                퇴록_리스트: [
                    ['No', '기관명', '퇴록처리자', '회원등록번호', '신규사업구분', '회원명', '생년월일', '성별', '퇴록일'],
                    [1, '푸른시센터', '이○○', '202600000201', '중증정신질환', '사○○', '1982-01-20', '남성', '2026-11-12'],
                    [2, '푸른시센터', '박○○', '202600000202', '자살예방사업', '아○○', '1991-07-19', '여성', '2026-10-08'],
                    [3, '푸른시센터', '', '202600000203', '아동·청소년', '자○○', '2011-05-05', '남성', '2026-11-27'],
                ],
                퇴록_합계: [['구분', '인원']],
            });

            const teams = ['정신건강증진팀', '회복지원팀', '자살예방팀', '아동청소년팀'];
            const users = [
                { name: '김○○', team: '정신건강증진팀', status: 'active' },
                { name: '이○○', team: '회복지원팀', status: 'active' },
                { name: '박○○', team: '자살예방팀', status: 'active' },
            ];

            const analyzed = await analyzeAllFiles(
                [indivFile, resourceFile, generalFile, ispFile, ledgerFile],
                { systemStaff: users },
            );

            const ledgerSummary = buildDepartmentLedgerSummary({
                month: '2026-11',
                teams,
                users,
                registrations: analyzed.registrations,
                source: analyzed.caseMeeting,
            });

            assert.deepEqual(
                ledgerSummary.rows.map(r => r.team),
                ['정신건강증진팀', '회복지원팀', '자살예방팀', '아동청소년팀', UNASSIGNED_TEAM],
            );
            for (const forbidden of ['성인', '자살', '아동/청소년', '아청']) {
                assert.equal(ledgerSummary.rows.some(r => r.team === forbidden), false);
            }
            assert.equal(ledgerSummary.areaTables.length, 0);

            const rowOf = team => ledgerSummary.rows.find(r => r.team === team);
            assert.deepEqual(rowOf('정신건강증진팀'), {
                team: '정신건강증진팀',
                registered: 1,
                cumulativeRegistered: 1,
                discharged: 0,
                cumulativeDischarged: 0,
                activeHeadcount: 1,
            });
            assert.deepEqual(rowOf('회복지원팀'), {
                team: '회복지원팀',
                registered: 0,
                cumulativeRegistered: 1,
                discharged: 1,
                cumulativeDischarged: 1,
                activeHeadcount: 2,
            });
            assert.deepEqual(rowOf('자살예방팀'), {
                team: '자살예방팀',
                registered: 1,
                cumulativeRegistered: 1,
                discharged: 0,
                cumulativeDischarged: 1,
                activeHeadcount: 1,
            });
            assert.deepEqual(rowOf('아동청소년팀'), {
                team: '아동청소년팀',
                registered: 0,
                cumulativeRegistered: 0,
                discharged: 0,
                cumulativeDischarged: 0,
                activeHeadcount: 0,
            });
            assert.deepEqual(rowOf(UNASSIGNED_TEAM), {
                team: UNASSIGNED_TEAM,
                isUnassigned: true,
                registered: 1,
                cumulativeRegistered: 1,
                discharged: 1,
                cumulativeDischarged: 1,
                activeHeadcount: 1,
            });
            assert.deepEqual(ledgerSummary.total, {
                team: '합계',
                registered: 3,
                cumulativeRegistered: 4,
                discharged: 2,
                cumulativeDischarged: 3,
                activeHeadcount: 5,
            });

            const auto = buildCaseManagementAuto({
                source: analyzed.caseMeeting,
                registrations: analyzed.registrations,
                month: '2026-11',
            });
            const centerRegistered = ['adult', 'youth', 'suicide'].reduce(
                (sum, g) => sum + (auto.numbers[g].registered ?? 0),
                0,
            );
            const centerDischarged = ['adult', 'youth', 'suicide'].reduce(
                (sum, g) => sum + (auto.numbers[g].discharged ?? 0),
                0,
            );
            const centerHeadcount = ['adult', 'youth', 'suicide'].reduce(
                (sum, g) => sum + caseManagementTotals(auto.numbers[g]).headCount,
                0,
            );
            assert.equal(ledgerSummary.total.registered, centerRegistered);
            assert.equal(ledgerSummary.total.discharged, centerDischarged);
            assert.equal(ledgerSummary.total.activeHeadcount, centerHeadcount);
        } finally {
            excelGraph.cleanup();
        }
    });

    it('generates separate area breakdown tables automatically from institution settings or multi-area data without any hardcoded team name, and guarantees area sums equal team totals', async () => {
        const utilGraph = transpileGraph(
            ['utils/caseMeetingReport.ts'],
            { 'types.mjs': 'export {};' },
            'dept-multi-area-unit-',
        );
        try {
            const {
                CASE_AREAS,
                mergeDepartmentAreaSummaries,
            } = await utilGraph.importModule('utils/caseMeetingReport.mjs');

            const centerATeams = ['본소만성팀', '본소생명팀', '서부권역분소'];
            const centerAGrouping = {
                teams: [
                    { name: '본소만성팀', report: '회복' },
                    { name: '본소생명팀', report: '자살' },
                    { name: '서부권역분소', report: '' },
                ],
                subTeamParent: '서부권역분소',
                subTeamReports: {
                    중증파트: '회복',
                    청년파트: '청년',
                    아청파트: '아동/청소년',
                    생명파트: '자살',
                },
            };
            const centerAUsers = [
                { name: '오○○', team: '중증파트', status: 'active' },
                { name: '신○○', team: '생명파트', status: 'active' },
                { name: '류○○', team: '서부권역분소', status: 'active' },
                { name: '한○○', team: '본소만성팀', status: 'active' },
            ];
            const centerASubTeams = ['중증파트', '청년파트', '아청파트', '생명파트'];

            const emptySettingsTriggered = mergeDepartmentAreaSummaries(
                centerATeams,
                {
                    month: '2026-11',
                    teams: centerATeams,
                    users: centerAUsers,
                    subTeamParent: '서부권역분소',
                    subTeams: centerASubTeams,
                    grouping: centerAGrouping,
                    registrations: [],
                    source: { contacts: {}, contactsByAssignee: {}, roster: [], discharges: [], emergencies: [] },
                },
                {
                    month: '2026-11',
                    teams: centerATeams,
                    users: centerAUsers,
                    subTeamParent: '서부권역분소',
                    subTeams: centerASubTeams,
                    grouping: centerAGrouping,
                    counselorPerformance: [],
                },
            );
            assert.deepEqual(emptySettingsTriggered.ledgerSummary.areaTables.map(t => t.team), ['서부권역분소']);
            assert.deepEqual(emptySettingsTriggered.counselingSummary.areaTables.map(t => t.team), ['서부권역분소']);

            const populatedCenterA = mergeDepartmentAreaSummaries(
                centerATeams,
                {
                    month: '2026-11',
                    teams: centerATeams,
                    users: centerAUsers,
                    subTeamParent: '서부권역분소',
                    subTeams: centerASubTeams,
                    grouping: centerAGrouping,
                    registrations: [
                        { assignee: '오○○', name: '가0○', gender: '남성', program: '', birthDate: '1980-01-01', registeredDate: '2026-11-04', diagnosis: '' },
                        { assignee: '신○○', name: '나0○', gender: '여성', program: '', birthDate: '1992-05-05', registeredDate: '2026-11-08', diagnosis: '' },
                        { assignee: '류○○', name: '다0○', gender: '남성', program: '아동·청소년', birthDate: '2012-03-03', registeredDate: '2026-11-12', diagnosis: '' },
                        { assignee: '류○○', name: '라0○', gender: '여성', program: '', birthDate: '1988-08-08', registeredDate: '2026-11-19', diagnosis: '' },
                        { assignee: '한○○', name: '마0○', gender: '남성', program: '중증정신질환', birthDate: '1975-02-02', registeredDate: '2026-11-21', diagnosis: '' },
                    ],
                    source: {
                        contacts: {},
                        contactsByAssignee: {},
                        roster: [
                            { assignee: '오○○', program: '', birthDate: '1980-01-01', gender: '남성' },
                            { assignee: '신○○', program: '', birthDate: '1992-05-05', gender: '여성' },
                            { assignee: '류○○', program: '청년정신건강', birthDate: '1999-07-07', gender: '남성' },
                            { assignee: '류○○', program: '아동·청소년', birthDate: '2012-03-03', gender: '남성' },
                            { assignee: '류○○', program: '미확인특수', birthDate: '1988-08-08', gender: '여성' },
                            { assignee: '한○○', program: '중증정신질환', birthDate: '1975-02-02', gender: '남성' },
                        ],
                        discharges: [
                            { assignee: '신○○', program: '', date: '2026-11-15' },
                            { assignee: '류○○', program: '청년정신건강', date: '2026-11-28' },
                        ],
                        emergencies: [],
                    },
                },
                {
                    month: '2026-11',
                    teams: centerATeams,
                    users: centerAUsers,
                    subTeamParent: '서부권역분소',
                    subTeams: centerASubTeams,
                    grouping: centerAGrouping,
                    counselorPerformance: [
                        {
                            counselorName: '오○○',
                            allSessions: [
                                { date: '2026-11-04', type: 'phone', category: 'individual' },
                                { date: '2026-11-11', type: 'visit', category: 'resource' },
                            ],
                        },
                        {
                            counselorName: '신○○',
                            allSessions: [
                                { date: '2026-11-06', type: 'inOffice', category: 'individual' },
                            ],
                        },
                        {
                            counselorName: '류○○',
                            allSessions: [
                                { date: '2026-11-09', type: 'online', category: 'individual', program: '청년정신건강' },
                                { date: '2026-11-14', type: 'phone', category: 'resource', program: '아동·청소년' },
                                { date: '2026-11-20', type: 'message', category: 'individual' },
                                { date: '2026-11-22', type: 'phone', category: 'general', program: '자살예방' },
                            ],
                        },
                        {
                            counselorName: '한○○',
                            allSessions: [
                                { date: '2026-11-10', type: 'visit', category: 'individual', program: '중증정신질환' },
                            ],
                        },
                    ],
                },
            );

            assert.deepEqual(populatedCenterA.ledgerSummary.areaTables.map(t => t.team), ['서부권역분소']);
            assert.deepEqual(populatedCenterA.counselingSummary.areaTables.map(t => t.team), ['서부권역분소']);

            const branchLedgerTeamRow = populatedCenterA.ledgerSummary.rows.find(r => r.team === '서부권역분소');
            const branchLedgerArea = populatedCenterA.ledgerSummary.areaTables[0];
            assert.deepEqual(branchLedgerArea.rows.map(r => r.team), [...CASE_AREAS]);
            assert.deepEqual(branchLedgerArea.rows, [
                { team: '회복', registered: 1, cumulativeRegistered: 1, discharged: 0, cumulativeDischarged: 0, activeHeadcount: 1 },
                { team: '청년', registered: 0, cumulativeRegistered: 0, discharged: 1, cumulativeDischarged: 1, activeHeadcount: 1 },
                { team: '아동/청소년', registered: 1, cumulativeRegistered: 1, discharged: 0, cumulativeDischarged: 0, activeHeadcount: 1 },
                { team: '자살', registered: 1, cumulativeRegistered: 1, discharged: 1, cumulativeDischarged: 1, activeHeadcount: 1 },
                { team: '미분류', isUnclassified: true, registered: 1, cumulativeRegistered: 1, discharged: 0, cumulativeDischarged: 0, activeHeadcount: 1 },
            ]);
            assert.deepEqual(branchLedgerArea.total, {
                team: '합계',
                registered: branchLedgerTeamRow.registered,
                cumulativeRegistered: branchLedgerTeamRow.cumulativeRegistered,
                discharged: branchLedgerTeamRow.discharged,
                cumulativeDischarged: branchLedgerTeamRow.cumulativeDischarged,
                activeHeadcount: branchLedgerTeamRow.activeHeadcount,
            });

            const branchCounselingTeamRow = populatedCenterA.counselingSummary.rows.find(r => r.team === '서부권역분소');
            const branchCounselingArea = populatedCenterA.counselingSummary.areaTables[0];
            assert.deepEqual(branchCounselingArea.rows.map(r => r.team), [...CASE_AREAS]);
            assert.equal(branchCounselingArea.rows.find(r => r.team === '회복').total, 2);
            assert.equal(branchCounselingArea.rows.find(r => r.team === '청년').total, 1);
            assert.equal(branchCounselingArea.rows.find(r => r.team === '아동/청소년').total, 1);
            assert.equal(branchCounselingArea.rows.find(r => r.team === '자살').total, 1);
            assert.equal(branchCounselingArea.rows.find(r => r.team === '미분류').total, 1);
            for (const field of ['individual', 'resource', 'total', 'phone', 'online', 'visit', 'walkIn', 'other']) {
                const areaSum = branchCounselingArea.rows.reduce((sum, r) => sum + r[field], 0);
                assert.equal(areaSum, branchCounselingArea.total[field], `area sum mismatch for ${field}`);
                assert.equal(branchCounselingArea.total[field], branchCounselingTeamRow[field], `team parity mismatch for ${field}`);
            }

            const centerBTeams = ['만성회복팀', '생명존중팀', '동부통합사례팀'];
            const centerBUsers = [
                { name: '문○○', team: '동부통합사례팀', status: 'active' },
                { name: '배○○', team: '만성회복팀', status: 'active' },
            ];
            const dataTriggeredCenterB = mergeDepartmentAreaSummaries(
                centerBTeams,
                {
                    month: '2026-11',
                    teams: centerBTeams,
                    users: centerBUsers,
                    registrations: [
                        { assignee: '문○○', name: '차0○', gender: '남성', program: '중증정신질환', birthDate: '1979-01-01', registeredDate: '2026-11-05', diagnosis: '' },
                        { assignee: '문○○', name: '카0○', gender: '여성', program: '자살예방사업', birthDate: '1993-02-02', registeredDate: '2026-11-16', diagnosis: '' },
                        { assignee: '배○○', name: '타0○', gender: '남성', program: '중증정신질환', birthDate: '1981-04-04', registeredDate: '2026-11-18', diagnosis: '' },
                    ],
                    source: {
                        contacts: {},
                        contactsByAssignee: {},
                        roster: [
                            { assignee: '문○○', program: '중증정신질환', birthDate: '1979-01-01', gender: '남성' },
                            { assignee: '문○○', program: '자살예방사업', birthDate: '1993-02-02', gender: '여성' },
                            { assignee: '문○○', program: '청년정신건강', birthDate: '2001-06-06', gender: '남성' },
                            { assignee: '배○○', program: '중증정신질환', birthDate: '1981-04-04', gender: '남성' },
                        ],
                        discharges: [],
                        emergencies: [],
                    },
                },
                {
                    month: '2026-11',
                    teams: centerBTeams,
                    users: centerBUsers,
                    counselorPerformance: [
                        {
                            counselorName: '문○○',
                            allSessions: [
                                { date: '2026-11-07', type: 'visit', category: 'individual', program: '중증정신질환' },
                            ],
                        },
                    ],
                },
            );

            assert.deepEqual(dataTriggeredCenterB.ledgerSummary.areaTables.map(t => t.team), ['동부통합사례팀']);
            assert.deepEqual(dataTriggeredCenterB.counselingSummary.areaTables.map(t => t.team), ['동부통합사례팀']);
            assert.equal(dataTriggeredCenterB.ledgerSummary.areaTables[0].total.activeHeadcount, 3);
            assert.equal(dataTriggeredCenterB.ledgerSummary.areaTables[0].total.registered, 2);
            assert.equal(dataTriggeredCenterB.counselingSummary.areaTables[0].total.total, 1);
        } finally {
            utilGraph.cleanup();
        }
    });

    it('preserves server view=case-meeting parity, omits removed monthly/age/region tables, and renders department + multi-area tables identically in preview and print', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-dept-area-parity-'));
        const dataDir = path.join(tmpDir, 'data');
        const attDir = path.join(tmpDir, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const teams = ['정신건강증진팀', '회복지원팀', '자살예방팀', '아동청소년팀', '북부권역센터'];
        const users = [
            { id: 'admin_1', username: 'admin_1', name: '김○○', password: 'AdminStrongPassword1!', role: 'admin', team: '정신건강증진팀', status: 'active' },
            { id: 'rec_1', username: 'rec_1', name: '이○○', password: 'StaffStrongPassword1!', role: 'user', team: '회복지원팀', status: 'active' },
            { id: 'sui_1', username: 'sui_1', name: '박○○', password: 'StaffStrongPassword1!', role: 'user', team: '자살예방팀', status: 'active' },
            { id: 'br_1', username: 'br_1', name: '오○○', password: 'StaffStrongPassword1!', role: 'user', team: '북부권역센터', status: 'active' },
            { id: 'br_2', username: 'br_2', name: '신○○', password: 'StaffStrongPassword1!', role: 'user', team: '청년세부', status: 'active' },
        ];
        const extraStaff = [{ name: '최○○', team: '아동청소년팀' }];
        const settings = {
            setupCompleted: true,
            orgName: '푸른시정신건강복지센터',
            orgShortName: '푸른시센터',
            suicideAccessScope: 'suicide_team',
            anonymizeDestroyedSuicide: true,
            teams: [
                { name: '정신건강증진팀', code: 'JJ', report: '나이' },
                { name: '회복지원팀', code: 'HB', report: '회복' },
                { name: '자살예방팀', code: 'JY', report: '자살' },
                { name: '아동청소년팀', code: 'AC', report: '아동/청소년' },
                { name: '북부권역센터', code: 'NB', report: '' },
            ],
            subTeamParent: '북부권역센터',
            subTeams: ['회복세부', '청년세부', '아청세부', '자살세부'],
            subTeamReports: {
                회복세부: '회복',
                청년세부: '청년',
                아청세부: '아동/청소년',
                자살세부: '자살',
            },
            caseAnalysisExtraStaff: extraStaff,
            regions: ['중앙동', '푸른동'],
        };

        const globalAnalysis = {
            counselorPerformance: [
                {
                    counselorName: '김○○',
                    department: '정신건강증진팀',
                    allSessions: [
                        { date: '2026-11-04', type: 'phone', category: 'individual' },
                        { date: '2026-11-12', type: 'visit', category: 'resource' },
                        { date: '2026-11-19', type: 'phone', category: 'general' },
                    ],
                },
                {
                    counselorName: '이○○',
                    department: '회복지원팀',
                    allSessions: [
                        { date: '2026-11-07', type: 'inOffice', category: 'individual' },
                        { date: '2026-11-21', type: 'visit', category: 'resource' },
                    ],
                },
                {
                    counselorName: '오○○',
                    department: '북부권역센터',
                    allSessions: [
                        { date: '2026-11-08', type: 'phone', category: 'individual' },
                        { date: '2026-11-16', type: 'visit', category: 'resource' },
                    ],
                },
                {
                    counselorName: '신○○',
                    department: '청년세부',
                    allSessions: [
                        { date: '2026-11-18', type: 'online', category: 'individual' },
                    ],
                },
            ],
            memberPerformance: [],
            ispExpiringMembers: [],
            ispPlans: [
                { registrationNo: 'P-101', memberName: '가○○', registrant: '김○○', age: 27, establishedDate: '2026-06-10' },
            ],
            briefingMembers: [
                {
                    registrationNo: 'P-201',
                    memberName: '사○○',
                    mainCounselor: '오○○',
                    age: 49,
                    sessions: [{ date: '2026-11-08', type: 'phone', category: 'individual', counselor: '오○○' }],
                },
                {
                    registrationNo: 'P-202',
                    memberName: '아○○',
                    mainCounselor: '오○○',
                    age: 31,
                    sessions: [{ date: '2026-11-16', type: 'visit', category: 'resource', counselor: '오○○' }],
                },
            ],
            deregisteredRegNos: [],
            registrations: [
                { assignee: '김○○', name: '가0○', gender: '남성', program: '청년정신건강', birthDate: '1999-04-10', registeredDate: '2026-11-03', diagnosis: '우울장애' },
                { assignee: '오○○', name: '사0○', gender: '여성', program: '중증정신질환', birthDate: '1977-03-15', registeredDate: '2026-11-05', diagnosis: '조현병' },
                { assignee: '오○○', name: '아0○', gender: '남성', program: '자살예방사업', birthDate: '1995-08-22', registeredDate: '2026-10-12', diagnosis: '우울장애' },
                { assignee: '신○○', name: '자0○', gender: '남성', program: '', birthDate: '2001-09-09', registeredDate: '2026-11-17', diagnosis: '적응장애' },
            ],
            caseMeeting: {
                contacts: {
                    '2026-11': {
                        adult: { phone: 2, online: 1, visit: 3, walkIn: 1 },
                        youth: { phone: 0, online: 0, visit: 0, walkIn: 0 },
                        suicide: { phone: 0, online: 0, visit: 0, walkIn: 0 },
                    },
                },
                contactsByAssignee: {
                    '2026-11': {
                        '김○○': { phone: 1, visit: 1 },
                        '이○○': { walkIn: 1, visit: 1 },
                        '오○○': { phone: 1, visit: 1 },
                        '신○○': { online: 1 },
                    },
                },
                roster: [
                    { assignee: '김○○', program: '청년정신건강', birthDate: '1999-04-10', gender: '남성' },
                    { assignee: '이○○', program: '중증정신질환', birthDate: '1968-02-14', gender: '여성' },
                    { assignee: '박○○', program: '자살예방사업', birthDate: '1955-07-01', gender: '남성' },
                    { assignee: '최○○', program: '아동·청소년', birthDate: '2011-09-09', gender: '여성' },
                    { assignee: '오○○', program: '중증정신질환', birthDate: '1977-03-15', gender: '여성' },
                    { assignee: '오○○', program: '자살예방사업', birthDate: '1995-08-22', gender: '남성' },
                    { assignee: '신○○', program: '', birthDate: '2001-09-09', gender: '남성' },
                ],
                discharges: [
                    { assignee: '이○○', program: '중증정신질환', date: '2026-11-11' },
                    { assignee: '박○○', program: '자살예방사업', date: '2026-05-14' },
                    { assignee: '오○○', program: '자살예방사업', date: '2026-11-25' },
                    { assignee: '신○○', program: '', date: '2026-03-20' },
                    { assignee: '김○○', program: '청년정신건강', date: '2025-12-29' },
                    { assignee: '김○○', program: '청년정신건강', date: '2026-12-04' },
                ],
                emergencies: [],
            },
            briefingComments: {},
        };

        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([]));
        fs.writeFileSync(path.join(dataDir, 'UnregisteredCandidates.json'), JSON.stringify([]));
        fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify([]));
        fs.writeFileSync(path.join(dataDir, 'GlobalCaseAnalysis.json'), JSON.stringify(globalAnalysis, null, 2));
        fs.writeFileSync(path.join(dataDir, 'PendingReferrals.json'), JSON.stringify([]));

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const serverProc = spawn('node', ['server.js'], {
            cwd: repoRoot,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                PRIVATE_AUDIO_DIR: path.join(tmpDir, 'private-audio'),
                CORS_ALLOWED_ORIGINS: baseUrl,
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        let cmPayload = null;
        let fullPayload = null;
        try {
            await waitForHealth(baseUrl);
            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin_1', password: 'AdminStrongPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const setCookies = loginRes.headers.getSetCookie
                ? loginRes.headers.getSetCookie()
                : [loginRes.headers.get('set-cookie') || ''];
            const adminCookie = setCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');

            fullPayload = (await (await fetch(`${baseUrl}/api/analysis/current`, { headers: { Cookie: adminCookie } })).json()).data;
            cmPayload = (await (await fetch(`${baseUrl}/api/analysis/current?view=case-meeting`, { headers: { Cookie: adminCookie } })).json()).data;
        } finally {
            serverProc.kill('SIGTERM');
            await new Promise(resolve => serverProc.once('exit', resolve));
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }

        globalThis.__deptTestState = { cmPayload, users, settings };
        const graph = transpileGraph(
            CASE_MEETING_VIEW_FILES,
            {
                'types.mjs': 'export {};',
                'services/orgConfig.mjs': `
                    export const getOrgName = () => '푸른시정신건강복지센터';
                    export const getOrgConfig = () => ({
                        teams: globalThis.__deptTestState.settings.teams,
                        subTeamParent: globalThis.__deptTestState.settings.subTeamParent,
                        subTeams: globalThis.__deptTestState.settings.subTeams,
                        subTeamReports: globalThis.__deptTestState.settings.subTeamReports,
                    });
                `,
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getAnalysisCurrent: async () => ({ data: globalThis.__deptTestState.cmPayload }),
                        getUsers: async () => ({ users: globalThis.__deptTestState.users }),
                        getSettings: async () => globalThis.__deptTestState.settings,
                        getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                        saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                    };
                `,
                'utils/date.mjs': `export const todayKST = () => '2026-12-09';`,
            },
            'dept-view-render-',
        );

        const dom = createMiniDom();
        let viewRoot = null;
        try {
            const {
                buildCaseMeetingReport,
                emptyCaseManagementNumbers,
                mergeDepartmentAreaSummaries,
            } = await graph.importModule('utils/caseMeetingReport.mjs');
            const { default: CaseMeetingDocument } = await graph.importModule('components/reports/CaseMeetingDocument.mjs');
            const { default: CaseMeetingReportView } = await graph.importModule('components/reports/CaseMeetingReportView.mjs');

            const grouping = {
                teams: settings.teams,
                subTeamParent: settings.subTeamParent,
                subTeamReports: settings.subTeamReports,
            };
            const staffOpts = {
                teams,
                users,
                extraStaff,
                subTeamParent: settings.subTeamParent,
                subTeams: settings.subTeams,
                grouping,
            };

            const fromFull = mergeDepartmentAreaSummaries(
                teams,
                {
                    month: '2026-11',
                    ...staffOpts,
                    registrations: fullPayload.registrations,
                    source: fullPayload.caseMeeting,
                },
                {
                    month: '2026-11',
                    ...staffOpts,
                    counselorPerformance: fullPayload.counselorPerformance,
                    source: fullPayload.caseMeeting,
                    briefingMembers: fullPayload.briefingMembers,
                    registrations: fullPayload.registrations,
                },
            );

            const fromProjected = mergeDepartmentAreaSummaries(
                teams,
                {
                    month: '2026-11',
                    ...staffOpts,
                    registrations: cmPayload.registrations,
                    source: cmPayload.caseMeeting,
                },
                {
                    month: '2026-11',
                    ...staffOpts,
                    counselorPerformance: cmPayload.counselorPerformance,
                    source: cmPayload.caseMeeting,
                    registrations: cmPayload.registrations,
                },
            );

            assert.deepEqual(fromProjected, fromFull);

            const viewHost = dom.doc.createElement('div');
            dom.doc.body.appendChild(viewHost);
            viewRoot = createRoot(viewHost);
            await act(async () => {
                viewRoot.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: [
                            { refNo: 'R-1', name: '김○○', region: '중앙동', age: 29, requestDate: '2026-11-05', team: '정신건강증진팀', gender: '남성' },
                        ],
                        suicideAttempters: [],
                        onClose: () => {},
                    }),
                );
            });
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            });

            const allTables = dom.doc.body.getElementsByTagName('table');
            for (const removedLabel of [
                '지역 / 월별 추이 분석',
                '지역 / 연령별 현황',
                '부서별 / 연령별 등록자 실적',
            ]) {
                assert.equal(
                    allTables.filter(t => t.getAttribute('aria-label') === removedLabel).length,
                    0,
                    `removed table ${removedLabel} must not render`,
                );
            }

            const deptLedgerTables = allTables.filter(t => t.getAttribute('aria-label') === '부서별 등록·퇴록·당반기말 현원 실적');
            const areaLedgerTables = allTables.filter(t => t.getAttribute('aria-label') === '북부권역센터 영역별 등록·퇴록·당반기말 현원 실적');
            const deptCounselingTables = allTables.filter(t => t.getAttribute('aria-label') === '부서별 상담 실적 (개별상담+자원조정)');
            const areaCounselingTables = allTables.filter(t => t.getAttribute('aria-label') === '북부권역센터 영역별 상담 실적 (개별상담+자원조정)');
            assert.equal(deptLedgerTables.length, 2);
            assert.equal(areaLedgerTables.length, 2);
            assert.equal(deptCounselingTables.length, 2);
            assert.equal(areaCounselingTables.length, 2);

            for (const tbl of deptLedgerTables) {
                assert.deepEqual(extractTableMatrix(tbl), [
                    ['부서 구분', '등록자 수 (당월 · 2026년 1~11월 누적)', '퇴록자 수 (당월 · 2026년 1~11월 누적)', '당반기말 현원수'],
                    ['11월 등록자 수', '누적 등록자 수', '11월 퇴록자 수', '누적 퇴록자 수'],
                    ['정신건강증진팀', '1', '1', '0', '0', '1'],
                    ['회복지원팀', '0', '0', '1', '1', '1'],
                    ['자살예방팀', '0', '0', '0', '1', '1'],
                    ['아동청소년팀', '0', '0', '0', '0', '1'],
                    ['북부권역센터', '2', '3', '1', '2', '3'],
                    ['팀 미지정', '0', '0', '0', '0', '0'],
                    ['합계', '3', '4', '2', '4', '7'],
                ]);
            }

            for (const tbl of areaLedgerTables) {
                assert.deepEqual(extractTableMatrix(tbl), [
                    ['영역 구분', '등록자 수 (당월 · 2026년 1~11월 누적)', '퇴록자 수 (당월 · 2026년 1~11월 누적)', '당반기말 현원수'],
                    ['11월 등록자 수', '누적 등록자 수', '11월 퇴록자 수', '누적 퇴록자 수'],
                    ['회복', '1', '1', '0', '0', '1'],
                    ['청년', '1', '1', '0', '1', '1'],
                    ['아동/청소년', '0', '0', '0', '0', '0'],
                    ['자살', '0', '1', '1', '1', '1'],
                    ['미분류', '0', '0', '0', '0', '0'],
                    ['합계', '2', '3', '1', '2', '3'],
                ]);
            }

            for (const tbl of deptCounselingTables) {
                assert.deepEqual(extractTableMatrix(tbl), [
                    ['부서 구분', '등록자 상담 실적 (개별+자원조정)', '상담형태별 내역 (건)'],
                    ['개별상담', '자원조정', '합계', '전화', '온라인', '방문', '내소', '기타'],
                    ['정신건강증진팀', '1', '1', '2', '1', '0', '1', '0', '0'],
                    ['회복지원팀', '1', '1', '2', '0', '0', '1', '1', '0'],
                    ['자살예방팀', '0', '0', '0', '0', '0', '0', '0', '0'],
                    ['아동청소년팀', '0', '0', '0', '0', '0', '0', '0', '0'],
                    ['북부권역센터', '2', '1', '3', '1', '1', '1', '0', '0'],
                    ['팀 미지정', '0', '0', '0', '0', '0', '0', '0', '0'],
                    ['합계', '4', '3', '7', '2', '1', '3', '1', '0'],
                ]);
            }

            for (const tbl of areaCounselingTables) {
                assert.deepEqual(extractTableMatrix(tbl), [
                    ['영역 구분', '등록자 상담 실적 (개별+자원조정)', '상담형태별 내역 (건)'],
                    ['개별상담', '자원조정', '합계', '전화', '온라인', '방문', '내소', '기타'],
                    ['회복', '1', '0', '1', '1', '0', '0', '0', '0'],
                    ['청년', '1', '0', '1', '0', '1', '0', '0', '0'],
                    ['아동/청소년', '0', '0', '0', '0', '0', '0', '0', '0'],
                    ['자살', '0', '1', '1', '0', '0', '1', '0', '0'],
                    ['미분류', '0', '0', '0', '0', '0', '0', '0', '0'],
                    ['합계', '2', '1', '3', '1', '1', '1', '0', '0'],
                ]);
            }

            const computed = buildCaseMeetingReport({
                referrals: [],
                suicideAttempters: [],
                registrations: cmPayload.registrations,
                excelEmergencies: [],
                month: '2026-11',
                grouping,
            });
            const staticHtml = renderToStaticMarkup(
                React.createElement(CaseMeetingDocument, {
                    centerName: '푸른시정신건강복지센터',
                    computed,
                    departmentLedgerSummary: fromProjected.ledgerSummary,
                    departmentCounselingSummary: fromProjected.counselingSummary,
                    input: {
                        overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                        caseManagement: {
                            adult: emptyCaseManagementNumbers(),
                            youth: emptyCaseManagementNumbers(),
                            suicide: emptyCaseManagementNumbers(),
                        },
                        emergencyRefNos: [],
                        emergencyExcluded: [],
                        emergencyNotes: {},
                    },
                    photos: [],
                    editable: false,
                    onInput: () => {},
                    onPhoto: () => {},
                }),
            );
            assert.ok(staticHtml.includes('1.11월 등록자 현황'));
            assert.ok(staticHtml.includes('2. 의뢰대상자 현황'));
            assert.ok(staticHtml.includes('3. 자살 시도자 개인정보의뢰'));
            assert.ok(staticHtml.includes('4. 치료비 지원 현황'));
            assert.equal(staticHtml.includes('성인 등록대상자 사례관리 현황'), false);
            assert.equal(staticHtml.includes('아동/청소년 등록대상자 사례관리 현황'), false);
            assert.equal(staticHtml.includes('자살 등록대상자 사례관리 현황'), false);
            assert.equal(staticHtml.includes('지역 / 월별 추이 분석'), false);
            assert.equal(staticHtml.includes('지역 / 연령별 현황'), false);
            assert.equal(staticHtml.includes('부서별 / 연령별 등록자 실적'), false);

            const idx4 = staticHtml.indexOf('4. 치료비 지원 현황');
            const idx5 = staticHtml.indexOf('5. 응급개입 현황');
            const idxDeptLedger = staticHtml.indexOf('부서별 등록 · 퇴록 · 당반기말 현원 실적 (11월)');
            const idxAreaLedger = staticHtml.indexOf('북부권역센터 영역별 등록 · 퇴록 · 당반기말 현원 실적 (11월)');
            const idxDeptCounseling = staticHtml.indexOf('부서별 상담 실적 — 개별상담 + 자원조정 (2026년 1~11월 누적)');
            const idxAreaCounseling = staticHtml.indexOf('북부권역센터 영역별 상담 실적 — 개별상담 + 자원조정 (2026년 1~11월 누적)');
            const idxCharts = staticHtml.indexOf('분포 그래프');
            assert.ok(
                idx4 > 0
                && idx5 > idx4
                && idxDeptLedger > idx5
                && idxAreaLedger > idxDeptLedger
                && idxDeptCounseling > idxAreaLedger
                && idxAreaCounseling > idxDeptCounseling
                && idxCharts > idxAreaCounseling,
            );
        } finally {
            if (viewRoot) {
                await act(async () => {
                    viewRoot.unmount();
                });
            }
            delete globalThis.__deptTestState;
            dom.restore();
            graph.cleanup();
        }
    });

    it('computes year-to-date cumulative registered and discharged counts strictly from Jan 1 through report month end across teams and multi-area tables', async () => {
        const graph = transpileGraph(
            CASE_MEETING_VIEW_FILES,
            {
                'types.mjs': 'export {};',
                'services/orgConfig.mjs': `
                    export const getOrgName = () => '푸른시정신건강복지센터';
                    export const getOrgConfig = () => ({ teams: [], subTeamParent: '', subTeams: [], subTeamReports: {} });
                `,
                'services/apiClient.mjs': 'export const apiClient = {};',
                'utils/date.mjs': `export const todayKST = () => '2026-12-20';`,
            },
            'dept-ytd-cumulative-',
        );
        try {
            const {
                UNASSIGNED_TEAM,
                buildCaseMeetingReport,
                buildDepartmentLedgerSummary,
                emptyCaseManagementNumbers,
            } = await graph.importModule('utils/caseMeetingReport.mjs');
            const { default: CaseMeetingDocument } = await graph.importModule('components/reports/CaseMeetingDocument.mjs');

            const teams = ['정신건강증진팀', '회복지원팀', '남부통합권역팀'];
            const grouping = {
                teams: [
                    { name: '정신건강증진팀', report: '청년' },
                    { name: '회복지원팀', report: '회복' },
                    { name: '남부통합권역팀', report: '' },
                ],
                subTeamParent: '남부통합권역팀',
                subTeamReports: {
                    회복파트: '회복',
                    청년파트: '청년',
                    아청파트: '아동/청소년',
                    자살파트: '자살',
                },
            };
            const users = [
                { name: '김○○', team: '정신건강증진팀', status: 'active' },
                { name: '이○○', team: '회복지원팀', status: 'active' },
                { name: '박○○', team: '회복파트', status: 'active' },
                { name: '최○○', team: '자살파트', status: 'active' },
                { name: '정○○', team: '아청파트', status: 'active' },
            ];
            const subTeams = ['회복파트', '청년파트', '아청파트', '자살파트'];

            const registrations = [
                { assignee: '김○○', name: '가0○', gender: '남성', program: '청년정신건강', birthDate: '1998-05-05', registeredDate: '2025-12-31', diagnosis: '' },
                { assignee: '김○○', name: '나0○', gender: '여성', program: '청년정신건강', birthDate: '2000-02-10', registeredDate: '2026-01-01', diagnosis: '' },
                { assignee: '이○○', name: '다0○', gender: '남성', program: '중증정신질환', birthDate: '1979-08-19', registeredDate: '2026-04-15', diagnosis: '' },
                { assignee: '박○○', name: '라0○', gender: '여성', program: '', birthDate: '1983-11-02', registeredDate: '2026-02-20', diagnosis: '' },
                { assignee: '최○○', name: '마0○', gender: '남성', program: '', birthDate: '1991-06-30', registeredDate: '2026-07-09', diagnosis: '' },
                { assignee: '정○○', name: '바0○', gender: '여성', program: '', birthDate: '2012-03-14', registeredDate: '2026-11-02', diagnosis: '' },
                { assignee: '최○○', name: '사0○', gender: '여성', program: '', birthDate: '1994-09-12', registeredDate: '2026-11-30', diagnosis: '' },
                { assignee: '미등록담당', name: '아0○', gender: '남성', program: '청년정신건강', birthDate: '1997-01-21', registeredDate: '2026-06-11', diagnosis: '' },
                { assignee: '김○○', name: '자0○', gender: '남성', program: '청년정신건강', birthDate: '1999-10-10', registeredDate: '2026-12-01', diagnosis: '' },
            ];
            const source = {
                contacts: {},
                contactsByAssignee: {},
                roster: [
                    { assignee: '김○○', program: '청년정신건강', birthDate: '2000-02-10', gender: '여성' },
                    { assignee: '이○○', program: '중증정신질환', birthDate: '1979-08-19', gender: '남성' },
                    { assignee: '박○○', program: '', birthDate: '1983-11-02', gender: '여성' },
                    { assignee: '정○○', program: '', birthDate: '2012-03-14', gender: '여성' },
                ],
                discharges: [
                    { assignee: '이○○', program: '중증정신질환', date: '2025-12-30' },
                    { assignee: '이○○', program: '중증정신질환', date: '2026-01-01' },
                    { assignee: '박○○', program: '', date: '2026-03-18' },
                    { assignee: '최○○', program: '', date: '2026-11-15' },
                    { assignee: '', program: '중증정신질환', date: '2026-09-05' },
                    { assignee: '박○○', program: '', date: '2026-12-10' },
                ],
                emergencies: [],
            };

            const novSummary = buildDepartmentLedgerSummary({
                month: '2026-11',
                teams,
                users,
                subTeamParent: '남부통합권역팀',
                subTeams,
                grouping,
                registrations,
                source,
            });

            const novByTeam = Object.fromEntries(novSummary.rows.map(r => [r.team, r]));
            assert.deepEqual(novByTeam['정신건강증진팀'], {
                team: '정신건강증진팀',
                registered: 0,
                cumulativeRegistered: 1,
                discharged: 0,
                cumulativeDischarged: 0,
                activeHeadcount: 1,
            });
            assert.deepEqual(novByTeam['회복지원팀'], {
                team: '회복지원팀',
                registered: 0,
                cumulativeRegistered: 1,
                discharged: 0,
                cumulativeDischarged: 1,
                activeHeadcount: 1,
            });
            assert.deepEqual(novByTeam['남부통합권역팀'], {
                team: '남부통합권역팀',
                registered: 2,
                cumulativeRegistered: 4,
                discharged: 1,
                cumulativeDischarged: 2,
                activeHeadcount: 2,
            });
            assert.deepEqual(novByTeam[UNASSIGNED_TEAM], {
                team: UNASSIGNED_TEAM,
                isUnassigned: true,
                registered: 0,
                cumulativeRegistered: 1,
                discharged: 0,
                cumulativeDischarged: 1,
                activeHeadcount: 0,
            });
            assert.deepEqual(novSummary.total, {
                team: '합계',
                registered: 2,
                cumulativeRegistered: 7,
                discharged: 1,
                cumulativeDischarged: 4,
                activeHeadcount: 4,
            });

            assert.equal(novSummary.areaTables.length, 1);
            const novArea = novSummary.areaTables[0];
            assert.deepEqual(novArea.rows, [
                { team: '회복', registered: 0, cumulativeRegistered: 1, discharged: 0, cumulativeDischarged: 1, activeHeadcount: 1 },
                { team: '청년', registered: 0, cumulativeRegistered: 0, discharged: 0, cumulativeDischarged: 0, activeHeadcount: 0 },
                { team: '아동/청소년', registered: 1, cumulativeRegistered: 1, discharged: 0, cumulativeDischarged: 0, activeHeadcount: 1 },
                { team: '자살', registered: 1, cumulativeRegistered: 2, discharged: 1, cumulativeDischarged: 1, activeHeadcount: 0 },
                { team: '미분류', isUnclassified: true, registered: 0, cumulativeRegistered: 0, discharged: 0, cumulativeDischarged: 0, activeHeadcount: 0 },
            ]);
            for (const field of ['registered', 'cumulativeRegistered', 'discharged', 'cumulativeDischarged', 'activeHeadcount']) {
                const areaSum = novArea.rows.reduce((sum, r) => sum + r[field], 0);
                assert.equal(areaSum, novArea.total[field], `nov area sum mismatch for ${field}`);
                assert.equal(novArea.total[field], novByTeam['남부통합권역팀'][field], `nov team total mismatch for ${field}`);
                const allTeamsSum = novSummary.rows.reduce((sum, r) => sum + r[field], 0);
                assert.equal(allTeamsSum, novSummary.total[field], `nov overall sum mismatch for ${field}`);
            }

            const janSummary = buildDepartmentLedgerSummary({
                month: '2026-01',
                teams,
                users,
                subTeamParent: '남부통합권역팀',
                subTeams,
                grouping,
                registrations,
                source,
            });
            for (const row of [...janSummary.rows, janSummary.total, ...janSummary.areaTables[0].rows, janSummary.areaTables[0].total]) {
                assert.equal(row.registered, row.cumulativeRegistered);
                assert.equal(row.discharged, row.cumulativeDischarged);
            }
            assert.equal(janSummary.total.cumulativeRegistered, 1);
            assert.equal(janSummary.total.cumulativeDischarged, 1);

            const janComputed = buildCaseMeetingReport({
                referrals: [],
                suicideAttempters: [],
                registrations,
                excelEmergencies: [],
                month: '2026-01',
                grouping,
            });
            const janHtml = renderToStaticMarkup(
                React.createElement(CaseMeetingDocument, {
                    centerName: '푸른시정신건강복지센터',
                    computed: janComputed,
                    departmentLedgerSummary: janSummary,
                    input: {
                        overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                        caseManagement: {
                            adult: emptyCaseManagementNumbers(),
                            youth: emptyCaseManagementNumbers(),
                            suicide: emptyCaseManagementNumbers(),
                        },
                        emergencyRefNos: [],
                        emergencyExcluded: [],
                        emergencyNotes: {},
                    },
                    photos: [],
                    editable: false,
                    onInput: () => {},
                    onPhoto: () => {},
                }),
            );
            assert.ok(janHtml.includes('등록자 수 (당월 · 2026년 1월 누적)'));
            assert.ok(janHtml.includes('퇴록자 수 (당월 · 2026년 1월 누적)'));
        } finally {
            graph.cleanup();
        }
    });
});
