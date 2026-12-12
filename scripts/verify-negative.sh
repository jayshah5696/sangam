#!/usr/bin/env bash
set -Eeuo pipefail

invalid_report="$SANGAM_ARTIFACTS_DIR/negative-count.log"
mismatch_report="$SANGAM_ARTIFACTS_DIR/negative-document-match.log"
stream_error_report="$SANGAM_ARTIFACTS_DIR/negative-stream-error.log"
set +e
./scripts/control-sangam.sh benchmark 0 >"$invalid_report" 2>&1
invalid_result=$?
SANGAM_VERIFY_BENCHMARK_NEGATIVE=wrong-document \
  ./scripts/control-sangam.sh benchmark 3 >"$mismatch_report" 2>&1
mismatch_result=$?
SANGAM_VERIFY_BENCHMARK_NEGATIVE=stream-error \
  ./scripts/control-sangam.sh benchmark 3 >"$stream_error_report" 2>&1
stream_error_result=$?
set -e
if [[ $invalid_result -eq 0 ]] || ! grep -Eq "positive integer" "$invalid_report"; then
  echo "Negative verification proof failed; expected the positive-count guard." >&2
  cat "$invalid_report" >&2
  exit 1
fi
if [[ $mismatch_result -eq 0 ]] || ! grep -Eq "did not return the expected benchmark document" "$mismatch_report"; then
  echo "Negative verification proof failed; expected exact document identity validation." >&2
  cat "$mismatch_report" >&2
  exit 1
fi
if [[ $stream_error_result -eq 0 ]] || ! grep -Eq "streaming encountered error event|streaming stream ended without a completed assistant response" "$stream_error_report"; then
  echo "Negative verification proof failed; expected rejection of SSE error event and missing assistant response." >&2
  cat "$stream_error_report" >&2
  exit 1
fi
echo "Negative verification proof passed: invalid count, wrong document identity, and SSE stream errors rejected."
echo "  Evidence saved to: $invalid_report, $mismatch_report, and $stream_error_report"
