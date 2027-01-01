// Native local SQLite only. No scheduler, task execution, server, MCP, or network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const modulePath = path.join(root, 'data', 'db.js');
const entry = path.join(root, 'bin', 'daily.js');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-local-feed-history-'));
  const file = path.join(home, 'nested', 'fixture.sqlite');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  function run(args) {
    const result = spawnSync(process.execPath, args, {
      cwd: home, input: '', encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: home,
        DAILY_DB_PATH: file, TZ: 'Asia/Kolkata', LC_ALL: 'C.UTF-8' },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  function code(src) {
    return JSON.parse(run(['-e', `const db=require(${JSON.stringify(modulePath)});${src}`]));
  }
  const summary = `console.log(JSON.stringify({ updates: db.getUpdates(), tasks: db.getTasks(), logs: db.getDb().prepare('SELECT * FROM task_logs ORDER BY id').all() }));`;
  return { file, run, code, read: () => code(summary), summary };
}

const empty = { updates: [], tasks: [], logs: [] };
const clear = `db.getDb().exec('DELETE FROM updates; DELETE FROM task_logs; DELETE FROM tasks;');`;
const addPaused = `db.addTask({id:'inert-fixture',name:'Fictional saved task',command_or_prompt:'INERT FIXTURE, DO NOT RUN',schedule:'daily',status:'paused'}); db.logTaskExecution('inert-fixture','success','Fictional historical log');`;
const addFeed = `db.addUpdate({title:'fictional entry',category:'custom',markdown_content:'Fictional evidence',source_agent:'fixture',tags:['fixture'],metadata:{sample:true}})`;

test('fresh workspace has no generated data or tasks; reopening stays empty', t => {
  const f = fixture(t);
  assert.deepEqual(f.read(), empty);
  assert.deepEqual(f.read(), empty);
  assert.match(f.run([entry,'list','--limit','5']), /No (?:daily )?updates/i);
  assert.deepEqual(f.read(), empty);
});

test('last user feed deletion keeps paused task/log and does not reseed after reopen', t => {
  const f = fixture(t);
  const before = f.code(`${clear}${addPaused}const item=${addFeed}; const deleted = db.deleteUpdate(item.id); if (!deleted) throw new Error('deletion failed'); ${f.summary}`);
  assert.equal(before.updates.length, 0);
  assert.equal(before.tasks.length, 1);
  assert.equal(before.tasks[0].status, 'paused');
  assert.equal(before.logs.length, 1);
  assert.deepEqual(f.read(), before);
  assert.deepEqual(f.read(), before);
});

test('existing explicitly saved feed and task/log rows are not rewritten or purged', t => {
  const f = fixture(t);
  const before = f.code(`${clear}${addPaused}${addFeed};${f.summary}`);
  assert.equal(before.updates.length, 1);
  assert.equal(before.updates[0].source_agent, 'fixture');
  assert.deepEqual(f.read(), before);
});

const fixtures = [
  ['old','2026-12-26 04:59:59'], ['edge','2026-12-26 05:00:00'],
  ['later','2026-12-26 06:00:00'], ['tie-a','2026-12-26 06:30:00'],
  ['tie-b','2026-12-26 06:30:00'], ['offset','2026-12-26T12:45:00+05:30'],
  ['offset-older','2026-12-26T10:00:00+05:30'], ['legacy-invalid','not-a-timestamp'],
  ['offset-tie','2026-12-26T01:00:00-05:30'],
];

function populate(f) {
  // Real data API writes; only timestamps then changed to declared fixture values.
  f.code(`${clear}for (const [title,stamp] of ${JSON.stringify(fixtures)}) { const row=db.addUpdate({title,category:'custom',markdown_content:'Fictional local update',source_agent:'fixture',tags:['fixed'],metadata:{sample:1}}); db.getDb().prepare('UPDATE updates SET created_at=? WHERE id=?').run(stamp,row.id); } console.log('null');`);
}
function titles(rows) { return rows.map(x => x.title); }
function get(f, opts={}) { return f.code(`console.log(JSON.stringify(db.getUpdates(${JSON.stringify(opts)})));`); }
function raw(f) {
  const c = new DatabaseSync(f.file,{readOnly:true});
  const rows = c.prepare('SELECT title, created_at, source_agent FROM updates ORDER BY id').all().map(x=>[x.title,x.created_at,x.source_agent]);
  c.close(); return rows;
}

test('actual chronological sort is timezone aware, stable at equal UTC times, and pageable', t => {
  const f = fixture(t); populate(f);
  const expected=['offset','offset-tie','tie-b','tie-a','later','edge','old','offset-older','legacy-invalid'];
  assert.deepEqual(titles(get(f)),expected);
  assert.deepEqual(titles(get(f,{limit:3,offset:0})),expected.slice(0,3));
  assert.deepEqual(titles(get(f,{limit:3,offset:3})),expected.slice(3,6));
  assert.deepEqual(titles(get(f,{limit:3,offset:6})),expected.slice(6));
  const list=f.run([entry,'list','--limit','4']);
  for(let i=0;i<3;i++) assert.ok(list.indexOf(expected[i]) < list.indexOf(expected[i+1]));
  assert.doesNotMatch(list,/offset-older|legacy-invalid/);
});

test('inclusive since compares instants across SQLite UTC and numeric offsets', t => {
  const f = fixture(t); populate(f);
  assert.deepEqual(titles(get(f,{since:'2026-12-26T05:00:00Z'})),['offset','offset-tie','tie-b','tie-a','later','edge']);
  assert.deepEqual(titles(get(f,{since:'2026-12-26T10:30:00+05:30'})),['offset','offset-tie','tie-b','tie-a','later','edge']);
  assert.deepEqual(titles(get(f,{since:'2026-12-26T01:00:00-05:30'})),['offset','offset-tie','tie-b','tie-a']);
  assert.deepEqual(titles(get(f,{since:'2026-12-26T00:00:00Z',category:'custom',read_status:0})),['offset','offset-tie','tie-b','tie-a','later','edge','old','offset-older']);
});

test('valid returned timestamps are UTC; invalid raw value and all stored records preserved; no alias leak', t => {
  const f = fixture(t); populate(f);
  const before=raw(f);
  const all=get(f);
  const edge=all.find(x=>x.title==='edge'); const off=all.find(x=>x.title==='offset'); const invalid=all.find(x=>x.title==='legacy-invalid');
  assert.equal(edge.created_at,'2026-12-26T05:00:00.000Z');
  assert.equal(off.created_at,'2026-12-26T07:15:00.000Z');
  assert.equal(invalid.created_at,'not-a-timestamp');
  for(const row of all){assert.equal(row.source_agent,'fixture'); assert.equal(Object.hasOwn(row,'created_at_utc'),false);assert.deepEqual(row.tags,['fixed']);assert.deepEqual(row.metadata,{sample:1});}
  for(const row of [edge,off,invalid]) assert.deepEqual(f.code(`console.log(JSON.stringify(db.getUpdateById(${row.id})));`),row);
  assert.deepEqual(raw(f),before);
  assert.deepEqual(before,fixtures.map(x=>[...x,'fixture']));
});

test('new add and mark-read receipts keep the existing shape, ID and normalized time', t => {
  const f=fixture(t);
  const created=f.code(`${clear}const inserted=${addFeed}; console.log(JSON.stringify(inserted));`);
  assert.match(created.created_at,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(created.source_agent,'fixture');assert.equal(Object.hasOwn(created,'created_at_utc'),false);
  assert.equal(created.read_status,0);
  const read=f.code(`console.log(JSON.stringify(db.markUpdateRead(${created.id},1)));`);
  assert.deepEqual(read,{...created,read_status:1});
  assert.deepEqual(get(f),[read]);
});
