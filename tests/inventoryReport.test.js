import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/inventoryReport.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-report-')), 'inventoryReport.mjs');
fs.writeFileSync(tmpFile, outputText);
const { inventoryReportOf, roomProgressOf } = await import(pathToFileURL(tmpFile).href);

const rooms = [{ id: 'r1', name: '1층 사무실' }, { id: 'r2', name: '상담실' }];
const target = (number, name, roomId, status, check) => ({ id: number, assetId: number, status, registeredLocation: { roomId }, asset: { name, assetNumber: number }, check });
const targets = [
    target('B-2', '의자', 'r2', 'APPROVED', { resultStatus: 'NORMAL', approvalStatus: 'APPROVED', isQrScanned: true }),
    target('A-1', '노트북', 'r1', 'ACTION_COMPLETED', { resultStatus: 'LOCATION_MISMATCH', approvalStatus: 'APPROVED', actualRoomId: 'r2', memo: '상담실 책상 위', followUpAction: 'UPDATE_OFFICIAL_LOCATION' }),
    target('A-3', '프린터', 'r1', 'SUBMITTED', { resultStatus: 'LOST_SUSPECTED', approvalStatus: 'PENDING', memo: '조사를 마칠 때까지 찾지 못함' }),
    target('A-2', '모니터', 'r1', 'SUBMITTED', { resultStatus: 'DAMAGED', approvalStatus: 'PENDING' }),
    target('C-1', '냉장고', null, 'UNCHECKED', null),
];

describe('survey progress by room', () => {
    it('counts for each room how many assets there are and how many are still to be checked, unplaced assets last', () => {
        assert.deepEqual(roomProgressOf(targets, rooms), [
            { roomId: 'r1', room: '1층 사무실', total: 3, waiting: 0 },
            { roomId: 'r2', room: '상담실', total: 1, waiting: 0 },
            { roomId: null, room: '위치 미정', total: 1, waiting: 1 },
        ]);
    });

    it('counts an asset sent back for a recheck as still to be checked, and leaves out rooms with nothing to survey', () => {
        const recheck = [target('A-1', '노트북', 'r1', 'RECHECK_REQUESTED', { resultStatus: 'DAMAGED', approvalStatus: 'RECHECK_REQUESTED' }), target('A-2', '모니터', 'r1', 'UNCHECKED', null)];
        assert.deepEqual(roomProgressOf(recheck, rooms), [{ roomId: 'r1', room: '1층 사무실', total: 2, waiting: 2 }]);
    });
});

describe('inventory survey report', () => {
    const report = inventoryReportOf(targets, rooms);

    it('counts what was confirmed, what had a problem, what was not found and what is still unchecked', () => {
        assert.deepEqual(report.summary, { total: 5, normal: 1, problem: 2, notFound: 1, unchecked: 1 });
    });

    it('lists the assets by room and number with the result in Korean', () => {
        assert.deepEqual(report.rows.map(r => [r.assetNumber, r.name, r.room, r.result]), [
            ['A-1', '노트북', '1층 사무실', '다른 곳에 있음'],
            ['A-2', '모니터', '1층 사무실', '고장·파손'],
            ['A-3', '프린터', '1층 사무실', '못 찾음'],
            ['B-2', '의자', '상담실', '정상'],
            ['C-1', '냉장고', '위치 미정', '확인 안 함'],
        ]);
    });

    it('notes where a moved asset was found, the memo, and the action taken', () => {
        assert.equal(report.rows[0].note, '지금 있는 곳: 상담실 · 상담실 책상 위');
        assert.equal(report.rows[0].action, '찾은 곳으로 등록 위치 변경');
        assert.equal(report.rows[1].action, '관리자 확인 전');
        assert.equal(report.rows[3].note, 'QR 확인');
        assert.equal(report.rows[3].action, '');
    });
});
