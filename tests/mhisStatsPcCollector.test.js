import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import express from 'express';
import XLSX from 'xlsx';

import {
  createMhisTransferSystem,
  STATS_DOWNLOAD_JOB_TYPE,
  STATS_DOWNLOAD_SLOTS,
} from '../server/mhis/index.js';
import { normalizeAndBuildCollectorPackage } from '../scripts/build-mhis-collector-zip.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const collectorDir = path.join(repoRoot, 'agent/mhis-stats-collector');
const coreModulePath = path.join(collectorDir, 'MhisStatsCollectorCore.psm1');
const platformModulePath = path.join(collectorDir, 'MhisWindowsPlatform.psm1');
const mainScriptPath = path.join(collectorDir, 'mhis-stats-collector.ps1');
const installerScriptPath = path.join(collectorDir, 'install-collector.ps1');

const TEST_AGENT_TOKEN = 'test-office-pc-agent-token-20261222';
const ANON_ORG = '00시정신건강복지센터';

function resolvePwshBin() {
  const candidates = [
    process.env.PWSH_BIN,
    '/home/hatch/workspace/.tools/pwsh/pwsh',
    'pwsh',
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
      encoding: 'utf8',
    });
    if (res.status === 0) {
      return bin;
    }
  }
  throw new Error('PowerShell (pwsh) binary is required for PC collector tests.');
}

const PWSH_BIN = resolvePwshBin();
const NODE_BIN = process.execPath;

const PS_NODE_FETCH_BRIDGE = `
$nodeFetchBridge = {
    param($reqSpec)
    $bridgePayload = [ordered]@{
        method      = [string]$reqSpec.Method
        url         = [string]$reqSpec.Url
        headers     = $reqSpec.Headers
        contentType = $reqSpec.ContentType
        jsonBody    = $reqSpec.JsonBody
        bodyBase64  = if ($null -ne $reqSpec.BodyBytes) { [Convert]::ToBase64String([byte[]]$reqSpec.BodyBytes) } else { $null }
    } | ConvertTo-Json -Depth 10 -Compress

    $nodeScript = @'
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const headers = { ...(req.headers || {}) };
  let body;
  if (req.bodyBase64 !== null && req.bodyBase64 !== undefined) {
    headers['Content-Type'] = req.contentType || 'application/octet-stream';
    body = Buffer.from(req.bodyBase64, 'base64');
  } else if (req.jsonBody !== null && req.jsonBody !== undefined) {
    headers['Content-Type'] = req.contentType || 'application/json';
    body = req.jsonBody;
  }
  const res = await fetch(req.url, { method: req.method, headers, body });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = null; }
  }
  process.stdout.write(JSON.stringify({
    Ok: res.status >= 200 && res.status < 300,
    StatusCode: res.status,
    RawBody: text,
    Body: parsed,
  }));
});
'@
    $rawOut = $bridgePayload | & ${JSON.stringify(NODE_BIN)} -e $nodeScript
    return ($rawOut | ConvertFrom-Json)
}
`;

