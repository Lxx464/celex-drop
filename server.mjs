import http from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readFileSync, openSync, readSync, closeSync, readdirSync, unlinkSync, renameSync, statSync, createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform, Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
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
const minAdminPassword = intEnv('ADMIN_PASSWORD_MIN_LENGTH',16,8,256);
const adminPassword = env.ADMIN_PASSWORD_FILE ? readFileSync(env.ADMIN_PASSWORD_FILE,'utf8') : (env.ADMIN_PASSWORD || '');
const passwordLength = Array.from(adminPassword).length;
if (passwordLength < minAdminPassword || passwordLength > 256) throw new Error(`ADMIN_PASSWORD must be ${minAdminPassword}–256 chars`);
if(minAdminPassword<16) console.warn('Warning: the administrator configured a reduced password length requirement.');
const salt = randomBytes(32);
const passwordHash = scryptSync(adminPassword, salt, 32);
const scryptAsync = promisify(scrypt);
const maxFile = intEnv('MAX_FILE_BYTES', 200 * 1024 ** 2, 1, 10 * 1024 ** 3);
const maxStorage = intEnv('MAX_STORAGE_BYTES', 2 * 1024 ** 3, maxFile, 1024 ** 4);
const maxInbox = intEnv('MAX_INBOX_BYTES', Math.max(1, Math.min(256 * 1024 ** 2, Math.floor(maxStorage / 4))), 1, maxStorage);
const maxInboxFile = Math.min(maxInbox, maxFile);
const inboxFileLimit = 50;
const maxTransfer = Math.min(maxInbox, 2 * 1024 ** 3);
const transferFileLimit = 20;
const maxText = Math.min(64 * 1024, maxInboxFile, maxTransfer);
const maxEncrypted = Math.min(32 * 1024 ** 2, maxInboxFile, maxTransfer);
const unlockKey = randomBytes(32);
const unlockLifetime = 60 * 60 * 1000;
// OWASP's 16 MiB scrypt configuration; serialize all expensive password operations.
const dropKdf = {N:16384,r:8,p:5,maxmem:32*1024*1024};
const maxUploads = intEnv('MAX_CONCURRENT_UPLOADS', 2, 1, 4);
const dataDir = path.resolve(env.DATA_DIR || path.join(root, 'data'));
const blobs = path.join(dataDir, 'files');
mkdirSync(blobs, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(dataDir, 'drop.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, name TEXT NOT NULL, bytes INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, source TEXT);
CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('share','request')), file_id TEXT REFERENCES files(id) ON DELETE CASCADE,
 label TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, max_files INTEGER NOT NULL DEFAULT 0, max_bytes INTEGER NOT NULL DEFAULT 0, used_files INTEGER NOT NULL DEFAULT 0, used_bytes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS transfers(grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE, hours INTEGER NOT NULL, finalized INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS transfer_private(grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
 staging_hash TEXT UNIQUE NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('files','text')));
CREATE TABLE IF NOT EXISTS share_passwords(grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
 salt BLOB NOT NULL, digest BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS receipts(grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
 hash TEXT UNIQUE NOT NULL, downloads INTEGER NOT NULL DEFAULT 0, last_download INTEGER,
 text_views INTEGER NOT NULL DEFAULT 0, last_text_view INTEGER);
CREATE TABLE IF NOT EXISTS transfer_options(grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
 one_time INTEGER NOT NULL DEFAULT 0, key_check TEXT, claimed INTEGER NOT NULL DEFAULT 0, consumed INTEGER, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS public_requests(upload_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE, collect_id TEXT UNIQUE NOT NULL REFERENCES grants(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS request_crypto(upload_id TEXT PRIMARY KEY REFERENCES public_requests(upload_id) ON DELETE CASCADE, key_check TEXT NOT NULL, admin_created INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS file_expiry ON files(expires);
CREATE INDEX IF NOT EXISTS file_source ON files(source);`);
const now = () => Date.now();
// A crash between sending bytes and committing the receipt has an uncertain outcome.
// Never reopen that single-use link on startup.
db.prepare('UPDATE transfer_options SET consumed=?,claimed=0 WHERE claimed=1 AND consumed IS NULL').run(now());
const token = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
// A random staging capability can reproduce sender links after a lost finalization response.
const transferCapability = (staging, scope) => createHmac('sha256',Buffer.from(staging,'base64url')).update('celex-drop/v1/'+scope).digest('base64url');
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const blobPath = (id) => path.join(blobs, id);
const getFile = (id) => idPattern.test(id) ? db.prepare('SELECT * FROM files WHERE id=? AND expires>?').get(id, now()) : null;
// Protected links use a distinct lookup domain so older versions fail closed on downgrade.
const grantHash = (t, protectedShare=false, special=false) => hash(special?'policy-share-v2:'+t:protectedShare?'protected-share:'+t:t);
function transferOptions(id){return db.prepare('SELECT * FROM transfer_options WHERE grant_id=?').get(id);}
function optionsForCreate(b){
  if(b.oneTime!==undefined&&typeof b.oneTime!=='boolean')fail(400,'Invalid one-time option.');
  if(b.encrypted!==undefined&&typeof b.encrypted!=='boolean')fail(400,'Invalid encryption option.');
  if(b.encrypted&&(maxEncrypted<128||!validToken(b.keyCheck)))fail(400,'Encrypted transfer unavailable or invalid.');
  if(!b.encrypted&&b.keyCheck!==undefined)fail(400,'Invalid encryption option.');
  return {oneTime:b.oneTime===true,keyCheck:b.encrypted?b.keyCheck:null};
}
function saveOptions(id,o){db.prepare('INSERT INTO transfer_options(grant_id,one_time,key_check) VALUES(?,?,?)').run(id,Number(o.oneTime),o.keyCheck);}
function shareFlags(id){const o=transferOptions(id);return {oneTime:Boolean(o?.one_time),encrypted:Boolean(o?.key_check),...(o?.key_check?{keyCheck:o.key_check}:{})};}

const requestHash=t=>hash('encrypted-request-v1:'+t);
function requestCrypto(id){return db.prepare('SELECT * FROM request_crypto WHERE upload_id=?').get(id);}
function getGrant(t,kind) {
  if(!PUBLIC||!validToken(t))return null;
  const query=db.prepare('SELECT * FROM grants WHERE hash=? AND kind=? AND revoked=0 AND expires>?');
  const g=query.get(grantHash(t),kind,now());
  if(g)return g;
  const requestGrant=query.get(requestHash(t),kind,now());
  if(requestGrant){
    const r=kind==='request'?publicRequestByUpload(requestGrant.id):publicRequestByCollection(requestGrant.id);
    if(r&&requestCrypto(r.upload_id))return requestGrant;
  }
  if(kind!=='share')return null;
  const protectedGrant=query.get(grantHash(t,true),kind,now());
  if(protectedGrant&&sharePassword(protectedGrant))return protectedGrant;
  const policyGrant=query.get(grantHash(t,false,true),kind,now());
  if(!policyGrant)return null;
  const o=transferOptions(policyGrant.id);
  return o&&(o.one_time||o.key_check)?policyGrant:null;
}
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
function sameOrigin(req, expected) { if (req.headers.origin!==expected.origin) fail(403,'Invalid request origin.'); }
function matchHost(req, expected) { if (!expected || req.headers.host!==expected.host) fail(404,'Not found.'); }
function auth(req) {
  const c=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  const session=validToken(c)&&sessions.get(hash(c));
  if (!session || session.expires<=now()) fail(401,'Sign in required.');
  return {session,key:hash(c)};
}
function adminWrite(req) {
  sameOrigin(req,APP); const a=auth(req);
  if (req.headers['x-csrf-token']!==a.session.csrf) fail(403,'Invalid CSRF token.');
  return a;
}
function setCookie(res,value,maxAge) { res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${APP.protocol==='https:'?'; Secure':''}`); }
function throttle(key, max, duration) {
  let r=rate.get(key); if (!r||r.until<=now()) { if(rate.size>=4096) fail(429,'Too many requests.'); r={hits:0,until:now()+duration};rate.set(key,r); }
  if (++r.hits>max) fail(429,'Too many requests. Try again later.');
}
async function readBody(req,max=8192) {
  const arr=[]; let bytes=0;
  for await (const chunk of req) { bytes+=chunk.length; if(bytes>max) fail(413,'Request too large.'); arr.push(chunk); }
  return Buffer.concat(arr).toString('utf8');
}
async function bodyJson(req) {
  if (req.headers['content-type']?.split(';')[0]!=='application/json') fail(415,'Expected JSON.');
  let b; try { b=JSON.parse(await readBody(req)); } catch(e) { if(e instanceof HttpError) throw e; fail(400,'Invalid JSON.'); }
  if (!b || typeof b!=='object' || Array.isArray(b)) fail(400,'Invalid data.'); return b;
}
function bounded(value,min,max,label) { if(!Number.isSafeInteger(value)||value<min||value>max) fail(400,`Invalid value: ${label}.`); return value; }
function safeName(raw) {
  if (typeof raw!=='string') fail(400,'Missing filename.');
  let n; try { n=decodeURIComponent(raw).normalize('NFC'); } catch { fail(400,'Invalid filename.'); }
  if (!n || n.length>180 || /[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/u.test(n) || n==='.' || n==='..') fail(400,'Invalid filename.');
  return n;
}
function bearer(req) { const m=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||''); return m?.[1]; }
function grantOr404(t,kind) { const g=getGrant(t,kind); if(!g) fail(404,'Link is invalid, expired or revoked.'); return g; }
function used() { return Number(db.prepare('SELECT COALESCE(SUM(bytes),0) AS n FROM files').get().n); }
function publicInfo(g) { return {id:g.id,kind:g.kind,label:g.label,created:g.created,expires:g.expires,revoked:Boolean(g.revoked),consumed:Boolean(transferOptions(g.id)?.consumed),max_files:g.max_files,max_bytes:g.max_bytes,used_files:g.used_files,used_bytes:g.used_bytes,file_id:g.file_id}; }
async function upload(req, grant=null, inbox=false) {
  if(req.headers['content-type']!=='application/octet-stream') fail(415,'Expected a binary file.');
  const bytes=Number(req.headers['content-length']);
  if(!Number.isSafeInteger(bytes)||bytes<1) fail(411,'Missing file size or empty file.');
  if(bytes>(inbox?maxInboxFile:maxFile)) fail(413,'File exceeds the size limit.');
  const name=safeName(req.headers['x-file-name']);
  const encryptedRequest=grant?.kind==='request'&&requestCrypto(grant.id);
  const encryptedTransfer=grant?.kind==='share'&&transferOptions(grant.id)?.key_check;
  if(inbox&&(!encryptedRequest&&!encryptedTransfer))fail(410,'This upload link predates required encryption. Create a new link.');
  if((encryptedRequest||encryptedTransfer)&&(name!=='encrypted-drop.bin'||bytes>maxEncrypted))fail(400,'Expected an encrypted envelope.');
  const retention=inbox && grant ? Math.max(0,grant.expires-now()) : inbox ? 86400000 : grant ? 7*86400000 : bounded(Number(req.headers['x-retention-hours']||168),1,720,'Retention')*3600000;
  if(activeUploads>=maxUploads) fail(429,'Too many uploads in progress.');
  if(db.prepare('SELECT COUNT(*) AS n FROM files').get().n+activeUploads>=2000) fail(507,'File count limit reached.');
  if(used()+reservedBytes+bytes>maxStorage) fail(507,'Storage limit reached.');
  if(inbox){
    const q=db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS bytes FROM files WHERE source='inbox' OR source LIKE 'inbox:%'").get();
    if(q.n+inboxActiveUploads>=inboxFileLimit||q.bytes+inboxReservedBytes+bytes>maxInbox) fail(507,'Public upload storage is full. Try again later.');
  }
  const p=grant ? (pending.get(grant.id)||{files:0,bytes:0}):null;
  if(grant&&(grant.used_files+p.files+1>grant.max_files||grant.used_bytes+p.bytes+bytes>grant.max_bytes)) fail(413,'This link has reached its upload limit.');
  if(p){p.files++;p.bytes+=bytes;pending.set(grant.id,p);}
  activeUploads++; reservedBytes+=bytes;
  if(inbox){inboxActiveUploads++;inboxReservedBytes+=bytes;}
  const id=randomUUID(), part=blobPath(id)+'.part';
  let actual=0, moved=false;
  try {
    const meter=new Transform({highWaterMark:16*1024, transform(chunk,enc,cb){actual+=chunk.length; if(actual>bytes||actual>maxFile) cb(new HttpError(413,'File too large.')); else cb(null,chunk);}});
    await pipeline(req,meter,createWriteStream(part,{mode:0o600,flags:'wx',highWaterMark:16*1024}));
    if(actual!==bytes) fail(400,'Incomplete upload.');
    if(grant){
      const current=db.prepare('SELECT * FROM grants WHERE id=? AND revoked=0 AND expires>?').get(grant.id,now());
      if(!current||(inbox&&grant.kind==='share'&&db.prepare('SELECT finalized FROM transfers WHERE grant_id=?').get(grant.id)?.finalized!==0)||(inbox&&grant.kind==='request'&&!openPublicRequest(grant.id))||current.used_files+1>current.max_files||current.used_bytes+bytes>current.max_bytes) fail(409,'Upload link is no longer available.');
    }
    if(encryptedTransfer||encryptedRequest)validateEnvelopePath(part,bytes,Boolean(encryptedRequest));
    renameSync(part,blobPath(id)); moved=true;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(id,name,bytes,now(),inbox&&grant?grant.expires:now()+retention,inbox?(grant?'inbox:'+grant.id:'inbox'):grant?.id||null);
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
function publicRequestByUpload(id) { return db.prepare('SELECT * FROM public_requests WHERE upload_id=?').get(id); }
function publicRequestByCollection(id) { return db.prepare('SELECT * FROM public_requests WHERE collect_id=?').get(id); }
function openPublicRequest(uploadId) {
  const crypto=requestCrypto(uploadId);
  return Boolean(crypto&&(INBOX||crypto.admin_created)&&db.prepare('SELECT 1 FROM public_requests r JOIN grants u ON u.id=r.upload_id JOIN grants c ON c.id=r.collect_id WHERE r.upload_id=? AND u.revoked=0 AND c.revoked=0 AND u.expires>? AND c.expires>?').get(uploadId,now(),now()));
}
function requestFiles(r) {
  return db.prepare('SELECT * FROM files WHERE source=? AND expires>? ORDER BY created,id').all('inbox:'+r.upload_id,now());
}
function transferFiles(g) {
  const t=db.prepare('SELECT finalized FROM transfers WHERE grant_id=?').get(g.id);
  if(!t?.finalized) fail(404,'Transfer unavailable.');
  const files=db.prepare('SELECT * FROM files WHERE source=? AND expires>? ORDER BY created,id').all('inbox:'+g.id,now());
  if(!files.length) fail(404,'Files unavailable.');
  return files;
}
function transferGrant(req) {
  const secret=bearer(req);if(!PUBLIC||!validToken(secret))fail(404,'Transfer unavailable.');
  const sender=db.prepare('SELECT * FROM transfer_private WHERE staging_hash=?').get(hash(secret));
  let g=sender?db.prepare("SELECT * FROM grants WHERE id=? AND kind='share' AND revoked=0 AND expires>?").get(sender.grant_id,now()):getGrant(secret,'share');
  if(!g)fail(404,'Transfer unavailable.');
  // Only pre-upgrade transfers accept the old shared staging/download capability.
  if(!sender&&db.prepare('SELECT 1 FROM transfer_private WHERE grant_id=?').get(g.id))fail(404,'Transfer unavailable.');
  const t=db.prepare('SELECT * FROM transfers WHERE grant_id=?').get(g.id);
  if(!t)fail(404,'Transfer unavailable.');
  return {g,t,sender};
}
function shareMode(id){return db.prepare('SELECT mode FROM transfer_private WHERE grant_id=?').get(id)?.mode||'files';}
function sharePassword(g){return db.prepare('SELECT salt,digest FROM share_passwords WHERE grant_id=?').get(g.id);}
function assertShareReady(g){
  if(transferOptions(g.id)?.consumed)fail(410,'This one-time transfer has already been used.');
  if(g.file_id){if(!getFile(g.file_id))fail(404,'File unavailable.');}
  else if(!publicRequestByCollection(g.id)&&!db.prepare('SELECT finalized FROM transfers WHERE grant_id=?').get(g.id)?.finalized)fail(404,'Transfer unavailable.');
}
async function derivePassword(password,salt){
  if(activeLogins>=1)fail(429,'Try again later.');
  activeLogins++;try{return await scryptAsync(password,salt,32,dropKdf);}finally{activeLogins--;}
}
function checkedPassword(value){
  if(value===undefined||value==='')return null;
  if(typeof value!=='string'||Array.from(value).length<8||Array.from(value).length>128)fail(400,'Use a password of 8–128 characters.');
  return value;
}
async function prepareProtection(value){
  const password=checkedPassword(value);if(password===null)return null;
  const salt=randomBytes(32);return {salt,digest:await derivePassword(password,salt)};
}
function saveProtection(id,protection){if(protection)db.prepare('INSERT INTO share_passwords VALUES(?,?,?)').run(id,protection.salt,protection.digest);}
function unlockSignature(id,expires){return createHmac('sha256',unlockKey).update(id+':'+expires).digest('base64url');}
function issueUnlock(g){const expires=Math.min(g.expires,now()+unlockLifetime);return expires+'.'+unlockSignature(g.id,expires);}
function validUnlock(g,value){
  if(typeof value!=='string'||!/^\d{13}\.[A-Za-z0-9_-]{43}$/.test(value))return false;
  const [expires,signature]=value.split('.');if(Number(expires)<=now()||Number(expires)>g.expires)return false;
  return timingSafeEqual(Buffer.from(signature),Buffer.from(unlockSignature(g.id,expires)));
}
function requireShareAccess(g,unlock){
  assertShareReady(g);
  if(sharePassword(g)&&!validUnlock(g,unlock))fail(401,'Password required.');
}
function addReceipt(id,secret){db.prepare('INSERT INTO receipts(grant_id,hash) VALUES(?,?)').run(id,hash(secret));}
function trackReceipt(res,id,kind){
  const oneTime=Boolean(transferOptions(id)?.one_time);
  if(oneTime){
    const claimed=db.prepare('UPDATE transfer_options SET claimed=1 WHERE grant_id=? AND claimed=0 AND consumed IS NULL').run(id);
    if(!claimed.changes)fail(409,'This one-time transfer is already in progress or used.');
  }
  let finished=false;
  res.once('finish',()=>{
    finished=true;
    try{
      db.exec('BEGIN IMMEDIATE');
      try{
        if(oneTime)db.prepare('UPDATE transfer_options SET consumed=?,claimed=0 WHERE grant_id=?').run(now(),id);
        if(kind==='download')db.prepare('UPDATE receipts SET downloads=downloads+1,last_download=? WHERE grant_id=?').run(now(),id);
        else db.prepare('UPDATE receipts SET text_views=text_views+1,last_text_view=? WHERE grant_id=?').run(now(),id);
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
    }catch{console.error('Receipt update failed');}
  });
  res.once('close',()=>{
    if(oneTime&&!finished&&!res.writableFinished){
      try{db.prepare('UPDATE transfer_options SET claimed=0 WHERE grant_id=? AND consumed IS NULL').run(id);}catch{console.error('Single-use claim release failed');}
    }
  });
}
function receiptByToken(secret){
  if(!validToken(secret))fail(404,'Receipt unavailable.');
  const r=db.prepare(`SELECT r.downloads,r.last_download,r.text_views,r.last_text_view,g.id,g.file_id,g.expires,g.revoked,t.finalized,p.mode,o.grant_id AS controlled,o.one_time,o.key_check,o.claimed,o.consumed,o.deleted
    FROM receipts r JOIN grants g ON g.id=r.grant_id LEFT JOIN transfers t ON t.grant_id=g.id LEFT JOIN transfer_private p ON p.grant_id=g.id
    LEFT JOIN transfer_options o ON o.grant_id=g.id WHERE r.hash=? AND g.expires>?`).get(hash(secret),now());
  if(!r||r.finalized===0)fail(404,'Receipt is unavailable or expired.');
  return r;
}
function receiptView(r){
  return {downloads:r.downloads,lastDownload:r.last_download,textViews:r.text_views,lastTextView:r.last_text_view,expires:r.expires,revoked:Boolean(r.revoked),text:r.mode==='text',
    control:Boolean(r.controlled),canDelete:Boolean(r.controlled&&!r.file_id&&r.finalized===1),deleted:Boolean(r.deleted),oneTime:Boolean(r.one_time),consumed:r.consumed||null,inProgress:Boolean(r.claimed),encrypted:Boolean(r.key_check)};
}
function validateEnvelopePath(file,bytes,request=false){
  if(bytes<(request?298:38)||bytes>maxEncrypted)fail(400,'Invalid encrypted envelope.');
  const fd=openSync(file,'r');
  try{
    const magic=Buffer.alloc(4);
    if(readSync(fd,magic,0,4,0)!==4||magic.toString('ascii')!==(request?'CD02':'CD01'))fail(400,'Invalid encrypted envelope.');
    if(request&&(readSync(fd,magic,0,4,260)!==4||magic.toString('ascii')!=='CD01'))fail(400,'Invalid encrypted envelope.');
  }finally{closeSync(fd);}
}
function validateEnvelope(f){
  if(!f||f.name!=='encrypted-drop.bin')fail(400,'Invalid encrypted envelope.');
  validateEnvelopePath(checkedBlob(f),f.bytes);
}
function readText(f){
  if(!f||f.bytes>maxText)fail(413,'Text is too large.');
  try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(checkedBlob(f)));}
  catch(e){if(e instanceof HttpError)throw e;fail(400,'Text must be valid UTF-8.');}
}
// Resolves any link of a transfer or request, including used and revoked ones, for abuse reports.
function reportedTransfer(secret){
  if(!validToken(secret))fail(400,'Paste the complete link.');
  const g=db.prepare('SELECT * FROM grants WHERE hash IN (?,?,?,?) OR id=(SELECT grant_id FROM receipts WHERE hash=?)').get(grantHash(secret),grantHash(secret,true),grantHash(secret,false,true),requestHash(secret),hash(secret));
  if(!g)fail(404,'No transfer found. It may have expired and been deleted already.');
  const r=publicRequestByUpload(g.id)||publicRequestByCollection(g.id);
  const ids=r?[r.upload_id,r.collect_id]:[g.id];
  // A link to a file in private storage never removes the original.
  const files=db.prepare('SELECT id,bytes,created FROM files WHERE source=? ORDER BY created,id').all('inbox:'+(r?r.upload_id:g.id));
  return {ids,files,view:{kind:r?'request':'share',label:g.label,created:g.created,expires:g.expires,
    revoked:ids.every(id=>db.prepare('SELECT revoked FROM grants WHERE id=?').get(id).revoked===1),files:files.length,bytes:files.reduce((n,f)=>n+f.bytes,0)}};
}
function activeGrantCount() {return db.prepare('SELECT COUNT(*) AS n FROM grants WHERE expires>? AND revoked=0').get(now()).n;}
function checkedBlob(f) {
  if(!f) fail(404,'File unavailable.');
  let s; try{s=statSync(blobPath(f.id));}catch{fail(404,'File unavailable.');}
  if(!s.isFile()||s.size!==f.bytes) fail(404,'File unavailable.');
  return blobPath(f.id);
}
function download(res,f,receiptId=null) {
  const file=checkedBlob(f);
  const safe=f.name.replace(/[^\x20-\x7e]|["\\]/g,'_');
  const utf=encodeURIComponent(f.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  if(receiptId)trackReceipt(res,receiptId,'download');
  res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':f.bytes,'Content-Disposition':`attachment; filename="${safe}"; filename*=UTF-8''${utf}`});
  const stream=createReadStream(file);stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
}
// ZIP32, stored entries; streams use bounded memory and never create a second disk copy.
function zipNames(files) {
  const seen=new Set();
  return files.map(f=>{
    let name=f.name.replace(/[<>:"|?*]/g,'_').replace(/[. ]+$/g,'')||'File';
    if(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name))name='_'+name;
    const ext=path.extname(name),stem=name.slice(0,name.length-ext.length);
    for(let i=2;seen.has(name.toLocaleLowerCase('en-US'));i++)name=stem+' ('+i+')'+ext;
    seen.add(name.toLocaleLowerCase('en-US'));
    return {f,name:Buffer.from(name),file:checkedBlob(f)};
  });
}
async function* zipStream(entries) {
  const central=[];let offset=0;
  for(const {f,name,file} of entries) {
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x0808,6);local.writeUInt16LE(33,12);local.writeUInt16LE(name.length,26);
    yield local;yield name;
    let crc=0,total=0;
    for await(const chunk of createReadStream(file,{highWaterMark:64*1024})){total+=chunk.length;crc=crc32(chunk,crc);yield chunk;}
    if(total!==f.bytes)throw new Error('File changed during ZIP download');
    const desc=Buffer.alloc(16);desc.writeUInt32LE(0x08074b50,0);desc.writeUInt32LE(crc,4);desc.writeUInt32LE(total,8);desc.writeUInt32LE(total,12);yield desc;
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x0808,8);c.writeUInt16LE(33,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(total,20);c.writeUInt32LE(total,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
    central.push(c,name);offset+=local.length+name.length+total+desc.length;
  }
  let bytes=0;for(const c of central){bytes+=c.length;yield c;}
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(bytes,12);end.writeUInt32LE(offset,16);yield end;
}
async function downloadZip(res,files,receiptId=null) {
  const entries=zipNames(files);
  if(receiptId)trackReceipt(res,receiptId,'download');
  res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="Celex-Drop.zip"'});
  await pipeline(Readable.from(zipStream(entries),{objectMode:false}),res);
}
const staticFiles=new Map([['/static/vendor/qrcode.mjs',['vendor/qrcode.mjs','text/javascript; charset=utf-8']],['/static/vendor/qrcode-LICENSE.txt',['vendor/qrcode-LICENSE.txt','text/plain; charset=utf-8']],['/static/encryption.mjs',['encryption.mjs','text/javascript; charset=utf-8']],['/static/app.js',['app.js','text/javascript; charset=utf-8']],['/static/style.css',['style.css','text/css; charset=utf-8']],['/static/icon.svg',['icon.svg','image/svg+xml']],
  ...['inter-brand-regular.woff2','inter-brand-bold.woff2','martian-mono-875.woff2'].map(name=>[`/static/fonts/${name}`,[`fonts/${name}`,'font/woff2']]),
  ...['OFL-inter.txt','OFL-martian-mono.txt'].map(name=>[`/static/fonts/${name}`,[`fonts/${name}`,'text/plain; charset=utf-8']])]);
// Optional operator pages: HTML fragments kept outside the repository, read once at startup.
const legalDir=path.resolve(env.LEGAL_DIR||path.join(dataDir,'legal'));
const legalPages=new Map();
for(const [route,name,label] of [['/imprint','imprint.html','Impressum'],['/privacy','privacy.html','Privacy']]) {
  try{legalPages.set(route,{label,content:readFileSync(path.join(legalDir,name),'utf8')});}
  catch(e){if(e.code!=='ENOENT')console.error(`Legal page ${name} could not be read:`,e.code||e.name);}
}
// New tabs keep unsaved links and selected files on the current page.
const legalFooter=legalPages.size?`<footer class="site-footer"><nav aria-label="Legal">${[...legalPages].map(([route,{label}])=>`<a href="${route}" target="_blank" rel="noopener">${label}</a>`).join('')}</nav></footer>\n`:'';
const pageTemplate=(name)=>readFileSync(path.join(root,'public',name),'utf8').replace('</body>',()=>legalFooter+'</body>');
const pages=new Map(['index.html','inbox.html','public.html'].map(name=>[name,pageTemplate(name)]));
for(const [route,{label,content}] of legalPages) pages.set(route,pageTemplate('legal.html').replace('<!-- title -->',()=>label).replace('<!-- content -->',()=>content));
function pageResponse(res,name) { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(pages.get(name)); }
function staticResponse(res,name,type) { res.writeHead(200,{'Content-Type':type});createReadStream(path.join(root,'public',name)).on('error',()=>res.destroy()).pipe(res); }
const server=http.createServer(async(req,res)=>{
  security(res);
  try {
    // Never use forwarding headers for authentication or target-origin checks.
    if(!req.url.startsWith('/')||req.url.startsWith('//')) fail(400,'Invalid request.');
    const url=new URL(req.url,'http://localhost'); let p=url.pathname; const method=req.method;
    if(method==='GET'&&p==='/health') return json(res,200,{ok:true});
    if(method==='GET'&&(staticFiles.has(p)||legalPages.has(p))) {
      if(req.headers.host!==APP.host&&req.headers.host!==PUBLIC?.host&&req.headers.host!==INBOX?.host) fail(404,'Not found.');
      return legalPages.has(p)?pageResponse(res,p):staticResponse(res,...staticFiles.get(p));
    }
    if(method==='GET'&&p==='/'&&INBOX&&req.headers.host===INBOX.host) return pageResponse(res,'inbox.html');
    const adminTransfer=p.startsWith('/api/admin/transfer')||p==='/api/admin/request';
    if(adminTransfer){matchHost(req,APP);adminWrite(req);p=p.replace('/api/admin/','/api/inbox/');}
    if(p==='/api/inbox'||p.startsWith('/api/inbox/')) {
      if(!adminTransfer)matchHost(req,INBOX);
      const uploadOrigin=adminTransfer?APP:INBOX;
      if(method==='GET'&&p==='/api/inbox') return json(res,200,{maxFile:maxEncrypted,retentionHours:24,adminAtSameOrigin:INBOX.host===APP.host,...(PUBLIC?{sharing:true,maxTransfer:maxEncrypted,maxFiles:transferFileLimit,maxText,maxEncrypted}:{})});
      if(method==='POST'&&p==='/api/inbox/request') {
        sameOrigin(req,uploadOrigin);if(!PUBLIC)fail(404,'Sharing is disabled.');throttle('transfer-create',15,60000);
        const b=await bodyJson(req),hours=bounded(b.hours,1,adminTransfer?168:24,'Expiry');
        if(!validToken(b.keyCheck)||maxEncrypted<384)fail(400,'Encrypted request unavailable or invalid.');
        const count=adminTransfer?bounded(b.maxFiles,1,transferFileLimit,'File count'):transferFileLimit;
        const bytes=adminTransfer?bounded(b.maxBytes,384,maxEncrypted,'Total size'):maxEncrypted;
        const label=typeof b.label==='string'?b.label.trim():'';
        if(label.length>100||/[\x00-\x1f\x7f]/.test(label))fail(400,'Enter a valid name.');
        if(activeGrantCount()+2>100||db.prepare('SELECT COUNT(*) AS n FROM public_requests r JOIN grants c ON c.id=r.collect_id WHERE c.revoked=0 AND c.expires>?').get(now()).n>=10)fail(429,'Too many active file requests.');
        const uploadSecret=token(),collectSecret=token(),uploadId=randomUUID(),collectId=randomUUID(),created=now(),expires=created+hours*3600000;
        db.exec('BEGIN IMMEDIATE');
        try{
          const insert=db.prepare('INSERT INTO grants(id,hash,kind,label,created,expires,max_files,max_bytes) VALUES(?,?,?,?,?,?,?,?)');
          insert.run(uploadId,requestHash(uploadSecret),'request',label||'File request',created,expires,count,bytes);
          insert.run(collectId,requestHash(collectSecret),'share',label||'File request',created,expires,0,0);
          db.prepare('INSERT INTO public_requests VALUES (?,?)').run(uploadId,collectId);
          db.prepare('INSERT INTO request_crypto VALUES (?,?,?)').run(uploadId,b.keyCheck,Number(adminTransfer));
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        return json(res,201,{uploadLink:`${PUBLIC.origin}/receive#${uploadSecret}`,collectionLink:`${PUBLIC.origin}/share#${collectSecret}`,expires});
      }
      if(method==='POST'&&p==='/api/inbox/transfer') {
        sameOrigin(req,uploadOrigin);if(!PUBLIC)fail(404,'Sharing is disabled.');throttle('transfer-create',15,60000);
        const b=await bodyJson(req),hours=bounded(b.hours,1,adminTransfer?168:24,'Expiry');
        const mode=b.mode??'files';if(!['files','text'].includes(mode))fail(400,'Invalid transfer mode.');
        const options=optionsForCreate(b);
        if(!options.keyCheck)fail(400,'Client-side encryption is required.');
        const protection=await prepareProtection(b.password);
        const storedMode=options.keyCheck?'files':mode;
        if(activeGrantCount()>=100||db.prepare('SELECT COUNT(*) AS n FROM transfers t JOIN grants g ON t.grant_id=g.id WHERE t.finalized=0 AND g.revoked=0 AND g.expires>?').get(now()).n>=10)fail(429,'Too many unfinished transfers.');
        const secret=token(),shareSecret=transferCapability(secret,'share'),receiptSecret=transferCapability(secret,'receipt'),id=randomUUID(),created=now();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT INTO grants(id,hash,kind,label,created,expires,max_files,max_bytes) VALUES(?,?,?,?,?,?,?,?)').run(id,grantHash(shareSecret,Boolean(protection),options.oneTime||Boolean(options.keyCheck)),'share','Public transfer',created,created+3600000,options.keyCheck||mode==='text'?1:transferFileLimit,options.keyCheck?maxEncrypted:mode==='text'?maxText:maxTransfer);
          db.prepare('INSERT INTO transfers(grant_id,hours) VALUES(?,?)').run(id,hours);
          db.prepare('INSERT INTO transfer_private VALUES(?,?,?)').run(id,hash(secret),storedMode);
          saveProtection(id,protection);saveOptions(id,options);addReceipt(id,receiptSecret);
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        return json(res,201,{token:secret});
      }
      if(method==='POST'&&p==='/api/inbox/transfer/upload') {
        sameOrigin(req,uploadOrigin);const {g,t}=transferGrant(req);if(t.finalized)fail(409,'Transfer is complete.');if(!transferOptions(g.id)?.key_check)fail(410,'Create a new encrypted transfer.');
        throttle('inbox',30,60000);return json(res,201,await upload(req,g,true));
      }
      if(method==='POST'&&p==='/api/inbox/transfer/finish') {
        sameOrigin(req,uploadOrigin);const {g,t,sender}=transferGrant(req);
        if(!t.finalized){
          if(!transferOptions(g.id)?.key_check)fail(410,'Create a new encrypted transfer.');
          if(pending.has(g.id))fail(409,'Uploads are still in progress.');
          const n=db.prepare('SELECT COUNT(*) AS n FROM files WHERE source=? AND expires>?').get('inbox:'+g.id,now()).n;
          if(!n){db.prepare('DELETE FROM grants WHERE id=?').run(g.id);fail(400,'No files uploaded.');}
          const f=db.prepare('SELECT * FROM files WHERE source=? AND expires>?').get('inbox:'+g.id,now());
          try{validateEnvelope(f);}catch(e){if(e instanceof HttpError&&e.status===400){removeFile(f.id);db.prepare('DELETE FROM grants WHERE id=?').run(g.id);}throw e;}
          const expires=now()+t.hours*3600000;
          db.exec('BEGIN IMMEDIATE');
          try{
            db.prepare('UPDATE grants SET expires=?,label=? WHERE id=?').run(expires,n===1?'Public transfer (1 file)':`Public transfer (${n} files)`,g.id);
            db.prepare('UPDATE files SET expires=? WHERE source=?').run(expires,'inbox:'+g.id);
            db.prepare('UPDATE transfers SET finalized=1 WHERE grant_id=?').run(g.id);
            db.exec('COMMIT');
          }catch(e){db.exec('ROLLBACK');throw e;}
          g.expires=expires;
        }
        const files=transferFiles(g).map(({name,bytes})=>({name,bytes}));
        const secret=bearer(req);
        return json(res,200,{link:`${PUBLIC.origin}/share#${sender?transferCapability(secret,'share'):secret}`,expires:g.expires,count:files.length,files,
          ...(sender?{receiptLink:`${PUBLIC.origin}/receipt#${transferCapability(secret,'receipt')}`,text:sender.mode==='text',protected:Boolean(sharePassword(g)),...shareFlags(g.id)}:{})});
      }
      if(method==='POST'&&p==='/api/inbox/upload') {
        sameOrigin(req,uploadOrigin);fail(410,'Unencrypted inbox uploads are disabled. Use an encrypted transfer or request link.');
      }
      fail(404,'Not found.');
    }
    if(p==='/share'||p==='/receive'||p==='/receipt'||p.startsWith('/api/public/')) {
      matchHost(req,PUBLIC);
      if(method==='GET'&&(p==='/share'||p==='/receive'||p==='/receipt')) {
        // Same-origin form POST downloads need a non-opaque Origin. Fragments are not sent as referrers.
        if(p==='/share') res.setHeader('Referrer-Policy','same-origin');
        return pageResponse(res,'public.html');
      }
      // Token authorization is independent from admin cookies. No CORS is offered.
      if(method==='GET'&&p==='/api/public/receipt'){
        return json(res,200,receiptView(receiptByToken(bearer(req))));
      }
      if(method==='POST'&&p==='/api/public/receipt/control'){
        sameOrigin(req,PUBLIC);const b=await bodyJson(req),secret=bearer(req),r=receiptByToken(secret);
        if(!r.controlled)fail(403,'This older receipt is read-only.');
        if(!['revoke','delete'].includes(b.action))fail(400,'Invalid transfer action.');
        if(b.action==='delete'&&(r.file_id||r.finalized!==1))fail(403,'This receipt cannot delete an administrator file.');
        db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(r.id);
        if(b.action==='delete'){
          for(const {id} of db.prepare('SELECT id FROM files WHERE source=?').all('inbox:'+r.id))removeFile(id);
          db.prepare('UPDATE transfer_options SET deleted=1 WHERE grant_id=?').run(r.id);
        }
        return json(res,200,receiptView(receiptByToken(secret)));
      }
      if(method==='POST'&&p==='/api/public/unlock'){
        sameOrigin(req,PUBLIC);const g=grantOr404(bearer(req),'share');assertShareReady(g);
        const protection=sharePassword(g);if(!protection)fail(400,'This link is not password protected.');
        throttle('unlock-global',30,60000);throttle('unlock:'+g.id,8,60000);
        const b=await bodyJson(req);
        if(typeof b.password!=='string'||Array.from(b.password).length>128)fail(400,'Invalid password.');
        const candidate=await derivePassword(b.password,protection.salt);
        if(!timingSafeEqual(candidate,protection.digest))fail(401,'Incorrect password.');
        // Recheck expiry/revocation after the asynchronous password operation.
        const current=grantOr404(bearer(req),'share');assertShareReady(current);
        return json(res,200,{unlock:issueUnlock(current)});
      }
      if(method==='GET'&&p==='/api/public/text'){
        const g=grantOr404(bearer(req),'share');requireShareAccess(g,req.headers['x-drop-unlock']);
        if(shareMode(g.id)!=='text')fail(404,'Text unavailable.');
        const text=readText(transferFiles(g)[0]);trackReceipt(res,g.id,'text');
        return json(res,200,{text});
      }
      if(method==='GET'&&p==='/api/public/share') {
        const g=grantOr404(bearer(req),'share');requireShareAccess(g,req.headers['x-drop-unlock']);
        if(!g.file_id){
          const request=publicRequestByCollection(g.id);
          const files=(request?requestFiles(request):transferFiles(g)).map(({id,name,bytes})=>({id,name,bytes}));
          const flags=shareFlags(g.id);
          const crypto=request&&requestCrypto(request.upload_id);
          if(crypto)return json(res,200,{name:g.label,files:files.map(({id,bytes})=>({id,bytes})),bytes:files.reduce((n,f)=>n+f.bytes,0),expires:g.expires,collection:true,encryptedCollection:true,keyCheck:crypto.key_check,accepting:openPublicRequest(request.upload_id)});
          if(flags.encrypted)return json(res,200,{name:'Encrypted Drop',bytes:files[0].bytes,expires:g.expires,...flags});
          return json(res,200,{name:request?g.label:files.length===1?files[0].name:`${files.length} files`,files,bytes:files.reduce((n,f)=>n+f.bytes,0),expires:g.expires,...flags,...(request?{collection:true,accepting:openPublicRequest(request.upload_id)}:shareMode(g.id)==='text'?{text:true}:{})});
        }
        const f=getFile(g.file_id);if(!f)fail(404,'File unavailable.');return json(res,200,{name:f.name,bytes:f.bytes,expires:Math.min(f.expires,g.expires),...shareFlags(g.id)});
      }
      if(method==='POST'&&p==='/api/public/download') {
        sameOrigin(req,PUBLIC);if(req.headers['content-type']?.split(';')[0]!=='application/x-www-form-urlencoded')fail(415,'Invalid request.');
        const params=new URLSearchParams(await readBody(req,512)),g=grantOr404(params.get('token'),'share');requireShareAccess(g,params.get('unlock'));
        if(g.file_id)return download(res,getFile(g.file_id),g.id);
        const request=publicRequestByCollection(g.id);const files=request?requestFiles(request):transferFiles(g);
        if(!files.length)fail(404,'Files unavailable.');
        const flags=shareFlags(g.id);
        if(request&&requestCrypto(request.upload_id)){
          if(!params.has('file')||params.get('file')==='all')fail(400,'Retrieve encrypted request files individually.');
          return download(res,files.find(f=>f.id===params.get('file')),g.id);
        }
        if(flags.encrypted){
          if(params.has('file'))fail(400,'An encrypted transfer must be downloaded as a single envelope.');
          return download(res,files[0],g.id);
        }
        if(flags.oneTime&&files.length>1&&params.get('file')!=='all')fail(400,'Download the entire one-time transfer as a ZIP.');
        if(params.get('file')==='all')return await downloadZip(res,files,g.id);
        const f=files.find(f=>f.id===params.get('file'))||(files.length===1&&!params.has('file')?files[0]:null);
        return download(res,f,g.id);
      }
      if(method==='POST'&&p==='/api/public/collect/close') {
        sameOrigin(req,PUBLIC);const g=grantOr404(bearer(req),'share'),r=publicRequestByCollection(g.id);if(!r)fail(404,'Not found.');
        db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(r.upload_id);return json(res,200,{ok:true});
      }
      if(method==='GET'&&p==='/api/public/request') {
        const g=grantOr404(bearer(req),'request'),r=publicRequestByUpload(g.id);
        const crypto=r&&requestCrypto(g.id);
        if(!crypto)fail(410,'This upload link predates required encryption. Ask for a new request link.');
        if(!openPublicRequest(g.id))fail(404,'This request is closed.');
        return json(res,200,{label:g.label,expires:g.expires,remainingFiles:Math.max(0,g.max_files-g.used_files),remainingBytes:Math.max(0,g.max_bytes-g.used_bytes),maxFile:maxEncrypted,keyCheck:crypto.key_check});
      }
      if(method==='POST'&&p==='/api/public/upload') {
        sameOrigin(req,PUBLIC);const g=grantOr404(bearer(req),'request'),r=publicRequestByUpload(g.id);
        if(!r||!requestCrypto(g.id))fail(410,'This upload link predates required encryption. Ask for a new request link.');
        if(!openPublicRequest(g.id))fail(404,'This request is closed.');
        throttle('inbox',30,60000);return json(res,201,await upload(req,g,true));
      }
      fail(404,'Not found.');
    }
    matchHost(req,APP);
    if(method==='GET'&&(p==='/'||p==='/admin')) return pageResponse(res,'index.html');
    if(method==='POST'&&p==='/api/login') {
      sameOrigin(req,APP);throttle('login',15,60000);
      const b=await bodyJson(req);const password=typeof b.password==='string'?b.password:'';
      if(Array.from(password).length>256)fail(400,'Invalid input.');if(activeLogins>=1)fail(429,'Try again later.');
      activeLogins++;let candidate;try{candidate=await scryptAsync(password,salt,32);}finally{activeLogins--;}
      if(!timingSafeEqual(candidate,passwordHash)) fail(401,'Incorrect password.');
      if(sessions.size>=64)fail(429,'Too many active sessions.');const t=token(), csrf=token();sessions.set(hash(t),{csrf,expires:now()+12*3600000});setCookie(res,t,43200);return json(res,200,{csrf});
    }
    if(method==='GET'&&p==='/api/session') { const a=auth(req);return json(res,200,{csrf:a.session.csrf}); }
    if(method==='GET'&&p==='/api/dashboard') {
      auth(req);const files=db.prepare('SELECT * FROM files WHERE expires>? ORDER BY created DESC').all(now());const grants=db.prepare('SELECT * FROM grants WHERE expires>? ORDER BY created DESC').all(now()).map(publicInfo);
      return json(res,200,{files,grants,used:used(),limit:maxStorage,maxFile,maxEncrypted,publicEnabled:Boolean(PUBLIC),inboxEnabled:Boolean(INBOX)});
    }
    if(method==='GET'&&p.startsWith('/api/file/')) {auth(req);return download(res,getFile(p.slice('/api/file/'.length)));}
    if(method==='POST'&&p==='/api/logout') {const a=adminWrite(req);sessions.delete(a.key);setCookie(res,'',0);return json(res,200,{ok:true});}
    if(method==='POST'&&p==='/api/upload') {adminWrite(req);return json(res,201,await upload(req));}
    if(method==='DELETE'&&p.startsWith('/api/file/')) {adminWrite(req);const f=getFile(p.slice('/api/file/'.length));if(!f)fail(404,'File unavailable.');removeFile(f.id);return json(res,200,{ok:true});}
    if(method==='POST'&&['/api/report','/api/report/block','/api/report/remove'].includes(p)) {
      adminWrite(req);const secret=(await bodyJson(req)).token,found=reportedTransfer(secret);
      if(p==='/api/report')return json(res,200,found.view);
      for(const id of found.ids)db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(id);
      if(p==='/api/report/remove'&&found.files.length){
        for(const {id} of found.files)removeFile(id);
        for(const id of found.ids)db.prepare('UPDATE transfer_options SET deleted=1 WHERE grant_id=?').run(id);
      }
      return json(res,200,reportedTransfer(secret).view);
    }
    if(method==='POST'&&p==='/api/grants') {adminWrite(req);fail(410,'Create an encrypted transfer or request instead.');}
    if(method==='DELETE'&&p.startsWith('/api/grant/')) {adminWrite(req);const id=p.slice('/api/grant/'.length);if(!idPattern.test(id))fail(404,'Link not found.');const result=db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(id);if(!result.changes)fail(404,'Link not found.');return json(res,200,{ok:true});}
    fail(404,'Not found.');
  } catch(e) {
    if(!res.headersSent&&!res.destroyed){if(e instanceof HttpError)json(res,e.status,{error:e.message});else{console.error('Request failed:',e.code||e.name);json(res,500,{error:'Server error.'});}}
    else if(!res.writableEnded)res.destroy();
  }
});
server.requestTimeout=300000;server.headersTimeout=15000;server.keepAliveTimeout=5000;server.maxHeadersCount=60;server.maxConnections=64;
server.listen(intEnv('PORT',8787,1,65535),env.HOST||'127.0.0.1',()=>console.log('Celex Drop started. External links:',PUBLIC?'enabled':'disabled','Open inbox:',INBOX?'enabled':'disabled'));
