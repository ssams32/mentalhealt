import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SurveyReportGenerator } from '../server/survey/surveyReportGenerator.js';
import { SurveyImportService } from '../server/survey/surveyImportService.js';
import { SurveyImportRepository } from '../server/survey/surveyImportRepository.js';

describe('CES-D high-risk PDF generation & SCREENING_ONLY promotion (C-10)', () => {
    it('generates PDF Buffer without TypeError when CES-D assessment has boolean riskFlag === true', () => {
        const generator = new SurveyReportGenerator({
            institutionName: 'OO시정신건강복지센터',
        });

        const payload = {
            submissionId: 'sub_cesd_high_001',
            submittedAt: '2026-09-15T10:00:00+09:00',
            assessmentId: 'ces-d',
            contact: {
                clientName: '홍길동',
                phone: '010-0000-1234',
                gender: '남성',
                demographics: { age: 34 },
            },
            consentEvidence: {
                personalInfoConsent: true,
                sensitiveInfoConsent: true,
                consentedAt: '2026-09-15T09:59:00+09:00',
            },
            scaleScores: {
                'ces-d': {
                    totalScore: 24,
                    riskFlag: true,
                    responses: [
                        { questionNumber: 1, questionLabel: '가짜 문항 1', answerLabel: '자주', score: 3 },
                    ],
                },
            },
        };

        const report = generator.generateScreeningReportPdf({
            refNo: 'JJ-26-999',
            referralId: 'ref_fake_999',
            payload,
            consentEvidence: payload.consentEvidence,
            actorId: 'test_actor',
        });

        assert.ok(Buffer.isBuffer(report.buffer));
        assert.ok(report.buffer.length > 50_000);
        assert.equal(report.buffer.subarray(0, 5).toString('latin1'), '%PDF-');
        assert.match(report.fileHash, /^[0-9a-f]{64}$/);
    });

    it('promotes an existing SCREENING_ONLY submission to CONSULTATION_REQUEST without ReferenceError on refResult', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-c10-'));
        try {
            const store = {};
            const getData = (name, fallback = []) => store[name] ?? fallback;
            const persistData = async (name, value) => {
                store[name] = value;
                return true;
            };

            const repository = new SurveyImportRepository({
                getData,
                persistData,
                attachmentsDir: path.join(tmpDir, 'attachments'),
            });

            const subId = 'sub_promote_fake_001';
            const screeningPayload = {
                submissionId: subId,
                submittedAt: '2026-09-15T10:00:00+09:00',
                requestType: 'SCREENING_ONLY',
                consultationRequested: false,
                assessmentId: 'phq-9',
                contact: {
                    clientName: '김테스트',
                    phone: '010-0000-5678',
                },
                consentEvidence: {
                    personalInfoConsent: true,
                    sensitiveInfoConsent: true,
                    consentedAt: '2026-09-15T09:59:00+09:00',
                },
                assessment: {
                    totalScore: 6,
                    severity: '경도',
                },
            };

            const consultationPayload = {
                ...screeningPayload,
                requestType: 'CONSULTATION_REQUEST',
                consultationRequested: true,
                consultationRequestedAt: '2026-09-15T10:05:00+09:00',
            };

            let pendingBatches = [];
            const ackedIds = [];
            const deletedIds = [];

            const fakeExternalApiClient = {
                async checkSubmissionGateStatus() {
                    return { enabled: true };
                },
                async leasePendingSubmissions() {
                    const next = pendingBatches.shift() || [];
                    return { submissions: next };
                },
                async acknowledgeSubmission(id) {
                    ackedIds.push(id);
                    return { acknowledged: true };
                },
                async deleteSubmission(id) {
                    deletedIds.push(id);
                    return { deleted: true };
                },
                async deleteCiphertext(id) {
                    deletedIds.push(id);
                    return { deleted: true };
                },
            };

            let currentDecryptedPayload = screeningPayload;
            const fakeDecryptionService = {
                decryptEnvelope() {
                    return JSON.parse(JSON.stringify(currentDecryptedPayload));
                },
            };

            const fakeValidator = {
                async validate(payload) {
                    return {
                        valid: true,
                        priority: 'NORMAL',
                        isSbqrQuarantined: false,
                        quarantineReason: null,
                        campaignCodeMetadata: null,
                        payload,
                    };
                },
            };

            const service = new SurveyImportService({
                repository,
                decryptionService: fakeDecryptionService,
                validator: fakeValidator,
                externalApiClient: fakeExternalApiClient,
                delayBetweenBatchesMs: 0,
            });

            pendingBatches = [[{
                submissionId: subId,
                keyVersion: 'v1-2026',
                lease: {
                    leaseId: 'lease_1',
                    leasedAt: new Date().toISOString(),
                    leaseUntil: new Date(Date.now() + 600_000).toISOString(),
                },
            }], []];
            currentDecryptedPayload = screeningPayload;
            const firstSummary = await service.runManualImport({ delayBetweenBatchesMs: 0 });
            assert.equal(firstSummary.imported, 1);
            assert.equal(firstSummary.failed, 0);

            const storedBefore = repository.findSubmissionById(subId);
            assert.equal(storedBefore.requestType, 'SCREENING_ONLY');

            pendingBatches = [[{
                submissionId: subId,
                keyVersion: 'v1-2026',
                lease: {
                    leaseId: 'lease_2',
                    leasedAt: new Date().toISOString(),
                    leaseUntil: new Date(Date.now() + 600_000).toISOString(),
                },
            }], []];
            currentDecryptedPayload = consultationPayload;
            const secondSummary = await service.runManualImport({ delayBetweenBatchesMs: 0 });
            assert.equal(secondSummary.imported, 1);
            assert.equal(secondSummary.failed, 0);

            const storedAfter = repository.findSubmissionById(subId);
            assert.equal(storedAfter.requestType, 'CONSULTATION_REQUEST');
            assert.equal(storedAfter.consultationRequested, true);
            assert.equal(storedAfter.consultationStatus, '신규접수대기');
            assert.ok(ackedIds.includes(subId));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