function parseLastJsonLine(stdout) {
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function runPwshJson(psBody, envOverrides = {}) {
  const wrapped = `
$ErrorActionPreference = 'Stop'
Import-Module ${JSON.stringify(coreModulePath)} -Force
${PS_NODE_FETCH_BRIDGE}
${psBody}
`;
  const res = spawnSync(PWSH_BIN, ['-NoLogo', '-NoProfile', '-Command', wrapped], {
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(
      `PowerShell exited with ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
  }
  return parseLastJsonLine(res.stdout);
}

async function runPwshJsonAsync(psBody, envOverrides = {}) {
  const wrapped = `
$ErrorActionPreference = 'Stop'
Import-Module ${JSON.stringify(coreModulePath)} -Force
${PS_NODE_FETCH_BRIDGE}
${psBody}
`;
  try {
    const { stdout } = await execFileAsync(
      PWSH_BIN,
      ['-NoLogo', '-NoProfile', '-Command', wrapped],
      {
        encoding: 'utf8',
        env: { ...process.env, ...envOverrides },
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    return parseLastJsonLine(stdout);
  } catch (err) {
    throw new Error(
      `PowerShell async failed\nSTDOUT:\n${err.stdout || ''}\nSTDERR:\n${err.stderr || err.message}`,
    );
  }
}

function createNormalizedWorkbookBuffer(sheets, rowHeightPt = 15) {
  const wb = XLSX.utils.book_new();
  for (const [sheetName, rows] of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    if (rowHeightPt !== null) {
      ws['!rows'] = rows.map(() => ({ hpt: rowHeightPt }));
    }
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

function buildValidFiveSlotBuffers(rowHeightPt = 15) {
  const individualHeader = [
    'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
    '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상', '상담형태',
    '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역', '욕구항목',
    '상담주제', '상담내용', '상담자',
  ];
  const resourceHeader = [
    'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
    '상담일자', '관련기관', '상담시작시간', '상담종료시간', '소요시간', '상담대상', '상담형태',
    'ISP관리구분', '부재여부', '응급개입', '관리구분', '문제영역', '욕구항목',
    '상담주제', '상담내용', '상담자',
  ];
  const generalHeader = new Array(40).fill('');
  generalHeader[0] = 'No';
  generalHeader[1] = '기관명';
  generalHeader[2] = '접수번호';
  generalHeader[3] = '상담일자';
  generalHeader[13] = '상담자';
  generalHeader[18] = '성명';

  const generalRow = new Array(40).fill('');
  generalRow[0] = 1;
  generalRow[1] = ANON_ORG;
  generalRow[2] = '202612010001';
  generalRow[3] = '2026-12-01';
  generalRow[13] = '박○○';
  generalRow[18] = '김○○';

  const deregHeader = [
    'No', '기관명', '퇴록처리자', '회원등록번호', '신규사업구분', '회원명',
    '생년월일', '성별', '1순위 진단코드', '1순위 진단명', '연락처(자택)', '연락처(HP)',
    '퇴록일', '퇴록형태', '퇴록 세부항목', '퇴록 상세내용',
  ];
  const ispHeader = [
    'No', 'ISP수립기관', '회원등록번호', '이름', '성별', '나이', '수립일자', '등록자', '관리구분',
  ];

  return {
    '1.개별상담': createNormalizedWorkbookBuffer(
      [
        [
          '개별상담내역',
          [
            individualHeader,
            [
              1, ANON_ORG, '성인', '김○○', '남', 40, 'F32', 'F32.9',
              '2026-12-05 10:00', '2026-12-05 10:30', 30, '', '상담실', '본인', '내소',
              'N', '비응급', '사례관리', '개별상담', '증상', '모니터링',
              '익명 상담 주제', '익명 상담 기록', '박○○',
            ],
          ],
        ],
      ],
      rowHeightPt,
    ),
    '2.자원조정': createNormalizedWorkbookBuffer(
      [
        [
          '자원조정내역',
          [
            resourceHeader,
            [
              1, ANON_ORG, '성인', '김○○', '남', 40, 'F32', 'F32.9',
              '2026-12-06', '연계기관', '2026-12-06 14:00', '2026-12-06 14:20', 20,
              '본인', '전화', '집중관리', 'N', '비응급', '집중관리', '서비스', '연계',
              '익명 자원조정', '익명 자원조정 기록', '박○○',
            ],
          ],
        ],
      ],
      rowHeightPt,
    ),
    '3.일반상담': createNormalizedWorkbookBuffer(
      [['접수상담대장', [generalHeader, generalRow]]],
      rowHeightPt,
    ),
    '4.등퇴록대장': createNormalizedWorkbookBuffer(
      [
        [
          '퇴록_리스트',
          [
            deregHeader,
            [
              1, ANON_ORG, '박○○', '2026000001', '', '이○○',
              '19850101', '여성', 'F41.9', '불안', '--', '010-0000-0000',
              '20261210', '서비스종결', '협의종결', '익명 종결',
            ],
          ],
        ],
      ],
      rowHeightPt,
    ),
    '5.ISP수립': createNormalizedWorkbookBuffer(
      [
        [
          '중증정신질환(ISP 수립정보)',
          [
            ispHeader,
            [1, ANON_ORG, '2026000001', '김○○', '남', 40, '2026-12-08', '박○○', '집중관리'],
          ],
        ],
      ],
      rowHeightPt,
    ),
  };
}

function buildFakeEncryptedOle2Buffer() {
  const oleMagic = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const markerUtf16 = Buffer.from('EncryptionInfo\0EncryptedPackage\0', 'utf16le');
  const padding = Buffer.alloc(256, 0);
  return Buffer.concat([oleMagic, markerUtf16, padding]);
}

async function startTestMhisServer(tempRoot) {
  const store = new Map();
  const statsTempDir = fs.mkdtempSync(path.join(tempRoot, 'srv-stats-'));

  const getData = (key, fallback) => {
    if (!store.has(key)) return structuredClone(fallback);
    return structuredClone(store.get(key));
  };
  const persistData = async (key, value) => {
    store.set(key, structuredClone(value));
  };
  const requireAuth = (req, res, next) => {
    if (req.headers['x-test-auth'] !== 'staff') {
      return res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: '인증 필요' });
    }
    req.auth = { id: 'staff-kim', role: 'user' };
    return next();
  };
  const requireAdmin = (req, res, next) => {
    if (req.headers['x-test-auth'] !== 'admin') {
      return res.status(401).json({ success: false, code: 'ADMIN_REQUIRED', message: '관리자 필요' });
    }
    req.auth = { id: 'admin-jun', role: 'admin' };
    return next();
  };

  const mhis = createMhisTransferSystem({
    getData,
    persistData,
    requireAuth,
    requireAdmin,
    getAgentToken: () => TEST_AGENT_TOKEN,
    statsTempDir,
  });

  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api/mhis', mhis.router);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}/api/mhis`,
    hostOnlyUrl: `http://127.0.0.1:${port}`,
    statsTempDir,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('[MHIS 사무실 PC 수집기 패키지] PowerShell 본체·설치기·상태머신·서버 연동 검증', () => {
  let tempRoot;

  before(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-pc-pkg-test-'));
  });

  after(() => {
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('1. 패키지 파일 무결성: 모든 PowerShell 파일이 PS 5.1 문법·단일 UTF-8 BOM을 준수하고 .bat은 순수 ASCII이며 zip 아카이브가 정상 생성된다', () => {
    const psFiles = [
      'MhisStatsCollectorCore.psm1',
      'MhisWindowsPlatform.psm1',
      'mhis-stats-collector.ps1',
      'install-collector.ps1',
      'uninstall-collector.ps1',
    ];
    const batFiles = [
      'install-collector.bat',
      'run-collector.bat',
      'check-status.bat',
      'uninstall-collector.bat',
    ];

    for (const psFile of psFiles) {
      const full = path.join(collectorDir, psFile);
      const buf = fs.readFileSync(full);
      assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, true, `${psFile} must start with UTF-8 BOM`);
      assert.equal(buf[3] === 0xef && buf[4] === 0xbb && buf[5] === 0xbf, false, `${psFile} must not have double BOM`);
    }

    const astCheck = runPwshJson(`
$files = @(${psFiles.map((f) => JSON.stringify(path.join(collectorDir, f))).join(', ')})
$report = @{}
foreach ($f in $files) {
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$parseErrors)
    $comments = @($tokens | Where-Object { $_.Kind -eq 'Comment' })
    $ps7Nodes = @($ast.FindAll({
        param($n)
        $n.GetType().Name -in @('TernaryExpressionAst', 'PipelineChainAst', 'NullCoalescingAssignmentAst')
    }, $true))
    $report[[System.IO.Path]::GetFileName($f)] = [PSCustomObject]@{
        errors   = $parseErrors.Count
        comments = $comments.Count
        ps7Nodes = $ps7Nodes.Count
    }
}
$report | ConvertTo-Json -Depth 4 -Compress
`);
    for (const psFile of psFiles) {
      assert.equal(astCheck[psFile].errors, 0, `${psFile} must have 0 PowerShell AST parse errors`);
      assert.equal(astCheck[psFile].comments, 0, `${psFile} must have 0 comments`);
      assert.equal(astCheck[psFile].ps7Nodes, 0, `${psFile} must have 0 PS7-only AST nodes`);
    }

    for (const batFile of batFiles) {
      const buf = fs.readFileSync(path.join(collectorDir, batFile));
      for (let i = 0; i < buf.length; i += 1) {
        assert.equal(buf[i] <= 0x7f, true, `${batFile} must be pure 7-bit ASCII`);
      }
      assert.equal(buf.toString('ascii').includes('\r\n'), true, `${batFile} must use CRLF`);
    }

    const tmpZipPath = path.join(tempRoot, 'verify-build.zip');
    const pkgOut = normalizeAndBuildCollectorPackage({ outZipPath: tmpZipPath });
    assert.equal(fs.existsSync(tmpZipPath), true);
    assert.equal(pkgOut.fileCount, 11);

    const unzipCheck = runPwshJson(`
Add-Type -AssemblyName System.IO.Compression.FileSystem
$z = [System.IO.Compression.ZipFile]::OpenRead(${JSON.stringify(tmpZipPath)})
try {
    $names = @($z.Entries | ForEach-Object { $_.FullName })
    [PSCustomObject]@{ count = $names.Count; hasManual = ($names -contains 'mhis-stats-collector/설치-및-사용-매뉴얼.md') } | ConvertTo-Json -Compress
} finally {
    $z.Dispose()
}
`);
    assert.equal(unzipCheck.count, 11);
    assert.equal(unzipCheck.hasManual, true);
  });

  it('2. 설정 파싱 및 자격증명 차단: 플레이스홀더 거부, 로그인·인증서 키 차단, 주소 정규화, 사유 검증이 동작한다', () => {
    const result = runPwshJson(`
$out = [ordered]@{}

try {
    [void](Read-MhisCollectorConfig -ConfigPath ${JSON.stringify(path.join(collectorDir, 'config.example.json'))})
    $out['exampleRejected'] = $false
} catch {
    $out['exampleRejected'] = $true
    $out['exampleCode'] = $_.Exception.Data['CollectorCode']
}

$credObj = [PSCustomObject]@{
    serverBaseUrl = 'https://nas.center.local:8889/api/mhis'
    agentToken    = 'valid-agent-token-12345'
    mhisPassword  = 'never-allow-this'
}
try {
    [void](ConvertTo-ValidatedCollectorConfig -RawObject $credObj)
    $out['credRejected'] = $false
} catch {
    $out['credRejected'] = $true
    $out['credCode'] = $_.Exception.Data['CollectorCode']
}

$shortOtherObj = [PSCustomObject]@{
    serverBaseUrl        = 'https://nas.center.local:8889'
    agentToken           = 'valid-agent-token-12345'
    downloadReason       = '기타'
    downloadReasonDetail = '짧은사유'
}
try {
    [void](ConvertTo-ValidatedCollectorConfig -RawObject $shortOtherObj)
    $out['shortOtherRejected'] = $false
} catch {
    $out['shortOtherRejected'] = $true
    $out['shortOtherCode'] = $_.Exception.Data['CollectorCode']
}

$validObj = [PSCustomObject]@{
    serverBaseUrl  = 'https://nas.center.local:8889/'
    agentToken     = '  valid-agent-token-12345  '
    downloadReason = '실적 확인'
}
$validCfg = ConvertTo-ValidatedCollectorConfig -RawObject $validObj
$out['normalizedUrl'] = $validCfg.ServerBaseUrl
$out['trimmedToken'] = $validCfg.AgentToken
$out['dropdownReason'] = $validCfg.DownloadReasonDropdown
$out['defaultAccountId'] = $validCfg.MhisAccountId

$withAccountObj = [PSCustomObject]@{
    serverBaseUrl  = 'https://nas.center.local:8889/api/mhis'
    agentToken     = 'valid-agent-token-12345'
    mhisAccountId  = '  center_staff01  '
    downloadReason = '실적 확인'
}
$withAccountCfg = ConvertTo-ValidatedCollectorConfig -RawObject $withAccountObj
$out['trimmedAccountId'] = $withAccountCfg.MhisAccountId

$placeholderAccountObj = [PSCustomObject]@{
    serverBaseUrl = 'https://nas.center.local:8889/api/mhis'
    agentToken    = 'valid-agent-token-12345'
    mhisAccountId = '여기에_아이디를_입력하세요'
}
try {
    [void](ConvertTo-ValidatedCollectorConfig -RawObject $placeholderAccountObj)
    $out['placeholderAccountRejected'] = $false
} catch {
    $out['placeholderAccountRejected'] = $true
    $out['placeholderAccountCode'] = $_.Exception.Data['CollectorCode']
}

$accountWithPasswordObj = [PSCustomObject]@{
    serverBaseUrl = 'https://nas.center.local:8889/api/mhis'
    agentToken    = 'valid-agent-token-12345'
    mhisAccountId = 'center_staff01'
    password      = 'never-store-password'
}
try {
    [void](ConvertTo-ValidatedCollectorConfig -RawObject $accountWithPasswordObj)
    $out['passwordBesideAccountRejected'] = $false
} catch {
    $out['passwordBesideAccountRejected'] = $true
    $out['passwordBesideAccountCode'] = $_.Exception.Data['CollectorCode']
}

$out | ConvertTo-Json -Depth 5 -Compress
`);

    assert.equal(result.exampleRejected, true);
    assert.equal(result.credRejected, true);
    assert.equal(result.credCode, 'FORBIDDEN_CREDENTIAL_FIELD');
    assert.equal(result.shortOtherRejected, true);
    assert.equal(result.shortOtherCode, 'INVALID_REASON_DETAIL_LENGTH');
    assert.equal(result.normalizedUrl, 'https://nas.center.local:8889/api/mhis');
    assert.equal(result.trimmedToken, 'valid-agent-token-12345');
    assert.equal(result.dropdownReason, '실적 확인을 위한 다운로드');
    assert.equal(result.defaultAccountId, '');
    assert.equal(result.trimmedAccountId, 'center_staff01');
    assert.equal(result.placeholderAccountRejected, true);
    assert.equal(result.placeholderAccountCode, 'INVALID_MHIS_ACCOUNT_ID');
    assert.equal(result.passwordBesideAccountRejected, true);
    assert.equal(result.passwordBesideAccountCode, 'FORBIDDEN_CREDENTIAL_FIELD');
  });

  it('3. 슬롯 고정 순서 및 MHIS 로그인 상태 판정: 79→81→57→42→78 고정 순서와 MiPlatform330 로그인 감지가 정확히 동작한다', () => {
    const res = runPwshJson(`
$slots = Get-MhisStatsSlotRegistry
$loginCases = [ordered]@{
    noProcess = (Test-MhisLoginSnapshot -Snapshot ([PSCustomObject]@{
        ProcessFound         = $false
        HasVisibleMainWindow = $false
    }))
    certDialogBlocking = (Test-MhisLoginSnapshot -Snapshot ([PSCustomObject]@{
        ProcessFound         = $true
        HasVisibleMainWindow = $true
        MainWindowTitle      = '정신건강사례관리시스템'
        MainWindowWidth      = 1280
        MainWindowHeight     = 900
        ModalTitles          = @('공동인증서 선택 (XecureWeb)')
        VisibleUiLabels      = @('통계및지표', '사례관리')
    }))
    smallLoginSplash = (Test-MhisLoginSnapshot -Snapshot ([PSCustomObject]@{
        ProcessFound         = $true
        HasVisibleMainWindow = $true
        MainWindowTitle      = 'MHIS'
        MainWindowWidth      = 480
        MainWindowHeight     = 340
        ModalTitles          = @()
        VisibleUiLabels      = @()
    }))
    loggedInWorkspace = (Test-MhisLoginSnapshot -Snapshot ([PSCustomObject]@{
        ProcessFound         = $true
        HasVisibleMainWindow = $true
        MainWindowTitle      = '정신건강사례관리시스템(MHIS)'
        MainWindowWidth      = 1440
        MainWindowHeight     = 900
        ModalTitles          = @()
        VisibleUiLabels      = @('의뢰·연계관리', '사례관리', '통계및지표', '열린창닫기')
    }))
}

[PSCustomObject]@{
    slots      = @($slots | ForEach-Object { [PSCustomObject]@{ order = $_.Order; slot = $_.Slot; screen = $_.ScreenNumber; period = $_.PeriodLabel } })
    loginCases = $loginCases
} | ConvertTo-Json -Depth 6 -Compress
`);

    assert.deepEqual(res.slots, [
      { order: 1, slot: '1.개별상담', screen: 79, period: '등록기간' },
      { order: 2, slot: '2.자원조정', screen: 81, period: '검색기간' },
      { order: 3, slot: '3.일반상담', screen: 57, period: '검색기간' },
      { order: 4, slot: '4.등퇴록대장', screen: 42, period: '검색기간' },
      { order: 5, slot: '5.ISP수립', screen: 78, period: '검색기간' },
    ]);

    assert.equal(res.loginCases.noProcess.MhisLoggedIn, false);
    assert.equal(res.loginCases.noProcess.AgentState, 'LOGGED_OUT');
    assert.equal(res.loginCases.certDialogBlocking.MhisLoggedIn, false);
    assert.equal(res.loginCases.certDialogBlocking.ReasonCode, 'MHIS_AUTH_DIALOG_ACTIVE');
    assert.equal(res.loginCases.smallLoginSplash.MhisLoggedIn, false);
    assert.equal(res.loginCases.loggedInWorkspace.MhisLoggedIn, true);
    assert.equal(res.loginCases.loggedInWorkspace.AgentState, 'CONNECTED');
  });

  it('4. 변환 검증기(Test-ConvertedSlotXlsx): 행 높이 15pt OOXML .xlsx만 통과시키고 120pt 미정규화·HTML .xls·암호화 OLE2·시트 불일치를 거부한다', () => {
    const xlsxDir = fs.mkdtempSync(path.join(tempRoot, 'xlsx-verify-'));
    const validBuffers = buildValidFiveSlotBuffers(15);
    for (const slot of STATS_DOWNLOAD_SLOTS) {
      fs.writeFileSync(path.join(xlsxDir, `${slot}.xlsx`), validBuffers[slot]);
    }

    const tallBuf = buildValidFiveSlotBuffers(120)['1.개별상담'];
    const tallPath = path.join(xlsxDir, 'tall-120pt.xlsx');
    fs.writeFileSync(tallPath, tallBuf);

    const htmlXlsPath = path.join(xlsxDir, 'raw-html.xls');
    fs.writeFileSync(htmlXlsPath, '<html><body><table><tr style="height:120pt"><td>No</td></tr></table></body></html>', 'utf8');

    const encryptedPath = path.join(xlsxDir, 'encrypted.xls');
    fs.writeFileSync(encryptedPath, buildFakeEncryptedOle2Buffer());

    const res = runPwshJson(`
$validChecks = [ordered]@{}
foreach ($s in @('1.개별상담', '2.자원조정', '3.일반상담', '4.등퇴록대장', '5.ISP수립')) {
    $p = Join-Path ${JSON.stringify(xlsxDir)} "$s.xlsx"
    $validChecks[$s] = Test-ConvertedSlotXlsx -FilePath $p -Slot $s
}
[PSCustomObject]@{
    validChecks   = $validChecks
    tallCheck     = (Test-ConvertedSlotXlsx -FilePath ${JSON.stringify(tallPath)} -Slot '1.개별상담')
    htmlCheck     = (Test-ConvertedSlotXlsx -FilePath ${JSON.stringify(htmlXlsPath)} -Slot '1.개별상담')
    encryptedCheck= (Test-ConvertedSlotXlsx -FilePath ${JSON.stringify(encryptedPath)} -Slot '5.ISP수립')
    mismatchCheck = (Test-ConvertedSlotXlsx -FilePath (Join-Path ${JSON.stringify(xlsxDir)} '1.개별상담.xlsx') -Slot '4.등퇴록대장')
} | ConvertTo-Json -Depth 6 -Compress
`);

    for (const slot of STATS_DOWNLOAD_SLOTS) {
      assert.equal(res.validChecks[slot].Ok, true, `Expected ${slot} to pass verification`);
      assert.equal(res.validChecks[slot].Code, 'VERIFIED');
    }
    assert.equal(res.tallCheck.Ok, false);
    assert.equal(res.tallCheck.Code, 'ROW_HEIGHT_NOT_NORMALIZED');
    assert.equal(res.htmlCheck.Ok, false);
    assert.equal(res.htmlCheck.Code, 'UNCONVERTED_HTML_XLS');
    assert.equal(res.encryptedCheck.Ok, false);
    assert.equal(res.encryptedCheck.Code, 'PASSWORD_REQUIRED');
    assert.equal(res.mismatchCheck.Ok, false);
    assert.equal(res.mismatchCheck.Code, 'SLOT_SCHEMA_MISMATCH');
  });

  it('5. 실서버 E2E 연동(정상 5종 + 설치/Doctor): pop → 5종 변환·검증·업로드 → PC 원본 파일 즉시 삭제 → 완료 보고까지 검증한다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'e2e-ok-fixtures-'));
      const workTempDir = path.join(tempRoot, 'e2e-ok-work-temp');
      const validBuffers = buildValidFiveSlotBuffers(15);
      for (const slot of STATS_DOWNLOAD_SLOTS) {
        fs.writeFileSync(path.join(fixtureDir, `${slot}.xlsx`), validBuffers[slot]);
      }

      const enqRes = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-22',
        }),
      });
      assert.equal(enqRes.status, 201);
      const enqueued = await enqRes.json();

      const installTargetDir = path.join(tempRoot, 'installed-collector');
      fs.mkdirSync(installTargetDir, { recursive: true });
      fs.writeFileSync(
        path.join(installTargetDir, 'config.json'),
        JSON.stringify(
          {
            serverBaseUrl: srv.hostOnlyUrl,
            agentToken: TEST_AGENT_TOKEN,
            downloadReason: '실적 확인',
            workTempDir,
          },
          null,
          2,
        ),
        'utf8',
      );

      const installRun = spawnSync(
        PWSH_BIN,
        [
          '-NoLogo',
          '-NoProfile',
          '-File',
          installerScriptPath,
          '-InstallDir',
          installTargetDir,
          '-NonInteractive',
          '-SkipStartupRegistration',
          '-SkipDoctor',
        ],
        { encoding: 'utf8' },
      );
      assert.equal(
        installRun.status,
        0,
        `Installer failed:\n${installRun.stdout}\n${installRun.stderr}`,
      );
      assert.equal(fs.existsSync(path.join(installTargetDir, 'mhis-stats-collector.ps1')), true);
      assert.equal(fs.existsSync(path.join(installTargetDir, 'install-collector.ps1')), false);
      assert.equal(fs.existsSync(path.join(installTargetDir, 'check-status.bat')), true);
      assert.equal(fs.existsSync(path.join(installTargetDir, '설치-및-사용-매뉴얼.md')), true);

      const cycleOut = await runPwshJsonAsync(`
$cfg = Read-MhisCollectorConfig -ConfigPath ${JSON.stringify(path.join(installTargetDir, 'config.json'))}
$visitedOrder = [System.Collections.Generic.List[string]]::new()
$createdRawPaths = [System.Collections.Generic.List[string]]::new()
$bannerEvents = [System.Collections.Generic.List[string]]::new()

$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound         = $true
            HasVisibleMainWindow = $true
            MainWindowTitle      = '정신건강사례관리시스템'
            MainWindowWidth      = 1400
            MainWindowHeight     = 900
            ModalTitles          = @()
            VisibleUiLabels      = @('통계및지표', '사례관리')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($msg) [void]$bannerEvents.Add("SHOW:$msg") }.GetNewClosure()
    UpdateWorkingNotice = { param($msg) [void]$bannerEvents.Add("UPDATE:$msg") }.GetNewClosure()
    HideWorkingNotice = { [void]$bannerEvents.Add("HIDE") }.GetNewClosure()
    CaptureInputBaseline = {
        return [PSCustomObject]@{ CursorX = 200; CursorY = 200; LastInputTick = 1000 }
    }.GetNewClosure()
    ReadCurrentInputState = {
        param($b)
        return [PSCustomObject]@{ CursorX = 200; CursorY = 200; LastInputTick = 1000; EscapePressed = $false; ForegroundAllowed = $true }
    }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        [void]$visitedOrder.Add("$($ctx.SlotSpec.Order):$($slot):$($ctx.StartDate)~$($ctx.EndDate)")
        $rawXls = Join-Path $ctx.JobWorkDir "raw_$slot.xls"
        [System.IO.File]::WriteAllText($rawXls, '<html>raw-temp-pii</html>', [System.Text.Encoding]::UTF8)
        [void]$createdRawPaths.Add($rawXls)
        [void]$createdRawPaths.Add($ctx.TargetXlsx)
        $fixtureFile = Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx"
        Copy-Item -Path $fixtureFile -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{
            Status          = 'EXPORTED'
            Step            = '완료'
            Notice          = ''
            RawFilePaths    = @($rawXls)
            UpdatedBaseline = $ctx.InputBaseline
        }
    }.GetNewClosure()
}

$res = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle           = $res
    visitedOrder    = @($visitedOrder)
    createdRawPaths = @($createdRawPaths)
    bannerFirst     = $bannerEvents[0]
    bannerLast      = $bannerEvents[$bannerEvents.Count - 1]
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(cycleOut.cycle.Processed, true);
      assert.equal(cycleOut.cycle.Halted, false);
      assert.equal(cycleOut.cycle.Phase, 'COMPLETED');
      assert.equal(cycleOut.cycle.ServerJobStatus, 'COMPLETED');
      assert.equal(cycleOut.cycle.UploadedSlots.length, 5);
      assert.deepEqual(cycleOut.visitedOrder, [
        '1:1.개별상담:2026-12-01~2026-12-22',
        '2:2.자원조정:2026-12-01~2026-12-22',
        '3:3.일반상담:2026-12-01~2026-12-22',
        '4:4.등퇴록대장:2026-12-01~2026-12-22',
        '5:5.ISP수립:2026-12-01~2026-12-22',
      ]);
      assert.match(cycleOut.bannerFirst, /^SHOW:/);
      assert.equal(cycleOut.bannerLast, 'HIDE');

      for (const tempFile of cycleOut.createdRawPaths) {
        assert.equal(
          fs.existsSync(tempFile),
          false,
          `PC local file must be deleted after upload: ${tempFile}`,
        );
      }
      assert.equal(fs.existsSync(path.join(workTempDir, enqueued.queueId)), false);

      const statusSummary = await fetch(`${srv.baseUrl}/status`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(statusSummary.effectiveAgentState, 'CONNECTED');
      assert.equal(statusSummary.mhisLoggedIn, true);

      const finalJob = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(finalJob.status, 'COMPLETED');
      assert.equal(finalJob.summary.successCount, 5);
    } finally {
      await srv.close();
    }
  });

  it('6. 실패 시 무재시도 및 부분 성공·NO_DATA 처리: 중간 화면 실패 시 자동 재시도 없이 즉시 멈추고 파일·단계·안내문구를 서버에 보고한다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'partial-fixtures-'));
      const validBuffers = buildValidFiveSlotBuffers(15);
      for (const slot of STATS_DOWNLOAD_SLOTS) {
        fs.writeFileSync(path.join(fixtureDir, `${slot}.xlsx`), validBuffers[slot]);
      }

      const enqueued = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-11-01',
          endDate: '2026-11-30',
        }),
      }).then((r) => r.json());

      const out = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'partial-work'))}
})

$callCounts = @{}
$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1280; MainWindowHeight = 800; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 50 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 50; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        if (-not $callCounts.ContainsKey($slot)) { $callCounts[$slot] = 0 }
        $callCounts[$slot] += 1

        if ($slot -eq '2.자원조정') {
            return [PSCustomObject]@{ Status = 'NO_DATA'; Step = '조회'; Notice = '조회된 데이터가 없습니다.' }
        }
        if ($slot -eq '4.등퇴록대장') {
            return [PSCustomObject]@{ Status = 'FAILED'; Step = '사유 선택'; Notice = '다운로드 사유 입력 팝업 응답 없음' }
        }
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle      = $cycle
    callCounts = $callCounts
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(out.cycle.Halted, true);
      assert.equal(out.cycle.Phase, 'HALTED_ON_SLOT_FAILURE');
      assert.equal(out.cycle.FailedSlot, '4.등퇴록대장');
      assert.equal(out.cycle.FailedStep, '사유 선택');
      assert.equal(out.cycle.ServerJobStatus, 'PARTIAL_COMPLETED');

      assert.equal(out.callCounts['1.개별상담'], 1);
      assert.equal(out.callCounts['2.자원조정'], 1);
      assert.equal(out.callCounts['3.일반상담'], 1);
      assert.equal(out.callCounts['4.등퇴록대장'], 1, 'Failed slot must NEVER be automatically retried');
      assert.equal(out.callCounts['5.ISP수립'] ?? 0, 0, 'Must stop immediately without running slot 5');

      const jobOnServer = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());

      assert.equal(jobOnServer.status, 'PARTIAL_COMPLETED');
      assert.deepEqual(jobOnServer.summary, {
        totalSlots: 5,
        successCount: 2,
        failedCount: 2,
        noDataCount: 1,
        pendingCount: 0,
      });

      const slot2 = jobOnServer.files.find((f) => f.slot === '2.자원조정');
      assert.equal(slot2.status, 'NO_DATA');

      const slot4 = jobOnServer.files.find((f) => f.slot === '4.등퇴록대장');
      assert.equal(slot4.status, 'FAILED');
      assert.match(slot4.failureReason, /4\.등퇴록대장/);
      assert.match(slot4.failureReason, /단계: 사유 선택/);
      assert.match(slot4.failureReason, /다운로드 사유 입력 팝업 응답 없음/);
    } finally {
      await srv.close();
    }
  });

  it('7. 암호 해제 막힘 시 멈춤: 암호 걸린 파일 감지 시 즉시 멈추고 서버에 LOGGED_OUT(계정 입력 대기)과 슬롯 사유를 보고하며 암호화 원본은 업로드하지 않는다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'pw-fixtures-'));
      const validBuffers = buildValidFiveSlotBuffers(15);
      fs.writeFileSync(path.join(fixtureDir, '1.개별상담.xlsx'), validBuffers['1.개별상담']);
      fs.writeFileSync(path.join(fixtureDir, '2.자원조정.xlsx'), validBuffers['2.자원조정']);
      fs.writeFileSync(path.join(fixtureDir, '3.일반상담.encrypted.xls'), buildFakeEncryptedOle2Buffer());

      const enqueued = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-15',
        }),
      }).then((r) => r.json());

      const pwWorkDir = path.join(tempRoot, 'pw-work');
      const out = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(pwWorkDir)}
})

$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1280; MainWindowHeight = 800; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 50 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 50; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        if ($slot -eq '3.일반상담') {
            Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} '3.일반상담.encrypted.xls') -Destination $ctx.TargetXlsx -Force
            return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '저장'; Notice = '' }
        }
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
}

Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(out.Halted, true);
      assert.equal(out.RequiresMhisAccountInput, true);
      assert.equal(out.Phase, 'HALTED_AWAITING_MHIS_CREDENTIALS');
      assert.equal(out.BlockedSlot, '3.일반상담');
      assert.equal(out.UploadedSlots.length, 2);

      const srvStatus = await fetch(`${srv.baseUrl}/status`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(srvStatus.effectiveAgentState, 'LOGGED_OUT');
      assert.equal(srvStatus.mhisLoggedIn, false);

      const jobOnServer = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(jobOnServer.status, 'IN_PROGRESS');
      const blockedSlot = jobOnServer.files.find((f) => f.slot === '3.일반상담');
      assert.equal(blockedSlot.status, 'FAILED');
      assert.match(blockedSlot.failureReason, /암호 해제 실패/);
      assert.match(blockedSlot.failureReason, /MHIS 계정/);

      const dlBlocked = await fetch(
        `${srv.baseUrl}/queue/${enqueued.queueId}/files/${encodeURIComponent('3.일반상담')}`,
        { headers: { 'x-test-auth': 'staff' } },
      );
      assert.equal(dlBlocked.status, 404);
      assert.equal(fs.existsSync(path.join(pwWorkDir, enqueued.queueId)), false);
    } finally {
      await srv.close();
    }
  });

  it('8. 사용자 창 개입 즉시 중단 및 진행 중 취소(409): 마우스 이동·포커스 이탈 시 즉시 중단하고 안내 배너와 임시 파일을 정리한다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'interrupt-fixtures-'));
      const validBuffers = buildValidFiveSlotBuffers(15);
      fs.writeFileSync(path.join(fixtureDir, '1.개별상담.xlsx'), validBuffers['1.개별상담']);

      const enqueued = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-10',
        }),
      }).then((r) => r.json());

      const out = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'interrupt-work'))}
})

$events = [System.Collections.Generic.List[string]]::new()
$readCalls = [System.Collections.Generic.List[int]]::new()
$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1280; MainWindowHeight = 800; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) [void]$events.Add('SHOW') }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = { [void]$events.Add('HIDE') }.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 100; CursorY = 100; LastInputTick = 500 } }.GetNewClosure()
    ReadCurrentInputState = {
        param($b)
        [void]$readCalls.Add(1)
        if ($readCalls.Count -ge 2) {
            return [PSCustomObject]@{ CursorX = 320; CursorY = 480; LastInputTick = 590; EscapePressed = $false; ForegroundAllowed = $true }
        }
        return [PSCustomObject]@{ CursorX = 100; CursorY = 100; LastInputTick = 500; EscapePressed = $false; ForegroundAllowed = $true }
    }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} '1.개별상담.xlsx') -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle     = $cycle
    hideCount = @($events | Where-Object { $_ -eq 'HIDE' }).Count
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(out.cycle.Halted, true);
      assert.equal(out.cycle.UserInterrupted, true);
      assert.equal(out.cycle.Phase, 'HALTED_USER_INTERRUPTED');
      assert.equal(out.cycle.FailedSlot, '2.자원조정');
      assert.equal(out.hideCount, 1);

      const jobOnServer = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(jobOnServer.status, 'PARTIAL_COMPLETED');
      assert.equal(jobOnServer.summary.successCount, 1);
      const slot2 = jobOnServer.files.find((f) => f.slot === '2.자원조정');
      assert.match(slot2.failureReason, /마우스를 움직여/);

      const enqueuedCancel = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-10',
        }),
      }).then((r) => r.json());

      const validAll = buildValidFiveSlotBuffers(15);
      for (const s of STATS_DOWNLOAD_SLOTS) {
        fs.writeFileSync(path.join(fixtureDir, `${s}.xlsx`), validAll[s]);
      }

      const cancelOut = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'cancel-work'))}
})
$ranSlots = [System.Collections.Generic.List[string]]::new()
$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1280; MainWindowHeight = 800; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        [void]$ranSlots.Add($slot)
        if ($slot -eq '2.자원조정') {
            $cancelSpec = [PSCustomObject]@{
                Method      = 'POST'
                Url         = "${srv.baseUrl}/queue/${enqueuedCancel.queueId}/cancel"
                Headers     = @{ 'x-test-auth' = 'staff' }
                ContentType = $null
                JsonBody    = $null
                BodyBytes   = $null
            }
            [void](& $nodeFetchBridge $cancelSpec)
        }
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
}
$cRes = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle    = $cRes
    ranSlots = @($ranSlots)
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(cancelOut.cycle.CancelledMidRun, true);
      assert.equal(cancelOut.cycle.Phase, 'CANCELLED_BY_SERVER');
      assert.deepEqual(cancelOut.ranSlots, ['1.개별상담', '2.자원조정']);
    } finally {
      await srv.close();
    }
  });

  it('9. 시작 시 Chrome 전면 허용·MHIS 전면 전환·기준점 시점·사용자 입력 중단·전환 실패 보고 및 이전 전면 창(Chrome) 복귀를 검증한다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'fg-fixtures-'));
      const validBuffers = buildValidFiveSlotBuffers(15);
      for (const slot of STATS_DOWNLOAD_SLOTS) {
        fs.writeFileSync(path.join(fixtureDir, `${slot}.xlsx`), validBuffers[slot]);
      }

      const enqueuedOk = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-22',
        }),
      }).then((r) => r.json());

      const chromeStartOk = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'fg-ok-work'))}
})

$windowState = @{
    ForegroundTitle = '의뢰대장 - Chrome'
    CursorX         = 780
    CursorY         = 420
    LastInputTick   = 920
}
$timeline = [System.Collections.Generic.List[string]]::new()

$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = '정신건강사례관리시스템(MHIS)'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표', '사례관리')
        }
    }.GetNewClosure()
    CaptureForegroundWindow = {
        [void]$timeline.Add("CAPTURE_FG:$($windowState.ForegroundTitle)")
        return [PSCustomObject]@{ Title = $windowState.ForegroundTitle; Handle = 101 }
    }.GetNewClosure()
    ActivateMhisWindow = {
        param($c)
        [void]$timeline.Add("ACTIVATE_MHIS_FROM:$($windowState.ForegroundTitle)")
        $windowState.ForegroundTitle = 'MiPlatform330 - 정신건강사례관리시스템'
        $windowState.LastInputTick = 1050
        return [PSCustomObject]@{
            Ok              = $true
            ReasonCode      = 'MHIS_FOREGROUND_READY'
            Step            = 'MHIS 전면 전환'
            ReasonText      = 'MHIS(MiPlatform330) 창을 전면으로 전환했습니다.'
            ForegroundTitle = $windowState.ForegroundTitle
        }
    }.GetNewClosure()
    RestoreForegroundWindow = {
        param($prior)
        $windowState.ForegroundTitle = [string]$prior.Title
        [void]$timeline.Add("RESTORE_FG:$($windowState.ForegroundTitle)")
        return [PSCustomObject]@{ Restored = $true; Reason = 'RESTORED' }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) [void]$timeline.Add('SHOW_BANNER') }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = { [void]$timeline.Add('HIDE_BANNER') }.GetNewClosure()
    CaptureInputBaseline = {
        [void]$timeline.Add("BASELINE_AT:$($windowState.ForegroundTitle):tick=$($windowState.LastInputTick)")
        return [PSCustomObject]@{
            CursorX       = $windowState.CursorX
            CursorY       = $windowState.CursorY
            LastInputTick = $windowState.LastInputTick
        }
    }.GetNewClosure()
    ReadCurrentInputState = {
        param($b)
        $allowed = ($windowState.ForegroundTitle -like 'MiPlatform*')
        return [PSCustomObject]@{
            CursorX           = $windowState.CursorX
            CursorY           = $windowState.CursorY
            LastInputTick     = $windowState.LastInputTick
            EscapePressed     = $false
            ForegroundAllowed = $allowed
            ForegroundTitle   = $windowState.ForegroundTitle
        }
    }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = ''; UpdatedBaseline = $ctx.InputBaseline }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle           = $cycle
    timeline        = @($timeline)
    finalForeground = $windowState.ForegroundTitle
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(chromeStartOk.cycle.Processed, true);
      assert.equal(chromeStartOk.cycle.Halted, false);
      assert.equal(chromeStartOk.cycle.Phase, 'COMPLETED');
      assert.equal(chromeStartOk.cycle.UploadedSlots.length, 5);
      assert.equal(chromeStartOk.finalForeground, '의뢰대장 - Chrome');
      assert.deepEqual(chromeStartOk.timeline, [
        'CAPTURE_FG:의뢰대장 - Chrome',
        'SHOW_BANNER',
        'ACTIVATE_MHIS_FROM:의뢰대장 - Chrome',
        'BASELINE_AT:MiPlatform330 - 정신건강사례관리시스템:tick=1050',
        'HIDE_BANNER',
        'RESTORE_FG:의뢰대장 - Chrome',
      ]);

      const jobOk = await fetch(`${srv.baseUrl}/queue/${enqueuedOk.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(jobOk.status, 'COMPLETED');
      assert.equal(jobOk.summary.successCount, 5);

      const enqueuedInputAfterStart = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-22',
        }),
      }).then((r) => r.json());

      const postStartInterrupt = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'fg-interrupt-work'))}
})

