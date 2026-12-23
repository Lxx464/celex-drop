import {test,after,before} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readdirSync,writeFileSync,readFileSync,mkdirSync,copyFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import net from 'node:net';
import http from 'node:http';
const password='private-test-password-2026';
async function freePort(){const s=net.createServer();return await new Promise((resolve,reject)=>{s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
async function start(enabled,concurrency=4,inbox=false,extra={}){const port=await freePort(),base=`http://127.0.0.1:${port}`,data=mkdtempSync(path.join(tmpdir(),'celex-test-'));let log='';const child=spawn(process.execPath,['--max-old-space-size=32','--max-semi-space-size=1','server.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',DATA_DIR:data,APP_ORIGIN:base,PUBLIC_LINKS_ENABLED:enabled?'1':'0',PUBLIC_INBOX_ENABLED:inbox?'1':'0',PUBLIC_ORIGIN:base,ADMIN_PASSWORD:password,MAX_FILE_BYTES:'32',MAX_STORAGE_BYTES:'100',MAX_CONCURRENT_UPLOADS:String(concurrency),...extra},stdio:['ignore','pipe','pipe']});child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok)return{base,data,child};}catch{}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,25));}child.kill();rmSync(data,{recursive:true,force:true});throw new Error('Server did not start: '+log);}
async function stop(s){s.child.kill();await new Promise(r=>s.child.once('exit',r));rmSync(s.data,{recursive:true,force:true});}
let svc,base,cookie,csrf,ownerFile,shareToken,requestToken,shareId,requestId;
before(async()=>{svc=await start(true);base=svc.base;});after(async()=>{if(svc)await stop(svc);});
function req(p,{method='GET',headers={},body}={}){return fetch(base+p,{method,headers,...(body===undefined?{}:{body})});}
function admin(p,method='GET',body){return req(p,{method,headers:{Cookie:cookie,Origin:base,'X-CSRF-Token':csrf,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});}
function upload(p,body,headers={},name='file.txt'){return req(p,{method:'POST',headers:{Origin:base,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name),...headers},body:Buffer.from(body)});}
function publicReq(p,t){return req(p,{headers:{Authorization:`Bearer ${t}`}});}
const secretOf=url=>new URL(url).hash.slice(1);
test('unauthenticated dashboard and upload blocked; static assets and health respond',async()=>{assert.equal((await req('/api/dashboard')).status,401);assert.equal((await upload('/api/upload','hello')).status,401);assert.equal((await req('/')).status,200);assert.equal((await req('/static/app.js')).status,200);assert.equal((await req('/static/../server.mjs')).status,404);assert.equal((await req('/api/public/share')).status,404);});
test('admin login checks origin/password, returns protected cookie; dashboard requires session',async()=>{const login=(pw,origin)=>req('/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({password:pw})});assert.equal((await login(password,'https://evil.example')).status,403);assert.equal((await login('wrong',base)).status,401);const r=await login(password,base);assert.equal(r.status,200);assert.match(r.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);cookie=r.headers.get('set-cookie').split(';')[0];csrf=(await r.json()).csrf;assert.equal((await admin('/api/dashboard')).status,200);assert.equal((await req('/api/session',{headers:{Cookie:cookie}})).status,200);assert.equal((await upload('/api/upload','hello',{Cookie:cookie})).status,403);assert.equal((await upload('/api/upload','hello',{Cookie:cookie,'X-CSRF-Token':csrf,Origin:'https://evil.example'})).status,403);});
test('owner upload, filename policy, invalid retention, file-size limit and download attachment',async()=>{const auth={Cookie:cookie,'X-CSRF-Token':csrf};assert.equal((await upload('/api/upload','a',auth,'../evil.txt')).status,400);assert.equal((await upload('/api/upload','a',{...auth,'X-Retention-Hours':'9999'})).status,400);assert.equal((await upload('/api/upload','x'.repeat(33),auth)).status,413);assert.equal((await upload('/api/upload','',auth)).status,411);const r=await upload('/api/upload','hello',auth,'Grüße.txt');assert.equal(r.status,201);ownerFile=(await r.json()).id;const d=await admin('/api/file/'+ownerFile);assert.equal(d.status,200);assert.match(d.headers.get('content-disposition'),/^attachment;/);assert.equal(d.headers.get('content-type'),'application/octet-stream');assert.equal(await d.text(),'hello');assert.equal((await req('/api/file/'+ownerFile)).status,401);assert.equal((await admin('/api/dashboard').then(r=>r.json())).used,5);assert.equal(readdirSync(path.join(svc.data,'files')).length,1);});
test('share link only permits file download; raw token is not in DB; expiry capped by file',async()=>{const r=await admin('/api/grants','POST',{kind:'share',fileId:ownerFile,hours:24});assert.equal(r.status,201);const grant=await r.json();shareId=grant.id;shareToken=secretOf(grant.link);assert.match(grant.link,/\/share#/);assert.equal((await publicReq('/api/public/share',shareToken)).status,200);assert.equal((await req('/share')).headers.get('referrer-policy'),'same-origin');assert.equal((await publicReq('/api/public/request',shareToken)).status,404);const d=await req('/api/public/download',{method:'POST',headers:{Origin:base,'Content-Type':'application/x-www-form-urlencoded'},body:`token=${shareToken}`});assert.equal(d.status,200);assert.equal(await d.text(),'hello');assert.equal((await req('/api/public/download',{method:'POST',headers:{Origin:'https://else.example','Content-Type':'application/x-www-form-urlencoded'},body:`token=${shareToken}`})).status,403);const db=new DatabaseSync(path.join(svc.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');const g=db.prepare('SELECT hash FROM grants WHERE id=?').get(shareId);assert.notEqual(g.hash,shareToken);assert.match(g.hash,/^[a-f0-9]{64}$/);db.close();assert.equal((await publicReq('/api/dashboard',shareToken)).status,401);});
test('external request checks type, quota and no ability to download; parallel count reservation',async()=>{const a=await admin('/api/grants','POST',{kind:'request',hours:1,label:'Incoming',maxFiles:1,maxBytes:8});assert.equal(a.status,201);const g=await a.json();requestId=g.id;requestToken=secretOf(g.link);const auth={Authorization:`Bearer ${requestToken}`};assert.equal((await publicReq('/api/public/share',requestToken)).status,404);assert.equal((await upload('/api/public/upload','123456789',auth)).status,413);assert.equal((await upload('/api/public/upload','x',{Authorization:`Bearer ${shareToken}`})).status,404);const res=await Promise.all([upload('/api/public/upload','1234',auth,'a.bin'),upload('/api/public/upload','5678',auth,'b.bin')]);assert.equal(res.filter(r=>r.status===201).length,1);assert.equal(res.filter(r=>r.status>=400).length,1);const q=await publicReq('/api/public/request',requestToken).then(r=>r.json());assert.equal(q.remainingFiles,0);assert.equal(q.remainingBytes,4);const dashboard=await admin('/api/dashboard').then(r=>r.json());assert.equal(dashboard.files.length,2);assert.equal(dashboard.files.find(f=>f.source===requestId).bytes,4);assert.equal((await upload('/api/public/upload','x',auth)).status,413);});
test('revoked and expired links are blocked; owner deleting file invalidates share',async()=>{assert.equal((await admin('/api/grant/'+requestId,'DELETE')).status,200);assert.equal((await publicReq('/api/public/request',requestToken)).status,404);const r=await admin('/api/grants','POST',{kind:'request',hours:1,label:'Expiry test',maxFiles:2,maxBytes:20});const g=await r.json(),t=secretOf(g.link);const db=new DatabaseSync(path.join(svc.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');db.prepare('UPDATE grants SET expires=? WHERE id=?').run(Date.now()-100,g.id);db.close();assert.equal((await publicReq('/api/public/request',t)).status,404);assert.equal((await admin('/api/file/'+ownerFile,'DELETE')).status,200);assert.equal((await publicReq('/api/public/share',shareToken)).status,404);});
test('global storage quota accounts for outstanding uploads',async()=>{const auth={Cookie:cookie,'X-CSRF-Token':csrf};const r=await Promise.all([1,2,3,4].map(i=>upload('/api/upload','x'.repeat(32),auth,`quota${i}.dat`)));assert.equal(r.filter(x=>x.status===201).length,3);assert.equal(r.filter(x=>x.status===507).length,1);assert.equal((await admin('/api/dashboard').then(r=>r.json())).used,100);});
test('logout invalidates session; public mode defaults off',async()=>{assert.equal((await admin('/api/logout','POST')).status,200);assert.equal((await admin('/api/dashboard')).status,401);const local=await start(false);try{const p=await fetch(local.base+'/receive');assert.equal(p.status,404);const r=await fetch(local.base+'/api/public/request');assert.equal(r.status,404);assert.equal((await fetch(local.base+'/api/inbox')).status,404);assert.match(await fetch(local.base).then(r=>r.text()),/login-form/);}finally{await stop(local);}});

test('configured two-upload limit rejects a third in-flight upload',async()=>{
  const local=await start(false,2);let pending=[];
  try {
    const login=await fetch(local.base+'/api/login',{method:'POST',headers:{Origin:local.base,'Content-Type':'application/json'},body:JSON.stringify({password})});
    assert.equal(login.status,200);const c=login.headers.get('set-cookie').split(';')[0],csrfValue=(await login.json()).csrf;
    const headers={Cookie:c,Origin:local.base,'X-CSRF-Token':csrfValue,'Content-Type':'application/octet-stream','Content-Length':4,'X-File-Name':'slow.bin'};
    const hold=()=>{let resolve,reject;const result=new Promise((a,b)=>{resolve=a;reject=b;});const request=http.request(local.base+'/api/upload',{method:'POST',headers},response=>{response.resume();response.on('end',()=>resolve(response.statusCode));});request.on('error',reject);request.write('x');return{request,result};};
    pending=[hold(),hold()];await new Promise(r=>setTimeout(r,150));
    const third=await fetch(local.base+'/api/upload',{method:'POST',headers:{Cookie:c,Origin:local.base,'X-CSRF-Token':csrfValue,'Content-Type':'application/octet-stream','X-File-Name':'third.bin'},body:'test'});
    assert.equal(third.status,429);for(const h of pending)h.request.end('xxx');assert.deepEqual(await Promise.all(pending.map(h=>h.result)),[201,201]);
  }finally{for(const h of pending)h.request.destroy();await stop(local);}
});


test('opt-in anonymous inbox is upload-only, bounded and separate from link permissions',async()=>{
  const local=await start(false,4,true);
  try {
    const {base}=local;
    const home=await fetch(base).then(r=>r.text());assert.match(home,/inbox-view/);assert.doesNotMatch(home,/href="\/admin"/);
    assert.match(await fetch(base+'/admin').then(r=>r.text()),/login-form/);
    assert.deepEqual(await fetch(base+'/api/inbox').then(r=>r.json()),{maxFile:25,retentionHours:24,adminAtSameOrigin:true});
    const send=(n,origin=base)=>fetch(base+'/api/inbox/upload',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-File-Name':'inbox.txt','X-Retention-Hours':'720'},body:'x'.repeat(n)});
    assert.equal((await send(1,'https://evil.example')).status,403);
    assert.equal((await send(26)).status,413);
    const responses=await Promise.all([send(20),send(20)]);
    const ok=responses.find(r=>r.status===201);
    assert.ok(ok);assert.deepEqual(await ok.json(),{ok:true});
    assert.equal(responses.filter(r=>r.status===507).length,1);
    assert.equal((await fetch(base+'/api/dashboard')).status,401);
    assert.equal((await fetch(base+'/api/public/request')).status,404);
    const db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    const f=db.prepare("SELECT * FROM files WHERE source='inbox'").get();db.close();
    assert.equal(f.bytes,20);assert.ok(Math.abs((f.expires-f.created)-86400000)<1000);
    assert.equal((await fetch(base+'/api/file/'+f.id)).status,401);
    assert.equal((await fetch(base+'/api/file/'+f.id,{method:'DELETE',headers:{Origin:base}})).status,401);
    const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password})});
    const cookie=login.headers.get('set-cookie').split(';')[0];const csrf=(await login.json()).csrf;
    const dash=await fetch(base+'/api/dashboard',{headers:{Cookie:cookie}}).then(r=>r.json());
    assert.equal(dash.files.length,1);assert.equal(dash.files[0].source,'inbox');
    const privateUpload=await fetch(base+'/api/upload',{method:'POST',headers:{Cookie:cookie,Origin:base,'X-CSRF-Token':csrf,'Content-Type':'application/octet-stream','X-File-Name':'private.txt'},body:'x'.repeat(32)});
    assert.equal(privateUpload.status,201);
    assert.equal((await fetch(base+'/api/file/'+f.id,{headers:{Cookie:cookie}})).status,200);
  }finally{await stop(local);}
});


test('Celex brand fonts and original signet are served locally with font CSP',async()=>{
  const local=await start(false);
  try {
    const home=await fetch(local.base);
    assert.match(home.headers.get('content-security-policy'),/font-src 'self'/);
    for(const name of ['inter-brand-regular.woff2','inter-brand-bold.woff2','martian-mono-875.woff2']){
      const r=await fetch(local.base+'/static/fonts/'+name);
      assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'font/woff2');
      assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0,4).toString(),'wOF2');
    }
    const signet=await fetch(local.base+'/static/icon.svg').then(r=>r.text());
    assert.equal((signet.match(/<circle /g)||[]).length,9);assert.match(signet,/#E1FF24/);
    for(const name of ['OFL-inter.txt','OFL-martian-mono.txt']) assert.match(await fetch(local.base+'/static/fonts/'+name).then(r=>r.text()),/SIL OPEN FONT LICENSE/);
  }finally{await stop(local);}
});

test('anonymous multi-file transfers create one sealed, expiring link with isolated downloads and a valid ZIP',async()=>{
  const local=await start(true,4,true);
  try{
    const b=local.base,form={'Content-Type':'application/x-www-form-urlencoded',Origin:b};
    const create=(hours=24,origin=b)=>fetch(b+'/api/inbox/transfer',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({hours})});
    const post=(route,t)=>fetch(b+route,{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t}});
    const send=(t,name,contents)=>fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name)},body:contents});
    const info=t=>fetch(b+'/api/public/share',{headers:{Authorization:'Bearer '+t}});
    const download=(t,file)=>fetch(b+'/api/public/download',{method:'POST',headers:form,body:new URLSearchParams({token:t,file})});
    const finish=t=>post('/api/inbox/transfer/finish',t);
    const settings=await fetch(b+'/api/inbox').then(r=>r.json());
    assert.equal(settings.sharing,true);assert.equal(settings.maxTransfer,25);assert.equal(settings.maxFiles,20);assert.doesNotMatch(await fetch(b).then(r=>r.text()),/href="\/admin"/);
    assert.equal((await create(24,'https://evil.example')).status,403);assert.equal((await create(25)).status,400);
    const empty=(await (await create()).json()).token;assert.equal((await finish(empty)).status,400);
    const r=await create(6);assert.equal(r.status,201);const {token:t}=await r.json();
    assert.equal((await info(t)).status,404);assert.equal((await send(t,'../a','a')).status,400);
    const first=await send(t,'Grüße.txt','hello');assert.equal(first.status,201);const a=await first.json();
    const second=await send(t,'Grüße.txt','world');assert.equal(second.status,201);const file2=await second.json();
    assert.equal((await info(t)).status,404);assert.equal((await download(t,a.id)).status,404);
    const other=(await (await create()).json()).token;const third=await send(other,'private.txt','no');assert.equal(third.status,201);const foreign=await third.json();
    assert.equal((await send(t,'too much','x'.repeat(16))).status,507);
    assert.equal((await finish(other)).status,200);
    const final=await finish(t);assert.equal(final.status,200);const result=await final.json();
    assert.equal(result.count,2);const shared=secretOf(result.link);assert.notEqual(shared,t);assert.notEqual(secretOf(result.receiptLink),shared);assert.ok(Math.abs((result.expires-Date.now())-6*3600000)<1500);
    assert.deepEqual(await (await finish(t)).json(),result);
    assert.equal((await send(t,'late.txt','x')).status,409);
    assert.equal((await download(shared,foreign.id)).status,404);assert.equal((await download(t,a.id)).status,404);assert.equal((await finish(shared)).status,404);
    assert.equal((await fetch(b+'/api/dashboard')).status,401);
    const metadata=await (await info(shared)).json();assert.deepEqual(new Set(metadata.files.map(f=>f.id)),new Set([a.id,file2.id]));
    assert.equal(await (await download(shared,a.id)).text(),'hello');
    assert.equal(await (await download(shared,file2.id)).text(),'world');
    const zip=await download(shared,'all');assert.equal(zip.status,200);assert.equal(zip.headers.get('content-type'),'application/zip');
    const zipBytes=Buffer.from(await zip.arrayBuffer());
    const end=zipBytes.length-22;assert.equal(zipBytes.readUInt32LE(end),0x06054b50);assert.equal(zipBytes.readUInt16LE(end+10),2);
    let at=zipBytes.readUInt32LE(end+16);const names=[],values=[];
    for(let i=0;i<2;i++){
      assert.equal(zipBytes.readUInt32LE(at),0x02014b50);
      const n=zipBytes.readUInt16LE(at+28),offset=zipBytes.readUInt32LE(at+42),bytes=zipBytes.readUInt32LE(at+24);
      names.push(zipBytes.subarray(at+46,at+46+n).toString());assert.equal(zipBytes.readUInt32LE(offset),0x04034b50);
      const start=offset+30+zipBytes.readUInt16LE(offset+26);values.push(zipBytes.subarray(start,start+bytes).toString());
      // Known CRC32 values for "hello" and "world", independent of implementation.
      assert.equal(zipBytes.readUInt32LE(at+16),values.at(-1)==='hello'?0x3610a686:0x3a771143);
      at+=46+n;
    }
    assert.deepEqual(new Set(values),new Set(['hello','world']));assert.deepEqual(new Set(names),new Set(['Grüße.txt','Grüße (2).txt']));
    const db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    const g=db.prepare("SELECT id,hash FROM grants WHERE kind='share' AND hash<>'' AND file_id IS NULL ORDER BY used_bytes DESC").get();
    assert.notEqual(g.hash,t);
    db.prepare('UPDATE grants SET expires=? WHERE id=?').run(Date.now()-100,g.id);db.close();
    assert.equal((await info(shared)).status,404);
    assert.equal((await download(shared,'all')).status,404);
  }finally{await stop(local);}
});

