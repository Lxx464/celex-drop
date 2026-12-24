import {test,after,before} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readdirSync,writeFileSync,readFileSync,mkdirSync,copyFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {encryptDrop,decryptDrop,createRequestKeys,requestPublicKey,requestPrivateKey,encryptRequestFile,decryptRequestFile,bundleZip} from '../public/encryption.mjs';
import net from 'node:net';
import http from 'node:http';
const password='private-test-password-2026';
// The server writes to the same database from another process, so wait for its locks instead of failing.
function openDb(data){const db=new DatabaseSync(path.join(data,'drop.sqlite'));db.exec('PRAGMA busy_timeout=5000');return db;}
// The server records a completed download just after sending the response, so a fast client can still see the previous state.
async function until(read,done){let value;for(let i=0;i<200;i++){value=await read();if(done(value))break;await new Promise(r=>setTimeout(r,10));}return value;}
// 409 means a one-time download is still being recorded; the caller asserts the final status.
const settled=send=>until(send,r=>r.status!==409);
const counted=read=>until(read,r=>r.downloads>0);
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
// Seed pre-upgrade rows directly, without restoring insecure creation routes.
function legacyGrant(data,{kind='share',fileId=null,label='Legacy',expired=false,receipt=false}={}){
  const token=randomBytes(32).toString('base64url'),id=randomUUID(),receiptToken=randomBytes(32).toString('base64url'),db=openDb(data);
  const hash=v=>createHash('sha256').update(v).digest('hex');
  try{
    db.prepare('INSERT INTO grants(id,hash,kind,file_id,label,created,expires,max_files,max_bytes) VALUES(?,?,?,?,?,?,?,?,?)').run(id,hash(token),kind,fileId,label,Date.now(),Date.now()+(expired?-100:3600000),1,8);
    if(receipt)db.prepare('INSERT INTO receipts(grant_id,hash) VALUES(?,?)').run(id,hash(receiptToken));
    return {id,token,receiptToken};
  }finally{db.close();}
}
test('legacy share links remain readable, isolated and revocable; plaintext link creation is retired',async()=>{
  assert.equal((await admin('/api/grants','POST',{kind:'share',fileId:ownerFile,hours:24})).status,410);
  const grant=legacyGrant(svc.data,{fileId:ownerFile});shareId=grant.id;shareToken=grant.token;
  assert.equal((await publicReq('/api/public/share',shareToken)).status,200);
  assert.equal((await req('/share')).headers.get('referrer-policy'),'same-origin');
  assert.equal((await publicReq('/api/public/request',shareToken)).status,404);
  const d=await req('/api/public/download',{method:'POST',headers:{Origin:base,'Content-Type':'application/x-www-form-urlencoded'},body:`token=${shareToken}`});
  assert.equal(d.status,200);assert.equal(await d.text(),'hello');
  assert.equal((await req('/api/public/download',{method:'POST',headers:{Origin:'https://else.example','Content-Type':'application/x-www-form-urlencoded'},body:`token=${shareToken}`})).status,403);
  const db=openDb(svc.data);try{assert.notEqual(db.prepare('SELECT hash FROM grants WHERE id=?').get(shareId).hash,shareToken);}finally{db.close();}
  assert.equal((await publicReq('/api/dashboard',shareToken)).status,401);
});
test('legacy request links cannot accept new plaintext, but existing private uploads remain',async()=>{
  const g=legacyGrant(svc.data,{kind:'request'});requestId=g.id;requestToken=g.token;
  assert.equal((await admin('/api/grants','POST',{kind:'request',hours:1,label:'Incoming',maxFiles:1,maxBytes:8})).status,410);
  const auth={Authorization:`Bearer ${requestToken}`};
  assert.equal((await publicReq('/api/public/share',requestToken)).status,404);
  assert.equal((await publicReq('/api/public/request',requestToken)).status,410);
  assert.equal((await upload('/api/public/upload','1234',auth)).status,410);
  assert.equal((await upload('/api/public/upload','x',{Authorization:`Bearer ${shareToken}`})).status,404);
  // A prior upload already in private storage must not be modified by the upgrade.
  const id=randomUUID(),db=openDb(svc.data);
  try{writeFileSync(path.join(svc.data,'files',id),'1234');db.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(id,'legacy.txt',4,Date.now(),Date.now()+3600000,requestId);}finally{db.close();}
  assert.equal(await (await admin('/api/file/'+id)).text(),'1234');
});
test('revoked and expired legacy links are blocked; owner deleting file invalidates share',async()=>{
  assert.equal((await admin('/api/grant/'+requestId,'DELETE')).status,200);
  assert.equal((await publicReq('/api/public/request',requestToken)).status,404);
  const g=legacyGrant(svc.data,{kind:'request',expired:true});
  assert.equal((await publicReq('/api/public/request',g.token)).status,404);
  assert.equal((await admin('/api/file/'+ownerFile,'DELETE')).status,200);
  assert.equal((await publicReq('/api/public/share',shareToken)).status,404);
});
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


