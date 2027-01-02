const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DB_PATH = process.env.DAILY_DB_PATH || path.join(process.env.HOME, '.daily', 'data', 'daily.db');

// Ensure parent folder exists
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

let dbInstance = null;

function getDb() {
  if (!dbInstance) {
    dbInstance = new DatabaseSync(DB_PATH);
    // Enable WAL mode for high concurrency
    try {
      dbInstance.exec('PRAGMA journal_mode = WAL;');
      dbInstance.exec('PRAGMA synchronous = NORMAL;');
    } catch (e) {
      // WAL might throw in some environments, ignore gracefully
    }
    initSchema(dbInstance);
  }
  return dbInstance;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT NOT NULL, -- os_project, ai_tool, tech_news, custom
      markdown_content TEXT NOT NULL,
      tags TEXT, -- JSON array string
      source_agent TEXT DEFAULT 'hermes',
      metadata TEXT, -- JSON object string
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      read_status INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      command_or_prompt TEXT NOT NULL,
      schedule TEXT NOT NULL,
      status TEXT DEFAULT 'active', -- active, paused, error, running
      agent_type TEXT DEFAULT 'system', -- hermes, opencode, claude, system, cli
      last_run_at DATETIME,
      next_run_at DATETIME,
      last_output TEXT
    );

    CREATE TABLE IF NOT EXISTS task_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      run_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL,
      output TEXT
    );
  `);

  // Column migration for agent_type
  try {
    db.exec("ALTER TABLE tasks ADD COLUMN agent_type TEXT DEFAULT 'system';");
  } catch (e) {
    // Column already exists
  }

  // A user's empty feed is valid. Do not synthesize updates, tasks or logs.
}

// Data Access API Functions

function getUpdates({ since, category, search, limit = 50, offset = 0, tag, read_status } = {}) {
  const db = getDb();
  let sql = "SELECT *, strftime('%Y-%m-%dT%H:%M:%fZ', created_at) AS created_at_utc FROM updates WHERE 1=1";
  const params = [];

  if (since) {
    // SQLite CURRENT_TIMESTAMP is UTC but stored with a space, not ISO's T.
    // Comparing raw strings loses same-day records and mishandles offsets.
    sql += ' AND julianday(created_at) >= julianday(?)';
    params.push(since);
  }
  if (category && category !== 'all') {
    sql += ' AND category = ?';
    params.push(category);
  }
  if (read_status !== undefined && read_status !== null) {
    sql += ' AND read_status = ?';
    params.push(Number(read_status));
  }
  if (search) {
    // A search term is ordinary text, not a SQL wildcard expression. Search
    // real tag strings rather than escaped JSON syntax or malformed values.
    sql += ` AND (title LIKE ? ESCAPE '!' OR markdown_content LIKE ? ESCAPE '!'
      OR category LIKE ? ESCAPE '!' OR EXISTS (
        SELECT 1 FROM json_each(
          CASE WHEN json_valid(tags) THEN
            CASE WHEN json_type(tags) = 'array' THEN tags ELSE '[]' END
          ELSE '[]' END
        ) AS search_tag
        WHERE search_tag.type = 'text' AND search_tag.value LIKE ? ESCAPE '!'
      ))`;
    const query = `%${String(search).replace(/[!%_]/g, char => '!' + char)}%`;
    params.push(query, query, query, query);
  }
  if (tag) {
    // Tags are a JSON array. Search complete text members, not serialized
    // substrings or LIKE patterns, and tolerate older malformed values.
    sql += ` AND EXISTS (
      SELECT 1 FROM json_each(
        CASE WHEN json_valid(tags) THEN
          CASE WHEN json_type(tags) = 'array' THEN tags ELSE '[]' END
        ELSE '[]' END
      ) AS tag_value
      WHERE tag_value.type = 'text' AND tag_value.value COLLATE BINARY = ?
    )`;
    params.push(String(tag));
  }

  // Stable ordering even when several updates land in one second.
  sql += ' ORDER BY julianday(created_at) DESC, id DESC LIMIT ? OFFSET ?';
  params.push(Number(limit), Number(offset));

  const stmt = db.prepare(sql);
  const rows = stmt.all(...params);
  return rows.map(formatUpdateRow);
}

function getUpdateById(id) {
  const db = getDb();
  const stmt = db.prepare("SELECT *, strftime('%Y-%m-%dT%H:%M:%fZ', created_at) AS created_at_utc FROM updates WHERE id = ?");
  const row = stmt.get(id);
  return row ? formatUpdateRow(row) : null;
}

function addUpdate({ title, category, markdown_content, tags = [], source_agent = 'hermes', metadata = {} }) {
  const db = getDb();
  const tagsJson = typeof tags === 'string' ? tags : JSON.stringify(tags || []);
  const metaJson = typeof metadata === 'string' ? metadata : JSON.stringify(metadata || {});

  const stmt = db.prepare(`
    INSERT INTO updates (title, category, markdown_content, tags, source_agent, metadata, created_at, read_status)
    VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 0)
  `);
  const res = stmt.run(title, category, markdown_content, tagsJson, source_agent, metaJson);
  return getUpdateById(res.lastInsertRowid);
}

function markUpdateRead(id, read_status = 1) {
  const db = getDb();
  const stmt = db.prepare('UPDATE updates SET read_status = ? WHERE id = ?');
  stmt.run(Number(read_status), id);
  return getUpdateById(id);
}

function deleteUpdate(id) {
  const db = getDb();
  const stmt = db.prepare('DELETE FROM updates WHERE id = ?');
  const res = stmt.run(id);
  return res.changes > 0;
}

function getTasks({ status } = {}) {
  const db = getDb();
  let sql = 'SELECT * FROM tasks';
  const params = [];
  if (status) {
    sql += ' WHERE status = ?';
    params.push(status);
  }
  sql += ' ORDER BY id ASC';
  const stmt = db.prepare(sql);
  return stmt.all(...params);
}

function getTaskById(id) {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM tasks WHERE id = ?');
  return stmt.get(id);
}

function addTask({ id, name, command_or_prompt, schedule, status = 'active', agent_type = 'system' }) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO tasks (id, name, command_or_prompt, schedule, status, agent_type, last_run_at, next_run_at, last_output)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'Task registered.')
  `);
  stmt.run(id, name, command_or_prompt, schedule, status, agent_type);
  return getTaskById(id);
}