test('public transfer mode shares the existing public storage quota and admin revocation',async()=>{
  const local=await start(true,4,true);
  try{
    const b=local.base,headers={Origin:b,'Content-Type':'application/json'};
    const create=async()=>await (await fetch(b+'/api/inbox/transfer',{method:'POST',headers,body:'{"hours":1}'})).json();
    const a=await create(),c=await create();
    const send=(t)=>fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':'file.bin'},body:'x'.repeat(20)});
    const responses=await Promise.all([send(a.token),send(c.token)]);
    assert.equal(responses.filter(r=>r.status===201).length,1);assert.equal(responses.filter(r=>r.status===507).length,1);
    const token=responses[0].status===201?a.token:c.token;
    const finalized=await fetch(b+'/api/inbox/transfer/finish',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+token}});assert.equal(finalized.status,200);const shared=secretOf((await finalized.json()).link);
    const login=await fetch(b+'/api/login',{method:'POST',headers,body:JSON.stringify({password})});
    const auth={Cookie:login.headers.get('set-cookie').split(';')[0],Origin:b,'X-CSRF-Token':(await login.json()).csrf};
    const dash=await fetch(b+'/api/dashboard',{headers:auth}).then(r=>r.json());
    assert.equal(dash.files.length,1);const id=dash.files[0].source.slice('inbox:'.length);
    assert.equal((await fetch(b+'/api/grant/'+id,{method:'DELETE',headers:auth})).status,200);
    assert.equal((await fetch(b+'/api/public/share',{headers:{Authorization:'Bearer '+shared}})).status,404);
    assert.equal((await fetch(b+'/api/inbox/transfer/finish',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+token}})).status,404);
  }finally{await stop(local);}
});

