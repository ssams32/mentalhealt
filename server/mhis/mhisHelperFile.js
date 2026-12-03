import fs from 'fs';

const SCRIPT_MARKER = '#PSBEGIN';

/** The C# part of the helper: a small always-on-top window that types one prepared job into MHIS on F8/F9. */
export const MHIS_HELPER_CSHARP = fs.readFileSync(new URL('./MhisFillApp.cs', import.meta.url), 'utf8').replace(/\r\n/g, '\n').trimEnd();

const BATCH_LINES = [
    '@echo off',
    'title MHIS fill helper',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$f = [IO.File]::ReadAllText('%~f0', [Text.Encoding]::UTF8); Invoke-Expression $f.Substring($f.LastIndexOf('${SCRIPT_MARKER}'))"`,
    'exit /b',
];

const scriptLines = (base, code) => [
    SCRIPT_MARKER,
    "$ErrorActionPreference = 'Stop'",
    `$base = '${base}'`,
    `$code = '${code}'`,
    'try {',
    '    Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
    "    Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'",
    ...MHIS_HELPER_CSHARP.split('\n'),
    "'@",
    "    Write-Host ' MHIS 채우기 도우미를 켰습니다. 화면 오른쪽 아래의 작은 창을 보세요.'",
    "    Write-Host ' 도우미를 끄려면 작은 창을 닫으세요. 이 검은 창은 그때 함께 닫힙니다.'",
    '    [MhisFillApp]::Run($base, $code)',
    '} catch {',
    "    Write-Host ' 도우미를 켜지 못했습니다. 아래 글을 사진 찍어 보내 주세요.' -ForegroundColor Red",
    '    Write-Host " $($_.Exception.Message)"',
    '    Read-Host " Enter를 누르면 닫힙니다"',
    '}',
];

/**
 * The batch file a staff member runs to start the MHIS fill helper. `base` and `code` must already be
 * validated: they are written into the file as they are.
 */
export function mhisHelperBatch({ base, code }) {
    return [...BATCH_LINES, ...scriptLines(base, code), ''].join('\r\n');
}
