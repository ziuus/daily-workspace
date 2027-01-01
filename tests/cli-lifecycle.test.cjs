const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

// A preload intercepts every obsolete process command, so the baseline never
// runs lsof/fuser/pgrep/kill or spawns a real daemon.
test('legacy stop and restart must refuse rather than attempt port-owner signals',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'daily-cli-inert-'));
  try {
    const preload=path.join(tmp,'inert.cjs');
    fs.writeFileSync(preload,`
      const {EventEmitter}=require('node:events');
      const cp=require('node:child_process');
      cp.execSync=()=>{console.log('INERT_PROCESS_COMMAND');return Buffer.from('12345');};
      cp.spawn=()=>{console.log('INERT_BACKGROUND_SPAWN');return {unref(){}};};
      const http=require('node:http');
      http.get=(_url,cb)=>{const req=new EventEmitter();req.setTimeout=()=>{};req.destroy=()=>{};queueMicrotask(()=>cb({statusCode:200}));return req;};
    `);
    for(const entry of ['bin/daily.js','bin/daily']){
      for(const command of ['stop','restart']){
        const r=spawnSync(process.execPath,['--require',preload,path.join(__dirname,'..',entry),command],
          {env:{...process.env,HOME:tmp,USERPROFILE:tmp,DAILY_DB_PATH:path.join(tmp,'data','fixture.sqlite'),DAILY_PORT:'3456'},encoding:'utf8',timeout:4000});
        assert.notEqual(r.status,0);
        assert.doesNotMatch(r.stdout,/INERT_PROCESS_COMMAND|INERT_BACKGROUND_SPAWN/);
        assert.match(r.stderr,/No process was signaled/);
      }
    }
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});

const {spawn}=require('node:child_process');
const net=require('node:net');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'daily-cli-owned-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dbPath=path.join(root,'data','fixture.sqlite');
  return {root,dbPath,env:{PATH:process.env.PATH,HOME:root,USERPROFILE:root,DAILY_DB_PATH:dbPath}};
}

function run(f,entry,args,port) {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(__dirname,'..',entry),...args],{
      env:{...f.env,DAILY_PORT:String(port)},stdio:['ignore','pipe','pipe']
    });
    let stdout='',stderr='';
    child.stdout.on('data',d=>stdout+=d);
    child.stderr.on('data',d=>stderr+=d);
    const timer=setTimeout(()=>{child.kill();reject(new Error('owned fixture CLI timed out'));},6000);
    child.once('error',err=>{clearTimeout(timer);reject(err);});
    child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,stdout,stderr});});
  });
}

test('unrelated owned listener survives stop/restart; status sends no HTTP and never claims identity',async t=>{
  const f=fixture(t);
  let connections=0,bytes=0;
  const server=net.createServer(socket=>{
    connections++;
    socket.on('data',chunk=>{bytes+=chunk.length;});
    socket.setTimeout(1000,()=>socket.destroy());
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port;
  for(const entry of ['bin/daily.js','bin/daily']){
    for(const command of ['stop','restart']){
      const r=await run(f,entry,[command],port);
      assert.equal(r.code,1,r.stderr);
      assert.match(r.stderr,/No process was signaled/);
      assert.equal(server.listening,true);
    }
  }
  assert.equal(connections,0);
  const status=await run(f,'bin/daily.js',['status'],port);
  assert.equal(status.code,0,status.stderr);
  assert.match(status.stdout,/identity is unverified/);
  assert.doesNotMatch(status.stdout,/ONLINE|MCP Server:.*Active|Total Feed/);
  assert.equal(connections,1);
  assert.equal(bytes,0);
  const occupied=await run(f,'bin/daily.js',['start'],port);
  assert.equal(occupied.code,1,occupied.stderr);
  assert.match(occupied.stderr,/Port already occupied.*No existing process was changed/);
  assert.doesNotMatch(occupied.stdout,/Running at|Open http/);
  assert.equal(server.listening,true);
  assert.equal(fs.existsSync(f.dbPath),false);
});

for(const [entry,args] of [['bin/daily.js',[]],['bin/daily.js',['start']],['bin/daily.js',['serve']],['bin/daily',['start']]]){
  test('foreground entry '+entry+' '+(args[0]||'(default)')+' binds actual owned local viewer',async t=>{
    const f=fixture(t);
    const child=spawn(process.execPath,[path.join(__dirname,'..',entry),...args],{
      env:{...f.env,DAILY_PORT:'0'},stdio:['ignore','pipe','pipe']
    });
    let output='',err='';
    child.stderr.on('data',d=>err+=d);
    let closed=false;
    const finished=new Promise(resolve=>child.once('close',()=>{closed=true;resolve();}));
    t.after(async()=>{if(!closed){child.kill();await finished;}});
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('foreground fixture failed: '+err)),6000);
      child.once('error',e=>{clearTimeout(timer);reject(e);});
      child.once('close',()=>{clearTimeout(timer);reject(new Error('foreground exited early '+err));});
      child.stdout.on('data',d=>{
        output+=d;
        const m=output.match(/Open http:\/\/127\.0\.0\.1:(\d+) in your browser/);
        if(m){clearTimeout(timer);resolve(Number(m[1]));}
      });
    });
    assert.match(output,/task execution disabled/);
    assert.match(output,/Ctrl\+C/);
    const res=await fetch('http://127.0.0.1:'+port+'/');
    assert.equal(res.status,200);
    assert.equal(closed,false);
    assert.equal(fs.existsSync(f.dbPath),false);
    // Terminate only our directly spawned harmless foreground fixture.
    child.kill();
    await finished;
    assert.equal(closed,true);
  });
}

test('malformed port never interpreted as shell or opens a listener',async t=>{
  const f=fixture(t);
  for(const port of ['123abc','123;echo MARKER','65536','']){
    for(const command of ['start','status']){
      const r=await run(f,'bin/daily.js',[command],port);
      assert.notEqual(r.code,0);
      assert.match(r.stderr,/DAILY_PORT/);
      assert.doesNotMatch(r.stdout,/Running at|Open http/);
    }
  }
  assert.equal(fs.existsSync(f.dbPath),false);
});

test('historical direct alias placeholder actions fail explicitly, do not execute scripts',async t=>{
  const f=fixture(t);
  for(const cmd of ['watchdog','scan-repos']){
    const r=await run(f,'bin/daily',[cmd],3456);
    assert.equal(r.code,1);
    assert.match(r.stderr,/placeholder action unavailable/);
  }
  assert.equal(fs.existsSync(f.dbPath),false);
});
