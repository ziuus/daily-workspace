# Native local feed and saved-history benchmark

Measured **January 1, 2027** on actual local CLI processes and the repository's task-disabled foreground loopback viewer. All SQLite records, schedules and saved histories are fictional. No actual scheduled task, program command, provider, account, user record or external service was accessed.

## Observed process and request latency

| Measurement | Small p50 / p95 (ms) | Large p50 / p95 (ms) | Samples per fixture |
|---|---:|---:|---:|
| Feed list CLI (50 rows) | 71.70 / 98.40 | 95.64 / 116.84 | 20 |
| Task table CLI | 65.75 / 106.57 | 74.20 / 119.49 | 20 |
| Fresh viewer startup | 46.49 / 57.60 | 53.57 / 97.92 | 8 |
| First history GET (50 saved logs) | 7.99 / 11.54 | 15.33 / 29.42 | 8 |
| Fresh viewer start → first history response | 54.66 / 69.14 | 67.78 / 122.26 | 8 |
| Steady history GET (50 saved logs) | 0.81 / 1.36 | 3.15 / 5.28 | 30 |

| Fictional fixture | Feed updates | Tasks | Saved task logs | Initial SQLite file bytes | Feed stdout bytes | Task table stdout bytes | History JSON bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| Small | 1,000 | 20 | 2,400 | 733,184 | 6,676 | 2,481 | 11,612 |
| Large | 10,000 | 50 | 20,000 | 6,365,184 | 6,766 | 5,811 | 11,641 |

The CLI feed uses a fixed 50-entry limit; the task table emits every fixture task; the viewer returns 50 saved logs of one fictional task. History is the actual local JSON GET response, not a separate CLI export feature: the measured source has no history/export subcommand. The logical content of all three SQLite tables was hash-verified unchanged before and after each fixture's measurements; physical WAL/schema metadata was not asserted unchanged. All measured outputs were byte-stable within their fixture.

## Environment and method

- AMD EPYC 9V74 80-Core Processor, 9 logical CPUs visible to the process, Linux-6.18.64-x86_64-with-glibc2.41.
- Node v24.24.0 with built-in SQLite 3.54.1; Python 3.12.16 and fixture-builder SQLite 3.55.0. Shared development machine; scheduling/frequency/cache state was not controlled.
- Exact source commit `36dac634baef4d6e18d70c4cc7262ad698082d51`. Package metadata at this revision: `@ziuus/daily 1.2.9`. This run stages the three exact local source files (38,181 bytes of source), **not** an npm package install/build, browser bundle or complete distribution.
- For each fixture, three discarded CLI warmup launches per command and 20 timed fresh processes per command, alternating feed and task-table commands. Timing includes Node startup, SQLite open/schema initialization, query, printing and process exit.
- Eight newly created own viewer processes per fixture. Startup time ends at the viewer's actual task-disabled loopback readiness message; first history request is measured independently; combined time ends when its full JSON response has been read. The underlying page cache was not flushed.
- Five discarded GET warmups followed by 30 serial history requests on the final own viewer per fixture, opening a new local HTTP connection each time. These are not browser render measurements.
- Wall-clock `perf_counter_ns`; p50 is median, p95 is nearest rank. JSON validation is outside request timing. For the eight startup samples, p95 is the maximum and should not be overinterpreted.

The larger fixture took more time for feed and steady history reads in this run. This is descriptive, not a performance improvement or scaling guarantee. No production SLA, actual user workload, CPU/memory, cold OS cache, concurrent throughput or complete application readiness is claimed. See [raw samples, exact blobs and fixture/output checksums](benchmarks/results-2027-01-01.json) for all measurements.

## Reproduce from a reviewed local checkout

Use the exact source revision/blobs recorded below. The harness creates a temporary source slice, rather than installing the package or reading an actual workspace. It refuses changed source until reviewed. It does not include scheduler, MCP, scripts or actual config files. Requires Python 3 and a Node build with `node:sqlite` (measured Node 24; this harness was exercised on Linux).

```bash
python3 benchmarks/benchmark_local_reads.py \
  --repo /path/to/reviewed/daily-workspace \
  --output /path/to/new-daily-benchmark.json \
  --cli-runs 20 --viewer-runs 8 --steady-runs 30
```

Choose a fresh output path. Use `--node /path/to/node` if necessary and `--scratch /path/to/writable/temp-directory` to select local temporary storage. The only HTTP requests target the ephemeral port actually announced by the harness's own foreground viewer. No task execution or mutation endpoint is invoked.

| Staged source | Git blob |
|---|---|
| `bin/daily.js` | `a12531d4b7270b3a5c14e2ae51b0c313792cf299` |
| `data/db.js` | `90cefed9aa7046513c504f8f92f3ce6fd096213b` |
| `server/index.js` | `c638464738d518e85d6fe15e28a8f948dad4e0d6` |
