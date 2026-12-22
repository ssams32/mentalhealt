import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    DEFAULT_WATCHTOWER_API_URL,
    WATCHTOWER_UPDATE_CODES,
    isPlaceholderWatchtowerToken,
    resolveWatchtowerConfig,
} from '../server/system/watchtowerUpdate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`server did not start on port ${port}`);
}

function createSeedDataDir(prefix) {
    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const users = [
        {
            id: 'admin-test',
            username: 'admin',
            password: 'AdminPassword1!',
            name: '김○○',
            role: 'admin',
            team: '증진팀',
            department: '증진팀',
            status: 'active',
        },
        {
            id: 'manager-test',
            username: 'manager',
            password: 'ManagerPassword1!',
            name: '이○○',
            role: 'manager',
            team: '증진팀',
            department: '증진팀',
            status: 'active',
        },
        {
            id: 'staff-test',
            username: 'staff',
            password: 'StaffPassword1!',
            name: '박○○',
            role: 'user',
            team: '증진팀',
            department: '증진팀',
            status: 'active',
        },
    ];
    const settings = {
        orgName: '가짜테스트정신건강복지센터',
        orgShortName: '테스트센터',
        region: '가짜시',
        setupCompleted: true,
        teams: [{ name: '증진팀', code: 'JJ' }],
        subTeams: [],
        subTeamParent: '',
        regions: [],
        referralPaths: ['기타'],
    };
    fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(users, null, 2));
    fs.writeFileSync(path.join(tmpDataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
    return tmpDataDir;
}

function spawnBackendServer(port, tmpDataDir, extraEnv = {}) {
    const baseEnv = { ...process.env };
    delete baseEnv.WATCHTOWER_API_URL;
    delete baseEnv.WATCHTOWER_API_TOKEN;
    delete baseEnv.WATCHTOWER_API_TIMEOUT_MS;
    return spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
        cwd: repoRoot,
        env: {
            ...baseEnv,
            PORT: String(port),
            DATA_DIR: tmpDataDir,
            ATTACHMENTS_DIR: path.join(tmpDataDir, 'attachments'),
            PRIVATE_AUDIO_DIR: path.join(tmpDataDir, 'private-audio'),
            SURVEY_TRACK_A_MODE: 'mock',
            ...extraEnv,
        },
        stdio: 'ignore',
    });
}

