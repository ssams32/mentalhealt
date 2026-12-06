import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadReferralMerge() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'referral-merge-'));
    try {
        const src = fs.readFileSync(path.join(REPO_ROOT, 'utils/referralMerge.ts'), 'utf8');
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
        });
        const outFile = path.join(tmpDir, 'referralMerge.mjs');
        fs.writeFileSync(outFile, outputText);
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const { mergeReferralEdits } = await loadReferralMerge();

describe('mergeReferralEdits 3-way field and note merge', () => {
    const makeBase = () => ({
        referralId: 'ref-merge-1',
        refNo: 'JJ-26-101',
        name: '김병합',
        phone: '010-2222-3333',
        assignee: '담당A',
        problem: '초기문제',
        actionResult: '상담진행',
        version: 1,
        updatedAt: '2026-10-01T00:00:00.000Z',
        lastModifiedBy: '담당A',
        latestNote: '초기 메모',
        latestNoteDate: '2026-10-01',
        notes: [
            { id: 'n1', content: '초기 메모', author: '담당A', createdAt: '2026-10-01' },
            { id: 'n2', content: '두번째 메모', author: '담당B', createdAt: '2026-10-02' },
        ],
    });

    it('merges disjoint scalar edits, ignores metadata fields, and adopts theirs.version', () => {
        const base = makeBase();
        const mine = {
            ...structuredClone(base),
            problem: '내담자 우울 호소 심화',
            latestNote: '로컬 최신메모 캐시',
            updatedAt: '2026-10-03T01:00:00.000Z',
        };
        const theirs = {
            ...structuredClone(base),
            actionResult: '의료기관 연계완료',
            version: 4,
            updatedAt: '2026-10-03T02:00:00.000Z',
            lastModifiedBy: '담당B',
        };

        const res = mergeReferralEdits(base, mine, theirs);
        assert.deepEqual(res.conflicts, []);
        assert.ok(res.merged);
        assert.equal(res.merged.problem, '내담자 우울 호소 심화');
        assert.equal(res.merged.actionResult, '의료기관 연계완료');
        assert.equal(res.merged.version, 4);
        assert.equal(res.merged.lastModifiedBy, '담당B');
    });

    it('reports field conflict when mine and theirs modify the same field to different values, but allows identical changes', () => {
        const base = makeBase();
        const mineConflict = { ...structuredClone(base), assignee: '담당C' };
        const theirsConflict = { ...structuredClone(base), assignee: '담당D', version: 2 };

        const conflictRes = mergeReferralEdits(base, mineConflict, theirsConflict);
        assert.deepEqual(conflictRes.conflicts, ['assignee']);
        assert.equal(conflictRes.merged, undefined);

        const mineSame = { ...structuredClone(base), assignee: '담당C' };
        const theirsSame = { ...structuredClone(base), assignee: '담당C', version: 2 };
        const sameRes = mergeReferralEdits(base, mineSame, theirsSame);
        assert.deepEqual(sameRes.conflicts, []);
        assert.equal(sameRes.merged.assignee, '담당C');
    });

    it('combines independent note additions, non-overlapping note edits, and uncontested note deletions', () => {
        const base = makeBase();
        const mine = {
            ...structuredClone(base),
            notes: [
                { id: 'n-mine', content: '내가 추가한 상담기록', author: '담당A', createdAt: '2026-10-04' },
                { ...base.notes[0], content: '내가 수정한 n1' },
            ],
        };
        const theirs = {
            ...structuredClone(base),
            version: 3,
            notes: [
                { id: 'n-theirs', content: '동료가 추가한 상담기록', author: '담당B', createdAt: '2026-10-04' },
                base.notes[0],
                base.notes[1],
            ],
        };

        const res = mergeReferralEdits(base, mine, theirs);
        assert.deepEqual(res.conflicts, []);
        assert.deepEqual(
            res.merged.notes.map((n) => ({ id: n.id, content: n.content })),
            [
                { id: 'n-mine', content: '내가 추가한 상담기록' },
                { id: 'n-theirs', content: '동료가 추가한 상담기록' },
                { id: 'n1', content: '내가 수정한 n1' },
            ]
        );
    });

    it('detects note conflicts on divergent edits, edit-vs-delete, and colliding new note IDs with different content', () => {
        const base = makeBase();

        const editVsDelete = mergeReferralEdits(
            base,
            { ...structuredClone(base), notes: [base.notes[1]] },
            {
                ...structuredClone(base),
                version: 2,
                notes: [{ ...base.notes[0], content: '서버에서 수정된 n1' }, base.notes[1]],
            }
        );
        assert.deepEqual(editVsDelete.conflicts, ['notes']);
        assert.equal(editVsDelete.merged, undefined);

        const sameIdCollision = mergeReferralEdits(
            base,
            {
                ...structuredClone(base),
                notes: [...base.notes, { id: 'dup-id', content: '내 내용', author: '담당A', createdAt: '2026-10-05' }],
            },
            {
                ...structuredClone(base),
                version: 2,
                notes: [...base.notes, { id: 'dup-id', content: '상대 내용', author: '담당B', createdAt: '2026-10-05' }],
            }
        );
        assert.deepEqual(sameIdCollision.conflicts, ['notes']);
        assert.equal(sameIdCollision.merged, undefined);
    });
});
