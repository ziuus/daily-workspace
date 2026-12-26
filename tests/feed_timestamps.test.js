const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

// Override only the executable when testing an installed npm archive.
const entry = process.env.DAILY_TEST_ENTRY || path.resolve(__dirname, '../bin/daily.js');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-feed-time-'));
  const dbPath = path.join(home, 'fixture.db');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const run = (args, input) => {
    const child = spawnSync(process.execPath, [entry, ...args], {
      encoding: 'utf8', input, timeout: 10000,
      env: { PATH: process.env.PATH, HOME: home, TZ: 'Asia/Kolkata', DAILY_DB_PATH: dbPath }
    });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  };

  // Real CLI creates each row; only the fixture timestamps are
  // made deterministic (including records from legacy SQLite and ISO formats).
  for (const title of ['old', 'edge', 'later', 'tie-a', 'tie-b', 'offset', 'offset-older']) {
    assert.match(run(['add', '--title', title, '--content', 'Synthetic feed entry']), /Added Daily Update/);
  }
  const db = new DatabaseSync(dbPath);
  const timestamps = [
    ['old', '2026-12-26 04:59:59'],
    ['edge', '2026-12-26 05:00:00'],
    ['later', '2026-12-26 06:00:00'],
    ['tie-a', '2026-12-26 06:30:00'],
    ['tie-b', '2026-12-26 06:30:00'],
    ['offset', '2026-12-26T12:45:00+05:30'],
    ['offset-older', '2026-12-26T10:00:00+05:30']
  ];
  const setTime = db.prepare('UPDATE updates SET created_at = ? WHERE title = ?');
  for (const [title, timestamp] of timestamps) setTime.run(timestamp, title);
  db.close();

  function get(args = {}) {
    const input = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'daily_get_updates', arguments: args }
    }) + '\n';
    const response = JSON.parse(run(['mcp'], input).trim());
    assert.ok(!response.error && !response.result.isError, JSON.stringify(response));
    return JSON.parse(response.result.content[0].text);
  }

  return { get, run, dbPath, timestamps };
}

test('MCP returns same-day UTC records at and after an ISO since boundary', t => {
  const { get } = fixture(t);
  const rows = get({ since: '2026-12-26T05:00:00Z' });
  assert.deepEqual(rows.map(r => r.title), ['offset', 'tie-b', 'tie-a', 'later', 'edge']);
});

test('MCP offset-aware since filtering compares instants and keeps the inclusive boundary', t => {
  const { get } = fixture(t);
  const rows = get({ since: '2026-12-26T11:30:00+05:30' });
  assert.deepEqual(rows.map(r => r.title), ['offset', 'tie-b', 'tie-a', 'later']);
});

test('MCP serializes legacy timestamps as UTC, not the reader local zone', t => {
  const { get, dbPath, timestamps } = fixture(t);
  const all = get();
  assert.equal(all.find(row => row.title === 'offset').created_at, '2026-12-26T07:15:00.000Z');
  const edge = all.find(row => row.title === 'edge');
  assert.equal(edge.created_at, '2026-12-26T05:00:00.000Z');
  assert.equal(Date.parse(edge.created_at), Date.parse('2026-12-26T05:00:00Z'));
  // The read operation must not migrate or rewrite existing persisted timestamps.
  const db = new DatabaseSync(dbPath, { readOnly: true });
  assert.deepEqual(db.prepare('SELECT title, created_at FROM updates ORDER BY id').all()
    .map(row => [row.title, row.created_at]), timestamps);
  db.close();
});

test('newest-first ordering uses actual time and stable descending ID tie breaks', t => {
  const { get, run } = fixture(t);
  assert.deepEqual(get({ limit: 3 }).map(r => r.title), ['offset', 'tie-b', 'tie-a']);
  const text = run(['list', '--limit', '3']);
  assert.ok(text.indexOf('offset') < text.indexOf('tie-b'));
  assert.ok(text.indexOf('tie-b') < text.indexOf('tie-a'));
  assert.match(text, /tie-a/);
  assert.match(text, /tie-b/);
  assert.doesNotMatch(text, /offset-older/);
});