function updateTask(id, fields = {}) {
  const db = getDb();
  const allowed = ['name', 'command_or_prompt', 'schedule', 'status', 'agent_type', 'last_run_at', 'next_run_at', 'last_output'];
  const sets = [];
  const params = [];

  for (const key of allowed) {
    if (fields[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }

  if (sets.length === 0) return getTaskById(id);

  params.push(id);
  const sql = `UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`;
  const stmt = db.prepare(sql);
  stmt.run(...params);
  return getTaskById(id);
}

function deleteTask(id) {
  const db = getDb();
  const stmt = db.prepare('DELETE FROM tasks WHERE id = ?');
  const res = stmt.run(id);
  return res.changes > 0;
}

function logTaskExecution(task_id, status, output) {
  const db = getDb();
  const stmt = db.prepare('INSERT INTO task_logs (task_id, status, output) VALUES (?, ?, ?)');
  stmt.run(task_id, status, output);
}

function getTaskLogs(task_id, limit = 20) {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM task_logs WHERE task_id = ? ORDER BY run_at DESC LIMIT ?');
  return stmt.all(task_id, Number(limit));
}

function getStats() {
  const db = getDb();
  const totalUpdates = db.prepare('SELECT COUNT(*) as count FROM updates').get().count;
  const unreadUpdates = db.prepare('SELECT COUNT(*) as count FROM updates WHERE read_status = 0').get().count;
  const osProjectsCount = db.prepare("SELECT COUNT(*) as count FROM updates WHERE category = 'os_project'").get().count;
  const aiToolsCount = db.prepare("SELECT COUNT(*) as count FROM updates WHERE category = 'ai_tool'").get().count;
  const techNewsCount = db.prepare("SELECT COUNT(*) as count FROM updates WHERE category = 'tech_news'").get().count;

  const totalTasks = db.prepare('SELECT COUNT(*) as count FROM tasks').get().count;
  const activeTasks = db.prepare("SELECT COUNT(*) as count FROM tasks WHERE status = 'active'").get().count;
  const pausedTasks = db.prepare("SELECT COUNT(*) as count FROM tasks WHERE status = 'paused'").get().count;
  const errorTasks = db.prepare("SELECT COUNT(*) as count FROM tasks WHERE status = 'error'").get().count;

  return {
    updates: {
      total: totalUpdates,
      unread: unreadUpdates,
      categories: {
        os_project: osProjectsCount,
        ai_tool: aiToolsCount,
        tech_news: techNewsCount
      }
    },
    tasks: {
      total: totalTasks,
      active: activeTasks,
      paused: pausedTasks,
      error: errorTasks
    },
    system: {
      status: "nominal",
      mcp_status: "online",
      uptime_seconds: Math.floor(process.uptime()),
      db_path: DB_PATH
    }
  };
}

function formatUpdateRow(row) {
  const { created_at_utc, ...fields } = row;
  const parsedTags = row.tags ? safeJsonParse(row.tags, []) : [];
  // Old rows may contain valid JSON of the wrong shape. Expose only text
  // members of an array so every consumer can safely render/join tags.
  // Leave the original stored JSON and all other fields unchanged.
  const tags = Array.isArray(parsedTags) ? parsedTags.filter(tag => typeof tag === 'string') : [];
  return {
    ...fields,
    // Explicit UTC prevents clients treating a zone-less SQLite timestamp as local.
    // Preserve unparseable legacy values instead of rewriting stored records.
    created_at: created_at_utc ?? row.created_at,
    tags,
    metadata: row.metadata ? safeJsonParse(row.metadata, {}) : {}
  };
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch (e) {
    return fallback;
  }
}

module.exports = {
  getDb,
  getUpdates,
  getUpdateById,
  addUpdate,
  markUpdateRead,
  deleteUpdate,
  getTasks,
  getTaskById,
  addTask,
  updateTask,
  deleteTask,
  logTaskExecution,
  getTaskLogs,
  getStats
};