test('public Request Drop separates sender and private collection permissions, supports close and expiry',async()=>{
  const local=await start(true,4,true);
  try{
    const b=local.base,headers={Origin:b,'Content-Type':'application/json'};
    const create=(label='Project files',hours=6,origin=b)=>fetch(b+'/api/inbox/request',{method:'POST',headers:{...headers,Origin:origin},body:JSON.stringify({hours,label})});
    const bearer=t=>({Authorization:'Bearer '+t});
    const info=(p,t)=>fetch(b+'/api/public/'+p,{headers:bearer(t)});
    const send=(t,name,contents)=>fetch(b+'/api/public/upload',{method:'POST',headers:{Origin:b,...bearer(t),'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name)},body:contents});
    const download=(t,file)=>fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:t,file})});
    const close=(t,origin=b)=>fetch(b+'/api/public/collect/close',{method:'POST',headers:{Origin:origin,...bearer(t)}});
    assert.equal((await create('x',25)).status,400);assert.equal((await create('x',1,'https://evil.example')).status,403);
    const response=await create();assert.equal(response.status,201);const r=await response.json(),u=secretOf(r.uploadLink),c=secretOf(r.collectionLink);
    assert.notEqual(u,c);assert.match(r.uploadLink,/\/receive#/);assert.match(r.collectionLink,/\/share#/);
    assert.equal((await info('share',u)).status,404);assert.equal((await info('request',c)).status,404);
    const empty=await (await info('share',c)).json();assert.deepEqual(empty.files,[]);assert.equal(empty.collection,true);assert.equal(empty.accepting,true);
    assert.equal((await download(c,'all')).status,404);assert.equal((await send(c,'no.txt','bad')).status,404);
    const f=await send(u,'one.txt','one');assert.equal(f.status,201);const first=await f.json();
    assert.equal((await send(u,'two.txt','two')).status,201);
    const separate=await (await create('Another request')).json(),other=secretOf(separate.uploadLink),otherC=secretOf(separate.collectionLink);
    const file=await (await send(other,'other.txt','other')).json();
    assert.equal((await download(c,file.id)).status,404);assert.equal((await download(otherC,first.id)).status,404);assert.equal((await download(u,first.id)).status,404);
    const received=await (await info('share',c)).json();assert.equal(received.files.length,2);assert.equal(await (await download(c,first.id)).text(),'one');assert.equal((await download(c,'all')).headers.get('content-type'),'application/zip');
    assert.equal((await close(u)).status,404);assert.equal((await close(c,'https://evil.example')).status,403);assert.equal((await close(c)).status,200);
    assert.equal((await send(u,'late.txt','late')).status,404);assert.equal((await info('share',c).then(r=>r.json())).accepting,false);assert.equal(await (await download(c,first.id)).text(),'one');
    const db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM grants WHERE hash=? OR hash=?").get(u,c).n,0);
    const ids=db.prepare("SELECT upload_id,collect_id FROM public_requests JOIN grants ON grants.id=public_requests.collect_id WHERE label='Project files'").get();
    assert.ok(db.prepare('SELECT * FROM files WHERE id=? AND source=?').get(first.id,'inbox:'+ids.upload_id));
    db.prepare('UPDATE grants SET expires=? WHERE id=?').run(Date.now()-100,ids.collect_id);db.close();
    assert.equal((await info('share',c)).status,404);assert.equal((await download(c,first.id)).status,404);
  }finally{await stop(local);}
});

