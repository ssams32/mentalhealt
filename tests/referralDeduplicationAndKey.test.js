import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const src = fs.readFileSync(path.join(REPO_ROOT, 'utils/clientIdentity.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-id-c11-'));
const tmpFile = path.join(tmpDir, 'clientIdentity.mjs');
fs.writeFileSync(tmpFile, outputText);
const { getReferralKey, deduplicateReferrals } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

describe('re-referral preservation & unified getReferralKey (C-11)', () => {
    it('keeps both initial referral and re-referral of the same clientId on different dates while removing exact record duplicates', () => {
        const firstReferral = {
            referralId: 'ref_fake_1',
            refNo: 'JJ-26-001',
            clientId: 'C-SAME-001',
            name: '홍길동',
            requestDate: '2026-03-10',
            team: '증진팀',
        };
        const secondReReferral = {
            referralId: 'ref_fake_2',
            refNo: 'JJ-26-088',
            clientId: 'C-SAME-001',
            name: '홍길동',
            requestDate: '2026-09-22',
            team: '증진팀',
        };
        const accidentalDuplicateOfFirst = { ...firstReferral };

        const deduped = deduplicateReferrals([firstReferral, secondReReferral, accidentalDuplicateOfFirst]);
        assert.equal(deduped.length, 2);
        assert.deepEqual(deduped.map(r => r.refNo), ['JJ-26-001', 'JJ-26-088']);
        assert.notEqual(getReferralKey(firstReferral), getReferralKey(secondReReferral));
    });

    it('falls back to refNo and then clientId_requestDate when referralId is absent', () => {
        const legacyFirst = {
            refNo: 'HB-26-010',
            clientId: 'C-SAME-002',
            name: '김테스트',
            requestDate: '2026-04-01',
        };
        const legacySecond = {
            refNo: 'HB-26-055',
            clientId: 'C-SAME-002',
            name: '김테스트',
            requestDate: '2026-10-01',
        };
        assert.equal(getReferralKey(legacyFirst), 'HB-26-010');
        assert.equal(getReferralKey(legacySecond), 'HB-26-055');
        assert.equal(deduplicateReferrals([legacyFirst, legacySecond]).length, 2);

        const unregFirst = {
            refNo: 'NO ID',
            clientId: 'C-SAME-003',
            name: '박예시',
            requestDate: '2026-05-01',
        };
        const unregSecond = {
            refNo: 'NO ID',
            clientId: 'C-SAME-003',
            name: '박예시',
            requestDate: '2026-11-01',
        };
        assert.equal(getReferralKey(unregFirst), 'C-SAME-003_2026-05-01');
        assert.equal(getReferralKey(unregSecond), 'C-SAME-003_2026-11-01');
        assert.equal(deduplicateReferrals([unregFirst, unregSecond]).length, 2);
    });

    it('uses unified deduplicateReferrals in ReferralDashboardV2, HomePage, and ReportsPage', () => {
        for (const relPath of [
            'components/referrals/ReferralDashboardV2.tsx',
            'components/home/HomePage.tsx',
            'components/reports/ReportsPage.tsx',
        ]) {
            const code = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
            assert.equal(code.includes('deduplicateReferrals'), true, `${relPath} must use deduplicateReferrals`);
            assert.equal(code.includes('r.clientId || `${r.refNo}_${r.name}_${r.requestDate}`'), false, `${relPath} must not deduplicate by bare clientId`);
        }
    });
});
