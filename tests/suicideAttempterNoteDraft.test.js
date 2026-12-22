import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/suicideAttempterNoteDraft.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-draft-'));
const tmpFile = path.join(tmpDir, 'suicideAttempterNoteDraft.mjs');
fs.writeFileSync(tmpFile, outputText);
const { buildNextSuicideAttempterNotes, resolveNoteSyncStatus } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

describe('suicide attempter inline draft note isolation (C-07)', () => {
    it('never overwrites saved historical notes from the same author, updating only the active draftNoteId', () => {
        const historical = [
            { id: 'note_old_1', content: '지난달 초기 상담 메모', createdAt: '2026-11-01', author: '김담당' },
        ];

        const firstType = buildNextSuicideAttempterNotes({
            existingNotes: historical,
            draftNoteId: 'note_draft_session_1',
            content: '오늘 후속 전화 초안',
            author: '김담당',
            now: '2026-12-06 오전 10:00:00',
        });
        assert.equal(firstType.shouldSave, true);
        assert.equal(firstType.updatedNotes.length, 2);
        assert.equal(firstType.updatedNotes[0].content, '지난달 초기 상담 메모');
        assert.equal(firstType.updatedNotes[1].id, 'note_draft_session_1');
        assert.equal(firstType.updatedNotes[1].content, '오늘 후속 전화 초안');

        const secondType = buildNextSuicideAttempterNotes({
            existingNotes: firstType.updatedNotes,
            draftNoteId: 'note_draft_session_1',
            content: '오늘 후속 전화 완료 및 다음주 방문 예정',
            author: '김담당',
            now: '2026-12-06 오전 10:01:00',
        });
        assert.equal(secondType.shouldSave, true);
        assert.equal(secondType.updatedNotes.length, 2);
        assert.equal(secondType.updatedNotes[0].content, '지난달 초기 상담 메모');
        assert.equal(secondType.updatedNotes[1].content, '오늘 후속 전화 완료 및 다음주 방문 예정');
    });

    it('does not save empty content and never reports synced status when draft is cleared', () => {
        const historical = [
            { id: 'note_old_1', content: '기존 메모', createdAt: '2026-11-01', author: '김담당' },
        ];

        const cleared = buildNextSuicideAttempterNotes({
            existingNotes: historical,
            draftNoteId: 'note_draft_2',
            content: '   ',
            author: '김담당',
            now: '2026-12-06',
        });
        assert.equal(cleared.shouldSave, false);
        assert.deepEqual(cleared.updatedNotes, historical);

        assert.equal(resolveNoteSyncStatus({ draftContent: '', isTyping: false, isSaving: false, lastSyncedContent: '예전 초안' }), 'idle');
        assert.equal(resolveNoteSyncStatus({ draftContent: '   ', isTyping: false, isSaving: false, lastSyncedContent: '' }), 'idle');
        assert.equal(resolveNoteSyncStatus({ draftContent: '작성 중', isTyping: true, isSaving: false, lastSyncedContent: '' }), 'saving');
        assert.equal(resolveNoteSyncStatus({ draftContent: '저장된 초안', isTyping: false, isSaving: false, lastSyncedContent: '저장된 초안' }), 'synced');
    });
});
