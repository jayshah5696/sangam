#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 PORT COMMAND [ARGS...]" >&2
  exit 2
fi

port="$1"
shift

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-isolated.XXXXXX")"
export TMPDIR
cleanup() {
  ./scripts/control-sangam.sh cleanup || true
  rm -rf -- "$TMPDIR"
}
trap cleanup EXIT

./scripts/control-sangam.sh launch "$port"
./scripts/control-sangam.sh doctor
# shellcheck disable=SC1091
source "$TMPDIR/.sangam-active-verification"
"$@"