$windowState = @{
    ForegroundTitle = '의뢰대장 - Chrome'
    CursorX         = 500
    CursorY         = 300
    LastInputTick   = 2000
}
$slotReadCount = [System.Collections.Generic.List[int]]::new()

$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    CaptureForegroundWindow = {
        return [PSCustomObject]@{ Title = $windowState.ForegroundTitle; Handle = 202 }
    }.GetNewClosure()
    ActivateMhisWindow = {
        param($c)
        $windowState.ForegroundTitle = 'MiPlatform330'
        $windowState.LastInputTick = 2120
        return [PSCustomObject]@{ Ok = $true; Step = 'MHIS 전면 전환'; ReasonText = '전환 성공' }
    }.GetNewClosure()
    RestoreForegroundWindow = {
        param($prior)
        $windowState.ForegroundTitle = [string]$prior.Title
        return [PSCustomObject]@{ Restored = $true; Reason = 'RESTORED' }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = {
        return [PSCustomObject]@{
            CursorX       = $windowState.CursorX
            CursorY       = $windowState.CursorY
            LastInputTick = $windowState.LastInputTick
        }
    }.GetNewClosure()
    ReadCurrentInputState = {
        param($b)
        [void]$slotReadCount.Add(1)
        if ($slotReadCount.Count -ge 2) {
            $windowState.LastInputTick = 2480
        }
        return [PSCustomObject]@{
            CursorX           = $windowState.CursorX
            CursorY           = $windowState.CursorY
            LastInputTick     = $windowState.LastInputTick
            EscapePressed     = $false
            ForegroundAllowed = ($windowState.ForegroundTitle -like 'MiPlatform*')
            ForegroundTitle   = $windowState.ForegroundTitle
        }
    }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle           = $cycle
    finalForeground = $windowState.ForegroundTitle
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(postStartInterrupt.cycle.Halted, true);
      assert.equal(postStartInterrupt.cycle.UserInterrupted, true);
      assert.equal(postStartInterrupt.cycle.Phase, 'HALTED_USER_INTERRUPTED');
      assert.equal(postStartInterrupt.cycle.FailedSlot, '2.자원조정');
      assert.equal(postStartInterrupt.finalForeground, '의뢰대장 - Chrome');

      const interruptedJob = await fetch(`${srv.baseUrl}/queue/${enqueuedInputAfterStart.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(interruptedJob.status, 'PARTIAL_COMPLETED');
      const interruptedSlot2 = interruptedJob.files.find((f) => f.slot === '2.자원조정');
      assert.match(interruptedSlot2.failureReason, /키보드 또는 마우스 입력이 감지/);

      const enqueuedSwitchFail = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-22',
        }),
      }).then((r) => r.json());

      const switchFailOut = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'fg-fail-work'))}
})
$failState = @{
    RestoredTo   = ''
    ExportCalled = $false
}

$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    CaptureForegroundWindow = {
        return [PSCustomObject]@{ Title = '의뢰대장 - Chrome'; Handle = 303 }
    }.GetNewClosure()
    ActivateMhisWindow = {
        param($c)
        return [PSCustomObject]@{
            Ok         = $false
            ReasonCode = 'MHIS_FOREGROUND_SWITCH_FAILED'
            Step       = 'MHIS 전면 전환'
            ReasonText = 'MHIS(MiPlatform330) 창을 전면으로 전환하지 못했습니다 (현재 전면 창: 의뢰대장 - Chrome).'
        }
    }.GetNewClosure()
    RestoreForegroundWindow = {
        param($prior)
        $failState.RestoredTo = [string]$prior.Title
        return [PSCustomObject]@{ Restored = $true; Reason = 'RESTORED' }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 0; CursorY = 0; LastInputTick = 0 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 0; CursorY = 0; LastInputTick = 0; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $failState.ExportCalled = $true
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle        = $cycle
    restoredTo   = $failState.RestoredTo
    exportCalled = $failState.ExportCalled
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(switchFailOut.cycle.Halted, true);
      assert.equal(switchFailOut.cycle.UserInterrupted, false);
      assert.equal(switchFailOut.cycle.Phase, 'HALTED_ON_FOREGROUND_ACTIVATION_FAILURE');
      assert.equal(switchFailOut.cycle.FailedSlot, '1.개별상담');
      assert.equal(switchFailOut.cycle.FailedStep, 'MHIS 전면 전환');
      assert.equal(switchFailOut.exportCalled, false);
      assert.equal(switchFailOut.restoredTo, '의뢰대장 - Chrome');

      const switchFailJob = await fetch(`${srv.baseUrl}/queue/${enqueuedSwitchFail.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(switchFailJob.status, 'FAILED');
      assert.match(switchFailJob.failureReason, /MHIS 전면 전환/);
      assert.match(switchFailJob.failureReason, /전면으로 전환하지 못했습니다/);
    } finally {
      await srv.close();
    }
  });

  it('10. mhisAccountId 기반 파일 암호 자동 해제: 설정된 계정 아이디로 암호 걸린 파일을 바로 열어 완료하고, 불일치 아이디는 재시도 없이 계정 대기 상태로 멈춘다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'account-pw-fixtures-'));
      const validBuffers = buildValidFiveSlotBuffers(15);
      for (const slot of STATS_DOWNLOAD_SLOTS) {
        fs.writeFileSync(path.join(fixtureDir, `${slot}.xlsx`), validBuffers[slot]);
      }
      const encryptedFakePath = path.join(fixtureDir, 'encrypted.ole2.xls');
      fs.writeFileSync(encryptedFakePath, buildFakeEncryptedOle2Buffer());

      const enqueuedUnlockOk = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-22',
        }),
      }).then((r) => r.json());

      const unlockOkOut = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    mhisAccountId = 'collector_staff01'
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'unlock-ok-work'))}
})

