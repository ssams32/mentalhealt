import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { VoiceCallRepository, createVoiceCallRouter } from '../server/voice-calls/index.js';
import { VoiceAccessRepository, VoiceAccessAuthorizer } from '../server/voice-access/index.js';
import { VOICE_ACCESS_CAPABILITIES, ACCESS_SCOPE_TYPE, GRANT_STATUS } from '../server/voice-access/voiceAccessConstants.js';
import { AUDIO_INTAKE_SOURCE, INTAKE_VALIDATION_STATUS, CALL_CATEGORY, ASSIGNMENT_STATUS, REVIEW_STATUS } from '../server/voice-calls/voiceCallConstants.js';
import { VOICE_RECORDING_AI_ACCESS } from '../server/permissions/voiceCapabilities.js';

const FAKE_USERS = {
    admin: { id: 'u_admin', name: '가짜관리자', role: 'admin', team: '증진팀', status: 'active' },
    mgrJj: { id: 'u_mgr_jj', name: '증진팀장', role: 'manager', team: '증진팀', status: 'active', permissions: [VOICE_RECORDING_AI_ACCESS] },
    staffAssigned: { id: 'u_staff_1', name: '김상담사', role: 'user', team: '증진팀', status: 'active', permissions: [VOICE_RECORDING_AI_ACCESS] },
    staffNoGrant: { id: 'u_staff_nogrant', name: '일반직원', role: 'user', team: '증진팀', status: 'active' },
};

