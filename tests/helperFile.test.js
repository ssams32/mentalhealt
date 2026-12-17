import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { helperBatch } from '../server/software/helperFile.js';

const file = helperBatch({ base: 'http://192.168.0.10:3000', token: 'AbCdEf0123456789AbCdEf0123456789' });
const MARKER = '#PSBEGIN';
const batchPart = file.slice(0, file.lastIndexOf(MARKER));
const scriptPart = file.slice(file.lastIndexOf(MARKER));

describe('the helper batch file', () => {
    it('starts as a plain batch file that Windows can run whatever its language', () => {
        assert.ok(file.startsWith('@echo off\r\n'));
        assert.match(batchPart, /^[\x00-\x7F]*$/);
        assert.ok(!file.includes('﻿'));
        assert.ok(!/[^\r]\n/.test(file), 'every line must end with CRLF');
    });

    it('hands the rest of itself, read as UTF-8 via __SELF env var, to PowerShell and then waits for a key', () => {
        assert.match(batchPart, /set "__SELF=%~f0"\r\n/);
        assert.ok(!batchPart.includes("'%~f0'"));
        assert.match(batchPart, /powershell -NoProfile -ExecutionPolicy Bypass -Command "[^"\r\n]*ReadAllText\(\$env:__SELF,\s*\[Text\.Encoding\]::UTF8\)[^"\r\n]*LastIndexOf\('#PSBEGIN'\)[^"\r\n]*"\r\n/);
        assert.match(batchPart, /\r\npause\r\nexit \/b\r\n$/);
        assert.equal(scriptPart.split(MARKER).length, 2);
    });

    it('still sends the specifications when the program list cannot be read, and guards individual registry entries', () => {
        assert.match(scriptPart, /\$programs = @\(\)\r\n\s+try \{[\s\S]+?\} catch \{\r\n\s+Write-Host[^\r\n]+프로그램 목록/);
        assert.match(scriptPart, /Get-ChildItem \$root -ErrorAction SilentlyContinue/);
        assert.match(scriptPart, /if \(\$name\.Length -gt 200\) \{ \$name = \$name\.Substring\(0, 200\) \}/);
    });

    it('carries the centre address and the one-time code, and posts UTF-8 to the helper address', () => {
        assert.match(scriptPart, /\$base = 'http:\/\/192\.168\.0\.10:3000'\r\n/);
        assert.match(scriptPart, /\$token = 'AbCdEf0123456789AbCdEf0123456789'\r\n/);
        assert.match(scriptPart, /"\$base\/api\/software\/pcs\/helper-report"/);
        assert.match(scriptPart, /\[System\.Text\.Encoding\]::UTF8\.GetBytes\(\$json\)/);
        assert.match(scriptPart, /'X-Helper-Token' = \$token/);
    });

    it('reads hardware, the system, protection and installed programs, and nothing from personal folders', () => {
        for (const source of ['Win32_ComputerSystem', 'Win32_OperatingSystem', 'Win32_Processor', 'Win32_PhysicalMemory', 'Win32_DiskDrive', 'Win32_VideoController', 'AntiVirusProduct', 'CurrentVersion\\Uninstall']) {
            assert.ok(scriptPart.includes(source), source);
        }
        assert.ok(!/Documents|Desktop|Downloads|Get-Content|C:\\Users/.test(scriptPart));
        assert.deepEqual([...scriptPart.matchAll(/Get-ChildItem (\S+)/g)].map(found => found[1]), ['$root']);
    });
});
