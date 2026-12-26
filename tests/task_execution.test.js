const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'bin', 'daily.js');
const alias = path.join(root, 'bin', 'daily');
const dbPath = path.join(root, 'data', 'db.js');
const schedulerPath = path.join(root, 'server', 'scheduler.js');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-task-test-'));
  const env = { ...process.env, HOME: home, DAILY_DB_PATH: path.join(home, 'daily.db') };
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  function run(args, input) {
    return spawnSync(process.execPath, args, { env, input, encoding: 'utf8', timeout: 5000 });
  }
  function code(src) {
    const r = run(['-e', 'const db=require('+JSON.stringify(dbPath)+'); '+src]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  function add(id, cmd, status = 'paused') {
    return code('console.log(JSON.stringify(db.addTask('+JSON.stringify({id,name:id,command_or_prompt:cmd,schedule:'daily',status})+')));');
  }
  function read(id) {
    return code('console.log(JSON.stringify({task:db.getTaskById('+JSON.stringify(id)+'),logs:db.getTaskLogs('+JSON.stringify(id)+')}));');
  }
  function mcp(name, args) {
    const r = run([cli,'mcp'], JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n');
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).result;
  }
  return { env, run, code, add, read, mcp };
}

test('manual CLI trigger of a paused task records success without resuming it', t => {
  const f=fixture(t);
  f.add('paused-ok', 'printf fixture-ok');
  const r=f.run([cli,'task','trigger','paused-ok']);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/Execution SUCCESSFUL.*\nOutput:\n.*fixture-ok/s);
  const state=f.read('paused-ok');
  assert.equal(state.task.status,'paused');
  assert.equal(state.logs.length,1);
  assert.equal(state.logs[0].status,'success');
});

test('manual MCP trigger of paused failure preserves pause and records failure', t => {
  const f=fixture(t);
  f.add('paused-fail', 'node -e "process.exit(7)"');
  const result=f.mcp('daily_trigger_task',{task_id:'paused-fail'});
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/FAILED/);
  const state=f.read('paused-fail');
  assert.equal(state.task.status,'paused');
  assert.equal(state.logs.length,1);
  assert.equal(state.logs[0].status,'failed');
});

test('active tasks still record active on success and error on failure', t => {
  const f=fixture(t);
  f.add('active-ok','printf active-ok','active');
  f.add('active-fail','node -e "process.exit(4)"','active');
  assert.equal(f.run([cli,'task','trigger','active-ok']).status,0);
  assert.equal(f.read('active-ok').task.status,'active');
  assert.equal(f.run([cli,'task','trigger','active-fail']).status,1);
  assert.equal(f.read('active-fail').task.status,'error');
  assert.equal(f.read('active-fail').logs[0].status,'failed');
});

test('missing task is a real failure with useful message in both CLI aliases and MCP', t => {
  const f=fixture(t);
  for (const entry of [cli,alias]) {
    for (const action of ['trigger','pause','resume']) {
      const r=f.run([entry,'task',action,'missing-fixture']);
      assert.equal(r.status,1);
      assert.match(r.stdout+r.stderr,/Task .*missing-fixture.* not found/i);
      assert.doesNotMatch(r.stdout+r.stderr,/undefined|TypeError/);
    }
  }
  const result=f.mcp('daily_trigger_task',{task_id:'missing-fixture'});
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/Task missing-fixture not found/);
});

test('explicit pause while a harmless manual task runs survives its completion', async t => {
  const f=fixture(t);
  f.add('paused-while-running','node -e "setTimeout(()=>{}, 900)"','active');
  const p=spawn(process.execPath,[cli,'task','trigger','paused-while-running'],{env:f.env,stdio:'ignore'});
  const exit=new Promise((resolve,reject)=>{p.once('error',reject);p.once('exit',resolve);});
  let running=false;
  for(let i=0;i<20;i++){
    if(f.read('paused-while-running').task.status==='running') {running=true;break;}
    await new Promise(r=>setTimeout(r,10));
  }
  assert.equal(running,true,'child did not enter running state');
  assert.equal(f.run([cli,'task','pause','paused-while-running']).status,0);
  assert.equal(await exit,0);
  assert.equal(f.read('paused-while-running').task.status,'paused');
});

test('explicit resume while executing an initially paused task is honored', async t => {
  const f=fixture(t);
  f.add('resume-while-running','node -e "setTimeout(()=>{}, 900)"');
  const p=spawn(process.execPath,[cli,'task','trigger','resume-while-running'],{env:f.env,stdio:'ignore'});
  const exit=new Promise((resolve,reject)=>{p.once('error',reject);p.once('exit',resolve);});
  let running=false;
  for(let i=0;i<20;i++){
    if(f.read('resume-while-running').task.status==='running') {running=true;break;}
    await new Promise(r=>setTimeout(r,10));
  }
  assert.equal(running,true,'child did not enter running state');
  assert.equal(f.run([cli,'task','resume','resume-while-running']).status,0);
  assert.equal(await exit,0);
  assert.equal(f.read('resume-while-running').task.status,'active');
});

test('explicitly triggered paused task remains skipped by later scheduler polls',t=>{
  const f=fixture(t);
  f.add('schedule-fixture','printf one-manual-run');
  assert.equal(f.run([cli,'task','trigger','schedule-fixture']).status,0);
  const r=f.run(['-e',
    'const db=require('+JSON.stringify(dbPath)+'); const scheduler=require('+JSON.stringify(schedulerPath)+');'+
    'db.updateTask("schedule-fixture",{last_run_at:"2000-01-01T00:00:00Z"}); scheduler.startScheduler(20);'+
    'setTimeout(()=>{scheduler.stopScheduler(); console.log(JSON.stringify({status:db.getTaskById("schedule-fixture").status,logs:db.getTaskLogs("schedule-fixture").length}));},120);']);
  assert.equal(r.status,0,r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').at(-1)),{status:'paused',logs:1});
});
