import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    INVALID_NOTIFICATION_EMAIL_MESSAGE,
    validateNotificationEmail,
} from '../shared/notificationEmail.js';
import {
    WATCHTOWER_NOTIFY_ENV_FILENAME,
    getWatchtowerNotifyEnvPath,
    syncWatchtowerNotifyEnvFile,
} from '../server/settings/watchtowerNotify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

async function loadOrgConfigDirect() {
    const src = fs.readFileSync(path.join(repoRoot, 'services/orgConfig.ts'), 'utf8');
    const patched = src.replace("from '../constants'", "from './constants.mjs'");
    const { outputText } = ts.transpileModule(patched, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgconfig-notify-'));
    fs.writeFileSync(path.join(tmpDir, 'constants.mjs'), `
export const TEAM_CODES = { '증진팀': 'JJ', '회복팀': 'HB' };
export const TEAMS_CONFIG = {};
`);
    const tmpFile = path.join(tmpDir, 'orgConfig.mjs');
    fs.writeFileSync(tmpFile, outputText);
    const mod = await import(pathToFileURL(tmpFile).href);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return mod;
}

const orgConfigMod = await loadOrgConfigDirect();

function stripYamlComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
        } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
            inDouble = !inDouble;
        } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
            return line.slice(0, i).trimEnd();
        }
    }
    if (inSingle || inDouble) {
        throw new Error(`Unclosed quote in YAML line: ${line}`);
    }
    return line.trimEnd();
}

function parseYamlScalar(raw) {
    const text = raw.trim();
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
        return text.slice(1, -1);
    }
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (text === 'null' || text === '~') return null;
    if (/^-?\d+$/.test(text)) return Number(text);
    return text;
}

function splitYamlKeyValue(text) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle && text[i - 1] !== '\\') inDouble = !inDouble;
        else if (ch === ':' && !inSingle && !inDouble && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
            return {
                key: parseYamlScalar(text.slice(0, i)),
                rest: text.slice(i + 1).trim(),
            };
        }
    }
    return null;
}

function parseYamlDocument(source) {
    const tokens = [];
    const rawLines = source.split(/\r?\n/);
    for (let idx = 0; idx < rawLines.length; idx++) {
        const raw = rawLines[idx];
        if (/^\t/.test(raw) || /^\s*\t/.test(raw)) {
            throw new Error(`YAML indentation cannot use tabs at line ${idx + 1}`);
        }
        const cleaned = stripYamlComment(raw);
        if (!cleaned.trim()) continue;
        const indent = cleaned.match(/^ */)[0].length;
        tokens.push({ lineNo: idx + 1, indent, text: cleaned.slice(indent) });
    }

    let pos = 0;

    function parseBlock(expectedIndent) {
        if (pos >= tokens.length || tokens[pos].indent < expectedIndent) {
            return null;
        }
        if (tokens[pos].indent !== expectedIndent) {
            throw new Error(`Unexpected YAML indentation at line ${tokens[pos].lineNo}`);
        }
        if (tokens[pos].text === '-' || tokens[pos].text.startsWith('- ')) {
            return parseSequence(expectedIndent);
        }
        return parseMapping(expectedIndent);
    }

    function parseSequence(seqIndent) {
        const items = [];
        while (pos < tokens.length && tokens[pos].indent === seqIndent) {
            const tok = tokens[pos];
            if (tok.text !== '-' && !tok.text.startsWith('- ')) {
                throw new Error(`Expected sequence item at line ${tok.lineNo}`);
            }
            const afterDash = tok.text.slice(1).trim();
            pos++;
            if (!afterDash) {
                items.push(parseBlock(tok.indent + 2));
                continue;
            }
            const inlineKv = splitYamlKeyValue(afterDash);
            if (inlineKv) {
                const obj = {};
                const childIndent = tok.indent + 2;
                if (inlineKv.rest) {
                    obj[inlineKv.key] = parseYamlScalar(inlineKv.rest);
                } else {
                    obj[inlineKv.key] = parseBlock(childIndent);
                }
                while (pos < tokens.length && tokens[pos].indent === childIndent && !tokens[pos].text.startsWith('- ')) {
                    const nextKv = splitYamlKeyValue(tokens[pos].text);
                    if (!nextKv) {
                        throw new Error(`Invalid mapping entry at line ${tokens[pos].lineNo}`);
                    }
                    if (Object.prototype.hasOwnProperty.call(obj, nextKv.key)) {
                        throw new Error(`Duplicate YAML key "${nextKv.key}" at line ${tokens[pos].lineNo}`);
                    }
                    pos++;
                    if (nextKv.rest) {
                        obj[nextKv.key] = parseYamlScalar(nextKv.rest);
                    } else if (pos < tokens.length && tokens[pos].indent > childIndent) {
                        obj[nextKv.key] = parseBlock(tokens[pos].indent);
                    } else {
                        obj[nextKv.key] = null;
                    }
                }
                items.push(obj);
            } else {
                items.push(parseYamlScalar(afterDash));
            }
        }
        return items;
    }

    function parseMapping(mapIndent) {
        const map = {};
        while (pos < tokens.length && tokens[pos].indent === mapIndent) {
            const tok = tokens[pos];
            if (tok.text === '-' || tok.text.startsWith('- ')) {
                throw new Error(`Unexpected sequence item inside mapping at line ${tok.lineNo}`);
            }
            const kv = splitYamlKeyValue(tok.text);
            if (!kv) {
                throw new Error(`Expected key: value at line ${tok.lineNo}`);
            }
            if (Object.prototype.hasOwnProperty.call(map, kv.key)) {
                throw new Error(`Duplicate YAML key "${kv.key}" at line ${tok.lineNo}`);
            }
            pos++;
            if (kv.rest) {
                map[kv.key] = parseYamlScalar(kv.rest);
            } else if (pos < tokens.length && tokens[pos].indent >= mapIndent) {
                if (tokens[pos].indent === mapIndent && (tokens[pos].text === '-' || tokens[pos].text.startsWith('- '))) {
                    map[kv.key] = parseSequence(mapIndent);
                } else if (tokens[pos].indent > mapIndent) {
                    map[kv.key] = parseBlock(tokens[pos].indent);
                } else {
                    map[kv.key] = null;
                }
            } else {
                map[kv.key] = null;
            }
        }
        return map;
    }

    const doc = tokens.length === 0 ? {} : parseBlock(tokens[0].indent);
    if (pos !== tokens.length) {
        throw new Error(`Unconsumed YAML content at line ${tokens[pos].lineNo}`);
    }
    return doc;
}

