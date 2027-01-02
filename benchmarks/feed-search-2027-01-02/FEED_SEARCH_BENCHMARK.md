# Full-history feed search latency

Measured January 2, 2027, on the **existing local feed storage query**, not a deployed application or browser. The command palette requests at most five matching updates, including records older than its initial page. This receipt exercises that exact storage function with only generated feed entries.

## Results

Each table cell is **warm median / p95 in milliseconds**. The function reads from a persistent SQLite fixture and serializes the response to JSON; all actual returned objects were independently checked after timing.

| Query shape | 100 records | 1,000 records | 5,000 records | 10,000 records |
|---|---:|---:|---:|---:|
| Empty recent list (control) | 0.22 / 1.18 | 1.84 / 4.48 | 11.32 / 13.21 | 22.30 / 25.47 |
| Title substring | 0.34 / 1.02 | 2.72 / 4.89 | 13.66 / 16.11 | 27.04 / 29.92 |
| Body substring | 0.24 / 1.17 | 1.44 / 2.52 | 8.42 / 10.24 | 15.93 / 18.48 |
| One early historical match | 0.22 / 0.62 | 1.75 / 3.83 | 9.97 / 11.81 | 19.53 / 22.03 |
| Text tag match | 0.30 / 1.00 | 3.05 / 5.49 | 13.61 / 15.45 | 27.93 / 32.47 |
| Literal `%_!` match | 0.21 / 0.77 | 1.33 / 4.04 | 7.69 / 9.53 | 14.84 / 18.35 |
| Dense body match | 0.30 / 1.62 | 2.40 / 5.24 | 12.39 / 15.26 | 24.81 / 29.74 |
| No match | 0.19 / 0.54 | 1.53 / 4.00 | 8.26 / 10.15 | 17.15 / 21.71 |

Freshly reopened SQLite handle in the same process, **first query after module load/open/schema initialization** (warm OS cache, not cold-start):

| Query shape | 100 records | 1,000 records | 5,000 records | 10,000 records |
|---|---:|---:|---:|---:|
| Empty recent list (control) | 0.44 / 1.62 | 2.39 / 4.76 | 10.73 / 16.61 | 21.86 / 23.15 |
| Title substring | 0.58 / 1.21 | 2.97 / 4.11 | 12.38 / 24.30 | 26.02 / 28.63 |
| Body substring | 0.37 / 0.60 | 1.90 / 4.22 | 7.32 / 13.13 | 13.81 / 16.05 |
| One early historical match | 0.40 / 1.45 | 1.92 / 3.17 | 9.32 / 15.08 | 19.22 / 20.45 |
| Text tag match | 0.52 / 1.63 | 3.47 / 4.75 | 13.00 / 20.84 | 25.99 / 26.92 |
| Literal `%_!` match | 0.46 / 1.67 | 1.53 / 3.22 | 7.05 / 10.24 | 12.79 / 15.23 |
| Dense body match | 0.51 / 0.74 | 2.93 / 5.14 | 12.11 / 16.34 | 24.80 / 26.62 |
| No match | 0.28 / 2.45 | 1.75 / 4.47 | 7.99 / 9.11 | 15.32 / 17.24 |

| Fixture records | Mean body bytes | SQLite file bytes after final close |
|---:|---:|---:|
| 100 | 1036.8 | 163,840 |
| 1,000 | 1037.7 | 1,392,640 |
| 5,000 | 1038.5 | 6,868,992 |
| 10,000 | 1038.7 | 13,713,408 |

At 10,000 records, observed warm search medians were 14.84–27.93 ms and p95s 18.35–32.47 ms. Ordinary title and body searches were 27.04/29.92 ms and 15.93/18.48 ms, respectively; the single early historical query remained correct and took 19.53/22.03 ms. The recent-list control was 22.30/25.47 ms. Reopening and initialization are recorded separately in the raw data. First-query p95 is the maximum of 12 measurements and is not a stable tail-latency estimate.

The measured operation grows with archive size; these fixed fixtures have no search index change. A single-user viewer on this machine does not demonstrate a release-blocking latency defect through 10,000 approximately 1 KiB bodies. The command palette has a deliberate 150 ms nonempty-query debounce, which is outside these timings. Do not add the timings to it as a measured interaction duration: browser rendering, HTTP, other UI work, slow disks, longer archives and concurrent load remain unmeasured. Keep the existing schema and literal search semantics for now; if large real histories show a problem, profile that workload before considering a search/index migration.

## Method and scope

- Exact source revision `612171d7f20fe8dba5d265dadb3073c1be725a38`, `data/db.js` blob `ff651618b5fe291d8440255aa437ad434636ba31`, SHA-256 `c3bb419c2cbd2291060967f08336566499eec3c80a3a2c21b92bced741b4b700`. The prior January 1 benchmark measured fixed feed list and task-history reads, not full-history search.
- Node v24.24.0, SQLite 3.54.1, Linux 6.18.64 x64, Intel Xeon Platinum 8573C, 9 available logical CPUs; shared machine, CPU frequency and OS cache not controlled.
- Four fixture sizes × eight query shapes; each cell receives 8 discarded warmups, 40 measured warm queries and 12 measured first queries after reopening the isolated module and DB handle. Query order is counterbalanced by round. Total 256 warmups, 1,280 warm and 384 first queries; all 1,920 validated. No startup process timing. p50 is median; p95 nearest rank, computed from raw samples.
- The exact `getUpdates({search, limit:5})` call returns complete formatted records; `JSON.stringify` is timed, while parsing, assertions and the oracle are outside timing. Independently predict literal ASCII field membership, decoded text-tag membership, chronological descending order and ID tiebreak. Negative controls include wildcard lookalikes, malformed tag shape, a nonexistent term, and an older body-only record. The oracle checks the entire expected response, not just its count.
- All 16,100 fictional rows hash-verified logically unchanged before/after the measurements, no task or task-log records created. No actual workspace/config, daemon, MCP, browser/profile, HTTP listener, command execution, provider, network or published package involved. Module schema initialization is limited to temporary fixtures; physical database bytes are not asserted unchanged.
- See [raw samples and fixture checksums](measurements.json). The comparison is a descriptive scaling measurement, not a speedup, production SLA, installed package or native UI acceptance claim.

## Reproduce the same bounded measurement

With a reviewed local checkout and existing Node with built-in SQLite, pass only the exact measured `data/db.js` to the [standalone harness](bench-feed-search.cjs), with a fresh output path. The source Git blob is checked before import. The harness copies that one module, sets an isolated HOME and DB path, seeds its own temporary feed, and removes its temporary records after measurement. It refuses to overwrite the destination.

```sh
node bench-feed-search.cjs /path/to/reviewed/data/db.js /path/to/new-measurements.json
```