test('public Request Drop applies the existing anonymous quota and requires opt-in',async()=>{
  const local=await start(true,4,true);
  try{
    const b=local.base,headers={Origin:b,'Content-Type':'application/json'};
    const r=await fetch(b+'/api/inbox/request',{method:'POST',headers,body:'{"hours":1}'}).then(r=>r.json());
    const u=secretOf(r.uploadLink);
    const send=(n)=>fetch(b+'/api/public/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+u,'Content-Type':'application/octet-stream','X-File-Name':'file.bin'},body:'x'.repeat(n)});
    assert.equal((await send(26)).status,413);
    const uploads=await Promise.all([send(20),send(20)]);assert.equal(uploads.filter(r=>r.status===201).length,1);assert.equal(uploads.filter(r=>r.status===507).length,1);
    const old=await fetch(b+'/api/inbox/upload',{method:'POST',headers:{Origin:b,'Content-Type':'application/octet-stream','X-File-Name':'file.bin'},body:'123456'});
    assert.equal(old.status,507);
  }finally{await stop(local);}
  const disabled=await start(true);
  try{assert.equal((await fetch(disabled.base+'/api/inbox/request',{method:'POST',headers:{Origin:disabled.base,'Content-Type':'application/json'},body:'{"hours":1}'})).status,404);}finally{await stop(disabled);}
});

test('administrator can opt into a shorter password from a private file; default remains strict',async()=>{
  const d=mkdtempSync(path.join(tmpdir(),'celex-password-')),file=path.join(d,'password');const chosen="a'$#\\;b. 9";
  writeFileSync(file,chosen,{mode:0o600});
  try{
    await assert.rejects(start(false,4,false,{ADMIN_PASSWORD_FILE:file,ADMIN_PASSWORD_MIN_LENGTH:'16'}),/ADMIN_PASSWORD must be 16/);
    const local=await start(false,4,false,{ADMIN_PASSWORD_FILE:file,ADMIN_PASSWORD_MIN_LENGTH:'8'});
    try{
      const login=p=>fetch(local.base+'/api/login',{method:'POST',headers:{Origin:local.base,'Content-Type':'application/json'},body:JSON.stringify({password:p})});
      assert.equal((await login(password)).status,401);assert.equal((await login(chosen)).status,200);
      assert.equal((await fetch(local.base+'/static/.admin-password')).status,404);
    }finally{await stop(local);}
  }finally{rmSync(d,{recursive:true,force:true});}
});

test('QR module is local, usable and licensed',async()=>{
  const r=await req('/static/vendor/qrcode.mjs');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/javascript/);
  const {default:qrcode}=await import('../public/vendor/qrcode.mjs');const qr=qrcode(0,'M');qr.addData('https://drop.example.com/share#'+'a'.repeat(43),'Byte');qr.make();
  assert.ok(qr.getModuleCount()>21);assert.equal(qr.isDark(0,0),true);assert.equal(qr.isDark(1,1),false);
  assert.match(await req('/static/vendor/qrcode-LICENSE.txt').then(r=>r.text()),/MIT License/);
});