function tryParseWithPyYaml(filePath) {
    const py = spawnSync(
        'python3',
        ['-c', 'import json, sys, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))', filePath],
        { encoding: 'utf8' },
    );
    if (py.status !== 0) return null;
    return JSON.parse(py.stdout);
}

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

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/settings`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not start on port ${port}`);
}

describe('validateNotificationEmail', () => {
    it('accepts valid email addresses and trims surrounding spaces', () => {
        assert.deepEqual(validateNotificationEmail('admin@example.com'), {
            ok: true,
            email: 'admin@example.com',
        });
        assert.deepEqual(validateNotificationEmail('  staff.alert+nas@mail.icheon.go.kr  '), {
            ok: true,
            email: 'staff.alert+nas@mail.icheon.go.kr',
        });
    });

    it('treats empty or whitespace-only input as valid clear request', () => {
        assert.deepEqual(validateNotificationEmail(''), { ok: true, email: '' });
        assert.deepEqual(validateNotificationEmail('   '), { ok: true, email: '' });
    });

    it('rejects malformed addresses, non-strings, and env injection characters', () => {
        const invalidInputs = [
            'not-an-email',
            '@example.com',
            'admin@',
            'admin@localhost',
            'admin@.com',
            'admin@example.',
            'admin..two@example.com',
            'admin@a.b',
            'admin@exam ple.com',
            'admin@example.com\nWATCHTOWER_CLEANUP=true',
            'admin"quote@example.com',
            'admin$var@example.com',
            'admin#comment@example.com',
            null,
            123,
            ['admin@example.com'],
        ];
        for (const bad of invalidInputs) {
            const res = validateNotificationEmail(bad);
            assert.equal(res.ok, false, `expected invalid for ${String(bad)}`);
            assert.equal(res.error, INVALID_NOTIFICATION_EMAIL_MESSAGE);
        }
    });
});

