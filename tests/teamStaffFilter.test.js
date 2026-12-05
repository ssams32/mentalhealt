import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function loadTsModule(relPath) {
    const src = fs.readFileSync(path.join(__dirname, relPath), 'utf8');
    const { outputText } = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-staff-'));
    const tmpFile = path.join(tmpDir, `${path.basename(relPath, '.ts')}.mjs`);
    fs.writeFileSync(tmpFile, outputText);
    const mod = await import(pathToFileURL(tmpFile).href);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return mod;
}

const { filterStaffByTeam, resolveAssigneeForTeam } = await loadTsModule('../utils/teamStaffFilter.ts');

describe('teamStaffFilter', () => {
    const staff = [
        { name: '김아동', team: '아동청소년팀' },
        { name: '이아동', team: '아동청소년팀' },
        { name: '박동광', team: '동광재활팀' },
        { name: '최기타', team: '기타' },
    ];

    it('returns only staff belonging to the selected team', () => {
        assert.deepEqual(
            filterStaffByTeam(staff, '아동청소년팀').map(s => s.name),
            ['김아동', '이아동']
        );
        assert.deepEqual(
            filterStaffByTeam(staff, '동광재활팀').map(s => s.name),
            ['박동광']
        );
    });

    it('returns all staff when no team is specified', () => {
        assert.equal(filterStaffByTeam(staff, '').length, 4);
        assert.equal(filterStaffByTeam(staff, undefined).length, 4);
    });

    it('clears assignee when switching to a team without that assignee', () => {
        assert.equal(resolveAssigneeForTeam('김아동', '동광재활팀', staff), '');
        assert.equal(resolveAssigneeForTeam('김아동', '아동청소년팀', staff), '김아동');
        assert.equal(resolveAssigneeForTeam('', '동광재활팀', staff), '');
    });
});
