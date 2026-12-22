#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const HARNESS_HOME = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

export const FORMAT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".scss",
  ".html",
  ".yml",
  ".yaml",
  ".sh",
]);

export const CRLF_EXEMPT_FILES = new Set([
  "Dockerfile",
  "Main.txt",
  "components/budget/BudgetPage.tsx",
  "components/common/FilePreviewModal.tsx",
  "components/common/SimpleErrorBoundary.tsx",
  "components/common/document-modal/DocumentAttachmentModal.tsx",
  "config/ocrKeywords.ts",
  "installer/windows/install-windows.bat",
  "installer/windows/install-windows.ps1",
  "mcp_config.json",
  "public/mse/index.html",
  "public/mse/workspace.css",
  "test_ui.mjs",
  "utils/isometric.ts",
  "utils/safeLocalStorage.ts",
  "vite.config.local.ts",
]);

const CRLF_EXEMPT_EXTENSIONS = new Set([".bat", ".cmd", ".ps1"]);

const IGNORED_PATH_PREFIXES = ["node_modules/", "dist/", "dist-local/"];
const IGNORED_EXACT_PATHS = new Set([
  "node_modules",
  "dist",
  "dist-local",
  "package-lock.json",
]);

const BULK_PATTERNS = new Set([".", "./", "*", "**"]);

export function isCrlfExemptPath(relPath) {
  const normalized = relPath.split(sep).join("/");
  if (CRLF_EXEMPT_FILES.has(normalized)) return true;
  return CRLF_EXEMPT_EXTENSIONS.has(extname(normalized).toLowerCase());
}

function isIgnoredPath(relPath) {
  if (IGNORED_EXACT_PATHS.has(relPath)) return true;
  return IGNORED_PATH_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function isFormattablePath(relPath) {
  if (relPath === "Dockerfile" || relPath.startsWith(".githooks/")) return true;
  const ext = extname(relPath).toLowerCase();
  return FORMAT_EXTENSIONS.has(ext) || CRLF_EXEMPT_EXTENSIONS.has(ext);
}

export function parseFormatArgs(argv) {
  const args = {
    staged: false,
    write: false,
    root: process.env.HARNESS_ROOT ?? HARNESS_HOME,
    files: null,
    help: false,
    error: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--staged") {
      args.staged = true;
    } else if (token === "--write") {
      args.write = true;
    } else if (token === "--root") {
      const next = argv[++i];
      if (!next) {
        args.error = "--root 뒤에 폴더 경로가 필요합니다.";
        return args;
      }
      args.root = resolve(next);
    } else if (token === "--files") {
      args.files = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        args.files.push(argv[++i]);
      }
      if (args.files.length === 0) {
        args.error = "--files 뒤에 최소 1개의 파일 경로가 필요합니다.";
        return args;
      }
    } else if (token === "-h" || token === "--help") {
      args.help = true;
    } else {
      args.error = `알 수 없는 인자입니다: ${token}`;
      return args;
    }
  }
  if (args.files !== null) {
    for (const raw of args.files) {
      if (BULK_PATTERNS.has(raw) || raw.includes("*")) {
        args.error = `저장소 전체·와일드카드 일괄 포맷은 금지되어 있습니다(입력: ${raw}). 변경된 파일만 검사하거나 개별 파일 경로를 지정하세요.`;
        return args;
      }
    }
  }
  return args;
}

function usage() {
  console.error(
    "사용법: node harness/bin/format-check.mjs [--staged] [--write] [--root <폴더>] [--files <파일>...]",
  );
  return 64;
}

function gitNullList(root, gitArgs) {
  const r = spawnSync("git", gitArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) {
    return {
      ok: false,
      stderr: (r.stderr ?? r.error?.message ?? "").trim(),
      files: [],
    };
  }
  const files = (r.stdout ?? "")
    .split("\0")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return { ok: true, stderr: "", files };
}