test('password helper accepts special characters without putting a password into .env',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'celex-password-helper-'));
  try{
    for(const dir of ['scripts','bin','data'])mkdirSync(path.join(root,dir));
    copyFileSync('scripts/change-password.sh',path.join(root,'scripts/change-password.sh'));
    writeFileSync(path.join(root,'bin','docker'),'#!/bin/sh\nexit 0\n',{mode:0o700});
    const config=path.join(root,'.env');
    writeFileSync(config,'ADMIN_PASSWORD=old-test-value\nPUID=1000\n');
    const chosen="a'$#\\;b. 9";
    const run=(args,input)=>spawnSync('bash',[path.join(root,'scripts/change-password.sh'),...args],{env:{...process.env,PATH:path.join(root,'bin')+':'+process.env.PATH},input,encoding:'utf8'});
    assert.notEqual(run([],chosen+'\n'+chosen+'\n').status,0);
    assert.match(readFileSync(config,'utf8'),/^ADMIN_PASSWORD=/);
    const result=run(['--allow-short'],chosen+'\n'+chosen+'\n');
    assert.equal(result.status,0,result.stderr);
    const env=readFileSync(config,'utf8');assert.ok(!env.includes(chosen));assert.ok(!env.includes('old-test-value'));assert.match(env,/PUID=1000/);assert.match(env,/ADMIN_PASSWORD_MIN_LENGTH=8/);
    const secret=path.join(root,'data','.admin-password');assert.equal(readFileSync(secret,'utf8'),chosen);assert.equal(statSync(secret).mode&0o777,0o600);
    assert.ok(!result.stdout.includes(chosen));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('protected file transfers isolate sender, recipient and receipt capabilities and track completed responses',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'128',MAX_STORAGE_BYTES:'512'});
  try{
    const b=local.base,pw='synthetic-drop-password';
    const get=(route,t,unlock)=>fetch(b+route,{headers:{Authorization:'Bearer '+t,...(unlock?{'X-Drop-Unlock':unlock}:{})}});
    const post=(route,t,body)=>fetch(b+route,{method:'POST',headers:{Origin:b,...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const send=(t,name,contents)=>fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':name},body:contents});
    const download=(token,file,unlock)=>fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token,file,...(unlock?{unlock}:{})})});
    assert.equal((await post('/api/inbox/transfer',null,{hours:6,password:'short'})).status,400);
    const {token:t}=await (await post('/api/inbox/transfer',null,{hours:6,password:pw})).json();
    const a=await (await send(t,'one.txt','one')).json(),f2=await (await send(t,'two.txt','two')).json();
    const result=await (await post('/api/inbox/transfer/finish',t)).json(),share=secretOf(result.link),receipt=secretOf(result.receiptLink);
    assert.equal(result.protected,true);assert.equal(new Set([t,share,receipt]).size,3);
    assert.equal((await get('/api/public/share',share)).status,401);
    assert.equal((await download(share,'all')).status,401);
    assert.equal((await download(share,a.id)).status,401);
    assert.equal((await post('/api/inbox/transfer/finish',share)).status,404);
    assert.equal((await send(share,'x.txt','x')).status,404);
    assert.equal((await get('/api/public/share',t)).status,404);
    assert.equal((await get('/api/public/receipt',share)).status,404);
    assert.equal((await get('/api/public/receipt',t)).status,404);
    assert.equal((await get('/api/public/share',receipt)).status,404);
    assert.equal((await post('/api/public/unlock',share,{password:'wrong'})).status,401);
    const u=await (await post('/api/public/unlock',share,{password:pw})).json();assert.ok(u.unlock);
    assert.equal((await get('/api/public/share',share,u.unlock)).status,200);
    assert.equal((await get('/api/public/share',share,u.unlock+'x')).status,401);
    assert.equal((await get('/api/public/receipt',receipt)).status,200);
    assert.equal((await (await get('/api/public/receipt',receipt)).json()).downloads,0);
    assert.equal(await (await download(share,a.id,u.unlock)).text(),'one');
    const zip=await download(share,'all',u.unlock);assert.equal(zip.status,200);assert.equal(Buffer.from(await zip.arrayBuffer()).readUInt32LE(0),0x04034b50);
    const info=await (await get('/api/public/receipt',receipt)).json();assert.equal(info.downloads,2);assert.ok(info.lastDownload>Date.now()-10000);
    assert.equal((await download(share,'not-a-file',u.unlock)).status,404);
    const other=await (await post('/api/inbox/transfer',null,{hours:1,password:pw})).json();await send(other.token,'other.txt','other');
    const otherFinal=await (await post('/api/inbox/transfer/finish',other.token)).json();
    assert.equal((await get('/api/public/share',secretOf(otherFinal.link),u.unlock)).status,401);
    assert.equal((await (await get('/api/public/receipt',receipt)).json()).downloads,2);
    const db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    try{
      const secrets=db.prepare('SELECT * FROM share_passwords').all();assert.equal(secrets.length,2);
      assert.equal(secrets[0].digest.length,32);assert.notDeepEqual(secrets[0].salt,secrets[1].salt);
      const raw=JSON.stringify(db.prepare('SELECT * FROM grants').all())+JSON.stringify(db.prepare('SELECT * FROM transfer_private').all())+JSON.stringify(db.prepare('SELECT * FROM receipts').all());
      for(const value of [t,share,receipt,pw])assert.ok(!raw.includes(value));
      assert.equal(db.prepare('SELECT id FROM grants WHERE hash=?').get(createHash('sha256').update(share).digest('hex')),undefined,'Older versions must not recognize protected link tokens');
      const id=db.prepare('SELECT id FROM grants WHERE used_files=2').get().id;
      db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(id);
      assert.equal((await download(share,f2.id,u.unlock)).status,404);
      assert.equal((await (await get('/api/public/receipt',receipt)).json()).revoked,true);
    }finally{db.close();}
  }finally{await stop(local);}
});

