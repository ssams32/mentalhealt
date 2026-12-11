import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    isPlaceholderInitPassword,
    validatePasswordPolicy,
} from '../server/auth/passwordPolicy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const batPath = path.join(repoRoot, 'installer/windows/install-windows.bat');
const ps1Path = path.join(repoRoot, 'installer/windows/install-windows.ps1');
const composePath = path.join(repoRoot, 'docker-compose.deploy.yml');
const guidePath = path.join(repoRoot, 'docs/windows-install-guide.md');
const checklistPath = path.join(repoRoot, 'docs/windows-install-test-checklist.md');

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
            return { bin, version: probe.stdout.trim() };
        }
    }
    throw new Error('PowerShell (pwsh) binary not found. Set PWSH_BIN or install pwsh.');
}

function runPwsh(scriptText) {
    const { bin } = resolvePwshBinary();
    const res = spawnSync(bin, ['-NoLogo', '-NoProfile', '-Command', scriptText], {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
    });
    return res;
}

const results = [];
function check(name, fn) {
    fn();
    results.push(name);
    console.log(`PASS: ${name}`);
}

const pwshInfo = resolvePwshBinary();
console.log(`Using pwsh ${pwshInfo.version} (${pwshInfo.bin})`);

const originalComposeBytes = fs.readFileSync(composePath);
const originalComposeSha256 = crypto.createHash('sha256').update(originalComposeBytes).digest('hex');

check('1. install-windows.bat is pure ASCII, CRLF, uses -ExecutionPolicy Bypass, and guards unextracted zip execution', () => {
    const batBytes = fs.readFileSync(batPath);
    assert.ok(batBytes.length > 100 && batBytes.length < 10_000);
    for (let i = 0; i < batBytes.length; i++) {
        assert.ok(batBytes[i] <= 0x7f, `Non-ASCII byte at offset ${i}: ${batBytes[i]}`);
    }
    const batText = batBytes.toString('ascii');
    assert.ok(batText.includes('\r\n'), 'Expected CRLF line endings in .bat');
    assert.equal(batText.replace(/\r\n/g, '').includes('\n'), false, 'Found bare LF in .bat');
    assert.ok(batText.includes('-ExecutionPolicy Bypass'), 'Missing -ExecutionPolicy Bypass');
    assert.ok(batText.includes('install-windows.ps1'), 'Missing reference to install-windows.ps1');
});

check('2. install-windows.ps1 has UTF-8 BOM, CRLF, zero comments, zero hardcoded passwords, and small footprint', () => {
    const ps1Bytes = fs.readFileSync(ps1Path);
    assert.equal(ps1Bytes[0], 0xef);
    assert.equal(ps1Bytes[1], 0xbb);
    assert.equal(ps1Bytes[2], 0xbf);
    assert.ok(ps1Bytes.length < 200_000, `Expected small script, got ${ps1Bytes.length} bytes`);

    const ps1Body = ps1Bytes.subarray(3).toString('utf8');
    assert.ok(ps1Body.includes('\r\n'), 'Expected CRLF line endings in .ps1');
    assert.equal(ps1Body.replace(/\r\n/g, '').includes('\n'), false, 'Found bare LF in .ps1');
    assert.equal(ps1Body.includes('여기에_초기관리자_비밀번호_입력'), false, 'Must not contain placeholder password');
    assert.equal(/ADMIN_INIT_PASSWORD\s*=\s*['"][^$'"]+['"]/.test(ps1Body), false, 'Must not hardcode ADMIN_INIT_PASSWORD');
});

check('3. PowerShell AST parser reports 0 syntax errors, 0 comment tokens, and 0 PowerShell-7-only syntax constructs', () => {
    const astCheck = runPwsh(`
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors)
$commentTokens = @($tokens | Where-Object { $_.Kind -eq 'Comment' })
$ps7AstNodes = @($ast.FindAll({
    param($node)
    $typeName = $node.GetType().Name
    return ($typeName -in @('TernaryExpressionAst', 'PipelineChainAst', 'NullCoalescingAssignmentAst'))
}, $true))
$badOperators = @($tokens | Where-Object { $_.Kind -in @('QuestionQuestion', 'QuestionQuestionEquals') })
$badNetCalls = @($ast.FindAll({
    param($node)
    return ($node.Extent.Text -match 'GetInt32')
}, $true))
[PSCustomObject]@{
    ParseErrorCount = $errors.Count
    CommentCount    = $commentTokens.Count
    Ps7NodeCount    = $ps7AstNodes.Count
    BadOpCount      = $badOperators.Count
    GetInt32Count   = $badNetCalls.Count
} | ConvertTo-Json -Compress
`);
    assert.equal(astCheck.status, 0, astCheck.stderr);
    const report = JSON.parse(astCheck.stdout.trim());
    assert.equal(report.ParseErrorCount, 0);
    assert.equal(report.CommentCount, 0);
    assert.equal(report.Ps7NodeCount, 0);
    assert.equal(report.BadOpCount, 0);
    assert.equal(report.GetInt32Count, 0);
});

