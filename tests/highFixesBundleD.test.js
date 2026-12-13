import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';

import { createSurveyImportRouter } from '../server/survey/surveyImportRouter.js';
import { createLoginThrottle, normalizeLoginThrottleKey } from '../server/auth/loginThrottle.js';
import { SessionRepository } from '../server/auth/sessionRepository.js';
import { AuthService } from '../server/auth/authService.js';
import { createAuthRouter } from '../server/auth/authRouter.js';
import { hashPassword } from '../server/auth/passwordHash.js';
import { createAssetRouter } from '../server/assets/index.js';
import { createSoftwareRouter } from '../server/software/softwareRouter.js';
import {
    validateHomepageBaseUrl,
    resolveSafeOutboundUrl,
} from '../server/external-api/urlValidator.js';
import { validateTrackABaseUrl } from '../server/survey/surveyUrlValidator.js';
import { HomepageClient } from '../server/external-api/homepageClient.js';
import { TrackAClient } from '../server/survey/trackAClient.js';
import {
    CANONICAL_DEPARTMENTS,
    validateCanonicalDepartmentMappings,
    resolveCanonicalDepartmentId,
    setBranchTeamSource,
    setOrgSettingsSource,
} from '../server/permissions/canonicalDepartment.js';
import { authorizeResourceAccess } from '../server/permissions/resourceScope.js';