test('Text Drop respects byte and file quotas, UTF-8, protection, and distinct text view counts',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'128',MAX_STORAGE_BYTES:'512'});
  try{
    const b=local.base,pw='text-drop-fixture';const post=(route,t,body)=>fetch(b+route,{method:'POST',headers:{Origin:b,...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const get=(route,t,unlock)=>fetch(b+route,{headers:{Authorization:'Bearer '+t,...(unlock?{'X-Drop-Unlock':unlock}:{})}});
    const send=(t,body)=>fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':'text.txt'},body});
    const {token:t}=await (await post('/api/inbox/transfer',null,{hours:1,mode:'text',password:pw})).json();
    assert.equal((await send(t,'x'.repeat(129))).status,413);
    const value='<script>alert(1)</script>\nGrüße';
    assert.equal((await send(t,value)).status,201);assert.equal((await send(t,'extra')).status,413);
    const result=await (await post('/api/inbox/transfer/finish',t)).json();assert.equal(result.text,true);
    const share=secretOf(result.link),receipt=secretOf(result.receiptLink);
    assert.equal((await get('/api/public/text',share)).status,401);
    const {unlock}=await (await post('/api/public/unlock',share,{password:pw})).json();
    assert.equal((await (await get('/api/public/share',share,unlock)).json()).text,true);
    const text=await get('/api/public/text',share,unlock);assert.match(text.headers.get('content-type'),/^application\/json/);assert.equal((await text.json()).text,value);
    const counts=await (await get('/api/public/receipt',receipt)).json();assert.equal(counts.textViews,1);assert.equal(counts.downloads,0);assert.ok(counts.lastTextView);
    const invalid=await (await post('/api/inbox/transfer',null,{hours:1,mode:'text'})).json();
    assert.equal((await send(invalid.token,Buffer.from([0xff,0xff]))).status,201);assert.equal((await post('/api/inbox/transfer/finish',invalid.token)).status,400);
    const regular=await (await post('/api/inbox/transfer',null,{hours:1})).json();assert.equal((await send(regular.token,'regular')).status,201);
    const regularShare=secretOf((await (await post('/api/inbox/transfer/finish',regular.token)).json()).link);
    assert.equal((await get('/api/public/text',regularShare)).status,404);
    assert.equal((await get('/api/public/receipt',receipt)).status,200);
  }finally{await stop(local);}
});

test('One-Time Drop seals the entire transfer, admits only one concurrent retrieval and retains a private control receipt',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'256',MAX_STORAGE_BYTES:'2048'});
  try{
    const b=local.base;
    const get=(route,t)=>fetch(b+route,{headers:{Authorization:'Bearer '+t}});
    const post=(route,t,body,origin=b)=>fetch(b+route,{method:'POST',headers:{Origin:origin,...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const send=(t,name,contents)=>fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':name},body:contents});
    const dl=(t,file)=>fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:t,...(file?{file}:{})})});
    const create=async(oneTime=true,mode='files')=>(await (await post('/api/inbox/transfer',null,{hours:6,oneTime,mode})).json()).token;
    const finish=async(t)=>await (await post('/api/inbox/transfer/finish',t)).json();
    const t=await create(),a=await (await send(t,'one.txt','one')).json();await send(t,'two.txt','two');
    const result=await finish(t),share=secretOf(result.link),receipt=secretOf(result.receiptLink);
    assert.equal(result.oneTime,true);
    assert.equal((await (await get('/api/public/share',share)).json()).oneTime,true);
    assert.equal((await dl(share,a.id)).status,400);
    assert.equal((await post('/api/public/receipt/control',share,{action:'delete'})).status,404);
    assert.equal((await post('/api/public/receipt/control',receipt,{action:'revoke'},'https://other.invalid')).status,403);
    const responses=await Promise.all([dl(share,'all'),dl(share,'all'),dl(share,'all')]);
    assert.equal(responses.filter(r=>r.status===200).length,1);assert.ok(responses.filter(r=>r.status!==200).every(r=>[409,410].includes(r.status)));
    const zip=responses.find(r=>r.ok);assert.equal(Buffer.from(await zip.arrayBuffer()).readUInt32LE(0),0x04034b50);
    assert.equal((await get('/api/public/share',share)).status,410);
    assert.equal((await dl(share,'all')).status,410);
    const status=await (await get('/api/public/receipt',receipt)).json();assert.ok(status.consumed);assert.equal(status.downloads,1);assert.equal(status.control,true);
    const other=await create(false);await send(other,'other.txt','other');const o=await finish(other),oShare=secretOf(o.link),oReceipt=secretOf(o.receiptLink);
    assert.equal((await post('/api/public/receipt/control',receipt,{action:'delete'})).status,200);
    assert.equal((await (await get('/api/public/receipt',receipt)).json()).deleted,true);
    assert.equal((await get('/api/public/share',oShare)).status,200);
    assert.equal(await (await dl(oShare)).text(),'other');
    assert.equal((await post('/api/public/receipt/control',oReceipt,{action:'revoke'})).status,200);
    assert.equal((await get('/api/public/share',oShare)).status,404);
    assert.equal((await post('/api/public/receipt/control',oReceipt,{action:'delete'})).status,200);
    const txt=await create(true,'text');await send(txt,'text.txt','a note');const tr=await finish(txt),ts=secretOf(tr.link),rr=secretOf(tr.receiptLink);
    assert.equal((await (await get('/api/public/share',ts)).json()).text,true);
    assert.equal((await (await get('/api/public/text',ts)).json()).text,'a note');
    assert.equal((await dl(ts)).status,410);assert.equal((await (await get('/api/public/receipt',rr)).json()).textViews,1);
    const db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    try{
      assert.equal(db.prepare('SELECT id FROM grants WHERE hash=?').get(createHash('sha256').update(share).digest('hex')),undefined);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM files WHERE name IN (?,?,?)').get('one.txt','two.txt','other.txt').n,0);
    }finally{db.close();}
  }finally{await stop(local);}
});

