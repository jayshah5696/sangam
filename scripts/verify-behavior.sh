#!/usr/bin/env bash
set -Eeuo pipefail

count="${1:?benchmark count required}"
eval_limit="${2:?eval limit required}"

if [[ "${SANGAM_VERIFY_CONTINUITY:-}" == "1" ]]; then
  uv run python scripts/verify_chat_continuity.py
fi
./scripts/control-sangam.sh seed
if [[ "${SANGAM_VERIFY_SECURITY:-}" == "1" ]]; then
  uv run python scripts/verify_security_api.py
fi
./scripts/control-sangam.sh benchmark "$count"
./scripts/control-sangam.sh eval "openai/gpt-5.6-luna" "$eval_limit"
