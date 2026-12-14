#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
사용법:
  bash harness/bin/worktree-setup.sh [옵션] [<작업트리_경로> [<기준_커밋> [새_브랜치명]]]

설명:
  - 인자 없이 실행하면 현재 저장소(또는 --repo 경로)의 node_modules 심링크, git hooks 경로, 타입검사 스모크를 멱등하게 점검·복구합니다.
  - <작업트리_경로>가 없으면 새 작업트리를 생성하고, 이미 같은 작업트리가 있으면 실패하지 않고 세팅을 재점검합니다(멱등).

옵션:
  -b, --branch <브랜치명>          새 작업트리 생성 시 체크아웃할 브랜치명
  --node-modules <symlink|copy>    node_modules 연결 방식 (기본값: symlink)
  --copy-node-modules              --node-modules copy 단축 옵션
  --symlink-node-modules           --node-modules symlink 단축 옵션
  --node-modules-src <경로>        연결할 원본 node_modules 디렉토리 직접 지정
  --repo <저장소_경로>             기준 git 저장소 경로 (기본값: 스크립트가 속한 저장소 루트)
  -h, --help                       도움말 출력
EOF
}

fail_with_fix() {
  local reason="$1"
  local fix="$2"
  echo "[worktree-setup] 실패 원인: ${reason}" >&2
  echo "[worktree-setup] 해결 방법: ${fix}" >&2
  exit 1
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO="$(cd "${SCRIPT_DIR}/../.." && pwd)"

SOURCE_REPO="${DEFAULT_REPO}"
BRANCH=""
NM_MODE="symlink"
NM_SRC_OVERRIDE=""
POSITIONAL=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    -b|--branch)
      [[ $# -ge 2 ]] || { usage; exit 64; }
      BRANCH="$2"
      shift 2
      ;;
    --node-modules)
      [[ $# -ge 2 ]] || { usage; exit 64; }
      NM_MODE="$2"
      shift 2
      ;;
    --copy-node-modules)
      NM_MODE="copy"
      shift
      ;;
    --symlink-node-modules)
      NM_MODE="symlink"
      shift
      ;;
    --node-modules-src)
      [[ $# -ge 2 ]] || { usage; exit 64; }
      NM_SRC_OVERRIDE="$2"
      shift 2
      ;;
    --repo)
      [[ $# -ge 2 ]] || { usage; exit 64; }
      SOURCE_REPO="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "[worktree-setup] 알 수 없는 옵션: $1" >&2
      usage
      exit 64
      ;;
    *)
      POSITIONAL+=("$1")
      shift
      ;;
  esac
done

if [[ ${#POSITIONAL[@]} -gt 3 ]]; then
  usage
  exit 64
fi

if [[ "${NM_MODE}" != "symlink" && "${NM_MODE}" != "copy" ]]; then
  echo "[worktree-setup] --node-modules 값은 symlink 또는 copy여야 합니다: ${NM_MODE}" >&2
  exit 64
fi

[[ -d "${SOURCE_REPO}" ]] || fail_with_fix \
  "기준 저장소 경로가 존재하지 않습니다: ${SOURCE_REPO}" \
  "--repo 옵션에 유효한 git 저장소 루트 경로를 지정하세요."

git -C "${SOURCE_REPO}" rev-parse --git-dir >/dev/null 2>&1 || fail_with_fix \
  "지정한 경로가 git 저장소가 아닙니다: ${SOURCE_REPO}" \
  "git 저장소 루트에서 실행하거나 '--repo <저장소_경로>'를 확인하세요."

TARGET_RAW="${SOURCE_REPO}"
BASE_REF="HEAD"
BASE_EXPLICIT=0

if [[ ${#POSITIONAL[@]} -ge 1 ]]; then
  TARGET_RAW="${POSITIONAL[0]}"
fi
if [[ ${#POSITIONAL[@]} -ge 2 ]]; then
  BASE_REF="${POSITIONAL[1]}"
  BASE_EXPLICIT=1
fi
if [[ ${#POSITIONAL[@]} -eq 3 ]]; then
  if [[ -n "${BRANCH}" ]]; then
    fail_with_fix \
      "브랜치명이 옵션(-b ${BRANCH})과 위치 인자(${POSITIONAL[2]})에 중복 지정되었습니다." \
      "'-b <브랜치명>' 또는 세 번째 위치 인자 중 하나만 지정하세요."
  fi
  BRANCH="${POSITIONAL[2]}"
fi

RESOLVED_COMMIT="$(git -C "${SOURCE_REPO}" rev-parse --verify "${BASE_REF}^{commit}" 2>/dev/null)" || fail_with_fix \
  "기준 커밋을 찾을 수 없습니다: ${BASE_REF}" \
  "'git -C \"${SOURCE_REPO}\" fetch origin' 또는 'git -C \"${SOURCE_REPO}\" log -n 5 --oneline'으로 커밋·브랜치 이름을 확인하세요."

resolve_source_node_modules() {
  if [[ -n "${NM_SRC_OVERRIDE}" ]]; then
    [[ -d "${NM_SRC_OVERRIDE}" ]] || fail_with_fix \
      "--node-modules-src 경로가 존재하지 않습니다: ${NM_SRC_OVERRIDE}" \
      "실제 node_modules 디렉토리 경로를 지정하거나 기준 저장소에서 'npm ci'를 실행하세요."
    (cd "${NM_SRC_OVERRIDE}" && pwd -P)
    return 0
  fi

  if [[ -d "${SOURCE_REPO}/node_modules" ]]; then
    (cd "${SOURCE_REPO}/node_modules" && pwd -P)
    return 0
  fi

  local wt_path=""
  while IFS= read -r line; do
    if [[ "${line}" == worktree\ * ]]; then
      wt_path="${line#worktree }"
      if [[ -d "${wt_path}/node_modules" && -x "${wt_path}/node_modules/.bin/tsc" ]]; then
        (cd "${wt_path}/node_modules" && pwd -P)
        return 0
      fi
    fi
  done < <(git -C "${SOURCE_REPO}" worktree list --porcelain 2>/dev/null || true)

  local common_git_dir
  common_git_dir="$(git -C "${SOURCE_REPO}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [[ -n "${common_git_dir}" && -d "$(dirname "${common_git_dir}")/node_modules" ]]; then
    (cd "$(dirname "${common_git_dir}")/node_modules" && pwd -P)
    return 0
  fi

  return 1
}

mkdir -p "$(dirname "${TARGET_RAW}")"
TARGET_DIR="$(cd "$(dirname "${TARGET_RAW}")" && pwd)/$(basename "${TARGET_RAW}")"

if [[ -e "${TARGET_DIR}" || -L "${TARGET_DIR}" ]]; then
  if [[ -L "${TARGET_DIR}" || ! -d "${TARGET_DIR}" ]]; then
    fail_with_fix \
      "대상 경로가 이미 존재하지만 디렉토리가 아닙니다: ${TARGET_DIR}" \
      "다른 작업트리 경로를 지정하거나 해당 파일/심링크를 확인 후 정리하세요."
  fi

  EXISTING_TOPLEVEL="$(git -C "${TARGET_DIR}" rev-parse --show-toplevel 2>/dev/null || true)"
  PHYSICAL_TARGET="$(cd "${TARGET_DIR}" && pwd -P)"
  PHYSICAL_TOPLEVEL=""
  if [[ -n "${EXISTING_TOPLEVEL}" && -d "${EXISTING_TOPLEVEL}" ]]; then
    PHYSICAL_TOPLEVEL="$(cd "${EXISTING_TOPLEVEL}" && pwd -P)"
  fi

  if [[ -z "${PHYSICAL_TOPLEVEL}" || "${PHYSICAL_TOPLEVEL}" != "${PHYSICAL_TARGET}" ]]; then
    fail_with_fix \
      "대상 디렉토리가 이미 존재하지만 독립된 git 작업트리 루트가 아닙니다: ${TARGET_DIR}" \
      "비어 있는 새 경로를 지정하거나 'git worktree list'로 기존 작업트리를 확인하세요."
  fi

  if [[ -n "${BRANCH}" ]]; then
    CURRENT_BRANCH="$(git -C "${TARGET_DIR}" symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
    if [[ "${CURRENT_BRANCH}" != "${BRANCH}" ]]; then
      fail_with_fix \
        "대상 작업트리(${TARGET_DIR})가 요청한 브랜치(${BRANCH})가 아닌 '${CURRENT_BRANCH:-detached HEAD}' 상태입니다." \
        "새 작업트리 경로를 지정하거나 'git -C \"${TARGET_DIR}\" status'로 현재 브랜치를 확인하세요."
    fi
  elif [[ ${BASE_EXPLICIT} -eq 1 ]]; then
    if ! git -C "${TARGET_DIR}" merge-base --is-ancestor "${RESOLVED_COMMIT}" HEAD 2>/dev/null; then
      fail_with_fix \
        "대상 작업트리(${TARGET_DIR})의 HEAD가 요청한 기준 커밋(${RESOLVED_COMMIT:0:8})을 포함하지 않습니다." \
        "새 작업트리 경로를 지정하거나 기준 커밋을 다시 확인하세요."
    fi
  fi

  echo "[worktree-setup] 1/4 기존 작업트리 확인 완료 (멱등 재점검): ${TARGET_DIR}"
else
  SRC_NODE_MODULES="$(resolve_source_node_modules || true)"
  [[ -n "${SRC_NODE_MODULES}" ]] || fail_with_fix \
    "연결할 원본 node_modules를 찾지 못했습니다(${SOURCE_REPO}/node_modules)." \
    "기준 저장소에서 'npm ci'를 먼저 실행하거나 '--node-modules-src <경로>'를 지정하세요."

  echo "[worktree-setup] 1/4 새 작업트리 생성: ${TARGET_DIR} (기준 ${RESOLVED_COMMIT:0:8}${BRANCH:+, 브랜치 ${BRANCH}})"
  if [[ -n "${BRANCH}" ]]; then
    if git -C "${SOURCE_REPO}" show-ref --verify --quiet "refs/heads/${BRANCH}"; then
      fail_with_fix \
        "브랜치가 이미 존재합니다: ${BRANCH}" \
        "다른 새 브랜치명을 지정하거나 'git worktree list'로 해당 브랜치가 체크아웃된 작업트리를 확인하세요."
    fi
    git -C "${SOURCE_REPO}" worktree add -b "${BRANCH}" "${TARGET_DIR}" "${RESOLVED_COMMIT}" || fail_with_fix \
      "git worktree add 실행에 실패했습니다 (경로: ${TARGET_DIR}, 브랜치: ${BRANCH})." \
      "'git -C \"${SOURCE_REPO}\" worktree prune' 및 경로 권한을 확인한 뒤 다시 실행하세요."
  else
    git -C "${SOURCE_REPO}" worktree add --detach "${TARGET_DIR}" "${RESOLVED_COMMIT}" || fail_with_fix \
      "git worktree add --detach 실행에 실패했습니다 (경로: ${TARGET_DIR})." \
      "'git -C \"${SOURCE_REPO}\" worktree prune' 및 경로 권한을 확인한 뒤 다시 실행하세요."
  fi
fi

TARGET_NM="${TARGET_DIR}/node_modules"
if [[ -L "${TARGET_NM}" && ! -d "${TARGET_NM}" ]]; then
  rm -f "${TARGET_NM}"
fi

if [[ -e "${TARGET_NM}" && ! -d "${TARGET_NM}" ]]; then
  fail_with_fix \
    "${TARGET_NM} 경로가 디렉토리나 심링크가 아닌 일반 파일입니다." \
    "'rm -f \"${TARGET_NM}\"'로 잘못된 파일을 지운 뒤 다시 실행하세요."
fi

if [[ ! -d "${TARGET_NM}" ]]; then
  SRC_NODE_MODULES="$(resolve_source_node_modules || true)"
  [[ -n "${SRC_NODE_MODULES}" ]] || fail_with_fix \
    "연결할 원본 node_modules를 찾지 못했습니다(${SOURCE_REPO}/node_modules)." \
    "기준 저장소에서 'npm ci'를 먼저 실행하거나 '--node-modules-src <경로>'를 지정하세요."

  echo "[worktree-setup] 2/4 node_modules 연결 (${NM_MODE}: ${SRC_NODE_MODULES})"
  if [[ "${NM_MODE}" == "symlink" ]]; then
    ln -s "${SRC_NODE_MODULES}" "${TARGET_NM}" || fail_with_fix \
      "node_modules 심링크 생성에 실패했습니다 (${TARGET_NM} -> ${SRC_NODE_MODULES})." \
      "대상 디렉토리 쓰기 권한을 확인하거나 '--copy-node-modules' 옵션을 사용하세요."
  else
    cp -a "${SRC_NODE_MODULES}" "${TARGET_NM}" || fail_with_fix \
      "node_modules 복사에 실패했습니다 (${SRC_NODE_MODULES} -> ${TARGET_NM})." \
      "디스크 여유 공간과 권한을 확인하세요."
  fi
else
  if [[ -n "${NM_SRC_OVERRIDE}" && -L "${TARGET_NM}" ]]; then
    DESIRED_SRC="$(resolve_source_node_modules)"
    CURRENT_SRC="$(cd "${TARGET_NM}" && pwd -P)"
    if [[ "${CURRENT_SRC}" != "${DESIRED_SRC}" ]]; then
      rm -f "${TARGET_NM}"
      ln -s "${DESIRED_SRC}" "${TARGET_NM}"
    fi
  fi
  echo "[worktree-setup] 2/4 기존 node_modules 확인 완료: ${TARGET_NM}"
fi

if [[ -L "${TARGET_NM}" ]]; then
  STATUS_OUT="$(git -C "${TARGET_DIR}" status --porcelain --untracked-files=normal)"
  if printf '%s\n' "${STATUS_OUT}" | grep -Eq '(^|[[:space:]])node_modules(/|$)'; then
    fail_with_fix \
      "node_modules 심링크가 git 상태에 노출됩니다 (${STATUS_OUT})." \
      "기준 커밋의 .gitignore가 'node_modules/'(디렉토리 전용)일 수 있습니다. .gitignore에 'node_modules'(끝 슬래시 없음)가 반영된 커밋을 기준으로 삼거나 '--copy-node-modules' 옵션을 사용하세요."
  fi
fi

[[ -x "${TARGET_NM}/.bin/tsc" ]] || fail_with_fix \
  "TypeScript 컴파일러(${TARGET_NM}/.bin/tsc)를 찾을 수 없습니다." \
  "원본 저장소에서 'npm ci'를 실행해 devDependencies를 설치하거나 최신 작업트리의 node_modules를 '--node-modules-src <경로>'로 지정하세요."

echo "[worktree-setup] 3/4 git config core.hooksPath .githooks 설정"
git -C "${TARGET_DIR}" config core.hooksPath .githooks || fail_with_fix \
  "git config core.hooksPath .githooks 설정에 실패했습니다." \
  "'git -C \"${TARGET_DIR}\" rev-parse --git-dir' 쓰기 권한을 확인하세요."

EFFECTIVE_HOOKS="$(git -C "${TARGET_DIR}" config --get core.hooksPath || true)"
if [[ "${EFFECTIVE_HOOKS}" != ".githooks" ]]; then
  echo "[worktree-setup] 참고: 현재 환경의 git 래퍼가 core.hooksPath를 덮어썼습니다(현재 적용값: ${EFFECTIVE_HOOKS:-없음}). 일반 git에서는 .githooks가 유지되며, 이 환경에서는 커밋 전 'bash .githooks/pre-commit' 또는 'git -c core.hooksPath=.githooks'를 사용하세요." >&2
fi

echo "[worktree-setup] 4/4 타입검사 스모크 실행 (tsc --noEmit -p tsconfig.json)"
[[ -f "${TARGET_DIR}/tsconfig.json" ]] || fail_with_fix \
  "작업트리에 tsconfig.json 파일이 없습니다: ${TARGET_DIR}/tsconfig.json" \
  "올바른 의뢰대장 브랜치·커밋에서 작업트리를 생성했는지 확인하세요."

if ! (cd "${TARGET_DIR}" && ./node_modules/.bin/tsc --noEmit -p tsconfig.json); then
  fail_with_fix \
    "타입검사 스모크(tsc --noEmit -p tsconfig.json)가 실패했습니다." \
    "위 컴파일 오류 또는 연결된 node_modules 버전 불일치를 해결한 뒤 'bash harness/bin/worktree-setup.sh \"${TARGET_DIR}\"'로 재확인하세요."
fi

echo "[worktree-setup] 완료: ${TARGET_DIR}"
