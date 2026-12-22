import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { teamRenamesOf, renameTeamsIn, renameSettingsFields, renameIntakeAssignmentSettings, TEAM_NAME_FIELDS } from '../server/settings/teamRename.js';

const before = { teams: [{ name: '증진팀', code: 'JJ' }, { name: '남부분소', code: 'NB' }, { name: '회복팀', code: 'HB' }], subTeamParent: '남부분소', subTeams: ['회복', '청년'] };

describe('working out which names were changed', () => {
    it('pairs each renamed team and sub-team with its old name', () => {
        const renames = teamRenamesOf(before, {
            teams: [{ name: '정신건강증진팀', code: 'JJ', was: '증진팀' }, { name: '북부분소', code: 'NB', was: '남부분소' }, { name: '회복팀', code: 'HB', was: '회복팀' }, { name: '새팀', code: 'NW' }],
            subTeams: [{ name: '회복', was: '회복' }, { name: '청년·성인', was: '청년' }],
        });
        assert.deepEqual(renames, { teams: [['증진팀', '정신건강증진팀'], ['남부분소', '북부분소']], subTeams: [['청년', '청년·성인']] });
    });

    it('ignores an old name the settings never had, and names that only differ in spaces', () => {
        const renames = teamRenamesOf(before, { teams: [{ name: '가짜팀2', code: 'G', was: '가짜팀' }, { name: ' 증진팀 ', code: 'JJ', was: '증진팀' }], subTeams: [] });
        assert.deepEqual(renames, { teams: [], subTeams: [] });
    });

    it('refuses two teams ending up with the same name', () => {
        assert.throws(() => teamRenamesOf(before, { teams: [{ name: '회복팀', code: 'JJ', was: '증진팀' }, { name: '회복팀', code: 'HB', was: '회복팀' }], subTeams: [] }), /같은 이름/);
    });
});

describe('carrying the new names into the stored records', () => {
    const tables = () => ({
        Referrals: [{ name: 'A', team: '증진팀' }, { name: 'B', team: '남부분소', subTeam: '청년' }, { name: 'C', team: '회복팀', subTeam: '청년' }],
        Users: [{ name: '김', team: '증진팀' }, { name: '이', team: '남부분소' }],
        PendingReferrals: [{ assignedTeam: '남부분소' }],
        SurveySubmissions: [{ assignedDepartmentId: '증진팀' }],
        Asset_Assets: [{ team: '증진팀' }, { team: null }],
        Asset_InventoryPlans: [{ team: '남부분소' }],
    });
    const renames = { teams: [['증진팀', '정신건강증진팀'], ['남부분소', '북부분소']], subTeams: [['청년', '청년·성인']] };

    it('renames teams everywhere they are written, and sub-teams only on branch records', () => {
        const { changed, counts } = renameTeamsIn(tables(), renames, '북부분소');
        assert.deepEqual(changed.Referrals.map(r => [r.team, r.subTeam ?? null]), [['정신건강증진팀', null], ['북부분소', '청년·성인'], ['회복팀', '청년']]);
        assert.deepEqual(changed.Users.map(u => u.team), ['정신건강증진팀', '북부분소']);
        assert.deepEqual(changed.PendingReferrals.map(r => r.assignedTeam), ['북부분소']);
        assert.deepEqual(changed.SurveySubmissions.map(r => r.assignedDepartmentId), ['정신건강증진팀']);
        assert.deepEqual(changed.Asset_Assets.map(a => a.team), ['정신건강증진팀', null]);
        assert.deepEqual(changed.Asset_InventoryPlans.map(p => p.team), ['북부분소']);
        assert.deepEqual(counts, { Referrals: 2, Users: 2, PendingReferrals: 1, SurveySubmissions: 1, Asset_Assets: 1, Asset_InventoryPlans: 1 });
    });

    it('swaps two names without mixing them up', () => {
        const { changed } = renameTeamsIn({ Users: [{ team: 'A팀' }, { team: 'B팀' }] }, { teams: [['A팀', 'B팀'], ['B팀', 'A팀']], subTeams: [] }, '');
        assert.deepEqual(changed.Users.map(u => u.team), ['B팀', 'A팀']);
    });

    it('leaves files untouched when nothing in them changes, and the originals alone', () => {
        const original = tables();
        const { changed, counts } = renameTeamsIn(original, { teams: [['없는팀', '다른팀']], subTeams: [] }, '남부분소');
        assert.deepEqual(changed, {});
        assert.deepEqual(counts, {});
        assert.equal(original.Users[0].team, '증진팀');
    });

    it('knows every field that holds a team name', () => {
        assert.deepEqual(
            Object.keys(TEAM_NAME_FIELDS).sort(),
            [
                'Asset_Assets',
                'Asset_InventoryPlans',
                'PendingReferrals',
                'Referrals',
                'SuicideAttempters',
                'SurveySubmissions',
                'Trash',
                'UnregisteredCandidates',
                'Users',
                'VoiceCalls',
            ]
        );
    });

    it('renames Trash, UnregisteredCandidates, VoiceCalls, Settings fields, and IntakeAssignmentSettings', () => {
        const { changed } = renameTeamsIn(
            {
                Trash: [{ refNo: 'T-1', team: '남부분소', subTeam: '청년' }],
                UnregisteredCandidates: [{ refNo: 'U-1', team: '증진팀' }, { refNo: 'U-2', team: '남부분소', subTeam: '청년' }],
                VoiceCalls: [{ id: 'VC-1', owningDepartmentId: '증진팀' }],
            },
            renames,
            '북부분소'
        );
        assert.deepEqual(changed.Trash, [{ refNo: 'T-1', team: '북부분소', subTeam: '청년·성인' }]);
        assert.deepEqual(changed.UnregisteredCandidates, [
            { refNo: 'U-1', team: '정신건강증진팀' },
            { refNo: 'U-2', team: '북부분소', subTeam: '청년·성인' },
        ]);
        assert.deepEqual(changed.VoiceCalls, [{ id: 'VC-1', owningDepartmentId: '정신건강증진팀' }]);

        const settingsRes = renameSettingsFields(
            {
                subTeamParent: '남부분소',
                subTeamReports: { '청년': true, '회복': false },
                caseAnalysisExtraStaff: [{ name: '박상담', team: '증진팀' }],
            },
            renames
        );
        assert.equal(settingsRes.subTeamParent, '북부분소');
        assert.deepEqual(settingsRes.subTeamReports, { '청년·성인': true, '회복': false });
        assert.deepEqual(settingsRes.caseAnalysisExtraStaff, [{ name: '박상담', team: '정신건강증진팀' }]);

        const intakeRes = renameIntakeAssignmentSettings(
            {
                regionTeamMap: { '일산동': '증진팀', '남양동': '남부분소' },
                teamReceivers: { '증진팀': ['u1'], '남부분소': ['u2'] },
            },
            renames
        );
        assert.equal(intakeRes.changed, true);
        assert.deepEqual(intakeRes.settings.regionTeamMap, { '일산동': '정신건강증진팀', '남양동': '북부분소' });
        assert.deepEqual(intakeRes.settings.teamReceivers, { '정신건강증진팀': ['u1'], '북부분소': ['u2'] });
    });
});
