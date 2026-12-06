import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackupService } from '../server/backup/backupService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('backupService recursive subdirectories & PRIVATE_AUDIO_DIR (C-06)', () => {
    it('recursively backs up mail-intake, voice-access, transcripts, and private-audio while excluding backups, temp files, BackupSettings.json, and snapshot folders', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-c06-'));
        try {
            const dataDir = path.join(tmpRoot, 'data');
            const attDir = path.join(tmpRoot, 'attachments');
            const audioDir = path.join(tmpRoot, 'private-audio');
            const targetDir = path.join(tmpRoot, 'external-backup');

            fs.mkdirSync(path.join(dataDir, 'mail-intake', 'messages', 'm1'), { recursive: true });
            fs.mkdirSync(path.join(dataDir, 'voice-access'), { recursive: true });
            fs.mkdirSync(path.join(dataDir, 'transcripts'), { recursive: true });
            fs.mkdirSync(path.join(dataDir, 'backups', '2026-12-06'), { recursive: true });
            fs.mkdirSync(path.join(dataDir, 'imhc-backup-20260101-000000'), { recursive: true });
            fs.mkdirSync(path.join(attDir, 'C-100'), { recursive: true });
            fs.mkdirSync(audioDir, { recursive: true });
            fs.mkdirSync(targetDir, { recursive: true });

            fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([{ refNo: 'JJ-26-001', name: '홍길동' }]));
            fs.writeFileSync(path.join(dataDir, 'Referrals.json.tmp.999'), 'partial');
            fs.writeFileSync(path.join(dataDir, '.tmp-orphan'), 'temp');
            fs.writeFileSync(path.join(dataDir, 'mail-intake', 'master.key'), 'fake-master-key');
            fs.writeFileSync(path.join(dataDir, 'mail-intake', 'gmail-credentials.enc.json'), '{"cipher":"abc"}');
            fs.writeFileSync(path.join(dataDir, 'mail-intake', 'messages', 'm1', 'message.eml'), 'Subject: Fake');
            fs.writeFileSync(path.join(dataDir, 'voice-access', 'VoiceSystemAccessGrants.json'), '[]');
            fs.writeFileSync(path.join(dataDir, 'transcripts', 'call_1.txt'), '가짜 전사본');
            fs.writeFileSync(path.join(dataDir, 'backups', '2026-12-06', 'Referrals_1.json.bak'), '[]');
            fs.writeFileSync(path.join(dataDir, 'imhc-backup-20260101-000000', 'old.json'), '{}');

            fs.writeFileSync(path.join(attDir, 'C-100', 'doc.pdf'), 'PDFDATA');
            fs.writeFileSync(path.join(audioDir, 'recording_1.mp3'), 'MP3DATA');
            fs.writeFileSync(path.join(audioDir, 'recording_2.mp3.uploading'), 'INCOMPLETE');

            const svc = createBackupService({
                dataDir,
                attachmentsDir: attDir,
                privateAudioDir: audioDir,
                env: {
                    BACKUP_TARGET_1_NAME: '외장백업테스트',
                    BACKUP_TARGET_1_PATH: targetDir,
                },
            });

            svc.updateSettings({ activeTargetId: 1 });
            const started = svc.startBackup(1);
            assert.equal(started.started, true);

            const deadline = Date.now() + 5000;
            while (Date.now() < deadline && svc.getStatus().state === 'running') {
                await new Promise(r => setTimeout(r, 30));
            }

            const status = svc.getStatus();
            assert.equal(status.state, 'done');
            assert.equal(status.error, null);

            const snapshots = fs.readdirSync(targetDir).filter(n => n.startsWith('imhc-backup-'));
            assert.equal(snapshots.length, 1);
            const snapRoot = path.join(targetDir, snapshots[0]);

            assert.equal(fs.existsSync(path.join(snapRoot, 'Referrals.json')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'mail-intake', 'master.key')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'mail-intake', 'gmail-credentials.enc.json')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'mail-intake', 'messages', 'm1', 'message.eml')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'voice-access', 'VoiceSystemAccessGrants.json')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'transcripts', 'call_1.txt')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'attachments', 'C-100', 'doc.pdf')), true);
            assert.equal(fs.existsSync(path.join(snapRoot, 'private-audio', 'recording_1.mp3')), true);

            assert.equal(fs.existsSync(path.join(snapRoot, 'BackupSettings.json')), false);
            assert.equal(fs.existsSync(path.join(snapRoot, 'Referrals.json.tmp.999')), false);
            assert.equal(fs.existsSync(path.join(snapRoot, '.tmp-orphan')), false);
            assert.equal(fs.existsSync(path.join(snapRoot, 'backups')), false);
            assert.equal(fs.existsSync(path.join(snapRoot, 'imhc-backup-20260101-000000')), false);
            assert.equal(fs.existsSync(path.join(snapRoot, 'private-audio', 'recording_2.mp3.uploading')), false);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('declares /app/private-audio volume mounts in docker-compose.yml and docker-compose.deploy.yml', () => {
        const composeMain = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.yml'), 'utf8');
        const composeDeploy = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.deploy.yml'), 'utf8');
        assert.match(composeMain, /:\/app\/private-audio/);
        assert.match(composeDeploy, /:\/app\/private-audio/);
    });
});