$unlockedSlots = [System.Collections.Generic.List[string]]::new()
$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        if ($slot -in @('3.일반상담', '4.등퇴록대장')) {
            Copy-Item -Path ${JSON.stringify(encryptedFakePath)} -Destination $ctx.TargetXlsx -Force
            return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '저장'; Notice = '' }
        }
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
    UnlockEncryptedSlotXlsx = {
        param($uCtx)
        $slot = $uCtx.SlotSpec.Slot
        [void]$unlockedSlots.Add("$($slot):$($uCtx.Password)")
        if ($uCtx.Password -eq 'collector_staff01') {
            Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $uCtx.TargetXlsx -Force
            return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '암호 해제 완료'; Notice = ''; UpdatedBaseline = $uCtx.InputBaseline }
        }
        return [PSCustomObject]@{ Status = 'PASSWORD_BLOCKED'; Step = '암호 해제'; Notice = '설정된 mhisAccountId가 파일 암호와 일치하지 않습니다.'; UpdatedBaseline = $uCtx.InputBaseline }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle         = $cycle
    unlockedSlots = @($unlockedSlots)
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(unlockOkOut.cycle.Processed, true);
      assert.equal(unlockOkOut.cycle.Halted, false);
      assert.equal(unlockOkOut.cycle.Phase, 'COMPLETED');
      assert.equal(unlockOkOut.cycle.UploadedSlots.length, 5);
      assert.deepEqual(unlockOkOut.unlockedSlots, [
        '3.일반상담:collector_staff01',
        '4.등퇴록대장:collector_staff01',
      ]);

      const unlockedJob = await fetch(`${srv.baseUrl}/queue/${enqueuedUnlockOk.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(unlockedJob.status, 'COMPLETED');
      assert.equal(unlockedJob.summary.successCount, 5);

      const enqueuedWrongId = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-22',
        }),
      }).then((r) => r.json());

      const wrongIdOut = await runPwshJsonAsync(`
$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    mhisAccountId = 'wrong_staff99'
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'unlock-wrong-work'))}
})