test('raw anonymous inbox rejects plaintext even when opted in',async()=>{
  const local=await start(false,4,true);
  try{
    const b=local.base;assert.match(await fetch(b).then(r=>r.text()),/inbox-view/);assert.match(await fetch(b+'/admin').then(r=>r.text()),/login-form/);
    const send=(origin=b)=>fetch(b+'/api/inbox/upload',{method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream','X-File-Name':'inbox.txt'},body:'plaintext'});
    assert.equal((await send('https://evil.example')).status,403);assert.equal((await send()).status,410);
    assert.equal((await fetch(b+'/api/dashboard')).status,401);assert.equal(readdirSync(path.join(local.data,'files')).length,0);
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

const asFile=(value,name='file.txt')=>new File([value],name);
const encryptedSettings={MAX_FILE_BYTES:'8192',MAX_STORAGE_BYTES:'65536'};
function client(local){
  const b=local.base;
  const get=(route,t,unlock)=>fetch(b+route,{headers:{...(t?{Authorization:'Bearer '+t}:{}),...(unlock?{'X-Drop-Unlock':unlock}:{})}});
  const post=(route,t,body,origin=b,extra={})=>fetch(b+route,{method:'POST',headers:{Origin:origin,...(t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
  const send=(t,body,name='encrypted-drop.bin',route='/api/inbox/transfer/upload',extra={})=>fetch(b+route,{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name),...extra},body});
  const download=(token,file,unlock)=>fetch(b+'/api/public/download',{method:'POST',headers:{Origin:b,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token,...(file?{file}:{}),...(unlock?{unlock}:{})})});
  const begin=async(plan,options={},route='/api/inbox/transfer',auth={})=>{const r=await post(route,null,{hours:6,encrypted:true,keyCheck:plan.keyCheck,...options},b,auth);assert.equal(r.status,201);return (await r.json()).token;};
  const finish=async(t,route='/api/inbox/transfer/finish',auth={})=>{const r=await post(route,t,undefined,b,auth);assert.equal(r.status,200);return r.json();};
  const share=async(files,options={},kind='files')=>{const plan=await encryptDrop(files,kind),t=await begin(plan,options);assert.equal((await send(t,plan.file)).status,201);const r=await finish(t);return {...r,plan,t,share:secretOf(r.link),receipt:secretOf(r.receiptLink)};};
  const login=async()=>{const r=await post('/api/login',null,{password});assert.equal(r.status,200);return {Cookie:r.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':(await r.json()).csrf,Origin:b};};
  const request=async(label='Project files',route='/api/inbox/request',auth={},settings={})=>{
    const keys=await createRequestKeys(),r=await post(route,null,{hours:6,label,keyCheck:keys.keyCheck,...settings},b,auth);assert.equal(r.status,201);
    const links=await r.json();return {...links,keys,u:secretOf(links.uploadLink),c:secretOf(links.collectionLink),pub:await requestPublicKey(keys.publicKey,keys.keyCheck),priv:await requestPrivateKey(keys.privateKey,keys.keyCheck)};
  };
  return {get,post,send,download,begin,finish,share,login,request};
}
test('mandatory encryption seals multi-file transfers and rejects plaintext at every write route',async()=>{
  const local=await start(true,4,true,encryptedSettings);
  try{
    const c=client(local),p=await encryptDrop([asFile('hello','Grüße.txt'),asFile('world','Grüße.txt')],'files');
    const config=await (await c.get('/api/inbox')).json();assert.equal(config.maxTransfer,config.maxEncrypted);
    const create=body=>c.post('/api/inbox/transfer',null,body);
    for(const body of [{hours:1},{hours:1,encrypted:false},{hours:1,encrypted:true,keyCheck:'invalid'}])assert.equal((await create(body)).status,400);
    assert.equal((await c.post('/api/inbox/transfer',null,{hours:1,encrypted:true,keyCheck:p.keyCheck},'https://evil.example')).status,403);
    assert.equal((await c.post('/api/inbox/transfer',null,{hours:25,encrypted:true,keyCheck:p.keyCheck})).status,400);
    const empty=await c.begin(p);assert.equal((await c.post('/api/inbox/transfer/finish',empty)).status,400);
    const t=await c.begin(p);
    assert.equal((await c.get('/api/public/share',t)).status,404);
    assert.equal((await c.send(t,'hello','secret.txt')).status,400);
    assert.equal((await c.send(t,Buffer.alloc(64))).status,400);
    assert.equal(readdirSync(path.join(local.data,'files')).length,0);
    assert.equal((await c.send(t,p.file)).status,201);
    assert.equal((await c.send(t,p.file)).status,413);
    assert.equal((await c.get('/api/public/share',t)).status,404);
    const r=await c.finish(t),share=secretOf(r.link),receipt=secretOf(r.receiptLink);
    assert.equal(new Set([t,share,receipt]).size,3);
    assert.ok(Math.abs(r.expires-Date.now()-6*3600000)<1500);
    assert.deepEqual(await c.finish(t),r);
    assert.equal((await c.send(t,p.file)).status,409);
    assert.equal((await c.post('/api/inbox/transfer/finish',share)).status,404);
    assert.equal((await c.download(share,'all')).status,400);
    assert.equal((await c.get('/api/public/text',share)).status,404);
    assert.equal((await c.download(t)).status,404);
    const result=await decryptDrop(await (await c.download(share)).arrayBuffer(),p.key);
    assert.deepEqual(result.files.map(f=>[f.name,Buffer.from(f.data).toString()]),[['Grüße.txt','hello'],['Grüße (2).txt','world']]);
    assert.equal(Buffer.from(await bundleZip(result.files).arrayBuffer()).readUInt32LE(0),0x04034b50);
    const db=openDb(local.data);
    try{const id=db.prepare('SELECT grant_id FROM receipts WHERE hash=?').get(createHash('sha256').update(receipt).digest('hex')).grant_id;db.prepare('UPDATE grants SET expires=? WHERE id=?').run(Date.now()-100,id);}finally{db.close();}
    assert.equal((await c.get('/api/public/share',share)).status,404);assert.equal((await c.download(share)).status,404);
  }finally{await stop(local);}
});
test('encrypted transfer quotas reserve bytes across concurrent uploads and support admin revocation',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'1024',MAX_STORAGE_BYTES:'4096',MAX_INBOX_BYTES:'1024'});
  try{
    const c=client(local),p=await encryptDrop([asFile('x'.repeat(650))],'files'),a=await c.begin(p),b=await c.begin(p);
    const responses=await Promise.all([c.send(a,p.file),c.send(b,p.file)]);
    assert.equal(responses.filter(r=>r.status===201).length,1);assert.equal(responses.filter(r=>r.status===507).length,1);
    const t=responses[0].ok?a:b,r=await c.finish(t),auth=await c.login(),dash=await fetch(local.base+'/api/dashboard',{headers:auth}).then(r=>r.json());
    assert.equal(dash.files.length,1);const id=dash.files[0].source.slice('inbox:'.length);
    assert.equal((await fetch(local.base+'/api/grant/'+id,{method:'DELETE',headers:auth})).status,200);
    assert.equal((await c.get('/api/public/share',secretOf(r.link))).status,404);
    assert.equal((await c.post('/api/inbox/transfer/finish',t)).status,404);
  }finally{await stop(local);}
});
test('encrypted Request Drop separates encryption and retrieval keys, rejects raw uploads, isolates collections and closes',async()=>{
  const local=await start(true,4,true,encryptedSettings);
  try{
    const c=client(local);
    assert.equal((await c.post('/api/inbox/request',null,{hours:1})).status,400);
    const r=await c.request(),other=await c.request('Another request');
    assert.notEqual(r.u,r.c);assert.equal((await c.get('/api/public/share',r.u)).status,404);assert.equal((await c.get('/api/public/request',r.c)).status,404);
    let status=await (await c.get('/api/public/share',r.c)).json();assert.deepEqual(status.files,[]);assert.equal(status.encryptedCollection,true);assert.equal(status.accepting,true);
    const route='/api/public/upload',packet=await encryptRequestFile(asFile('secret','one.txt'),r.pub);
    assert.equal((await c.send(r.u,'secret','one.txt',route)).status,400);
    assert.equal((await c.send(r.u,Buffer.alloc(400),'encrypted-drop.bin',route)).status,400);
    assert.equal((await c.send(r.c,packet,packet.name,route)).status,404);
    const one=await c.send(r.u,packet,packet.name,route);assert.equal(one.status,201);const f=await one.json();
    const two=await c.send(other.u,await encryptRequestFile(asFile('other','other.txt'),other.pub),packet.name,route);assert.equal(two.status,201);const foreign=await two.json();
    const received=await (await c.get('/api/public/share',r.c)).json();assert.deepEqual(received.files,[{id:f.id,bytes:packet.size}]);assert.equal(received.keyCheck,r.keys.keyCheck);
    assert.equal((await c.download(r.c,foreign.id)).status,404);assert.equal((await c.download(other.c,f.id)).status,404);assert.equal((await c.download(r.u,f.id)).status,404);
    assert.equal((await c.download(r.c,'all')).status,400);
    const downloaded=await (await c.download(r.c,f.id)).arrayBuffer();
    const decoded=await decryptRequestFile(downloaded,r.priv);assert.equal(decoded.name,'one.txt');assert.equal(Buffer.from(decoded.data).toString(),'secret');
    await assert.rejects(decryptRequestFile(downloaded,other.priv));
    const db=openDb(local.data);
    try{const row=db.prepare('SELECT * FROM files WHERE id=?').get(f.id);assert.equal(row.name,'encrypted-drop.bin');const bytes=readFileSync(path.join(local.data,'files',f.id));assert.deepEqual(bytes,Buffer.from(downloaded));for(const value of ['one.txt','secret',r.keys.privateKey])assert.ok(!bytes.includes(Buffer.from(value)));
      const raw=JSON.stringify(db.prepare('SELECT * FROM request_crypto').all());assert.ok(!raw.includes(r.keys.privateKey)&&!raw.includes(r.keys.publicKey));
      assert.equal(db.prepare('SELECT id FROM grants WHERE hash=?').get(createHash('sha256').update(r.u).digest('hex')),undefined);
    }finally{db.close();}
    assert.equal((await c.post('/api/public/collect/close',r.u)).status,404);
    assert.equal((await c.post('/api/public/collect/close',r.c,undefined,'https://evil.example')).status,403);
    assert.equal((await c.post('/api/public/collect/close',r.c)).status,200);
    assert.equal((await c.send(r.u,packet,packet.name,route)).status,404);
    assert.equal((await (await c.get('/api/public/share',r.c)).json()).accepting,false);assert.equal((await c.download(r.c,f.id)).status,200);
  }finally{await stop(local);}
});
test('encrypted request quotas and public opt-in',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'1024',MAX_STORAGE_BYTES:'4096',MAX_INBOX_BYTES:'1024'});
  try{
    const c=client(local),r=await c.request(),packet=await encryptRequestFile(asFile('x'.repeat(400)),r.pub);
    const send=()=>c.send(r.u,packet,packet.name,'/api/public/upload');
    const responses=await Promise.all([send(),send()]);
    assert.equal(responses.filter(r=>r.status===201).length,1);assert.equal(responses.filter(r=>[413,507].includes(r.status)).length,1);
    assert.equal((await c.post('/api/inbox/upload')).status,410);
  }finally{await stop(local);}
  const disabled=await start(true,4,false,encryptedSettings);
  try{
    const c=client(disabled);assert.equal((await c.post('/api/inbox/request',null,{hours:1})).status,404);
    assert.equal((await c.post('/api/admin/request',null,{hours:1})).status,401);
    const r=await c.request('Admin request','/api/admin/request',await c.login(),{maxFiles:1,maxBytes:8192});
    const packet=await encryptRequestFile(asFile('admin receive'),r.pub);
    assert.equal((await c.send(r.u,packet,packet.name,'/api/public/upload')).status,201);
    assert.equal((await c.send(r.u,packet,packet.name,'/api/public/upload')).status,413);
  }finally{await stop(disabled);}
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

test('encrypted protected transfers isolate capabilities, password unlocks and receipts',async()=>{
  const local=await start(true,4,true,encryptedSettings);
  try{
    const c=client(local),pw='synthetic-drop-password',p=await encryptDrop([asFile('one')],'files');
    assert.equal((await c.post('/api/inbox/transfer',null,{hours:6,encrypted:true,keyCheck:p.keyCheck,password:'short'})).status,400);
    const r=await c.share([asFile('one','one.txt'),asFile('two','two.txt')],{password:pw});
    assert.equal(r.protected,true);assert.equal((await c.get('/api/public/share',r.share)).status,401);assert.equal((await c.download(r.share)).status,401);
    assert.equal((await c.get('/api/public/share',r.t)).status,404);assert.equal((await c.get('/api/public/share',r.receipt)).status,404);
    assert.equal((await c.get('/api/public/receipt',r.share)).status,404);assert.equal((await c.get('/api/public/receipt',r.t)).status,404);
    assert.equal((await c.post('/api/public/unlock',r.share,{password:'wrong'})).status,401);
    const {unlock}=await (await c.post('/api/public/unlock',r.share,{password:pw})).json();
    assert.equal((await c.get('/api/public/share',r.share,unlock)).status,200);
    assert.equal((await c.get('/api/public/share',r.share,unlock+'x')).status,401);
    assert.equal((await (await c.get('/api/public/receipt',r.receipt)).json()).downloads,0);
    const opened=await decryptDrop(await (await c.download(r.share,undefined,unlock)).arrayBuffer(),r.plan.key);
    assert.deepEqual(opened.files.map(f=>Buffer.from(f.data).toString()),['one','two']);
    assert.equal((await c.download(r.share,'invalid',unlock)).status,400);
    const other=await c.share([asFile('other')],{password:pw});assert.equal((await c.get('/api/public/share',other.share,unlock)).status,401);
    assert.equal((await counted(async()=>(await c.get('/api/public/receipt',r.receipt)).json())).downloads,1);
    const db=openDb(local.data);try{const secrets=db.prepare('SELECT * FROM share_passwords').all();assert.equal(secrets.length,2);assert.notDeepEqual(secrets[0].salt,secrets[1].salt);assert.equal(secrets[0].digest.length,32);}finally{db.close();}
    assert.equal((await c.post('/api/public/receipt/control',r.receipt,{action:'revoke'})).status,200);
    assert.equal((await c.download(r.share,undefined,unlock)).status,404);
  }finally{await stop(local);}
});
test('Text Drop is encrypted, literal UTF-8 and counted as envelope retrievals',async()=>{
  const local=await start(true,4,true,{MAX_FILE_BYTES:'131072',MAX_STORAGE_BYTES:'1048576'});
  try{
    const c=client(local),value='<script>alert(1)</script>\nGrüße';
    assert.equal((await c.post('/api/inbox/transfer',null,{hours:1,mode:'text'})).status,400);
    const r=await c.share([asFile(value,'text.txt')],{password:'text-drop-fixture'},'text');
    assert.equal((await c.get('/api/public/text',r.share)).status,401);
    const {unlock}=await (await c.post('/api/public/unlock',r.share,{password:'text-drop-fixture'})).json();
    assert.equal((await c.get('/api/public/text',r.share,unlock)).status,404);
    assert.deepEqual(await decryptDrop(await (await c.download(r.share,undefined,unlock)).arrayBuffer(),r.plan.key),{kind:'text',text:value});
    const counts=await counted(async()=>(await c.get('/api/public/receipt',r.receipt)).json());assert.equal(counts.downloads,1);assert.equal(counts.textViews,0);
    await assert.rejects(encryptDrop([asFile('x'.repeat(65537))],'text'),/too large/);
  }finally{await stop(local);}
});
test('One-Time Drop admits one concurrent encrypted retrieval and preserves scoped control',async()=>{
  const local=await start(true,4,true,encryptedSettings);
  try{
    const c=client(local),r=await c.share([asFile('one','one.txt'),asFile('two','two.txt')],{oneTime:true});
    assert.equal(r.oneTime,true);assert.equal((await c.download(r.share,'all')).status,400);
    assert.equal((await c.post('/api/public/receipt/control',r.share,{action:'delete'})).status,404);
    assert.equal((await c.post('/api/public/receipt/control',r.receipt,{action:'revoke'},'https://other.invalid')).status,403);
    const responses=await Promise.all([c.download(r.share),c.download(r.share),c.download(r.share)]);
    assert.equal(responses.filter(r=>r.status===200).length,1);assert.ok(responses.filter(r=>r.status!==200).every(r=>[409,410].includes(r.status)));
    assert.equal((await decryptDrop(await responses.find(r=>r.ok).arrayBuffer(),r.plan.key)).files.length,2);
    assert.equal((await until(()=>c.get('/api/public/share',r.share),v=>v.status===410)).status,410);
    assert.equal((await settled(()=>c.download(r.share))).status,410);
    const status=await (await c.get('/api/public/receipt',r.receipt)).json();assert.ok(status.consumed);assert.equal(status.downloads,1);
    const other=await c.share([asFile('other')]);assert.equal((await c.post('/api/public/receipt/control',r.receipt,{action:'delete'})).status,200);
    assert.equal((await (await c.get('/api/public/receipt',r.receipt)).json()).deleted,true);
    assert.equal((await c.get('/api/public/share',other.share)).status,200);
    const txt=await c.share([asFile('a note')],{oneTime:true},'text');assert.deepEqual(await decryptDrop(await (await c.download(txt.share)).arrayBuffer(),txt.plan.key),{kind:'text',text:'a note'});
    assert.equal((await settled(()=>c.download(txt.share))).status,410);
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
    const db=openDb(local.data);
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
    assert.equal((await settled(()=>dl(share,u))).status,410);
    const status=await (await get('/api/public/receipt',receipt)).json();assert.equal(status.downloads,1);assert.ok(status.consumed);assert.equal(status.keyCheck,undefined);
    assert.equal((await post('/api/public/receipt/control',receipt,{action:'delete'})).status,200);
    const invalid=await (await post('/api/inbox/transfer',null,{hours:1,encrypted:true,keyCheck:keyed.keyCheck})).json();
    assert.equal((await send(invalid.token,keyed.file.name,Buffer.alloc(64))).status,400);assert.equal((await post('/api/inbox/transfer/finish',invalid.token)).status,400);
  }finally{await stop(local);}
});

test('administrator shares are encrypted copies; their deletion never deletes the original; old receipts stay read-only',async()=>{
  const local=await start(true,4,false,encryptedSettings);
  try{
    const c=client(local),auth=await c.login(),b=local.base;
    const file=await (await fetch(b+'/api/upload',{method:'POST',headers:{...auth,'Content-Type':'application/octet-stream','X-File-Name':'owner.txt'},body:'owner file'})).json();
    const plan=await encryptDrop([asFile('owner file','owner.txt')],'files');
    const t=await c.begin(plan,{oneTime:true},'/api/admin/transfer',auth);
    assert.equal((await c.send(t,plan.file,plan.file.name,'/api/admin/transfer/upload',auth)).status,201);
    const r=await c.finish(t,'/api/admin/transfer/finish',auth),share=secretOf(r.link),receipt=secretOf(r.receiptLink);
    const decoded=await decryptDrop(await (await c.download(share)).arrayBuffer(),plan.key);assert.equal(Buffer.from(decoded.files[0].data).toString(),'owner file');
    assert.equal((await settled(()=>c.download(share))).status,410);
    assert.equal((await c.post('/api/public/receipt/control',receipt,{action:'delete'})).status,200);
    assert.equal(await (await fetch(b+'/api/file/'+file.id,{headers:auth})).text(),'owner file');
    const old=legacyGrant(local.data,{fileId:file.id,receipt:true});
    assert.equal((await c.post('/api/public/receipt/control',old.receiptToken,{action:'revoke'})).status,403);
    assert.equal((await c.get('/api/public/share',old.token)).status,200);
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
      const plan=await encryptDrop([asFile(Buffer.alloc(bytes,0x55),'stream.bin')],'files');
      const {token:t}=await (await post('/api/inbox/transfer',null,{hours:1,oneTime:true,encrypted:true,keyCheck:plan.keyCheck})).json();
      assert.equal((await fetch(b+'/api/inbox/transfer/upload',{method:'POST',headers:{Origin:b,Authorization:'Bearer '+t,'Content-Type':'application/octet-stream','X-File-Name':plan.file.name},body:plan.file})).status,201);
      const r=await (await post('/api/inbox/transfer/finish',t)).json();return {share:secretOf(r.link),receipt:secretOf(r.receiptLink),bytes:plan.file.size};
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
    assert.equal(dl.status,200);assert.equal((await dl.arrayBuffer()).byteLength,f.bytes);assert.equal((await counted(()=>receipt(f.receipt))).downloads,1);
    const uncertain=await make(16),db=openDb(local.data);
    // Simulate a process crash after a durable claim but before successful completion.
    db.prepare('UPDATE transfer_options SET claimed=1 WHERE grant_id=(SELECT grant_id FROM receipts WHERE hash=?)').run(createHash('sha256').update(uncertain.receipt).digest('hex'));db.close();
    const old=local.child;old.kill();await new Promise(resolve=>old.once('exit',resolve));
    local.child=spawn(process.execPath,['--max-old-space-size=32','--max-semi-space-size=1','server.mjs'],{env:{...process.env,...extra,PORT:new URL(b).port,HOST:'127.0.0.1',DATA_DIR:local.data,APP_ORIGIN:b,PUBLIC_ORIGIN:b,PUBLIC_LINKS_ENABLED:'1',PUBLIC_INBOX_ENABLED:'1',ADMIN_PASSWORD:password},stdio:'ignore'});
    for(let i=0;i<100;i++){try{if((await fetch(b+'/health')).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,25));}
    const view=await receipt(uncertain.receipt);assert.ok(view.consumed);assert.equal(view.inProgress,false);assert.equal(view.downloads,0);
    assert.equal((await fetch(b+'/api/public/share',{headers:{Authorization:'Bearer '+uncertain.share}})).status,410);
  }finally{await stop(local);}
});
test('legal pages and footer appear only with operator files and only on known hosts',async()=>{
  for(const p of ['/imprint','/privacy'])assert.equal((await req(p)).status,404);
  assert.doesNotMatch(await (await req('/share')).text(),/site-footer/);
  const legal=mkdtempSync(path.join(tmpdir(),'celex-legal-'));
  writeFileSync(path.join(legal,'imprint.html'),'<section lang="de"><h1>Impressum</h1><p>$& Example GmbH</p></section>');
  let local;
  try{
    local=await start(true,1,true,{LEGAL_DIR:legal});
    for(const p of ['/','/admin','/share','/receive','/receipt','/imprint']){
      const html=await (await fetch(local.base+p)).text();
      assert.match(html,/<a href="\/imprint" target="_blank" rel="noopener">Impressum<\/a>/,p);
      assert.doesNotMatch(html,/href="\/privacy"/,p);
    }
    const page=await fetch(local.base+'/imprint');
    assert.match(page.headers.get('content-type'),/^text\/html/);assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
    const html=await page.text();assert.ok(html.includes('<p>$& Example GmbH</p>'));assert.doesNotMatch(html,/<!-- /);
    assert.equal((await fetch(local.base+'/privacy')).status,404);
    const status=await new Promise((resolve,reject)=>http.get(local.base+'/imprint',{headers:{Host:'other.example'}},r=>{r.resume();resolve(r.statusCode);}).on('error',reject));
    assert.equal(status,404);
  }finally{if(local)await stop(local);rmSync(legal,{recursive:true,force:true});}
});
test('a reported link leads the administrator to its transfer, blocks it and deletes its files',async()=>{
  const local=await start(true,4,true,encryptedSettings);
  try{
    const c=client(local),admin=await c.login();
    const find=(token,route='/api/report',auth=admin)=>c.post(route,null,{token},local.base,auth);
    const drop=await c.share([asFile('bad','bad.txt')]),kept=await c.share([asFile('fine','fine.txt')]);
    const locked=await c.share([asFile('secret')],{password:'synthetic-drop-password'}),once=await c.share([asFile('once')],{oneTime:true});
    assert.equal((await find(drop.share,'/api/report',{})).status,401);
    assert.equal((await find(drop.share,'/api/report',{Cookie:admin.Cookie})).status,403);
    assert.equal((await find('invalid')).status,400);assert.equal((await find('A'.repeat(drop.share.length))).status,404);
    for(const token of [drop.share,drop.receipt,locked.share,once.share]){
      const r=await find(token);assert.equal(r.status,200);const v=await r.json();
      assert.equal(v.kind,'share');assert.equal(v.files,1);assert.equal(v.revoked,false);
    }
    assert.equal((await c.get('/api/public/share',drop.share)).status,200);
    const blocked=await (await find(drop.share,'/api/report/block')).json();
    assert.equal(blocked.revoked,true);assert.equal(blocked.files,1);assert.notEqual((await c.download(drop.share)).status,200);
    const removed=await (await find(drop.share,'/api/report/remove')).json();
    assert.equal(removed.revoked,true);assert.equal(removed.files,0);
    assert.notEqual((await c.get('/api/public/share',drop.share)).status,200);assert.notEqual((await c.download(drop.share)).status,200);
    assert.equal((await find(drop.share,'/api/report/remove')).status,200);
    assert.equal((await c.get('/api/public/share',kept.share)).status,200);
    // Upload and collection link of a request belong together.
    const request=await c.request();
    for(const token of [request.u,request.c])assert.equal((await (await find(token)).json()).kind,'request');
    assert.equal((await (await find(request.c,'/api/report/remove')).json()).revoked,true);
    assert.equal((await (await find(request.u)).json()).revoked,true);
  }finally{await stop(local);}
});
