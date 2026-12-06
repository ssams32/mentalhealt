/**
 * server/joycall-intake/joyCallIntakeCoordinator.js
 * Ingestion coordinator bridging completed NAS JoyCall files into Private Audio Storage.
 * Strictly enforces read-only source preservation and zero automatic AI/classification/linking.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { JoyCallIntakeValidator } from './joyCallIntakeValidator.js';
import { JoyCallIntakeRepository } from './joyCallIntakeRepository.js';
import { JOYCALL_INTAKE_CHECK_CODES, JOYCALL_INTAKE_PROCESSING_STATUS } from './joyCallIntakeConstants.js';
import { JoyCallIntakeError, JOYCALL_INTAKE_ERROR_CODES } from './joyCallIntakeErrors.js';

export class JoyCallIntakeCoordinator {
    /**
     * @param {Object} options
     * @param {string} options.nasIncomingDir
     * @param {Object} [options.privateAudioStorage]
     * @param {JoyCallIntakeRepository} options.repository
     */
    constructor(options = {}) {
        this.nasIncomingDir = options.nasIncomingDir || null;
        this.privateAudioStorage = options.privateAudioStorage || null;
        this.repository = options.repository || null;
        this.validator = new JoyCallIntakeValidator(options);
    }

    /**
     * Non-destructively compute SHA-256 of file.
     */
    async _computeSha256(filePath) {
        return new Promise((resolve, reject) => {
            const hash = crypto.createHash('sha256');
            const stream = fs.createReadStream(filePath);
            stream.on('data', chunk => hash.update(chunk));
            stream.on('end', () => resolve(hash.digest('hex')));
            stream.on('error', err => reject(err));
        });
    }

    _resolveConfinedSourcePath(filename) {
        if (!filename || typeof filename !== 'string') {
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '유효하지 않은 파일 이름입니다.'
            );
        }

        if (
            filename.includes('\0') ||
            path.isAbsolute(filename) ||
            /^[a-zA-Z]:/.test(filename) ||
            filename.includes('..') ||
            filename.includes('/') ||
            filename.includes('\\') ||
            path.basename(filename) !== filename
        ) {
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '경로 이탈 또는 허용되지 않은 파일 경로 형식입니다.'
            );
        }

        if (!this.nasIncomingDir || typeof this.nasIncomingDir !== 'string') {
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '수신 디렉터리가 설정되지 않았습니다.'
            );
        }

        const nasRoot = path.resolve(this.nasIncomingDir);
        const nasRootPrefix = nasRoot.endsWith(path.sep) ? nasRoot : `${nasRoot}${path.sep}`;
        const candidatePath = path.resolve(nasRoot, filename);

        if (!candidatePath.startsWith(nasRootPrefix)) {
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '파일 경로가 수신 디렉터리 경계를 벗어났습니다.'
            );
        }

        return { nasRoot, sourcePath: candidatePath };
    }

    async processFile(filename) {
        const { nasRoot, sourcePath } = this._resolveConfinedSourcePath(filename);

        const nameValidation = this.validator.validateFilename(filename);
        if (!nameValidation.valid) {
            return {
                status: 'IGNORED',
                filename,
                code: nameValidation.code,
                reason: nameValidation.reason
            };
        }

        let lstat;
        try {
            lstat = fs.lstatSync(sourcePath);
        } catch (err) {
            if (err && err.code === 'ENOENT') {
                throw new JoyCallIntakeError(
                    JOYCALL_INTAKE_ERROR_CODES.FILE_NOT_FOUND,
                    '수신 대상 파일을 찾을 수 없습니다.'
                );
            }
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '수신 대상 파일 상태를 확인할 수 없습니다.'
            );
        }

        if (lstat.isSymbolicLink() || !lstat.isFile()) {
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '심볼릭 링크 또는 비일반 파일은 수신할 수 없습니다.'
            );
        }

        const realNasRoot = fs.realpathSync(nasRoot);
        const realNasPrefix = realNasRoot.endsWith(path.sep) ? realNasRoot : `${realNasRoot}${path.sep}`;
        const realSourcePath = fs.realpathSync(sourcePath);
        if (!realSourcePath.startsWith(realNasPrefix)) {
            throw new JoyCallIntakeError(
                JOYCALL_INTAKE_ERROR_CODES.INVALID_SOURCE,
                '실제 파일 경로가 수신 디렉터리 경계를 벗어났습니다.'
            );
        }

        // 2. Validate file (size, signature, format)
        const fileValidation = this.validator.validateFile(sourcePath);
        if (!fileValidation.valid) {
            return {
                status: 'REJECTED',
                filename: path.basename(sourcePath),
                code: fileValidation.code,
                reason: fileValidation.reason
            };
        }

        // 3. Compute SHA-256
        const sha256 = await this._computeSha256(sourcePath);

        // 4. Duplicate Check in Repository
        if (this.repository) {
            const existing = this.repository.findByContentHash(sha256);
            if (existing) {
                return {
                    status: 'DUPLICATE',
                    filename: path.basename(sourcePath),
                    code: JOYCALL_INTAKE_CHECK_CODES.DUPLICATE_HASH,
                    sha256,
                    existingCallId: existing.id
                };
            }
        }

        const callId = `call_jc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        let storageKey = null;
        if (this.privateAudioStorage) {
            const targetFilename = `joycall_${Date.now()}_${path.basename(sourcePath)}`;
            const storeRes = await this.privateAudioStorage.storeAudioFile(sourcePath, {
                callId,
                targetFilename,
                sha256,
                mimeType: fileValidation.canonicalMime
            });
            storageKey = storeRes.storageKey || storeRes.permanentStorageKey;
        } else {
            storageKey = `audio/synthetic/${sha256.substring(0, 16)}.wav`;
        }

        let voiceCall = null;
        if (this.repository) {
            voiceCall = await this.repository.createIntakeCall({
                id: callId,
                originalFileName: path.basename(sourcePath),
                contentHash: sha256,
                fileSize: fileValidation.size,
                mimeType: fileValidation.canonicalMime,
                storageKey
            });
        }

        return {
            status: 'ACCEPTED',
            code: JOYCALL_INTAKE_CHECK_CODES.INTAKE_SUCCESS,
            filename: path.basename(sourcePath),
            voiceCallId: voiceCall ? voiceCall.id : null,
            contentHash: sha256,
            fileSize: fileValidation.size,
            processingStatus: JOYCALL_INTAKE_PROCESSING_STATUS.PENDING,
            classificationStatus: voiceCall ? voiceCall.classificationStatus : 'pending'
        };
    }

    /**
     * Scan NAS incoming directory and process all available completed recordings.
     */
    async scanAndProcessAll() {
        if (!this.nasIncomingDir || !fs.existsSync(this.nasIncomingDir)) {
            return { processed: 0, results: [] };
        }

        const entries = fs.readdirSync(this.nasIncomingDir);
        const results = [];

        for (const entry of entries) {
            try {
                const res = await this.processFile(entry);
                results.push(res);
            } catch (err) {
                results.push({
                    status: 'ERROR',
                    filename: entry,
                    error: err.message
                });
            }
        }

        return {
            processed: entries.length,
            results
        };
    }
}
