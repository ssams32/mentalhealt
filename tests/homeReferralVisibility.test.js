import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/homeReferralVisibility.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'home-ref-vis-')), 'homeReferralVisibility.mjs');
fs.writeFileSync(tmpFile, outputText);
const { filterHomeWebsiteItems, resolveMailIntakeEnabled } = await import(pathToFileURL(tmpFile).href);

describe('home referral mail-intake visibility', () => {
    it('treats mail intake as enabled unless status explicitly reports enabled: false', () => {
        assert.equal(resolveMailIntakeEnabled({ enabled: true }), true);
        assert.equal(resolveMailIntakeEnabled({}), true);
        assert.equal(resolveMailIntakeEnabled(null), true);
        assert.equal(resolveMailIntakeEnabled(undefined), true);
        assert.equal(resolveMailIntakeEnabled({ enabled: false }), false);
    });

    it('hides mail-sourced referrals when disabled without mutating stored items, and restores them when re-enabled', () => {
        const items = [
            { id: 'mail_1', source: 'mail', isWebsiteReferral: true, name: '홍길동' },
            { id: 'ext_1', source: 'website', isWebsiteReferral: true, name: '김철수' },
            { id: 'ext_2', referralPath: '홈페이지', isWebsiteReferral: true, name: '이영희' },
        ];

        const whenOff = filterHomeWebsiteItems(items, false);
        assert.deepEqual(whenOff.map(item => item.id), ['ext_1', 'ext_2']);
        assert.equal(items.length, 3);

        const whenOn = filterHomeWebsiteItems(items, true);
        assert.deepEqual(whenOn.map(item => item.id), ['mail_1', 'ext_1', 'ext_2']);
    });

    it('returns an empty list when input is empty or missing', () => {
        assert.deepEqual(filterHomeWebsiteItems([], false), []);
        assert.deepEqual(filterHomeWebsiteItems(null, false), []);
        assert.deepEqual(filterHomeWebsiteItems(undefined, true), []);
    });
});