describe('syncWatchtowerNotifyEnvFile & orgConfig notificationEmail', () => {
    it('writes single env line, updates it atomically, and deletes file when cleared', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-notify-unit-'));
        try {
            const envPath = getWatchtowerNotifyEnvPath(tmpDir);
            assert.equal(path.basename(envPath), WATCHTOWER_NOTIFY_ENV_FILENAME);
            assert.equal(fs.existsSync(envPath), false);

            const first = syncWatchtowerNotifyEnvFile(tmpDir, '  notify-one@example.org ');
            assert.equal(first.written, true);
            assert.equal(
                fs.readFileSync(envPath, 'utf8'),
                'WATCHTOWER_NOTIFICATION_EMAIL_TO=notify-one@example.org\n',
            );

            syncWatchtowerNotifyEnvFile(tmpDir, 'notify-two@example.org');
            assert.equal(
                fs.readFileSync(envPath, 'utf8'),
                'WATCHTOWER_NOTIFICATION_EMAIL_TO=notify-two@example.org\n',
            );

            const cleared = syncWatchtowerNotifyEnvFile(tmpDir, '   ');
            assert.equal(cleared.written, false);
            assert.equal(fs.existsSync(envPath), false);

            const clearedAgain = syncWatchtowerNotifyEnvFile(tmpDir, '');
            assert.equal(clearedAgain.written, false);
            assert.equal(fs.existsSync(envPath), false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('throws when env file cannot be written and leaves no temporary files behind', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-notify-fail-'));
        try {
            const envPath = getWatchtowerNotifyEnvPath(tmpDir);
            fs.mkdirSync(envPath);
            assert.throws(() => {
                syncWatchtowerNotifyEnvFile(tmpDir, 'admin@example.org');
            });
            const remaining = fs.readdirSync(tmpDir);
            assert.deepEqual(remaining, [WATCHTOWER_NOTIFY_ENV_FILENAME]);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('normalizes missing notificationEmail on legacy settings to empty string in orgConfig', () => {
        const legacyFull = orgConfigMod.sanitizeOrgSettings({
            orgName: '이천센터',
            orgShortName: '이천',
            teams: [{ name: '증진팀', code: 'JJ' }],
        });
        assert.equal(legacyFull.notificationEmail, '');

        const legacyMinimal = orgConfigMod.sanitizeOrgSettings({
            orgName: '이천센터',
            setupCompleted: true,
        });
        assert.equal(legacyMinimal.notificationEmail, '');

        const withEmail = orgConfigMod.sanitizeOrgSettings({
            orgName: '이천센터',
            teams: [{ name: '증진팀', code: 'JJ' }],
            notificationEmail: '  ops@example.org ',
        });
        assert.equal(withEmail.notificationEmail, 'ops@example.org');
    });
});

describe('server /api/settings notificationEmail & watchtower-notify.env integration', () => {
    it('handles legacy Settings.json, enforces admin auth, syncs watchtower-notify.env, and fails closed on write error', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-wt-notify-'));
        const users = [
            {
                id: 'admin-test',
                username: 'admin',
                password: 'TestPassword1!',
                name: '관리자',
                role: 'admin',
                department: '증진팀',
                status: 'active',
            },
            {
                id: 'staff-test',
                username: 'staff',
                password: 'StaffPassword1!',
                name: '직원',
                role: 'user',
                department: '증진팀',
                status: 'active',
            },
        ];
        const legacySettings = {
            orgName: '테스트센터',
            orgShortName: '테스트',
            region: '이천',
            setupCompleted: true,
            teams: [{ name: '증진팀', code: 'JJ' }],
            subTeams: [],
            subTeamParent: '',
            regions: [],
            referralPaths: ['기타'],
        };
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Settings.json'), JSON.stringify(legacySettings, null, 2));

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir },
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const envPath = getWatchtowerNotifyEnvPath(tmpDataDir);

            const publicRes = await fetch(`${origin}/api/settings`);
            assert.equal(publicRes.status, 200);
            const publicJson = await publicRes.json();
            assert.equal(Object.prototype.hasOwnProperty.call(publicJson, 'notificationEmail'), false);

            const staffLogin = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'staff', password: 'StaffPassword1!' }),
            });
            assert.equal(staffLogin.status, 200);
            const staffCookie = (staffLogin.headers.get('set-cookie') || '').split(';')[0];

            const forbiddenPut = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: staffCookie },
                body: JSON.stringify({ notificationEmail: 'staff@example.org' }),
            });
            assert.equal(forbiddenPut.status, 403);
            assert.equal(fs.existsSync(envPath), false);

            const adminLogin = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'admin', password: 'TestPassword1!' }),
            });
            assert.equal(adminLogin.status, 200);
            const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
            const adminHeaders = {
                'Content-Type': 'application/json',
                Origin: origin,
                Cookie: adminCookie,
            };

            const initialGet = await fetch(`${origin}/api/settings`, { headers: adminHeaders });
            assert.equal(initialGet.status, 200);
            const initialSettings = await initialGet.json();
            assert.equal(initialSettings.notificationEmail, '');

            const invalidPut = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: JSON.stringify({ notificationEmail: 'bad-email-format' }),
            });
            assert.equal(invalidPut.status, 400);
            const invalidJson = await invalidPut.json();
            assert.equal(invalidJson.error, INVALID_NOTIFICATION_EMAIL_MESSAGE);
            assert.equal(fs.existsSync(envPath), false);

            const savePut = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: JSON.stringify({ notificationEmail: '  alert-admin@example.org  ' }),
            });
            assert.equal(savePut.status, 200);
            const savedJson = await savePut.json();
            assert.equal(savedJson.settings.notificationEmail, 'alert-admin@example.org');
            assert.equal(
                fs.readFileSync(envPath, 'utf8'),
                'WATCHTOWER_NOTIFICATION_EMAIL_TO=alert-admin@example.org\n',
            );

            const unrelatedPut = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: JSON.stringify({ homeWorkQueueVisible: false }),
            });
            assert.equal(unrelatedPut.status, 200);
            assert.equal(
                fs.readFileSync(envPath, 'utf8'),
                'WATCHTOWER_NOTIFICATION_EMAIL_TO=alert-admin@example.org\n',
            );

            const clearPut = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: JSON.stringify({ notificationEmail: '' }),
            });
            assert.equal(clearPut.status, 200);
            const clearedJson = await clearPut.json();
            assert.equal(clearedJson.settings.notificationEmail, '');
            assert.equal(fs.existsSync(envPath), false);

            fs.mkdirSync(envPath);
            const failingPut = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: JSON.stringify({ notificationEmail: 'BlockedWrite@example.org' }),
            });
            assert.equal(failingPut.status, 500);
            const afterFailGet = await fetch(`${origin}/api/settings`, { headers: adminHeaders });
            const afterFailSettings = await afterFailGet.json();
            assert.equal(afterFailSettings.notificationEmail, '');
            const diskSettings = JSON.parse(fs.readFileSync(path.join(tmpDataDir, 'Settings.json'), 'utf8'));
            assert.equal(diskSettings.notificationEmail, '');
        } finally {
            child.kill('SIGTERM');
            await new Promise((r) => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});

