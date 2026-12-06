import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const src = fs.readFileSync(path.join(REPO_ROOT, 'utils/memberAnalysisKey.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-key-c12-'));
const tmpFile = path.join(tmpDir, 'memberAnalysisKey.mjs');
fs.writeFileSync(tmpFile, outputText);
const { firstNonEmpty, getRecordKey } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

describe('MemberAnalysisTab getRecordKey empty registrationNo fallback (C-12)', () => {
    it('skips empty strings in firstNonEmpty and generates unique fallback keys when registrationNo is ""', () => {
        assert.equal(firstNonEmpty('', '   ', null, undefined, '홍길동'), '홍길동');

        const recordsWithoutRegNo = [
            { memberName: '홍길동', registrationNo: '', mainCounselor: '김담당', _stableIndex: 0 },
            { memberName: '김테스트', registrationNo: '', mainCounselor: '박담당', _stableIndex: 1 },
            { memberName: '홍길동', registrationNo: '', mainCounselor: '김담당', _stableIndex: 2 },
        ];

        const keys = recordsWithoutRegNo.map(getRecordKey);
        assert.deepEqual(keys, [
            '홍길동::김담당::0',
            '김테스트::박담당::1',
            '홍길동::김담당::2',
        ]);
        assert.equal(new Set(keys).size, 3);
        assert.equal(keys.includes(''), false);

        const withRegNo = { memberName: '홍길동', registrationNo: '2026-0001', mainCounselor: '김담당', _stableIndex: 0 };
        assert.equal(getRecordKey(withRegNo), '2026-0001');
    });
});
