import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('AgentChat external LLM PII exfiltration removal (C-04)', () => {
    it('removes AgentChat component, App.tsx mount, and apiClient.callGeminiApi', () => {
        assert.equal(fs.existsSync(path.join(REPO_ROOT, 'components/agent/AgentChat.tsx')), false);
        const appSource = fs.readFileSync(path.join(REPO_ROOT, 'App.tsx'), 'utf8');
        assert.equal(appSource.includes('AgentChat'), false);
        const apiSource = fs.readFileSync(path.join(REPO_ROOT, 'services/apiClient.ts'), 'utf8');
        assert.equal(apiSource.includes('callGeminiApi'), false);
    });
});