describe('docker-compose.yml and docker-compose.deploy.yml watchtower env_file contract', () => {
    const composeCases = [
        {
            filename: 'docker-compose.yml',
            appService: 'app',
            expectedEnvFilePath: '/volume2/docker/imhc/app/data/watchtower-notify.env',
        },
        {
            filename: 'docker-compose.deploy.yml',
            appService: 'referral',
            expectedEnvFilePath: './data/watchtower-notify.env',
        },
    ];

    for (const { filename, appService, expectedEnvFilePath } of composeCases) {
        it(`parses ${filename} as valid YAML, wires optional watchtower-notify.env matching /app/data mount, and omits EMAIL_TO from environment`, () => {
            const fullPath = path.join(repoRoot, filename);
            const raw = fs.readFileSync(fullPath, 'utf8');
            const parsed = parseYamlDocument(raw);

            const pyParsed = tryParseWithPyYaml(fullPath);
            if (pyParsed !== null) {
                assert.deepEqual(parsed, pyParsed);
            }

            const appSvc = parsed?.services?.[appService];
            assert.ok(appSvc, `${filename} must define services.${appService}`);
            const dataVolume = (appSvc.volumes || []).find(
                (entry) => typeof entry === 'string' && entry.split(':')[1] === '/app/data',
            );
            assert.ok(dataVolume, `${filename} ${appService} must mount /app/data`);
            const hostDataDir = dataVolume.split(':')[0];

            const watchtower = parsed?.services?.watchtower;
            assert.ok(watchtower, `${filename} must define services.watchtower`);
            assert.deepEqual(watchtower.env_file, [
                {
                    path: expectedEnvFilePath,
                    required: false,
                },
            ]);
            assert.equal(expectedEnvFilePath, `${hostDataDir}/${WATCHTOWER_NOTIFY_ENV_FILENAME}`);

            for (const envEntry of watchtower.environment || []) {
                assert.equal(
                    String(envEntry).includes('WATCHTOWER_NOTIFICATION_EMAIL_TO'),
                    false,
                    `${filename} watchtower.environment must not override WATCHTOWER_NOTIFICATION_EMAIL_TO`,
                );
            }
            assert.equal(
                raw.includes('WATCHTOWER_NOTIFICATION_EMAIL_TO='),
                false,
                `${filename} must not keep commented WATCHTOWER_NOTIFICATION_EMAIL_TO= template lines`,
            );
        });
    }
});
