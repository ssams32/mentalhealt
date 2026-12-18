import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { simpleParser } from 'mailparser';
import { hashPassword } from '../server/auth/passwordHash.js';
import { maskSensitiveEmlBuffer } from '../server/mail-intake/emlMasker.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';
import { runMailCycle } from '../server/mail-intake/intake.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');
const fixturesDir = path.join(__dirname, 'fixtures', 'mail-intake');

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(baseUrl) {
    for (let i = 0; i < 100; i += 1) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise(r => setTimeout(r, 120));
    }
    throw new Error('server failed to start');
}

describe('#15 MIME .eml Base64, Quoted-Printable, EUC-KR and mail-intake storage masking', () => {
    it('decodes and masks Base64 text/plain + text/html parts while keeping binary attachments intact', async () => {
        const boundary = 'MIME_BOUNDARY_15_A';
        const plainBody = '성명: 홍가짜\r\n주민등록번호: 900101-1234567\r\n비밀번호: 987654';
        const htmlBody = '<div><p>성명: 홍가짜</p><p>주민번호: 900101&nbsp;-&nbsp;1234567</p><p><span>비번</span>:&nbsp;<span>654321</span></p></div>';
        const binaryBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x10]);

        const rawEml = Buffer.from([
            'Message-ID: <mime-b64@test>',
            'From: sender@example.test',
            'To: center@example.test',
            `Subject: =?UTF-8?B?${Buffer.from('의뢰서 900101-1234567 비번: 112233').toString('base64')}?=`,
            'Date: Thu, 10 Dec 2026 09:00:00 +0900',
            'MIME-Version: 1.0',
            `Content-Type: multipart/mixed; boundary="${boundary}"`,
            '',
            `--${boundary}`,
            'Content-Type: text/plain; charset="UTF-8"',
            'Content-Transfer-Encoding: base64',
            '',
            Buffer.from(plainBody, 'utf8').toString('base64'),
            `--${boundary}`,
            'Content-Type: text/html; charset="UTF-8"',
            'Content-Transfer-Encoding: base64',
            '',
            Buffer.from(htmlBody, 'utf8').toString('base64'),
            `--${boundary}`,
            'Content-Type: application/pdf',
            'Content-Transfer-Encoding: base64',
            'Content-Disposition: attachment; filename="dummy.pdf"',
            '',
            binaryBytes.toString('base64'),
            `--${boundary}--`,
            '',
        ].join('\r\n'));

        const maskedBuf = maskSensitiveEmlBuffer(rawEml);
        const parsed = await simpleParser(maskedBuf);

        assert.equal(parsed.subject.includes('1234567'), false);
        assert.equal(parsed.subject.includes('112233'), false);
        assert.match(parsed.subject, /900101-\*{7}/);
        assert.match(parsed.text, /900101-\*{7}/);
        assert.match(parsed.text, /비밀번호: \[마스킹됨\]/);
        assert.equal(parsed.text.includes('1234567'), false);
        assert.equal(parsed.text.includes('987654'), false);
        assert.equal(String(parsed.html).includes('1234567'), false);
        assert.equal(String(parsed.html).includes('654321'), false);
        assert.match(String(parsed.html), /\[마스킹됨\]<\/span><\/p>/);
        assert.equal(parsed.attachments.length, 1);
        assert.deepEqual(parsed.attachments[0].content, binaryBytes);
    });

    it('decodes and masks Quoted-Printable with soft line breaks and EUC-KR Base64 parts', async () => {
        const qpRaw = Buffer.from([
            'Message-ID: <mime-qp@test>',
            'From: sender@example.test',
            'Subject: QP Test',
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset="UTF-8"',
            'Content-Transfer-Encoding: quoted-printable',
            '',
            '=EC=A3=BC=EB=AF=BC=EB=B2=88=ED=98=B8: 850312-=',
            '2345678',
            'password=3DsecretPass99',
            '',
        ].join('\r\n'));

        const maskedQp = await simpleParser(maskSensitiveEmlBuffer(qpRaw));
        assert.match(maskedQp.text, /850312-\*{7}/);
        assert.match(maskedQp.text, /password=\[마스킹됨\]/);
        assert.equal(maskedQp.text.includes('2345678'), false);
        assert.equal(maskedQp.text.includes('secretPass99'), false);

        const eucKrSample = Buffer.from(
            'bcbab8ed3a20b0a1c2a50d0ac1d6b9ceb9f8c8a33a203838303230322d323334353637380d0abaf1b9d0b9f8c8a33a20353536363737',
            'hex',
        );
        const eucKrRaw = Buffer.from([
            'Message-ID: <mime-euckr@test>',
            'From: sender@example.test',
            'Subject: EUC-KR Test',
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset="euc-kr"',
            'Content-Transfer-Encoding: base64',
            '',
            eucKrSample.toString('base64'),
            '',
        ].join('\r\n'));

        const maskedEucKr = await simpleParser(maskSensitiveEmlBuffer(eucKrRaw));
        assert.match(maskedEucKr.text, /성명: 가짜/);
        assert.match(maskedEucKr.text, /880202-\*{7}/);
        assert.match(maskedEucKr.text, /비밀번호: \[마스킹됨\]/);
        assert.equal(maskedEucKr.text.includes('2345678'), false);
        assert.equal(maskedEucKr.text.includes('556677'), false);
    });

    it('masks both attachments/mail-*/mail-original.eml and DATA_DIR/mail-intake/*/message.eml after unlocking encrypted attachment', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-mask-cycle-'));
        const tables = {};
        const getData = (name, fallback = []) => tables[name] ?? fallback;
        const persistData = async (name, value) => { tables[name] = value; };
        const store = createMailStore({ dir: path.join(root, 'mail-intake'), getData, persistData });
        const attachmentsDir = path.join(root, 'attachments');
        const queue = createReferralQueue({ getData, persistData, attachmentsDir, store });

        const lockedPdf = fs.readFileSync(path.join(fixturesDir, 'form-table-locked.pdf'));
        const boundary = 'BOUNDARY_CYCLE_15';
        const bodyText = '성명: 홍가짜\n주민등록번호: 900101-1999888\n비밀번호 : 900101';
        const rawMail = Buffer.from([
            'Message-ID: <cycle-mask-15@test>',
            'From: sender@example.test',
            'To: center@example.test',
            'Subject: 의뢰서 송부',
            'Date: Thu, 10 Dec 2026 10:00:00 +0900',
            'MIME-Version: 1.0',
            `Content-Type: multipart/mixed; boundary="${boundary}"`,
            '',
            `--${boundary}`,
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
            '',
            Buffer.from(bodyText, 'utf8').toString('base64'),
            `--${boundary}`,
            'Content-Type: application/pdf',
            'Content-Transfer-Encoding: base64',
            'Content-Disposition: attachment; filename="locked.pdf"',
            '',
            lockedPdf.toString('base64'),
            `--${boundary}--`,
            '',
        ].join('\r\n'));

        const source = {
            id: 'gmail',
            async fetchNew() {
                return {
                    messages: [{ uid: 1, raw: rawMail }],
                    cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 1 },
                };
            },
        };

        const summary = await runMailCycle({
            sources: [source],
            store,
            parse: (fp, opts) => parseDocument(fp, { ...opts, ocrSetting: false }),
            queue,
            logger: { info() {}, warn() {}, error() {} },
        });
        assert.equal(summary.processed, 1);

        const [record] = store.list();
        assert.equal(record.attachments[0].locked, false);

        const [pending] = getData('PendingReferrals', []);
        assert.equal(pending.birthDate, '1985-03-12');
        assert.equal(pending.gender, '남성');

        const copiedEmlPath = path.join(attachmentsDir, `mail-${record.mailKey}`, 'mail-original.eml');
        const storedEmlPath = store.filePath(record.mailKey, 'message.eml');
        const storedBodyPath = store.filePath(record.mailKey, 'body.txt');
        assert.equal(fs.existsSync(copiedEmlPath), true);
        assert.equal(fs.existsSync(storedEmlPath), true);
        assert.equal(fs.existsSync(storedBodyPath), true);

        const parsedCopiedEml = await simpleParser(fs.readFileSync(copiedEmlPath));
        const parsedStoredEml = await simpleParser(fs.readFileSync(storedEmlPath));
        const storedBody = fs.readFileSync(storedBodyPath, 'utf8');

        for (const text of [parsedCopiedEml.text, parsedStoredEml.text, storedBody]) {
            assert.equal(text.includes('1999888'), false);
            assert.match(text, /900101-\*{7}/);
            assert.match(text, /비밀번호 : \[마스킹됨\]/);
        }

        fs.rmSync(root, { recursive: true, force: true });
    });
});