test('Encrypted Drop stores only opaque envelopes, separates the key and receipt, and combines with protection and single use',async()=>{
  const {encryptDrop,decryptDrop}=await import('../public/encryption.mjs');
  const local=await start(true,4,true,{MAX_FILE_BYTES:'8192',MAX_STORAGE_BYTES:'65536'});
  try{
    const b=local.base,keyed=await encryptDrop([new File(['private file contents'],'private-name.txt')],'files'),data=Buffer.from(await keyed.file.arrayBuffer());
    const post=(route,t,body)=>fetch(b+route,{method:'POST',headers:{Origin:b,...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const get=(route,t,u)=>fetch(b+route,{headers:{Authorization:'Bearer '+t,...(u?{'X-Drop-Unlock':u}:{})}});
    const send=(t,name,contents)=>fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':name},body:contents});
    const dl=(t,u,file)=>fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:t,...(u?{unlock:u}:{}),...(file?{file}:{})})});
    assert.equal((await post('/api/inbox/transfer',null,{hours:1,encrypted:true,keyCheck:'invalid'})).status,400);
    const password='test-encrypted-password';
    const {token:t}=await (await post('/api/inbox/transfer',null,{hours:1,oneTime:true,encrypted:true,keyCheck:keyed.keyCheck,password})).json();
    assert.equal((await send(t,'private-name.txt',data)).status,400);
    assert.equal((await send(t,keyed.file.name,data)).status,201);
    assert.equal((await send(t,keyed.file.name,data)).status,413);
    const r=await (await post('/api/inbox/transfer/finish',t)).json(),share=secretOf(r.link),receipt=secretOf(r.receiptLink);
    assert.equal(r.encrypted,true);assert.ok(!r.link.includes(keyed.key));assert.equal(r.files[0].name,'encrypted-drop.bin');
    assert.equal((await get('/api/public/share',share)).status,401);
    assert.equal((await dl(share)).status,401);
    const u=(await (await post('/api/public/unlock',share,{password})).json()).unlock;
    const m=await (await get('/api/public/share',share,u)).json();assert.equal(m.keyCheck,keyed.keyCheck);assert.equal(m.encrypted,true);assert.equal(m.files,undefined);assert.equal(m.text,undefined);
    assert.equal((await get('/api/public/text',share,u)).status,404);
    assert.equal((await dl(share,u,'all')).status,400);
    const db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    try{
      const files=db.prepare('SELECT * FROM files').all();assert.equal(files.length,1);assert.equal(files[0].name,'encrypted-drop.bin');
      const stored=readFileSync(path.join(local.data,'files',files[0].id));assert.deepEqual(stored,data);
      for(const value of [keyed.key,'private file contents','private-name.txt'])assert.ok(!stored.includes(Buffer.from(value)));
      const rows=JSON.stringify(db.prepare('SELECT * FROM transfer_options').all());assert.ok(!rows.includes(keyed.key));
      assert.equal(db.prepare('SELECT id FROM grants WHERE hash=?').get(createHash('sha256').update(share).digest('hex')),undefined);
    }finally{db.close();}
    assert.equal((await get('/api/public/share',receipt)).status,404);
    assert.equal((await get('/api/public/receipt',share)).status,404);
    const response=await dl(share,u);assert.equal(response.status,200);const decoded=await decryptDrop(await response.arrayBuffer(),keyed.key);
    assert.equal(decoded.files[0].name,'private-name.txt');assert.equal(Buffer.from(decoded.files[0].data).toString(),'private file contents');
    assert.equal((await dl(share,u)).status,410);
    const status=await (await get('/api/public/receipt',receipt)).json();assert.equal(status.downloads,1);assert.ok(status.consumed);assert.equal(status.keyCheck,undefined);
    assert.equal((await post('/api/public/receipt/control',receipt,{action:'delete'})).status,200);
    const invalid=await (await post('/api/inbox/transfer',null,{hours:1,encrypted:true,keyCheck:keyed.keyCheck})).json();
    await send(invalid.token,keyed.file.name,Buffer.alloc(64));assert.equal((await post('/api/inbox/transfer/finish',invalid.token)).status,400);
  }finally{await stop(local);}
});

