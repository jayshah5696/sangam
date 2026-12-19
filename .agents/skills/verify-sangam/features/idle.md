# Idle server and readiness logs

Operators can probe readiness without exposing query secrets or keeping an idle server busy.

## Sub-features

- `probe` checks the response and the sanitized access line.
- `cpu` measures the server with zero listeners and one quiet listener.

## How to get to it (user POV)

Send `GET /api/v1/readiness` and inspect the Uvicorn log and process CPU.

## Driving it with just

Preconditions: Linux with readable process statistics under `/proc`.

- **Probe.** Run `just verify-idle`. In `idle.json`, require HTTP 200,
  `redacted` and `logging_ok`. The probe uses a synthetic token.
- **CPU.** In the same run, require both five-second samples below 2% of
  one core. Compare the server PID with the launcher's PID or its child.

## Gotchas

The kernel counts whole clock ticks. A zero sample means no ticks were
recorded in that window. The test uses a disposable database and excludes
scheduled backups and the 30-second fallback scan.