async function createVoiceTestHarness({ voiceSystemEnabled = true, withAuthorizer = true } = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-voice-c03-'));
    const store = {};
    const getData = (name, fallback = []) => store[name] ?? fallback;
    const persistData = async (name, data) => {
        store[name] = data;
        return true;
    };

    const voiceCallRepository = new VoiceCallRepository(getData, persistData);

    const callJjAssigned = await voiceCallRepository.create({
        intakeSource: AUDIO_INTAKE_SOURCE.BROWSER_UPLOAD,
        originalFileName: 'jj_assigned.mp3',
        callerPhoneNumber: '010-0000-1111',
        clientName: '홍길동',
        contentHash: crypto.createHash('sha256').update('jj1').digest('hex'),
        fileSize: 1024,
        mimeType: 'audio/mpeg',
        storageKey: 'secret_internal_jj1.mp3',
        validationStatus: INTAKE_VALIDATION_STATUS.VALID,
        callCategory: CALL_CATEGORY.CLINICAL,
        reviewStatus: REVIEW_STATUS.NOT_STARTED,
        assignmentStatus: ASSIGNMENT_STATUS.ASSIGNED,
        assignedDepartmentId: '증진팀',
        assignedUserId: 'u_staff_1',
    });

    const callHbOther = await voiceCallRepository.create({
        intakeSource: AUDIO_INTAKE_SOURCE.BROWSER_UPLOAD,
        originalFileName: 'hb_other.mp3',
        callerPhoneNumber: '010-0000-2222',
        clientName: '김테스트',
        contentHash: crypto.createHash('sha256').update('hb1').digest('hex'),
        fileSize: 2048,
        mimeType: 'audio/mpeg',
        storageKey: 'secret_internal_hb1.mp3',
        validationStatus: INTAKE_VALIDATION_STATUS.VALID,
        callCategory: CALL_CATEGORY.CLINICAL,
        reviewStatus: REVIEW_STATUS.NOT_STARTED,
        assignmentStatus: ASSIGNMENT_STATUS.ASSIGNED,
        assignedDepartmentId: '회복팀',
        assignedUserId: 'u_staff_hb',
    });

    let voiceAccessAuthorizer = null;
    if (withAuthorizer) {
        const grantFile = path.join(tmpDir, 'VoiceSystemAccessGrants.json');
        const historyFile = path.join(tmpDir, 'VoiceSystemAccessHistory.json');
        const now = new Date().toISOString();
        const grants = [
            {
                id: 'grant_admin001',
                userId: 'u_admin',
                status: GRANT_STATUS.ACTIVE,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.MANAGE_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                    VOICE_ACCESS_CAPABILITIES.REVIEW,
                    VOICE_ACCESS_CAPABILITIES.ASSIGN,
                    VOICE_ACCESS_CAPABILITIES.REASSIGN,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.ALL },
                grantedBy: 'u_admin',
                grantedAt: now,
                updatedAt: now,
                reason: 'test bootstrap',
            },
            {
                id: 'grant_mgrjj001',
                userId: 'u_mgr_jj',
                status: GRANT_STATUS.ACTIVE,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                    VOICE_ACCESS_CAPABILITIES.REVIEW,
                    VOICE_ACCESS_CAPABILITIES.ASSIGN,
                    VOICE_ACCESS_CAPABILITIES.REASSIGN,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.DEPARTMENT, departmentId: '증진팀' },
                grantedBy: 'u_admin',
                grantedAt: now,
                updatedAt: now,
                reason: 'test manager',
            },
            {
                id: 'grant_staff001',
                userId: 'u_staff_1',
                status: GRANT_STATUS.ACTIVE,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                    VOICE_ACCESS_CAPABILITIES.REVIEW,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.ASSIGNED_ONLY },
                grantedBy: 'u_admin',
                grantedAt: now,
                updatedAt: now,
                reason: 'test staff',
            },
        ];
        fs.writeFileSync(grantFile, JSON.stringify(grants, null, 2));
        fs.writeFileSync(historyFile, JSON.stringify([], null, 2));

        const voiceAccessRepo = new VoiceAccessRepository({ dataDir: tmpDir });
        voiceAccessAuthorizer = new VoiceAccessAuthorizer({ repository: voiceAccessRepo, mode: 'allowlist' });
    }

    let currentActor = FAKE_USERS.admin;
    const app = express();
    app.use(express.json());
    const router = createVoiceCallRouter({
        requireAuth: (req, res, next) => {
            req.auth = currentActor;
            next();
        },
        voiceCallRepository,
        privateAudioDir: path.join(tmpDir, 'private-audio'),
        getData,
        persistData,
        voiceAccessAuthorizer,
        voiceSystemEnabled,
    });
    app.use('/api/voice-calls', router);

    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/voice-calls`;

    const request = async (actorKey, method, route, body) => {
        currentActor = FAKE_USERS[actorKey];
        const res = await fetch(`${baseUrl}${route}`, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, json: await res.json() };
    };

    return {
        callJjAssigned,
        callHbOther,
        request,
        close: () => {
            server.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        },
    };
}

describe('voiceCallRouter authorization, scope isolation, and DTO projection (C-03)', () => {
    it('locks the entire router with 503 when voice system is disabled', async () => {
        const h = await createVoiceTestHarness({ voiceSystemEnabled: false });
        try {
            assert.equal((await h.request('admin', 'GET', '/stats')).status, 503);
            assert.equal((await h.request('admin', 'GET', '/')).status, 503);
            assert.equal((await h.request('admin', 'GET', `/${h.callJjAssigned.id}`)).status, 503);
        } finally {
            h.close();
        }
    });

    it('enforces grant gate, department/assignee scope isolation, role capabilities, and strips storageKey in DTOs', async () => {
        const h = await createVoiceTestHarness({ voiceSystemEnabled: true });
        try {
            assert.equal((await h.request('staffNoGrant', 'GET', '/')).status, 403);
            assert.equal((await h.request('staffNoGrant', 'GET', '/stats')).status, 403);

            const mgrList = await h.request('mgrJj', 'GET', '/');
            assert.equal(mgrList.status, 200);
            assert.equal(mgrList.json.total, 1);
            assert.equal(mgrList.json.calls[0].id, h.callJjAssigned.id);
            assert.equal('storageKey' in mgrList.json.calls[0], false);
            assert.equal('contentHash' in mgrList.json.calls[0], false);

            const mgrStats = await h.request('mgrJj', 'GET', '/stats');
            assert.equal(mgrStats.json.total, 1);

            assert.equal((await h.request('mgrJj', 'GET', `/${h.callHbOther.id}`)).status, 404);
            assert.equal((await h.request('mgrJj', 'POST', `/${h.callJjAssigned.id}/assign`, { assignedDepartmentId: '회복팀', assignedUserId: 'u_staff_hb' })).status, 403);

            const staffDetailOwn = await h.request('staffAssigned', 'GET', `/${h.callJjAssigned.id}`);
            assert.equal(staffDetailOwn.status, 200);
            assert.equal('storageKey' in staffDetailOwn.json, false);

            assert.equal((await h.request('staffAssigned', 'GET', `/${h.callHbOther.id}`)).status, 404);
            assert.equal((await h.request('staffAssigned', 'POST', `/${h.callJjAssigned.id}/assign`, { assignedUserId: 'u_staff_1' })).status, 403);
            assert.equal((await h.request('staffAssigned', 'POST', '/sync')).status, 403);

            const classified = await h.request('mgrJj', 'POST', `/${h.callJjAssigned.id}/classify`, {
                callRecordType: 'individual_counseling',
                notes: '가짜 분류 메모',
            });
            assert.equal(classified.status, 200);
            assert.equal(classified.json.call.callRecordType, 'individual_counseling');
            assert.equal('storageKey' in classified.json.call, false);
        } finally {
            h.close();
        }
    });
});