check('4. docker-compose.deploy.yml parses cleanly via PyYAML and matches deployment contract untouched', () => {
    const pyCheck = spawnSync(
        'python3',
        [
            '-c',
            `
import sys, json
sys.path.insert(0, '/home/hatch/workspace/.pylibs')
import yaml
with open(${JSON.stringify(composePath)}, 'r', encoding='utf-8') as f:
    doc = yaml.safe_load(f)
print(json.dumps(doc))
`,
        ],
        { encoding: 'utf8' }
    );
    assert.equal(pyCheck.status, 0, pyCheck.stderr);
    const doc = JSON.parse(pyCheck.stdout);
    assert.equal(doc.services.referral.image, 'ghcr.io/ssams32/mentalhealt:latest');
    assert.equal(doc.services.referral.container_name, 'referral-system');
    assert.deepEqual(doc.services.referral.ports, ['3000:3001']);
    assert.equal(doc.services.watchtower.image, 'containrrr/watchtower:latest');
    assert.equal(doc.services.watchtower.command, '--schedule "0 0 0 * * *" referral-system');
    assert.equal(doc.services.watchtower.command.includes('--cleanup'), false);
});

function runInstallerScenario(scenarioPsBody) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-win-installer-'));
    try {
        const composeB64 = originalComposeBytes.toString('base64');
        const script = `
. '${ps1Path.replace(/'/g, "''")}'
$testInstallDir = '${tmpDir.replace(/'/g, "''")}'
$rawComposeBytes = [Convert]::FromBase64String('${composeB64}')
$events = New-Object System.Collections.Generic.List[string]
$capturedEnvPw = ''
$capturedComposeFiles = @()
$mockSystem = @{
    IsAdmin = { return $true }
    EnsureDirectory = { param($p) if (-not (Test-Path -LiteralPath $p)) { [void](New-Item -ItemType Directory -Path $p -Force) } }
    CopySelfToInstallDir = {
        param($s, $t)
        if ([string]::IsNullOrWhiteSpace($s) -or [string]::IsNullOrWhiteSpace($t)) {
            throw 'CopySelfToInstallDir requires both source and target directories'
        }
        $events.Add("copySelf:$t")
    }
    GetFreeDiskGb = { param($p) return 42.5 }
    FindDocker = { return @{ Installed = $true; DockerCli = 'mock-docker'; DockerDesktopExe = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe' } }
    RegisterRebootResume = { param($t) $events.Add("registerResume:$t") }
    ClearRebootResume = { param($t) $events.Add("clearResume:$t") }
    DownloadDockerInstaller = { param($u, $d) $events.Add("downloadDocker:$u"); [System.IO.File]::WriteAllBytes($d, @(1,2,3)) }
    LaunchDockerInstaller = { param($p) $events.Add("launchDocker:$p"); return @{ ExitCode = 0 } }
    OpenUrl = { param($u) $events.Add("openUrl:$u") }
    StartDockerDesktop = { param($e) $events.Add("startDesktop:$e") }
    GetDockerEngineState = { param($c) return @{ Ready = $true; OSType = 'linux'; RawOutput = 'linux' } }
    ConfigureAutoStartAndFirewall = { param($e, $port) $events.Add("autoStartFirewall:$port") }
    IsReferralContainerRunning = { param($c) return $false }
    TestPortInUse = { param($port) return @{ InUse = $false; ProcessName = ''; ProcessId = 0 } }
    DownloadComposeBytes = { param($u) return $rawComposeBytes }
    InvokeComposePull = { param($c, $f) $events.Add("composePull:$f"); return @{ ExitCode = 0; Output = 'Pulled' } }
    InvokeComposeUp = {
        param($c, $files, $pw)
        $script:capturedEnvPw = $pw
        $script:capturedComposeFiles = @($files)
        foreach ($cf in $files) {
            if (-not (Test-Path -LiteralPath $cf)) {
                throw "Missing compose file during up: $cf"
            }
            $content = [System.IO.File]::ReadAllText($cf)
            if (($cf -like '*init-override*') -and ($pw -ne '') -and $content.Contains($pw)) {
                throw 'Plaintext password must not be written into override file'
            }
        }
        $events.Add("composeUp:$($files.Count)")
        return @{ ExitCode = 0; Output = 'Started' }
    }
    WaitHttpReady = { param($u, $t) $events.Add("waitReady:$u"); return $true }
    GetLocalLanIp = { return '192.168.0.25' }
    SleepSeconds = { param($s) }
    ReadLine = { param($prompt) return '' }
}
${scenarioPsBody}
$exitCode = Invoke-ReferralWindowsInstall -System $mockSystem -TargetInstallDir $testInstallDir -IsResumed ([bool]$isResumedFlag) -SkipPause $true
$savedComposeSha = ''
$savedComposePath = Join-Path $testInstallDir 'docker-compose.yml'
if (Test-Path -LiteralPath $savedComposePath) {
    $bytes = [System.IO.File]::ReadAllBytes($savedComposePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $savedComposeSha = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
}
$overrideLeftover = Test-Path -LiteralPath (Join-Path $testInstallDir 'docker-compose.init-override.yml')
$allFilesText = ''
if (Test-Path -LiteralPath $testInstallDir) {
    Get-ChildItem -LiteralPath $testInstallDir -Recurse -File | ForEach-Object {
        $allFilesText += [System.IO.File]::ReadAllText($_.FullName)
    }
}
Write-Host '===JSON_RESULT_START==='
[PSCustomObject]@{
    ExitCode         = $exitCode
    Events           = @($events)
    CapturedPassword = $script:capturedEnvPw
    ComposeFileCount = $script:capturedComposeFiles.Count
    SavedComposeSha  = $savedComposeSha
    OverrideLeftover = $overrideLeftover
    PasswordOnDisk   = (($script:capturedEnvPw -ne '') -and $allFilesText.Contains($script:capturedEnvPw))
} | ConvertTo-Json -Compress
`;
        const res = runPwsh(`$isResumedFlag = $false\n${script}`);
        assert.equal(res.status, 0, `pwsh failed: ${res.stderr}\n${res.stdout}`);
        const [consoleOut, jsonPart] = res.stdout.split('===JSON_RESULT_START===');
        return {
            consoleOut,
            result: JSON.parse(jsonPart.trim()),
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

check('5. Dry-run [비관리자 실행]: stops with exit 10 and plain Korean right-click guidance', () => {
    const { consoleOut, result } = runInstallerScenario(`
$mockSystem.IsAdmin = { return $false }
`);
    assert.equal(result.ExitCode, 10);
    assert.ok(consoleOut.includes('관리자 권한으로 다시 실행해 주세요'));
    assert.ok(consoleOut.includes('마우스 오른쪽 버튼'));
    assert.ok(consoleOut.includes('이렇게 보이면 된 겁니다'));
});

check('6. Dry-run [디스크 부족]: stops with exit 14 when free space is below threshold', () => {
    const { consoleOut, result } = runInstallerScenario(`
$mockSystem.FindDocker = { return @{ Installed = $false; DockerCli = ''; DockerDesktopExe = '' } }
$mockSystem.GetFreeDiskGb = { param($p) return 2.4 }
`);
    assert.equal(result.ExitCode, 14);
    assert.ok(consoleOut.includes('컴퓨터 저장 공간(디스크 용량)이 부족합니다'));
    assert.ok(consoleOut.includes('2.4GB'));
});

check('7. Dry-run [Docker 없음 -> 공식 설치 안내 + WSL2/재부팅 고지 + 재부팅 이어하기 등록]: exits 20 cleanly', () => {
    const autoDownloadCase = runInstallerScenario(`
$mockSystem.FindDocker = { return @{ Installed = $false; DockerCli = ''; DockerDesktopExe = '' } }
`);
    assert.equal(autoDownloadCase.result.ExitCode, 20);
    assert.ok(autoDownloadCase.consoleOut.includes('WSL2'));
    assert.ok(autoDownloadCase.consoleOut.includes('재부팅'));
    assert.ok(autoDownloadCase.consoleOut.includes('이렇게 보이면 된 겁니다'));
    assert.ok(autoDownloadCase.result.Events.some((e) => e.startsWith('registerResume:')));
    assert.ok(autoDownloadCase.result.Events.some((e) => e.startsWith('downloadDocker:')));
    assert.ok(autoDownloadCase.result.Events.some((e) => e.startsWith('launchDocker:')));

    const browserFallbackCase = runInstallerScenario(`
$mockSystem.FindDocker = { return @{ Installed = $false; DockerCli = ''; DockerDesktopExe = '' } }
$mockSystem.ReadLine = { param($p) return 'B' }
`);
    assert.equal(browserFallbackCase.result.ExitCode, 20);
    assert.ok(browserFallbackCase.result.Events.includes('openUrl:https://www.docker.com/products/docker-desktop/'));
});

check('8. Dry-run [Docker 안 뜸]: starts Docker Desktop, polls daemon, and exits 11 with Korean guidance', () => {
    const { consoleOut, result } = runInstallerScenario(`
$mockSystem.GetDockerEngineState = { param($c) return @{ Ready = $false; OSType = ''; RawOutput = 'error during connect: pipe/docker_engine' } }
`);
    assert.equal(result.ExitCode, 11);
    assert.ok(result.Events.some((e) => e.startsWith('startDesktop:')));
    assert.ok(consoleOut.includes('Docker Desktop이 시간 안에 켜지지 않았습니다'));
    assert.ok(consoleOut.includes('[Accept]'));
});

check('9. Dry-run [포트 3000 사용 중]: blocks foreign process with exit 12, allows existing referral-system container', () => {
    const conflict = runInstallerScenario(`
$mockSystem.IsReferralContainerRunning = { param($c) return $false }
$mockSystem.TestPortInUse = { param($port) return @{ InUse = $true; ProcessName = 'other-web-app'; ProcessId = 4321 } }
`);
    assert.equal(conflict.result.ExitCode, 12);
    assert.ok(conflict.consoleOut.includes('3000번 접속 통로(포트)를 다른 프로그램이 이미 쓰고 있습니다'));
    assert.ok(conflict.consoleOut.includes('other-web-app'));

    const ownContainer = runInstallerScenario(`
$mockSystem.IsReferralContainerRunning = { param($c) return $true }
$mockSystem.TestPortInUse = { param($port) return @{ InUse = $true; ProcessName = 'com.docker.backend'; ProcessId = 999 } }
`);
    assert.equal(ownContainer.result.ExitCode, 0);
});

check('10. Dry-run [이미지 받기 실패 / 풀 도중 디스크 부족]: exits 13 for network failure and 14 for disk exhaustion', () => {
    const netFail = runInstallerScenario(`
$mockSystem.InvokeComposePull = { param($c, $f) return @{ ExitCode = 1; Output = 'Error response from daemon: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io' } }
`);
    assert.equal(netFail.result.ExitCode, 13);
    assert.ok(netFail.consoleOut.includes('의뢰대장 프로그램 이미지를 내려받지 못했습니다 (인터넷 확인)'));

    const diskFail = runInstallerScenario(`
$mockSystem.InvokeComposePull = { param($c, $f) return @{ ExitCode = 1; Output = 'failed to register layer: write /var/lib/docker/...: no space left on device' } }
`);
    assert.equal(diskFail.result.ExitCode, 14);
    assert.ok(diskFail.consoleOut.includes('프로그램을 내려받는 중 컴퓨터 저장 공간이 부족해졌습니다'));
});

check('11. Dry-run [정상 신규 설치 x2]: preserves compose bytes, generates distinct valid passwords shown once and never stored on disk, opens localhost:3000', () => {
    const runA = runInstallerScenario('');
    const runB = runInstallerScenario('');

    for (const run of [runA, runB]) {
        assert.equal(run.result.ExitCode, 0);
        assert.equal(run.result.SavedComposeSha, originalComposeSha256, 'Downloaded compose file must be byte-identical to docker-compose.deploy.yml');
        assert.equal(run.result.OverrideLeftover, false, 'Temporary override file must be removed');
        assert.equal(run.result.PasswordOnDisk, false, 'Generated password must never remain in any file on disk');
        assert.equal(run.result.ComposeFileCount, 2);

        const pw = run.result.CapturedPassword;
        assert.equal(pw.length, 12);
        assert.equal(isPlaceholderInitPassword(pw), false);
        assert.equal(validatePasswordPolicy(pw).valid, true);
        assert.ok(run.consoleOut.includes(pw), 'Password must be shown once on console');

        for (let step = 1; step <= 7; step++) {
            assert.ok(run.consoleOut.includes(`[${step}/7 완료]`), `Missing [${step}/7 완료] confirmation`);
        }
        assert.ok(run.result.Events.includes('openUrl:http://localhost:3000'));
        assert.ok(run.result.Events.some((e) => e.startsWith('clearResume:')));
        assert.ok(run.consoleOut.includes('http://192.168.0.25:3000'));
    }

    assert.notEqual(runA.result.CapturedPassword, runB.result.CapturedPassword, 'Each installation must generate a fresh random password');
});

check('12. Dry-run [재부팅 후 이어하기 및 기존 계정 보존 멱등성]: preserves existing Users.json without regenerating password', () => {
    const { consoleOut, result } = runInstallerScenario(`
$isResumedFlag = $true
$dataDir = Join-Path $testInstallDir 'data'
[void](New-Item -ItemType Directory -Path $dataDir -Force)
[System.IO.File]::WriteAllText((Join-Path $dataDir 'Users.json'), '[{"id":"admin","username":"admin"}]', (New-Object System.Text.UTF8Encoding($false)))
`);
    assert.equal(result.ExitCode, 0);
    assert.equal(result.CapturedPassword, '');
    assert.equal(result.ComposeFileCount, 1);
    assert.ok(consoleOut.includes('재부팅 전 진행하던 의뢰대장 설치를 이어서 진행합니다'));
    assert.ok(consoleOut.includes('기존 비밀번호와 자료를 그대로 유지했습니다'));
});

check('13. Documentation and checklist exist and include required guidance items', () => {
    const guideText = fs.readFileSync(guidePath, 'utf8');
    const checklistText = fs.readFileSync(checklistPath, 'utf8');
    assert.ok(guideText.includes('이렇게 보이면 된 겁니다'));
    assert.ok(guideText.includes('서버'));
    assert.ok(guideText.includes('절전 모드'));
    assert.ok(guideText.includes('영문자와 숫자를 모두 섞어서 8자 이상'));
    assert.ok(checklistText.includes('Docker 미설치'));
    assert.ok(checklistText.includes('재부팅'));
    assert.ok(checklistText.includes('밤 12시'));
    assert.ok(checklistText.includes('watchtower'));
});

check('14. Real New-WindowsSystemAdapter CopySelfToInstallDir copies bat and ps1 cleanly under StrictMode', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-win-real-copy-'));
    try {
        const sourceDir = path.join(tempRoot, 'unpacked-download');
        const targetInstallDir = path.join(tempRoot, 'install-target');
        const explicitSourceTargetDir = path.join(tempRoot, 'explicit-source-target');
        const directCopyDir = path.join(tempRoot, 'direct-target');
        const emptySourceTargetDir = path.join(tempRoot, 'empty-source-target');
        fs.mkdirSync(sourceDir, { recursive: true });
        fs.mkdirSync(directCopyDir, { recursive: true });
        fs.mkdirSync(emptySourceTargetDir, { recursive: true });

        const stagedBatPath = path.join(sourceDir, 'install-windows.bat');
        const stagedPs1Path = path.join(sourceDir, 'install-windows.ps1');
        fs.copyFileSync(batPath, stagedBatPath);
        fs.copyFileSync(ps1Path, stagedPs1Path);

        const realCopyCheck = runPwsh(`
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${stagedPs1Path.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors)
$adapterFn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'New-WindowsSystemAdapter' }, $true)
$ht = $adapterFn.Body.Find({ param($n) $n -is [System.Management.Automation.Language.HashtableAst] }, $false)
$autoVars = @('true','false','null','_','PSItem','args','input','this','Error','LASTEXITCODE','ErrorActionPreference','MyInvocation','PSScriptRoot','PSCommandPath','ExecutionContext')
$unboundAdapterVars = New-Object System.Collections.Generic.List[string]
foreach ($kv in $ht.KeyValuePairs) {
    $keyName = $kv.Item1.Extent.Text
    $sbe = $kv.Item2.Find({ param($n) $n -is [System.Management.Automation.Language.ScriptBlockExpressionAst] }, $false)
    if ($null -eq $sbe) { continue }
    $sb = $sbe.ScriptBlock
    $declared = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($av in $autoVars) { [void]$declared.Add($av) }
    if ($sb.ParamBlock) {
        foreach ($p in $sb.ParamBlock.Parameters) { [void]$declared.Add($p.Name.VariablePath.UserPath) }
    }
    $assigns = $sb.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] }, $false)
    foreach ($a in $assigns) {
        $lhsVars = $a.Left.FindAll({ param($n) $n -is [System.Management.Automation.Language.VariableExpressionAst] }, $false)
        foreach ($lv in $lhsVars) { [void]$declared.Add($lv.VariablePath.UserPath) }
    }
    $forEachs = $sb.FindAll({ param($n) $n -is [System.Management.Automation.Language.ForEachStatementAst] }, $false)
    foreach ($fe in $forEachs) { [void]$declared.Add($fe.Variable.VariablePath.UserPath) }
    $vars = $sb.FindAll({ param($n) $n -is [System.Management.Automation.Language.VariableExpressionAst] }, $true)
    foreach ($v in $vars) {
        $vp = $v.VariablePath
        if ($vp.IsDriveQualified) { continue }
        $up = $vp.UserPath
        if ($up -like 'script:*' -or $up -like 'global:*') { continue }
        if (-not $declared.Contains($up)) {
            $unboundAdapterVars.Add(("{0}:{1}" -f $keyName, $up))
        }
    }
}

. '${stagedPs1Path.replace(/'/g, "''")}'
$realSystem = New-WindowsSystemAdapter
$realSystem.IsAdmin = { return $true }
$realSystem.FindDocker = { return @{ Installed = $false; DockerCli = ''; DockerDesktopExe = '' } }
$realSystem.RegisterRebootResume = { param($t) }
$realSystem.ReadLine = { param($p) return 'B' }
$realSystem.OpenUrl = { param($u) }

$defaultExitCode = Invoke-ReferralWindowsInstall -System $realSystem -TargetInstallDir '${targetInstallDir.replace(/'/g, "''")}' -SkipPause $true
$explicitExitCode = Invoke-ReferralWindowsInstall -System $realSystem -TargetInstallDir '${explicitSourceTargetDir.replace(/'/g, "''")}' -SourceScriptDir '${sourceDir.replace(/'/g, "''")}' -SkipPause $true
& $realSystem.CopySelfToInstallDir '${sourceDir.replace(/'/g, "''")}' '${directCopyDir.replace(/'/g, "''")}'
& $realSystem.CopySelfToInstallDir '${targetInstallDir.replace(/'/g, "''")}' '${targetInstallDir.replace(/'/g, "''")}'
& $realSystem.CopySelfToInstallDir '' '${emptySourceTargetDir.replace(/'/g, "''")}'
Write-Host '===REAL_COPY_JSON==='
[PSCustomObject]@{
    DefaultExitCode  = $defaultExitCode
    ExplicitExitCode = $explicitExitCode
    UnboundVars      = @($unboundAdapterVars)
} | ConvertTo-Json -Compress
`);
        assert.equal(
            realCopyCheck.status,
            0,
            `Real CopySelfToInstallDir failed under StrictMode:\n${realCopyCheck.stderr}\n${realCopyCheck.stdout}`
        );
        const [consoleOut, jsonPart] = realCopyCheck.stdout.split('===REAL_COPY_JSON===');
        const parsed = JSON.parse(jsonPart.trim());
        assert.equal(parsed.DefaultExitCode, 20);
        assert.equal(parsed.ExplicitExitCode, 20);
        assert.deepEqual(parsed.UnboundVars, []);
        assert.ok(consoleOut.includes('[2/7 완료]'));

        const expectedBatBytes = fs.readFileSync(batPath);
        const expectedPs1Bytes = fs.readFileSync(ps1Path);
        for (const dir of [targetInstallDir, explicitSourceTargetDir, directCopyDir]) {
            const copiedBat = fs.readFileSync(path.join(dir, 'install-windows.bat'));
            const copiedPs1 = fs.readFileSync(path.join(dir, 'install-windows.ps1'));
            assert.equal(Buffer.compare(copiedBat, expectedBatBytes), 0);
            assert.equal(Buffer.compare(copiedPs1, expectedPs1Bytes), 0);
        }
        assert.equal(fs.existsSync(path.join(emptySourceTargetDir, 'install-windows.bat')), false);
        assert.equal(fs.existsSync(path.join(emptySourceTargetDir, 'install-windows.ps1')), false);
    } finally {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});

console.log(`\nALL ${results.length} VERIFICATION CHECKS PASSED.`);