async function stopBackendServer(child, tmpDataDir) {
    if (child && child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise((resolve) => child.once('exit', resolve));
    }
    if (tmpDataDir) {
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
}

async function loginAndGetCookie(origin, username, password) {
    const res = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') || '').split(';')[0];
}

describe('resolveWatchtowerConfig & placeholder token defense', () => {
    it('defaults WATCHTOWER_API_URL to http://watchtower:8080, rejects placeholder tokens, and never exposes token', () => {
        assert.equal(isPlaceholderWatchtowerToken(''), true);
        assert.equal(isPlaceholderWatchtowerToken('   '), true);
        assert.equal(isPlaceholderWatchtowerToken('여기에_생성한_토큰_입력'), true);
        assert.equal(isPlaceholderWatchtowerToken('changeme'), true);
        assert.equal(isPlaceholderWatchtowerToken('<token>'), true);
        assert.equal(isPlaceholderWatchtowerToken('synthetic-test-token-1234'), false);

        const unconfigured = resolveWatchtowerConfig({});
        assert.equal(unconfigured.configured, false);
        assert.equal(unconfigured.hasToken, false);
        assert.equal(unconfigured.apiUrl, DEFAULT_WATCHTOWER_API_URL);
        assert.equal(Object.prototype.hasOwnProperty.call(unconfigured, 'token'), false);

        const configured = resolveWatchtowerConfig({
            WATCHTOWER_API_URL: 'http://watchtower:8080///',
            WATCHTOWER_API_TOKEN: 'synthetic-test-token-1234',
        });
        assert.equal(configured.configured, true);
        assert.equal(configured.apiUrl, 'http://watchtower:8080');
        assert.equal(JSON.stringify(configured).includes('synthetic-test-token-1234'), false);

        const badUrl = resolveWatchtowerConfig({
            WATCHTOWER_API_URL: 'ftp://watchtower:8080',
            WATCHTOWER_API_TOKEN: 'synthetic-test-token-1234',
        });
        assert.equal(badUrl.configured, false);
        assert.equal(badUrl.urlValid, false);
    });
});

describe('/api/system/manual-update auth, unconfigured guidance, and Watchtower integration', () => {
    it('blocks unauthenticated, staff, and manager users and returns NAS setup guidance when token is missing', async () => {
        const port = await getFreePort();
        const tmpDataDir = createSeedDataDir('mh-manual-update-unconf-');
        const child = spawnBackendServer(port, tmpDataDir);

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;

            const unauthGet = await fetch(`${origin}/api/system/manual-update`);
            assert.equal(unauthGet.status, 401);

            const unauthPost = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
            });
            assert.equal(unauthPost.status, 401);

            const staffCookie = await loginAndGetCookie(origin, 'staff', 'StaffPassword1!');
            const staffGet = await fetch(`${origin}/api/system/manual-update`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(staffGet.status, 403);

            const staffPost = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: staffCookie },
            });
            assert.equal(staffPost.status, 403);

            const managerCookie = await loginAndGetCookie(origin, 'manager', 'ManagerPassword1!');
            const managerGet = await fetch(`${origin}/api/system/manual-update`, {
                headers: { Cookie: managerCookie },
            });
            assert.equal(managerGet.status, 403);

            const managerPost = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: managerCookie },
            });
            assert.equal(managerPost.status, 403);

            const adminCookie = await loginAndGetCookie(origin, 'admin', 'AdminPassword1!');
            const adminGet = await fetch(`${origin}/api/system/manual-update`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(adminGet.status, 200);
            const statusBody = await adminGet.json();
            assert.equal(statusBody.configured, false);
            assert.equal(statusBody.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_TOKEN_MISSING);
            assert.equal(statusBody.apiUrl, 'http://watchtower:8080');
            assert.match(statusBody.message, /NAS 설정이 필요합니다/);

            const adminPost = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: adminCookie },
            });
            assert.equal(adminPost.status, 503);
            const triggerBody = await adminPost.json();
            assert.equal(triggerBody.success, false);
            assert.equal(triggerBody.configured, false);
            assert.equal(triggerBody.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_TOKEN_MISSING);
            assert.match(triggerBody.error, /NAS 설정이 필요합니다/);
        } finally {
            await stopBackendServer(child, tmpDataDir);
        }
    });

    it('handles fake Watchtower success, 401/429/500 errors, concurrency lock, timeout, and connection refusal without crashing', async () => {
        const syntheticToken = 'synthetic-fake-wt-token-for-unit-test';
        const receivedRequests = [];
        let fakeMode = 'ok';
        let notifySlowEntered = null;
        let releaseSlowResponse = null;

        const fakeWatchtower = http.createServer((req, res) => {
            req.resume();
            receivedRequests.push({
                method: req.method,
                url: req.url,
                authorization: req.headers.authorization || '',
            });

            if (fakeMode === 'timeout') {
                const timer = setTimeout(() => {
                    if (!res.writableEnded) {
                        res.writeHead(200);
                        res.end();
                    }
                }, 6000);
                req.once('close', () => clearTimeout(timer));
                return;
            }

            if (fakeMode === 'slow_ok') {
                if (notifySlowEntered) notifySlowEntered();
                releaseSlowResponse = () => {
                    if (!res.writableEnded) {
                        res.writeHead(200, { 'Content-Type': 'text/plain' });
                        res.end('ok');
                    }
                };
                return;
            }

            if (fakeMode === 'unauthorized') {
                res.writeHead(401, { 'Content-Type': 'text/plain' });
                res.end('Unauthorized');
                return;
            }

            if (fakeMode === 'busy') {
                res.writeHead(429, { 'Content-Type': 'text/plain' });
                res.end('Update already running');
                return;
            }

            if (fakeMode === 'server_error') {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end('Watchtower failure');
                return;
            }

            if (req.headers.authorization !== `Bearer ${syntheticToken}`) {
                res.writeHead(401, { 'Content-Type': 'text/plain' });
                res.end('Bad token');
                return;
            }

            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('Update completed');
        });

        await new Promise((resolve) => fakeWatchtower.listen(0, '127.0.0.1', resolve));
        const wtAddr = fakeWatchtower.address();
        const wtPort = typeof wtAddr === 'object' && wtAddr ? wtAddr.port : 0;

        const port = await getFreePort();
        const tmpDataDir = createSeedDataDir('mh-manual-update-wt-');
        const child = spawnBackendServer(port, tmpDataDir, {
            WATCHTOWER_API_URL: `http://127.0.0.1:${wtPort}`,
            WATCHTOWER_API_TOKEN: syntheticToken,
            WATCHTOWER_API_TIMEOUT_MS: '2500',
        });

        let fakeClosed = false;
        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const adminCookie = await loginAndGetCookie(origin, 'admin', 'AdminPassword1!');
            const adminHeaders = {
                'Content-Type': 'application/json',
                Origin: origin,
                Cookie: adminCookie,
            };

            const statusRes = await fetch(`${origin}/api/system/manual-update`, { headers: adminHeaders });
            assert.equal(statusRes.status, 200);
            const statusText = await statusRes.text();
            assert.equal(statusText.includes(syntheticToken), false);
            const statusJson = JSON.parse(statusText);
            assert.equal(statusJson.configured, true);
            assert.equal(statusJson.code, WATCHTOWER_UPDATE_CODES.READY);

            fakeMode = 'ok';
            const okRes = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(okRes.status, 200);
            const okText = await okRes.text();
            assert.equal(okText.includes(syntheticToken), false);
            const okJson = JSON.parse(okText);
            assert.equal(okJson.success, true);
            assert.equal(okJson.code, WATCHTOWER_UPDATE_CODES.UPDATE_TRIGGERED);
            assert.ok(okJson.requestedAt);
            assert.equal(receivedRequests.length, 1);
            assert.equal(receivedRequests[0].method, 'POST');
            assert.equal(receivedRequests[0].url, '/v1/update');
            assert.equal(receivedRequests[0].authorization, `Bearer ${syntheticToken}`);

            const activityRes = await fetch(`${origin}/api/activity`, { headers: adminHeaders });
            assert.equal(activityRes.status, 200);
            const activityJson = await activityRes.json();
            assert.equal(
                (activityJson.entries || []).some(
                    (entry) => entry.menu === '시스템 업데이트' && entry.action === '수동 업데이트 확인·적용 요청'
                ),
                true
            );

            fakeMode = 'unauthorized';
            const authFailRes = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(authFailRes.status, 502);
            const authFailJson = await authFailRes.json();
            assert.equal(authFailJson.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_AUTH_FAILED);
            assert.match(authFailJson.error, /인증에 실패/);
            assert.equal(JSON.stringify(authFailJson).includes(syntheticToken), false);

            fakeMode = 'busy';
            const busyRes = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(busyRes.status, 429);
            const busyJson = await busyRes.json();
            assert.equal(busyJson.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_BUSY);

            fakeMode = 'server_error';
            const errRes = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(errRes.status, 502);
            const errJson = await errRes.json();
            assert.equal(errJson.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_HTTP_ERROR);

            fakeMode = 'slow_ok';
            const slowEnteredPromise = new Promise((resolve) => {
                notifySlowEntered = resolve;
            });
            const firstConcurrentPromise = fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            await slowEnteredPromise;
            const secondConcurrent = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(secondConcurrent.status, 409);
            const conflictJson = await secondConcurrent.json();
            assert.equal(conflictJson.code, WATCHTOWER_UPDATE_CODES.UPDATE_ALREADY_IN_PROGRESS);
            releaseSlowResponse();
            const firstConcurrent = await firstConcurrentPromise;
            assert.equal(firstConcurrent.status, 200);

            fakeMode = 'timeout';
            const timeoutRes = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(timeoutRes.status, 504);
            const timeoutJson = await timeoutRes.json();
            assert.equal(timeoutJson.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_TIMEOUT);

            await new Promise((resolve) => fakeWatchtower.close(resolve));
            fakeClosed = true;

            const unreachableRes = await fetch(`${origin}/api/system/manual-update`, {
                method: 'POST',
                headers: adminHeaders,
            });
            assert.equal(unreachableRes.status, 502);
            const unreachableJson = await unreachableRes.json();
            assert.equal(unreachableJson.code, WATCHTOWER_UPDATE_CODES.WATCHTOWER_UNREACHABLE);

            const healthAfterFailures = await fetch(`${origin}/api/health`);
            assert.equal(healthAfterFailures.status, 200);
        } finally {
            if (!fakeClosed) {
                await new Promise((resolve) => fakeWatchtower.close(resolve));
            }
            await stopBackendServer(child, tmpDataDir);
        }
    });
});

