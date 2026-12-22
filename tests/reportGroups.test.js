import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withReportGroups, reportGroupsError } from '../server/settings/reportGroups.js';

const ICHEON_SAVED_BEFORE = {
    teams: [
        { name: '증진팀', code: 'JJ' },
        { name: '회복팀', code: 'HB' },
        { name: '자살예방센터', code: 'JY' },
        { name: '아동청소년', code: 'AC' },
        { name: '남부분소', code: 'NB' },
    ],
    subTeams: ['회복', '아청', '자살', '청년'],
    subTeamParent: '남부분소',
};

describe('withReportGroups', () => {
    it('gives settings saved before report groups existed the grouping the case-meeting report always used', () => {
        const filled = withReportGroups(ICHEON_SAVED_BEFORE);
        assert.deepEqual(filled.teams.map(t => [t.name, t.report]), [
            ['증진팀', '나이'], ['회복팀', '회복'], ['자살예방센터', '자살'], ['아동청소년', ''], ['남부분소', ''],
        ]);
        assert.deepEqual(filled.subTeamReports, { 회복: '회복', 아청: '아동/청소년', 자살: '자살', 청년: '청년' });
    });

    it('keeps a group the centre chose, including none', () => {
        const filled = withReportGroups({
            ...ICHEON_SAVED_BEFORE,
            teams: [{ name: '증진팀', code: 'JJ', report: '' }, { name: '성인팀', code: 'SI', report: '회복' }],
            subTeamReports: { 회복: '', 아청: '청년' },
        });
        assert.deepEqual(filled.teams.map(t => t.report), ['', '회복']);
        assert.deepEqual(filled.subTeamReports, { 회복: '', 아청: '청년', 자살: '자살', 청년: '청년' });
    });

    it('leaves teams of other centres ungrouped until the centre chooses', () => {
        const filled = withReportGroups({ teams: [{ name: '성인팀', code: 'SI' }], subTeams: ['북부'], subTeamParent: '' });
        assert.equal(filled.teams[0].report, '');
        assert.deepEqual(filled.subTeamReports, { 북부: '' });
    });
});

describe('reportGroupsError', () => {
    it('accepts the report groups the report knows', () => {
        assert.equal(reportGroupsError({ teams: [{ name: 'A', code: 'A', report: '아동/청소년' }], subTeamReports: { 가: '나이', 나: '' } }), null);
        assert.equal(reportGroupsError({}), null);
    });

    it('rejects anything else', () => {
        assert.match(reportGroupsError({ teams: [{ name: 'A', code: 'A', report: '성인' }] }), /보고서 구분/);
        assert.match(reportGroupsError({ subTeamReports: { 가: '성인' } }), /보고서 구분/);
        assert.match(reportGroupsError({ subTeamReports: ['회복'] }), /보고서 구분/);
    });
});