async function startExpress(app) {
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    return { origin, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe('Bundle D: H-04 survey authorization & draft/PDF protection', () => {
    it('enforces isAdmin || isAssigned on submission detail, consultation-status, soft-delete and requireAdmin on campaigns/readiness/retry-deletions', async () => {
        const submissions = [
            {
                submissionId: 'sub-assigned-a',
                internalSurveyId: 'srv-1',
                status: 'imported',
                assignmentStatus: 'assigned',
                assignedUserId: 'staffA',
                contact: { clientName: '김가짜', phone: '010-0000-0001' },
                assessment: { totalScore: 5 },
            },
        ];
        const campaigns = [];
        let actor = null;

        const surveyRepository = {
            getSurveySubmissions: () => submissions,
            getImportsLedger: () => [],
            findSubmissionById: (id) => submissions.find((s) => s.submissionId === id || s.internalSurveyId === id) || null,
            findBySubmissionId: () => null,
            getData: () => [],
            recordAuditEvent: async () => {},
            updateConsultationStatus: async ({ submissionId, consultationStatus }) => {
                const sub = submissions.find((s) => s.submissionId === submissionId);
                sub.consultationStatus = consultationStatus;
                return sub;
            },
            softDeleteSubmission: async ({ submissionId }) => {
                const sub = submissions.find((s) => s.submissionId === submissionId);
                sub.deletionStatus = 'deleted';
                return { submissionId };
            },
            getCampaigns: () => campaigns,
            createCampaign: async (c) => {
                campaigns.push(c);
                return c;
            },
            updateCampaign: async (code, updates) => ({ code, ...updates }),
        };

        const surveyImportService = {
            getStatusSummary: () => ({ isImportRunning: false }),
            retryPendingDeletions: async () => ({ retried: 0 }),
        };

        const app = express();
        app.use(express.json());
        app.use(
            '/api/surveys',
            createSurveyImportRouter({
                requireAuth: (req, res, next) => {
                    if (!actor) return res.status(401).json({ error: 'unauth' });
                    req.auth = actor;
                    return next();
                },
                surveyImportService,
                surveyRepository,
                surveyTrackAMode: 'mock',
            })
        );

        const srv = await startExpress(app);
        try {
            const staffA = { id: 'staffA', role: 'user', status: 'active', permissions: { ONLINE_SURVEY_ACCESS: true } };
            const staffB = { id: 'staffB', role: 'user', status: 'active', permissions: { ONLINE_SURVEY_ACCESS: true } };
            const admin = { id: 'admin', role: 'admin', status: 'active', permissions: {} };

            const call = async (as, method, route, body) => {
                actor = as;
                const res = await fetch(`${srv.origin}/api/surveys${route}`, {
                    method,
                    headers: { 'Content-Type': 'application/json' },
                    body: body ? JSON.stringify(body) : undefined,
                });
                return { status: res.status, json: await res.json().catch(() => null) };
            };

            assert.equal((await call(staffB, 'GET', '/submissions/sub-assigned-a')).status, 403);
            assert.equal((await call(staffA, 'GET', '/submissions/sub-assigned-a')).status, 200);
            assert.equal((await call(admin, 'GET', '/submissions/sub-assigned-a')).status, 200);

            assert.equal((await call(staffB, 'POST', '/sub-assigned-a/consultation-status', { consultationStatus: '상담진행중' })).status, 403);
            assert.equal((await call(staffA, 'POST', '/sub-assigned-a/consultation-status', { consultationStatus: '상담진행중' })).status, 200);

            assert.equal((await call(staffA, 'GET', '/readiness')).status, 403);
            assert.equal((await call(admin, 'GET', '/readiness')).status, 200);

            assert.equal((await call(staffA, 'POST', '/campaigns', { code: 'CAMP-01', companyName: '가짜기관', purpose: '테스트' })).status, 403);
            assert.equal((await call(admin, 'POST', '/campaigns', { code: 'CAMP-01', companyName: '가짜기관', purpose: '테스트' })).status, 201);

            assert.equal((await call(staffA, 'PATCH', '/campaigns/CAMP-01', { purpose: '수정' })).status, 403);
            assert.equal((await call(admin, 'PATCH', '/campaigns/CAMP-01', { purpose: '수정' })).status, 200);

            assert.equal((await call(staffA, 'POST', '/retry-deletions', {})).status, 403);
            assert.equal((await call(admin, 'POST', '/retry-deletions', {})).status, 200);

            assert.equal((await call(staffB, 'POST', '/submissions/sub-assigned-a/soft-delete', { confirmSubmissionId: 'sub-assigned-a', reason: '타인삭제시도' })).status, 403);
            assert.equal((await call(staffA, 'POST', '/submissions/sub-assigned-a/soft-delete', { confirmSubmissionId: 'sub-assigned-a', reason: '중복제출정리' })).status, 200);
        } finally {
            await srv.close();
        }
    });
});

describe('Bundle D: H-07 login throttle normalization, IP limit, bounded map & session revocation', () => {
    it('prevents @suffix bypass, enforces IP secondary lockout, and bounds map size', () => {
        let nowMs = 1_000_000;
        const throttle = createLoginThrottle(() => nowMs, {
            maxFailures: 5,
            maxIpFailures: 7,
            maxEntries: 10,
        });

        assert.equal(normalizeLoginThrottleKey('Admin@1'), 'admin');
        assert.equal(normalizeLoginThrottleKey('admin@2'), 'admin');

        for (let i = 1; i <= 5; i++) {
            const r = throttle.recordFailure(`admin@${i}`, '203.0.113.10');
            if (i < 5) assert.equal(r.locked, false);
            else assert.equal(r.locked, true);
        }

        assert.ok(throttle.lockedForMs('admin', '198.51.100.1') > 0);
        assert.ok(throttle.lockedForMs('ADMIN@999', '198.51.100.1') > 0);

        for (let i = 1; i <= 7; i++) {
            throttle.recordFailure(`distinct_user_${i}`, '203.0.113.55');
        }
        assert.ok(throttle.lockedForMs('brand_new_account', '203.0.113.55') > 0);

        for (let i = 0; i < 50; i++) {
            throttle.recordFailure(`flood_${i}`, `198.51.100.${i}`);
        }
        const sizes = throttle.size();
        assert.ok(sizes.accounts <= 10);
        assert.ok(sizes.ips <= 10);
    });

    it('blocks @suffix brute-force on POST /api/auth/login and revokes sessions by userId', async () => {
        const store = {
            Users: [
                { id: 'staff1', username: 'staff1', name: '김가짜', password: hashPassword('correct-pw'), role: 'staff', status: 'active', team: '증진팀' },
                { id: 'staff2', username: 'staff2', name: '이가짜', password: hashPassword('other-pw'), role: 'user', status: 'active', team: '증진팀' },
            ],
            AuthSessions: [],
        };
        const sessionRepo = new SessionRepository(
            (k, fb) => store[k] ?? fb,
            async (k, v) => { store[k] = v; }
        );
        const authService = new AuthService(sessionRepo, () => store.Users);

        const app = express();
        app.use(express.json());
        app.use('/api/auth', createAuthRouter(authService, (req, res, next) => next()));
        const srv = await startExpress(app);

        try {
            for (let i = 1; i <= 5; i++) {
                const r = await fetch(`${srv.origin}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: srv.origin },
                    body: JSON.stringify({ username: `staff1@bypass${i}`, password: 'wrong-pw' }),
                });
                assert.equal(r.status, 401);
            }
            const sixth = await fetch(`${srv.origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: srv.origin },
                body: JSON.stringify({ username: 'staff1@bypass6', password: 'correct-pw' }),
            });
            assert.equal(sixth.status, 429);

            const { token: token1 } = await sessionRepo.createSession('staff1');
            const { token: token2 } = await sessionRepo.createSession('staff2');
            const authed1 = await authService.authenticateSession(token1);
            assert.equal(authed1.role, 'user');

            const revokedCount = await sessionRepo.revokeSessionsByUserId('staff1');
            assert.equal(revokedCount, 1);
            assert.equal(await authService.authenticateSession(token1), null);
            assert.notEqual(await authService.authenticateSession(token2), null);
        } finally {
            await srv.close();
        }
    });
});

describe('Bundle D: H-08 inventory team scope and acquisitionCost masking', () => {
    it('hides other-team assets and masks acquisitionCost on inventory plan detail, discrepancies, and checks', async () => {
        const tables = {
            Asset_Assets: [
                { id: 'a-team1', assetNumber: 'A-001', name: '증진 노트북', team: '증진팀', acquisitionCost: 1500000, isActive: true, operationalStatus: 'IN_USE' },
                { id: 'a-team2', assetNumber: 'A-002', name: '회복 노트북', team: '회복팀', acquisitionCost: 2200000, isActive: true, operationalStatus: 'IN_USE' },
            ],
            Asset_InventoryPlans: [
                { id: 'plan-1', name: '전체 조사', team: null, status: 'IN_PROGRESS', isActive: true, createdAt: '2026-12-01T00:00:00Z' },
            ],
            Asset_InventoryTargets: [
                { id: 't-1', planId: 'plan-1', assetId: 'a-team1', status: 'SUBMITTED' },
                { id: 't-2', planId: 'plan-1', assetId: 'a-team2', status: 'SUBMITTED' },
            ],
            Asset_InventoryChecks: [
                { id: 'c-1', planId: 'plan-1', targetId: 't-1', assetId: 'a-team1', isLocationMatched: false, resultStatus: 'DAMAGED' },
                { id: 'c-2', planId: 'plan-1', targetId: 't-2', assetId: 'a-team2', isLocationMatched: false, resultStatus: 'LOST_SUSPECTED' },
            ],
        };

        let actor = { id: 'u1', name: '김가짜', role: 'user', team: '증진팀' };
        const app = express();
        app.use(express.json());
        app.use(
            '/api/assets-v2',
            createAssetRouter({
                requireAuth: (req, _res, next) => { req.auth = actor; next(); },
                requireAdmin: (req, res, next) => (actor.role === 'admin' ? (req.auth = actor, next()) : res.status(403).json({ error: 'admin' })),
                getData: (name, fb = []) => tables[name] ?? fb,
                persistData: async (name, val) => { tables[name] = val; },
                photoStore: { save: async () => {}, remove: async () => {}, pathFor: () => null },
            })
        );

        const srv = await startExpress(app);
        try {
            const getJson = async (as, route) => {
                actor = as;
                const r = await fetch(`${srv.origin}/api/assets-v2${route}`);
                return { status: r.status, body: await r.json() };
            };

            const userActor = { id: 'u1', name: '김가짜', role: 'user', team: '증진팀' };
            const managerActor = { id: 'm1', name: '박팀장', role: 'manager', team: '증진팀' };
            const adminActor = { id: 'admin', name: '관리자', role: 'admin', team: '증진팀' };

            const planRes = await getJson(userActor, '/inventory-plans/plan-1');
            assert.equal(planRes.status, 200);
            assert.deepEqual(planRes.body.data.targets.map((t) => t.assetId), ['a-team1']);
            assert.equal(planRes.body.data.targets[0].asset.acquisitionCost, null);

            const mgrPlanRes = await getJson(managerActor, '/inventory-plans/plan-1');
            assert.equal(mgrPlanRes.body.data.targets.length, 1);
            assert.equal(mgrPlanRes.body.data.targets[0].asset.acquisitionCost, 1500000);

            const adminPlanRes = await getJson(adminActor, '/inventory-plans/plan-1');
            assert.equal(adminPlanRes.body.data.targets.length, 2);

            const discRes = await getJson(userActor, '/inventory/discrepancies');
            assert.deepEqual(discRes.body.data.map((d) => d.id), ['c-1']);
            assert.equal(discRes.body.data[0].asset.acquisitionCost, null);

            const checksRes = await getJson(userActor, '/inventory-checks');
            assert.deepEqual(checksRes.body.data.map((c) => c.id), ['c-1']);
            assert.equal(checksRes.body.data[0].asset.acquisitionCost, null);

            const otherCheckRes = await getJson(userActor, '/inventory-checks/c-2');
            assert.equal(otherCheckRes.status, 403);
        } finally {
            await srv.close();
        }
    });

    it('restricts POST /api/software/pcs/self-report on existing PCs to PC owner or manager/admin', async () => {
        const swTables = {
            Software_Licenses: [{ id: 'lic-1', kind: 'OFFICE', name: 'MS Office', version: '2021', quantity: 5 }],
            Software_Pcs: [
                { id: 'pc-own', name: 'PC-OWN', userName: '김가짜', createdBy: 'u1' },
                { id: 'pc-other', name: 'PC-OTHER', userName: '박타인', createdBy: 'u2' },
            ],
            Software_Installs: [
                { id: 'inst-1', licenseId: 'lic-1', pcId: 'pc-other', installedAt: '2026-06-01' },
            ],
        };

        let actor = { id: 'u1', name: '김가짜', role: 'user', team: '증진팀' };
        const app = express();
        app.use(express.json());
        app.use(
            '/api/software',
            createSoftwareRouter({
                requireAuth: (req, _res, next) => { req.auth = actor; next(); },
                getData: (k, fb = []) => swTables[k] ?? fb,
                persistData: async (k, v) => { swTables[k] = v; },
            })
        );

        const srv = await startExpress(app);
        try {
            const postSelfReport = async (as, body) => {
                actor = as;
                const r = await fetch(`${srv.origin}/api/software/pcs/self-report`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                return { status: r.status, json: await r.json() };
            };

            const denied = await postSelfReport(
                { id: 'u1', name: '김가짜', role: 'user', team: '증진팀' },
                { pcId: 'pc-other', os: 'Windows 11', software: { 'lic-1': false } }
            );
            assert.equal(denied.status, 403);
            assert.equal(swTables.Software_Installs.length, 1);

            const ownAllowed = await postSelfReport(
                { id: 'u1', name: '김가짜', role: 'user', team: '증진팀' },
                { pcId: 'pc-own', os: 'Windows 11', memory: '16GB' }
            );
            assert.equal(ownAllowed.status, 200);
            assert.equal(ownAllowed.json.data.os, 'Windows 11');

            const managerAllowed = await postSelfReport(
                { id: 'mgr1', name: '최팀장', role: 'manager', team: '증진팀' },
                { pcId: 'pc-other', os: 'Windows 10', software: { 'lic-1': false } }
            );
            assert.equal(managerAllowed.status, 200);
            assert.equal(swTables.Software_Installs.length, 0);
        } finally {
            await srv.close();
        }
    });
});

describe('Bundle D: H-10 SSRF URL/IP/DNS validation and redirect blocking', () => {
    it('blocks bracketed IPv6 loopback, mapped IPv4, private RFC1918, link-local, and DNS rebinding to private IPs', async () => {
        const blockedUrls = [
            'https://[::1]/api',
            'https://[::ffff:127.0.0.1]/api',
            'https://10.0.0.5/api',
            'https://172.20.1.2/api',
            'https://192.168.0.10/api',
            'https://169.254.169.254/latest/meta-data',
            'https://[fe80::1]/api',
            'https://[fd12:3456::1]/api',
        ];
        for (const u of blockedUrls) {
            assert.throws(() => validateHomepageBaseUrl(u, 'production'), `Homepage validator should reject ${u}`);
            assert.throws(() => validateTrackABaseUrl(u, 'staging'), `TrackA validator should reject ${u}`);
        }

        await assert.rejects(
            () =>
                resolveSafeOutboundUrl('https://rebind.example.org/api', {
                    mode: 'production',
                    lookup: async () => [{ address: '169.254.169.254', family: 4 }],
                }),
            /차단된 내부\/예약 IP/
        );

        await assert.rejects(
            () =>
                resolveSafeOutboundUrl('https://rebind6.example.org/api', {
                    mode: 'production',
                    lookup: async () => [{ address: '::1', family: 6 }],
                }),
            /차단된 내부\/예약 IP/
        );

        const okUrl = await resolveSafeOutboundUrl('https://safe.example.org/api/', {
            mode: 'production',
            lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        });
        assert.equal(okUrl, 'https://safe.example.org/api');
    });

    it('rejects HTTP redirects in HomepageClient and TrackAClient', async () => {
        const redirectSrv = http.createServer((_req, res) => {
            res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' });
            res.end();
        });
        await new Promise((resolve) => redirectSrv.listen(0, '127.0.0.1', resolve));
        const redirectUrl = `http://127.0.0.1:${redirectSrv.address().port}`;

        try {
            const hp = new HomepageClient({
                baseUrl: redirectUrl,
                apiKey: 'fake-key',
                orgId: 'fake-org',
                mode: 'mock',
            });
            await assert.rejects(() => hp._request('/api/v1/referrals'));

            const ta = new TrackAClient({
                baseUrl: redirectUrl,
                serviceSecret: 'fake-secret',
                workerId: 'worker-1',
                mode: 'mock',
            });
            await assert.rejects(() => ta._request('/api/v1/internal/submissions/pending'));
        } finally {
            await new Promise((resolve) => redirectSrv.close(resolve));
        }
    });
});

describe('Bundle D: H-23 canonical department reverse mappings, org settings sync, and deploy scripts', () => {
    it('resolves all 4 missing canonical keys idempotently and connects org settings teams', () => {
        assert.equal(validateCanonicalDepartmentMappings(), true);

        for (const key of ['dept_addiction', 'dept_community', 'dept_public_relations', 'dept_crisis']) {
            assert.equal(resolveCanonicalDepartmentId(key), key);
        }
        assert.equal(resolveCanonicalDepartmentId('중독관리팀'), CANONICAL_DEPARTMENTS.ADDICTION);
        assert.equal(resolveCanonicalDepartmentId('지역복지팀'), CANONICAL_DEPARTMENTS.COMMUNITY);
        assert.equal(resolveCanonicalDepartmentId('기획홍보팀'), CANONICAL_DEPARTMENTS.PUBLIC_RELATIONS);
        assert.equal(resolveCanonicalDepartmentId('위기관리팀'), CANONICAL_DEPARTMENTS.CRISIS);

        try {
            setOrgSettingsSource(() => ({
                subTeamParent: '동부분소',
                subTeams: ['동부회복'],
                teams: [{ name: '마음치유팀', code: 'MC' }],
            }));
            assert.equal(resolveCanonicalDepartmentId('마음치유팀'), 'dept_org_마음치유팀');
            assert.equal(resolveCanonicalDepartmentId('MC'), 'dept_org_마음치유팀');
            assert.equal(resolveCanonicalDepartmentId('dept_org_마음치유팀'), 'dept_org_마음치유팀');
            assert.equal(resolveCanonicalDepartmentId('동부분소'), CANONICAL_DEPARTMENTS.NAMBU);
            assert.equal(resolveCanonicalDepartmentId('동부회복'), CANONICAL_DEPARTMENTS.NAMBU);

            const mgr = { id: 'mgr1', role: 'manager', status: 'active', team: '중독관리팀' };
            const resSame = authorizeResourceAccess(mgr, { id: 'vc1', assignedDepartmentId: 'dept_addiction' }, 'read');
            assert.equal(resSame.allowed, true);

            const customMgr = { id: 'mgr2', role: 'manager', status: 'active', team: '마음치유팀' };
            const resCustom = authorizeResourceAccess(customMgr, { id: 'vc2', assignedDepartmentId: '마음치유팀' }, 'read');
            assert.equal(resCustom.allowed, true);
        } finally {
            setOrgSettingsSource(() => null);
            setBranchTeamSource(() => '');
        }
    });

    it('ensures deploy packaging scripts copy server/ and shared/ and exclude .env and app/data/*.json', () => {
        const scriptsDir = path.resolve(process.cwd(), 'scripts');
        const files = [
            'make_deploy_package.sh',
            'make_deploy_zip.ps1',
            'prepare_nas_release.ps1',
            'create_final_folder.ps1',
            'package-nas.ps1',
        ];

        for (const name of files) {
            const content = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
            assert.match(content, /server/, `${name} must include server/ directory`);
            assert.match(content, /shared/, `${name} must include shared/ directory`);
            assert.ok(!/cp\s+["']?\.env["']?\s/.test(content), `${name} must not copy .env`);
            assert.ok(!/\.env\.production/.test(content), `${name} must not copy .env.production`);
            assert.ok(!/Get-ChildItem\s+["']app\\data["']/.test(content), `${name} must not copy app/data JSON files`);
            assert.ok(!/sampleBudgetHierarchy\.json.*app\/data/.test(content), `${name} must not copy local app/data files`);
        }

        const prepareContent = fs.readFileSync(path.join(scriptsDir, 'prepare_nas_release.ps1'), 'utf8');
        assert.match(prepareContent, /COPY\s+shared\s+\.\/shared/, 'prepare_nas_release.ps1 inline Dockerfile must COPY shared');
    });
});

describe('Bundle D: Live server.js end-to-end verification (H-04, H-07, H-23)', () => {
    it('blocks survey draft/PDF bypass on server.js, revokes live sessions on password/role/delete, and normalizes staff role', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-bundle-d-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(path.join(attDir, 'sub-live-1'), { recursive: true });
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(attDir, 'sub-live-1', 'survey-report.pdf'), '%PDF-1.4 fake report');

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify([
                { id: 'admin', username: 'admin', name: '관리자', password: hashPassword('adm1234'), role: 'admin', status: 'active', team: '증진팀' },
                { id: 'plain_user', username: 'plain_user', name: '김일반', password: hashPassword('pw1234'), role: 'user', status: 'active', team: '증진팀', permissions: {} },
                { id: 'survey_other', username: 'survey_other', name: '박타담당', password: hashPassword('pw1234'), role: 'user', status: 'active', team: '증진팀', permissions: { ONLINE_SURVEY_ACCESS: true } },
                { id: 'survey_owner', username: 'survey_owner', name: '이배정', password: hashPassword('pw1234'), role: 'user', status: 'active', team: '증진팀', permissions: { ONLINE_SURVEY_ACCESS: true } },
                { id: 'disk_staff', username: 'disk_staff', name: '오디스크', password: hashPassword('pw1234'), role: 'staff', status: 'active', team: '증진팀', permissions: {} },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'SurveySubmissions.json'),
            JSON.stringify([
                {
                    submissionId: 'sub-live-1',
                    internalSurveyId: 'isrv-1',
                    status: 'imported',
                    assignmentStatus: 'assigned',
                    assignedUserId: 'survey_owner',
                    attachmentId: 'survey-report.pdf',
                    attachment: { id: 'survey-report.pdf', name: 'survey-report.pdf', url: '/attachments/sub-live-1/survey-report.pdf' },
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify([
                {
                    referralId: 'draft-ref-1',
                    refNo: 'DRAFT-001',
                    name: '최설문가짜',
                    source: 'online_survey',
                    sourceSubmissionId: 'sub-live-1',
                    sourceSurveyId: 'isrv-1',
                    referralStatus: 'PENDING_STAFF_REVIEW',
                    registrationStatus: '확인중',
                    assignedStaffId: 'survey_owner',
                    attachments: [{ id: 'survey-report.pdf', name: 'survey-report.pdf', url: '/attachments/sub-live-1/survey-report.pdf' }],
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'GlobalCaseAnalysis.json'),
            JSON.stringify({
                counselorPerformance: [
                    { counselorName: '김증진', department: '증진팀', totalSessions: 5 },
                    { counselorName: '박회복', department: '회복팀', totalSessions: 7 },
                ],
                memberPerformance: [],
                ispPlans: [],
                briefingMembers: [],
            })
        );

        const port = 34000 + Math.floor(Math.random() * 4000);
        const child = spawn(process.execPath, ['server.js'], {
            cwd: process.cwd(),
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const baseUrl = `http://127.0.0.1:${port}`;
        try {
            let ready = false;
            for (let i = 0; i < 100; i++) {
                try {
                    const h = await fetch(`${baseUrl}/api/health`);
                    if (h.ok) {
                        ready = true;
                        break;
                    }
                } catch {}
                await new Promise((r) => setTimeout(r, 150));
            }
            assert.equal(ready, true);

            const loginAs = async (username, password) => {
                const r = await fetch(`${baseUrl}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                    body: JSON.stringify({ username, password }),
                });
                assert.equal(r.status, 200);
                const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
                return cookie;
            };

            const adminCookie = await loginAs('admin', 'adm1234');
            const plainCookie = await loginAs('plain_user', 'pw1234');
            const otherSurveyCookie = await loginAs('survey_other', 'pw1234');
            const ownerSurveyCookie = await loginAs('survey_owner', 'pw1234');

            assert.equal((await fetch(`${baseUrl}/api/referrals/draft-ref-1`, { headers: { Cookie: plainCookie } })).status, 403);
            assert.equal((await fetch(`${baseUrl}/api/referrals/draft-ref-1`, { headers: { Cookie: otherSurveyCookie } })).status, 403);
            assert.equal((await fetch(`${baseUrl}/api/referrals/draft-ref-1`, { headers: { Cookie: ownerSurveyCookie } })).status, 200);

            assert.equal((await fetch(`${baseUrl}/attachments/sub-live-1/survey-report.pdf`, { headers: { Cookie: plainCookie } })).status, 403);
            assert.equal((await fetch(`${baseUrl}/attachments/sub-live-1/survey-report.pdf`, { headers: { Cookie: otherSurveyCookie } })).status, 403);
            assert.equal((await fetch(`${baseUrl}/attachments/sub-live-1/survey-report.pdf`, { headers: { Cookie: ownerSurveyCookie } })).status, 200);

            const createStaffRes = await fetch(`${baseUrl}/api/users`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
                body: JSON.stringify({ id: 'legacy_staff', name: '정직원', password: 'pw123456', role: 'staff', team: '증진팀' }),
            });
            assert.equal(createStaffRes.status, 200);

            const staffCookie = await loginAs('legacy_staff', 'pw123456');
            const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: staffCookie } });
            const meJson = await meRes.json();
            assert.equal(meJson.user.role, 'user');

            const analysisRes = await fetch(`${baseUrl}/api/analysis/current`, { headers: { Cookie: staffCookie } });
            const analysisJson = await analysisRes.json();
            assert.deepEqual(analysisJson.data.counselorPerformance.map((c) => c.department), ['증진팀']);

            const diskStaffCookie = await loginAs('disk_staff', 'pw1234');
            const diskStaffAnalysis = await (await fetch(`${baseUrl}/api/analysis/current`, { headers: { Cookie: diskStaffCookie } })).json();
            assert.deepEqual(diskStaffAnalysis.data.counselorPerformance.map((c) => c.department), ['증진팀']);

            const resetRes = await fetch(`${baseUrl}/api/users/reset-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
                body: JSON.stringify({ targetId: 'plain_user', newPassword: 'newpw5678' }),
            });
            assert.equal(resetRes.status, 200);
            assert.equal((await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: plainCookie } })).status, 401);

            const roleChangeRes = await fetch(`${baseUrl}/api/users`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
                body: JSON.stringify({ id: 'legacy_staff', role: 'manager', team: '증진팀' }),
            });
            assert.equal(roleChangeRes.status, 200);
            assert.equal((await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: staffCookie } })).status, 401);

            const freshStaffCookie = await loginAs('legacy_staff', 'pw123456');
            assert.equal((await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: freshStaffCookie } })).status, 200);
            const delRes = await fetch(`${baseUrl}/api/users/legacy_staff`, {
                method: 'DELETE',
                headers: { Origin: baseUrl, Cookie: adminCookie },
            });
            assert.equal(delRes.status, 200);
            assert.equal((await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: freshStaffCookie } })).status, 401);
        } finally {
            child.kill('SIGTERM');
            await new Promise((resolve) => child.once('exit', resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
