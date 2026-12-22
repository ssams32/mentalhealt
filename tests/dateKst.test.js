import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/date.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'date-kst-')), 'date.mjs');
fs.writeFileSync(tmpFile, outputText);
const { toKSTMinuteString, toKSTDateString } = await import(pathToFileURL(tmpFile).href);

describe('showing a moment in Korean time', () => {
    it('writes the date and the minute, 24-hour, whatever the time zone of the computer', () => {
        assert.equal(toKSTMinuteString(new Date('2026-12-02T06:54:29Z')), '2026-12-02 15:54');
        assert.equal(toKSTMinuteString(new Date('2026-12-31T15:05:00Z')), '2027-01-01 00:05');
        assert.equal(toKSTDateString(new Date('2026-12-31T15:05:00Z')), '2027-01-01');
    });
});
