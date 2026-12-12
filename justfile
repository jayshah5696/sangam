set dotenv-load

image := "sangam:dev"
container := "sangam"
port := "8000"

# Show the available project commands.
default:
    @just --list

# Install the locked Python and browser-client dependencies.
setup:
    uv sync --locked
    pnpm --dir frontend install --frozen-lockfile

# Refresh the frontend lockfile after reviewed dependency-policy changes.
update-frontend-lock:
    pnpm --dir frontend install --lockfile-only

# Refresh one Python dependency after reviewing its manifest constraint.
update-python-lock package:
    uv lock --upgrade-package "{{ package }}"

# Exercise the project API failure cases.
test-projects:
    uv run pytest tests/test_projects.py tests/test_projects_perf.py

# Drive projects against an isolated live server and inspect committed audit/data state.
verify-projects port="8872":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-projects-control.XXXXXX")"
    trap './scripts/control-sangam.sh cleanup; rm -rf "$TMPDIR"' EXIT
    ./scripts/control-sangam.sh launch "{{ port }}"
    ./scripts/control-sangam.sh doctor
    source "$TMPDIR/.sangam-active-verification"
    uv run python scripts/verify_projects.py

# Prove malformed input, CLI gateway errors, and backup retention on disposable services.
verify-input-failures port="8896":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-input-control.XXXXXX")"
    export SANGAM_BACKUP_RETENTION_COUNT=2
    unset SANGAM_TOKEN
    trap './scripts/control-sangam.sh cleanup; rm -rf "$TMPDIR"' EXIT
    ./scripts/control-sangam.sh launch "{{ port }}"
    ./scripts/control-sangam.sh doctor
    source "$TMPDIR/.sangam-active-verification"
    uv run python scripts/verify_input_failures.py

# Prove publication mini-app invocation against an isolated Sangam and fake provider.
verify-app-invocations port="8901":
    uv run python scripts/verify_app_invocations.py --port "{{ port }}"

# Run focused backend behavior regressions.
verify-assignments:
    uv run python scripts/verify_assignments.py

test-backend-focused args="":
    uv run pytest {{ args }}

# Review and accept an intentional API contract change.
update-openapi reason:
    just update-openapi-baseline {{ quote(reason) }}

# Serve disposable browser fixtures for interactive investigation.
serve-e2e port="8873":
    SANGAM_E2E_PORT="{{ port }}" bash frontend/scripts/run-e2e-server.sh

# Operate the browser against a running isolated fixture instance.
browser args="":
    agent-browser --session sangam-staging {{ args }}

# Install missing WebKit libraries without changing the host system.
setup-webkit-local:
    #!/usr/bin/env bash
    set -Eeuo pipefail
    root="{{ justfile_directory() }}/.venv/webkit-libs"
    mkdir -p "$root"
    cd "$root"
    for package in \
      main/libx/libxml2/libxml2_2.9.14+dfsg-1.3ubuntu3.10_amd64.deb \
      universe/f/flite/libflite1_2.2-6build3_amd64.deb \
      main/i/icu/libicu74_74.2-1ubuntu3.1_amd64.deb; do
        archive="${package##*/}"
        curl --fail --location --silent --show-error "https://archive.ubuntu.com/ubuntu/pool/$package" --output "$archive"
        ar p "$archive" data.tar.zst | tar --zstd --extract --file - --directory "$root"
    done

