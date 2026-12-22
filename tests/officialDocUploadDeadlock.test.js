import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('ReferralEditor handleOfficialDocUpload deadlock fix (C-13)', () => {
    it('invokes reader.readAsDataURL(file) inside the Promise executor so upload resolves instead of hanging', async () => {
        const editorPath = path.join(REPO_ROOT, 'components/referrals/ReferralEditor.tsx');
        const source = fs.readFileSync(editorPath, 'utf8');

        const fnStart = source.indexOf('const handleOfficialDocUpload = async');
        assert.ok(fnStart >= 0, 'handleOfficialDocUpload must exist');
        const nextFnIdx = source.indexOf('const handleOfficialDocDelete', fnStart);
        const snippet = source.slice(fnStart, nextFnIdx > fnStart ? nextFnIdx : fnStart + 2200);

        const { outputText } = ts.transpileModule(
            `${snippet}\nexport { handleOfficialDocUpload };`,
            { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
        );

        const toasts = [];
        let savedState = { clientId: 'C-FAKE-13' };
        let previewed = null;
        let autoSaved = null;
        let uploadedPayload = null;

        class FakeFileReader {
            constructor() {
                this.onload = null;
                this.onerror = null;
            }
            readAsDataURL(file) {
                setImmediate(() => {
                    if (this.onload) {
                        this.onload({
                            target: {
                                result: `data:${file.type};base64,${Buffer.from('FAKE_PDF_CONTENT').toString('base64')}`,
                            },
                        });
                    }
                });
            }
        }

        const moduleExports = {};
        const fn = new Function(
            'exports',
            'FileReader',
            'apiClient',
            'formData',
            'setFormData',
            'setPreviewFile',
            'triggerAutoSave',
            'showToast',
            'officialDocInputRef',
            outputText,
        );

        fn(
            moduleExports,
            FakeFileReader,
            {
                async uploadFile(payload) {
                    uploadedPayload = payload;
                    return {
                        status: 'success',
                        fileId: 'file_fake_001',
                        filename: payload.filename,
                        fileUrl: `/attachments/${payload.folderType}/${payload.filename}`,
                    };
                },
            },
            savedState,
            (updater) => { savedState = updater(savedState); },
            (att) => { previewed = att; },
            (updated) => { autoSaved = updated; },
            (msg) => { toasts.push(msg); },
            { current: { value: 'C:\\fakepath\\공문.pdf' } },
        );

        const fakeEvent = {
            target: {
                files: [{ name: '가짜의뢰공문.pdf', type: 'application/pdf', size: 128 }],
            },
        };

        await Promise.race([
            moduleExports.handleOfficialDocUpload(fakeEvent),
            new Promise((_, reject) => setTimeout(() => reject(new Error('handleOfficialDocUpload deadlocked')), 2000)),
        ]);

        assert.equal(uploadedPayload.filename, '가짜의뢰공문.pdf');
        assert.equal(savedState.officialDoc.id, 'file_fake_001');
        assert.equal(previewed.id, 'file_fake_001');
        assert.equal(autoSaved.officialDoc.id, 'file_fake_001');
        assert.deepEqual(toasts, ['의뢰공문 업로드 중...', '의뢰공문 첨부 완료']);
    });
});
