const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const modulePath = path.resolve(__dirname, '../data/db.js');
function withDb(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-db-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, 'nested', 'test.db');
  return (code) => {
    const result = spawnSync(process.execPath, ['-e', 'const db = require('+JSON.stringify(modulePath)+'); '+code], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, DAILY_DB_PATH: file },
      timeout: 10000
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
}
const summary = "console.log(JSON.stringify({updates: db.getUpdates(), tasks: db.getTasks(), logs: db.getDb().prepare('SELECT * FROM task_logs').all()}));";
test('fresh workspace starts empty and stays empty across processes', t => {
  const run = withDb(t);
  const empty = {updates: [], tasks: [], logs: []};
  assert.deepEqual(run(summary), empty);
  assert.deepEqual(run(summary), empty);
});
test('deleting the last feed entry does not reactivate samples or lose tasks/logs', t => {
  const run = withDb(t);
  // Remove all original sample rows from an old install, then add only inert fixture records.
  run("const conn = db.getDb(); conn.exec('DELETE FROM updates; DELETE FROM tasks; DELETE FROM task_logs;'); db.addTask({id:'fixture',name:'fixture',command_or_prompt:'inert fixture',schedule:'daily',status:'paused'}); db.logTaskExecution('fixture','success','synthetic log'); const item = db.addUpdate({title:'fixture',category:'custom',markdown_content:'fixture'}); db.deleteUpdate(item.id); console.log('null');");
  const r = run(summary);
  assert.deepEqual(r.updates, []);
  assert.equal(r.tasks.length, 1);
  assert.equal(r.tasks[0].id, 'fixture');
  assert.equal(r.tasks[0].status, 'paused');
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0].output, 'synthetic log');
});
test('existing nonempty database retains actual records across restart', t => {
  const run = withDb(t);
  const before = run("const conn=db.getDb(); conn.exec('DELETE FROM updates; DELETE FROM tasks; DELETE FROM task_logs;'); db.addUpdate({title:'real fixture',category:'custom',markdown_content:'unchanged'}); db.addTask({id:'fixture',name:'fixture',command_or_prompt:'inert fixture',schedule:'daily',status:'paused'}); db.logTaskExecution('fixture','success','fixture'); "+summary);
  assert.deepEqual(run(summary), before);
});
test('preexisting empty feed / surviving reserved task ID does not throw', t => {
  const run = withDb(t);
  run("const conn=db.getDb(); conn.exec('DELETE FROM updates; DELETE FROM tasks; DELETE FROM task_logs;'); db.addTask({id:'reddit-warmup',name:'owner fixture',command_or_prompt:'inert fixture',schedule:'daily',status:'paused'}); console.log('null');");
  const r=run(summary);
  assert.deepEqual(r.updates, []);
  assert.equal(r.tasks.length, 1);
  assert.equal(r.tasks[0].name, 'owner fixture');
  assert.equal(r.tasks[0].status, 'paused');
  assert.deepEqual(r.logs, []);
});
