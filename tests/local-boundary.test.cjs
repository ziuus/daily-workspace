const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const data = fs.mkdtempSync(path.join(os.tmpdir(),'daily-portal-fixture-'));
process.env.DAILY_DB_PATH = path.join(data,'synthetic.sqlite');
const db = require('../data/db.js');
const scheduler = require('../server/scheduler.js');
const { startServer } = require('../server/index.js');

function harness(t) {
  let handler, listenArgs, schedulerStarts=0, dispatches=0, dbReads=0;
  const oldCreate=http.createServer, oldStart=scheduler.startScheduler, oldRun=scheduler.runTask, oldStats=db.getStats;
  const fakeServer = {
    listen(...args) { listenArgs=args; return this; },
    address() { return {address:'127.0.0.1', port:3456, family:'IPv4'}; }
  };
  http.createServer=cb=>{handler=cb;return fakeServer;};
  scheduler.startScheduler=()=>{schedulerStarts++;};
  scheduler.runTask=async()=>{dispatches++;return {success:true};};
  db.getStats=()=>{dbReads++;return {updates:{total:0},tasks:{total:0}};};
  t.after(()=>{http.createServer=oldCreate;scheduler.startScheduler=oldStart;scheduler.runTask=oldRun;db.getStats=oldStats;});
  startServer(3456);
  async function request({method='GET',url='/api/stats',host='127.0.0.1:3456',origin,peer='127.0.0.1',fetchSite}={}) {
    const req=new EventEmitter();
    Object.assign(req,{method,url,headers:{host,...(origin===undefined?{}:{origin}),...(fetchSite===undefined?{}:{'sec-fetch-site':fetchSite})},socket:{remoteAddress:peer}});
    const headers={};let status,body;
    const res={setHeader(k,v){headers[k.toLowerCase()]=v;},writeHead(s){status=s;},end(b){body=b;}};
    await handler(req,res);
    return {status,body,headers};
  }
  return {request, counts:()=>({schedulerStarts,dispatches,dbReads}),listenArgs:()=>listenArgs};
}

test('startup is loopback only and never starts a persisted scheduler',t=>{
  const h=harness(t);
  assert.equal(h.listenArgs()[1],'127.0.0.1');
  assert.equal(h.counts().schedulerStarts,0);
});

test('foreign origin, untrusted host, and nonloopback peer refuse before database read',async t=>{
  const h=harness(t);
  for(const options of [{origin:'https://example.invalid'},{host:'example.invalid:3456'},{peer:'192.0.2.1'},{origin:'null'},{fetchSite:'cross-site'}]){
    const r=await h.request(options);
    assert.equal(r.status,403);
    assert.equal(r.headers['access-control-allow-origin'],undefined);
  }
  assert.equal(h.counts().dbReads,0);
});

test('web trigger refuses before any synthetic dispatch',async t=>{
  const h=harness(t);
  const r=await h.request({method:'POST',url:'/api/tasks/synthetic/trigger'});
  assert.equal(r.status,403);
  assert.equal(h.counts().dispatches,0);
});



