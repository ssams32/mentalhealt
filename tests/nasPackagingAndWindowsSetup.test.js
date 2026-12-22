import { spawn, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function getFreePort(host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, host, () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(baseUrl) {
    for (let i = 0; i < 120; i += 1) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`server failed to become healthy at ${baseUrl}`);
}

async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            resolve();
        }, 4000);
        child.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
        try { child.kill('SIGTERM'); } catch {
            clearTimeout(timer);
            resolve();
        }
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

function findNonLoopbackIpv4() {
    const nics = os.networkInterfaces();
    for (const entries of Object.values(nics)) {
        for (const info of entries || []) {
            if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
                return info.address;
            }
        }
    }
    return null;
}

describe('#23 NAS deployment packaging scripts copy shared/ and pass packaged server boot smoke test', () => {
    it('packages shared/ in make_deploy_package.sh, boots server.js from isolated package folder, and reproduces ERR_MODULE_NOT_FOUND when shared/ is missing', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-nas-pkg-sh-'));
        const distSrc = path.join(tmpRoot, 'dummy-dist');
        const targetDir = path.join(tmpRoot, 'IMHC_UPDATE_FINAL');
        const zipFile = path.join(tmpRoot, 'IMHC_UPDATE_FINAL.zip');
        fs.mkdirSync(distSrc, { recursive: true });
        fs.writeFileSync(path.join(distSrc, 'index.html'), '<!doctype html><html><body>ok</body></html>');

        let serverChild = null;
        try {
            const pkgRun = spawnSync('bash', [path.join(repoRoot, 'scripts/make_deploy_package.sh')], {
                cwd: repoRoot,
                env: {
                    ...process.env,
                    SKIP_BUILD: '1',
                    DIST_SOURCE_DIR: distSrc,
                    TARGET_DIR: targetDir,
                    ZIP_FILE: zipFile,
                },
                encoding: 'utf8',
            });
            assert.equal(pkgRun.status, 0, `make_deploy_package.sh failed: ${pkgRun.stderr}\n${pkgRun.stdout}`);
            assert.equal(fs.existsSync(zipFile), true);

            for (const sharedFile of ['referralDomain.js', 'suicideAccess.js', 'notificationEmail.js']) {
                assert.equal(
                    fs.existsSync(path.join(targetDir, 'shared', sharedFile)),
                    true,
                    `packaged folder missing shared/${sharedFile}`,
                );
            }

            fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(targetDir, 'node_modules'), 'dir');

            const port = await getFreePort();
            const baseUrl = `http://127.0.0.1:${port}`;
            const runtimeData = path.join(tmpRoot, 'runtime-data');
            fs.mkdirSync(runtimeData, { recursive: true });

            serverChild = spawn(process.execPath, ['server.js'], {
                cwd: targetDir,
                env: {
                    ...process.env,
                    PORT: String(port),
                    DATA_DIR: runtimeData,
                    ATTACHMENTS_DIR: path.join(tmpRoot, 'runtime-attachments'),
                    PRIVATE_AUDIO_DIR: path.join(tmpRoot, 'runtime-audio'),
                    SURVEY_TRACK_A_MODE: 'mock',
                },
                stdio: 'ignore',
            });

            await waitForHealth(baseUrl);
            const healthRes = await fetch(`${baseUrl}/api/health`);
            assert.equal(healthRes.status, 200);
            await stopChild(serverChild);
            serverChild = null;

            fs.rmSync(path.join(targetDir, 'shared'), { recursive: true, force: true });
            const brokenPort = await getFreePort();
            const brokenRun = spawnSync(process.execPath, ['server.js'], {
                cwd: targetDir,
                env: {
                    ...process.env,
                    PORT: String(brokenPort),
                    DATA_DIR: path.join(tmpRoot, 'broken-data'),
                    SURVEY_TRACK_A_MODE: 'mock',
                },
                encoding: 'utf8',
                timeout: 10000,
            });
            assert.notEqual(brokenRun.status, 0);
            assert.match(brokenRun.stderr, /ERR_MODULE_NOT_FOUND/);
            assert.match(brokenRun.stderr, /shared/);
        } finally {
            await stopChild(serverChild);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('executes all 4 PowerShell NAS packaging scripts in an isolated workspace and verifies shared/ modules resolve cleanly', () => {
        const pwshBin = resolvePwshBinary();
        assert.ok(pwshBin, 'pwsh binary is required to verify PowerShell packaging scripts');

        const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-nas-ps1-'));
        try {
            const stageRoot = path.join(tmpWorkspace, 'repo');
            const stageScripts = path.join(stageRoot, 'scripts');
            fs.mkdirSync(stageScripts, { recursive: true });
            fs.mkdirSync(path.join(stageRoot, 'dist-local'), { recursive: true });
            fs.writeFileSync(path.join(stageRoot, 'dist-local', 'index.html'), '<!doctype html><title>dist</title>');

            for (const dirName of ['server', 'shared']) {
                fs.symlinkSync(path.join(repoRoot, dirName), path.join(stageRoot, dirName), 'dir');
            }
            for (const fileName of ['server.js', 'package.json', 'package-lock.json', 'Dockerfile', '.dockerignore', '.env.example', 'docker-compose.yml', 'README.md']) {
                const src = path.join(repoRoot, fileName);
                if (fs.existsSync(src)) {
                    fs.copyFileSync(src, path.join(stageRoot, fileName));
                }
            }

            const ps1Scripts = [
                { script: 'create_final_folder.ps1', outDir: path.join(stageRoot, 'NAS_UPDATE_FINAL') },
                { script: 'make_deploy_zip.ps1', outDir: path.join(stageRoot, 'nas_deploy', 'referral-system') },
                { script: 'package-nas.ps1', outDir: path.join(stageRoot, 'NAS_READY_PACKAGE') },
                { script: 'prepare_nas_release.ps1', outDir: path.join(stageRoot, 'NAS_RELEASE_PACKAGE') },
            ];

            for (const { script } of ps1Scripts) {
                fs.copyFileSync(path.join(repoRoot, 'scripts', script), path.join(stageScripts, script));
            }

            for (const { script, outDir } of ps1Scripts) {
                const res = spawnSync(pwshBin, ['-NoLogo', '-NoProfile', '-File', path.join(stageScripts, script)], {
                    cwd: stageRoot,
                    encoding: 'utf8',
                });
                assert.equal(res.status, 0, `${script} failed: ${res.stderr}\n${res.stdout}`);
                assert.equal(fs.existsSync(path.join(outDir, 'server.js')), true, `${script} missing server.js`);
                assert.equal(fs.existsSync(path.join(outDir, 'server', 'mail-intake', 'referralQueue.js')), true, `${script} missing server/`);
                for (const sharedFile of ['referralDomain.js', 'suicideAccess.js', 'notificationEmail.js']) {
                    assert.equal(
                        fs.existsSync(path.join(outDir, 'shared', sharedFile)),
                        true,
                        `${script} missing shared/${sharedFile}`,
                    );
                }

                fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(outDir, 'node_modules'), 'dir');
                const smokeImport = spawnSync(
                    process.execPath,
                    [
                        '--input-type=module',
                        '-e',
                        'await import("./shared/referralDomain.js"); await import("./shared/suicideAccess.js"); await import("./shared/notificationEmail.js"); await import("./server/mail-intake/referralQueue.js"); await import("./server/settings/watchtowerNotify.js");',
                    ],
                    { cwd: outDir, encoding: 'utf8' },
                );
                assert.equal(smokeImport.status, 0, `${script} module load smoke failed: ${smokeImport.stderr}`);
            }

            const generatedDockerfile = fs.readFileSync(path.join(stageRoot, 'NAS_RELEASE_PACKAGE', 'Dockerfile'), 'utf8');
            assert.match(generatedDockerfile, /COPY\s+shared\s+\.\/shared/);
        } finally {
            fs.rmSync(tmpWorkspace, { recursive: true, force: true });
        }
    });
});

