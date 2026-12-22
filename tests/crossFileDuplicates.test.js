import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/crossFileDuplicates.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cross-file-')), 'crossFileDuplicates.mjs');
fs.writeFileSync(tmpFile, outputText);
const { createCrossFileDuplicateCheck } = await import(pathToFileURL(tmpFile).href);

const keptPerFile = (files) => {
    const isDuplicate = createCrossFileDuplicateCheck();
    return files.map((keys, fileIndex) => keys.filter(key => !isDuplicate(fileIndex, key)));
};

describe('createCrossFileDuplicateCheck', () => {
    it('counts a session once when two files with overlapping periods both hold it', () => {
        assert.deepEqual(keptPerFile([['aug', 'sep'], ['sep', 'oct']]), [['aug', 'sep'], ['oct']]);
    });

    it('keeps every row of a single file, including sessions that look identical', () => {
        assert.deepEqual(keptPerFile([['sep', 'sep', 'sep']]), [['sep', 'sep', 'sep']]);
    });

    it('counts identical sessions as many times as the file that holds the most of them', () => {
        assert.deepEqual(keptPerFile([['sep', 'sep'], ['sep', 'sep', 'sep']]), [['sep', 'sep'], ['sep']]);
        assert.deepEqual(keptPerFile([['sep', 'sep', 'sep'], ['sep']]), [['sep', 'sep', 'sep'], []]);
    });

    it('compares against every earlier file, not only the previous one', () => {
        assert.deepEqual(keptPerFile([['sep', 'sep'], ['oct'], ['sep', 'sep', 'oct']]), [['sep', 'sep'], ['oct'], []]);
    });
});
