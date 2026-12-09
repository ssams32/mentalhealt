// 사례회의 보고서(Document/View)와 실적 보고서 차트를 임시 폴더에 옮겨 담아
// 렌더링하는 테스트들의 공용 준비 코드.
//
// 왜 한 곳에 모았나: 2026-12-07 리베이스 때 CaseMeetingDocument.tsx가
// utils/performanceReport와 ./ReportCharts를 새로 import하면서
// 각 테스트 파일에 흩어져 있던 옮기기 목록 중 2곳이 빠져 테스트 2건이 깨졌다.
// 이후 Document/View가 새로 import하는 상대 경로는 아래 공용 목록에도 추가할 것.
// 목록 누락은 tests/caseMeetingTranspile.test.js가 먼저 잡는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

// CaseMeetingDocument.tsx를 단독으로 렌더링할 때 필요한 파일.
// Document가 import하는 상대 경로가 늘면 여기도 늘린다.
export const CASE_MEETING_DOCUMENT_FILES = [
    'utils/clientIdentity.ts',
    'utils/regionReportTables.ts',
    'utils/caseMeetingReport.ts',
    'utils/performanceReport.ts',
    'components/reports/ReportCharts.tsx',
    'components/reports/CaseMeetingDocument.tsx',
];

// CaseMeetingReportView.tsx까지 함께 렌더링할 때 필요한 파일.
export const CASE_MEETING_VIEW_FILES = [
    ...CASE_MEETING_DOCUMENT_FILES,
    'components/reports/CaseMeetingReportView.tsx',
];

export function transpileGraph(files, stubs = {}, tmpPrefix = 'case-meeting-graph-') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), tmpPrefix));
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');

    for (const [relStub, stubCode] of Object.entries(stubs)) {
        const dest = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, stubCode);
    }

    for (const relFile of files) {
        const srcPath = path.join(repoRoot, relFile);
        if (relFile.endsWith('.json')) {
            const dest = path.join(tmpDir, relFile);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(srcPath, dest);
            continue;
        }
        const rawSrc = fs.readFileSync(srcPath, 'utf8');
        const isTsx = relFile.endsWith('.tsx');
        const { outputText } = ts.transpileModule(rawSrc, {
            fileName: relFile,
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                jsx: isTsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
            },
        });
        let rewritten = outputText.replace(
            /(from\s+['"])(\.[^'"]+)(['"])/g,
            (_, pre, spec, post) => {
                if (spec.endsWith('.mjs') || spec.endsWith('.js') || spec.endsWith('.json')) {
                    return `${pre}${spec}${post}`;
                }
                return `${pre}${spec}.mjs${post}`;
            }
        );
        for (const pkgStub of Object.keys(stubs)) {
            if (pkgStub.startsWith('__pkg__/')) {
                const pkgName = pkgStub.slice('__pkg__/'.length).replace(/\.mjs$/, '');
                const absStubUrl = pathToFileURL(path.join(tmpDir, pkgStub)).href;
                rewritten = rewritten.replaceAll(`'${pkgName}'`, `'${absStubUrl}'`).replaceAll(`"${pkgName}"`, `"${absStubUrl}"`);
            }
        }
        const outRel = relFile.replace(/\.tsx?$/, '.mjs').replace(/\.js$/, '.mjs');
        const dest = path.join(tmpDir, outRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, rewritten);
    }

    return {
        tmpDir,
        importModule: async (relOut) => import(pathToFileURL(path.join(tmpDir, relOut)).href),
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}
