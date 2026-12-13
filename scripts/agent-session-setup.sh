#!/usr/bin/env bash
set -uo pipefail

[[ "${CLAUDE_CODE_REMOTE:-}" == "true" ]] || exit 0

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR" || exit 0

warn() {
  echo "agent-session-setup: $*" >&2
}

if ! command -v just >/dev/null 2>&1; then
  if command -v uv >/dev/null 2>&1; then
    uv tool install rust-just >/dev/null 2>&1 || warn "could not install just; run: uv tool install rust-just"
    bin_dir="$(uv tool dir --bin 2>/dev/null || true)"
    if [[ -n "$bin_dir" ]]; then
      export PATH="$bin_dir:$PATH"
      if [[ -n "${CLAUDE_ENV_FILE:-}" ]]; then
        echo "export PATH=\"$bin_dir:\$PATH\"" >> "$CLAUDE_ENV_FILE"
      fi
    fi
  else
    warn "uv is not installed; cannot install just"
  fi
fi

if ! command -v just >/dev/null 2>&1; then
  exit 0
fi

if [[ -d .venv && -d frontend/node_modules ]]; then
  exit 0
fi

just setup >&2 || warn "just setup failed; rerun it manually"
exit 0