describe('#22 Windows setup wizard password update and install-windows.ps1 safety', () => {
    it('updates bootstrapped admin password in POST /api/setup, revokes temporary session, and allows login with the new password', async () => {
        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-win-setup-pw-'));
        fs.writeFileSync(
            path.join(tmpData, 'Settings.json'),
            JSON.stringify({ setupCompleted: false, orgName: '', teams: [] }, null, 2),
        );

        const tempInitPw = 'TempInit9876';
        const newSetupPw = 'NewCenter2027';

        const child = spawn(process.execPath, ['server.js'], {
            cwd: repoRoot,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpData,
                ATTACHMENTS_DIR: path.join(tmpData, 'attachments'),
                PRIVATE_AUDIO_DIR: path.join(tmpData, 'private-audio'),
                ADMIN_INIT_PASSWORD: tempInitPw,
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForHealth(baseUrl);

            const bootLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin', password: tempInitPw }),
            });
            assert.equal(bootLoginRes.status, 200);
            const rawSetCookie = bootLoginRes.headers.get('set-cookie') || '';
            const sessionCookie = rawSetCookie.split(';')[0];
            assert.ok(sessionCookie.includes('='), 'expected session cookie from bootstrap login');

            const unauthSetupRes = await fetch(`${baseUrl}/api/setup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({
                    orgName: '가짜시정신건강복지센터',
                    teams: [{ name: '정신건강팀', code: 'MH' }],
                    admin: { username: 'admin', password: newSetupPw, name: '센터관리자' },
                }),
            });
            assert.equal(unauthSetupRes.status, 403);
            const unauthBody = await unauthSetupRes.json();
            assert.equal(unauthBody.code, 'SETUP_ADMIN_AUTH_REQUIRED');

            const weakSetupRes = await fetch(`${baseUrl}/api/setup`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                    Cookie: sessionCookie,
                },
                body: JSON.stringify({
                    orgName: '가짜시정신건강복지센터',
                    teams: [{ name: '정신건강팀', code: 'MH' }],
                    admin: { username: 'admin', password: '1234', name: '센터관리자' },
                }),
            });
            assert.equal(weakSetupRes.status, 400);
            const settingsAfterWeak = JSON.parse(fs.readFileSync(path.join(tmpData, 'Settings.json'), 'utf8'));
            assert.equal(settingsAfterWeak.setupCompleted, false);

            const setupRes = await fetch(`${baseUrl}/api/setup`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                    Cookie: sessionCookie,
                },
                body: JSON.stringify({
                    orgName: '가짜시정신건강복지센터',
                    orgShortName: '가짜센터',
                    region: '가짜시',
                    teams: [{ name: '정신건강팀', code: 'MH' }],
                    regions: ['가짜동'],
                    referralPaths: ['본인'],
                    admin: { username: 'admin', password: newSetupPw, name: '센터관리자' },
                }),
            });
            assert.equal(setupRes.status, 200);

            const oldSessionCheck = await fetch(`${baseUrl}/api/users`, {
                headers: { Cookie: sessionCookie },
            });
            assert.equal(oldSessionCheck.status, 401);

            const oldPwLogin = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin', password: tempInitPw }),
            });
            assert.equal(oldPwLogin.status, 401);

            const newPwLogin = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin', password: newSetupPw }),
            });
            assert.equal(newPwLogin.status, 200);
            const newPwBody = await newPwLogin.json();
            assert.equal(newPwBody.user.username, 'admin');
            assert.equal(newPwBody.user.name, '센터관리자');
            assert.equal(newPwBody.user.team, '정신건강팀');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpData, { recursive: true, force: true });
        }
    });

    it('backs up and preserves user-customized docker-compose.yml on re-run, restricts firewall to Domain/Private, verifies Authenticode signature, and detects non-loopback port bindings', async () => {
        const pwshBin = resolvePwshBinary();
        assert.ok(pwshBin, 'pwsh binary is required to verify install-windows.ps1');
        const ps1Path = path.join(repoRoot, 'installer/windows/install-windows.ps1');
        const officialComposeBytes = fs.readFileSync(path.join(repoRoot, 'docker-compose.deploy.yml'));
        const officialComposeB64 = officialComposeBytes.toString('base64');

        const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-win-rerun-compose-'));
        const lanIp = findNonLoopbackIpv4();
        const lanListener = net.createServer();
        let boundLanPort = 0;

        try {
            if (lanIp) {
                boundLanPort = await new Promise((resolve, reject) => {
                    lanListener.once('error', reject);
                    lanListener.listen(0, lanIp, () => {
                        const addr = lanListener.address();
                        resolve(typeof addr === 'object' && addr ? addr.port : 0);
                    });
                });
            }

            const customComposeContent = [
                'services:',
                '  referral:',
                '    image: ghcr.io/ssams32/mentalhealt:latest',
                '    container_name: referral-system',
                '    environment:',
                '      MAIL_IMAP_HOST: imap.fake-center.test',
                '    volumes:',
                '      - ./data:/app/data',
                '      - ./custom-nas-backup:/app/backup',
                '  watchtower:',
                '    image: containrrr/watchtower:latest',
                '',
            ].join('\n');
            fs.writeFileSync(path.join(installDir, 'docker-compose.yml'), customComposeContent, 'utf8');
            fs.mkdirSync(path.join(installDir, 'data'), { recursive: true });
            fs.writeFileSync(
                path.join(installDir, 'data', 'Users.json'),
                JSON.stringify([{ id: 'admin', username: 'admin' }]),
                'utf8',
            );

            const psTestScript = `
. '${ps1Path.replace(/'/g, "''")}'
$testInstallDir = '${installDir.replace(/'/g, "''")}'
$rawComposeBytes = [Convert]::FromBase64String('${officialComposeB64}')
$events = New-Object System.Collections.Generic.List[string]
$mockSystem = @{
    IsAdmin = { return $true }
    EnsureDirectory = { param($p) if (-not (Test-Path -LiteralPath $p)) { [void](New-Item -ItemType Directory -Path $p -Force) } }
    CopySelfToInstallDir = { param($s, $t) }
    GetFreeDiskGb = { param($p) return 50.0 }
    FindDocker = { return @{ Installed = $true; DockerCli = 'mock-docker'; DockerDesktopExe = '' } }
    RegisterRebootResume = { param($t) }
    ClearRebootResume = { param($t) }
    DownloadDockerInstaller = { param($u, $d) [System.IO.File]::WriteAllBytes($d, @(1,2,3,4)) }
    VerifyDockerInstaller = { param($p) return (Test-DockerInstallerAuthenticode -InstallerPath $p) }
    LaunchDockerInstaller = { param($p) $events.Add("launch:$p"); return @{ ExitCode = 0 } }
    OpenUrl = { param($u) $events.Add("openUrl:$u") }
    StartDockerDesktop = { param($e) }
    GetDockerEngineState = { param($c) return @{ Ready = $true; OSType = 'linux'; RawOutput = 'linux' } }
    ConfigureAutoStartAndFirewall = { param($e, $port) }
    IsReferralContainerRunning = { param($c) return $false }
    TestPortInUse = { param($port) return @{ InUse = $false; ProcessName = ''; ProcessId = 0 } }
    DownloadComposeBytes = { param($u) return $rawComposeBytes }
    InvokeComposePull = { param($c, $f) return @{ ExitCode = 0; Output = 'Pulled' } }
    InvokeComposeUp = { param($c, $files, $pw) return @{ ExitCode = 0; Output = 'Started' } }
    WaitHttpReady = { param($u, $t) return $true }
    GetLocalLanIp = { return '192.168.0.50' }
    SleepSeconds = { param($s) }
    ReadLine = { param($prompt) return '' }
}

$rerunExit = Invoke-ReferralWindowsInstall -System $mockSystem -TargetInstallDir $testInstallDir -SkipPause $true

$capturedProfiles = @()
function Get-NetFirewallRule { param($Name, $ErrorAction) return $null }
function New-NetFirewallRule {
    param($Name, $DisplayName, $Direction, $Action, $Protocol, $LocalPort, $RemoteAddress, $Profile)
    $script:capturedProfiles = @($Profile)
    return $true
}
$realAdapter = New-WindowsSystemAdapter
& $realAdapter.ConfigureAutoStartAndFirewall '' 3000

$sigDir = Join-Path $testInstallDir 'sig-test'
[void](New-Item -ItemType Directory -Path $sigDir -Force)
$fakeExe = Join-Path $sigDir 'DockerDesktopInstaller.exe'
[System.IO.File]::WriteAllBytes($fakeExe, @(0x4D, 0x5A, 0x90, 0x00))

$script:mockSigStatus = 'NotSigned'
$script:mockSigSubject = 'CN=Unknown Publisher'
function Get-AuthenticodeSignature {
    param($FilePath, $ErrorAction)
    return [PSCustomObject]@{
        Status            = $script:mockSigStatus
        SignerCertificate = [PSCustomObject]@{ Subject = $script:mockSigSubject }
    }
}
$unsignedAllowed = Test-DockerInstallerAuthenticode -InstallerPath $fakeExe

$script:mockSigStatus = 'Valid'
$script:mockSigSubject = 'CN=Untrusted Third Party, O=Untrusted'
$wrongPublisherAllowed = Test-DockerInstallerAuthenticode -InstallerPath $fakeExe

$script:mockSigStatus = 'Valid'
$script:mockSigSubject = 'CN="Docker Inc", O="Docker Inc", S=California, C=US'
$validDockerAllowed = Test-DockerInstallerAuthenticode -InstallerPath $fakeExe

$script:mockSigStatus = 'NotSigned'
$script:mockSigSubject = 'CN=Tampered'
$tamperedDir = Join-Path $testInstallDir 'tampered-install'
[void](New-Item -ItemType Directory -Path $tamperedDir -Force)
$events.Clear()
$mockSystem.FindDocker = { return @{ Installed = $false; DockerCli = ''; DockerDesktopExe = '' } }
$tamperedExit = Invoke-ReferralWindowsInstall -System $mockSystem -TargetInstallDir $tamperedDir -SkipPause $true
$tamperedExeRemains = Test-Path -LiteralPath (Join-Path $tamperedDir 'DockerDesktopInstaller.exe')
$tamperedEvents = @($events)

$lanPortDetected = $true
if (${boundLanPort} -gt 0) {
    $lanPortDetected = Test-TcpPortBoundBySocket -Port ${boundLanPort}
}

Write-Host '===WIN22_JSON==='
[PSCustomObject]@{
    RerunExit             = $rerunExit
    FirewallProfiles      = $script:capturedProfiles
    UnsignedAllowed       = $unsignedAllowed
    WrongPublisherAllowed = $wrongPublisherAllowed
    ValidDockerAllowed    = $validDockerAllowed
    TamperedExit          = $tamperedExit
    TamperedExeRemains    = $tamperedExeRemains
    TamperedEvents        = $tamperedEvents
    LanPortDetected       = $lanPortDetected
} | ConvertTo-Json -Compress
`;

            const run = spawnSync(pwshBin, ['-NoLogo', '-NoProfile', '-Command', psTestScript], {
                encoding: 'utf8',
            });
            assert.equal(run.status, 0, `pwsh test failed: ${run.stderr}\n${run.stdout}`);
            const [, jsonRaw] = run.stdout.split('===WIN22_JSON===');
            const parsed = JSON.parse(jsonRaw.trim());

            assert.equal(parsed.RerunExit, 0);
            const preservedCompose = fs.readFileSync(path.join(installDir, 'docker-compose.yml'), 'utf8');
            assert.equal(preservedCompose, customComposeContent);
            const dirFiles = fs.readdirSync(installDir);
            const backupFiles = dirFiles.filter((f) => f.startsWith('docker-compose.yml.bak-'));
            assert.equal(backupFiles.length, 1);
            assert.equal(fs.readFileSync(path.join(installDir, backupFiles[0]), 'utf8'), customComposeContent);
            assert.equal(fs.existsSync(path.join(installDir, 'docker-compose.deploy.latest.yml')), true);

            assert.deepEqual(parsed.FirewallProfiles, ['Domain', 'Private']);
            assert.equal(parsed.UnsignedAllowed, false);
            assert.equal(parsed.WrongPublisherAllowed, false);
            assert.equal(parsed.ValidDockerAllowed, true);

            assert.equal(parsed.TamperedExit, 20);
            assert.equal(parsed.TamperedExeRemains, false);
            assert.equal(parsed.TamperedEvents.some((e) => e.startsWith('launch:')), false);
            assert.equal(parsed.TamperedEvents.includes('openUrl:https://www.docker.com/products/docker-desktop/'), true);

            if (boundLanPort > 0) {
                assert.equal(parsed.LanPortDetected, true);
            }
        } finally {
            if (boundLanPort > 0) {
                await new Promise((resolve) => lanListener.close(resolve));
            }
            fs.rmSync(installDir, { recursive: true, force: true });
        }
    });
});
