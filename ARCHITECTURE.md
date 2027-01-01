# Daily Workspace: local viewer and saved data architecture

This diagram covers the actual read-oriented CLI and the foreground local viewer in the measured source. It distinguishes observed local data access from legacy execution paths that are outside this benchmark.

```mermaid
flowchart TD
    U["User at local terminal"] --> C["bin/daily.js"]
    C --> L["daily list / task list"]
    L --> D["data/db.js<br/>getUpdates / getTasks"]
    C --> V["daily serve"]
    V --> H["server/index.js<br/>foreground HTTP on loopback"]
    B["Local viewer / client"] --> H
    H --> R["Task status/history GET routes"]
    R --> G["getTasks / getTaskById / getTaskLogs"]
    D --> S["getDb + schema initialization<br/>Node SQLite, WAL"]
    G --> S
    S --> DB["SQLite file<br/>updates, tasks, task_logs"]
    H --> F["Feed routes and static viewer assets"]
    H -.-> X["Task mutation and execution denied in viewer"]
    C -.-> Z["Separate legacy task execution paths<br/>not part of measured viewer"]
```

| Boundary | Source |
|---|---|
| CLI | `package.json` maps `daily` to `bin/daily.js`. The `list` branch calls `getUpdates` and prints a feed list; `task list` calls `getTasks` and prints task metadata. Neither branch starts the viewer or scheduler. |
| Foreground viewer | `daily serve` invokes `server/index.js:startServer`. It binds to loopback, checks local host/origin context, and does not start the scheduler. The viewer rejects task mutation requests; it exposes saved task history through a GET route. Loopback access is not user authentication or a production public-hosting boundary. |
| Data access | `data/db.js` uses Node's built-in `node:sqlite` and normally enables WAL. It opens the database specified by `DAILY_DB_PATH` or the user's local default. A first data-access call runs schema initialization; this source may seed example records when updates is empty. |
| Read-oriented commands | `getUpdates` filters/orders saved updates and parses tags/metadata; `getTasks` returns ordered task rows; `getTaskLogs` reads saved log rows for a selected task. The SQLite connection is not guaranteed physically read-only: schema checks and WAL configuration may write metadata. |
| Browser distinction | The foreground viewer serves browser assets and feed routes separately from the task-history GET route. The full browser, feed mutation behavior, and separate legacy execution/MCP paths are outside the measured local-read benchmark. |

The [benchmark](BENCHMARK.md) stages only the three reviewed source files shown above for its CLI/history path, explicitly specifies a disposable database and home, and populates fictional nonempty update rows before any command. This prevents legacy demo seeding and excludes scheduler, MCP, scripts and config sources entirely. It never runs a saved task or reaches another service.
