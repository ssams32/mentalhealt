import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CRLF_EXEMPT_FILES,
  isCrlfExemptPath,
  parseFormatArgs,
} from "../harness/bin/format-check.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const FORMAT_CHECK = join(REPO, "harness/bin/format-check.mjs");
const WORKTREE_SETUP = join(REPO, "harness/bin/worktree-setup.sh");
const REAL_NODE_MODULES = realpathSync(join(REPO, "node_modules"));

function runCmd(cmd, args, cwd, env = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return {
    code: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    out: `${r.stdout ?? ""}\n${r.stderr ?? ""}`,
  };
}

function initTempGitRepo(extraFiles = {}) {
  const root = mkdtempSync(join(tmpdir(), "mentalhealt-harness-test-"));
  const baseFiles = {
    ".gitignore": readFileSync(join(REPO, ".gitignore"), "utf8"),
    "package.json":
      JSON.stringify(
        {
          name: "mentalhealt-harness-temp",
          private: true,
          type: "module",
        },
        null,
        2,
      ) + "\n",
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          skipLibCheck: true,
          noEmit: true,
        },
        include: ["./**/*.ts", "./**/*.tsx"],
        exclude: ["node_modules", "dist"],
      },
      null,
      2,
    ) + "\n",
    "src/index.ts": 'export const appReady = true;\n',
    "tests/sample.test.js":
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("sample pass", () => { assert.equal(1 + 1, 2); });\n',
    ...extraFiles,
  };

  for (const [rel, content] of Object.entries(baseFiles)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }

  for (const copyRel of [
    "harness/bin/format-check.mjs",
    "harness/bin/worktree-setup.sh",
    ".githooks/pre-commit",
    ".githooks/pre-push",
  ]) {
    const dest = join(root, copyRel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(REPO, copyRel), dest);
    chmodSync(dest, 0o755);
  }

  symlinkSync(REAL_NODE_MODULES, join(root, "node_modules"));

  assert.equal(runCmd("git", ["init"], root).code, 0);
  assert.equal(
    runCmd("git", ["config", "user.name", "harness-test"], root).code,
    0,
  );
  assert.equal(
    runCmd("git", ["config", "user.email", "harness@example.com"], root).code,
    0,
  );
  assert.equal(
    runCmd(
      "git",
      [
        "add",
        ".gitignore",
        "package.json",
        "tsconfig.json",
        "src/index.ts",
        "tests/sample.test.js",
        "harness/bin/format-check.mjs",
        "harness/bin/worktree-setup.sh",
        ".githooks/pre-commit",
        ".githooks/pre-push",
      ],
      root,
    ).code,
    0,
  );
  for (const rel of Object.keys(extraFiles)) {
    assert.equal(runCmd("git", ["add", rel], root).code, 0);
  }
  assert.equal(
    runCmd(
      "git",
      ["-c", "core.hooksPath=/dev/null", "commit", "-m", "init"],
      root,
    ).code,
    0,
  );
  return root;
}