describe('#09 attachment view/download/delete team scope, suicide scope, destroyed case, and unlinked draft rules', () => {
    it('enforces team scope, suicide_team scope, destroyed-case lock, and owner-only draft access', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'att-scope-09-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '가짜센터',
                suicideAccessScope: 'suicide_team',
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '회복팀', code: 'HB' },
                    { name: '자살예방팀', code: 'SA' },
                ],
            }),
        );

        const pw = hashPassword('Pass1234!');
        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify([
                { id: 'admin', username: 'admin', name: '관리자가짜', password: pw, role: 'admin', status: 'active', team: '증진팀' },
                { id: 'jj_user', username: 'jj_user', name: '김증진가짜', password: pw, role: 'user', status: 'active', team: '증진팀' },
                { id: 'hb_user', username: 'hb_user', name: '박회복가짜', password: pw, role: 'user', status: 'active', team: '회복팀' },
                { id: 'sa_user', username: 'sa_user', name: '최예방가짜', password: pw, role: 'user', status: 'active', team: '자살예방팀' },
            ]),
        );

        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify([
                {
                    referralId: 'REF-JJ-1',
                    refNo: 'JJ-26-001',
                    name: '일반증진가짜',
                    team: '증진팀',
                    assignee: '김증진가짜',
                    assignedStaffId: 'jj_user',
                    attachments: [{ id: 'ref.pdf', name: 'ref.pdf', url: '/attachments/REF-JJ-1/ref.pdf' }],
                    version: 1,
                },
            ]),
        );

        fs.writeFileSync(
            path.join(dataDir, 'PendingReferrals.json'),
            JSON.stringify([
                {
                    id: 'PEND-JJ-1',
                    source: 'website',
                    isWebsiteReferral: true,
                    name: '대기증진가짜',
                    team: '증진팀',
                    attachments: [{ id: 'pend.pdf', name: 'pend.pdf', url: '/attachments/PEND-JJ-1/pend.pdf' }],
                },
            ]),
        );

        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify([
                {
                    uid: '2026-501',
                    sn: '2026-501',
                    name: '파기사례가짜',
                    team: '자살예방팀',
                    assignee: '최예방가짜',
                    processingStatus: '개인정보파기',
                    registrationStatus: '미등록',
                    attachments: [{ id: 'destroyed.pdf', name: 'destroyed.pdf', url: '/attachments/2026-501/destroyed.pdf' }],
                    notes: [],
                    version: 1,
                },
            ]),
        );

        for (const [folder, file] of [
            ['REF-JJ-1', 'ref.pdf'],
            ['PEND-JJ-1', 'pend.pdf'],
            ['2026-501', 'destroyed.pdf'],
            ['2026-999', 'orphan-sa.pdf'],
            ['temp-orphan', 'orphan-draft.pdf'],
        ]) {
            fs.mkdirSync(path.join(attDir, folder), { recursive: true });
            fs.writeFileSync(path.join(attDir, folder, file), '%PDF-1.4 fake');
        }

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, ['server.js'], {
            cwd: repoRoot,
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForHealth(baseUrl);
            const login = async (username) => {
                const res = await fetch(`${baseUrl}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                    body: JSON.stringify({ username, password: 'Pass1234!' }),
                });
                assert.equal(res.status, 200);
                return (res.headers.get('set-cookie') || '').split(';')[0];
            };

            const adminCookie = await login('admin');
            const jjCookie = await login('jj_user');
            const hbCookie = await login('hb_user');
            const saCookie = await login('sa_user');

            const call = (cookie, method, route, body) => fetch(`${baseUrl}${route}`, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                    Cookie: cookie,
                },
                body: body !== undefined ? JSON.stringify(body) : undefined,
            });

            assert.equal((await call(jjCookie, 'GET', '/attachments/REF-JJ-1/ref.pdf')).status, 200);
            assert.equal((await call(hbCookie, 'GET', '/attachments/REF-JJ-1/ref.pdf')).status, 403);
            assert.equal((await call(hbCookie, 'DELETE', '/api/deleteFile/REF-JJ-1/ref.pdf')).status, 403);

            assert.equal((await call(jjCookie, 'GET', '/attachments/PEND-JJ-1/pend.pdf')).status, 200);
            assert.equal((await call(hbCookie, 'GET', '/attachments/PEND-JJ-1/pend.pdf')).status, 403);
            assert.equal((await call(hbCookie, 'DELETE', '/api/deleteFile/PEND-JJ-1/pend.pdf')).status, 403);

            for (const c of [jjCookie, hbCookie, saCookie]) {
                assert.equal((await call(c, 'GET', '/attachments/2026-999/orphan-sa.pdf')).status, 403);
                assert.equal((await call(c, 'DELETE', '/api/deleteFile/2026-999/orphan-sa.pdf')).status, 403);
                assert.equal((await call(c, 'GET', '/attachments/temp-orphan/orphan-draft.pdf')).status, 403);
                assert.equal((await call(c, 'DELETE', '/api/deleteFile/temp-orphan/orphan-draft.pdf')).status, 403);
            }

            const uploadedRes = await call(jjCookie, 'POST', '/api/upload', {
                base64: Buffer.from('%PDF-1.4 draft upload').toString('base64'),
                filename: 'draft.pdf',
                mimeType: 'application/pdf',
                folderType: 'temp-session-1',
            });
            assert.equal(uploadedRes.status, 200);
            const uploadedJson = await uploadedRes.json();
            assert.equal((await call(jjCookie, 'GET', uploadedJson.fileUrl)).status, 200);
            assert.equal((await call(hbCookie, 'GET', uploadedJson.fileUrl)).status, 403);
            assert.equal((await call(hbCookie, 'DELETE', `/api/deleteFile/${uploadedJson.folder}/${encodeURIComponent(uploadedJson.fileId)}`)).status, 403);
            assert.equal((await call(jjCookie, 'DELETE', `/api/deleteFile/${uploadedJson.folder}/${encodeURIComponent(uploadedJson.fileId)}`)).status, 200);

            for (const c of [saCookie, adminCookie, jjCookie]) {
                assert.equal((await call(c, 'GET', '/attachments/2026-501/destroyed.pdf')).status, 403);
                assert.equal((await call(c, 'DELETE', '/api/deleteFile/2026-501/destroyed.pdf')).status, 403);
            }

            const deniedStaffRestore = await call(saCookie, 'PATCH', '/api/suicideattempters/2026-501', {
                processingStatus: '처리중',
                version: 1,
            });
            assert.equal(deniedStaffRestore.status, 403);

            const restoreSa = await call(adminCookie, 'PATCH', '/api/suicideattempters/2026-501', {
                processingStatus: '처리중',
                version: 1,
            });
            assert.equal(restoreSa.status, 200);
            assert.equal((await call(saCookie, 'GET', '/attachments/2026-501/destroyed.pdf')).status, 200);
            assert.equal((await call(hbCookie, 'GET', '/attachments/2026-501/destroyed.pdf')).status, 403);
        } finally {
            child.kill('SIGTERM');
            await new Promise(resolve => child.once('exit', resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
