const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const SOURCE = path.resolve(__dirname, '..');
const DB = path.join(SOURCE, 'data/db.js');
const CLI = path.join(SOURCE, 'bin/daily.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-tag-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'fake-home');
  fs.mkdirSync(home);
  const dbPath = path.join(root, 'fake-db', 'daily.db');
  const env = { HOME: home, DAILY_DB_PATH: dbPath, TMPDIR: root,
    PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8', TZ: 'UTC' };
  function run(args) {
    // All writes, including automatic SQLite schema/WAL creation, stay
    // strictly within the unique fictional fixture.
    assert.equal(path.resolve(env.DAILY_DB_PATH), dbPath);
    assert(path.relative(root, dbPath).split(path.sep)[0] !== '..');
    assert(path.relative(root, env.HOME).split(path.sep)[0] !== '..');
    return spawnSync(process.execPath, args, {cwd: home, env, encoding:'utf8', timeout:10000});
  }
  function code(body) {
    const result = run(['-e', `const db=require(${JSON.stringify(DB)}); ${body}`]);
    assert.equal(result.status,0,result.stderr+result.stdout);
    return result.stdout;
  }
  function add(rows) {
    code(`for(const r of ${JSON.stringify(rows)}) {
      db.getDb().prepare("INSERT INTO updates (title,category,markdown_content,tags,source_agent,metadata,created_at,read_status) VALUES (?,?,?,?,?,?,?,?)").run(
      r.title,r.category||"custom",r.content||"Fictional local fixture",typeof r.raw==="string"?r.raw:JSON.stringify(r.tags||[]),"fixture","{}",r.time||"2026-12-25 01:00:00",r.read||0);
    }`);
  }
  function get(options) { return JSON.parse(code(`console.log(JSON.stringify(db.getUpdates(${JSON.stringify(options)})))`)); }
  return { root, home, dbPath, run, code, add, get };
}
const titles = rows => rows.map(r=>r.title);

test('exact membership is position-independent, case-sensitive and does not match prefixes', t => {
  const f=fixture(t);
  f.add([
    {title:'first',tags:['ai','other']},
    {title:'middle',tags:['other','ai','last']},
    {title:'last',tags:['other','ai']},
    {title:'prefix',tags:['ai-tools']},
    {title:'case',tags:['AI']},
    {title:'duplicate',tags:['ai','ai']},
  ]);
  assert.deepEqual(titles(f.get({tag:'ai'})),['duplicate','last','middle','first']);
  assert.deepEqual(titles(f.get({tag:'AI'})),['case']);
  assert.deepEqual(titles(f.get({tag:'ai-tools'})),['prefix']);
  assert.deepEqual(f.get({tag:'a'}),[]);
});

test('literal wildcard/underscore, escaped quotes and Unicode work without wildcard semantics', t => {
  const f=fixture(t);
  f.add([
    {title:'literal',tags:['100%','foo_bar','say "hi"','café']},
    {title:'near',tags:['100x','fooXbar','say hi','cafe']},
  ]);
  for (const tag of ['100%','foo_bar','say "hi"','café']) {
    assert.deepEqual(titles(f.get({tag})),['literal'],tag);
  }
  assert.deepEqual(titles(f.get({tag:'100x'})),['near']);
  assert.deepEqual(f.get({tag:'%'}),[]);
});

test('malformed, non-array, nested and number tags do not crash or match text membership', t => {
  const f=fixture(t);
  f.add([
    {title:'correct',tags:['ai','1']},
    {title:'malformed',raw:'["ai"'},
    {title:'object',raw:'{"x":"ai"}'},
    {title:'scalar',raw:'"ai"'},
    {title:'nested',tags:[['ai']]},
    {title:'number',tags:[1]},
    {title:'null',raw:'null'},
  ]);
  assert.deepEqual(titles(f.get({tag:'ai'})),['correct']);
  assert.deepEqual(titles(f.get({tag:'1'})),['correct']);
});

test('tag filter composes with category, read status, since, search and stable limit/offset', t => {
  const f=fixture(t);
  f.add([
    {title:'old',tags:['ai'],category:'tech_news',content:'Fictional needle',time:'2026-12-23 01:00:00'},
    {title:'newer A',tags:['ai'],category:'tech_news',content:'Fictional needle',time:'2026-12-25 01:00:00'},
    {title:'newer B',tags:['ai'],category:'tech_news',content:'Fictional needle',time:'2026-12-25 01:00:00'},
    {title:'read',tags:['ai'],category:'tech_news',content:'Fictional needle',time:'2026-12-25 01:00:00',read:1},
    {title:'different category',tags:['ai'],category:'custom',content:'Fictional needle',time:'2026-12-25 02:00:00'},
    {title:'different search',tags:['ai'],category:'tech_news',content:'Different fixture',time:'2026-12-25 02:00:00'},
    {title:'different tag',tags:['ai-tools'],category:'tech_news',content:'Fictional needle',time:'2026-12-25 02:00:00'},
  ]);
  const opts={tag:'ai',category:'tech_news',read_status:0,since:'2026-12-24T23:00:00Z',search:'needle'};
  assert.deepEqual(titles(f.get(opts)),['newer B','newer A']);
  assert.deepEqual(titles(f.get({...opts,limit:1})),['newer B']);
  assert.deepEqual(titles(f.get({...opts,limit:1,offset:1})),['newer A']);
  assert.equal(f.get(opts)[0].created_at,'2026-12-25T01:00:00.000Z');
});

test('actual daily list --tag filters, preserves default limit and combines category', t => {
  const f=fixture(t);
  const rows=Array.from({length:12},(_,i)=>({title:'wanted-'+i,tags:['ai'],category:'tech_news'}));
  rows.push({title:'not-wanted',tags:['ai-tools'],category:'tech_news'});
  rows.push({title:'other-category',tags:['ai'],category:'custom'});
  f.add(rows);
  let result=f.run([CLI,'list','--tag','ai','--category','tech_news']);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/\(10 entries\)/);
  assert.match(result.stdout,/wanted-11/);
  assert.doesNotMatch(result.stdout,/not-wanted|other-category|wanted-1\n|wanted-0\n/);
  result=f.run([CLI,'list','--tag','ai','--limit','2','--category','tech_news']);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/\(2 entries\)/);
  assert.match(result.stdout,/wanted-11/);
  assert.match(result.stdout,/wanted-10/);
  assert.doesNotMatch(result.stdout,/not-wanted|other-category|wanted-9/);
});

test('tag option missing or blank rejects before creating/reading workspace DB', t => {
  const f=fixture(t);
  for (const args of [['--tag'],['--tag','--limit','1'],['--tag','  ']]) {
    const result=f.run([CLI,'list',...args]);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/--tag.*value/i);
    assert.equal(fs.existsSync(f.dbPath),false);
  }
});

test('unfiltered database and CLI retain their existing limits and ordering', t => {
  const f=fixture(t);
  f.add(Array.from({length:55},(_,i)=>({title:'entry-'+i,tags:['fixture']})));
  const rows=f.get({});
  assert.equal(rows.length,50);
  assert.equal(rows[0].title,'entry-54');
  assert.equal(rows.at(-1).title,'entry-5');
  const result=f.run([CLI,'list']);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/\(10 entries\)/);
  assert.match(result.stdout,/entry-54/);
  assert.match(result.stdout,/entry-45/);
  assert.doesNotMatch(result.stdout,/entry-44/);
});