function simulateComposeInterpolation(template, vars = {}) {
    return template.replace(/\$\{([A-Z0-9_]+)(?::([+-])([^}]*))?\}/g, (_full, name, op, operand = '') => {
        const val = typeof vars[name] === 'string' ? vars[name] : '';
        if (op === '+') {
            return val.length > 0 ? operand : '';
        }
        if (op === '-') {
            return val.length > 0 ? val : operand;
        }
        return val;
    });
}

function resolvePwshBinary() {
    const candidates = [
        process.env.PWSH_BIN,
        '/home/hatch/workspace/.tools/pwsh/pwsh',
        'pwsh',
    ].filter(Boolean);
    for (const bin of candidates) {
        const probe = spawnSync(bin, ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
            encoding: 'utf8',
        });
        if (probe.status === 0) {
            return bin;
        }
    }
    return null;
}

describe('compose files, .env.example, and admin UI manual update contract', () => {
    it('wires WATCHTOWER_API_URL/TOKEN conditionally so Watchtower stays alive without unauthenticated API when token is absent', () => {
        const composeMain = fs.readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
        const composeDeploy = fs.readFileSync(path.join(repoRoot, 'docker-compose.deploy.yml'), 'utf8');
        const envExample = fs.readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
        const panelSrc = fs.readFileSync(path.join(repoRoot, 'components/accounts/SystemManualUpdatePanel.tsx'), 'utf8');

        for (const compose of [composeMain, composeDeploy]) {
            assert.match(compose, /WATCHTOWER_API_URL=\$\{WATCHTOWER_API_URL:-http:\/\/watchtower:8080\}/);
            assert.match(compose, /WATCHTOWER_API_TOKEN=\$\{WATCHTOWER_API_TOKEN:-\}/);
            assert.match(compose, /WATCHTOWER_HTTP_API_TOKEN=\$\{WATCHTOWER_API_TOKEN:-\}/);
            assert.match(
                compose,
                /\$\{WATCHTOWER_API_TOKEN:\+--http-api-update --http-api-periodic-polls\}/,
                'HTTP API flags must be gated on non-empty WATCHTOWER_API_TOKEN'
            );
        }

        const deployCmdMatch = composeDeploy.match(/^\s*command:\s*(.+)$/m);
        assert.ok(deployCmdMatch, 'docker-compose.deploy.yml must define watchtower command');
        const deployCmdTemplate = deployCmdMatch[1].trim();

        const withoutTokenCmd = simulateComposeInterpolation(deployCmdTemplate, {}).replace(/\s+/g, ' ').trim();
        assert.equal(withoutTokenCmd, '--schedule "0 0 0 * * *" referral-system');
        assert.equal(withoutTokenCmd.includes('--http-api-update'), false);

        const emptyTokenCmd = simulateComposeInterpolation(deployCmdTemplate, { WATCHTOWER_API_TOKEN: '' })
            .replace(/\s+/g, ' ')
            .trim();
        assert.equal(emptyTokenCmd, '--schedule "0 0 0 * * *" referral-system');

        const withTokenCmd = simulateComposeInterpolation(deployCmdTemplate, {
            WATCHTOWER_API_TOKEN: 'synthetic-token-present',
        })
            .replace(/\s+/g, ' ')
            .trim();
        assert.equal(
            withTokenCmd,
            '--schedule "0 0 0 * * *" --http-api-update --http-api-periodic-polls referral-system'
        );

        assert.match(composeDeploy, /openssl rand -hex 32/);
        assert.match(envExample, /^WATCHTOWER_API_URL=http:\/\/watchtower:8080$/m);
        assert.match(envExample, /^WATCHTOWER_API_TOKEN=$/m);

        assert.match(panelSrc, /import\s*\{[^}]*\bAPP_VERSION\b[^}]*\}\s*from\s*'\.\.\/\.\.\/utils\/releaseNotes'/);
        assert.match(panelSrc, /지금 업데이트 확인·적용/);
        assert.match(panelSrc, /업데이트가 있으면 잠시 끊겼다 다시 연결됩니다/);
        assert.match(panelSrc, /NAS 설정이 필요합니다/);
        assert.match(panelSrc, /openssl rand -hex 32/);
    });
});