export function collectChangedFiles(root, { staged = false } = {}) {
  if (staged) {
    return gitNullList(root, [
      "diff",
      "--cached",
      "--name-only",
      "--diff-filter=ACMR",
      "-z",
    ]);
  }
  const hasHead =
    spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).status === 0;
  const tracked = hasHead
    ? gitNullList(root, [
        "diff",
        "--name-only",
        "--diff-filter=ACMR",
        "HEAD",
        "-z",
      ])
    : gitNullList(root, [
        "diff",
        "--cached",
        "--name-only",
        "--diff-filter=ACMR",
        "-z",
      ]);
  if (!tracked.ok) return tracked;
  const untracked = gitNullList(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (!untracked.ok) return untracked;
  const merged = [...new Set([...tracked.files, ...untracked.files])].sort();
  return { ok: true, stderr: "", files: merged };
}

function isStagedSymlink(root, relPath) {
  const r = spawnSync("git", ["ls-files", "--stage", "-z", "--", relPath], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.status !== 0) return false;
  return (r.stdout ?? "").startsWith("120000 ");
}

function readStagedBuffer(root, relPath) {
  const r = spawnSync("git", ["show", `:${relPath}`], {
    cwd: root,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0 || !Buffer.isBuffer(r.stdout)) return null;
  return r.stdout;
}

export function inspectTextFormat(relPath, content) {
  if (content.length === 0) return [];
  const issues = [];
  if (content.includes("\r")) {
    issues.push("CRLF(\\r\\n) 줄바꿈이 포함되어 있습니다 (LF만 허용)");
  }
  if (!content.endsWith("\n")) {
    issues.push("파일 말미 개행(\\n)이 없습니다");
  }
  const lines = content.split("\n");
  const tabLines = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (/^[ ]*\t/.test(lines[idx])) {
      tabLines.push(idx + 1);
      if (tabLines.length >= 5) break;
    }
  }
  if (tabLines.length > 0) {
    issues.push(
      `줄 앞 탭 들여쓰기(탭/공백 혼용)가 있습니다 (줄 ${tabLines.join(", ")})`,
    );
  }
  if (extname(relPath).toLowerCase() === ".json") {
    try {
      JSON.parse(content.replace(/^\uFEFF/, ""));
    } catch (err) {
      issues.push(`유효하지 않은 JSON 문법입니다 (${err?.message ?? err})`);
    }
  }
  return issues;
}

function detectIndentSpaces(text) {
  let twoCount = 0;
  let fourCount = 0;
  for (const line of text.split("\n")) {
    const match = /^( +)\S/.exec(line);
    if (!match) continue;
    const len = match[1].length;
    if (len % 2 === 0 && len % 4 !== 0) twoCount += 1;
    else if (len === 4) fourCount += 1;
  }
  return fourCount > twoCount && twoCount === 0 ? 4 : 2;
}

export function applyTextFormat(content) {
  if (content.length === 0) return content;
  const lf = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const indentUnit = " ".repeat(detectIndentSpaces(lf));
  const expanded = lf
    .split("\n")
    .map((line) =>
      line.replace(/^[ \t]+/, (leading) => leading.replace(/\t/g, indentUnit)),
    )
    .join("\n");
  return expanded.endsWith("\n") ? expanded : `${expanded}\n`;
}