test('actual loopback HTTP and SQLite: feed stays usable, task writes/trigger denied',async t=>{
  const sqlite = require('node:sqlite');
  // Seed only a harmless fixture row to avoid the old built-in demo seed.
  const raw = new sqlite.DatabaseSync(process.env.DAILY_DB_PATH);
  raw.exec(`CREATE TABLE updates(
    id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,category TEXT NOT NULL,
    markdown_content TEXT NOT NULL,tags TEXT,source_agent TEXT,metadata TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,read_status INTEGER DEFAULT 0);
    INSERT INTO updates(title,category,markdown_content) VALUES('Synthetic fixture','custom','A harmless example');`);
  raw.close();
  const task=db.addTask({id:'sentinel',name:'Synthetic inactive execution proof',
    command_or_prompt:'fixture-only-not-a-real-command',schedule:'every 30m',status:'active'});
  db.updateTask(task.id,{last_run_at:'2000-01-01T00:00:00Z'});
  const oldStart=scheduler.startScheduler, oldRun=scheduler.runTask;
  let calls=0;
  // Extra guard: no real command may run even if an unexpected regression dispatches.
  scheduler.startScheduler=()=>{calls++;throw new Error('Scheduler must never start');};
  scheduler.runTask=()=>{calls++;throw new Error('Task must never dispatch');};
  t.after(()=>{scheduler.startScheduler=oldStart;scheduler.runTask=oldRun;});
  const server=startServer(0);
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));});
  await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  const address=server.address();
  assert.equal(address.address,'127.0.0.1');
  const origin='http://127.0.0.1:'+address.port;
  let res=await fetch(origin+'/api/stats');
  assert.equal(res.status,200);assert.equal((await res.json()).system.task_execution_enabled,false);
  res=await fetch(origin+'/api/updates');
  assert.equal(res.status,200);assert.deepEqual((await res.json()).map(x=>x.title),['Synthetic fixture']);
  res=await fetch(origin+'/api/updates',{method:'POST',headers:{'Content-Type':'application/json','Origin':origin},body:JSON.stringify({title:'Synthetic second',category:'custom',markdown_content:'Local feed entry'})});
  assert.equal(res.status,201);
  res=await fetch(origin+'/api/updates',{headers:{'Origin':'https://example.invalid'}});
  assert.equal(res.status,403);assert.equal(res.headers.get('access-control-allow-origin'),null);
  res=await fetch(origin+'/api/updates',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://example.invalid'},body:JSON.stringify({title:'must not persist',category:'custom',markdown_content:'blocked'})});
  assert.equal(res.status,403);
  assert.equal(db.getUpdates().length,2);
  for(const [method,pathname] of [['POST','/api/tasks'],['PATCH','/api/tasks/sentinel'],['POST','/api/tasks/sentinel/trigger'],['DELETE','/api/tasks/sentinel']]){
    res=await fetch(origin+pathname,{method,headers:{'Origin':origin}});
    assert.equal(res.status,403);
  }
  res=await fetch(origin+'/api/tasks/sentinel');
  assert.equal(res.status,200);
  assert.equal((await res.json()).status,'active'); // existing stored status preserved
  assert.equal(db.getTaskLogs('sentinel').length,0);
  assert.equal(calls,0);
  // Host header test via owned local HTTP request, no DNS lookup/network access.
  const rawRequest=(pathname,headers={})=>new Promise((resolve,reject)=>{
    http.get({host:'127.0.0.1',port:address.port,path:pathname,headers},response=>{
      let body='';response.on('data',x=>body+=x);response.on('end',()=>resolve({status:response.statusCode,body}));
    }).on('error',reject);
  });
  assert.equal((await rawRequest('/api/stats',{host:'example.invalid:'+address.port})).status,403);
  assert.equal((await rawRequest('/../package.json')).status,403);
  assert.equal((await rawRequest('/')).status,200);
});

test('served browser bundle describes the viewer and no longer offers task mutation',async t=>{
  const server=startServer(0);
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));});
  await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await fetch(origin+'/');
  assert.equal(page.status,200);
  const entry=(await page.text()).match(/src="(\/assets\/[^"]+\.js)"/);
  assert.ok(entry,'packaged JavaScript must be linked from the served page');
  const response=await fetch(origin+entry[1]);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/javascript/);
  const script=await response.text();
  assert.match(script,/Task execution is disabled/);
  assert.match(script,/View Logs/);
  assert.doesNotMatch(script,/Register New Task|Run Now|Workers 3\/3|MCP: Online|\/api\/tasks\/[^"' ]*\/trigger/);
});

test('invalid string ports are rejected before listener construction',()=>{
  for(const port of ['123abc','123;echo UNSAFE','-1','65536','']) assert.throws(()=>startServer(port),/DAILY_PORT/);
});

test.after(()=>{
  db.getDb().close();
  fs.rmSync(data,{recursive:true,force:true});
});
