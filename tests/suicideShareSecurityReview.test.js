import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as XLSXNamespace from 'xlsx-js-style';
import { hashPassword } from '../server/auth/passwordHash.js';
import {
    MAX_SHARE_NOTES,
    createSuicideShareRouter,
    sanitizeRecordForShareResponse,
} from '../server/suicide-share/suicideShareRouter.js';
import {
    canReverseDestroyedSuicideStatus,
    maskDestroyedSuicideRecordForExport,
    validateNewSuicideSharePassword,
} from '../shared/suicideAccess.js';
import {
    getExcelCellDisplayValue,
    isCellEditable,
    parseExcelCellInputToPatch,
} from '../shared/suicideExcelDomain.js';
import {
    buildSuicideExcelBuffer,
    buildSuicideSelectedColumnsExcelBuffer,
} from '../shared/suicideExcelWorkbook.js';

const XLSX = XLSXNamespace.default || XLSXNamespace;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close((err) => (err ? reject(err) : resolve(port)));
        });
        srv.on('error', reject);
    });
}

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Server on port ${port} did not start within ${timeoutMs}ms`);
}

async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (child.exitCode === null) {
        child.kill('SIGKILL');
    }
}

async function loginCookie(baseUrl, username, password) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    const cookie = setCookie.split(';')[0];
    assert.ok(cookie);
    return cookie;
}

async function buildUiSecurityBundle(mockAdminState = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-share-sec-ui-'));
    const reactUrl = import.meta.resolve('react');
    const lucideUrl = import.meta.resolve('lucide-react');
    const lodashUrl = import.meta.resolve('lodash');

    fs.mkdirSync(path.join(tmpDir, 'shared'), { recursive: true });
    const xlsxStyleUrl = import.meta.resolve('xlsx-js-style');
    const fflateUrl = import.meta.resolve('fflate');
    for (const sharedFile of fs.readdirSync(path.join(repoRoot, 'shared'))) {
        if (sharedFile.endsWith('.js')) {
            const rawShared = fs
                .readFileSync(path.join(repoRoot, 'shared', sharedFile), 'utf8')
                .replace(/from\s+['"](\.[^'"]+)\.js['"]/g, "from '$1.mjs'")
                .replace(/from\s+['"]xlsx-js-style['"]/g, `from '${xlsxStyleUrl}'`)
                .replace(/from\s+['"]fflate['"]/g, `from '${fflateUrl}'`);
            fs.writeFileSync(
                path.join(tmpDir, 'shared', sharedFile.replace(/\.js$/, '.mjs')),
                rawShared,
            );
        }
    }

    const stubs = {
        'services/orgConfig.mjs': `
            export const getRegions = () => ['창전동', '중리동'];
            export const getTeams = () => ['증진팀', '자살예방팀'];
            export const getOrgConfig = () => ({ suicideAccessScope: 'suicide_team', anonymizeDestroyedSuicide: true });
        `,
        'services/apiClient.mjs': `
            export const apiClient = {
                isAvailable: () => true,
                getSuicideShareAdmin: async () => (${JSON.stringify({
                    success: true,
                    enabled: true,
                    hasPassword: true,
                    token: 'existing_tok_12345678901234567890',
                    expiresAt: '2026-12-25T03:00:00.000Z',
                    isExpired: false,
                    updatedAt: '2026-12-18T00:00:00.000Z',
                    ...mockAdminState,
                })}),
                updateSuicideShareAdmin: async (payload) => ({
                    success: true,
                    enabled: Boolean(payload.enabled),
                    hasPassword: true,
                    token: 'existing_tok_12345678901234567890',
                    expiresAt: '2026-12-25T03:00:00.000Z',
                    isExpired: false,
                    updatedAt: '2026-12-18T01:00:00.000Z',
                }),
            };
        `,
        'utils/safeLocalStorage.mjs': `
            const mem = new Map([['imhc_sa_excel_memo_panel_open', '1']]);
            export const safeLocalStorage = {
                getItem: (k) => (mem.has(k) ? mem.get(k) : null),
                setItem: (k, v) => { mem.set(k, String(v)); },
                removeItem: (k) => { mem.delete(k); },
            };
            export const safeSessionStorage = safeLocalStorage;
        `,
        'components/common/document-modal/DocumentAttachmentModal.mjs': `
            export default function DocumentAttachmentModal() { return null; }
        `,
    };
    for (const [relStub, code] of Object.entries(stubs)) {
        const stubPath = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(stubPath), { recursive: true });
        fs.writeFileSync(stubPath, code);
    }

    const compileTs = (relPath) => {
        const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React,
            },
        });
        const rewritten = outputText
            .replace(/from\s+['"]react['"]/g, `from '${reactUrl}'`)
            .replace(/from\s+['"]lucide-react['"]/g, `from '${lucideUrl}'`)
            .replace(/from\s+['"]lodash['"]/g, `from '${lodashUrl}'`)
            .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, spec) =>
                `from '${spec.endsWith('.mjs') ? spec : `${spec}.mjs`}'`,
            );
        const outFile = path.join(tmpDir, relPath.replace(/\.(tsx|ts)$/, '.mjs'));
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, rewritten);
        return outFile;
    };

    compileTs('types.ts');
    compileTs('constants.ts');
    compileTs('utils/date.ts');
    compileTs('utils/clientIdentity.ts');
    compileTs('utils/suicideAttempterNoteDraft.ts');
    const modalPath = compileTs('components/suicideAttempters/SuicideAttempterFormModal.tsx');
    const tablePath = compileTs('components/suicideAttempters/SuicideAttempterTable.tsx');
    const gridPath = compileTs('components/suicideAttempters/SuicideExcelGrid.tsx');
    const shareModalPath = compileTs('components/suicideAttempters/SuicideShareModal.tsx');

    const [modalMod, tableMod, gridMod, shareModalMod] = await Promise.all([
        import(pathToFileURL(modalPath).href),
        import(pathToFileURL(tablePath).href),
        import(pathToFileURL(gridPath).href),
        import(pathToFileURL(shareModalPath).href),
    ]);

    return {
        SuicideAttempterFormModal: modalMod.default,
        SuicideAttempterTable: tableMod.default,
        SuicideExcelGrid: gridMod.default,
        SuicideShareModal: shareModalMod.default,
        INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE: shareModalMod.INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE,
        buildSuicideShareAdminSaveAction: shareModalMod.buildSuicideShareAdminSaveAction,
        formatSuicideShareKeepExpiryLabel: shareModalMod.formatSuicideShareKeepExpiryLabel,
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

describe('Review #01 #02 #03 — Teams Share Link Security & Destroyed Record Masking Regression', () => {
    it('#01 masks remarks & requesterInfo across export/grid/excel/card/modal, defaults Excel builders to anonymizeDestroyed=true, and blocks non-admin processingStatus reversal', async () => {
        const destroyed = {
            uid: 'SA-DESTROYED-1',
            sn: '2026-D01',
            requestAgency: '경찰',
            requesterInfo: '김○○ 모친 010-0000-0000',
            privacyAcquisitionDate: '2026-05-10',
            receiptDate: '2026-05-10',
            pic: '26-50001',
            name: '김○○',
            gender: '남성',
            birthDate: '1990-05-15',
            age: 36,
            infoTarget: '자살시도자',
            processingStatus: '개인정보파기',
            disposalReason: '서비스거부',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '창전동',
            assignee: '박○○',
            phoneNumber: '010-0000-0000',
            remarks: '비고란민감연락처-010-0000-0000',
            notes: [{ id: 'n-secret', content: '파기대상 심층상담 원문 기록', author: '박○○', createdAt: '2026-05-10' }],
            version: 1,
        };

        const maskedExport = maskDestroyedSuicideRecordForExport(destroyed, true);
        assert.equal(maskedExport.name, '');
        assert.equal(maskedExport.requesterInfo, '');
        assert.equal(maskedExport.remarks, '');
        assert.deepEqual(maskedExport.notes, []);

        const shareSanitized = sanitizeRecordForShareResponse(destroyed, true);
        assert.equal(shareSanitized.name, '');
        assert.equal(shareSanitized.requesterInfo, '');
        assert.equal(shareSanitized.remarks, '');
        assert.deepEqual(shareSanitized.notes, []);

        assert.equal(getExcelCellDisplayValue(destroyed, 'requesterInfo', 0, true, '2026-12-18'), '');
        assert.equal(getExcelCellDisplayValue(destroyed, 'remarks', 0, true, '2026-12-18'), '');
        assert.equal(isCellEditable(destroyed, 'processingStatus', true), false);
        assert.equal(isCellEditable(destroyed, 'processingStatus', false), false);
        assert.equal(isCellEditable(destroyed, 'processingStatus', true, { isAdmin: true }), true);
        assert.equal(isCellEditable(destroyed, 'requesterInfo', true, { isAdmin: true }), false);
        assert.equal(isCellEditable(destroyed, 'remarks', true, { isAdmin: true }), false);
        assert.equal(parseExcelCellInputToPatch(destroyed, 'processingStatus', '처리중', { anonymizeDestroyed: true }), null);
        assert.deepEqual(
            parseExcelCellInputToPatch(destroyed, 'processingStatus', '처리중', {
                anonymizeDestroyed: true,
                isAdmin: true,
            }),
            { processingStatus: '처리중', disposalReason: '' },
        );

        assert.equal(canReverseDestroyedSuicideStatus(destroyed, '처리중', { isAdmin: false }), false);
        assert.equal(canReverseDestroyedSuicideStatus(destroyed, '개인정보파기', { isAdmin: false }), true);
        assert.equal(canReverseDestroyedSuicideStatus(destroyed, '처리중', { isAdmin: true }), true);

        const defaultOfficialBuf = buildSuicideExcelBuffer({
            records: [destroyed],
            year: '2026',
            includeNotes: true,
            includeRequesterInfo: true,
            referenceDate: '2026-12-18',
        });
        const officialWb = XLSX.read(defaultOfficialBuf, { type: 'array' });
        const officialWs = officialWb.Sheets['2026년 경찰, 소방 의뢰자'];
        const officialJson = JSON.stringify(officialWs);
        assert.equal(officialJson.includes('김○○'), false);
        assert.equal(officialJson.includes('010-0000-0000'), false);
        assert.equal(officialJson.includes('비고란민감연락처'), false);
        assert.equal(officialJson.includes('파기대상 심층상담 원문 기록'), false);

        const defaultSelectedBuf = buildSuicideSelectedColumnsExcelBuffer({
            records: [destroyed],
            year: '2026',
            hiddenColumns: [],
            includeNotes: true,
            referenceDate: '2026-12-18',
        });
        const selectedWb = XLSX.read(defaultSelectedBuf, { type: 'array' });
        const selectedWs = selectedWb.Sheets['2026년 자살시도자 선택열'];
        const selectedJson = JSON.stringify(selectedWs);
        assert.equal(selectedJson.includes('김○○'), false);
        assert.equal(selectedJson.includes('010-0000-0000'), false);
        assert.equal(selectedJson.includes('비고란민감연락처'), false);
        assert.equal(selectedJson.includes('파기대상 심층상담 원문 기록'), false);

        const ui = await buildUiSecurityBundle();
        try {
            const staffUser = { id: 'u1', name: '박○○', team: '자살예방팀', role: 'user', status: 'active' };
            const adminUser = { id: 'a1', name: '이○○', team: '증진팀', role: 'admin', status: 'active' };

            const cardHtml = renderToStaticMarkup(
                React.createElement(ui.SuicideAttempterTable, {
                    data: [destroyed],
                    onEdit: () => {},
                    onOpenNotes: () => {},
                    selectedIds: new Set(),
                    onToggleSelect: () => {},
                    onToggleSelectAll: () => {},
                    onOpenAttachments: () => {},
                    currentUser: staffUser,
                    users: [staffUser, adminUser],
                    anonymizeDestroyed: true,
                    hiddenColumns: [],
                }),
            );
            assert.doesNotMatch(cardHtml, /김○○/);
            assert.doesNotMatch(cardHtml, /010-0000-0000/);
            assert.doesNotMatch(cardHtml, /비고란민감연락처/);
            assert.match(cardHtml, /개인정보파기 상태 해제는 관리자만 수행할 수 있습니다/);

            const staffModalHtml = renderToStaticMarkup(
                React.createElement(ui.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: destroyed,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [destroyed],
                    currentUser: staffUser,
                    showToast: () => {},
                    users: [staffUser, adminUser],
                    anonymizeDestroyed: true,
                }),
            );
            assert.doesNotMatch(staffModalHtml, /010-0000-0000/);
            assert.doesNotMatch(staffModalHtml, /비고란민감연락처/);
            assert.match(staffModalHtml, /data-testid="destroyed-requester-masked"/);
            assert.match(staffModalHtml, /data-testid="destroyed-remarks-masked"/);
            assert.match(staffModalHtml, /<select[^>]*name="processingStatus"[^>]*disabled=""/);

            const adminModalHtml = renderToStaticMarkup(
                React.createElement(ui.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: destroyed,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [destroyed],
                    currentUser: adminUser,
                    showToast: () => {},
                    users: [staffUser, adminUser],
                    anonymizeDestroyed: true,
                }),
            );
            assert.doesNotMatch(adminModalHtml, /<select[^>]*name="processingStatus"[^>]*disabled=""/);
        } finally {
            ui.cleanup();
        }
    });

    it('#02 enforces append-only note immutability, preserves 201st+ notes without silent truncation, rejects over-cap payloads, and serializes concurrent share PATCHes with mandatory version', async () => {
        const initialNotes = Array.from({ length: 200 }, (_, i) => ({
            id: `n-${i + 1}`,
            content: `공식 상담 기록 ${i + 1}`,
            author: '박○○',
            createdAt: '2026-06-01 오전 10:00:00',
        }));

        const store = {
            SuicideShareLink: {
                enabled: true,
                token: 'share_tok_notes_concurrency_123456789',
                passwordHash: hashPassword('StrongPass#2026'),
                generation: 1,
                expiresAt: null,
            },
            Users: [{ id: 'u1', name: '박○○', team: '자살예방팀', role: 'user', status: 'active' }],
            SuicideAttempters: [
                {
                    uid: 'SA-NOTES-200',
                    sn: '2026-200',
                    requestAgency: '경찰',
                    receiptDate: '2026-06-01',
                    privacyAcquisitionDate: '2026-06-01',
                    name: '이○○',
                    gender: '여성',
                    birthDate: '1992-04-10',
                    age: 34,
                    infoTarget: '자살시도자',
                    processingStatus: '서비스동의',
                    registrationStatus: '등록',
                    region: '창전동',
                    assignee: '박○○',
                    notes: initialNotes,
                    version: 1,
                },
                {
                    uid: 'SA-ROW-B',
                    sn: '2026-201',
                    requestAgency: '소방',
                    receiptDate: '2026-06-02',
                    privacyAcquisitionDate: '2026-06-02',
                    name: '김○○',
                    gender: '남성',
                    birthDate: '1988-08-08',
                    age: 38,
                    infoTarget: '자살시도자',
                    processingStatus: '처리중',
                    registrationStatus: '미등록',
                    region: '중리동',
                    assignee: '박○○',
                    notes: [],
                    version: 1,
                },
            ],
        };

        let lockQueue = Promise.resolve();
        const suicideRegistrationLock = (_req, res, next) => {
            const prev = lockQueue;
            let release;
            lockQueue = new Promise((resolve) => {
                release = resolve;
            });
            prev.then(() => {
                res.once('finish', release);
                res.once('close', release);
                next();
            });
        };

        const app = express();
        app.use(express.json({ limit: '5mb' }));
        app.use(
            '/api/suicide-share',
            createSuicideShareRouter({
                getData: (key, fallback) => (store[key] !== undefined ? store[key] : fallback),
                persistData: async (key, val) => {
                    await new Promise((r) => setTimeout(r, 25));
                    store[key] = JSON.parse(JSON.stringify(val));
                },
                getOrgSettings: () => ({
                    orgName: '가짜센터',
                    suicideAccessScope: 'suicide_team',
                    anonymizeDestroyedSuicide: true,
                    regions: ['창전동', '중리동'],
                }),
                requireAuth: (_req, _res, next) => next(),
                suicideRegistrationLock,
            }),
        );

        const port = await getFreePort();
        const server = await new Promise((resolve) => {
            const s = app.listen(port, '127.0.0.1', () => resolve(s));
        });
        const baseUrl = `http://127.0.0.1:${port}/api/suicide-share`;
        const token = store.SuicideShareLink.token;

        try {
            const verifyRes = await fetch(`${baseUrl}/public/${token}/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'StrongPass#2026' }),
            });
            assert.equal(verifyRes.status, 200);
            const { shareSessionToken } = await verifyRes.json();
            const headers = {
                'Content-Type': 'application/json',
                'x-suicide-share-session': shareSessionToken,
            };

            const missingVersionRes = await fetch(`${baseUrl}/public/${token}/records/SA-NOTES-200`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({ region: '중리동' }),
            });
            assert.equal(missingVersionRes.status, 400);
            assert.equal((await missingVersionRes.json()).code, 'VERSION_REQUIRED');

            for (const mutatedField of [
                { content: '위조된상담기록' },
                { author: '외부변조자○○' },
                { id: 'forged-id-1' },
                { createdAt: '2099-01-01' },
            ]) {
                const tamperedNotes = initialNotes.map((n, idx) => (idx === 0 ? { ...n, ...mutatedField } : n));
                tamperedNotes.push({
                    id: 'n-201',
                    content: '201번째 신규 상담 메모',
                    author: '팀즈 공유 링크',
                    createdAt: '2026-12-18',
                });
                const tamperRes = await fetch(`${baseUrl}/public/${token}/records/SA-NOTES-200`, {
                    method: 'PATCH',
                    headers,
                    body: JSON.stringify({ notes: tamperedNotes, version: 1 }),
                });
                assert.equal(tamperRes.status, 403);
                assert.equal((await tamperRes.json()).code, 'SHARE_NOTE_IMMUTABLE');
            }
            assert.equal(store.SuicideAttempters[0].notes[0].content, '공식 상담 기록 1');
            assert.equal(store.SuicideAttempters[0].notes.length, 200);

            const deleteAttemptRes = await fetch(`${baseUrl}/public/${token}/records/SA-NOTES-200`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({ notes: initialNotes.slice(0, 199), version: 1 }),
            });
            assert.equal(deleteAttemptRes.status, 403);
            assert.equal((await deleteAttemptRes.json()).code, 'SHARE_NOTE_DELETE_FORBIDDEN');

            const validAppendNotes = [
                ...initialNotes,
                {
                    id: 'n-201',
                    content: '201번째 정상 추가 상담 메모',
                    author: '팀즈 공유 링크',
                    createdAt: '2026-12-18 오후 1:00:00',
                },
            ];
            const append201Res = await fetch(`${baseUrl}/public/${token}/records/SA-NOTES-200`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({ notes: validAppendNotes, version: 1 }),
            });
            assert.equal(append201Res.status, 200);
            const append201Json = await append201Res.json();
            assert.equal(append201Json.record.notes.length, 201);
            assert.equal(append201Json.record.notes[200].content, '201번째 정상 추가 상담 메모');
            assert.equal(store.SuicideAttempters[0].notes.length, 201);

            const overLimitNotes = [
                ...store.SuicideAttempters[0].notes,
                ...Array.from({ length: MAX_SHARE_NOTES - 200 }, (_, i) => ({
                    id: `overflow-${i}`,
                    content: `초과 메모 ${i}`,
                    author: '팀즈 공유 링크',
                    createdAt: '2026-12-18',
                })),
            ];
            assert.equal(overLimitNotes.length, MAX_SHARE_NOTES + 1);
            const overLimitRes = await fetch(`${baseUrl}/public/${token}/records/SA-NOTES-200`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({ notes: overLimitNotes, version: 2 }),
            });
            assert.equal(overLimitRes.status, 400);
            assert.equal((await overLimitRes.json()).code, 'SHARE_NOTES_LIMIT_EXCEEDED');

            const [sameRowFirst, sameRowSecond] = await Promise.all([
                fetch(`${baseUrl}/public/${token}/records/SA-ROW-B`, {
                    method: 'PATCH',
                    headers,
                    body: JSON.stringify({ pic: '26-70001', version: 1 }),
                }),
                fetch(`${baseUrl}/public/${token}/records/SA-ROW-B`, {
                    method: 'PATCH',
                    headers,
                    body: JSON.stringify({ pic: '26-70002', version: 1 }),
                }),
            ]);
            const sameStatuses = [sameRowFirst.status, sameRowSecond.status].sort();
            assert.deepEqual(sameStatuses, [200, 409]);

            const [diffRowA, diffRowB] = await Promise.all([
                fetch(`${baseUrl}/public/${token}/records/SA-NOTES-200`, {
                    method: 'PATCH',
                    headers,
                    body: JSON.stringify({ pic: '26-88888', version: 2 }),
                }),
                fetch(`${baseUrl}/public/${token}/records/SA-ROW-B`, {
                    method: 'PATCH',
                    headers,
                    body: JSON.stringify({ region: '창전동', version: 2 }),
                }),
            ]);
            assert.equal(diffRowA.status, 200);
            assert.equal(diffRowB.status, 200);
            assert.equal(store.SuicideAttempters[0].pic, '26-88888');
            assert.equal(store.SuicideAttempters[1].region, '창전동');
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }

        const ui = await buildUiSecurityBundle();
        try {
            const internalGridHtml = renderToStaticMarkup(
                React.createElement(ui.SuicideExcelGrid, {
                    records: [store.SuicideAttempters[0]],
                    users: store.Users,
                    regions: ['창전동', '중리동'],
                    suicideAccessScope: 'suicide_team',
                    anonymizeDestroyed: true,
                    onPatchRecord: async (_uid, rec) => rec,
                    onCreateRecord: async (rec) => rec,
                    isShareMode: false,
                }),
            );
            assert.match(internalGridHtml, /title="메모 수정"/);

            const shareGridHtml = renderToStaticMarkup(
                React.createElement(ui.SuicideExcelGrid, {
                    records: [store.SuicideAttempters[0]],
                    users: store.Users,
                    regions: ['창전동', '중리동'],
                    suicideAccessScope: 'suicide_team',
                    anonymizeDestroyed: true,
                    onPatchRecord: async (_uid, rec) => rec,
                    onCreateRecord: async (rec) => rec,
                    isShareMode: true,
                }),
            );
            assert.match(shareGridHtml, /공식 상담 기록 1/);
            assert.doesNotMatch(shareGridHtml, /title="메모 수정"/);
        } finally {
            ui.cleanup();
        }
    });

    it('#03 locks share admin settings to role=admin, blocks whitespace/weak new passwords while keeping legacy 4-char passwords & existing tokens working, and defaults SuicideShareModal to keep existing expiry', async () => {
        assert.equal(validateNewSuicideSharePassword('    ').valid, false);
        assert.equal(validateNewSuicideSharePassword('1234').valid, false);
        assert.equal(validateNewSuicideSharePassword('   ab   ').valid, false);
        assert.equal(validateNewSuicideSharePassword('ValidShare26').valid, true);

        const ui = await buildUiSecurityBundle({
            expiresAt: '2026-12-25T03:00:00.000Z',
            isExpired: false,
        });
        try {
            assert.equal(ui.INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE, 'keep');
            assert.match(ui.formatSuicideShareKeepExpiryLabel('2026-12-25T03:00:00.000Z', false), /만료 예정/);
            assert.match(ui.formatSuicideShareKeepExpiryLabel(null, false), /직접 끌 때까지 유효/);

            const keepOnPwChange = ui.buildSuicideShareAdminSaveAction({
                nextEnabled: true,
                regenerateToken: false,
                hasPassword: true,
                passwordInput: 'NewStrongPw2026',
                expiryChoice: ui.INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE,
            });
            assert.equal(keepOnPwChange.ok, true);
            assert.equal(Object.prototype.hasOwnProperty.call(keepOnPwChange.payload, 'expiresInDays'), false);
            assert.equal(keepOnPwChange.payload.password, 'NewStrongPw2026');

            const keepOnToggleWithExistingPw = ui.buildSuicideShareAdminSaveAction({
                nextEnabled: true,
                regenerateToken: true,
                hasPassword: true,
                passwordInput: '',
                expiryChoice: ui.INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE,
            });
            assert.equal(keepOnToggleWithExistingPw.ok, true);
            assert.equal(
                Object.prototype.hasOwnProperty.call(keepOnToggleWithExistingPw.payload, 'expiresInDays'),
                false,
            );
            assert.equal(
                Object.prototype.hasOwnProperty.call(keepOnToggleWithExistingPw.payload, 'password'),
                false,
            );

            const explicitUnlimited = ui.buildSuicideShareAdminSaveAction({
                nextEnabled: true,
                regenerateToken: false,
                hasPassword: true,
                passwordInput: '',
                expiryChoice: '0',
            });
            assert.equal(explicitUnlimited.ok, true);
            assert.equal(explicitUnlimited.payload.expiresInDays, null);

            const whitespaceRejectedInModal = ui.buildSuicideShareAdminSaveAction({
                nextEnabled: true,
                regenerateToken: false,
                hasPassword: true,
                passwordInput: '    ',
                expiryChoice: ui.INITIAL_SUICIDE_SHARE_EXPIRY_CHOICE,
            });
            assert.equal(whitespaceRejectedInModal.ok, false);
        } finally {
            ui.cleanup();
        }

        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-share-sec-e2e-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const loginPw = 'StaffLogin!2026';
        const existingLegacyToken = 'legacy_existing_share_tok_20261218';
        const existingLegacyFourCharPw = '1234';
        const existingExpiryIso = '2027-06-30T00:00:00.000Z';

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify(
                [
                    {
                        id: 'u_staff',
                        username: 'u_staff',
                        name: '박○○',
                        password: hashPassword(loginPw),
                        role: 'user',
                        status: 'active',
                        team: '자살예방팀',
                    },
                    {
                        id: 'u_mgr',
                        username: 'u_mgr',
                        name: '최○○',
                        password: hashPassword(loginPw),
                        role: 'manager',
                        status: 'active',
                        team: '자살예방팀',
                    },
                    {
                        id: 'u_admin',
                        username: 'u_admin',
                        name: '이○○',
                        password: hashPassword(loginPw),
                        role: 'admin',
                        status: 'active',
                        team: '증진팀',
                    },
                ],
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify(
                {
                    orgName: '가짜센터',
                    setupCompleted: true,
                    suicideAccessScope: 'all_staff',
                    anonymizeDestroyedSuicide: true,
                },
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SuicideShareLink.json'),
            JSON.stringify(
                {
                    enabled: true,
                    token: existingLegacyToken,
                    passwordHash: hashPassword(existingLegacyFourCharPw),
                    generation: 3,
                    expiresAt: existingExpiryIso,
                    updatedAt: '2026-12-01T00:00:00.000Z',
                },
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify(
                [
                    {
                        uid: '2026-501',
                        sn: '2026-501',
                        requestAgency: '경찰',
                        requesterInfo: '김○○ 가족 010-1111-2222',
                        privacyAcquisitionDate: '2026-05-01',
                        receiptDate: '2026-05-01',
                        pic: '26-50101',
                        name: '김○○',
                        gender: '남성',
                        birthDate: '1991-01-01',
                        age: 35,
                        infoTarget: '자살시도자',
                        processingStatus: '개인정보파기',
                        disposalReason: '서비스거부',
                        registrationStatus: '미등록',
                        region: '창전동',
                        assignee: '박○○',
                        remarks: '파기전비고원문',
                        notes: [{ id: 'n501', content: '파기전상담원문', author: '박○○', createdAt: '2026-05-01' }],
                        version: 1,
                    },
                ],
                null,
                2,
            ),
        );

        const port = await getFreePort();
        const child = spawn(process.execPath, ['server.js'], {
            cwd: repoRoot,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                EXTERNAL_SCRAPER_ENABLED: 'false',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const baseUrl = `http://127.0.0.1:${port}`;

        try {
            await waitForServer(port);
            const staffCookie = await loginCookie(baseUrl, 'u_staff', loginPw);
            const mgrCookie = await loginCookie(baseUrl, 'u_mgr', loginPw);
            const adminCookie = await loginCookie(baseUrl, 'u_admin', loginPw);

            for (const nonAdminCookie of [staffCookie, mgrCookie]) {
                const getAdminRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                    headers: { Cookie: nonAdminCookie },
                });
                assert.equal(getAdminRes.status, 403);

                const putAdminRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', Cookie: nonAdminCookie },
                    body: JSON.stringify({ enabled: true, password: '    ', expiresInDays: 0 }),
                });
                assert.equal(putAdminRes.status, 403);
            }

            const existingVerifyRes = await fetch(
                `${baseUrl}/api/suicide-share/public/${existingLegacyToken}/verify`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: existingLegacyFourCharPw }),
                },
            );
            assert.equal(existingVerifyRes.status, 200);
            const { shareSessionToken: legacySession } = await existingVerifyRes.json();
            assert.ok(legacySession);

            const toggleOffKeepRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
                body: JSON.stringify({ enabled: false }),
            });
            assert.equal(toggleOffKeepRes.status, 200);
            const toggleOnKeepRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
                body: JSON.stringify({ enabled: true }),
            });
            assert.equal(toggleOnKeepRes.status, 200);
            const toggleOnKeepJson = await toggleOnKeepRes.json();
            assert.equal(toggleOnKeepJson.token, existingLegacyToken);
            assert.equal(toggleOnKeepJson.expiresAt, existingExpiryIso);

            const verifyStillWorksWith4Char = await fetch(
                `${baseUrl}/api/suicide-share/public/${existingLegacyToken}/verify`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: existingLegacyFourCharPw }),
                },
            );
            assert.equal(verifyStillWorksWith4Char.status, 200);

            for (const badNewPw of ['    ', '1234', '   ab   ']) {
                const badPwRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
                    body: JSON.stringify({ enabled: true, password: badNewPw }),
                });
                assert.equal(badPwRes.status, 400);
                assert.equal((await badPwRes.json()).code, 'INVALID_SHARE_PASSWORD');
            }

            const staffReverseInternal = await fetch(`${baseUrl}/api/suicideattempters/2026-501`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
                body: JSON.stringify({ processingStatus: '처리중', version: 1 }),
            });
            assert.equal(staffReverseInternal.status, 403);

            const mgrReverseInternal = await fetch(`${baseUrl}/api/suicideattempters/2026-501`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: mgrCookie },
                body: JSON.stringify({ processingStatus: '처리중', version: 1 }),
            });
            assert.equal(mgrReverseInternal.status, 403);

            const adminReverseInternal = await fetch(`${baseUrl}/api/suicideattempters/2026-501`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
                body: JSON.stringify({ processingStatus: '처리중', version: 1 }),
            });
            assert.equal(adminReverseInternal.status, 200);
            const adminReverseJson = await adminReverseInternal.json();
            assert.equal(adminReverseJson.record.processingStatus, '처리중');
            assert.equal(adminReverseJson.record.name, '김○○');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
