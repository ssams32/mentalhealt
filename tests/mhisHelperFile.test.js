import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mhisHelperBatch, MHIS_HELPER_CSHARP } from '../server/mhis/mhisHelperFile.js';

const file = mhisHelperBatch({ base: 'http://192.168.0.10:3000', code: 'AbCdEf0123456789AbCdEf0123456789' });
const MARKER = '#PSBEGIN';
const batchPart = file.slice(0, file.lastIndexOf(MARKER));
const scriptPart = file.slice(file.lastIndexOf(MARKER));

describe('the MHIS fill helper file', () => {
    it('is a batch file Windows can run whatever its language, ending every line with CRLF and reading path via __SELF', () => {
        assert.ok(file.startsWith('@echo off\r\n'));
        assert.match(batchPart, /set "__SELF=%~f0"\r\n/);
        assert.ok(!batchPart.includes("'%~f0'"));
        assert.match(batchPart, /ReadAllText\(\$env:__SELF,\s*\[Text\.Encoding\]::UTF8\)/);
        assert.match(batchPart, /^[\x00-\x7F]*$/);
        assert.ok(!/[^\r]\n/.test(file));
        assert.equal(file.split(MARKER).length, 3);
    });

    it('carries the centre address and the one-time code, and builds its window from the C# part', () => {
        assert.match(scriptPart, /\$base = 'http:\/\/192\.168\.0\.10:3000'\r\n/);
        assert.match(scriptPart, /\$code = 'AbCdEf0123456789AbCdEf0123456789'\r\n/);
        assert.ok(scriptPart.includes(MHIS_HELPER_CSHARP.replace(/\n/g, '\r\n')));
        assert.match(scriptPart, /\[MhisFillApp\]::Run\(\$base, \$code\)/);
    });

    it('only types and presses Tab: it never presses Enter, clicks the mouse or touches files', () => {
        const typed = [...MHIS_HELPER_CSHARP.matchAll(/Key\(0x([0-9A-F]{2})/g)].map(found => found[1]);
        assert.deepEqual([...new Set(typed)].sort(), ['09', '11', '56']);
        assert.ok(!/0x0D|VK_RETURN|MOUSEEVENTF|mouse_event|System\.IO\.File|StreamWriter/.test(MHIS_HELPER_CSHARP));
    });

    it('listens only to F8, F9 and F10, and works only in MHIS or, when asked, in Notepad', () => {
        assert.deepEqual([...MHIS_HELPER_CSHARP.matchAll(/RegisterHotKey\(Handle, \d, 0, 0x([0-9A-F]{2})\)/g)].map(found => found[1]), ['77', '78', '79']);
        assert.match(MHIS_HELPER_CSHARP, /"MiPlatform"/);
        assert.match(MHIS_HELPER_CSHARP, /"notepad"/);
    });

    it('keeps pasted values out of the Windows clipboard history', () => {
        assert.ok(MHIS_HELPER_CSHARP.includes('ExcludeClipboardContentFromMonitorProcessing'));
        assert.ok(MHIS_HELPER_CSHARP.includes('CanIncludeInClipboardHistory'));
    });
});
