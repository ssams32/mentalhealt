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

const {
    filterStaffByTeam,
    resolveAssigneeForTeam,
    matchConfiguredTeam,
    formatStaffOptionLabel,
    normalizeAssignedBusinesses,
} = await loadTsModule('../utils/teamStaffFilter.ts');

describe('teamStaffFilter', () => {
    const sasangStaff = [
        { name: '김○○', team: '아동청소년팀' },
        { name: '이○○', team: '아동청소년팀' },
        { name: '박○○', team: '동광재활팀' },
        { name: '최○○', team: '기타' },
    ];

    it('returns only staff belonging to the selected team', () => {
        assert.deepEqual(
            filterStaffByTeam(sasangStaff, '아동청소년팀').map(s => s.name),
            ['김○○', '이○○']
        );
        assert.deepEqual(
            filterStaffByTeam(sasangStaff, '동광재활팀').map(s => s.name),
            ['박○○']
        );
    });

    it('returns all staff when no team is specified', () => {
        assert.equal(filterStaffByTeam(sasangStaff, '').length, 4);
        assert.equal(filterStaffByTeam(sasangStaff, undefined).length, 4);
    });

    it('clears assignee when switching to a team without that assignee', () => {
        assert.equal(resolveAssigneeForTeam('김○○', '동광재활팀', sasangStaff), '');
        assert.equal(resolveAssigneeForTeam('김○○', '아동청소년팀', sasangStaff), '김○○');
        assert.equal(resolveAssigneeForTeam('', '동광재활팀', sasangStaff), '');
    });

    describe('child and adolescent team name variants', () => {
        const configuredTeams = ['증진팀', '회복팀', '자살예방센터', '아동청소년', '남부분소'];
        const centerStaff = [
            { name: '김○○', team: '증진팀' },
            { name: '이○○', team: '회복팀' },
            { name: '박○○', team: '자살예방센터' },
            { name: '최○○', team: '아동청소년팀' },
            { name: '정○○', team: '아동·청소년' },
            { name: '윤○○', team: '아동/청소년팀' },
            { name: '강○○', team: '아청팀' },
            { name: '조○○', team: '아동청소년' },
            { name: '한○○', team: '남부분소' },
        ];

        it('includes staff across child/youth team spelling variants when 아동청소년 is selected', () => {
            assert.deepEqual(
                filterStaffByTeam(centerStaff, '아동청소년', configuredTeams).map(s => s.name),
                ['최○○', '정○○', '윤○○', '강○○', '조○○']
            );
        });

        it('matches child/youth staff when the configured team uses another child/youth variant', () => {
            for (const teamLabel of ['아동청소년팀', '아동·청소년', '아동/청소년', '아청팀', '아동청소년사업팀']) {
                assert.deepEqual(
                    filterStaffByTeam(centerStaff, teamLabel, ['증진팀', '회복팀', '자살예방센터', teamLabel]).map(s => s.name),
                    ['최○○', '정○○', '윤○○', '강○○', '조○○']
                );
            }
        });

        it('does not change strict exact matching for non-child/youth teams', () => {
            const mixedNonChildStaff = [
                { name: '김○○', team: '회복팀' },
                { name: '이○○', team: '회복지원팀' },
                { name: '박○○', team: '자살예방센터' },
                { name: '최○○', team: '자살예방팀' },
                { name: '정○○', team: '청년팀' },
                { name: '윤○○', team: '아동청소년팀' },
            ];
            assert.deepEqual(
                filterStaffByTeam(mixedNonChildStaff, '회복팀', configuredTeams).map(s => s.name),
                ['김○○']
            );
            assert.deepEqual(
                filterStaffByTeam(mixedNonChildStaff, '자살예방센터', configuredTeams).map(s => s.name),
                ['박○○']
            );
            assert.deepEqual(
                filterStaffByTeam(mixedNonChildStaff, '청년팀', ['청년팀', '아동청소년']).map(s => s.name),
                ['정○○']
            );
            assert.deepEqual(
                filterStaffByTeam(mixedNonChildStaff, '아동청소년', ['청년팀', '아동청소년']).map(s => s.name),
                ['윤○○']
            );
        });

        it('keeps separate child and youth teams distinct when a centre configures both', () => {
            const splitTeams = ['아동팀', '청소년팀', '회복팀'];
            const splitStaff = [
                { name: '김○○', team: '아동팀' },
                { name: '이○○', team: '청소년팀' },
            ];
            assert.deepEqual(
                filterStaffByTeam(splitStaff, '아동팀', splitTeams).map(s => s.name),
                ['김○○']
            );
            assert.deepEqual(
                filterStaffByTeam(splitStaff, '청소년팀', splitTeams).map(s => s.name),
                ['이○○']
            );

            const numberedStaff = [
                { name: '박○○', team: '아동청소년1팀' },
                { name: '최○○', team: '아동청소년2팀' },
            ];
            assert.deepEqual(
                filterStaffByTeam(numberedStaff, '아동청소년1팀', ['아동청소년1팀', '아동청소년2팀']).map(s => s.name),
                ['박○○']
            );
        });

        it('clears previous team assignee on team switch while keeping child/youth assignee within child/youth team', () => {
            assert.equal(resolveAssigneeForTeam('김○○', '아동청소년', centerStaff, configuredTeams), '');
            assert.equal(resolveAssigneeForTeam('최○○', '아동청소년', centerStaff, configuredTeams), '최○○');
            assert.equal(resolveAssigneeForTeam('강○○', '아동청소년', centerStaff, configuredTeams), '강○○');
            assert.equal(resolveAssigneeForTeam('최○○', '회복팀', centerStaff, configuredTeams), '');
            assert.equal(resolveAssigneeForTeam('최○○', '증진팀', centerStaff, configuredTeams), '');
        });

        it('resolves child/youth team variants against configuredTeams without altering unknown non-child teams', () => {
            assert.equal(matchConfiguredTeam('아동청소년팀', configuredTeams), '아동청소년');
            assert.equal(matchConfiguredTeam('아동·청소년', configuredTeams), '아동청소년');
            assert.equal(matchConfiguredTeam('아동/청소년', configuredTeams), '아동청소년');
            assert.equal(matchConfiguredTeam('아청팀', configuredTeams), '아동청소년');
            assert.equal(matchConfiguredTeam('증진팀', configuredTeams), '증진팀');
            assert.equal(matchConfiguredTeam('폐지된팀', configuredTeams), undefined);
            assert.equal(matchConfiguredTeam('', configuredTeams), undefined);
        });
    });

    describe('cross-team assigned businesses (담당 사업 체크)', () => {
        const configuredTeams = ['증진팀', '회복팀', '자살예방센터', '아동청소년', '남부분소'];
        const staffWithBusinessChecks = [
            { id: 'u1', name: '김○○', team: '증진팀', assignedBusinesses: ['아동청소년'] },
            { id: 'u2', name: '이○○', team: '증진팀' },
            { id: 'u3', name: '박○○', team: '회복팀', assignedBusinesses: [] },
            { id: 'u4', name: '최○○', team: '자살예방센터' },
            { id: 'u5', name: '조○○', team: '아동청소년' },
            { id: 'u6', name: '한○○', team: '남부분소', assignedBusinesses: ['아동청소년'] },
        ];

        it('includes other-team staff checked for 아동청소년 while excluding unchecked other-team staff and keeping legacy staff behavior', () => {
            assert.deepEqual(
                filterStaffByTeam(staffWithBusinessChecks, '아동청소년', configuredTeams).map(s => s.name),
                ['김○○', '조○○', '한○○']
            );
            assert.deepEqual(
                filterStaffByTeam(staffWithBusinessChecks, '증진팀', configuredTeams).map(s => s.name),
                ['김○○', '이○○']
            );
            assert.deepEqual(
                filterStaffByTeam(staffWithBusinessChecks, '회복팀', configuredTeams).map(s => s.name),
                ['박○○']
            );
            assert.deepEqual(
                filterStaffByTeam(staffWithBusinessChecks, '남부분소', configuredTeams).map(s => s.name),
                ['한○○']
            );
        });

        it('preserves child/youth spelling variant matching and split-team boundaries for assignedBusinesses', () => {
            const variantStaff = [
                { name: '김○○', team: '증진팀', assignedBusinesses: ['아동청소년팀'] },
                { name: '이○○', team: '남부분소', assignedBusinesses: ['아청팀'] },
                { name: '박○○', team: '회복팀' },
            ];
            assert.deepEqual(
                filterStaffByTeam(variantStaff, '아동청소년', configuredTeams).map(s => s.name),
                ['김○○', '이○○']
            );
            assert.deepEqual(
                filterStaffByTeam(variantStaff, '아동·청소년', ['증진팀', '아동·청소년']).map(s => s.name),
                ['김○○', '이○○']
            );

            const splitTeams = ['아동팀', '청소년팀', '증진팀'];
            const splitAssignedStaff = [
                { name: '정○○', team: '증진팀', assignedBusinesses: ['아동팀'] },
                { name: '윤○○', team: '청소년팀' },
            ];
            assert.deepEqual(
                filterStaffByTeam(splitAssignedStaff, '아동팀', splitTeams).map(s => s.name),
                ['정○○']
            );
            assert.deepEqual(
                filterStaffByTeam(splitAssignedStaff, '청소년팀', splitTeams).map(s => s.name),
                ['윤○○']
            );
        });

        it('keeps cross-team assignee when switching to a checked business and clears when switching to an unchecked business', () => {
            assert.equal(resolveAssigneeForTeam('김○○', '증진팀', staffWithBusinessChecks, configuredTeams), '김○○');
            assert.equal(resolveAssigneeForTeam('김○○', '아동청소년', staffWithBusinessChecks, configuredTeams), '김○○');
            assert.equal(resolveAssigneeForTeam('김○○', '회복팀', staffWithBusinessChecks, configuredTeams), '');
            assert.equal(resolveAssigneeForTeam('이○○', '아동청소년', staffWithBusinessChecks, configuredTeams), '');
        });

        it('formats staff option labels with belonging team and normalizes assignedBusinesses safely', () => {
            assert.equal(formatStaffOptionLabel({ name: '김○○', team: '증진팀' }), '김○○ (증진팀)');
            assert.equal(formatStaffOptionLabel({ name: '한○○', team: ' 남부분소 ' }), '한○○ (남부분소)');
            assert.equal(formatStaffOptionLabel({ name: '조○○', team: '' }), '조○○');
            assert.equal(formatStaffOptionLabel({ name: '조○○' }), '조○○');
            assert.deepEqual(normalizeAssignedBusinesses([' 아동청소년 ', '아동청소년', '', '남부분소']), [
                '아동청소년',
                '남부분소',
            ]);
            assert.deepEqual(normalizeAssignedBusinesses(undefined), []);
        });
    });
});
