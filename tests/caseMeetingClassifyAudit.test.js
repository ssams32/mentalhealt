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
import { renameSettingsFields } from '../server/settings/teamRename.js';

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

function makeXlsxFile(fileName, sheetsList) {
    const wb = XLSX.utils.book_new();
    for (const [sheetName, rows] of sheetsList) {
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
            for (const id of activeTimers) globalThis.clearTimeout(id);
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

describe('Case-meeting classification audit fixes (A~D)', () => {
    it('A. parses active headcount across MHIS roster variations (header below row 10, 2-row merged header, minimal columns, Excel serial dates, summary sheets, repeated headers)', async () => {
        const excelGraph = transpileGraph(
            ['services/excelAnalysisService.ts', 'utils/caseMeetingReport.ts'],
            {
                'types.mjs': 'export {};',
                '__pkg__/file-saver.mjs': 'export const saveAs = () => {};',
            },
            'audit-roster-variants-',
        );
        try {
            const { analyzeAllFiles } = await excelGraph.importModule('services/excelAnalysisService.mjs');
            const {
                parseMemberSheet,
                buildDepartmentLedgerSummary,
            } = await excelGraph.importModule('utils/caseMeetingReport.mjs');

            const deepHeaderRows = [
                ['등퇴록회원현황 (기준일 회원수)'],
                ['출력기관: 가상시정신건강복지센터'],
                ['조회기준일: 2026-11-30'],
                ['출력일시: 2026-12-01 09:00'],
                [''],
                ['구분', '성인', '아동', '합계'],
                ['인원', '2', '1', '3'],
                [''],
                ['※ 아래는 세부 명단입니다.'],
                [''],
                [''],
                [''],
                ['순번', '기관명', '대상자 정보', '', '', '회원구분', '주담당자'],
                ['', '', '등록번호', '성명', '출생일', '', ''],
                [1, '가상시센터', '202600001001', '강○○', 36526, '중증정신질환', '김○○(kim01)'],
                [2, '가상시센터', '202600001002', '노○○', '2011년 5월 4일', '소아청소년', '이○○'],
                ['순번', '기관명', '등록번호', '성명', '출생일', '회원구분', '주담당자'],
                [3, '가상시센터', '202600001003', '도○○', '1999.03.15', '생명사랑위기', '박○○'],
                ['합계', '', '', '3명', '', '', ''],
            ];

            const parsedDeep = parseMemberSheet(deepHeaderRows, null);
            assert.equal(parsedDeep.length, 3);
            assert.equal(parsedDeep[0].birthDate, '2000-01-01');
            assert.equal(parsedDeep[1].birthDate, '2011-05-04');
            assert.equal(parsedDeep[2].program, '생명사랑위기');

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

            const indivRowOldMember = new Array(24).fill('');
            indivRowOldMember[0] = 1;
            indivRowOldMember[2] = '아동청소년';
            indivRowOldMember[3] = '류○○';
            indivRowOldMember[4] = '남성';
            indivRowOldMember[5] = 15;
            indivRowOldMember[6] = '';
            indivRowOldMember[8] = '2026-10-12 14:00';
            indivRowOldMember[14] = '방문';
            indivRowOldMember[23] = '이○○';

            const indivFile = makeXlsxFile('1.개별상담.xlsx', [['개별상담내역', [individualHeader, indivRowOldMember]]]);
            const resourceFile = makeXlsxFile('2.자원조정.xlsx', [['자원조정내역', [resourceHeader]]]);
            const generalFile = makeXlsxFile('3.일반상담.xlsx', [['접수상담대장', [generalHeader]]]);
            const ispFile = makeXlsxFile('5.ISP수립.xlsx', [[
                'ISP',
                [
                    ispHeader,
                    [1, '가상시센터', '202500000777', '문○○', '여성', 44, '2026-03-10', '김○○', '집중관리'],
                ],
            ]]);

            const ledgerFile = makeXlsxFile('4.등퇴록대장.xlsx', [
                ['기준일 회원수_합계', [['구분', '인원'], ['합계', 3]]],
                ['기준일 회원수_통계', [['사업구분', '남', '여', '계'], ['중증', 1, 2, 3]]],
                [
                    '기준일 회원수_리스트',
                    [
                        ['No', '기관명', '회원등록번호', '회원명'],
                        [1, '가상시센터', '202600000501', '배○○'],
                        [2, '가상시센터', '202500000777', '문○○'],
                        ['합계', '', '', '2'],
                    ],
                ],
                [
                    '등록_리스트',
                    [
                        ['No', '기관명', '등록처리자', '회원등록번호', '신규사업구분', '회원명', '생년월일', '성별', '등록일'],
                        [1, '가상시센터', '박○○', '202600000501', '자살예방사업', '배○○', '1997-08-20', '남성', 46330],
                        [2, '가상시센터', '', '202500000777', '중증정신질환', '문○○', '1982-02-14', '여성', '2026-03-05'],
                    ],
                ],
            ]);

            const standaloneRosterFile = makeXlsxFile('기준일회원수_추가분.xlsx', [
                ['요약', [['구분', '인원'], ['합계', 1]]],
                ['현원_리스트', deepHeaderRows],
            ]);

            const teams = ['회복지원팀', '아동청소년팀', '생명존중팀'];
            const users = [
                { name: '김○○', team: '회복지원팀', status: 'active' },
                { name: '이○○', team: '아동청소년팀', status: 'active' },
                { name: '박○○', team: '생명존중팀', status: 'active' },
            ];

            const analyzed = await analyzeAllFiles(
                [indivFile, resourceFile, generalFile, ispFile, ledgerFile, standaloneRosterFile],
                { systemStaff: users },
            );

            assert.equal(analyzed.caseMeeting.roster.length, 5);
            const summary = buildDepartmentLedgerSummary({
                month: '2026-11',
                teams,
                users,
                registrations: analyzed.registrations,
                source: analyzed.caseMeeting,
            });

            assert.equal(summary.total.activeHeadcount, 5);
            assert.equal(summary.rows.every(r => r.activeHeadcount !== null), true);
            assert.equal(summary.rows.find(r => r.team === '회복지원팀').activeHeadcount, 2);
            assert.equal(summary.rows.find(r => r.team === '아동청소년팀').activeHeadcount, 1);
            assert.equal(summary.rows.find(r => r.team === '생명존중팀').activeHeadcount, 2);
            assert.equal(summary.rows.find(r => r.isUnassigned).activeHeadcount, 0);
            assert.equal(summary.rows.find(r => r.team === '회복지원팀').cumulativeRegistered, 1);
        } finally {
            excelGraph.cleanup();
        }
    });

    it('B & C. enforces suicide-counselor priority over youth/young-adult programs, computes YTD cumulative counseling, supports custom detail teams (suicide high-risk bands + multi-area bands), and reconciles classification diagnostics 1:1', async () => {
        const utilGraph = transpileGraph(
            ['utils/caseMeetingReport.ts'],
            { 'types.mjs': 'export {};' },
            'audit-classify-rules-',
        );
        try {
            const {
                UNASSIGNED_TEAM,
                SUICIDE_DETAIL_BANDS,
                CASE_AREAS,
                mergeDepartmentAreaSummaries,
            } = await utilGraph.importModule('utils/caseMeetingReport.mjs');

            const teams = ['마음건강증진팀', '만성회복팀', '생명존중위기팀', '외곽통합분소'];
            const grouping = {
                teams: [
                    { name: '마음건강증진팀', report: '나이' },
                    { name: '만성회복팀', report: '회복' },
                    { name: '생명존중위기팀', report: '자살' },
                    { name: '외곽통합분소', report: '' },
                ],
                subTeamParent: '외곽통합분소',
                subTeamReports: {
                    회복파트: '회복',
                    청년파트: '청년',
                    아청파트: '아동/청소년',
                    자살파트: '자살',
                },
            };
            const subTeams = ['회복파트', '청년파트', '아청파트', '자살파트'];
            const users = [
                { name: '김○○', team: '마음건강증진팀', status: 'active' },
                { name: '이○○', team: '만성회복팀', status: 'active' },
                { name: '박○○', team: '생명존중위기팀', status: 'active' },
                { name: '최○○', team: '외곽통합분소(아청파트)', status: 'active' },
                { name: '정○○', team: '자살파트', status: 'active' },
                { name: '윤○○', team: '외곽통합분소', status: 'active' },
            ];

            const registrations = [
                { assignee: '박○○', name: '가0○', gender: '여성', program: '아동청소년', birthDate: '2010-06-10', registeredDate: '2026-03-12', diagnosis: '' },
                { assignee: '박○○', name: '나0○', gender: '남성', program: '청년정신건강', birthDate: '2001-04-02', registeredDate: '2026-11-05', diagnosis: '' },
                { assignee: '박○○', name: '다0○', gender: '남성', program: '자살예방사업', birthDate: '1975-09-19', registeredDate: '2026-08-20', diagnosis: '' },
                { assignee: '최○○(choi)', name: '라0○', gender: '남성', program: '집중관리', birthDate: '2012-01-15', registeredDate: '2026-05-10', diagnosis: '' },
                { assignee: '정○○', name: '마0○', gender: '여성', program: '청년정신건강', birthDate: '2002-11-11', registeredDate: '2026-11-14', diagnosis: '' },
                { assignee: '윤○○', name: '바0○', gender: '여성', program: '특수미상코드', birthDate: '1988-07-07', registeredDate: '2026-09-03', diagnosis: '' },
                { assignee: '미등록직원A', name: '사0○', gender: '남성', program: '중증정신질환', birthDate: '1980-01-01', registeredDate: '2026-04-01', diagnosis: '' },
                { assignee: '', name: '아0○', gender: '여성', program: '청년정신건강', birthDate: '1999-02-02', registeredDate: '2026-11-20', diagnosis: '' },
            ];

            const source = {
                contacts: {},
                contactsByAssignee: {},
                roster: [
                    { assignee: '박○○', program: '아동청소년', birthDate: '2010-06-10', gender: '여성' },
                    { assignee: '박○○', program: '청년정신건강', birthDate: '2001-04-02', gender: '남성' },
                    { assignee: '박○○', program: '자살예방사업', birthDate: '1975-09-19', gender: '남성' },
                    { assignee: '최○○', program: '-', birthDate: '2012-01-15', gender: '남성' },
                    { assignee: '정○○', program: '집중사례', birthDate: '2002-11-11', gender: '여성' },
                    { assignee: '윤○○', program: '정신건강증진사업', birthDate: '1998-03-03', gender: '남성' },
                ],
                discharges: [
                    { assignee: '박○○', program: '청년정신건강', birthDate: '2000-05-05', date: '2026-06-18' },
                    { assignee: '정○○', program: '아동청소년', birthDate: '2009-10-10', date: '2026-11-22' },
                    { assignee: '미등록직원A', program: '중증정신질환', birthDate: '1980-01-01', date: '2026-07-15' },
                ],
                emergencies: [],
            };

            const counselorPerformance = [
                {
                    counselorName: '김○○',
                    allSessions: [
                        { date: '2025-12-28', type: 'phone', category: 'individual', program: '청년정신건강', age: 25 },
                        { date: '2026-02-14', type: 'phone', category: 'individual', program: '청년정신건강', age: 25 },
                        { date: '2026-11-09', type: 'visit', category: 'resource', program: '청년정신건강', age: 25 },
                        { date: '2026-12-03', type: 'phone', category: 'individual', program: '청년정신건강', age: 25 },
                    ],
                },
                {
                    counselorName: '박○○',
                    allSessions: [
                        { date: '2026-01-19', type: 'visit', category: 'individual', program: '아동청소년', age: 16 },
                        { date: '2026-07-22', type: 'phone', category: 'resource', program: '청년정신건강', age: 24 },
                        { date: '2026-11-18', type: 'inOffice', category: 'individual', program: '자살예방', age: 50 },
                        { date: '2026-11-25', type: 'phone', category: 'individual', program: '자살예방' },
                    ],
                },
                {
                    counselorName: '최○○(choi)',
                    allSessions: [
                        { date: '2026-03-08', type: 'visit', category: 'individual', program: '집중관리', age: 14 },
                    ],
                },
                {
                    counselorName: '정○○',
                    allSessions: [
                        { date: '2026-05-12', type: 'phone', category: 'individual', program: '청년정신건강', age: 23 },
                    ],
                },
                {
                    counselorName: '윤○○',
                    allSessions: [
                        { date: '2026-04-11', type: 'visit', category: 'individual', program: '성인', age: 27 },
                        { date: '2026-08-09', type: 'phone', category: 'resource', program: '' },
                    ],
                },
                {
                    counselorName: '미등록직원B',
                    allSessions: [
                        { date: '2026-10-01', type: 'phone', category: 'individual', program: '중증정신질환', age: 45 },
                    ],
                },
            ];

            const configuredResult = mergeDepartmentAreaSummaries(
                teams,
                {
                    month: '2026-11',
                    teams,
                    users,
                    subTeamParent: '외곽통합분소',
                    subTeams,
                    grouping,
                    registrations,
                    source,
                    autoDetectMultiArea: false,
                    detailTeams: ['생명존중위기팀', '외곽통합분소'],
                },
                {
                    month: '2026-11',
                    teams,
                    users,
                    subTeamParent: '외곽통합분소',
                    subTeams,
                    grouping,
                    counselorPerformance,
                    source,
                    registrations,
                    autoDetectMultiArea: false,
                    detailTeams: ['생명존중위기팀', '외곽통합분소'],
                },
            );

            const { ledgerSummary, counselingSummary, diagnostics } = configuredResult;

            const ledgerRow = team => ledgerSummary.rows.find(r => r.team === team);
            assert.equal(ledgerRow('마음건강증진팀').cumulativeRegistered, 0);
            assert.equal(ledgerRow('생명존중위기팀').registered, 1);
            assert.equal(ledgerRow('생명존중위기팀').cumulativeRegistered, 3);
            assert.equal(ledgerRow('생명존중위기팀').cumulativeDischarged, 1);
            assert.equal(ledgerRow('생명존중위기팀').activeHeadcount, 3);

            assert.equal(ledgerRow('외곽통합분소').cumulativeRegistered, 3);
            assert.equal(ledgerRow('외곽통합분소').cumulativeDischarged, 1);
            assert.equal(ledgerRow('외곽통합분소').activeHeadcount, 3);

            const counselingRow = team => counselingSummary.rows.find(r => r.team === team);
            assert.equal(counselingRow('마음건강증진팀').total, 2);
            assert.equal(counselingRow('마음건강증진팀').individual, 1);
            assert.equal(counselingRow('마음건강증진팀').resource, 1);
            assert.equal(counselingRow('생명존중위기팀').total, 4);
            assert.equal(counselingRow('외곽통합분소').total, 4);
            assert.equal(counselingRow(UNASSIGNED_TEAM).total, 1);

            assert.deepEqual(ledgerSummary.areaTables.map(t => [t.team, t.detailKind || 'area']), [
                ['생명존중위기팀', 'suicide_age'],
                ['외곽통합분소', 'area'],
            ]);
            assert.deepEqual(counselingSummary.areaTables.map(t => [t.team, t.detailKind || 'area']), [
                ['생명존중위기팀', 'suicide_age'],
                ['외곽통합분소', 'area'],
            ]);

            const suicideLedgerDetail = ledgerSummary.areaTables[0];
            assert.deepEqual(suicideLedgerDetail.rows.map(r => r.team), [...SUICIDE_DETAIL_BANDS]);
            assert.equal(suicideLedgerDetail.rows.find(r => r.team === '성인 자살고위험').cumulativeRegistered, 1);
            assert.equal(suicideLedgerDetail.rows.find(r => r.team === '청년 자살고위험').cumulativeRegistered, 1);
            assert.equal(suicideLedgerDetail.rows.find(r => r.team === '청년 자살고위험').cumulativeDischarged, 1);
            assert.equal(suicideLedgerDetail.rows.find(r => r.team === '아동/청소년 자살고위험').cumulativeRegistered, 1);
            assert.equal(suicideLedgerDetail.rows.find(r => r.team === '미분류').cumulativeRegistered, 0);
            assert.deepEqual(suicideLedgerDetail.total, {
                team: '합계',
                registered: ledgerRow('생명존중위기팀').registered,
                cumulativeRegistered: ledgerRow('생명존중위기팀').cumulativeRegistered,
                discharged: ledgerRow('생명존중위기팀').discharged,
                cumulativeDischarged: ledgerRow('생명존중위기팀').cumulativeDischarged,
                activeHeadcount: ledgerRow('생명존중위기팀').activeHeadcount,
            });

            const suicideCounselingDetail = counselingSummary.areaTables[0];
            assert.equal(suicideCounselingDetail.rows.find(r => r.team === '성인 자살고위험').total, 1);
            assert.equal(suicideCounselingDetail.rows.find(r => r.team === '청년 자살고위험').total, 1);
            assert.equal(suicideCounselingDetail.rows.find(r => r.team === '아동/청소년 자살고위험').total, 1);
            assert.equal(suicideCounselingDetail.rows.find(r => r.team === '미분류').total, 1);
            assert.equal(suicideCounselingDetail.total.total, counselingRow('생명존중위기팀').total);

            const branchLedgerDetail = ledgerSummary.areaTables[1];
            assert.deepEqual(branchLedgerDetail.rows.map(r => r.team), [...CASE_AREAS]);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '아동/청소년').cumulativeRegistered, 1);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '아동/청소년').activeHeadcount, 1);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '자살').cumulativeRegistered, 1);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '자살').cumulativeDischarged, 1);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '자살').activeHeadcount, 1);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '청년').activeHeadcount, 1);
            assert.equal(branchLedgerDetail.rows.find(r => r.team === '미분류').cumulativeRegistered, 1);

            const branchCounselingDetail = counselingSummary.areaTables[1];
            assert.equal(branchCounselingDetail.rows.find(r => r.team === '아동/청소년').total, 1);
            assert.equal(branchCounselingDetail.rows.find(r => r.team === '자살').total, 1);
            assert.equal(branchCounselingDetail.rows.find(r => r.team === '청년').total, 1);
            assert.equal(branchCounselingDetail.rows.find(r => r.team === '미분류').total, 1);

            const expectedUnassignedTotal =
                (ledgerRow(UNASSIGNED_TEAM).cumulativeRegistered || 0)
                + (ledgerRow(UNASSIGNED_TEAM).cumulativeDischarged || 0)
                + (ledgerRow(UNASSIGNED_TEAM).activeHeadcount || 0)
                + counselingRow(UNASSIGNED_TEAM).total;
            assert.equal(diagnostics.totals.unassignedRecords, expectedUnassignedTotal);
            assert.deepEqual(
                diagnostics.unassignedAssignees.map(item => [item.assignee, item.total]),
                [
                    ['미등록직원A', 2],
                    ['(담당자 공란)', 1],
                    ['미등록직원B', 1],
                ],
            );

            const expectedUnclassifiedTotal =
                ledgerSummary.areaTables.reduce((sum, tbl) => {
                    const unc = tbl.rows.find(r => r.isUnclassified);
                    return sum + (unc?.cumulativeRegistered || 0) + (unc?.cumulativeDischarged || 0) + (unc?.activeHeadcount || 0);
                }, 0)
                + counselingSummary.areaTables.reduce((sum, tbl) => {
                    const unc = tbl.rows.find(r => r.isUnclassified);
                    return sum + (unc?.total || 0);
                }, 0);
            assert.equal(diagnostics.totals.unclassifiedRecords, expectedUnclassifiedTotal);
            assert.deepEqual(
                diagnostics.unclassifiedPrograms.map(item => [item.team, item.program, item.total]),
                [
                    ['생명존중위기팀', '자살예방', 1],
                    ['외곽통합분소', '(사업구분 공란)', 1],
                    ['외곽통합분소', '특수미상코드', 1],
                ],
            );

            const disabledAllDetails = mergeDepartmentAreaSummaries(
                teams,
                {
                    month: '2026-11',
                    teams,
                    users,
                    subTeamParent: '외곽통합분소',
                    subTeams,
                    grouping,
                    registrations,
                    source,
                    autoDetectMultiArea: false,
                    detailTeams: [],
                },
                {
                    month: '2026-11',
                    teams,
                    users,
                    subTeamParent: '외곽통합분소',
                    subTeams,
                    grouping,
                    counselorPerformance,
                    source,
                    registrations,
                    autoDetectMultiArea: false,
                    detailTeams: [],
                },
            );
            assert.equal(disabledAllDetails.ledgerSummary.areaTables.length, 0);
            assert.equal(disabledAllDetails.counselingSummary.areaTables.length, 0);
        } finally {
            utilGraph.cleanup();
        }
    });

    it('D. keeps legacy Settings.json backward-compatible, validates & renames caseMeetingDetailTeams on server, and hides staff diagnostic names from print portal', async () => {
        const renamed = renameSettingsFields(
            {
                subTeamParent: '외곽분소',
                caseMeetingAutoDetail: false,
                caseMeetingDetailTeams: ['생명팀', '외곽분소'],
            },
            {
                teams: [['생명팀', '생명존중위기팀'], ['외곽분소', '통합권역분소']],
                subTeams: [],
            },
        );
        assert.deepEqual(renamed.caseMeetingDetailTeams, ['생명존중위기팀', '통합권역분소']);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-settings-compat-'));
        const dataDir = path.join(tmpDir, 'data');
        const attDir = path.join(tmpDir, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const users = [
            { id: 'admin_1', username: 'admin_1', name: '김○○', password: 'AdminStrongPassword1!', role: 'admin', team: '회복지원팀', status: 'active' },
            { id: 'sui_1', username: 'sui_1', name: '박○○', password: 'StaffStrongPassword1!', role: 'user', team: '생명존중팀', status: 'active' },
        ];
        const legacySettingsWithoutNewFields = {
            setupCompleted: true,
            orgName: '별빛시정신건강복지센터',
            orgShortName: '별빛시센터',
            teams: [
                { name: '회복지원팀', code: 'HB', report: '회복' },
                { name: '생명존중팀', code: 'SM', report: '자살' },
            ],
            subTeamParent: '',
            subTeams: [],
            regions: ['별빛동'],
        };

        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Settings.json'), JSON.stringify(legacySettingsWithoutNewFields, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([]));
        fs.writeFileSync(path.join(dataDir, 'UnregisteredCandidates.json'), JSON.stringify([]));
        fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify([]));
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

        let savedSettingsFromServer = null;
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
            const csrfCookie = setCookies.map(c => c.split(';')[0]).find(c => c.startsWith('imhc_csrf='));
            const csrfToken = csrfCookie ? decodeURIComponent(csrfCookie.split('=')[1]) : '';

            const getLegacyRes = await fetch(`${baseUrl}/api/settings`, { headers: { Cookie: adminCookie } });
            assert.equal(getLegacyRes.status, 200);

            const badPut = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: adminCookie,
                    Origin: baseUrl,
                    'x-csrf-token': csrfToken,
                },
                body: JSON.stringify({ ...legacySettingsWithoutNewFields, caseMeetingAutoDetail: 'invalid' }),
            });
            assert.equal(badPut.status, 400);

            const goodPut = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: adminCookie,
                    Origin: baseUrl,
                    'x-csrf-token': csrfToken,
                },
                body: JSON.stringify({
                    ...legacySettingsWithoutNewFields,
                    caseMeetingAutoDetail: false,
                    caseMeetingDetailTeams: ['생명존중팀'],
                }),
            });
            assert.equal(goodPut.status, 200);
            const putJson = await goodPut.json();
            savedSettingsFromServer = putJson.settings;
            assert.equal(savedSettingsFromServer.caseMeetingAutoDetail, false);
            assert.deepEqual(savedSettingsFromServer.caseMeetingDetailTeams, ['생명존중팀']);
        } finally {
            serverProc.kill('SIGTERM');
            await new Promise(resolve => serverProc.once('exit', resolve));
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }

        const analysisPayload = {
            registrations: [
                { assignee: '박○○', name: '가0○', gender: '여성', program: '청년정신건강', birthDate: '2002-05-10', registeredDate: '2026-04-12', diagnosis: '' },
                { assignee: '미등록담당X', name: '나0○', gender: '남성', program: '중증정신질환', birthDate: '1980-01-01', registeredDate: '2026-05-02', diagnosis: '' },
            ],
            caseMeeting: {
                contacts: {},
                contactsByAssignee: {},
                roster: [
                    { assignee: '박○○', program: '청년정신건강', birthDate: '2002-05-10', gender: '여성' },
                ],
                discharges: [],
                emergencies: [],
            },
            counselorPerformance: [
                {
                    counselorName: '박○○',
                    department: '생명존중팀',
                    allSessions: [
                        { date: '2026-03-15', type: 'phone', category: 'individual', program: '청년정신건강', age: 24 },
                        { date: '2026-11-10', type: 'visit', category: 'resource', program: '아동청소년', age: 17 },
                    ],
                },
            ],
        };

        globalThis.__auditViewTestState = { analysisPayload, users, settings: savedSettingsFromServer };
        const viewGraph = transpileGraph(
            [...CASE_MEETING_VIEW_FILES, 'services/orgConfig.ts'],
            {
                'types.mjs': 'export {};',
                'constants.mjs': 'export const TEAM_CODES = {}; export const TEAMS_CONFIG = {};',
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getAnalysisCurrent: async () => ({ data: globalThis.__auditViewTestState.analysisPayload }),
                        getUsers: async () => ({ users: globalThis.__auditViewTestState.users }),
                        getSettings: async () => globalThis.__auditViewTestState.settings,
                        getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                        saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                    };
                `,
                'utils/date.mjs': `export const todayKST = () => '2026-12-10';`,
            },
            'audit-view-dom-',
        );

        const dom = createMiniDom();
        let viewRoot = null;
        try {
            const { sanitizeOrgSettings } = await viewGraph.importModule('services/orgConfig.mjs');
            const sanitizedLegacy = sanitizeOrgSettings(legacySettingsWithoutNewFields);
            assert.equal(sanitizedLegacy.caseMeetingAutoDetail, true);
            assert.deepEqual(sanitizedLegacy.caseMeetingDetailTeams, []);

            const { default: CaseMeetingReportView } = await viewGraph.importModule('components/reports/CaseMeetingReportView.mjs');
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            viewRoot = createRoot(host);
            await act(async () => {
                viewRoot.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: [],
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
            const suicideLedgerTables = allTables.filter(t => t.getAttribute('aria-label') === '생명존중팀 세부 등록·퇴록·당반기말 현원 실적');
            const suicideCounselingTables = allTables.filter(t => t.getAttribute('aria-label') === '생명존중팀 세부 상담 실적 (개별상담+자원조정)');
            assert.equal(suicideLedgerTables.length, 2);
            assert.equal(suicideCounselingTables.length, 2);
            assert.deepEqual(extractTableMatrix(suicideCounselingTables[0]), [
                ['세부 구분', '등록자 상담 실적 (개별+자원조정)', '상담형태별 내역 (건)'],
                ['개별상담', '자원조정', '합계', '전화', '온라인', '방문', '내소', '기타'],
                ['성인 자살고위험', '0', '0', '0', '0', '0', '0', '0', '0'],
                ['청년 자살고위험', '1', '0', '1', '1', '0', '0', '0', '0'],
                ['아동/청소년 자살고위험', '0', '1', '1', '0', '0', '1', '0', '0'],
                ['미분류', '0', '0', '0', '0', '0', '0', '0', '0'],
                ['합계', '1', '1', '2', '1', '0', '1', '0', '0'],
            ]);

            const detailsEls = dom.doc.body.getElementsByTagName('details');
            assert.equal(detailsEls.length, 1);
            assert.equal(detailsEls[0].hasAttribute('open'), false);
            assert.match(detailsEls[0].textContent, /팀 미지정 1건/);
            assert.equal(detailsEls[0].textContent.includes('미등록담당X'), true);

            const printDivs = dom.doc.body.getElementsByTagName('div').filter(d => (d.getAttribute('class') || '').includes('case-meeting-report-print'));
            assert.equal(printDivs.length, 1);
            assert.equal(printDivs[0].textContent.includes('팀 미지정 · 세부 미분류 원인 진단'), false);
            assert.equal(printDivs[0].textContent.includes('미등록담당X'), false);
        } finally {
            if (viewRoot) {
                await act(async () => {
                    viewRoot.unmount();
                });
            }
            delete globalThis.__auditViewTestState;
            dom.restore();
            viewGraph.cleanup();
        }
    });
});
