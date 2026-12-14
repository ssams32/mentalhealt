import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { transpileGraph } from './caseMeetingTranspile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

describe('referrals summary loading, detail merge, partial PUT preservation, GET dedup, and stats parity', () => {
    let graph;
    let clientIdentityMod;
    let homeKeyStatsMod;
    let workQueueMod;
    let apiClientMod;

    before(async () => {
        graph = transpileGraph(
            [
                'utils/clientIdentity.ts',
                'utils/homeKeyStats.ts',
                'utils/workQueue.ts',
                'services/apiClient.ts',
            ],
            {
                'types.mjs': 'export {};',
                'components/caseAnalysis/types.mjs': 'export {};',
            },
            'referrals-summary-speed-'
        );
        [clientIdentityMod, homeKeyStatsMod, workQueueMod, apiClientMod] = await Promise.all([
            graph.importModule('utils/clientIdentity.mjs'),
            graph.importModule('utils/homeKeyStats.mjs'),
            graph.importModule('utils/workQueue.mjs'),
            graph.importModule('services/apiClient.mjs'),
        ]);
    });

    after(() => {
        if (graph) graph.cleanup();
    });

    it('loads lightweight summary, merges full detail on demand, and preserves notes/attachments/officialDoc on partial PUT', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-summary-srv-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const inlinePng = `data:image/png;base64,${Buffer.from('fake-png-binary-payload-for-summary-test'.repeat(200)).toString('base64')}`;
        const inlineDocPdf = Buffer.from('fake-official-doc-pdf-payload'.repeat(200)).toString('base64');

        const seedReferrals = [
            {
                referralId: 'ref-speed-001',
                refNo: 'JJ-26-0001',
                clientId: 'C-26-0001',
                version: 2,
                createdAt: '2026-11-05T01:00:00.000Z',
                updatedAt: '2026-11-24T05:00:00.000Z',
                name: '김○○',
                phone: '010-0000-0001',
                gender: '여성',
                age: 34,
                requestDate: '2026-11-05',
                referralPath: '홈페이지',
                requestAgency: '홈페이지',
                diagnosisProtectionRequest: false,
                writtenRequest: true,
                phoneRequest: false,
                diagnosisName: '우울증',
                interventionContent: '초기 상담 진행',
                actionResult: '상담진행',
                closureStatus: '미종결',
                registrationStatus: '확인중',
                policeIntervention: false,
                criLevel: 'a',
                region: '중리동',
                assignee: '이○○',
                reply: false,
                replyStatus: '회신필요',
                team: '증진팀',
                isWebsiteReferral: true,
                externalIdx: 'ext_1001',
                attachments: [
                    {
                        id: 'summary_img_1001',
                        name: '[홈페이지의뢰요약]_김○○.png',
                        type: 'image/png',
                        size: inlinePng.length,
                        content: inlinePng,
                        uploadedAt: '2026-11-05T01:00:00.000Z',
                        url: '#',
                    },
                    {
                        id: 'nas_att_1001',
                        name: '상담동의서.pdf',
                        type: 'application/pdf',
                        size: 120400,
                        url: '/attachments/JJ-26-0001/consent.pdf',
                        fileHash: 'sha256-consent-hash',
                        uploadedAt: '2026-11-06T02:00:00.000Z',
                    },
                ],
                officialDoc: {
                    id: 'offdoc_1001',
                    name: '의뢰공문_001.pdf',
                    type: 'application/pdf',
                    size: inlineDocPdf.length,
                    content: inlineDocPdf,
                    url: '/attachments/JJ-26-0001/official.pdf',
                    uploadedAt: '2026-11-05T00:30:00.000Z',
                },
                notes: [
                    { id: 'n-older', content: '1차 초기 접수 상담 기록', author: '이○○', createdAt: '2026-11-06T02:00:00.000Z' },
                    { id: 'n-newer', content: '2차 야간 위기 점검 상담 기록', author: '박○○', createdAt: '2026-11-23T16:30:00.000Z' },
                ],
                latestNote: '2차 야간 위기 점검 상담 기록',
                latestNoteDate: '2026-11-06T02:00:00.000Z',
                isUnregistered: false,
            },
            {
                referralId: 'ref-speed-002',
                refNo: 'HB-26-0002',
                clientId: 'C-26-0002',
                version: 1,
                createdAt: '2026-11-10T01:00:00.000Z',
                updatedAt: '2026-11-10T01:00:00.000Z',
                name: '박○○',
                phone: '010-0000-0002',
                gender: '남성',
                age: 45,
                requestDate: '2026-11-10',
                referralPath: '경찰',
                requestAgency: '○○경찰서',
                diagnosisProtectionRequest: false,
                writtenRequest: false,
                phoneRequest: true,
                diagnosisName: '조현병',
                interventionContent: '방문 상담 예정',
                actionResult: '모니터링',
                closureStatus: '미종결',
                registrationStatus: '미등록',
                policeIntervention: true,
                criLevel: 'b',
                region: '관고동',
                assignee: '최○○',
                reply: false,
                replyStatus: '회신필요',
                team: '회복팀',
                attachments: [],
                notes: [],
                latestNote: '',
                latestNoteDate: '2026-11-29',
                isUnregistered: true,
            },
            {
                referralId: 'ref-speed-003',
                refNo: 'JY-26-0003',
                clientId: 'C-26-0003',
                version: 1,
                createdAt: '2026-12-02T01:00:00.000Z',
                updatedAt: '2026-12-03T01:00:00.000Z',
                name: '정○○',
                phone: '010-0000-0003',
                gender: '여성',
                age: 28,
                requestDate: '2026-12-02',
                referralPath: '본인',
                requestAgency: '본인',
                diagnosisProtectionRequest: false,
                writtenRequest: false,
                phoneRequest: true,
                diagnosisName: '불안장애',
                interventionContent: '단기 상담 종결',
                actionResult: '종결',
                closureStatus: '종결',
                registrationStatus: '해당없음',
                policeIntervention: false,
                criLevel: 'd',
                region: '창전동',
                assignee: '김○○',
                reply: true,
                replyStatus: '회신완료',
                team: '자살예방센터',
                attachments: [],
                notes: [
                    { id: 'n-dec', content: '상담 종결 안내 완료', author: '김○○', createdAt: '2026-12-03 10:20:00' },
                ],
                isUnregistered: false,
            },
        ];

        const seedUsers = [
            {
                id: 'speed_admin',
                username: 'speed_admin',
                name: '김○○',
                password: 'SpeedTestPassword123!',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            },
            {
                id: 'staff_lee',
                username: 'staff_lee',
                name: '이○○',
                password: 'SpeedTestPassword123!',
                role: 'user',
                team: '증진팀',
                status: 'active',
            },
            {
                id: 'staff_park',
                username: 'staff_park',
                name: '박○○',
                password: 'SpeedTestPassword123!',
                role: 'user',
                team: '증진팀',
                status: 'active',
            },
        ];

        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify(seedReferrals, null, 2), 'utf8');
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(seedUsers, null, 2), 'utf8');
        fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify([
            { uid: '26-01', name: '윤○○', receiptDate: '2026-12-01', processingStatus: '서비스동의', registrationStatus: '등록', notes: [], attachments: [] },
            { uid: '26-02', name: '조○○', receiptDate: '2026-06-15', processingStatus: '거부', registrationStatus: '미등록', notes: [], attachments: [] },
        ], null, 2), 'utf8');

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const proc = spawn('node', ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForHealth(baseUrl);
            await new Promise((r) => setTimeout(r, 300));

            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                },
                body: JSON.stringify({ username: 'speed_admin', password: 'SpeedTestPassword123!' }),
            });
            assert.equal(loginRes.status, 200);
            const setCookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [loginRes.headers.get('set-cookie') || ''];
            const cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');

            const authedJson = async (urlPath, init = {}) => {
                const res = await fetch(`${baseUrl}${urlPath}`, {
                    ...init,
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: cookie,
                        ...(init.headers || {}),
                    },
                });
                const text = await res.text();
                return { status: res.status, bytes: Buffer.byteLength(text, 'utf8'), json: JSON.parse(text) };
            };

            const fullRes = await authedJson('/api/referrals');
            const summaryRes = await authedJson('/api/referrals?view=summary');
            assert.equal(fullRes.status, 200);
            assert.equal(summaryRes.status, 200);
            assert.equal(summaryRes.json.length, 3);
            assert.ok(summaryRes.bytes < fullRes.bytes * 0.4, `expected summary (${summaryRes.bytes}B) << full (${fullRes.bytes}B)`);

            const sum1 = summaryRes.json.find((r) => r.referralId === 'ref-speed-001');
            assert.equal(sum1._isSummary, true);
            assert.equal('notes' in sum1, false);
            assert.equal(sum1.noteCount, 2);
            assert.equal(sum1.attachmentCount, 2);
            assert.equal(sum1.attachments[0].content, undefined);
            assert.equal(sum1.attachments[1].url, '/attachments/JJ-26-0001/consent.pdf');
            assert.equal(sum1.officialDoc.name, '의뢰공문_001.pdf');
            assert.equal(sum1.officialDoc.content, undefined);
            assert.equal(clientIdentityMod.isSummaryReferral(sum1), true);

            const teams = ['증진팀', '회복팀', '자살예방센터', '아동청소년'];
            const suicideList = [
                { uid: '26-01', receiptDate: '2026-12-01', processingStatus: '서비스동의' },
                { uid: '26-02', receiptDate: '2026-06-15', processingStatus: '거부' },
            ];
            const statsFromFull = homeKeyStatsMod.buildHomeKeyStats({
                referrals: fullRes.json,
                suicideAttempters: suicideList,
                teams,
                today: '2026-12-14',
            });
            const statsFromSummary = homeKeyStatsMod.buildHomeKeyStats({
                referrals: summaryRes.json,
                suicideAttempters: suicideList,
                teams,
                today: '2026-12-14',
            });
            assert.deepEqual(statsFromSummary, statsFromFull);

            const queueFromFull = workQueueMod.buildWorkQueue({
                referrals: fullRes.json,
                suicideAttempters: [],
                today: '2026-12-01',
            });
            const queueFromSummary = workQueueMod.buildWorkQueue({
                referrals: summaryRes.json,
                suicideAttempters: [],
                today: '2026-12-01',
            });
            assert.deepEqual(queueFromSummary, queueFromFull);
            assert.equal(queueFromSummary.neglected.some((i) => i.key === 'JJ-26-0001' && i.days === 7 && i.noRecord === false), true);
            assert.equal(queueFromSummary.neglected.some((i) => i.key === 'HB-26-0002' && i.noRecord === true), true);

            const partialClientPayload = clientIdentityMod.prepareReferralForUpdate({
                ...sum1,
                assignee: '박○○',
                actionResult: '등록관리',
            });
            assert.equal('notes' in partialClientPayload, false);
            assert.equal('attachments' in partialClientPayload, false);
            assert.equal('officialDoc' in partialClientPayload, false);
            assert.equal(partialClientPayload._isSummary, true);

            const putPartial1 = await authedJson('/api/referrals/ref-speed-001', {
                method: 'PUT',
                body: JSON.stringify(partialClientPayload),
            });
            assert.equal(putPartial1.status, 200);
            assert.equal(putPartial1.json.data.assignee, '박○○');
            assert.equal(putPartial1.json.data.actionResult, '등록관리');
            assert.equal(putPartial1.json.data.notes.length, 2);
            assert.equal(putPartial1.json.data.attachments[0].content, inlinePng);
            assert.equal(putPartial1.json.data.attachments[1].url, '/attachments/JJ-26-0001/consent.pdf');
            assert.equal(putPartial1.json.data.officialDoc.content, inlineDocPdf);

            const putRawSummaryWithEmptyNotes = await authedJson('/api/referrals/ref-speed-001', {
                method: 'PUT',
                body: JSON.stringify({
                    ...sum1,
                    version: putPartial1.json.data.version,
                    isUnregistered: true,
                    notes: [],
                }),
            });
            assert.equal(putRawSummaryWithEmptyNotes.status, 200);
            assert.equal(putRawSummaryWithEmptyNotes.json.data.isUnregistered, true);
            assert.equal(putRawSummaryWithEmptyNotes.json.data.notes.length, 2);
            assert.equal(putRawSummaryWithEmptyNotes.json.data.attachments[0].content, inlinePng);
            assert.equal(putRawSummaryWithEmptyNotes.json.data.officialDoc.content, inlineDocPdf);

            const strippedSummaryFlagPayload = { ...sum1, version: putRawSummaryWithEmptyNotes.json.data.version, region: '부발읍', notes: [] };
            delete strippedSummaryFlagPayload._isSummary;
            const putStrippedFlag = await authedJson('/api/referrals/ref-speed-001', {
                method: 'PUT',
                body: JSON.stringify(strippedSummaryFlagPayload),
            });
            assert.equal(putStrippedFlag.status, 200);
            assert.equal(putStrippedFlag.json.data.region, '부발읍');
            assert.equal(putStrippedFlag.json.data.notes.length, 2);
            assert.equal(putStrippedFlag.json.data.attachments[0].content, inlinePng);
            assert.equal(putStrippedFlag.json.data.attachments[1].fileHash, 'sha256-consent-hash');
            assert.equal(putStrippedFlag.json.data.officialDoc.content, inlineDocPdf);

            const detailRes = await authedJson('/api/referrals/ref-speed-001');
            assert.equal(detailRes.status, 200);
            assert.equal(detailRes.json.notes.length, 2);
            assert.equal(detailRes.json.attachments[0].content, inlinePng);
            assert.equal(detailRes.json.officialDoc.content, inlineDocPdf);

            const mergedList = clientIdentityMod.mergeFullReferralIntoList(summaryRes.json, detailRes.json);
            const mergedItem = mergedList.find((r) => r.referralId === 'ref-speed-001');
            assert.equal(clientIdentityMod.isSummaryReferral(mergedItem), false);
            assert.equal(mergedItem.notes.length, 2);
            assert.equal(mergedItem.region, '부발읍');
            assert.equal(clientIdentityMod.isSummaryReferral(mergedList.find((r) => r.referralId === 'ref-speed-002')), true);

            const fullEdited = {
                ...mergedItem,
                notes: [
                    { id: 'n-added', content: '3차 상세 조회 후 정상 추가한 상담기록', author: '박○○', createdAt: '2026-12-14 09:30:00' },
                    ...mergedItem.notes,
                ],
            };
            const putFullEdit = await authedJson('/api/referrals/ref-speed-001', {
                method: 'PUT',
                body: JSON.stringify(fullEdited),
            });
            assert.equal(putFullEdit.status, 200);
            assert.equal(putFullEdit.json.data.notes.length, 3);

            const diskReferrals = JSON.parse(fs.readFileSync(path.join(dataDir, 'Referrals.json'), 'utf8'));
            const diskRef1 = diskReferrals.find((r) => r.referralId === 'ref-speed-001');
            assert.equal(diskRef1.notes.length, 3);
            assert.equal(diskRef1.attachments[0].content, inlinePng);
            assert.equal(diskRef1.officialDoc.content, inlineDocPdf);
            assert.equal('_isSummary' in diskRef1, false);
            assert.equal('noteCount' in diskRef1, false);
            assert.equal('attachmentCount' in diskRef1, false);
        } finally {
            proc.kill('SIGTERM');
            await new Promise((r) => setTimeout(r, 250));
            if (!proc.killed) proc.kill('SIGKILL');
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('deduplicates concurrent identical GET requests in ApiClient, isolates user scopes, and caps 408 retries on full /referrals GET', async () => {
        const originalFetch = globalThis.fetch;
        const originalWindow = globalThis.window;
        const calls = [];

        let currentStoredUser = { id: 'u-1', role: 'user', team: '증진팀' };
        globalThis.window = {
            sessionStorage: {
                getItem: (key) => (key === 'currentUser' && currentStoredUser ? JSON.stringify(currentStoredUser) : null),
            },
        };

        try {
            const { ApiClient } = apiClientMod;
            const client = new ApiClient();
            client.wait = async () => {};

            globalThis.fetch = async (url, options = {}) => {
                calls.push({ url: String(url), method: options.method || 'GET', userId: options.headers?.['x-user-id'] || '' });
                await new Promise((r) => setTimeout(r, 40));
                if (String(url).endsWith('/referrals?view=summary')) {
                    return {
                        ok: true,
                        status: 200,
                        headers: new Map(),
                        json: async () => [{ referralId: 'r-1', refNo: 'JJ-26-001', name: '김○○', _isSummary: true, noteCount: 2, attachments: [] }],
                    };
                }
                if (String(url).endsWith('/referrals/r-1')) {
                    return {
                        ok: true,
                        status: 200,
                        headers: new Map(),
                        json: async () => ({ referralId: 'r-1', refNo: 'JJ-26-001', name: '김○○', _isSummary: true, noteCount: 2, notes: [{ id: 'n1', content: '메모', author: '김○○', createdAt: '2026-12-01' }], attachments: [] }),
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    headers: new Map(),
                    json: async () => [{ id: 'u-1', name: '김○○' }],
                };
            };

            const [s1, s2, s3, s4, u1, u2, d1, d2] = await Promise.all([
                client.getReferrals({ view: 'summary' }),
                client.getReferrals({ view: 'summary' }),
                client.getReferrals({ view: 'summary' }),
                client.getReferrals({ view: 'summary' }),
                client.getUsers(),
                client.getUsers(),
                client.getReferral('r-1'),
                client.getReferral('r-1'),
            ]);

            assert.equal(calls.filter((c) => c.url.endsWith('/referrals?view=summary')).length, 1);
            assert.equal(calls.filter((c) => c.url.endsWith('/users')).length, 1);
            assert.equal(calls.filter((c) => c.url.endsWith('/referrals/r-1')).length, 1);
            assert.deepEqual(s1, s2);
            assert.deepEqual(s2, s3);
            assert.deepEqual(s3, s4);
            assert.deepEqual(u1, u2);
            assert.equal(d1._isSummary, undefined);
            assert.equal(d1.notes.length, 1);
            assert.deepEqual(d1, d2);

            await client.getReferrals({ view: 'summary' });
            assert.equal(calls.filter((c) => c.url.endsWith('/referrals?view=summary')).length, 2);

            calls.length = 0;
            const pUser1 = client.getReferrals({ view: 'summary' });
            currentStoredUser = { id: 'u-2', role: 'admin', team: '회복팀' };
            const pUser2 = client.getReferrals({ view: 'summary' });
            await Promise.all([pUser1, pUser2]);
            assert.equal(calls.filter((c) => c.url.endsWith('/referrals?view=summary')).length, 2);

            calls.length = 0;
            globalThis.fetch = async (url, options = {}) => {
                calls.push({ url: String(url), method: options.method || 'GET' });
                return {
                    ok: false,
                    status: 408,
                    statusText: 'Request Timeout',
                    headers: new Map(),
                    json: async () => ({ error: 'Request Timeout' }),
                };
            };

            await assert.rejects(() => client.getReferrals(), /Request Timeout/);
            assert.equal(calls.filter((c) => c.url.endsWith('/referrals')).length, 1);

            calls.length = 0;
            await assert.rejects(() => client.getReferrals({ view: 'summary' }), /Request Timeout/);
            assert.equal(calls.filter((c) => c.url.endsWith('/referrals?view=summary')).length, 4);
        } finally {
            globalThis.fetch = originalFetch;
            if (originalWindow === undefined) delete globalThis.window;
            else globalThis.window = originalWindow;
        }
    });

    it('uses view=summary in App.tsx loadProtectedData and keeps loadProtectedData stable across currentUser state updates', () => {
        const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'App.tsx'), 'utf8');
        assert.match(appSrc, /apiClient\.getReferrals\(\{\s*view:\s*['"]summary['"]\s*\}\)/);
        const loadProtectedBlock = appSrc.slice(
            appSrc.indexOf('const loadProtectedData = useCallback'),
            appSrc.indexOf('const ensureAllFullReferrals = useCallback')
        );
        assert.ok(loadProtectedBlock.length > 0);
        assert.match(loadProtectedBlock, /\},\s*\[loadSuicideAttempterDataForUser\]\);/);
        assert.doesNotMatch(loadProtectedBlock, /\[\s*currentUser\b/);
    });
});
