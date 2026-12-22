import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASE_MEETING_DOCUMENT_FILES, CASE_MEETING_VIEW_FILES } from './caseMeetingTranspile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

// Document/View가 import하는 상대 경로는 공용 목록에 있거나
// 테스트용 stub으로 가려져야 한다. 목록에 없으면 임시 폴더에 옮겨지지 않아
// 렌더링 테스트가 깨진다 (2026-12-07 리베이스 때 2건 깨짐).
const STUBBED_MODULES = new Set([
    'types',
    'services/apiClient',
    'services/orgConfig',
    'utils/date',
]);

const SOURCE_FILES = [
    'components/reports/CaseMeetingDocument.tsx',
    'components/reports/CaseMeetingReportView.tsx',
];

function resolveRelativeImport(fromFile, spec) {
    const fromDir = path.dirname(path.join(repoRoot, fromFile));
    const base = path.resolve(fromDir, spec);
    const rel = path.relative(repoRoot, base);
    for (const ext of ['.ts', '.tsx', '.js', '.json']) {
        const candidate = `${rel}${ext}`;
        if (fs.existsSync(path.join(repoRoot, candidate))) return candidate;
    }
    return rel;
}

describe('case meeting transpile graph coverage', () => {
    it('covers every relative import of CaseMeetingDocument and CaseMeetingReportView', () => {
        const covered = new Set([...CASE_MEETING_DOCUMENT_FILES, ...CASE_MEETING_VIEW_FILES]);
        for (const sourceFile of SOURCE_FILES) {
            const src = fs.readFileSync(path.join(repoRoot, sourceFile), 'utf8');
            const specs = [...src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map(m => m[1]);
            assert.ok(specs.length > 0, `${sourceFile}에서 상대 import를 찾지 못했습니다`);
            for (const spec of specs) {
                const resolved = resolveRelativeImport(sourceFile, spec);
                const moduleKey = resolved.replace(/\.tsx?$/, '').replace(/\.js$/, '');
                assert.ok(
                    covered.has(resolved) || STUBBED_MODULES.has(moduleKey),
                    `${sourceFile}의 import '${spec}'가 공용 목록(${resolved})에도 stub에도 없습니다. tests/caseMeetingTranspile.js의 목록에 추가하세요.`
                );
            }
        }
    });
});
