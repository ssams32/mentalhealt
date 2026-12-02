import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/assetLabels.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'asset-labels-')), 'assetLabels.mjs');
fs.writeFileSync(tmpFile, outputText);
const { LABEL_SHEETS, sheetMargins, pagesOf, qrLink, qrTokenFromSearch } = await import(pathToFileURL(tmpFile).href);

const sheet = (cells) => LABEL_SHEETS.find(s => s.columns * s.rows === cells);
const TOKEN = 'Ab3_dEf-GhIjKlMnOpQrStUv';

describe('label sheets', () => {
    it('offers the 21-, 24- and 65-cell A4 sheets and an 8-cell sheet for the full form, each fitting on the page', () => {
        assert.deepEqual(LABEL_SHEETS.map(s => [s.columns * s.rows, s.form]), [[21, false], [24, false], [65, false], [8, true]]);
        for (const s of LABEL_SHEETS) {
            assert.ok(s.columns * s.widthMm + (s.columns - 1) * s.gapXMm <= 210, s.name);
            assert.ok(s.rows * s.heightMm + (s.rows - 1) * s.gapYMm <= 297, s.name);
        }
    });

    it('centres the label block on the A4 page', () => {
        assert.deepEqual(sheetMargins(sheet(21)), { leftMm: 7.25, topMm: 15.15 });
        assert.deepEqual(sheetMargins(sheet(65)), { leftMm: 4.75, topMm: 10.7 });
    });

    it('fills one page per sheet and puts the rest on the next page', () => {
        const pages = pagesOf(Array.from({ length: 50 }, (_, i) => i), sheet(24));
        assert.deepEqual(pages.map(p => p.length), [24, 24, 2]);
        assert.equal(pages[2][1], 49);
        assert.deepEqual(pagesOf([], sheet(24)), []);
    });
});

describe('QR links', () => {
    it('point at the system address the phone will open', () => {
        assert.equal(qrLink('http://192.168.0.10:3000', TOKEN), `http://192.168.0.10:3000/?qr=${TOKEN}`);
        assert.equal(qrLink(' http://192.168.0.10:3000/ ', TOKEN), `http://192.168.0.10:3000/?qr=${TOKEN}`);
    });

    it('are read back from the opened address', () => {
        assert.equal(qrTokenFromSearch(`?qr=${TOKEN}`), TOKEN);
        assert.equal(qrTokenFromSearch(`?x=1&qr=${TOKEN}`), TOKEN);
    });

    it('ignore an address without a well-formed code', () => {
        assert.equal(qrTokenFromSearch(''), null);
        assert.equal(qrTokenFromSearch('?qr=short'), null);
        assert.equal(qrTokenFromSearch('?qr=<script>alert(1)</script>'), null);
    });
});