test('new administrator receipts can revoke but not delete original files; older receipts remain read-only',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'256',MAX_STORAGE_BYTES:'2048'});
  try{
    const b=local.base,login=await fetch(b+'/api/login',{method:'POST',headers:{Origin:b,'Content-Type':'application/json'},body:JSON.stringify({password})});
    const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf,auth={Origin:b,Cookie:cookie,'X-CSRF-Token':csrf};
    const file=await (await fetch(b+'/api/upload',{method:'POST',headers:{...auth,'Content-Type':'application/octet-stream','X-File-Name':'owner.txt'},body:'owner file'})).json();
    const grant=async(oneTime=false)=>await (await fetch(b+'/api/grants',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({kind:'share',fileId:file.id,hours:1,oneTime})})).json();
    const control=(t,action)=>fetch(b+'/api/public/receipt/control',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify({action})});
    const g=await grant(),t=secretOf(g.receiptLink);
    assert.equal((await control(t,'delete')).status,403);assert.equal((await control(t,'revoke')).status,200);
    assert.equal((await fetch(b+'/api/file/'+file.id,{headers:{Cookie:cookie}})).status,200);
    const legacy=await grant(),r=secretOf(legacy.receiptLink),db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    db.prepare('DELETE FROM transfer_options WHERE grant_id=?').run(legacy.id);db.close();
    assert.equal((await control(r,'revoke')).status,403);assert.equal((await fetch(b+'/api/public/share',{headers:{Authorization:'Bearer '+secretOf(legacy.link)}})).status,200);
    const once=await grant(true),share=secretOf(once.link);
    const retrieve=()=>fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:share})});
    assert.equal(await (await retrieve()).text(),'owner file');assert.equal((await retrieve()).status,410);
    assert.equal((await fetch(b+'/api/file/'+file.id,{headers:{Cookie:cookie}})).status,200);
  }finally{await stop(local);}
});

test('single-use interrupted streams release their claim; interrupted process claims fail closed after restart',async()=>{
  const extra={MAX_FILE_BYTES:String(12*1024**2),MAX_STORAGE_BYTES:String(64*1024**2)};
  const local=await start(true,2,true,extra);
  try{
    const b=local.base;
    const post=(route,t,body)=>fetch(b+route,{method:'POST',headers:{Origin:b,...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const receipt=t=>fetch(b+'/api/public/receipt',{headers:{Authorization:'Bearer '+t}}).then(r=>r.json());
    const make=async(bytes)=>{
      const {token:t}=await (await post('/api/inbox/transfer',null,{hours:1,oneTime:true})).json();
      assert.equal((await fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':'stream.bin'},body:Buffer.alloc(bytes,0x55)})).status,201);
      const r=await (await post('/api/inbox/transfer/finish',t)).json();return {share:secretOf(r.link),receipt:secretOf(r.receiptLink)};
    };
    const f=await make(10*1024**2),body=new URLSearchParams({token:f.share}).toString();
    await new Promise((resolve,reject)=>{
      const req=http.request(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)}},res=>{assert.equal(res.statusCode,200);res.destroy();resolve();});
      req.on('error',reject);req.end(body);
    });
    let r;
    for(let i=0;i<100;i++){r=await receipt(f.receipt);if(!r.inProgress)break;await new Promise(resolve=>setTimeout(resolve,10));}
    assert.equal(r.inProgress,false);assert.equal(r.downloads,0);assert.equal(r.consumed,null);
    const dl=await fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body});
    assert.equal(dl.status,200);assert.equal((await dl.arrayBuffer()).byteLength,10*1024**2);assert.equal((await receipt(f.receipt)).downloads,1);
    const uncertain=await make(16),db=new DatabaseSync(path.join(local.data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');
    // Simulate a process crash after a durable claim but before successful completion.
    db.prepare('UPDATE transfer_options SET claimed=1 WHERE grant_id=(SELECT grant_id FROM receipts WHERE hash=?)').run(createHash('sha256').update(uncertain.receipt).digest('hex'));db.close();
    const old=local.child;old.kill();await new Promise(resolve=>old.once('exit',resolve));
    local.child=spawn(process.execPath,['--max-old-space-size=32','--max-semi-space-size=1','server.mjs'],{env:{...process.env,...extra,PORT:new URL(b).port,HOST:'127.0.0.1',DATA_DIR:local.data,APP_ORIGIN:b,PUBLIC_ORIGIN:b,PUBLIC_LINKS_ENABLED:'1',PUBLIC_INBOX_ENABLED:'1',ADMIN_PASSWORD:password},stdio:'ignore'});
    for(let i=0;i<100;i++){try{if((await fetch(b+'/health')).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,25));}
    const view=await receipt(uncertain.receipt);assert.ok(view.consumed);assert.equal(view.inProgress,false);assert.equal(view.downloads,0);
    assert.equal((await fetch(b+'/api/public/share',{headers:{Authorization:'Bearer '+uncertain.share}})).status,410);
  }finally{await stop(local);}
});
