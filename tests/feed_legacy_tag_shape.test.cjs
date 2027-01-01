const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const SOURCE = path.resolve(__dirname,'..');
const DB = path.join(SOURCE,'data/db.js');
const CLI = path.join(SOURCE,'bin/daily.js');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'daily-legacy-shape-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const home=path.join(root,'fake-home');
  fs.mkdirSync(home);
  const dbPath=path.join(root,'fake-db','daily.db');
  const env={HOME:home,DAILY_DB_PATH:dbPath,TMPDIR:root,PATH:'/usr/bin:/bin',LC_ALL:'C.UTF-8',TZ:'UTC'};
  function run(args) {
    assert.equal(path.resolve(env.DAILY_DB_PATH),dbPath);
    assert(path.relative(root,dbPath).split(path.sep)[0]!=='..');
    assert(path.relative(root,home).split(path.sep)[0]!=='..');
    return spawnSync(process.execPath,args,{cwd:home,env,encoding:'utf8',timeout:10000});
  }
  function code(body) {
    const r=run(['-e',`const db=require(${JSON.stringify(DB)}); ${body}`]);
    assert.equal(r.status,0,r.stderr+r.stdout);
    return JSON.parse(r.stdout);
  }
  function add(rows) {
    return code(`for(const row of ${JSON.stringify(rows)}) {
      db.getDb().prepare("INSERT INTO updates (title,category,markdown_content,tags,source_agent,metadata,created_at,read_status) VALUES (?,?,?,?,?,?,?,?)").run(
      row.title,"custom","Fictional fixture",row.raw,"fixture",row.metadata||'{}',"2026-12-25 01:00:00",0);
    } console.log(JSON.stringify(db.getDb().prepare("SELECT id,title FROM updates ORDER BY id").all()));`);
  }
  function raw() {
    return code(`console.log(JSON.stringify(db.getDb().prepare("SELECT id,title,hex(CAST(tags AS BLOB)) as tag_bytes,hex(CAST(metadata AS BLOB)) as metadata_bytes,created_at FROM updates ORDER BY id").all()));`);
  }
  return {run,code,add,raw};
}

const legacyRows=[
  {title:'array',raw:'["ai","café","ai"]',metadata:'{"source":"fixture","count":2}'},
  {title:'mixed',raw:'["ai",null,42,{"name":"x"},["nested"],"quoted \\"text\\""]',metadata:'[1,2]'},
  {title:'object',raw:'{"tag":"ai"}'},
  {title:'scalar',raw:'"ai"'},
  {title:'number',raw:'42'},
  {title:'boolean',raw:'true'},
  {title:'json-null',raw:'null'},
  {title:'malformed',raw:'["ai"'},
  {title:'sql-null',raw:null},
];

test('valid string tags retain order, duplicates, Unicode and metadata exactly',t=>{
  const f=fixture(t);
  const ids=f.add([legacyRows[0]]);
  const original=f.raw();
  const rows=f.code('console.log(JSON.stringify(db.getUpdates()));');
  assert.deepEqual(rows[0].tags,['ai','café','ai']);
  assert.deepEqual(rows[0].metadata,{source:'fixture',count:2});
  const single=f.code(`console.log(JSON.stringify(db.getUpdateById(${ids[0].id}))); `);
  assert.deepEqual(single.tags,rows[0].tags);
  assert.deepEqual(f.raw(),original);
});

test('legacy tag shapes are read as safe string arrays without rewriting stored values',t=>{
  const f=fixture(t);
  const ids=f.add(legacyRows);
  const original=f.raw();
  const rows=f.code('console.log(JSON.stringify(db.getUpdates()));');
  const byTitle=Object.fromEntries(rows.map(r=>[r.title,r]));
  assert.deepEqual(byTitle.array.tags,['ai','café','ai']);
  assert.deepEqual(byTitle.mixed.tags,['ai','quoted "text"']);
  assert.deepEqual(byTitle.mixed.metadata,[1,2]);
  for(const title of ['object','scalar','number','boolean','json-null','malformed','sql-null']) {
    assert.deepEqual(byTitle[title].tags,[],title);
    const id=ids.find(r=>r.title===title).id;
    assert.deepEqual(f.code(`console.log(JSON.stringify(db.getUpdateById(${id}))); `).tags,[],title);
  }
  assert.deepEqual(f.raw(),original);
});

test('actual unfiltered daily list remains usable when legacy tag JSON is not an array',t=>{
  const f=fixture(t);
  f.add(legacyRows);
  const before=f.raw();
  const r=f.run([CLI,'list','--limit','20']);
  assert.equal(r.status,0,r.stderr+r.stdout);
  assert.match(r.stdout,/\(9 entries\)/);
  for(const row of legacyRows) assert(r.stdout.includes(row.title),row.title);
  assert.match(r.stdout,/Tags: ai, café, ai/);
  assert.match(r.stdout,/Tags: ai, quoted "text"/);
  assert.doesNotMatch(r.stdout,/\[object Object\]/);
  assert.deepEqual(f.raw(),before);
});

test('add/get receipt presents normalized tags while preserving supplied legacy JSON bytes',t=>{
  const f=fixture(t);
  const raw='{"unexpected":"fictional"}';
  const item=f.code(`const item=db.addUpdate({title:"new fictional",category:"custom",markdown_content:"fixture",tags:${JSON.stringify(raw)},source_agent:"fixture",metadata:{sample:1}});console.log(JSON.stringify(item));`);
  assert.deepEqual(item.tags,[]);
  assert.deepEqual(item.metadata,{sample:1});
  const stored=f.raw();
  assert.equal(stored[0].tag_bytes,Buffer.from(raw).toString('hex').toUpperCase());
  assert.deepEqual(f.code(`console.log(JSON.stringify(db.getUpdateById(${item.id}))); `).tags,[]);
  assert.deepEqual(f.raw(),stored);
});