describe('Windows one-click installer WATCHTOWER_API_TOKEN generation, preservation, and non-disclosure', () => {
    it('auto-generates WATCHTOWER_API_TOKEN in .env, preserves existing token across reinstall/update, and never outputs token', () => {
        const pwshBin = resolvePwshBinary();
        assert.ok(pwshBin, 'pwsh binary is required to verify install-windows.ps1');
        const ps1Path = path.join(repoRoot, 'installer/windows/install-windows.ps1');
        const composeB64 = fs.readFileSync(path.join(repoRoot, 'docker-compose.deploy.yml')).toString('base64');
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-manual-update-win-'));

        try {
            const freshDir = path.join(tmpRoot, 'fresh-install');
            const presetDir = path.join(tmpRoot, 'preset-install');
            fs.mkdirSync(presetDir, { recursive: true });
            const presetToken = 'synthetic-preset-watchtower-token-unchanged';
            fs.writeFileSync(
                path.join(presetDir, '.env'),
                `WATCHTOWER_NOTIFICATIONS_HOSTNAME=synthetic-host\nWATCHTOWER_API_TOKEN=${presetToken}\n`,
                'utf8'
            );

            const psScript = `
. '${ps1Path.replace(/'/g, "''")}'
$rawComposeBytes = [Convert]::FromBase64String('${composeB64}')
function New-TestSystem {
    return @{
        IsAdmin = { return $true }
        EnsureDirectory = { param($p) if (-not (Test-Path -LiteralPath $p)) { [void](New-Item -ItemType Directory -Path $p -Force) } }
        CopySelfToInstallDir = { param($s, $t) }
        GetFreeDiskGb = { param($p) return 40.0 }
        FindDocker = { return @{ Installed = $true; DockerCli = 'mock-docker'; DockerDesktopExe = '' } }
        RegisterRebootResume = { param($t) }
        ClearRebootResume = { param($t) }
        DownloadDockerInstaller = { param($u, $d) }
        LaunchDockerInstaller = { param($p) return @{ ExitCode = 0 } }
        OpenUrl = { param($u) }
        StartDockerDesktop = { param($e) }
        GetDockerEngineState = { param($c) return @{ Ready = $true; OSType = 'linux'; RawOutput = 'linux' } }
        ConfigureAutoStartAndFirewall = { param($e, $port) }
        IsReferralContainerRunning = { param($c) return $false }
        TestPortInUse = { param($port) return @{ InUse = $false; ProcessName = ''; ProcessId = 0 } }
        DownloadComposeBytes = { param($u) return $rawComposeBytes }
        InvokeComposePull = { param($c, $f) return @{ ExitCode = 0; Output = 'Pulled' } }
        InvokeComposeUp = { param($c, $files, $pw) return @{ ExitCode = 0; Output = 'Started' } }
        WaitHttpReady = { param($u, $t) return $true }
        GetLocalLanIp = { return '192.168.0.10' }
        SleepSeconds = { param($s) }
        ReadLine = { param($prompt) return '' }
    }
}

$freshDir = '${freshDir.replace(/'/g, "''")}'
$sys1 = New-TestSystem
$exit1 = Invoke-ReferralWindowsInstall -System $sys1 -TargetInstallDir $freshDir -SkipPause $true
$tokenAfterFirst = Read-WatchtowerApiTokenFromEnvFile -TargetInstallDir $freshDir

$dataDir = Join-Path $freshDir 'data'
[void](New-Item -ItemType Directory -Path $dataDir -Force)
[System.IO.File]::WriteAllText((Join-Path $dataDir 'Users.json'), '[{"id":"admin","username":"admin"}]', (New-Object System.Text.UTF8Encoding($false)))

$sys2 = New-TestSystem
$sys2.IsReferralContainerRunning = { param($c) return $true }
$exit2 = Invoke-ReferralWindowsInstall -System $sys2 -TargetInstallDir $freshDir -SkipPause $true
$tokenAfterReinstall = Read-WatchtowerApiTokenFromEnvFile -TargetInstallDir $freshDir

$sysFail = New-TestSystem
$sysFail.InvokeComposeUp = {
    param($c, $files, $pw)
    $cur = Read-WatchtowerApiTokenFromEnvFile -TargetInstallDir $freshDir
    return @{ ExitCode = 1; Output = ("compose failed with token " + $cur) }
}
$exitFail = Invoke-ReferralWindowsInstall -System $sysFail -TargetInstallDir $freshDir -SkipPause $true

$presetDir = '${presetDir.replace(/'/g, "''")}'
$sysPreset = New-TestSystem
$exitPreset = Invoke-ReferralWindowsInstall -System $sysPreset -TargetInstallDir $presetDir -SkipPause $true
$tokenAfterPreset = Read-WatchtowerApiTokenFromEnvFile -TargetInstallDir $presetDir

Write-Host '===WT_WIN_TEST_JSON==='
[PSCustomObject]@{
    Exit1               = $exit1
    Exit2               = $exit2
    ExitFail            = $exitFail
    ExitPreset          = $exitPreset
    TokenAfterFirst     = $tokenAfterFirst
    TokenAfterReinstall = $tokenAfterReinstall
    TokenAfterPreset    = $tokenAfterPreset
} | ConvertTo-Json -Compress
`;

            const run = spawnSync(pwshBin, ['-NoLogo', '-NoProfile', '-Command', psScript], {
                encoding: 'utf8',
                maxBuffer: 10 * 1024 * 1024,
            });
            assert.equal(run.status, 0, `pwsh failed: ${run.stderr}\n${run.stdout}`);
            const [consoleOut, jsonPart] = run.stdout.split('===WT_WIN_TEST_JSON===');
            const parsed = JSON.parse(jsonPart.trim());

            assert.equal(parsed.Exit1, 0);
            assert.equal(parsed.Exit2, 0);
            assert.equal(parsed.ExitFail, 15);
            assert.equal(parsed.ExitPreset, 0);

            assert.match(parsed.TokenAfterFirst, /^[0-9a-f]{64}$/);
            assert.equal(isPlaceholderWatchtowerToken(parsed.TokenAfterFirst), false);
            assert.equal(parsed.TokenAfterReinstall, parsed.TokenAfterFirst);
            assert.equal(parsed.TokenAfterPreset, presetToken);

            const presetEnvAfter = fs.readFileSync(path.join(presetDir, '.env'), 'utf8');
            assert.ok(presetEnvAfter.includes('WATCHTOWER_NOTIFICATIONS_HOSTNAME=synthetic-host'));
            assert.ok(presetEnvAfter.includes(`WATCHTOWER_API_TOKEN=${presetToken}`));

            assert.equal(consoleOut.includes(parsed.TokenAfterFirst), false, 'Generated token must never appear in console output');
            assert.equal(consoleOut.includes(presetToken), false, 'Existing token must never appear in console output');
            assert.equal(run.stderr.includes(parsed.TokenAfterFirst), false);
            assert.equal(run.stderr.includes(presetToken), false);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
