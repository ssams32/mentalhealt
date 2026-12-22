import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

export const CASE_MEETING_DOCUMENT_FILES = [
    'utils/clientIdentity.ts',
    'utils/regionReportTables.ts',
    'utils/caseMeetingReport.ts',
    'utils/performanceReport.ts',
    'components/reports/ReportCharts.tsx',
    'components/reports/CaseMeetingDocument.tsx',
];

export const CASE_MEETING_VIEW_FILES = [
    ...CASE_MEETING_DOCUMENT_FILES,
    'components/reports/CaseMeetingReportView.tsx',
];

function toOutRel(relFile) {
    if (relFile.endsWith('.json')) return relFile;
    return relFile.replace(/\.tsx?$/, '.mjs').replace(/\.js$/, '.mjs');
}

function resolveRepoRelativeImport(fromRelFile, specifier) {
    const fromDir = path.dirname(path.join(repoRoot, fromRelFile));
    const rawTarget = path.resolve(fromDir, specifier);
    const strippedTarget = rawTarget.replace(/\.(?:mjs|js|tsx?)$/, '');
    const candidates = [
        rawTarget,
        `${rawTarget}.ts`,
        `${rawTarget}.tsx`,
        `${rawTarget}.js`,
        `${rawTarget}.json`,
        `${strippedTarget}.ts`,
        `${strippedTarget}.tsx`,
        `${strippedTarget}.js`,
        `${strippedTarget}.json`,
    ];
    for (const candidate of candidates) {
        if (!candidate.startsWith(repoRoot + path.sep)) continue;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return path.relative(repoRoot, candidate).split(path.sep).join('/');
        }
    }
    return null;
}

export function transpileGraph(files, stubs = {}, tmpPrefix = 'case-meeting-graph-') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), tmpPrefix));
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');

    const stubOutKeys = new Set(Object.keys(stubs));
    for (const [relStub, stubCode] of Object.entries(stubs)) {
        const dest = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, stubCode);
    }

    const queue = [...files];
    const visited = new Set(files);

    while (queue.length > 0) {
        const relFile = queue.shift();
        if (stubOutKeys.has(toOutRel(relFile))) {
            continue;
        }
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

        for (const match of outputText.matchAll(/(?:from|import)\s+['"](\.[^'"]+)['"]/g)) {
            const depRel = resolveRepoRelativeImport(relFile, match[1]);
            if (depRel && !visited.has(depRel) && !stubOutKeys.has(toOutRel(depRel))) {
                visited.add(depRel);
                queue.push(depRel);
            }
        }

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
        const outRel = toOutRel(relFile);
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
