import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/assetAuditText.ts'), 'utf8').replace("from './inventoryReport'", "from './inventoryReport.mjs'");
const reportSrc = fs.readFileSync(path.join(__dirname, '../utils/inventoryReport.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-audit-text-'));
const tmpFile = path.join(tmpDir, 'assetAuditText.mjs');
fs.writeFileSync(tmpFile, outputText);
fs.writeFileSync(path.join(tmpDir, 'inventoryReport.mjs'), ts.transpileModule(reportSrc, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText);
const { auditText, AUDIT_GROUPS, auditGroupOf } = await import(pathToFileURL(tmpFile).href);

const text = (action, detail) => auditText({ action, detail });
const HANGUL_ONLY = /^[^A-Za-z{}"_]*$/;

describe('reading the change log in plain Korean', () => {
    it('says what was done', () => {
        assert.equal(text('ASSET_CREATED', { assetNumber: 'PC-2026-001' }).what, '비품 등록');
        assert.equal(text('INVENTORY_PLACE_CHECKED', {}).what, '보관함 한 번에 확인');
        assert.equal(text('IMPORT_ROLLED_BACK', {}).what, '엑셀 등록 되돌리기');
    });

    it('describes the details without codes or ids', () => {
        assert.equal(text('ASSET_CREATED', { assetNumber: 'PC-2026-001' }).detail, '자산번호 PC-2026-001');
        assert.equal(text('IMPORT_COMMITTED', { filename: '비품대장.xlsx', importMode: 'INSERT_ONLY', insertedCount: 5, updatedCount: 0, skippedErrorCount: 1, qrIssuedCount: 5 }).detail, '파일 비품대장.xlsx · 새로 등록 5개 · 고침 0개 · 건너뜀 1개 · QR 5개');
        assert.equal(text('INVENTORY_CHECK_SUBMITTED', { planId: 'p', assetId: 'a', resultStatus: 'LOST_SUSPECTED', isLocationMatched: true, autoApproved: false }).detail, '결과: 못 찾음');
        assert.equal(text('INVENTORY_PLACE_CHECKED', { furnitureId: 'f', confirmedCount: 4, missingCount: 1 }).detail, '확인 4개 · 못 찾음 1개');
        assert.equal(text('INVENTORY_SETTINGS_CHANGED', { allStaffCanSubmit: true }).detail, '모든 직원 참여: 켬');
        assert.equal(text('ASSET_CUSTODIANS_SET', { assetCount: 2, fields: ['custodianName'] }).detail, '비품 2개');
        assert.equal(text('INVENTORY_PLAN_COMPLETED', {}).detail, '');
    });

    it('never shows English codes, even for an entry it does not know', () => {
        const samples = [text('INVENTORY_CHECK_REVIEWED', { decision: 'APPROVE', followUpAction: 'UPDATE_OFFICIAL_LOCATION', locationUpdated: true }), text('FLOOR_PLAN_PUBLISHED', { versionId: 'v', versionNumber: 3, objectCount: 9 }), text('SOMETHING_NEW', { strangeKey: 'x' }), text('QR_ISSUED', null)];
        for (const sample of samples) {
            assert.match(sample.what.replace(/QR/g, ''), HANGUL_ONLY, sample.what);
            assert.match(sample.detail.replace(/QR/g, ''), HANGUL_ONLY, sample.detail);
        }
        assert.equal(text('SOMETHING_NEW', {}).what, '기타 변경');
        assert.equal(text('INVENTORY_CHECK_REVIEWED', { decision: 'APPROVE', followUpAction: 'UPDATE_OFFICIAL_LOCATION' }).detail, '승인 · 찾은 곳으로 등록 위치 변경');
    });

    it('sorts every kind of entry into one group for filtering', () => {
        assert.deepEqual(AUDIT_GROUPS.map(g => g.label), ['비품', '사무실·분류·배치', 'QR 라벨', '재물조사', '엑셀', '권한·설정']);
        assert.equal(auditGroupOf('ASSET_UPDATED'), 'asset');
        assert.equal(auditGroupOf('PLACE_QR_REISSUED'), 'qr');
        assert.equal(auditGroupOf('INVENTORY_SETTINGS_CHANGED'), 'access');
        assert.equal(auditGroupOf('DATA_EXPORTED'), 'excel');
        assert.equal(auditGroupOf('SOMETHING_NEW'), null);
    });
});
