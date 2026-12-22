import http from 'node:http';
import { createHash, randomBytes, randomUUID, scryptSync, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readdirSync, unlinkSync, renameSync, statSync, createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.umask(0o077);
const env = process.env;
const root = path.dirname(fileURLToPath(import.meta.url));
function intEnv(name, fallback, min, max) {
  const n = Number(env[name] ?? fallback);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`Invalid ${name}`);
  return n;
}
function origin(value, name) {
  const u = new URL(value);
  if (!['http:', 'https:'].includes(u.protocol) || u.origin !== value) throw new Error(`${name} must be an origin without trailing slash`);
  if (u.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error(`${name} requires HTTPS outside loopback`);
  return u;
}
const APP = origin(env.APP_ORIGIN || 'http://127.0.0.1:8787', 'APP_ORIGIN');
const PUBLIC = env.PUBLIC_LINKS_ENABLED === '1' ? origin(env.PUBLIC_ORIGIN || '', 'PUBLIC_ORIGIN') : null;
// An open inbox is opt-in and independent from token-based links.
const INBOX = env.PUBLIC_INBOX_ENABLED === '1' ? origin(env.PUBLIC_ORIGIN || APP.origin, 'PUBLIC_ORIGIN') : null;
if ((env.ADMIN_PASSWORD || '').length < 16 || (env.ADMIN_PASSWORD || '').length > 256) throw new Error('ADMIN_PASSWORD must be 16–256 chars');
const salt = randomBytes(32);
const passwordHash = scryptSync(env.ADMIN_PASSWORD, salt, 32);
const scryptAsync = promisify(scrypt);
const maxFile = intEnv('MAX_FILE_BYTES', 200 * 1024 ** 2, 1, 10 * 1024 ** 3);
const maxStorage = intEnv('MAX_STORAGE_BYTES', 2 * 1024 ** 3, maxFile, 1024 ** 4);
const maxInbox = intEnv('MAX_INBOX_BYTES', Math.max(1, Math.min(256 * 1024 ** 2, Math.floor(maxStorage / 4))), 1, maxStorage);
const maxInboxFile = Math.min(maxInbox, maxFile);
const inboxFileLimit = 50;
const maxUploads = intEnv('MAX_CONCURRENT_UPLOADS', 2, 1, 4);
const dataDir = path.resolve(env.DATA_DIR || path.join(root, 'data'));
const blobs = path.join(dataDir, 'files');
mkdirSync(blobs, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(dataDir, 'drop.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, name TEXT NOT NULL, bytes INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, source TEXT);
CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('share','request')), file_id TEXT REFERENCES files(id) ON DELETE CASCADE,
 label TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, max_files INTEGER NOT NULL DEFAULT 0, max_bytes INTEGER NOT NULL DEFAULT 0, used_files INTEGER NOT NULL DEFAULT 0, used_bytes INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS file_expiry ON files(expires);`);
const now = () => Date.now();
const token = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const blobPath = (id) => path.join(blobs, id);
const getFile = (id) => idPattern.test(id) ? db.prepare('SELECT * FROM files WHERE id=? AND expires>?').get(id, now()) : null;
const getGrant = (t, kind) => PUBLIC && validToken(t) ? db.prepare('SELECT * FROM grants WHERE hash=? AND kind=? AND revoked=0 AND expires>?').get(hash(t), kind, now()) : null;
function removeFile(id) {
  if (!idPattern.test(id)) return;
  try { unlinkSync(blobPath(id)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  db.prepare('DELETE FROM files WHERE id=?').run(id);
}
// Recovery touches only our generated UUID blobs and temporary files, never outside the dedicated directory.
for (const name of readdirSync(blobs)) {
  if (name.endsWith('.part') && idPattern.test(name.slice(0, -5))) unlinkSync(path.join(blobs, name));
  else if (idPattern.test(name) && !db.prepare('SELECT 1 FROM files WHERE id=?').get(name)) unlinkSync(blobPath(name));
}
function cleanup() {
  for (const { id } of db.prepare('SELECT id FROM files WHERE expires<=?').all(now())) {
    try { removeFile(id); } catch { console.error('Cleanup failed for a Celex Drop file'); }
  }
  db.prepare('DELETE FROM grants WHERE expires<?').run(now() - 7 * 86400000);
  for (const [k,v] of sessions) if (v.expires<=now()) sessions.delete(k);
  for (const [k,v] of rate) if (v.until<=now()) rate.delete(k);
}
const sessions = new Map(), rate = new Map(), pending = new Map();
let reservedBytes = 0, activeUploads = 0, activeLogins = 0;
let inboxReservedBytes = 0, inboxActiveUploads = 0;
cleanup(); setInterval(cleanup, 60000).unref();
const cookieName = APP.protocol === 'https:' ? '__Host-celex_session' : 'celex_session';
class HttpError extends Error { constructor(status, msg) { super(msg); this.status=status; } }
function fail(status,msg) { throw new HttpError(status,msg); }
function security(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
}
function json(res,status,body) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(body)); }
function sameOrigin(req, expected) { if (req.headers.origin!==expected.origin) fail(403,'Ungültiger Ursprung.'); }
function matchHost(req, expected) { if (!expected || req.headers.host!==expected.host) fail(404,'Nicht gefunden.'); }
function auth(req) {
  const c=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  const session=validToken(c)&&sessions.get(hash(c));
  if (!session || session.expires<=now()) fail(401,'Bitte anmelden.');
  return {session,key:hash(c)};
}
function adminWrite(req) {
  sameOrigin(req,APP); const a=auth(req);
  if (req.headers['x-csrf-token']!==a.session.csrf) fail(403,'Ungültiger CSRF-Token.');
  return a;
}
function setCookie(res,value,maxAge) { res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${APP.protocol==='https:'?'; Secure':''}`); }
function throttle(key, max, duration) {
  let r=rate.get(key); if (!r||r.until<=now()) { if(rate.size>=4096) fail(429,'Zu viele Anfragen.'); r={hits:0,until:now()+duration};rate.set(key,r); }
  if (++r.hits>max) fail(429,'Zu viele Anfragen. Bitte später erneut versuchen.');
}
async function readBody(req,max=8192) {
  const arr=[]; let bytes=0;
  for await (const chunk of req) { bytes+=chunk.length; if(bytes>max) fail(413,'Anfrage zu groß.'); arr.push(chunk); }
  return Buffer.concat(arr).toString('utf8');
}
async function bodyJson(req) {
  if (req.headers['content-type']?.split(';')[0]!=='application/json') fail(415,'JSON erwartet.');
  let b; try { b=JSON.parse(await readBody(req)); } catch(e) { if(e instanceof HttpError) throw e; fail(400,'Ungültige JSON-Daten.'); }
  if (!b || typeof b!=='object' || Array.isArray(b)) fail(400,'Ungültige Daten.'); return b;
}
function bounded(value,min,max,label) { if(!Number.isSafeInteger(value)||value<min||value>max) fail(400,`Ungültiger Wert: ${label}.`); return value; }
function safeName(raw) {
  if (typeof raw!=='string') fail(400,'Dateiname fehlt.');
  let n; try { n=decodeURIComponent(raw).normalize('NFC'); } catch { fail(400,'Ungültiger Dateiname.'); }
  if (!n || n.length>180 || /[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/u.test(n) || n==='.' || n==='..') fail(400,'Ungültiger Dateiname.');
  return n;
}
function bearer(req) { const m=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||''); return m?.[1]; }
function grantOr404(t,kind) { const g=getGrant(t,kind); if(!g) fail(404,'Link ungültig, abgelaufen oder widerrufen.'); return g; }
function used() { return Number(db.prepare('SELECT COALESCE(SUM(bytes),0) AS n FROM files').get().n); }
function publicInfo(g) { return {id:g.id,kind:g.kind,label:g.label,created:g.created,expires:g.expires,revoked:Boolean(g.revoked),max_files:g.max_files,max_bytes:g.max_bytes,used_files:g.used_files,used_bytes:g.used_bytes,file_id:g.file_id}; }
async function upload(req, grant=null, inbox=false) {
  if(req.headers['content-type']!=='application/octet-stream') fail(415,'Binärdatei erwartet.');
  const bytes=Number(req.headers['content-length']);
  if(!Number.isSafeInteger(bytes)||bytes<1) fail(411,'Dateigröße fehlt oder Datei ist leer.');
  if(bytes>(inbox?maxInboxFile:maxFile)) fail(413,'Datei überschreitet das Größenlimit.');
  const name=safeName(req.headers['x-file-name']);
  const retention=inbox ? 86400000 : grant ? 7*86400000 : bounded(Number(req.headers['x-retention-hours']||168),1,720,'Speicherdauer')*3600000;
  if(activeUploads>=maxUploads) fail(429,'Zu viele laufende Uploads.');
  if(db.prepare('SELECT COUNT(*) AS n FROM files').get().n+activeUploads>=2000) fail(507,'Dateianzahl-Limit erreicht.');
  if(used()+reservedBytes+bytes>maxStorage) fail(507,'Speicherlimit erreicht.');
  if(inbox){
    const q=db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS bytes FROM files WHERE source='inbox'").get();
    if(q.n+inboxActiveUploads>=inboxFileLimit||q.bytes+inboxReservedBytes+bytes>maxInbox) fail(507,'Der öffentliche Eingang ist voll. Bitte später erneut versuchen.');
  }
  const p=grant ? (pending.get(grant.id)||{files:0,bytes:0}):null;
  if(grant&&(grant.used_files+p.files+1>grant.max_files||grant.used_bytes+p.bytes+bytes>grant.max_bytes)) fail(413,'Upload-Limit dieses Links erreicht.');
  if(p){p.files++;p.bytes+=bytes;pending.set(grant.id,p);}
  activeUploads++; reservedBytes+=bytes;
  if(inbox){inboxActiveUploads++;inboxReservedBytes+=bytes;}
  const id=randomUUID(), part=blobPath(id)+'.part';
  let actual=0, moved=false;
  try {
    const meter=new Transform({highWaterMark:16*1024, transform(chunk,enc,cb){actual+=chunk.length; if(actual>bytes||actual>maxFile) cb(new HttpError(413,'Datei zu groß.')); else cb(null,chunk);}});
    await pipeline(req,meter,createWriteStream(part,{mode:0o600,flags:'wx',highWaterMark:16*1024}));
    if(actual!==bytes) fail(400,'Unvollständiger Upload.');
    if(grant){
      const current=db.prepare('SELECT * FROM grants WHERE id=? AND revoked=0 AND expires>?').get(grant.id,now());
      if(!current||current.used_files+1>current.max_files||current.used_bytes+bytes>current.max_bytes) fail(409,'Upload-Link ist nicht mehr verfügbar.');
    }
    renameSync(part,blobPath(id)); moved=true;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(id,name,bytes,now(),now()+retention,inbox?'inbox':grant?.id||null);
      if(grant) db.prepare('UPDATE grants SET used_files=used_files+1,used_bytes=used_bytes+? WHERE id=?').run(bytes,grant.id);
      db.exec('COMMIT');
    } catch(e){db.exec('ROLLBACK');throw e;}
    return {id,name,bytes};
  } catch(e) {
    try{unlinkSync(moved?blobPath(id):part);}catch{}
    throw e;
  } finally {
    activeUploads--;reservedBytes-=bytes;
    if(inbox){inboxActiveUploads--;inboxReservedBytes-=bytes;}
    if(p){p.files--;p.bytes-=bytes;if(!p.files)pending.delete(grant.id);}
  }
}
function download(res,f) {
  if(!f) fail(404,'Datei nicht verfügbar.');
  let s; try{s=statSync(blobPath(f.id));}catch{fail(404,'Datei nicht verfügbar.');}
  if(!s.isFile()||s.size!==f.bytes) fail(404,'Datei nicht verfügbar.');
  const safe=f.name.replace(/[^\x20-\x7e]|["\\]/g,'_');
  const utf=encodeURIComponent(f.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':f.bytes,'Content-Disposition':`attachment; filename="${safe}"; filename*=UTF-8''${utf}`});
  const stream=createReadStream(blobPath(f.id));stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
}
const staticFiles=new Map([['/static/app.js',['app.js','text/javascript; charset=utf-8']],['/static/style.css',['style.css','text/css; charset=utf-8']],['/static/icon.svg',['icon.svg','image/svg+xml']],
  ...['inter-brand-regular.woff2','inter-brand-bold.woff2','martian-mono-875.woff2'].map(name=>[`/static/fonts/${name}`,[`fonts/${name}`,'font/woff2']]),
  ...['OFL-inter.txt','OFL-martian-mono.txt'].map(name=>[`/static/fonts/${name}`,[`fonts/${name}`,'text/plain; charset=utf-8']])]);
function staticResponse(res,name,type) { res.writeHead(200,{'Content-Type':type});createReadStream(path.join(root,'public',name)).on('error',()=>res.destroy()).pipe(res); }
const server=http.createServer(async(req,res)=>{
  security(res);
  try {
    // Never use forwarding headers for authentication or target-origin checks.
    if(!req.url.startsWith('/')||req.url.startsWith('//')) fail(400,'Ungültige Anfrage.');
    const url=new URL(req.url,'http://localhost'); const p=url.pathname, method=req.method;
    if(method==='GET'&&p==='/health') return json(res,200,{ok:true});
    if(method==='GET'&&staticFiles.has(p)) { if(req.headers.host!==APP.host&&req.headers.host!==PUBLIC?.host&&req.headers.host!==INBOX?.host) fail(404,'Nicht gefunden.'); return staticResponse(res,...staticFiles.get(p)); }
    if(method==='GET'&&p==='/'&&INBOX&&req.headers.host===INBOX.host) return staticResponse(res,'inbox.html','text/html; charset=utf-8');
    if(p==='/api/inbox'||p==='/api/inbox/upload') {
      matchHost(req,INBOX);
      if(method==='GET'&&p==='/api/inbox') return json(res,200,{maxFile:maxInboxFile,retentionHours:24,adminAtSameOrigin:INBOX.host===APP.host});
      if(method==='POST'&&p==='/api/inbox/upload') {
        sameOrigin(req,INBOX);throttle('inbox',30,60000);await upload(req,null,true);
        return json(res,201,{ok:true});
      }
      fail(404,'Nicht gefunden.');
    }
    if(p==='/share'||p==='/receive'||p.startsWith('/api/public/')) {
      matchHost(req,PUBLIC);
      if(method==='GET'&&(p==='/share'||p==='/receive')) {
        // Same-origin form POST downloads need a non-opaque Origin. Fragments are not sent as referrers.
        if(p==='/share') res.setHeader('Referrer-Policy','same-origin');
        return staticResponse(res,'public.html','text/html; charset=utf-8');
      }
      // Token authorization is independent from admin cookies. No CORS is offered.
      if(method==='GET'&&p==='/api/public/share') { const g=grantOr404(bearer(req),'share'); const f=getFile(g.file_id||''); if(!f) fail(404,'Datei nicht verfügbar.'); return json(res,200,{name:f.name,bytes:f.bytes,expires:Math.min(f.expires,g.expires)}); }
      if(method==='POST'&&p==='/api/public/download') { sameOrigin(req,PUBLIC); if(req.headers['content-type']?.split(';')[0]!=='application/x-www-form-urlencoded') fail(415,'Ungültige Anfrage.');const params=new URLSearchParams(await readBody(req,256)); const g=grantOr404(params.get('token'),'share'); return download(res,getFile(g.file_id||'')); }
      if(method==='GET'&&p==='/api/public/request') { const g=grantOr404(bearer(req),'request'); return json(res,200,{label:g.label,expires:g.expires,remainingFiles:Math.max(0,g.max_files-g.used_files),remainingBytes:Math.max(0,g.max_bytes-g.used_bytes),maxFile}); }
      if(method==='POST'&&p==='/api/public/upload') { sameOrigin(req,PUBLIC); const g=grantOr404(bearer(req),'request'); throttle('upload:'+g.id,30,60000); return json(res,201,await upload(req,g)); }
      fail(404,'Nicht gefunden.');
    }
    matchHost(req,APP);
    if(method==='GET'&&(p==='/'||p==='/admin')) return staticResponse(res,'index.html','text/html; charset=utf-8');
    if(method==='POST'&&p==='/api/login') {
      sameOrigin(req,APP);throttle('login',15,60000);
      const b=await bodyJson(req);const password=typeof b.password==='string'?b.password:'';
      if(password.length>256)fail(400,'Ungültige Eingabe.');if(activeLogins>=1)fail(429,'Bitte später erneut versuchen.');
      activeLogins++;let candidate;try{candidate=await scryptAsync(password,salt,32);}finally{activeLogins--;}
      if(!timingSafeEqual(candidate,passwordHash)) fail(401,'Falsches Passwort.');
      if(sessions.size>=64)fail(429,'Zu viele aktive Sitzungen.');const t=token(), csrf=token();sessions.set(hash(t),{csrf,expires:now()+12*3600000});setCookie(res,t,43200);return json(res,200,{csrf});
    }
    if(method==='GET'&&p==='/api/session') { const a=auth(req);return json(res,200,{csrf:a.session.csrf}); }
    if(method==='GET'&&p==='/api/dashboard') {
      auth(req);const files=db.prepare('SELECT * FROM files WHERE expires>? ORDER BY created DESC').all(now());const grants=db.prepare('SELECT * FROM grants WHERE expires>? ORDER BY created DESC').all(now()).map(publicInfo);
      return json(res,200,{files,grants,used:used(),limit:maxStorage,maxFile,publicEnabled:Boolean(PUBLIC),inboxEnabled:Boolean(INBOX)});
    }
    if(method==='GET'&&p.startsWith('/api/file/')) {auth(req);return download(res,getFile(p.slice('/api/file/'.length)));}
    if(method==='POST'&&p==='/api/logout') {const a=adminWrite(req);sessions.delete(a.key);setCookie(res,'',0);return json(res,200,{ok:true});}
    if(method==='POST'&&p==='/api/upload') {adminWrite(req);return json(res,201,await upload(req));}
    if(method==='DELETE'&&p.startsWith('/api/file/')) {adminWrite(req);const f=getFile(p.slice('/api/file/'.length));if(!f)fail(404,'Datei nicht verfügbar.');removeFile(f.id);return json(res,200,{ok:true});}
    if(method==='POST'&&p==='/api/grants') {
      adminWrite(req);if(!PUBLIC)fail(403,'Externe Links sind deaktiviert.');const b=await bodyJson(req);
      if(!['share','request'].includes(b.kind))fail(400,'Ungültiger Linktyp.');
      const expires=now()+bounded(b.hours,1,168,'Gültigkeit')*3600000;
      let file=null, label='', count=0, bytes=0;
      if(b.kind==='share'){file=getFile(b.fileId||'');if(!file)fail(404,'Datei nicht verfügbar.');label=file.name;}
      else {label=typeof b.label==='string'?b.label.trim():'';if(!label||label.length>100||/[\x00-\x1f\x7f]/.test(label))fail(400,'Bitte gültigen Namen eingeben.');count=bounded(b.maxFiles,1,20,'Dateianzahl');bytes=bounded(b.maxBytes,1,maxStorage,'Gesamtgröße');}
      if(db.prepare('SELECT COUNT(*) AS n FROM grants WHERE expires>? AND revoked=0').get(now()).n>=100)fail(429,'Zu viele aktive Links.');
      const t=token(), id=randomUUID(), end=file?Math.min(expires,file.expires):expires;
      db.prepare('INSERT INTO grants(id,hash,kind,file_id,label,created,expires,max_files,max_bytes) VALUES(?,?,?,?,?,?,?,?,?)').run(id,hash(t),b.kind,file?.id||null,label,now(),end,count,bytes);
      return json(res,201,{id,link:`${PUBLIC.origin}/${b.kind==='share'?'share':'receive'}#${t}`,expires:end});
    }
    if(method==='DELETE'&&p.startsWith('/api/grant/')) {adminWrite(req);const id=p.slice('/api/grant/'.length);if(!idPattern.test(id))fail(404,'Link nicht gefunden.');const result=db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(id);if(!result.changes)fail(404,'Link nicht gefunden.');return json(res,200,{ok:true});}
    fail(404,'Nicht gefunden.');
  } catch(e) {
    if(!res.headersSent&&!res.destroyed){if(e instanceof HttpError)json(res,e.status,{error:e.message});else{console.error('Request failed:',e.code||e.name);json(res,500,{error:'Serverfehler.'});}}
    else if(!res.writableEnded)res.destroy();
  }
});
server.requestTimeout=300000;server.headersTimeout=15000;server.keepAliveTimeout=5000;server.maxHeadersCount=60;server.maxConnections=64;
server.listen(intEnv('PORT',8787,1,65535),env.HOST||'127.0.0.1',()=>console.log('Celex Drop started. External links:',PUBLIC?'enabled':'disabled','Open inbox:',INBOX?'enabled':'disabled'));
