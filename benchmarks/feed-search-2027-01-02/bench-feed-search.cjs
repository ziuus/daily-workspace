/* Offline storage benchmark: only the reviewed data/db.js, fictional updates. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { DatabaseSync } = require('node:sqlite');
const EXPECTED_BLOB = 'ff651618b5fe291d8440255aa437ad434636ba31';
const [sourceArg, outputArg] = process.argv.slice(2);
assert.ok(sourceArg && outputArg, 'Give reviewed db.js and a fresh output path');
const source = fs.readFileSync(path.resolve(sourceArg));
const output = path.resolve(outputArg);
assert.ok(!fs.existsSync(output), 'Refusing to overwrite an existing report');
const blob = crypto.createHash('sha1').update(`blob ${source.length}\0`).update(source).digest('hex');
assert.equal(blob, EXPECTED_BLOB, 'Source needs separate review before measurement');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-fixture-search-'));
const modulePath = path.join(root, 'db.cjs');
fs.writeFileSync(modulePath, source, { flag:'wx' });
process.env.HOME = path.join(root, 'fictional-home');
fs.mkdirSync(process.env.HOME);
process.chdir(process.env.HOME);
const sizes = [100, 1000, 5000, 10000];
const warmupRounds = 8, warmRounds = 40, reopenRounds = 12;
const queries = [
  {name:'recent', search:''},
  {name:'title', search:'TitleMarker'},
  {name:'body', search:'body-marker'},
  {name:'historical-single', search:'earliest-archive-only'},
  {name:'tag', search:'tag-marker'},
  {name:'literal', search:'100%_match!'},
  {name:'dense-body', search:'common fictional report'},
  {name:'absent', search:'missing-marker'},
];
const limit = 5;
const sqlite = new DatabaseSync(':memory:');
const sqliteVersion = sqlite.prepare('select sqlite_version() as version').get().version;
sqlite.close();
const report = {revision:'612171d7f20fe8dba5d265dadb3073c1be725a38', sourceBlob:blob, sourceSha256:sha(source), node:process.version, sqlite:sqliteVersion, os:{platform:os.platform(), release:os.release(), arch:os.arch(), cpu:os.cpus()[0]?.model ?? 'unknown', availableParallelism:os.availableParallelism()}, warmupRounds,warmRounds,reopenRounds, limit, method:'getUpdates plus JSON.stringify, no HTTP/browser; reopened handles not cold OS cache', fixtures:[]};
function open() {
  delete require.cache[require.resolve(modulePath)];
  const api = require(modulePath);
  const db = api.getDb();
  return {api, db};
}
function makeRows(n) {
  return Array.from({length:n}, (_,i)=>{
    const id = i+1;
    // Groups of same timestamps; interchange neighbouring groups to avoid id-only ordering.
    const group = Math.floor(i/3);
    const minute = group ^ 1;
    const date = new Date(Date.UTC(2026,0,1,0,minute)).toISOString();
    const title = ['Fictional report',id,id%13===0?'TitleMarker':'',id%23===0?'100%_match!':id%29===0?'100AXmatch!':''].filter(Boolean).join(' ');
    const body = `common fictional report ${id}. ${id%17===0?'body-marker. ':''}${id===1?'earliest-archive-only. ':''}` + 'Ordinary synthetic note about a fictional item, without names or links. '.repeat(14);
    const tags = id%31===0 ? '{"wrong":"tag-marker"}' : id%19===0 ? '["tag-marker", "fixture"]' : '["fixture", 5]';
    const metadata = '{"fixture":true}';
    return {id,title,category:'custom',markdown_content:body,tags,source_agent:'fixture',metadata,created_at:date.replace('T',' ').replace('.000Z',''),read_status:id%2,utc:date};
  });
}
function expectedRow(row) {
  const parsed=JSON.parse(row.tags);
  return {id:row.id,title:row.title,category:row.category,markdown_content:row.markdown_content,tags:Array.isArray(parsed)?parsed.filter(t=>typeof t==='string'):[],source_agent:row.source_agent,metadata:{fixture:true},created_at:row.utc,read_status:row.read_status};
}
function expected(rows, q) {
  // All matching strings here are ASCII. Independent literal matching and date/id order.
  const term=q.search.toLowerCase();
  return rows.filter(row=>{
    const normalized=expectedRow(row);
    return [normalized.title, normalized.markdown_content, normalized.category, ...normalized.tags].some(value=>value.toLowerCase().includes(term));
  }).sort((a,b)=>b.utc.localeCompare(a.utc)||b.id-a.id).slice(0,limit).map(expectedRow);
}
function integrity(db) {
  const rows=db.prepare('SELECT * FROM updates ORDER BY id').all();
  const tasks=db.prepare('SELECT count(*) AS n FROM tasks').get().n;
  const logs=db.prepare('SELECT count(*) AS n FROM task_logs').get().n;
  assert.equal(tasks,0); assert.equal(logs,0);
  return {count:rows.length,sha256:sha(JSON.stringify(rows)),tasks,logs};
}
function measure(api,q,expectedRows) {
  const start=performance.now();
  const rows=api.getUpdates({search:q.search,limit});
  const data=JSON.stringify(rows);
  const elapsed=performance.now()-start;
  assert.deepEqual(JSON.parse(data),expectedRows);
  return elapsed;
}
function summary(samples) {
  const a=[...samples].sort((x,y)=>x-y);
  const middle=Math.floor(a.length/2);
  return {p50:a.length%2?a[middle]:(a[middle-1]+a[middle])/2,p95:a[Math.ceil(.95*a.length)-1],minimum:a[0],maximum:a.at(-1)};
}
try {
  for(const n of sizes) {
    process.env.DAILY_DB_PATH=path.join(root,`feed-${n}.sqlite`);
    const rows=makeRows(n);
    const expectedRows=queries.map(q=>expected(rows,q));
    const stats=queries.map((q,i)=>({...q,expectedIds:expectedRows[i].map(r=>r.id),responseBytes:Buffer.byteLength(JSON.stringify(expectedRows[i])),warmMs:[],firstMs:[],openMs:[]}));
    const {api,db}=open();
    const insert=db.prepare('INSERT INTO updates(id,title,category,markdown_content,tags,source_agent,metadata,created_at,read_status) VALUES(?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    for(const r of rows) insert.run(r.id,r.title,r.category,r.markdown_content,r.tags,r.source_agent,r.metadata,r.created_at,r.read_status);
    db.exec('COMMIT');
    const before=integrity(db);
    assert.equal(before.count,n);
    for(let round=0;round<warmupRounds+warmRounds;round++) {
      for(let i=0;i<queries.length;i++) {
        const k=(round+i)%queries.length;
        const t=measure(api,queries[k],expectedRows[k]);
        if(round>=warmupRounds) stats[k].warmMs.push(t);
      }
    }
    assert.deepEqual(integrity(db),before);
    db.close();
    // Fresh handle and module, same process and warm OS cache. Track open separately.
    for(let round=0;round<reopenRounds;round++) {
      for(let i=0;i<queries.length;i++) {
        const k=(round+i)%queries.length;
        const start=performance.now();
        const fresh=open();
        stats[k].openMs.push(performance.now()-start);
        try { stats[k].firstMs.push(measure(fresh.api,queries[k],expectedRows[k])); }
        finally { fresh.db.close(); }
      }
    }
    const check=open();
    const after=integrity(check.db);
    assert.deepEqual(after,before);
    check.db.close();
    report.fixtures.push({rows:n,averageBodyBytes:rows.reduce((s,r)=>s+Buffer.byteLength(r.markdown_content),0)/n,dbBytes:fs.statSync(process.env.DAILY_DB_PATH).size,before,after,queries:stats.map(s=>({...s,warm:summary(s.warmMs),first:summary(s.firstMs),open:summary(s.openMs)}))});
  }
  fs.writeFileSync(output, JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(report.fixtures.map(f=>({rows:f.rows,queries:f.queries.map(q=>({name:q.name,warm:q.warm,first:q.first}))})),null,2));
} finally {
  process.chdir(path.dirname(root));
  fs.rmSync(root,{recursive:true,force:true});
}