describe("harness/bin/format-check.mjs", () => {
  it("저장소 전체·와일드카드·폴더 일괄 포맷 인자를 거부한다", () => {
    assert.match(
      parseFormatArgs(["--files", "."]).error ?? "",
      /일괄 포맷은 금지/,
    );
    assert.match(
      parseFormatArgs(["--files", "**/*.ts"]).error ?? "",
      /일괄 포맷은 금지/,
    );

    const root = initTempGitRepo();
    try {
      const dirRes = runCmd(
        process.execPath,
        [FORMAT_CHECK, "--root", root, "--files", "src"],
        root,
      );
      assert.equal(dirRes.code, 64);
      assert.match(dirRes.out, /폴더 단위 일괄 포맷은 금지/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("기존 미정리 파일은 건드리지 않고 변경된 파일만 검사·정리하며 CRLF 제외 목록을 보존한다", () => {
    assert.equal(CRLF_EXEMPT_FILES.has("components/budget/BudgetPage.tsx"), true);
    assert.equal(CRLF_EXEMPT_FILES.has("Dockerfile"), true);
    assert.equal(isCrlfExemptPath("installer/windows/setup.ps1"), true);

    const legacyNoNewline = "export const legacy = {\n\tkeptAsIs: true\n};";
    const crlfBudget = "export const budget = 1;\r\n";
    const crlfDocker = "FROM node:20-alpine\r\nWORKDIR /app\r\n";

    const root = initTempGitRepo({
      "src/legacy.ts": legacyNoNewline,
      "components/budget/BudgetPage.tsx": crlfBudget,
      Dockerfile: crlfDocker,
    });

    try {
      const clean = runCmd(
        process.execPath,
        [FORMAT_CHECK, "--root", root],
        root,
      );
      assert.equal(clean.code, 0, clean.out);

      const updatedBudget = "export const budget = 2;\r\n";
      writeFileSync(
        join(root, "components/budget/BudgetPage.tsx"),
        updatedBudget,
      );
      writeFileSync(
        join(root, "Dockerfile"),
        "FROM node:20-alpine\r\nWORKDIR /srv\r\n",
      );
      const crlfPass = runCmd(
        process.execPath,
        [FORMAT_CHECK, "--root", root],
        root,
      );
      assert.equal(crlfPass.code, 0, crlfPass.out);

      writeFileSync(
        join(root, "src/changed.ts"),
        "export function run() {\r\n\treturn 1;\r\n}",
      );
      const bad = runCmd(
        process.execPath,
        [FORMAT_CHECK, "--root", root],
        root,
      );
      assert.equal(bad.code, 1, bad.out);
      assert.match(bad.out, /src\/changed\.ts/);
      assert.match(bad.out, /CRLF/);
      assert.match(bad.out, /말미 개행/);
      assert.match(bad.out, /탭 들여쓰기/);
      assert.match(bad.out, /format-check\.mjs --write --files/);

      const fix = runCmd(
        process.execPath,
        [FORMAT_CHECK, "--root", root, "--write"],
        root,
      );
      assert.equal(fix.code, 0, fix.out);
      assert.equal(
        readFileSync(join(root, "src/legacy.ts"), "utf8"),
        legacyNoNewline,
      );
      assert.equal(
        readFileSync(join(root, "components/budget/BudgetPage.tsx"), "utf8"),
        updatedBudget,
      );
      assert.equal(
        readFileSync(join(root, "src/changed.ts"), "utf8"),
        "export function run() {\n  return 1;\n}\n",
      );

      const afterFix = runCmd(
        process.execPath,
        [FORMAT_CHECK, "--root", root],
        root,
      );
      assert.equal(afterFix.code, 0, afterFix.out);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe(".githooks/pre-commit 및 .githooks/pre-push", () => {
  it("pre-commit은 node_modules 심링크·비밀 파일·포맷 위반을 차단하고 정상 변경은 통과시킨다", () => {
    const root = initTempGitRepo({
      "src/secretHelper.ts": 'export const secretHelperVersion = "v1";\n',
    });

    try {
      assert.equal(runCmd("git", ["add", "-f", "node_modules"], root).code, 0);
      const nmRes = runCmd("bash", [".githooks/pre-commit"], root);
      assert.notEqual(nmRes.code, 0, nmRes.out);
      assert.match(nmRes.out, /node_modules\(심링크 포함\)가 스테이징/);
      assert.match(nmRes.out, /해결 방법/);
      runCmd("git", ["reset", "HEAD", "--", "node_modules"], root);

      for (const secretPath of [
        ".env",
        ".env.local",
        "client-secret.json",
        "tls-cert.pem",
        "private.key",
      ]) {
        const abs = join(root, secretPath);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, "DUMMY=1\n");
        assert.equal(runCmd("git", ["add", "-f", secretPath], root).code, 0);
        const secRes = runCmd("bash", [".githooks/pre-commit"], root);
        assert.notEqual(secRes.code, 0, secRes.out);
        assert.match(secRes.out, /비밀 파일 패턴/);
        assert.match(secRes.out, /해결 방법/);
        runCmd("git", ["reset", "HEAD", "--", secretPath], root);
        rmSync(abs, { force: true });
      }

      writeFileSync(join(root, "src/badFormat.ts"), "export const x = 1;");
      assert.equal(runCmd("git", ["add", "src/badFormat.ts"], root).code, 0);
      const fmtRes = runCmd("bash", [".githooks/pre-commit"], root);
      assert.notEqual(fmtRes.code, 0, fmtRes.out);
      assert.match(fmtRes.out, /src\/badFormat\.ts/);
      runCmd("git", ["reset", "HEAD", "--", "src/badFormat.ts"], root);
      rmSync(join(root, "src/badFormat.ts"), { force: true });

      writeFileSync(join(root, "src/good.ts"), 'export const ok = "김○○";\n');
      writeFileSync(join(root, ".env.example"), "PORT=3000\n");
      writeFileSync(
        join(root, "src/secretHelper.ts"),
        'export const secretHelperVersion = "v2";\n',
      );
      writeFileSync(join(root, "Dockerfile"), "FROM node:20-alpine\r\n");
      assert.equal(
        runCmd(
          "git",
          [
            "add",
            "src/good.ts",
            ".env.example",
            "src/secretHelper.ts",
            "Dockerfile",
          ],
          root,
        ).code,
        0,
      );
      const passRes = runCmd("bash", [".githooks/pre-commit"], root);
      assert.equal(passRes.code, 0, passRes.out);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pre-push는 타입검사와 테스트가 모두 통과할 때만 허용하고 오류 시 차단한다", () => {
    const root = initTempGitRepo();
    try {
      const okPush = runCmd("bash", [".githooks/pre-push"], root);
      assert.equal(okPush.code, 0, okPush.out);

      writeFileSync(
        join(root, "src/typeBroken.ts"),
        'export const count: number = "not-a-number";\n',
      );
      const badType = runCmd("bash", [".githooks/pre-push"], root);
      assert.notEqual(badType.code, 0, badType.out);
      assert.match(badType.out, /\[pre-push\] 차단\(1\/2\)/);
      rmSync(join(root, "src/typeBroken.ts"), { force: true });

      writeFileSync(
        join(root, "tests/broken.test.js"),
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("fail", () => { assert.equal(1, 2); });\n',
      );
      const badTest = runCmd("bash", [".githooks/pre-push"], root);
      assert.notEqual(badTest.code, 0, badTest.out);
      assert.match(badTest.out, /\[pre-push\] 차단\(2\/2\)/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("harness/bin/worktree-setup.sh", () => {
  it("새 작업트리 세팅과 재실행(멱등성)·깨진 심링크 복구·실패 시 해결법 출력을 수행한다", () => {
    const root = initTempGitRepo();
    const wtGood = join(
      tmpdir(),
      `mentalhealt-wt-good-${process.pid}-${Date.now()}`,
    );
    const wtBadIgnore = join(
      tmpdir(),
      `mentalhealt-wt-bad-${process.pid}-${Date.now()}`,
    );

    try {
      const head = runCmd("git", ["rev-parse", "HEAD"], root).stdout.trim();

      const firstRun = runCmd(
        "bash",
        [
          WORKTREE_SETUP,
          "--repo",
          root,
          "-b",
          "feature-wt-idempotent",
          wtGood,
          head,
        ],
        root,
      );
      assert.equal(firstRun.code, 0, firstRun.out);
      assert.equal(existsSync(wtGood), true);
      assert.equal(
        lstatSync(join(wtGood, "node_modules")).isSymbolicLink(),
        true,
      );
      assert.equal(
        runCmd("git", ["status", "--porcelain"], wtGood).stdout.trim(),
        "",
      );

      const secondRun = runCmd(
        "bash",
        [
          WORKTREE_SETUP,
          "--repo",
          root,
          "-b",
          "feature-wt-idempotent",
          wtGood,
          head,
        ],
        root,
      );
      assert.equal(secondRun.code, 0, secondRun.out);
      assert.match(secondRun.out, /멱등 재점검/);

      rmSync(join(wtGood, "node_modules"), { force: true });
      symlinkSync("/nonexistent/broken/node_modules", join(wtGood, "node_modules"));
      const repairRun = runCmd(
        "bash",
        [join(wtGood, "harness/bin/worktree-setup.sh")],
        wtGood,
      );
      assert.equal(repairRun.code, 0, repairRun.out);
      assert.equal(
        realpathSync(join(wtGood, "node_modules")),
        REAL_NODE_MODULES,
      );

      const branchMismatch = runCmd(
        "bash",
        [WORKTREE_SETUP, "--repo", root, "-b", "other-branch", wtGood, head],
        root,
      );
      assert.notEqual(branchMismatch.code, 0, branchMismatch.out);
      assert.match(branchMismatch.out, /실패 원인/);
      assert.match(branchMismatch.out, /해결 방법/);

      writeFileSync(join(root, ".gitignore"), "node_modules/\n");
      assert.equal(runCmd("git", ["add", ".gitignore"], root).code, 0);
      assert.equal(
        runCmd(
          "git",
          ["-c", "core.hooksPath=/dev/null", "commit", "-m", "slash-gitignore"],
          root,
        ).code,
        0,
      );
      const slashHead = runCmd("git", ["rev-parse", "HEAD"], root).stdout.trim();
      const exposed = runCmd(
        "bash",
        [WORKTREE_SETUP, "--repo", root, wtBadIgnore, slashHead],
        root,
      );
      assert.notEqual(exposed.code, 0, exposed.out);
      assert.match(exposed.out, /node_modules 심링크가 git 상태에 노출/);
      assert.match(exposed.out, /해결 방법/);
    } finally {
      rmSync(wtGood, { recursive: true, force: true });
      rmSync(wtBadIgnore, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
