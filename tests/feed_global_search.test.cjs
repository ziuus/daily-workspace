/* Browserless DOM loads the actual installed local viewer and reads only its
   in-memory fixture history through GET requests. No saved task is created,
   invoked or imported. JSDOM has no subresource loader. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { JSDOM } = require('jsdom');
const ROOT = process.env.DAILY_TEST_PACKAGE_ROOT || path.resolve(__dirname, '..');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await sleep(25);
  }
  assert.fail(message);
}

test('global feed search finds historical title/body matches, keeps five results and never displays a stale response', { timeout: 20000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-global-search-'));
  const home = path.join(temp, 'home');
  fs.mkdirSync(home);
  const env = {HOME:home, DAILY_DB_PATH:path.join(temp,'fictional.db'), DAILY_PORT:'0',
    TMPDIR:temp, PATH:'/usr/bin:/bin', LC_ALL:'C.UTF-8', TZ:'UTC'};
  const dataPath = path.join(ROOT,'data/db.js');
  const seed = spawnSync(process.execPath,['-e', `
    const db=require(${JSON.stringify(dataPath)}); const d=db.getDb();
    const add=d.prepare("INSERT INTO updates(title,category,markdown_content,tags,source_agent,metadata,created_at,read_status) VALUES (?,?,?,?,?,?,?,?)");
    for(let i=0;i<10;i++) add.run(i%2===0?'Archive title archive-key '+i:'Historical body-only record '+i,'custom',i%2?'Archived body text archive-key '+i:'Fictional entry','["handoff"]','fixture','{}','2026-01-01 00:00:00',0);
    add.run('Literal 100%_match','custom','Fictional exact marker','[]','fixture','{}','2026-01-01 00:00:00',0);
    add.run('Near 100AXmatch','custom','Fictional nearby marker','[]','fixture','{}','2026-01-01 00:00:00',0);
    add.run('Old slow-result','custom','Older fictional lookup response','[]','fixture','{}','2026-01-01 00:00:00',0);
    add.run('Old fast-result','custom','Newer fictional lookup response','[]','fixture','{}','2026-01-01 00:00:00',0);
    add.run('Quoted tag only','custom','Fictional tag evidence',JSON.stringify(['say "hi"','café']),'fixture','{}','2026-01-01 00:00:00',0);
    add.run('Malformed tag only','custom','Fictional legacy metadata','{"hidden":"phantom-tag"}','fixture','{}','2026-01-01 00:00:00',0);
    add.run('Category only','os_project','Fictional category evidence','[]','fixture','{}','2026-01-01 00:00:00',0);
    for(let i=0;i<55;i++) add.run('Recent filler '+i,'tech_news','Unrelated fictional data','[]','fixture','{}','2026-01-02 00:00:00',0);
    console.log(JSON.stringify(d.prepare("SELECT COUNT(*) AS n FROM updates").get())); d.close();`
  ],{cwd:home,env,encoding:'utf8',timeout:10000});
  assert.equal(seed.status,0,seed.stderr);
  assert.equal(JSON.parse(seed.stdout).n,72);
  const child = spawn(process.execPath,[path.join(ROOT,'bin/daily.js'),'serve'],{cwd:home,env,stdio:['ignore','pipe','pipe']});
  let dom;
  const traces=[];
  let releaseSlow;
  let failure=true;
  const slowResponse = new Promise(resolve => { releaseSlow=resolve; });
  try {
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk});
    child.stderr.on('data',chunk=>{stderr+=chunk});
    await until(()=>/Running at http:\/\/127\.0\.0\.1:\d+/.test(stdout), 'installed foreground viewer failed to start: '+stderr, 5000);
    const origin=stdout.match(/Running at (http:\/\/127\.0\.0\.1:\d+)/)[1];
    const page=await fetch(origin+'/');
    assert.equal(page.status,200);
    const html=await page.text();
    const bundlePath=html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
    const bundle=await fetch(origin+bundlePath);
    assert.equal(bundle.status,200);
    dom=new JSDOM(html,{url:origin+'/',runScripts:'outside-only',pretendToBeVisual:true});
    const w=dom.window;
    w.fetch=async (url, options={})=>{
      const target=new URL(url,origin);
      assert.equal(target.origin,origin);
      assert.equal(options.method||'GET','GET');
      traces.push(target.pathname+target.search);
      assert.ok(['/api/updates','/api/tasks','/api/stats'].includes(target.pathname),target.pathname);
      if (target.searchParams.has('search')) assert.equal(target.searchParams.get('limit'),'5');
      if (target.searchParams.get('search')==='offline-fixture' && failure) return new Response('{}',{status:503});
      // Ignore abort in this fixture to test even a transport that returns late.
      const response=await fetch(target);
      if(target.searchParams.get('search')==='slow-result') await slowResponse;
      return response;
    };
    w.eval(await bundle.text());
    const doc=w.document;
    await until(()=>doc.body.textContent.includes('Recent filler 54'),'first page not rendered');
    assert.ok(!doc.body.textContent.includes('Historical body-only record 9'));
    const searchButton=doc.querySelector('button[title="Search feed & tasks (⌘K)"]');
    assert.ok(searchButton);
    searchButton.click();
    const box=()=>doc.querySelector('input[placeholder="Type to search updates, OS repos, tasks..."]');
    await until(()=>box(),'global search input unavailable');
    const type=async value=>{
      const el=box();
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,value);
      el.dispatchEvent(new w.Event('input',{bubbles:true}));
      await sleep(25);
    };
    const modal=()=>box()?.closest('div')?.parentElement;
    const text=()=>modal()?.textContent||'';
    await type('archive-key');
    await until(()=>text().includes('Historical body-only record 9'),'older body-only record not found through global search');
    assert.match(text(),/Intelligence Feed \(5\)/);
    for(const label of ['Historical body-only record 9','Archive title archive-key 8','Historical body-only record 7','Archive title archive-key 6','Historical body-only record 5']) assert.ok(text().includes(label),label);
    assert.ok(!text().includes('Archive title archive-key 4'));
    const found=[...modal().querySelectorAll('span')].find(x=>x.textContent==='Historical body-only record 9');
    assert.ok(found);
    found.click();
    await until(()=>!box(),'search did not close after selecting a historical entry');
    await until(()=>doc.querySelector('main')?.textContent.includes('Archived body text archive-key 9'),'selected historical content not opened');

    w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true}));
    await until(()=>box(),'advertised Ctrl+K search shortcut did not reopen');
    await type('100%_match');
    await until(()=>text().includes('Literal 100%_match'),'literal search marker not found');
    assert.ok(!text().includes('Near 100AXmatch'));

    for (const [query, expected] of [
      ['say "hi"', ['Quoted tag only']], ['café', ['Quoted tag only']],
      ['os_project', ['Category only']], ['phantom-tag', []],
    ]) {
      const body = await (await fetch(origin+'/api/updates?' + new URLSearchParams({search:query,limit:'5'}))).json();
      assert.deepEqual(body.map(x=>x.title),expected);
    }

    await type('slow-result');
    await until(()=>traces.some(route=>route.includes('search=slow-result')),'slow request not observed');
    await type('fast-result');
    await until(()=>text().includes('Old fast-result'),'newer query did not finish');
    releaseSlow();
    await sleep(300);
    assert.ok(text().includes('Old fast-result'));
    assert.ok(!text().includes('Old slow-result'));

    await type('offline-fixture');
    await until(()=>text().includes('Could not search saved updates'),'failure not shown');
    failure=false;
    const retry=[...modal().querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry search');
    assert.ok(retry);
    retry.click();
    await until(()=>text().includes('No matching feed entries'),'explicit retry did not recover');
    assert.ok(!text().includes('Old fast-result'));

    // All calls were read-only. An independently reopened fixture remains intact.
    const results=await (await fetch(origin+'/api/updates?limit=100')).json();
    assert.equal(results.length,72);
    assert.ok(results.every(x=>x.read_status===0));
  } finally {
    releaseSlow?.();
    dom?.window.close();
    if(child.exitCode===null && child.signalCode===null) {
      const done=once(child,'exit');
      child.kill('SIGTERM'); await done;
    }
    fs.rmSync(temp,{recursive:true,force:true});
  }
});