$unlockAttempts = [System.Collections.Generic.List[string]]::new()
$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        if ($slot -eq '2.자원조정') {
            Copy-Item -Path ${JSON.stringify(encryptedFakePath)} -Destination $ctx.TargetXlsx -Force
            return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '저장'; Notice = '' }
        }
        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{ Status = 'EXPORTED'; Step = '완료'; Notice = '' }
    }.GetNewClosure()
    UnlockEncryptedSlotXlsx = {
        param($uCtx)
        [void]$unlockAttempts.Add("$($uCtx.SlotSpec.Slot):$($uCtx.Password)")
        return [PSCustomObject]@{
            Status          = 'PASSWORD_BLOCKED'
            Step            = '암호 해제'
            Notice          = '설정된 mhisAccountId가 파일 암호와 일치하지 않습니다.'
            UpdatedBaseline = $uCtx.InputBaseline
        }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge
[PSCustomObject]@{
    cycle          = $cycle
    unlockAttempts = @($unlockAttempts)
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(wrongIdOut.cycle.Halted, true);
      assert.equal(wrongIdOut.cycle.RequiresMhisAccountInput, true);
      assert.equal(wrongIdOut.cycle.Phase, 'HALTED_AWAITING_MHIS_CREDENTIALS');
      assert.equal(wrongIdOut.cycle.BlockedSlot, '2.자원조정');
      assert.deepEqual(wrongIdOut.unlockAttempts, ['2.자원조정:wrong_staff99']);

      const wrongJob = await fetch(`${srv.baseUrl}/queue/${enqueuedWrongId.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      const slot2Wrong = wrongJob.files.find((f) => f.slot === '2.자원조정');
      assert.equal(slot2Wrong.status, 'FAILED');
      assert.match(slot2Wrong.failureReason, /mhisAccountId가 파일 암호와 일치하지 않습니다/);
    } finally {
      await srv.close();
    }
  });

  it('11. 관리자 다운로드 패키지 설치 흐름: 주소·토큰 자동 포함 zip을 풀고 설치 시 mhisAccountId만 물어보며, 기존 config.json이 있으면 그대로 보존한다', async () => {
    const store = new Map();
    const statsTempDir = fs.mkdtempSync(path.join(tempRoot, 'auto-pkg-srv-'));
    const getData = (key, fallback) =>
      store.has(key) ? structuredClone(store.get(key)) : structuredClone(fallback);
    const persistData = async (key, value) => {
      store.set(key, structuredClone(value));
    };
    const requireAuth = (req, res, next) => {
      if (!req.headers['x-test-auth']) return res.status(401).json({ success: false });
      req.auth = {
        id: 'tester',
        role: req.headers['x-test-auth'] === 'admin' ? 'admin' : 'user',
      };
      return next();
    };
    const requireAdmin = (req, res, next) => {
      if (req.headers['x-test-auth'] !== 'admin') {
        return res.status(403).json({ success: false, code: 'ADMIN_REQUIRED' });
      }
      req.auth = { id: 'admin-jun', role: 'admin' };
      return next();
    };

    const mhis = createMhisTransferSystem({
      getData,
      persistData,
      requireAuth,
      requireAdmin,
      statsTempDir,
      env: {},
    });
    await mhis.tokenProvider.bootstrap();

    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api/mhis', mhis.router);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/mhis`;

    try {
      const dlRes = await fetch(`${baseUrl}/collector/download`, {
        headers: { 'x-test-auth': 'admin' },
      });
      assert.equal(dlRes.status, 200);
      const zipPath = path.join(tempRoot, 'downloaded-collector.zip');
      fs.writeFileSync(zipPath, Buffer.from(await dlRes.arrayBuffer()));

      const extractRoot = fs.mkdtempSync(path.join(tempRoot, 'extracted-pkg-'));
      runPwshJson(`
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::ExtractToDirectory(${JSON.stringify(zipPath)}, ${JSON.stringify(extractRoot)})
[PSCustomObject]@{ ok = $true } | ConvertTo-Json -Compress
`);

      const extractedPkgDir = path.join(extractRoot, 'mhis-stats-collector');
      const extractedInstaller = path.join(extractedPkgDir, 'install-collector.ps1');
      assert.equal(fs.existsSync(extractedInstaller), true);
      assert.equal(fs.existsSync(path.join(extractedPkgDir, 'config.json')), true);

      const freshInstallDir = path.join(tempRoot, 'fresh-office-install');
      const firstInstall = spawnSync(
        PWSH_BIN,
        [
          '-NoLogo',
          '-NoProfile',
          '-File',
          extractedInstaller,
          '-InstallDir',
          freshInstallDir,
          '-SkipStartupRegistration',
          '-SkipDoctor',
        ],
        {
          encoding: 'utf8',
          input: 'office_mhis_01\n',
        },
      );
      assert.equal(
        firstInstall.status,
        0,
        `Fresh interactive install failed:\n${firstInstall.stdout}\n${firstInstall.stderr}`,
      );
      assert.doesNotMatch(firstInstall.stdout, /의뢰대장 주소를 입력하세요/);
      assert.doesNotMatch(firstInstall.stdout, /수집 토큰.*붙여넣으세요/);
      assert.match(firstInstall.stdout, /서버 주소·토큰 자동 설정 확인 완료/);

      const installedCfg1 = JSON.parse(
        fs.readFileSync(path.join(freshInstallDir, 'config.json'), 'utf8'),
      );
      assert.equal(installedCfg1.serverBaseUrl, baseUrl);
      assert.equal(installedCfg1.mhisAccountId, 'office_mhis_01');
      assert.equal(installedCfg1.agentToken.length >= 32, true);

      installedCfg1.pollIntervalSeconds = 15;
      fs.writeFileSync(
        path.join(freshInstallDir, 'config.json'),
        JSON.stringify(installedCfg1, null, 2),
        'utf8',
      );

      const mutatedSourceCfg = {
        ...JSON.parse(fs.readFileSync(path.join(extractedPkgDir, 'config.json'), 'utf8')),
        serverBaseUrl: 'https://different-center.example.org/api/mhis',
        agentToken: 'different-source-token-should-not-overwrite',
      };
      fs.writeFileSync(
        path.join(extractedPkgDir, 'config.json'),
        JSON.stringify(mutatedSourceCfg, null, 2),
        'utf8',
      );

      const secondInstall = spawnSync(
        PWSH_BIN,
        [
          '-NoLogo',
          '-NoProfile',
          '-File',
          extractedInstaller,
          '-InstallDir',
          freshInstallDir,
          '-SkipStartupRegistration',
          '-SkipDoctor',
        ],
        {
          encoding: 'utf8',
          input: 'should_not_be_used\n',
        },
      );
      assert.equal(
        secondInstall.status,
        0,
        `Re-install failed:\n${secondInstall.stdout}\n${secondInstall.stderr}`,
      );
      assert.match(secondInstall.stdout, /기존 설정 파일 보존 완료/);

      const preservedCfg = JSON.parse(
        fs.readFileSync(path.join(freshInstallDir, 'config.json'), 'utf8'),
      );
      assert.equal(preservedCfg.serverBaseUrl, baseUrl);
      assert.equal(preservedCfg.agentToken, installedCfg1.agentToken);
      assert.equal(preservedCfg.mhisAccountId, 'office_mhis_01');
      assert.equal(preservedCfg.pollIntervalSeconds, 15);

      const hbCheck = await runPwshJsonAsync(`
$cfg = Read-MhisCollectorConfig -ConfigPath ${JSON.stringify(path.join(freshInstallDir, 'config.json'))}
$hb = Build-MhisHeartbeatRequest -BaseUrl $cfg.ServerBaseUrl -AgentToken $cfg.AgentToken -State 'CONNECTED' -MhisLoggedIn $true
(& $nodeFetchBridge $hb) | ConvertTo-Json -Depth 5 -Compress
`);
      assert.equal(hbCheck.Ok, true);
      assert.equal(hbCheck.StatusCode, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('12. MHIS UIA 메뉴 탐색 회귀(2026-12-23 실측): RawViewWalker 병행 재귀·다중 최상위 창·공백 정규화·단계별 3회 재시도·tree_item/ExpandCollapse 우선·개인정보 제외 진단이 정확히 동작한다', () => {
    const out = runPwshJson(`
Import-Module ${JSON.stringify(platformModulePath)} -Force

function New-MockUiaNode {
    param(
        [string]$Id,
        [string]$Name,
        [string]$ControlType = 'ControlType.Text',
        [object[]]$RawChildren = @(),
        [string]$ExpandState = '',
        [bool]$HasInvoke = $false,
        [bool]$HasSelect = $false,
        $Rect = $null,
        [System.Collections.Generic.List[string]]$ActionLog = $null
    )
    $node = [PSCustomObject]@{
        NodeId      = $Id
        RuntimeId   = @(42, [Math]::Abs($Id.GetHashCode()))
        RawChildren = @($RawChildren)
        Current     = [PSCustomObject]@{
            Name              = $Name
            IsEnabled         = $true
            ControlType       = [PSCustomObject]@{ ProgrammaticName = $ControlType }
            BoundingRectangle = if ($null -ne $Rect) {
                $Rect
            } else {
                [PSCustomObject]@{ IsEmpty = $true; Left = 0; Top = 0; Width = 0; Height = 0 }
            }
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($ExpandState)) {
        $ecStateHolder = [PSCustomObject]@{ ExpandCollapseState = $ExpandState }
        $ecObj = [PSCustomObject]@{
            Current = $ecStateHolder
            NodeId  = $Id
            LogRef  = $ActionLog
        }
        Add-Member -InputObject $ecObj -MemberType ScriptMethod -Name 'Expand' -Value {
            $this.Current.ExpandCollapseState = 'Expanded'
            if ($null -ne $this.LogRef) {
                [void]$this.LogRef.Add("EXPAND:$($this.NodeId)")
            }
        }
        Add-Member -InputObject $node -MemberType NoteProperty -Name 'ExpandCollapsePattern' -Value $ecObj
    }

    if ($HasInvoke) {
        $invObj = [PSCustomObject]@{ NodeId = $Id; LogRef = $ActionLog }
        Add-Member -InputObject $invObj -MemberType ScriptMethod -Name 'Invoke' -Value {
            if ($null -ne $this.LogRef) {
                [void]$this.LogRef.Add("INVOKE:$($this.NodeId)")
            }
        }
        Add-Member -InputObject $node -MemberType NoteProperty -Name 'InvokePattern' -Value $invObj
    }

    if ($HasSelect) {
        $selObj = [PSCustomObject]@{ NodeId = $Id; LogRef = $ActionLog }
        Add-Member -InputObject $selObj -MemberType ScriptMethod -Name 'Select' -Value {
            if ($null -ne $this.LogRef) {
                [void]$this.LogRef.Add("SELECT:$($this.NodeId)")
            }
        }
        Add-Member -InputObject $node -MemberType NoteProperty -Name 'SelectionItemPattern' -Value $selObj
    }

    return $node
}

function New-MockRawViewWalker {
    $parentMap = @{}
    $walker = [PSCustomObject]@{ ParentMap = $parentMap }
    Add-Member -InputObject $walker -MemberType ScriptMethod -Name 'BindTree' -Value {
        param($rootNode)
        $kids = @($rootNode.RawChildren)
        for ($i = 0; $i -lt $kids.Count; $i++) {
            $cur = $kids[$i]
            $next = if (($i + 1) -lt $kids.Count) { $kids[$i + 1] } else { $null }
            $this.ParentMap[$cur.NodeId] = $next
            $this.BindTree($cur)
        }
    }
    Add-Member -InputObject $walker -MemberType ScriptMethod -Name 'GetFirstChild' -Value {
        param($n)
        if ($null -ne $n.PSObject.Properties['ThrowOnFirstChild'] -and [bool]$n.ThrowOnFirstChild) {
            throw [System.InvalidOperationException]::new('Simulated broken MSAA child provider')
        }
        $kids = @($n.RawChildren)
        if ($kids.Count -gt 0) { return $kids[0] }
        return $null
    }
    Add-Member -InputObject $walker -MemberType ScriptMethod -Name 'GetNextSibling' -Value {
        param($n)
        if ($this.ParentMap.ContainsKey($n.NodeId)) {
            return $this.ParentMap[$n.NodeId]
        }
        return $null
    }
    return $walker
}

function Attach-FindAllItems {
    param($RootNode, [object[]]$FindAllItems)
    Add-Member -InputObject $RootNode -MemberType NoteProperty -Name 'FindAllItems' -Value @($FindAllItems) -Force
    Add-Member -InputObject $RootNode -MemberType ScriptMethod -Name 'FindAll' -Value {
        return $this.FindAllItems
    } -Force
}

$actions = [System.Collections.Generic.List[string]]::new()

$closeBtn = New-MockUiaNode -Id 'win1-close' -Name '닫기' -ControlType 'ControlType.Button'
$win1Root = New-MockUiaNode -Id 'win1-root' -Name '정신건강사례관리시스템 본문창' -ControlType 'ControlType.Window' -RawChildren @($closeBtn)
Attach-FindAllItems -RootNode $win1Root -FindAllItems @($closeBtn)

$brokenContainer = New-MockUiaNode -Id 'win2-broken' -Name '깨진컨테이너' -ControlType 'ControlType.Custom'
Add-Member -InputObject $brokenContainer -MemberType NoteProperty -Name 'ThrowOnFirstChild' -Value $true

$staticStatsText = New-MockUiaNode -Id 'win2-text-stats' -Name '통계및지표' -ControlType 'ControlType.Text' -HasInvoke $true -ActionLog $actions
$topMenuStats = New-MockUiaNode -Id 'win2-menu-stats' -Name '통계및지표' -ControlType 'ControlType.MenuItem' -HasInvoke $true -ActionLog $actions

$leafIndiv = New-MockUiaNode -Id 'tree-indiv-list' -Name '개별상담내역' -ControlType 'ControlType.TreeItem' -ExpandState 'LeafNode' -HasSelect $true -Rect ([PSCustomObject]@{ IsEmpty = $false; Left = 40; Top = 240; Width = 110; Height = 22 }) -ActionLog $actions

$branchIndiv = New-MockUiaNode -Id 'tree-indiv-folder' -Name '개별 상담' -ControlType 'ControlType.TreeItem' -ExpandState 'Collapsed' -RawChildren @($leafIndiv) -HasInvoke $true -ActionLog $actions

$tabChar = [char]9
$branchCase = New-MockUiaNode -Id 'tree-case-folder' -Name ("사례" + $tabChar + "관리") -ControlType 'ControlType.TreeItem' -ExpandState 'Collapsed' -RawChildren @($branchIndiv) -HasInvoke $true -ActionLog $actions

$treeStatsExpanded = New-MockUiaNode -Id 'tree-stats-root' -Name ' 통계 및 지표 ' -ControlType 'ControlType.TreeItem' -ExpandState 'Expanded' -RawChildren @($branchCase) -HasInvoke $true -ActionLog $actions

$nonControlPane = New-MockUiaNode -Id 'win2-raw-only-pane' -Name '' -ControlType 'ControlType.Pane' -RawChildren @($brokenContainer, $topMenuStats, $treeStatsExpanded)

$win2Root = New-MockUiaNode -Id 'win2-root' -Name 'MHIS 메뉴창' -ControlType 'ControlType.Window' -RawChildren @($staticStatsText, $nonControlPane)
Attach-FindAllItems -RootNode $win2Root -FindAllItems @($staticStatsText)

$walker = New-MockRawViewWalker
$walker.BindTree($win1Root)
$walker.BindTree($win2Root)

$multiWindowRoots = @(
    [PSCustomObject]@{ Handle = [IntPtr]1001; Top = 0; Element = $win1Root },
    [PSCustomObject]@{ Handle = [IntPtr]2002; Top = 0; Element = $win2Root }
)

$foundStats = Find-UiaElementByNames -Root $multiWindowRoots -CandidateNames @('통계및지표') -ExactMatch $true -Walker $walker
$menuOnlyRoots = @(
    [PSCustomObject]@{
        Handle  = [IntPtr]3003
        Element = (New-MockUiaNode -Id 'win3' -Name 'W3' -ControlType 'ControlType.Window' -RawChildren @($staticStatsText, $topMenuStats))
    }
)
$walkerMenuOnly = New-MockRawViewWalker
$walkerMenuOnly.BindTree($menuOnlyRoots[0].Element)
Attach-FindAllItems -RootNode $menuOnlyRoots[0].Element -FindAllItems @($staticStatsText)
$foundWhenNoTreeItem = Find-UiaElementByNames -Root $menuOnlyRoots -CandidateNames @('통계및지표') -ExactMatch $true -Walker $walkerMenuOnly

$getRootsCalls = [System.Collections.Generic.List[int]]::new()
$baseline = [PSCustomObject]@{ CursorX = 50; CursorY = 50; LastInputTick = 100 }
$navParams = @{
    MenuPath          = @('통계및지표', '사례관리', '개별상담', '개별상담 내역')
    GetRoots          = ({
        [void]$getRootsCalls.Add(1)
        if ($getRootsCalls.Count -eq 1) {
            return @([PSCustomObject]@{ Handle = [IntPtr]1001; Top = 0; Element = $win1Root })
        }
        return $multiWindowRoots
    }.GetNewClosure())
    BaselineRef       = ([ref]$baseline)
    ReadInputState    = ({
        param($b)
        return [PSCustomObject]@{ CursorX = 50; CursorY = 50; LastInputTick = 100; EscapePressed = $false; ForegroundAllowed = $true; ForegroundTitle = 'MHIS' }
    }.GetNewClosure())
    MaxAttemptsPerStep = 3
    RetryDelayMs       = 10
    PostActionDelayMs  = 10
    Walker             = $walker
    ClickPointAction   = ({
        param($x, $y, $hwnd)
        [void]$actions.Add("CLICK_POINT:$($x):$($y):hwnd=$([int]$hwnd)")
    }.GetNewClosure())
    DoubleClickPointAction = ({
        param($x, $y, $hwnd)
        [void]$actions.Add("DOUBLE_CLICK_POINT:$($x):$($y):hwnd=$([int]$hwnd)")
    }.GetNewClosure())
}
$navResult = Invoke-MhisMenuPathNavigation @navParams

$piiNodes = @(
    (New-MockUiaNode -Id 'diag-safe-1' -Name '통계및지표' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-safe-2' -Name '사례관리' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-safe-3' -Name '회원관리' -ControlType 'ControlType.MenuItem'),
    (New-MockUiaNode -Id 'diag-pii-1' -Name '김○○' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-2' -Name '김○○ 회원' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-3' -Name '박○○님 사례관리' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-4' -Name '테스트성명 회원' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-5' -Name '테스트성명 개별상담' -ControlType 'ControlType.Text'),
    (New-MockUiaNode -Id 'diag-pii-6' -Name '010-0000-0000 회원' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-7' -Name '20260001 사례관리' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-8' -Name '성명 이○○ 사례' -ControlType 'ControlType.TreeItem'),
    (New-MockUiaNode -Id 'diag-pii-9' -Name '사례관리' -ControlType 'ControlType.DataItem')
)
$diagWinA = New-MockUiaNode -Id 'diag-win-a' -Name '창A' -ControlType 'ControlType.Window' -RawChildren @($piiNodes[0], $piiNodes[3], $piiNodes[4], $piiNodes[5])
$diagWinB = New-MockUiaNode -Id 'diag-win-b' -Name '창B' -ControlType 'ControlType.Window' -RawChildren @($piiNodes[1..2] + $piiNodes[6..11])
Attach-FindAllItems -RootNode $diagWinA -FindAllItems @($piiNodes[0])
Attach-FindAllItems -RootNode $diagWinB -FindAllItems @()
$diagWalker = New-MockRawViewWalker
$diagWalker.BindTree($diagWinA)
$diagWalker.BindTree($diagWinB)

$failAttempts = [System.Collections.Generic.List[int]]::new()
$failBase = [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 }
$failParams = @{
    MenuPath           = @('존재하지않는메뉴')
    GetRoots           = ({
        [void]$failAttempts.Add(1)
        return @(
            [PSCustomObject]@{ Handle = [IntPtr]11; Element = $diagWinA },
            [PSCustomObject]@{ Handle = [IntPtr]22; Element = $diagWinB }
        )
    }.GetNewClosure())
    BaselineRef        = ([ref]$failBase)
    MaxAttemptsPerStep = 3
    RetryDelayMs       = 10
    PostActionDelayMs  = 10
    Walker             = $diagWalker
}
$failNav = Invoke-MhisMenuPathNavigation @failParams

$interruptCalls = [System.Collections.Generic.List[int]]::new()
$intBase = [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 }
$intParams = @{
    MenuPath           = @('존재하지않는메뉴')
    GetRoots           = ({
        [void]$interruptCalls.Add(1)
        return @([PSCustomObject]@{ Handle = [IntPtr]11; Element = $diagWinA })
    }.GetNewClosure())
    BaselineRef        = ([ref]$intBase)
    ReadInputState     = ({
        param($b)
        $esc = ($interruptCalls.Count -ge 1)
        return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10; EscapePressed = $esc; ForegroundAllowed = $true; ForegroundTitle = 'MHIS' }
    }.GetNewClosure())
    MaxAttemptsPerStep = 3
    RetryDelayMs       = 10
    Walker             = $diagWalker
}
$interruptNav = Invoke-MhisMenuPathNavigation @intParams

$loginSpaced = Test-MhisLoginSnapshot -Snapshot ([PSCustomObject]@{
    ProcessFound         = $true
    HasVisibleMainWindow = $true
    MainWindowTitle      = '정신건강사례관리시스템(MHIS)'
    MainWindowWidth      = 1440
    MainWindowHeight     = 900
    ModalTitles          = @()
    VisibleUiLabels      = @('통계 및 지표')
})

[PSCustomObject]@{
    normalizedSample     = (ConvertTo-NormalizedUiaName -Text ("  통계" + $tabChar + "및 지표 "))
    foundStatsId         = $foundStats.NodeId
    foundWhenNoTreeId    = $foundWhenNoTreeItem.NodeId
    navOk                = $navResult.Ok
    navStatus            = $navResult.Status
    stepActions          = @($navResult.StepActions)
    recordedActions      = @($actions)
    failAttemptCount     = $failAttempts.Count
    failStatus           = $failNav.Status
    failNotice           = $failNav.Notice
    interruptStatus      = $interruptNav.Status
    interruptRootFetches = $interruptCalls.Count
    loginSpacedOk        = $loginSpaced.MhisLoggedIn
} | ConvertTo-Json -Depth 7 -Compress
`);

    assert.equal(out.normalizedSample, '통계및지표');
    assert.equal(out.foundStatsId, 'tree-stats-root');
    assert.equal(out.foundWhenNoTreeId, 'win2-menu-stats');
    assert.equal(out.loginSpacedOk, true);

    assert.equal(out.navOk, true);
    assert.equal(out.navStatus, 'NAVIGATED');
    assert.deepEqual(out.stepActions, [
      { MenuNode: '통계및지표', Attempt: 2, Action: 'ALREADY_EXPANDED', Kind: 'tree_item' },
      { MenuNode: '사례관리', Attempt: 1, Action: 'EXPANDED', Kind: 'tree_item' },
      { MenuNode: '개별상담', Attempt: 1, Action: 'EXPANDED', Kind: 'tree_item' },
      { MenuNode: '개별상담 내역', Attempt: 1, Action: 'DOUBLE_CLICKED', Kind: 'tree_item' },
    ]);
    assert.deepEqual(out.recordedActions, [
      'EXPAND:tree-case-folder',
      'EXPAND:tree-indiv-folder',
      'DOUBLE_CLICK_POINT:95:251:hwnd=2002',
    ]);

    assert.equal(out.failAttemptCount, 3);
    assert.equal(out.failStatus, 'FAILED');
    assert.match(out.failNotice, /MHIS 메뉴 항목\('존재하지않는메뉴'\)을 화면 트리에서 찾지 못했습니다\./);
    assert.match(out.failNotice, /탐색 창 2개/);
    assert.match(out.failNotice, /요소 12개\[FindAll 1\/RawView 12\]/);
    assert.match(out.failNotice, /시도 3회/);
    assert.match(out.failNotice, /tree_item:통계및지표/);
    assert.match(out.failNotice, /tree_item:사례관리/);
    assert.match(out.failNotice, /menu_item:회원관리/);

    assert.doesNotMatch(out.failNotice, /김○○|박○○|이○○|테스트성명|010-0000-0000|20260001|data_item/);

    assert.equal(out.interruptStatus, 'USER_INTERRUPTED');
    assert.equal(out.interruptRootFetches, 1);
  });

  it('13. 메뉴 탐색 실패 진단 서버 보고 및 수집 프로그램 ZIP 패키지(CLI·서버 API) 수정 파일 포함을 검증한다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const enqueued = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-23',
        }),
      }).then((r) => r.json());

      const cycleOut = await runPwshJsonAsync(`
Import-Module ${JSON.stringify(platformModulePath)} -Force

$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'diag-report-work'))}
})

$safeMenuNode = [PSCustomObject]@{
    RuntimeId   = @(42, 901)
    RawChildren = @()
    Current     = [PSCustomObject]@{
        Name        = '사례관리'
        IsEnabled   = $true
        ControlType = [PSCustomObject]@{ ProgrammaticName = 'ControlType.TreeItem' }
    }
}
$piiNode = [PSCustomObject]@{
    RuntimeId   = @(42, 902)
    RawChildren = @()
    Current     = [PSCustomObject]@{
        Name        = '김○○ 회원 010-0000-0000'
        IsEnabled   = $true
        ControlType = [PSCustomObject]@{ ProgrammaticName = 'ControlType.TreeItem' }
    }
}
$mockRoot = [PSCustomObject]@{
    RuntimeId   = @(42, 900)
    RawChildren = @($safeMenuNode, $piiNode)
}
Add-Member -InputObject $mockRoot -MemberType ScriptMethod -Name 'FindAll' -Value { return @() }
$walker = [PSCustomObject]@{}
Add-Member -InputObject $walker -MemberType ScriptMethod -Name 'GetFirstChild' -Value {
    param($n)
    if ($n.RawChildren.Count -gt 0) { return $n.RawChildren[0] }
    return $null
}
Add-Member -InputObject $walker -MemberType ScriptMethod -Name 'GetNextSibling' -Value {
    param($n)
    if ($n -eq $safeMenuNode) { return $piiNode }
    return $null
}

$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 } }.GetNewClosure()
    ReadCurrentInputState = { param($b) return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10; EscapePressed = $false; ForegroundAllowed = $true } }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $base = $ctx.InputBaseline
        $navCallParams = @{
            MenuPath           = @($ctx.SlotSpec.MenuPath)
            GetRoots           = ({ return @([PSCustomObject]@{ Handle = [IntPtr]77; Element = $mockRoot }) }.GetNewClosure())
            BaselineRef        = ([ref]$base)
            MaxAttemptsPerStep = 3
            RetryDelayMs       = 5
            Walker             = $walker
        }
        $nav = Invoke-MhisMenuPathNavigation @navCallParams
        return [PSCustomObject]@{
            Status          = $nav.Status
            Step            = $nav.Step
            Notice          = $nav.Notice
            UpdatedBaseline = $base
            RawFilePaths    = @()
        }
    }.GetNewClosure()
}

Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(cycleOut.Halted, true);
      assert.equal(cycleOut.FailedSlot, '1.개별상담');
      assert.equal(cycleOut.FailedStep, '메뉴 이동');

      const failedJob = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(failedJob.status, 'FAILED');
      assert.match(failedJob.failureReason, /1\.개별상담 \| 단계: 메뉴 이동/);
      assert.match(failedJob.failureReason, /탐색 창 1개, 요소 2개\[FindAll 0\/RawView 2\], 시도 3회/);
      assert.match(failedJob.failureReason, /tree_item:사례관리/);
      assert.doesNotMatch(failedJob.failureReason, /김○○|010-0000-0000/);

      const cliZipPath = path.join(tempRoot, 'pkg-cli-check.zip');
      normalizeAndBuildCollectorPackage({ outZipPath: cliZipPath });

      const apiDlRes = await fetch(`${srv.baseUrl}/collector/download`, {
        headers: { 'x-test-auth': 'admin' },
      });
      assert.equal(apiDlRes.status, 200);
      const apiZipPath = path.join(tempRoot, 'pkg-api-check.zip');
      fs.writeFileSync(apiZipPath, Buffer.from(await apiDlRes.arrayBuffer()));

      const repoPlatformBuf = fs.readFileSync(platformModulePath);
      const repoCoreBuf = fs.readFileSync(coreModulePath);
      const repoMainBuf = fs.readFileSync(mainScriptPath);

      const zipVerify = runPwshJson(`
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Read-ZipEntryBytes {
    param([string]$ZipPath, [string]$EntryName)
    $z = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        $entry = $z.GetEntry($EntryName)
        if ($null -eq $entry) { return $null }
        $s = $entry.Open()
        $ms = [System.IO.MemoryStream]::new()
        try {
            $s.CopyTo($ms)
            return $ms.ToArray()
        } finally {
            $ms.Dispose()
            $s.Dispose()
        }
    } finally {
        $z.Dispose()
    }
}

$cliPlatform = Read-ZipEntryBytes -ZipPath ${JSON.stringify(cliZipPath)} -EntryName 'mhis-stats-collector/MhisWindowsPlatform.psm1'
$apiPlatform = Read-ZipEntryBytes -ZipPath ${JSON.stringify(apiZipPath)} -EntryName 'mhis-stats-collector/MhisWindowsPlatform.psm1'
$apiCore     = Read-ZipEntryBytes -ZipPath ${JSON.stringify(apiZipPath)} -EntryName 'mhis-stats-collector/MhisStatsCollectorCore.psm1'
$apiMain     = Read-ZipEntryBytes -ZipPath ${JSON.stringify(apiZipPath)} -EntryName 'mhis-stats-collector/mhis-stats-collector.ps1'

$apiText = [System.Text.Encoding]::UTF8.GetString($apiPlatform)

[PSCustomObject]@{
    cliPlatformLen    = $cliPlatform.Length
    apiPlatformLen    = $apiPlatform.Length
    apiCoreLen        = $apiCore.Length
    apiMainLen        = $apiMain.Length
    hasRawViewWalker  = $apiText.Contains('RawViewWalker')
    hasMenuNavFunc    = $apiText.Contains('Invoke-MhisMenuPathNavigation')
    hasDiagFunc       = $apiText.Contains('Format-MhisMenuSearchDiagnostics')
    hasDoubleClickApi = $apiText.Contains('DoubleClickScreenPoint')
} | ConvertTo-Json -Compress
`);

      assert.equal(zipVerify.cliPlatformLen, repoPlatformBuf.length);
      assert.equal(zipVerify.apiPlatformLen, repoPlatformBuf.length);
      assert.equal(zipVerify.apiCoreLen, repoCoreBuf.length);
      assert.equal(zipVerify.apiMainLen, repoMainBuf.length);
      assert.equal(zipVerify.hasRawViewWalker, true);
      assert.equal(zipVerify.hasMenuNavFunc, true);
      assert.equal(zipVerify.hasDiagFunc, true);
      assert.equal(zipVerify.hasDoubleClickApi, true);
    } finally {
      await srv.close();
    }
  });

  it('14. Invoke/Expand 실패·무반응 시 실제 화면 좌표 마우스 클릭·말단 더블클릭 폴백 및 파일 수집 E2E 연동을 검증한다', async () => {
    const srv = await startTestMhisServer(tempRoot);
    try {
      const fixtureDir = fs.mkdtempSync(path.join(tempRoot, 'mouse-fallback-fixtures-'));
      const validBuffers = buildValidFiveSlotBuffers(15);
      for (const slot of STATS_DOWNLOAD_SLOTS) {
        fs.writeFileSync(path.join(fixtureDir, `${slot}.xlsx`), validBuffers[slot]);
      }

      const enqueued = await fetch(`${srv.baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
        body: JSON.stringify({
          jobType: STATS_DOWNLOAD_JOB_TYPE,
          startDate: '2026-12-01',
          endDate: '2026-12-23',
        }),
      }).then((r) => r.json());

      const out = await runPwshJsonAsync(`
Import-Module ${JSON.stringify(platformModulePath)} -Force

function New-FallbackMockNode {
    param(
        [string]$Id,
        [string]$Name,
        [string]$ControlType,
        [int]$Left,
        [int]$Top,
        [int]$Width,
        [int]$Height,
        [object[]]$RawChildren = @(),
        $ExpandPattern = $null,
        $InvokePattern = $null,
        $SelectPattern = $null
    )
    $n = [PSCustomObject]@{
        NodeId      = $Id
        RuntimeId   = @(77, [Math]::Abs($Id.GetHashCode()))
        RawChildren = @($RawChildren)
        Current     = [PSCustomObject]@{
            Name              = $Name
            IsEnabled         = $true
            ControlType       = [PSCustomObject]@{ ProgrammaticName = $ControlType }
            BoundingRectangle = [PSCustomObject]@{
                IsEmpty = $false
                Left    = $Left
                Top     = $Top
                Width   = $Width
                Height  = $Height
            }
        }
    }
    if ($null -ne $ExpandPattern) {
        Add-Member -InputObject $n -MemberType NoteProperty -Name 'ExpandCollapsePattern' -Value $ExpandPattern
    }
    if ($null -ne $InvokePattern) {
        Add-Member -InputObject $n -MemberType NoteProperty -Name 'InvokePattern' -Value $InvokePattern
    }
    if ($null -ne $SelectPattern) {
        Add-Member -InputObject $n -MemberType NoteProperty -Name 'SelectionItemPattern' -Value $SelectPattern
    }
    return $n
}

function New-DynamicRawWalker {
    $w = [PSCustomObject]@{}
    Add-Member -InputObject $w -MemberType ScriptMethod -Name 'GetFirstChild' -Value {
        param($n)
        $kids = @($n.RawChildren)
        if ($kids.Count -gt 0) { return $kids[0] }
        return $null
    }
    Add-Member -InputObject $w -MemberType ScriptMethod -Name 'GetNextSibling' -Value {
        param($n)
        if ($null -ne $n.PSObject.Properties['NextSibling']) {
            return $n.NextSibling
        }
        return $null
    }
    return $w
}

function Set-NodeChildren {
    param($Parent, [object[]]$Kids)
    for ($i = 0; $i -lt $Kids.Count; $i++) {
        $nxt = if (($i + 1) -lt $Kids.Count) { $Kids[$i + 1] } else { $null }
        Add-Member -InputObject $Kids[$i] -MemberType NoteProperty -Name 'NextSibling' -Value $nxt -Force
    }
    $Parent.RawChildren = @($Kids)
}

$eventsA = [System.Collections.Generic.List[string]]::new()
$simCursorA = @{ X = 20; Y = 20; Tick = [int64]100 }

$screen79Ready = $false

$leaf79Inv = [PSCustomObject]@{}
Add-Member -InputObject $leaf79Inv -MemberType ScriptMethod -Name 'Invoke' -Value {
    [void]$eventsA.Add('INVOKE_SILENT_NOOP:leaf79')
}.GetNewClosure()
$leaf79 = New-FallbackMockNode -Id 'leaf-79' -Name '개별상담 내역' -ControlType 'ControlType.TreeItem' -Left 50 -Top 300 -Width 120 -Height 20 -InvokePattern $leaf79Inv

$indivEcState = [PSCustomObject]@{ ExpandCollapseState = 'Collapsed' }
$indivEc = [PSCustomObject]@{ Current = $indivEcState }
Add-Member -InputObject $indivEc -MemberType ScriptMethod -Name 'Expand' -Value {
    [void]$eventsA.Add('EXPAND_NOOP_STAYS_COLLAPSED:indiv')
}.GetNewClosure()
$branchIndiv = New-FallbackMockNode -Id 'branch-indiv' -Name '개별상담' -ControlType 'ControlType.TreeItem' -Left 40 -Top 260 -Width 100 -Height 20 -ExpandPattern $indivEc

$caseEcState = [PSCustomObject]@{ ExpandCollapseState = 'Collapsed' }
$caseEc = [PSCustomObject]@{ Current = $caseEcState }
Add-Member -InputObject $caseEc -MemberType ScriptMethod -Name 'Expand' -Value {
    [void]$eventsA.Add('EXPAND_SILENT_NO_CHILDREN:case')
    $this.Current.ExpandCollapseState = 'Expanded'
}.GetNewClosure()
$branchCase = New-FallbackMockNode -Id 'branch-case' -Name '사례관리' -ControlType 'ControlType.TreeItem' -Left 30 -Top 220 -Width 100 -Height 20 -ExpandPattern $caseEc

$statsEc = [PSCustomObject]@{ Current = [PSCustomObject]@{ ExpandCollapseState = 'Collapsed' } }
Add-Member -InputObject $statsEc -MemberType ScriptMethod -Name 'Expand' -Value {
    [void]$eventsA.Add('EXPAND_THROW:stats')
    throw [System.InvalidOperationException]::new('Simulated Expand COM failure')
}.GetNewClosure()
$rootStats = New-FallbackMockNode -Id 'root-stats' -Name '통계및지표' -ControlType 'ControlType.TreeItem' -Left 20 -Top 180 -Width 100 -Height 20 -ExpandPattern $statsEc

$screenTab = New-FallbackMockNode -Id 'tab-79' -Name '개별상담 내역' -ControlType 'ControlType.TabItem' -Left 250 -Top 80 -Width 120 -Height 24
$dateStart = New-FallbackMockNode -Id 'edit-start' -Name '시작일' -ControlType 'ControlType.Edit' -Left 300 -Top 120 -Width 90 -Height 22
$dateEnd   = New-FallbackMockNode -Id 'edit-end' -Name '종료일' -ControlType 'ControlType.Edit' -Left 410 -Top 120 -Width 90 -Height 22

$throwingInvoke = [PSCustomObject]@{}
Add-Member -InputObject $throwingInvoke -MemberType ScriptMethod -Name 'Invoke' -Value {
    [void]$eventsA.Add('CONTROL_INVOKE_THROW')
    throw [System.InvalidOperationException]::new('MSAA DoDefaultAction not implemented')
}.GetNewClosure()
$unselectedPattern = [PSCustomObject]@{ Current = [PSCustomObject]@{ IsSelected = $false } }
Add-Member -InputObject $unselectedPattern -MemberType ScriptMethod -Name 'Select' -Value {
    [void]$eventsA.Add('CONTROL_SELECT_NOOP')
}.GetNewClosure()

$queryBtn = New-FallbackMockNode -Id 'btn-query' -Name '조회' -ControlType 'ControlType.Button' -Left 800 -Top 120 -Width 60 -Height 24 -InvokePattern $throwingInvoke
$excelBtn = New-FallbackMockNode -Id 'btn-excel' -Name '엑셀' -ControlType 'ControlType.Button' -Left 870 -Top 120 -Width 60 -Height 24 -InvokePattern $throwingInvoke
$reasonItem = New-FallbackMockNode -Id 'item-reason' -Name '실적 확인을 위한 다운로드' -ControlType 'ControlType.ListItem' -Left 500 -Top 340 -Width 180 -Height 22 -SelectPattern $unselectedPattern

$winRoot = New-FallbackMockNode -Id 'win-main' -Name '정신건강사례관리시스템' -ControlType 'ControlType.Window' -Left 0 -Top 0 -Width 1280 -Height 900
Add-Member -InputObject $winRoot -MemberType ScriptMethod -Name 'FindAll' -Value { return @() }
Set-NodeChildren -Parent $winRoot -Kids @($rootStats)
$walkerA = New-DynamicRawWalker

$clickCbA = {
    param([int]$x, [int]$y, $hwnd)
    $simCursorA.X = $x
    $simCursorA.Y = $y
    $simCursorA.Tick += 25
    [void]$eventsA.Add("MOUSE_CLICK:$($x):$($y)")
    if ($x -eq 70 -and $y -eq 190) {
        $rootStats.ExpandCollapsePattern.Current.ExpandCollapseState = 'Expanded'
        Set-NodeChildren -Parent $rootStats -Kids @($branchCase)
    }
}.GetNewClosure()

$dblClickCbA = {
    param([int]$x, [int]$y, $hwnd)
    $simCursorA.X = $x
    $simCursorA.Y = $y
    $simCursorA.Tick += 45
    [void]$eventsA.Add("MOUSE_DBLCLICK:$($x):$($y)")
    if ($x -eq 80 -and $y -eq 230) {
        Set-NodeChildren -Parent $branchCase -Kids @($branchIndiv)
    } elseif ($x -eq 90 -and $y -eq 270) {
        $branchIndiv.ExpandCollapsePattern.Current.ExpandCollapseState = 'Expanded'
        Set-NodeChildren -Parent $branchIndiv -Kids @($leaf79)
    } elseif ($x -eq 110 -and $y -eq 310) {
        $script:screen79Ready = $true
        Set-NodeChildren -Parent $winRoot -Kids @($rootStats, $screenTab, $dateStart, $dateEnd, $queryBtn, $excelBtn, $reasonItem)
    }
}.GetNewClosure()

$baseA = [PSCustomObject]@{ CursorX = $simCursorA.X; CursorY = $simCursorA.Y; LastInputTick = $simCursorA.Tick }

function Invoke-ClickWithBaselineSync {
    param($El, [ref]$BaseRef)
    $clickParams = @{
        Element           = $El
        BaselineRef       = $BaseRef
        OwnerWindowHandle = ([IntPtr]501)
        ClickPointAction  = ({
            param($cx, $cy, $h)
            & $clickCbA $cx $cy $h
        }.GetNewClosure())
    }
    Invoke-UiaElementClick @clickParams
    $BaseRef.Value = [PSCustomObject]@{ CursorX = $simCursorA.X; CursorY = $simCursorA.Y; LastInputTick = $simCursorA.Tick }
}

$navAParams = @{
    MenuPath                = @('통계및지표', '사례관리', '개별상담', '개별상담 내역')
    GetRoots                = ({ return @([PSCustomObject]@{ Handle = [IntPtr]501; Top = 0; Title = '정신건강사례관리시스템'; Element = $winRoot }) }.GetNewClosure())
    BaselineRef             = ([ref]$baseA)
    ReadInputState          = ({
        param($b)
        return [PSCustomObject]@{
            CursorX           = $b.CursorX
            CursorY           = $b.CursorY
            LastInputTick     = $b.LastInputTick
            EscapePressed     = $false
            ForegroundAllowed = $true
            ForegroundTitle   = 'MHIS'
        }
    }.GetNewClosure())
    VerifyFinalScreenOpened = ({
        $sc = Get-UiaElementsFromRoots -Roots @([PSCustomObject]@{ Handle = [IntPtr]501; Top = 0; Element = $winRoot }) -Walker $walkerA
        return (Test-MhisTargetScreenOpenedInScan -ScanResult $sc -WindowTitles @('정신건강사례관리시스템') -WindowTitleHints @('개별상담 내역', '개별상담내역'))
    }.GetNewClosure())
    MaxAttemptsPerStep      = 3
    RetryDelayMs            = 10
    PostActionDelayMs       = 10
    Walker                  = $walkerA
    ClickPointAction        = $clickCbA
    DoubleClickPointAction  = $dblClickCbA
}
$navA = Invoke-MhisMenuPathNavigation @navAParams

$finalScanA = Get-UiaElementsFromRoots -Roots @([PSCustomObject]@{ Handle = [IntPtr]501; Top = 0; Element = $winRoot }) -Walker $walkerA
$screenVerifiedAfterDbl = Test-MhisTargetScreenOpenedInScan -ScanResult $finalScanA -WindowTitles @('정신건강사례관리시스템') -WindowTitleHints @('개별상담 내역')
$otherScreenNotFooling = Test-MhisTargetScreenOpenedInScan -ScanResult $finalScanA -WindowTitles @('정신건강사례관리시스템') -WindowTitleHints @('자원조정 내역')

Invoke-ClickWithBaselineSync -El $dateStart -BaseRef ([ref]$baseA)
Invoke-ClickWithBaselineSync -El $queryBtn -BaseRef ([ref]$baseA)
Invoke-ClickWithBaselineSync -El $excelBtn -BaseRef ([ref]$baseA)
Invoke-ClickWithBaselineSync -El $reasonItem -BaseRef ([ref]$baseA)

$eventsB = [System.Collections.Generic.List[string]]::new()
$leafThrowInv = [PSCustomObject]@{}
Add-Member -InputObject $leafThrowInv -MemberType ScriptMethod -Name 'Invoke' -Value {
    [void]$eventsB.Add('LEAF_INVOKE_THROW')
    throw [System.InvalidOperationException]::new('Leaf Invoke failed')
}.GetNewClosure()
$leafDereg = New-FallbackMockNode -Id 'leaf-42' -Name '등퇴록회원현황' -ControlType 'ControlType.TreeItem' -Left 60 -Top 340 -Width 100 -Height 20 -InvokePattern $leafThrowInv
$baseB = [PSCustomObject]@{ CursorX = 0; CursorY = 0; LastInputTick = 0 }
$leafThrowParams = @{
    Element                = $leafDereg
    BaselineRef            = ([ref]$baseB)
    IsFinalStep            = $true
    OwnerWindowHandle      = ([IntPtr]602)
    ClickPointAction       = ({ param($x, $y, $h) [void]$eventsB.Add("CLICK:$($x):$($y)") }.GetNewClosure())
    DoubleClickPointAction = ({ param($x, $y, $h) [void]$eventsB.Add("DBLCLICK:$($x):$($y)") }.GetNewClosure())
}
$leafThrowAction = Invoke-UiaMenuElementAction @leafThrowParams

$cfg = ConvertTo-ValidatedCollectorConfig -RawObject ([PSCustomObject]@{
    serverBaseUrl = ${JSON.stringify(srv.baseUrl)}
    agentToken    = ${JSON.stringify(TEST_AGENT_TOKEN)}
    workTempDir   = ${JSON.stringify(path.join(tempRoot, 'mouse-e2e-work'))}
})

$slotNavLogs = [System.Collections.Generic.List[string]]::new()
$adapter = [PSCustomObject]@{
    GetMhisWindowSnapshot = {
        param($c)
        return [PSCustomObject]@{
            ProcessFound = $true; HasVisibleMainWindow = $true; MainWindowTitle = 'MHIS'
            MainWindowWidth = 1440; MainWindowHeight = 900; ModalTitles = @(); VisibleUiLabels = @('통계및지표')
        }
    }.GetNewClosure()
    ShowWorkingNotice = { param($m) }.GetNewClosure()
    UpdateWorkingNotice = { param($m) }.GetNewClosure()
    HideWorkingNotice = {}.GetNewClosure()
    CaptureInputBaseline = { return [PSCustomObject]@{ CursorX = 10; CursorY = 10; LastInputTick = 10 } }.GetNewClosure()
    ReadCurrentInputState = {
        param($b)
        return [PSCustomObject]@{ CursorX = $b.CursorX; CursorY = $b.CursorY; LastInputTick = $b.LastInputTick; EscapePressed = $false; ForegroundAllowed = $true }
    }.GetNewClosure()
    ExportSlotToNormalizedXlsx = {
        param($ctx)
        $slot = $ctx.SlotSpec.Slot
        $slotHints = @($ctx.SlotSpec.WindowTitleHints)
        $slotPath = @($ctx.SlotSpec.MenuPath)
        $slotState = @{ ScreenOpened = $false }

        $slotNodes = @()
        for ($idx = 0; $idx -lt $slotPath.Count; $idx++) {
            $nm = $slotPath[$idx]
            $isLast = ($idx -eq ($slotPath.Count - 1))
            $badInv = [PSCustomObject]@{}
            Add-Member -InputObject $badInv -MemberType ScriptMethod -Name 'Invoke' -Value {
                throw [System.InvalidOperationException]::new('Invoke unsupported')
            }
            $n = New-FallbackMockNode -Id "n-$slot-$idx" -Name $nm -ControlType 'ControlType.TreeItem' -Left 30 -Top (150 + ($idx * 30)) -Width 100 -Height 20 -InvokePattern $badInv
            $slotNodes += $n
        }
        $slotWin = New-FallbackMockNode -Id "w-$slot" -Name 'MHIS' -ControlType 'ControlType.Window' -Left 0 -Top 0 -Width 1280 -Height 900
        Add-Member -InputObject $slotWin -MemberType ScriptMethod -Name 'FindAll' -Value { return @() }
        Set-NodeChildren -Parent $slotWin -Kids $slotNodes
        $slotWalker = New-DynamicRawWalker

        $curBase = $ctx.InputBaseline
        $slotNavParams = @{
            MenuPath                = $slotPath
            GetRoots                = ({ return @([PSCustomObject]@{ Handle = [IntPtr]900; Top = 0; Element = $slotWin }) }.GetNewClosure())
            BaselineRef             = ([ref]$curBase)
            ReadInputState          = ({
                param($b)
                return [PSCustomObject]@{ CursorX = $b.CursorX; CursorY = $b.CursorY; LastInputTick = $b.LastInputTick; EscapePressed = $false; ForegroundAllowed = $true }
            }.GetNewClosure())
            VerifyFinalScreenOpened = ({ return [bool]$slotState.ScreenOpened }.GetNewClosure())
            MaxAttemptsPerStep      = 3
            RetryDelayMs            = 5
            PostActionDelayMs       = 5
            Walker                  = $slotWalker
            ClickPointAction        = ({
                param($x, $y, $h)
                [void]$slotNavLogs.Add("$($slot):CLICK:$($x):$($y)")
            }.GetNewClosure())
            DoubleClickPointAction  = ({
                param($x, $y, $h)
                $slotState.ScreenOpened = $true
                [void]$slotNavLogs.Add("$($slot):DBLCLICK:$($x):$($y)")
            }.GetNewClosure())
        }
        $nav = Invoke-MhisMenuPathNavigation @slotNavParams

        if (-not $nav.Ok -or (-not [bool]$slotState.ScreenOpened)) {
            return [PSCustomObject]@{ Status = 'FAILED'; Step = '메뉴 이동'; Notice = $nav.Notice; UpdatedBaseline = $curBase; RawFilePaths = @() }
        }

        $slotThrowingInv = [PSCustomObject]@{}
        Add-Member -InputObject $slotThrowingInv -MemberType ScriptMethod -Name 'Invoke' -Value {
            [void]$slotNavLogs.Add("$($slot):QUERY_INVOKE_THROW")
            throw [System.InvalidOperationException]::new('MSAA DoDefaultAction not implemented')
        }.GetNewClosure()
        $qBtn = New-FallbackMockNode -Id "q-$slot" -Name '조회' -ControlType 'ControlType.Button' -Left 800 -Top 120 -Width 60 -Height 24 -InvokePattern $slotThrowingInv
        $qClickParams = @{
            Element          = $qBtn
            BaselineRef      = ([ref]$curBase)
            ClickPointAction = ({
                param($x, $y, $h)
                [void]$slotNavLogs.Add("$($slot):QUERY_CLICK:$($x):$($y)")
            }.GetNewClosure())
        }
        Invoke-UiaElementClick @qClickParams

        Copy-Item -Path (Join-Path ${JSON.stringify(fixtureDir)} "$slot.xlsx") -Destination $ctx.TargetXlsx -Force
        return [PSCustomObject]@{
            Status          = 'EXPORTED'
            Step            = '완료'
            Notice          = ''
            UpdatedBaseline = $curBase
            RawFilePaths    = @()
        }
    }.GetNewClosure()
}

$cycle = Invoke-MhisCollectorCycle -Config $cfg -PlatformAdapter $adapter -InvokeApi $nodeFetchBridge

[PSCustomObject]@{
    navAOk                 = $navA.Ok
    navASteps              = @($navA.StepActions)
    eventsA                = @($eventsA)
    screenVerifiedAfterDbl = $screenVerifiedAfterDbl
    otherScreenNotFooling  = $otherScreenNotFooling
    leafThrowAction        = $leafThrowAction
    eventsB                = @($eventsB)
    cycle                  = $cycle
    slotNavLogs            = @($slotNavLogs)
} | ConvertTo-Json -Depth 7 -Compress
`);

      assert.equal(out.navAOk, true);
      assert.deepEqual(out.navASteps, [
        { MenuNode: '통계및지표', Attempt: 1, Action: 'MOUSE_CLICK_FALLBACK', Kind: 'tree_item' },
        { MenuNode: '사례관리', Attempt: 1, Action: 'MOUSE_DOUBLE_CLICK_FALLBACK', Kind: 'tree_item' },
        { MenuNode: '개별상담', Attempt: 3, Action: 'MOUSE_DOUBLE_CLICK_FALLBACK', Kind: 'tree_item' },
        { MenuNode: '개별상담 내역', Attempt: 1, Action: 'MOUSE_DOUBLE_CLICK_FALLBACK', Kind: 'tree_item' },
      ]);
      assert.deepEqual(out.eventsA, [
        'EXPAND_THROW:stats',
        'MOUSE_CLICK:70:190',
        'EXPAND_SILENT_NO_CHILDREN:case',
        'MOUSE_CLICK:80:230',
        'MOUSE_DBLCLICK:80:230',
        'EXPAND_NOOP_STAYS_COLLAPSED:indiv',
        'MOUSE_CLICK:90:270',
        'MOUSE_DBLCLICK:90:270',
        'INVOKE_SILENT_NOOP:leaf79',
        'MOUSE_DBLCLICK:110:310',
        'MOUSE_CLICK:345:131',
        'CONTROL_INVOKE_THROW',
        'MOUSE_CLICK:830:132',
        'CONTROL_INVOKE_THROW',
        'MOUSE_CLICK:900:132',
        'CONTROL_SELECT_NOOP',
        'MOUSE_CLICK:590:351',
      ]);
      assert.equal(out.screenVerifiedAfterDbl, true);
      assert.equal(out.otherScreenNotFooling, false);

      assert.equal(out.leafThrowAction, 'MOUSE_DOUBLE_CLICK_FALLBACK');
      assert.deepEqual(out.eventsB, ['LEAF_INVOKE_THROW', 'DBLCLICK:110:350']);

      assert.equal(out.cycle.Processed, true);
      assert.equal(out.cycle.Halted, false);
      assert.equal(out.cycle.Phase, 'COMPLETED');
      assert.equal(out.cycle.UploadedSlots.length, 5);
      for (const slot of STATS_DOWNLOAD_SLOTS) {
        assert.equal(
          out.slotNavLogs.some((l) => l.startsWith(`${slot}:DBLCLICK:`)),
          true,
          `Expected mouse double-click fallback on leaf item for ${slot}`,
        );
        assert.equal(
          out.slotNavLogs.some((l) => l.startsWith(`${slot}:QUERY_CLICK:`)),
          true,
          `Expected mouse click fallback on query button for ${slot}`,
        );
      }

      const finalJob = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
        headers: { 'x-test-auth': 'staff' },
      }).then((r) => r.json());
      assert.equal(finalJob.status, 'COMPLETED');
      assert.equal(finalJob.summary.successCount, 5);
    } finally {
      await srv.close();
    }
  });

  it('15. HashSet 반환 파이프라인 풀어헤침 방지(StrictMode 회귀 + 수집기 전체 AST 정적 검증): 0·1·다건 원소에서도 .Count·.Contains·타입 바인딩이 깨지지 않는다', () => {
    const psFiles = [
      'MhisStatsCollectorCore.psm1',
      'MhisWindowsPlatform.psm1',
      'mhis-stats-collector.ps1',
      'install-collector.ps1',
      'uninstall-collector.ps1',
    ];
    const encProbePath = path.join(tempRoot, 'hashset-bind-probe.xls');
    const outProbePath = path.join(tempRoot, 'hashset-bind-probe.xlsx');
    fs.writeFileSync(encProbePath, buildFakeEncryptedOle2Buffer());

    const out = runPwshJson(`
Set-StrictMode -Version Latest
Import-Module ${JSON.stringify(platformModulePath)} -Force
$mod = Get-Module MhisWindowsPlatform

$runtime = & $mod {
    Set-StrictMode -Version Latest
    $cfg = [PSCustomObject]@{ MhisProcessNames = @('MiPlatform330U', 'MiPlatform330') }

    $script:mockProcMode = 'ZERO'
    function Get-Process {
        param([string]$Name, $ErrorAction)
        if ($script:mockProcMode -eq 'ZERO') {
            return
        }
        if ($script:mockProcMode -eq 'ONE') {
            if ($Name -eq 'MiPlatform330U') {
                return [PSCustomObject]@{ Id = 4321 }
            }
            return
        }
        if ($script:mockProcMode -eq 'MANY') {
            if ($Name -eq 'MiPlatform330U') {
                return @([PSCustomObject]@{ Id = 1001 }, [PSCustomObject]@{ Id = 2002 })
            }
            if ($Name -eq 'MiPlatform330') {
                return @([PSCustomObject]@{ Id = 1001 }, [PSCustomObject]@{ Id = 3003 })
            }
        }
    }

    $set0 = Get-WindowsMhisMatchedProcessIds -Config $cfg
    $script:mockProcMode = 'ONE'
    $set1 = Get-WindowsMhisMatchedProcessIds -Config $cfg
    $script:mockProcMode = 'MANY'
    $setMany = Get-WindowsMhisMatchedProcessIds -Config $cfg

    $script:mockProcMode = 'ZERO'
    $origIsWin = $script:IsWindowsHost
    $script:IsWindowsHost = $true
    try {
        $doctorSnap = Get-WindowsMhisSnapshot -Config $cfg
    } finally {
        $script:IsWindowsHost = $origIsWin
    }
    $doctorLogin = Test-MhisLoginSnapshot -Snapshot $doctorSnap

    $wbNames = Get-OpenExcelWorkbookNames
    $saveRes = Save-PopupWorkbookAsNormalizedXlsx \`
        -PreviousWorkbookNames $wbNames \`
        -TargetXlsxPath ${JSON.stringify(outProbePath)} \`
        -RawSavedFilePath ${JSON.stringify(encProbePath)} \`
        -FilePassword ''

    return [PSCustomObject]@{
        pid0IsHashSet      = ($set0 -is [System.Collections.Generic.HashSet[uint32]])
        pid0Count          = $set0.Count
        pid0Contains4321   = $set0.Contains([uint32]4321)
        pid1IsHashSet      = ($set1 -is [System.Collections.Generic.HashSet[uint32]])
        pid1Count          = $set1.Count
        pid1Contains4321   = $set1.Contains([uint32]4321)
        pid1Contains9999   = $set1.Contains([uint32]9999)
        pidManyIsHashSet   = ($setMany -is [System.Collections.Generic.HashSet[uint32]])
        pidManyCount       = $setMany.Count
        pidManyContainsAll = ($setMany.Contains([uint32]1001) -and $setMany.Contains([uint32]2002) -and $setMany.Contains([uint32]3003))
        doctorProcessFound = $doctorSnap.ProcessFound
        doctorReasonCode   = $doctorLogin.ReasonCode
        wbIsHashSet        = ($wbNames -is [System.Collections.Generic.HashSet[string]])
        wbCount            = $wbNames.Count
        wbContainsSample   = $wbNames.Contains('Book1.xlsx')
        wbIgnoreCase       = ($wbNames.Comparer -eq [System.StringComparer]::OrdinalIgnoreCase)
        saveBoundStatus    = $saveRes.Status
    }
}

$files = @(${psFiles.map((f) => JSON.stringify(path.join(collectorDir, f))).join(', ')})
$violations = [System.Collections.Generic.List[string]]::new()
$unaryCommaTargets = @{}

foreach ($f in $files) {
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$parseErrors)
    $fileName = [System.IO.Path]::GetFileName($f)
    $funcs = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)
    foreach ($fn in $funcs) {
        $collVars = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $assigns = $fn.Body.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] }, $true)
        foreach ($a in $assigns) {
            if ($a.Left -is [System.Management.Automation.Language.VariableExpressionAst]) {
                $rhs = $a.Right.Extent.Text
                if ($rhs -match 'HashSet\\[|Generic\\.List\\[|ArrayList|Queue\\[|Stack\\[|LinkedList\\[|SortedSet\\[') {
                    [void]$collVars.Add($a.Left.VariablePath.UserPath)
                }
            }
        }
        $rets = $fn.Body.FindAll({ param($n) $n -is [System.Management.Automation.Language.ReturnStatementAst] }, $true)
        foreach ($r in $rets) {
            if ($null -eq $r.Pipeline) { continue }
            $pureExpr = $r.Pipeline.GetPureExpression()
            if ($pureExpr -is [System.Management.Automation.Language.VariableExpressionAst]) {
                $varName = $pureExpr.VariablePath.UserPath
                if ($collVars.Contains($varName)) {
                    [void]$violations.Add(('{0}:L{1}:{2}:return ${3}' -f $fileName, $r.Extent.StartLineNumber, $fn.Name, $varName))
                }
            } elseif (
                $pureExpr -is [System.Management.Automation.Language.ArrayLiteralAst] -and
                $pureExpr.Elements.Count -eq 1 -and
                $pureExpr.Elements[0] -is [System.Management.Automation.Language.VariableExpressionAst]
            ) {
                $innerVar = $pureExpr.Elements[0].VariablePath.UserPath
                if ($collVars.Contains($innerVar)) {
                    $unaryCommaTargets[$fn.Name] = $true
                }
            }
        }
    }
}

[PSCustomObject]@{
    runtime           = $runtime
    violations        = @($violations)
    unaryCommaTargets = $unaryCommaTargets
} | ConvertTo-Json -Depth 6 -Compress
`);

    assert.equal(out.runtime.pid0IsHashSet, true);
    assert.equal(out.runtime.pid0Count, 0);
    assert.equal(out.runtime.pid0Contains4321, false);
    assert.equal(out.runtime.pid1IsHashSet, true);
    assert.equal(out.runtime.pid1Count, 1);
    assert.equal(out.runtime.pid1Contains4321, true);
    assert.equal(out.runtime.pid1Contains9999, false);
    assert.equal(out.runtime.pidManyIsHashSet, true);
    assert.equal(out.runtime.pidManyCount, 3);
    assert.equal(out.runtime.pidManyContainsAll, true);
    assert.equal(out.runtime.doctorProcessFound, false);
    assert.equal(out.runtime.doctorReasonCode, 'MHIS_PROCESS_NOT_RUNNING');
    assert.equal(out.runtime.wbIsHashSet, true);
    assert.equal(out.runtime.wbCount, 0);
    assert.equal(out.runtime.wbContainsSample, false);
    assert.equal(out.runtime.wbIgnoreCase, true);
    assert.equal(out.runtime.saveBoundStatus, 'PASSWORD_BLOCKED');

    assert.deepEqual(out.violations, []);
    assert.equal(out.unaryCommaTargets['Get-WindowsMhisMatchedProcessIds'], true);
    assert.equal(out.unaryCommaTargets['Get-OpenExcelWorkbookNames'], true);
  });
});
