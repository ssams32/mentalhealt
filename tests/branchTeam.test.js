import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inTeam } from '../server/referrals/teamFilter.js';
import { resolveCanonicalDepartmentId, setBranchTeamSource, CANONICAL_DEPARTMENTS } from '../server/permissions/canonicalDepartment.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/branchName.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-name-')), 'branchName.mjs');
fs.writeFileSync(tmpFile, outputText);
const { branchWordOf, mentionsBranch } = await import(pathToFileURL(tmpFile).href);

describe('the short word for the branch with sub-teams', () => {
    it('drops the ending that says what kind of office it is', () => {
        assert.deepEqual(['남부분소', '북부분소', '동부센터', '서부지원팀', '여주지소', '남부'].map(branchWordOf), ['남부', '북부', '동부', '서부', '여주', '남부']);
    });

    it('is empty when the centre has no such branch', () => {
        assert.equal(branchWordOf(''), '');
        assert.equal(mentionsBranch('남부 청년', ''), false);
    });

    it('finds records written with the full name or the short word only', () => {
        assert.equal(mentionsBranch('남부분소 청년', '남부분소'), true);
        assert.equal(mentionsBranch('남부센터', '남부분소'), true);
        assert.equal(mentionsBranch('북부 회복', '북부분소'), true);
        assert.equal(mentionsBranch('남부분소 회복', '북부분소'), false);
    });
});

describe('listing referrals of one team', () => {
    const referral = (team, subTeam) => ({ team, subTeam });

    it('takes in the branch records of a sub-team, under the name the centre gave the branch', () => {
        assert.equal(inTeam(referral('북부분소', '청년'), '청년', '북부분소'), true);
        assert.equal(inTeam(referral('북부분소', '회복'), '청년', '북부분소'), false);
        assert.equal(inTeam(referral('북부분소', '청년'), '북부분소', '북부분소'), true);
        assert.equal(inTeam(referral('남부분소', '청년'), '청년', '남부분소'), true);
    });

    it('keeps the other teams to themselves', () => {
        assert.equal(inTeam(referral('증진팀', ''), '증진팀', '남부분소'), true);
        assert.equal(inTeam(referral('증진팀', '청년'), '청년', '남부분소'), false);
        assert.equal(inTeam(referral('회복팀', ''), '증진팀', '남부분소'), false);
        assert.equal(inTeam(referral('남부분소', '청년'), '청년', ''), false);
    });
});

describe('the department of a team for permissions', () => {
    it('knows the branch by the name in the settings as well as by its old names', () => {
        setBranchTeamSource(() => '');
        assert.equal(resolveCanonicalDepartmentId('북부분소'), null);
        setBranchTeamSource(() => '북부분소');
        assert.equal(resolveCanonicalDepartmentId('북부분소'), CANONICAL_DEPARTMENTS.NAMBU);
        assert.equal(resolveCanonicalDepartmentId(' 북부분소 '), CANONICAL_DEPARTMENTS.NAMBU);
        assert.equal(resolveCanonicalDepartmentId('남부분소'), CANONICAL_DEPARTMENTS.NAMBU);
        assert.equal(resolveCanonicalDepartmentId('증진팀'), CANONICAL_DEPARTMENTS.PROMOTION);
        assert.equal(resolveCanonicalDepartmentId('없는팀'), null);
        setBranchTeamSource(() => '');
    });
});
