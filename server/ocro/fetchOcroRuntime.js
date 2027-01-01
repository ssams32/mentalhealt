import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    OCRO_COMMIT_SHA,
    OCRO_DEFAULT_DIR,
    OCRO_GITHUB_REPO,
    OCRO_RUNTIME_FILE_LIST,
} from './ocroFiles.js';

function resolveExtractedRoot(extractDir) {
    if (fs.existsSync(path.join(extractDir, 'index.html'))) {
        return extractDir;
    }
    const entries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    if (entries.length === 1) {
        return path.join(extractDir, entries[0].name);
    }
    return extractDir;
}

function readTokenFromSecretFile(secretFilePath) {
    const cleanPath = typeof secretFilePath === 'string' ? secretFilePath.trim() : '';
    if (!cleanPath || !fs.existsSync(cleanPath)) return '';
    try {
        return fs.readFileSync(cleanPath, 'utf8').trim();
    } catch {
        return '';
    }
}

export async function fetchOcroRuntime({
    targetDir = OCRO_DEFAULT_DIR,
    token = process.env.OCRO_GITHUB_TOKEN,
    tokenFile = process.env.OCRO_GITHUB_TOKEN_FILE,
    allowMissingToken = false,
    tarballUrl = `https://api.github.com/repos/${OCRO_GITHUB_REPO}/tarball/${OCRO_COMMIT_SHA}`,
    fetchImpl = globalThis.fetch,
    logger = console,
} = {}) {
    const resolvedTarget = path.resolve(targetDir);
    fs.rmSync(resolvedTarget, { recursive: true, force: true });
    fs.mkdirSync(resolvedTarget, { recursive: true });

    const directToken = typeof token === 'string' ? token.trim() : '';
    const cleanToken = directToken || readTokenFromSecretFile(tokenFile);
    if (!cleanToken) {
        if (!allowMissingToken) {
            throw new Error(
                '[OCRO] Missing OCRO_GITHUB_TOKEN (or OCRO_GITHUB_TOKEN_FILE): refusing to build with an empty OCRO runtime directory.',
            );
        }
        logger.warn('[OCRO] Warning: OCRO_GITHUB_TOKEN is not set; skipping OCRO runtime download.');
        return {
            skipped: true,
            copiedCount: 0,
            targetDir: resolvedTarget,
        };
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-runtime-build-'));
    try {
        const res = await fetchImpl(tarballUrl, {
            headers: {
                Authorization: `Bearer ${cleanToken}`,
                Accept: 'application/vnd.github+json',
                'User-Agent': 'mentalhealt-ocro-builder',
            },
            redirect: 'follow',
        });

        if (!res.ok) {
            throw new Error(`[OCRO] Failed to download OCRO tarball (HTTP ${res.status}).`);
        }

        const archivePath = path.join(tmpRoot, 'ocro.tar.gz');
        const extractDir = path.join(tmpRoot, 'extracted');
        fs.mkdirSync(extractDir, { recursive: true });
        fs.writeFileSync(archivePath, Buffer.from(await res.arrayBuffer()));

        const tarResult = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], {
            encoding: 'utf8',
        });
        if (tarResult.error || tarResult.status !== 0) {
            const reason = (tarResult.stderr || tarResult.error?.message || '').trim();
            throw new Error(`[OCRO] Failed to extract OCRO tarball: ${reason}`);
        }

        const sourceRoot = fs.realpathSync(resolveExtractedRoot(extractDir));
        for (const relPath of OCRO_RUNTIME_FILE_LIST) {
            const srcCandidate = path.join(sourceRoot, ...relPath.split('/'));
            if (!fs.existsSync(srcCandidate)) {
                throw new Error(`[OCRO] Missing whitelisted runtime file in archive: ${relPath}`);
            }
            const realSrc = fs.realpathSync(srcCandidate);
            if (!realSrc.startsWith(sourceRoot + path.sep) || !fs.statSync(realSrc).isFile()) {
                throw new Error(`[OCRO] Invalid whitelisted runtime entry in archive: ${relPath}`);
            }
            const destPath = path.join(resolvedTarget, ...relPath.split('/'));
            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            fs.copyFileSync(realSrc, destPath);
        }

        logger.log(`[OCRO] Installed ${OCRO_RUNTIME_FILE_LIST.length} whitelisted runtime files to ${resolvedTarget}.`);
        return {
            skipped: false,
            copiedCount: OCRO_RUNTIME_FILE_LIST.length,
            targetDir: resolvedTarget,
        };
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const rawArgs = process.argv.slice(2);
    let cliTargetDir = OCRO_DEFAULT_DIR;
    let allowMissingToken = false;
    let tokenFile = process.env.OCRO_GITHUB_TOKEN_FILE;
    for (let i = 0; i < rawArgs.length; i += 1) {
        const arg = rawArgs[i];
        if (arg === '--allow-missing-token') {
            allowMissingToken = true;
        } else if (arg === '--require-token') {
            allowMissingToken = false;
        } else if (arg === '--secret-file' && rawArgs[i + 1]) {
            tokenFile = rawArgs[i + 1];
            i += 1;
        } else if (!arg.startsWith('--')) {
            cliTargetDir = arg;
        }
    }
    fetchOcroRuntime({ targetDir: cliTargetDir, tokenFile, allowMissingToken }).catch((err) => {
        console.error(err?.message || '[OCRO] Unexpected error during runtime fetch.');
        process.exit(1);
    });
}