# Run browser tests with the optional isolated WebKit compatibility libraries.
test-e2e-webkit-local args="":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    root="{{ justfile_directory() }}/.venv/webkit-libs/usr/lib/x86_64-linux-gnu"
    export LD_PRELOAD=""
    for library in "$root"/*.so.[0-9]*; do LD_PRELOAD="$LD_PRELOAD:$library"; done
    just test-e2e '{{ args }}'

# Run the Python lint, format, type, API-contract, and test gates. Tests run in parallel.
test-python:
    just lint-python
    just test-python-standards
    uv run ruff format --check .
    just typecheck
    uv run python scripts/verify_openapi_contract.py
    uv run pytest -n auto

# Run the complete fast local verification suite.
test: test-python test-frontend

# Build the main frontend, local MCP host, and self-contained MCP App resource.
build-frontend:
    pnpm --dir frontend run build

# Drive the MCP slice against an isolated real HTTP server and its canonical database.
verify-mcp port="8897":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-mcp-proof.XXXXXX")"
    export SANGAM_MCP_ENABLED=true
    unset SANGAM_TOKEN
    trap './scripts/control-sangam.sh cleanup; rm -rf -- "$TMPDIR"' EXIT
    just verify-control launch "{{ port }}"
    just verify-control doctor
    source "$TMPDIR/.sangam-active-verification"
    uv run python scripts/verify_mcp.py

# Prove assistant requests through MCP and real configured inference on an isolated server.
verify-mcp-assistant port="8899":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-assistant-proof.XXXXXX")"
    export SANGAM_MCP_ENABLED=true
    unset SANGAM_TOKEN
    trap './scripts/control-sangam.sh cleanup; rm -rf -- "$TMPDIR"' EXIT
    just verify-control launch "{{ port }}"
    just verify-control doctor
    source "$TMPDIR/.sangam-active-verification"
    uv run python scripts/verify_mcp_assistant.py

# Leave a disposable, seeded local MCP walkthrough running until Ctrl+C.
mcp-demo port="8873" inference="false": build-frontend
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-mcp-demo.XXXXXX")"
    export SANGAM_MCP_ENABLED=true
    unset SANGAM_TOKEN
    trap './scripts/control-sangam.sh cleanup; rm -rf -- "$TMPDIR"' EXIT
    just verify-control launch "{{ port }}"
    just verify-control doctor
    source "$TMPDIR/.sangam-active-verification"
    uv run python scripts/mcp_demo.py --inference="{{ inference }}"
    while kill -0 "$SANGAM_VERIFY_PID" 2>/dev/null; do sleep 1; done

# Verify settings inventories, version propagation, and dependency audits. Needs a built frontend.
check-distribution:
    uv run python scripts/verify-release-config.py
    uv run python scripts/verify-version.py --frontend-dist
    ./scripts/audit-dependencies.sh

# Run source, documentation, version, configuration, and distribution gates.
check: test test-docs validate-compose check-distribution
    ./scripts/smoke-package.sh

# Run only the Python service and API tests.
test-backend args="":
    uv run pytest {{ args }}

# Format selected Python files while independent changes are in progress.
format-python args=".":
    uv run ruff format {{ args }}

# Check selected Python files.
lint-python args=".":
    uv run ruff check {{ args }}
    just python-standards

# Check Google-derived expression rules that Ruff does not implement.
python-standards:
    uv run python scripts/check_python_standards.py

# Exercise accepted and rejected syntax for the project Python lint rules.
test-python-standards:
    uv run pytest tests/test_python_standards.py

# Explain OpenAPI changes against the reviewed contract.
verify-openapi:
    uv run python scripts/verify_openapi_contract.py

# Record an intentional contract update and its review rationale.
update-openapi-baseline reason:
    uv run python scripts/verify_openapi_contract.py --update-baseline --reason {{ quote(reason) }}

# Regenerate the frontend Zod schemas and types from the reviewed OpenAPI baseline.
generate-api-schemas:
    pnpm --dir frontend run generate:api

# Run the security consolidation failure cases against real temporary storage.
test-security:
    uv run pytest tests/test_security_contracts.py

# Print the API contract digest for a reviewed fingerprint update.
generate-api:
    uv run python scripts/verify_openapi_contract.py --print

# Run reproducible concurrency, backpressure saturation, and audit integrity benchmark.
benchmark-concurrency workers="20" ops="15":
    uv run python scripts/benchmark_concurrency.py --workers "{{ workers }}" --ops-per-worker "{{ ops }}" 

# Measure cold startup against a repair backlog or an optional baseline checkout.
benchmark-search-startup count="250" baseline_source="":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    args=(--count "{{ count }}")
    if [[ -n "{{ baseline_source }}" ]]; then args+=(--baseline-source "{{ baseline_source }}"); fi
    uv run python scripts/benchmark_search_startup.py "${args[@]}"

# Type-check the entire Python application.
typecheck:
    uv run mypy src/sangam

# Check browser client formatting, build, lint, and unit tests.
test-frontend:
    pnpm --dir frontend run format:check
    pnpm --dir frontend run build
    pnpm --dir frontend run lint
    pnpm --dir frontend run test

# Run the focused frontend regressions for workspace, review, and API behavior.
test-frontend-focused:
    pnpm --dir frontend exec vitest run src/api.test.ts src/documentWorkspaceState.test.ts src/review.test.tsx src/workspaceHome.test.ts

# Report the initial Vite entry graph and lazy chunks without a visualization dependency.
bundle-report:
    pnpm --dir frontend run build
    pnpm --dir frontend run bundle:report

# Run the review-mode chat agent eval suite (requires SANGAM_OPENROUTER_API_KEY).
eval-chat model="openai/gpt-5.6-luna" reasoning="medium" output="test-results/chat-evals-review.json":
    mkdir -p test-results
    uv run python scripts/run_chat_evals.py --model "{{ model }}" --reasoning-effort "{{ reasoning }}" --autonomy-mode review --output "{{ output }}"

# Run the same live evals under bounded private-workspace YOLO policy.
eval-chat-yolo model="openai/gpt-5.6-luna" reasoning="medium" output="test-results/chat-evals-yolo.json":
    mkdir -p test-results
    uv run python scripts/run_chat_evals.py --model "{{ model }}" --reasoning-effort "{{ reasoning }}" --autonomy-mode workspace --output "{{ output }}"

# Run the web research eval family five times per case (requires SANGAM_OPENROUTER_API_KEY).
eval-chat-web model="openai/gpt-5.6-luna" reasoning="medium" output="test-results/chat-evals-web.json" judge_model="openai/gpt-5.6-sol":
    mkdir -p test-results
    uv run python scripts/run_chat_evals.py --kind web --trials 5 --model "{{ model }}" --judge-model "{{ judge_model }}" --reasoning-effort "{{ reasoning }}" --autonomy-mode review --output "{{ output }}"

# Run a bounded live evaluation with optional source-support grading.
eval-chat-focused args="":
    mkdir -p test-results
    uv run python scripts/run_chat_evals.py {{ args }}

# Check the source judge against draft reference labels before interpreting its scores.
eval-chat-source-judge model="openai/gpt-5.6-sol" output="test-results/chat-source-judge.json":
    mkdir -p test-results
    uv run python scripts/run_chat_evals.py --judge-model "{{ model }}" --judge-cases scripts/evals/source_judge_cases.json --output "{{ output }}"

# Compare the pre-PR citation check and source-support grader on identical frozen answers.
verify-chat-source-support baseline="c67ed3d" model="openai/gpt-5.6-sol" output="test-results/chat-source-before-after.json":
    mkdir -p test-results
    uv run python scripts/run_chat_evals.py --judge-model "{{ model }}" --judge-cases scripts/evals/source_judge_cases.json --baseline-ref "{{ baseline }}" --output "{{ output }}"

# Verify deterministic approval, permission, cancellation, replay, and plan policy.
eval-chat-policy:
    uv run pytest tests/test_chat_capability_lifecycle.py tests/test_organization_plans.py tests/test_chat_eval_runner.py tests/test_chat_web_research.py

# Run the chat eval suite against another checkout's code for before/after comparison.
eval-chat-against source model="openai/gpt-5.6-luna" reasoning="medium" output="test-results/chat-evals-baseline.json":
    mkdir -p test-results
    cd "{{ source }}" && uv run python "{{ justfile_directory() }}/scripts/run_chat_evals.py" --model "{{ model }}" --reasoning-effort "{{ reasoning }}" --autonomy-mode review --output "{{ output }}"

# Run frontend unit tests, optionally passing Vitest filters or flags.
test-frontend-unit args="":
    pnpm --dir frontend exec vitest run {{ args }}

# Exercise browser interactions, optionally passing Playwright projects or filters.
test-e2e args="":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    if [[ -z "${SANGAM_E2E_PORT:-}" ]]; then
      SANGAM_E2E_PORT="$(uv run python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
      export SANGAM_E2E_PORT
    fi
    pnpm --dir frontend run test:e2e {{ args }}

# Install browser engines and host libraries. Pass an empty deps argument for downloads only.
install-browsers browsers="chromium webkit" deps="--with-deps":
    pnpm --dir frontend exec playwright install {{ deps }} {{ browsers }}

# Run empirical verification, performance benchmark, and chat agent evals across isolated Sangam services.
verify-behavior port="8765" count="25" eval_limit="3":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    trap './scripts/control-sangam.sh cleanup >/dev/null 2>&1 || true' EXIT
    ./scripts/control-sangam.sh launch "{{ port }}"
    ./scripts/control-sangam.sh doctor
    if [[ "${SANGAM_VERIFY_CONTINUITY:-}" == "1" ]]; then
        source "${TMPDIR:-/tmp}/.sangam-active-verification"
        uv run python scripts/verify_chat_continuity.py
    fi
    ./scripts/control-sangam.sh seed
    if [[ "${SANGAM_VERIFY_SECURITY:-}" == "1" ]]; then
        source "${TMPDIR:-/tmp}/.sangam-active-verification"
        uv run python scripts/verify_security_api.py
    fi
    ./scripts/control-sangam.sh benchmark "{{ count }}"
    ./scripts/control-sangam.sh eval "openai/gpt-5.6-luna" "{{ eval_limit }}"

# Prove task compaction, steering, corrections and history against a live provider.
verify-continuity port="8894":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-continuity-control.XXXXXX")"
    export SANGAM_VERIFY_CONTINUITY=1
    export SANGAM_CHAT_MAX_CONTEXT_MESSAGES=2
    trap 'rmdir "$TMPDIR" 2>/dev/null || true' EXIT
    just verify-behavior "{{ port }}" 25 3

# Run the canonical behavior harness with private control state and live security proof.
verify-security port="8893":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-security-control.XXXXXX")"
    export SANGAM_VERIFY_SECURITY=1
    trap 'rmdir "$TMPDIR" 2>/dev/null || true' EXIT
    just verify-behavior "{{ port }}" 25 3

# Prove the verification harness rejects an invalid benchmark count, mismatched document, and streaming error events.
verify-negative port="8995":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    trap './scripts/control-sangam.sh cleanup >/dev/null 2>&1 || true' EXIT
    ./scripts/control-sangam.sh launch "{{ port }}"
    # shellcheck disable=SC1090
    source "${TMPDIR:-/tmp}/.sangam-active-verification"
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
    if [[ $invalid_result -eq 0 ]] || ! rg -q "positive integer" "$invalid_report"; then
      echo "Negative verification proof failed; expected the positive-count guard." >&2
      cat "$invalid_report" >&2
      exit 1
    fi
    if [[ $mismatch_result -eq 0 ]] || ! rg -q "did not return the expected benchmark document" "$mismatch_report"; then
      echo "Negative verification proof failed; expected exact document identity validation." >&2
      cat "$mismatch_report" >&2
      exit 1
    fi
    if [[ $stream_error_result -eq 0 ]] || ! rg -q "streaming encountered error event|streaming stream ended without a completed assistant response" "$stream_error_report"; then
      echo "Negative verification proof failed; expected rejection of SSE error event and missing assistant response." >&2
      cat "$stream_error_report" >&2
      exit 1
    fi
    echo "Negative verification proof passed: invalid count, wrong document identity, and SSE stream errors rejected."
    echo "  Evidence saved to: $invalid_report, $mismatch_report, and $stream_error_report"

# Drive the isolated verification harness without bypassing the canonical interface.
[positional-arguments]
verify-control +args:
    ./scripts/control-sangam.sh "$@"

# Run a read-only doctor health and integrity check on the active verification instance.
verify-doctor:
    ./scripts/control-sangam.sh doctor

# Prove chat saturation, bounded revision pages, and concurrent PDF work over HTTP.
verify-api-reliability port="8896":
    #!/usr/bin/env bash
    set -Eeuo pipefail
    export TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/sangam-api-control.XXXXXX")"
    export SANGAM_CHAT_MAX_CONCURRENT_RUNS=1
    export SANGAM_CHAT_MAX_WAITING_RUNS=1
    export SANGAM_CHAT_QUEUE_WAIT_TIMEOUT_SECONDS=0.5
    export SANGAM_CHAT_MAX_REQUEST_BYTES=16384
    trap './scripts/control-sangam.sh cleanup; rm -rf "$TMPDIR"' EXIT
    ./scripts/control-sangam.sh launch "{{ port }}"
    ./scripts/control-sangam.sh doctor
    source "$TMPDIR/.sangam-active-verification"
    uv run python scripts/verify_api_reliability.py

# Seed rich multi-modal test data into the active verification instance.
verify-seed:
    ./scripts/control-sangam.sh seed

# Restore a verified backup into empty storage and verify a fresh boot.
verify-restore-drill:
    uv run python scripts/restore-drill.py

# Run chat agent capability policy and empirical eval verification saving evidence to artifacts.
verify-eval model="openai/gpt-5.6-luna" limit="":
    ./scripts/control-sangam.sh eval "{{ model }}" "{{ limit }}" 

# Update verified Playwright screenshot baselines.
update-screenshots:
    pnpm --dir frontend run update:screenshots

# Run oxlint with anti-slop rules to reject low-evidence TypeScript and JavaScript patterns.
anti-slop:
    pnpm --dir frontend run anti-slop

# Check Python and frontend code style, anti-slop rules, and linting.
lint:
    just lint-python
    just lint-frontend

# Check frontend lint rules, including type-aware correctness checks.
lint-frontend:
    pnpm --dir frontend run lint

# Validate development and production Compose configurations.
validate-compose:
    ./scripts/validate-compose.sh

# Format Python sources and tests.
format:
    uv run ruff format .
    pnpm --dir frontend run format

# Verify documentation links, repo references, Markdown style, and Mermaid fences.
test-docs:
    #!/usr/bin/env bash
    set -Eeuo pipefail
    uv run python scripts/verify-docs.py
    node frontend/scripts/verify-mermaid.mjs
    targets=()
    for f in README.md SECURITY.md AGENTS.md DESIGN.md PRODUCT.md; do
      if [[ -f "$f" ]]; then targets+=("../$f"); fi
    done
    if [[ -d docs ]] && find docs -name '*.md' -print -quit | grep -q .; then
      targets+=("../docs/**/*.md")
    fi
    if [[ ${#targets[@]} -gt 0 ]]; then
      pnpm --dir frontend exec markdownlint-cli2 "${targets[@]}"
    fi

# Serve the API and frontend development server with live reload.
serve backend_port="8000" frontend_port="5173":
    #!/usr/bin/env bash
    set -Eeuo pipefail

    export SANGAM_DEV_BACKEND_URL="http://127.0.0.1:{{ backend_port }}"
    uv run uvicorn sangam.main:app --reload --port "{{ backend_port }}" &
    backend_pid=$!

    cleanup() {
      kill "$backend_pid" 2>/dev/null || true
      wait "$backend_pid" 2>/dev/null || true
    }
    trap cleanup EXIT INT TERM

    pnpm --dir frontend run dev -- --host 127.0.0.1 --port "{{ frontend_port }}" --strictPort

# Build the production Docker image.
docker-build:
    docker build --tag "{{ image }}" .

# Build and serve the production container with persistent local data.
docker-serve: docker-build
    docker run --rm --init --name "{{ container }}" \
      --publish "127.0.0.1:{{ port }}:8000" \
      --volume "{{ justfile_directory() }}/data/database:/data/database" \
      --volume "{{ justfile_directory() }}/data/workspace:/data/workspace" \
      --volume "{{ justfile_directory() }}/data/backups:/data/backups" \
      "{{ image }}"

# Build and exercise the production image with persistent state and restart recovery.
docker-smoke:
    ./scripts/docker-smoke.sh

# Block until the required CI checks are green for one commit. Used by the tag workflow.
release-wait-for-ci repository sha:
    uv run --frozen --no-dev python scripts/wait_for_ci.py --repository "{{ repository }}" --sha "{{ sha }}"

# Check release-only invariants for a tag and build the wheel, sdist, and checksums.
release-artifacts tag:
    uv run python scripts/verify-release-config.py
    pnpm --dir frontend run build
    uv run python scripts/verify-version.py --expected "{{ tag }}" --frontend-dist
    ./scripts/audit-dependencies.sh
    ./scripts/smoke-package.sh
    rm -rf dist
    uv build
    cd dist && sha256sum sangam-* > SHA256SUMS

# Run the release checklist's automatable gates for a SemVer version.
release-check version:
    ./scripts/release-preflight.sh "{{ version }}"
