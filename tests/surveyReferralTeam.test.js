import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SurveyReferralService } from '../server/survey/surveyReferralService.js';

const SETTINGS_TEAMS = [{ name: '성인팀', code: 'SI' }, { name: '생명존중팀', code: 'SM' }];

function serviceWith(referrals, users = []) {
    const tables = { Referrals: referrals };
    const service = new SurveyReferralService({
        getData: (name, fallback) => tables[name] ?? fallback,
        persistData: async (name, rows) => { tables[name] = rows; },
        attachmentsDir: '/nonexistent',
        getUsers: () => users,
        teamCodeOf: name => SETTINGS_TEAMS.find(t => t.name === name)?.code || 'ET',
        defaultTeam: () => SETTINGS_TEAMS[0].name,
    });
    return { service, tables };
}

const convert = (service, submissionId, extra = {}) => service.createReferralFromSurvey({
    payload: { contact: { clientName: '홍길동', birthDate: '1990-01-01' }, contactOnly: true },
    internalSurveyId: 'survey-1',
    submissionId,
    existingAttachment: { id: 'a', name: '결과지' },
    ...extra,
});

describe('online survey referral team', () => {
    it('lands in the first team of the centre settings when no team is assigned', async () => {
        const { service } = serviceWith([]);
        const { referral } = await convert(service, 'sub-1');
        assert.equal(referral.team, '성인팀');
    });

    it('numbers the referral with the team code from the centre settings', async () => {
        const yy = String(new Date().getFullYear()).slice(-2);
        const { service } = serviceWith([{ refNo: `SM-${yy}-007`, team: '생명존중팀' }]);
        const { referral } = await convert(service, 'sub-2', { assignedDepartmentId: '생명존중팀' });
        assert.equal(referral.refNo, `SM-${yy}-008`);
    });
});

describe('online survey assignee update', () => {
    it('falls back to the first team of the centre settings for a referral without a team', async () => {
        const { service } = serviceWith([{ refNo: 'X-1', sourceSubmissionId: 'sub-3', team: '' }]);
        const updated = await service.updateReferralAssignee({ submissionId: 'sub-3', assignedUserId: null, assignedDepartmentId: null });
        assert.equal(updated.team, '성인팀');
    });
});
