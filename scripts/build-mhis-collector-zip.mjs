#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COLLECTOR_PACKAGE_FILES,
  DEFAULT_COLLECTOR_SOURCE_DIR,
  assertNoPs7OnlySyntax,
  assertPureAscii,
  assertSafeConfigExample,
  buildCollectorPackageZipBuffer,
  stripLeadingUtf8Boms,
  toCrlfText,
  toLfText,
} from '../server/mhis/mhisCollectorPackage.js';

const DEFAULT_ZIP_OUT = path.join(os.tmpdir(), 'mhis-stats-collector.zip');
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export function normalizeAndBuildCollectorPackage({
  outZipPath = DEFAULT_ZIP_OUT,
  collectorDir = DEFAULT_COLLECTOR_SOURCE_DIR,
  dryRun = false,
} = {}) {
  const normalizedMeta = [];

  for (const fileName of COLLECTOR_PACKAGE_FILES) {
    const absPath = path.join(collectorDir, fileName);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Required package file missing: ${absPath}`);
    }

    const rawBuf = fs.readFileSync(absPath);
    const bodyBuf = stripLeadingUtf8Boms(rawBuf);
    const bodyText = bodyBuf.toString('utf8');
    const ext = path.extname(fileName).toLowerCase();

    let repoOutBuf;
    if (ext === '.ps1' || ext === '.psm1') {
      assertNoPs7OnlySyntax(fileName, bodyText);
      const crlfBody = Buffer.from(toCrlfText(bodyText), 'utf8');
      repoOutBuf = Buffer.concat([UTF8_BOM, crlfBody]);
    } else if (ext === '.bat') {
      assertPureAscii(fileName, bodyBuf);
      repoOutBuf = Buffer.from(toCrlfText(bodyText), 'ascii');
    } else if (ext === '.json') {
      assertSafeConfigExample(bodyText);
      repoOutBuf = Buffer.from(toLfText(bodyText), 'utf8');
    } else {
      repoOutBuf = Buffer.from(toLfText(bodyText), 'utf8');
    }

    if (!dryRun && !rawBuf.equals(repoOutBuf)) {
      fs.writeFileSync(absPath, repoOutBuf);
    }

    normalizedMeta.push({
      fileName,
      sizeBytes: repoOutBuf.length,
      hasUtf8Bom:
        repoOutBuf.length >= 3 &&
        repoOutBuf[0] === 0xef &&
        repoOutBuf[1] === 0xbb &&
        repoOutBuf[2] === 0xbf,
    });
  }

  if (dryRun) {
    return {
      dryRun: true,
      outZipPath,
      files: normalizedMeta,
    };
  }

  const zipBuf = buildCollectorPackageZipBuffer({
    collectorDir,
    includeConfig: false,
  });

  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  fs.writeFileSync(outZipPath, zipBuf);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');

  return {
    dryRun: false,
    outZipPath,
    zipSizeBytes: zipBuf.length,
    zipSha256: sha256,
    fileCount: COLLECTOR_PACKAGE_FILES.length,
    files: normalizedMeta,
  };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const dryRun = process.argv.includes('--dry-run');
  const outIdx = process.argv.indexOf('--out');
  const outZipPath =
    outIdx !== -1 && process.argv[outIdx + 1]
      ? path.resolve(process.argv[outIdx + 1])
      : DEFAULT_ZIP_OUT;
  const result = normalizeAndBuildCollectorPackage({ outZipPath, dryRun });
  console.log(JSON.stringify(result, null, 2));
}
