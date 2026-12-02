import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/browserSpecs.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'browser-specs-')), 'browserSpecs.mjs');
fs.writeFileSync(tmpFile, outputText);
const { specsFrom } = await import(pathToFileURL(tmpFile).href);

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const read = (input) => specsFrom({ userAgent: WINDOWS, cores: 12, renderer: null, ...input });

describe('reading what a browser tells about its computer', () => {
    it('names the operating system, without pretending to tell Windows 10 from 11', () => {
        const osOf = userAgent => read({ userAgent }).os;
        assert.equal(osOf(WINDOWS), 'Windows 10 또는 11');
        assert.equal(osOf('Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36'), 'Windows 7');
        assert.equal(osOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'), 'macOS');
        assert.equal(osOf('Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36'), 'Android');
        assert.equal(osOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15'), 'iOS');
        assert.equal(osOf('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'), 'Linux');
        assert.equal(osOf('something else'), '');
    });

    it('gives the number of processor cores, since the processor name is not available', () => {
        assert.equal(read({ cores: 12 }).cpu, '논리 코어 12개');
        assert.equal(read({ cores: undefined }).cpu, '');
    });

    it('picks the graphics card name out of what the browser reports', () => {
        const graphicsOf = renderer => read({ renderer }).graphics;
        assert.equal(graphicsOf('ANGLE (Intel, Intel(R) UHD Graphics 730 Direct3D11 vs_5_0 ps_5_0, D3D11)'), 'Intel(R) UHD Graphics 730');
        assert.equal(graphicsOf('ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F82) Direct3D11 vs_5_0 ps_5_0, D3D11)'), 'NVIDIA GeForce GTX 1650');
        assert.equal(graphicsOf('ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'), 'AMD Radeon(TM) Graphics');
        assert.equal(graphicsOf('Apple M2'), 'Apple M2');
        assert.equal(graphicsOf('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'), 'Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE))');
        assert.equal(graphicsOf(null), '');
    });

    it('says a phone or tablet is not an office computer', () => {
        assert.equal(read({ userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 Mobile' }).isPhone, true);
        assert.equal(read({}).isPhone, false);
    });
});