export async function runFormatCheck(options) {
  const { root, staged = false, write = false, files = null } = options;
  let rawFiles = [];

  if (files !== null) {
    for (const raw of files) {
      const abs = isAbsolute(raw) ? raw : resolve(root, raw);
      const rel = relative(root, abs).split(sep).join("/");
      if (rel === "" || rel.startsWith("..")) {
        return {
          code: 64,
          checked: [],
          skippedCrlf: [],
          unformatted: [],
          formatted: [],
          details: {},
          message: `저장소 루트 밖이거나 폴더 전체는 지정할 수 없습니다: ${raw}`,
        };
      }
      if (existsSync(abs) && lstatSync(abs).isDirectory()) {
        return {
          code: 64,
          checked: [],
          skippedCrlf: [],
          unformatted: [],
          formatted: [],
          details: {},
          message: `폴더 단위 일괄 포맷은 금지되어 있습니다: ${raw}. 개별 파일만 지정하세요.`,
        };
      }
      rawFiles.push(rel);
    }
  } else {
    const collected = collectChangedFiles(root, { staged });
    if (!collected.ok) {
      return {
        code: 1,
        checked: [],
        skippedCrlf: [],
        unformatted: [],
        formatted: [],
        details: {},
        message: `git 변경 파일 목록을 읽지 못했습니다: ${collected.stderr}`,
      };
    }
    rawFiles = collected.files;
  }

  const checked = [];
  const skippedCrlf = [];
  const unformatted = [];
  const formatted = [];
  const details = {};

  for (const relPath of rawFiles) {
    if (isIgnoredPath(relPath)) continue;
    if (!isFormattablePath(relPath)) continue;
    if (isCrlfExemptPath(relPath)) {
      skippedCrlf.push(relPath);
      continue;
    }
    if (staged && isStagedSymlink(root, relPath)) continue;

    const absPath = join(root, relPath);
    if ((!staged || write) && !existsSync(absPath)) continue;
    if (existsSync(absPath)) {
      const st = lstatSync(absPath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
    }

    const buffer =
      staged && !write ? readStagedBuffer(root, relPath) : readFileSync(absPath);
    if (buffer === null || buffer.includes(0)) continue;

    const current = buffer.toString("utf8");
    checked.push(relPath);

    if (write) {
      const next = applyTextFormat(current);
      if (next !== current) {
        writeFileSync(absPath, next, "utf8");
        formatted.push(relPath);
      }
      const remaining = inspectTextFormat(relPath, next);
      if (remaining.length > 0) {
        unformatted.push(relPath);
        details[relPath] = remaining;
      }
    } else {
      const issues = inspectTextFormat(relPath, current);
      if (issues.length > 0) {
        unformatted.push(relPath);
        details[relPath] = issues;
      }
    }
  }

  return {
    code: unformatted.length === 0 ? 0 : 1,
    checked,
    skippedCrlf,
    unformatted,
    formatted,
    details,
    message: null,
  };
}

async function main(argv) {
  const args = parseFormatArgs(argv);
  if (args.help) {
    usage();
    return 0;
  }
  if (args.error !== null) {
    console.error(`[format-check] 오류: ${args.error}`);
    return usage();
  }

  const result = await runFormatCheck(args);
  if (result.message !== null) {
    console.error(`[format-check] 실패: ${result.message}`);
    return result.code;
  }

  if (args.write) {
    console.log(
      `[format-check] 대상 ${result.checked.length}개 중 ${result.formatted.length}개 파일 포맷 정리 완료 (CRLF 제외 ${result.skippedCrlf.length}개)`,
    );
    for (const f of result.formatted) console.log(`  포맷 적용: ${f}`);
    if (args.staged && result.formatted.length > 0) {
      const quoted = result.formatted.map((f) => JSON.stringify(f)).join(" ");
      console.log(
        `[format-check] 스테이징 반영이 필요합니다: git add ${quoted}`,
      );
    }
    if (result.unformatted.length > 0) {
      console.error(
        `[format-check] 자동 수정할 수 없는 항목이 ${result.unformatted.length}개 남았습니다:`,
      );
      for (const f of result.unformatted) {
        console.error(`  - ${f}: ${(result.details[f] ?? []).join("; ")}`);
      }
      return 1;
    }
    return 0;
  }

  if (result.unformatted.length > 0) {
    console.error(
      `[format-check] 실패: 포맷 규칙에 맞지 않는 변경 파일 ${result.unformatted.length}개 (검사 ${result.checked.length}개)`,
    );
    for (const f of result.unformatted) {
      console.error(`  - ${f}: ${(result.details[f] ?? []).join("; ")}`);
    }
    const quoted = result.unformatted.map((f) => JSON.stringify(f)).join(" ");
    if (args.staged) {
      console.error(
        "[format-check] 해결 방법: 변경 파일만 포맷 정리한 뒤 다시 스테이징하세요 (저장소 전체 포맷 금지):",
      );
      console.error(
        `  node harness/bin/format-check.mjs --write --files ${quoted} && git add ${quoted}`,
      );
    } else {
      console.error(
        "[format-check] 해결 방법: 변경 파일만 포맷 정리하세요 (저장소 전체 포맷 금지):",
      );
      console.error(
        `  node harness/bin/format-check.mjs --write --files ${quoted}`,
      );
    }
    return 1;
  }

  console.log(
    `[format-check] 통과: 변경 파일 포맷 이상 없음 (검사 ${result.checked.length}개, CRLF 제외 ${result.skippedCrlf.length}개)`,
  );
  return 0;
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`[format-check] 예외 발생: ${err?.message ?? err}`);
      process.exit(1);
    },
  );
}
