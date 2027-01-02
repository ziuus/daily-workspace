<div align="center">

# ⚡ Daily
### The Central Local Workspace Hub Connecting All Your AI Agents & Automation

*A developer-first, high-density workspace that acts as the single central bridge linking all your AI agents (OpenCode, Hermes, Claude, Cursor, Antigravity, Windsurf) into one unified intelligence feed, theme studio, and task hub.*

[![Registry version](https://img.shields.io/npm/v/@ziuus/daily.svg?color=10B981&style=for-the-badge)](https://www.npmjs.com/package/@ziuus/daily)
[![License: MIT](https://img.shields.io/badge/License-MIT-38BDF8.svg?style=for-the-badge)](LICENSE)
[![Legacy MCP](https://img.shields.io/badge/MCP-Legacy%20interface-A855F7.svg?style=for-the-badge)](mcp/index.js)
[![Node.js](https://img.shields.io/badge/Node.js-v22+-green.svg?style=for-the-badge)](https://nodejs.org)

</div>

> **Development source, not a new package release.** Read [release status](#release-status-published-history-and-current-source-differ) before installing or evaluating the viewer.

See the [full-history feed search benchmark](benchmarks/feed-search-2027-01-02/FEED_SEARCH_BENCHMARK.md) for measured local storage latency and limitations.

> Building this in the open — if it saves you time, a star helps others find it.
> Found a bug, or have an idea? [Open an issue](https://github.com/ziuus/daily-workspace/issues).
> New feed sources and automation ideas welcome.

---

## Dashboard

Use **All Feed** to read or add local updates. **Search** (Ctrl/⌘+K) reads the full saved feed by title, body, category or tag, even when an update is outside the visible page. It shows up to five newest matching entries; the sidebar's Filter feed control only filters the displayed page. Search text is literal (including percent signs and underscores). Open **Tasks** to
inspect saved task records and their past logs. Task execution and editing
are disabled in the browser, even for records saved with an active status.

---

## 🌟 Key Features

* **🔗 Multi-Agent Central Bridge**: Serves as the shared memory and central feed connecting OpenCode, Hermes, Antigravity, Cursor, Claude Desktop, Windsurf, and custom AI scripts into one dashboard.
* **📰 Curated Intelligence Feed**: Track shortlisted viral open-source repositories (velocity, star growth, repo links), trending AI tools & LLM releases, and high-signal tech news.
* **🎨 22-Theme Studio & Dynamic Workspace Engine**: 22 hand-curated color presets (11 Light / 11 Dark) that transform 100% of the workspace interface (headers, sidebars, badges, buttons, dots, and surfaces).
* **☀️/🌙 Paired Light & Dark Mode Toggling**: The Sun/Moon header button smoothly toggles between paired Light and Dark versions of your active theme family (e.g. *Rose Quartz* ↔ *Velvet Crimson Rose*).
* **Task history**: Inspect saved statuses, schedules and previous logs without running or changing tasks in the viewer.
* **Legacy MCP integration**: Stdio feed and task tools remain in the source. They are separate from the foreground viewer's no-task-execution boundary and are not covered by its validation.
* **✍️ Rich GFM Markdown Renderer**: Built-in renderer with code syntax highlighting, copy-to-clipboard buttons, formatted tables, task checklists, and GFM callout blocks (`[!NOTE]`, `[!TIP]`, `[!WARNING]`).
* **📦 Zero-Dependency SQLite Storage**: Powered by Node.js native `node:sqlite` for high-performance WAL-mode storage in `~/.daily/data/daily.db`.

---

## 🚀 Installation & Quick Start

### Release status: published history and current source differ

> **Do not use an unversioned npm install to obtain the viewer described below.** The latest verified GitHub release is [v1.2.9, published October 20, 2026](https://github.com/ziuus/daily-workspace/releases/tag/v1.2.9) (tag commit [`fc8e08a`](https://github.com/ziuus/daily-workspace/commit/fc8e08a8603ba18e55b655f61ea752ebc975a6e2)). Its [tagged documentation](https://github.com/ziuus/daily-workspace/blob/v1.2.9/README.md) describes the older background daemon, foreground scheduler and task-trigger interfaces. The development manifest on `main` still reports version `1.2.9`, but the source behavior has changed. Matching version strings do not establish matching source or runtime behavior.

The historical release is **not** covered by the current-source viewer's no-task-execution validation. The current npm registry dist-tag has not been independently verified, and no newer distribution has been verified. The instructions below describe reviewed current source only, not the package that an unpinned registry install would retrieve. A distinct-version distribution, clean package contents, fresh install and migration checks are still required before publishing a newer release.

Keep original workspace data and settings separate from evaluation. Use only a fresh temporary workspace with fictional data when checking current-source behavior. Do not import existing jobs or start a legacy daemon to test migration. Preserve an independent backup and verify version-specific behavior before any real-data upgrade; reinstalling the older package is not a verified safe rollback.

For the current source, new databases start empty. Add feed entries explicitly. Offline fictional-data tests preserve existing feed entries, saved tasks and logs (including previously seeded entries) and keep an empty feed empty on reopening. These tests do not establish a safe upgrade of a real workspace.

Feed reads return valid timestamps as ISO 8601 UTC (for example, `2026-12-26T05:00:00.000Z`) and order by actual instants, newest first, with descending entry ID for ties. The local data query accepts an inclusive ISO timestamp with `Z` or a numeric UTC offset for `since`. Existing stored timestamps are not rewritten; unparseable legacy timestamps remain in unfiltered reads and sort after valid timestamps.

### Starting the Workspace Dashboard (current source only)

The following lifecycle describes the reviewed development source. It is not a registry installation walkthrough; do not apply it to an unverified existing installation.

**Foreground local viewer:** the dashboard binds only to IPv4 loopback
(`http://127.0.0.1:3456`), rejects foreign Host/Origin/peer requests and does
not start any persisted commands or background scheduler. Feed reading and
local feed editing remain available; task records and logs are view-only
in the web portal, and HTTP task mutations/triggers return 403. The bundled
frontend does not display task execution or editing controls. The local
CLI/MCP command path remains a separate legacy
trusted-operator interface, not certified safe for autonomous task restore.
Do not import real jobs/data, expose the portal via proxy/tunnel, or use
unreviewed persisted commands. Loopback is not authentication from other
processes in your trust domain. For manual testing use a synthetic database, then stop the exact foreground process with Ctrl+C.

```bash
daily                 # Start foreground viewer
daily start           # Same foreground viewer
daily serve           # Same foreground viewer
daily status          # Loopback TCP reachability only, never process identity
# Stop with Ctrl+C in the exact terminal. Start again to restart.
```

**Lifecycle migration:** the old detached launcher and port-based process
termination are removed. `daily stop` and `daily restart` now refuse
with a nonzero exit status, never signal a PID or inspect the port owner.
The previous daemon's identity cannot be safely inferred from a responding
port; manually verify its ownership before stopping it. No browser is
opened automatically. Startup reports the URL only after successful bind,
and an occupied port fails without changing the existing listener. A
future background supervisor requires independently verified ownership. The old direct
`bin/daily` alias shares the foreground lifecycle; its former placeholder
watchdog/scan actions refuse rather than silently executing real scripts.
---

## Legacy MCP and task interfaces (outside the viewer boundary)

The source includes a separate local stdio MCP implementation and CLI task-management code. Those interfaces can register, modify or trigger persisted tasks, and have not been certified safe for autonomous task restoration. The viewer's disabled scheduler and disabled HTTP task mutation **do not** disable the legacy CLI/MCP execution paths. Runnable agent configuration snippets are intentionally omitted while a separately reviewed, versioned distribution and trusted-operator boundary are pending.

---

## 💻 Local viewer and feed CLI Commands (current source only)

These entries describe the current development source, not the historical v1.2.9 package. Feed editing commands write local feed data; they are distinct from the task interfaces described above.

| Command | Description |
| :--- | :--- |
| `daily` | Starts the foreground viewer at `http://127.0.0.1:3456`; no automatic browser. |
| `daily start` | Starts the foreground local viewer on port `3456`. |
| `daily stop` | Disabled; stop your exact foreground terminal with Ctrl+C. |
| `daily restart` | Disabled; stop your exact foreground terminal and start again. |
| `daily status` | Reports only local TCP reachability; process identity unverified. |
| `daily list` | Prints formatted intelligence feed entries to the terminal. |
| `daily list --category os_project` | Filters terminal output by category (`os_project`, `ai_tool`, `tech_news`, `custom`). |
| `daily list --tag ai` | Filters terminal output by exact, case-sensitive tag (literal text, not wildcard matching). Can be combined with `--category` and `--limit`. |
| `daily add [flags]` | Inserts a new markdown update entry directly from the CLI. |
| `daily serve` | Runs the loopback local dashboard in foreground; task execution disabled. |

---

## 🎨 22-Theme Studio Presets

Click the **Themes 🎨** button in the header bar to choose from 22 hand-crafted color combinations:

| Category | Presets |
| :--- | :--- |
| **Light Themes (11)** | *Cream & Emerald (Original)*, *Rose Quartz*, *Vercel Blue Slate*, *Warm Clay & Amber*, *Nordic Sage*, *Lavender Haze*, *Terracotta Gold*, *High Tech Cyan*, *Pure Monochrome*, *Sahara Dune*, *Pacific Sky*. |
| **Dark Themes (11)** | *Emerald Studio Dark (Original)*, *Velvet Crimson Rose*, *Linear Indigo Graphite*, *Obsidian Amber Luxe*, *Pine Needle Forest*, *Cosmic Neon Purple*, *Dracula Gothic Pink*, *Neo Tokyo Cyberpunk*, *Pure Monokai Code*, *Retro 80s Synthwave*, *Midnight Abyss Cyan*. |

---

## 🌐 REST API Specification

The local HTTP server on port `3456` exposes JSON REST endpoints:

* `GET /api/stats` — Workspace counts and whether the viewer enables task execution.
* `GET /api/updates` — Query feed updates (`?category=...&search=...&limit=...`).
* `POST /api/updates` — Add a new update entry.
* `PATCH /api/updates/:id/read` — Toggle read/unread status.
* `DELETE /api/updates/:id` — Delete an update entry.
* `GET /api/tasks` — List all registered tasks (`?status=...`).
* `GET /api/tasks/:id` — Fetch one saved task record.
* `GET /api/tasks/:id/logs` — Fetch historical logs for a task.
* All non-GET task requests (including add, edit, run and delete) are disabled in the local viewer (403).

---

## 📁 Storage & Data Isolation

All runtime database state, task logs, and configuration remain isolated in `~/.daily/`:

```
~/.daily/
├── data/
│   ├── daily.db               # SQLite WAL database (updates, tasks, execution logs)
│   └── config.json            # User & server configuration
├── web/
│   └── dist/                  # Built production Web Dashboard assets
├── mcp/
│   └── index.js               # Stdio MCP Server
├── server/
│   ├── index.js               # REST API & static file server
│   └── scheduler.js           # Autonomous background task scheduler
└── bin/
    └── daily.js               # Global CLI entrypoint
```

---

## 📄 License

[MIT](LICENSE) © [ziuus](https://github.com/ziuus)
