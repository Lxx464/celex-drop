// Celex Drop encrypted envelope v1. Web Crypto performs authenticated encryption;
// the server receives only an opaque envelope and a fingerprint of a random key.
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const magic=encoder.encode('CD01'),maxBytes=32*1024**2,maxManifest=32768,maxFiles=20;
const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');
function fromKey(value){
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))throw new Error('The encryption key is missing or invalid.');
  const bytes=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
  if(base64url(bytes)!==value)throw new Error('The encryption key is invalid.');
  return bytes;
}
function requireCrypto(){
  if(!globalThis.crypto?.subtle)throw new Error('Encrypted Drop requires HTTPS and a supported browser.');
  return globalThis.crypto.subtle;
}
export async function keyFingerprint(key){
  const raw=fromKey(key);
  try{return base64url(new Uint8Array(await requireCrypto().digest('SHA-256',raw)));}
  finally{raw.fill(0);}
}
function safeName(value){
  if(typeof value!=='string')throw new Error('Invalid filename.');
  let name=value.normalize('NFC').replace(/[\x00-\x1f\x7f/\\<>:"|?*\u202a-\u202e\u2066-\u2069]/gu,'_').replace(/[. ]+$/g,'');
  name=Array.from(name).slice(0,180).join('')||'File';
  if(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name))name='_'+name;
  return name;
}
function uniqueNames(files){
  const seen=new Set();
  return files.map(f=>{
    let name=safeName(f.name);
    const dot=name.lastIndexOf('.'),stem=dot>0?name.slice(0,dot):name,ext=dot>0?name.slice(dot):'';
    for(let i=2;seen.has(name.toLocaleLowerCase('en-US'));i++)name=stem.slice(0,160)+' ('+i+')'+ext.slice(0,16);
    seen.add(name.toLocaleLowerCase('en-US'));
    return name;
  });
}
function metadata(files,kind){
  if(!['files','text'].includes(kind)||!Array.isArray(files)||files.length<1||files.length>maxFiles||(kind==='text'&&files.length!==1))throw new Error('Invalid encrypted transfer.');
  const names=uniqueNames(files);
  const items=files.map((f,i)=>{
    if(!Number.isSafeInteger(f.size)||f.size<1||f.size>maxBytes)throw new Error('Invalid file size.');
    if(kind==='text'&&f.size>65536)throw new Error('Text is too large.');
    return {name:kind==='text'?'text.txt':names[i],bytes:f.size};
  });
  const header=encoder.encode(JSON.stringify({kind,files:items}));
  if(header.length>maxManifest)throw new Error('Transfer metadata is too large.');
  return {header,items};
}
export function encryptedSize(files,kind){
  const {header,items}=metadata(files,kind);
  return 4+12+16+4+header.length+items.reduce((sum,f)=>sum+f.bytes,0);
}
export async function encryptDrop(files,kind,limit=maxBytes){
  const subtle=requireCrypto();
  if(encryptedSize(files,kind)>Math.min(limit,maxBytes))throw new Error('Encrypted transfer exceeds the size limit.');
  const {header,items}=metadata(files,kind);
  const length=new Uint8Array(4);new DataView(length.buffer).setUint32(0,header.length);
  const raw=crypto.getRandomValues(new Uint8Array(32)),key=base64url(raw),iv=crypto.getRandomValues(new Uint8Array(12));
  const secret=await subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);raw.fill(0);
  const plaintext=await new Blob([length,header,...files]).arrayBuffer();
  let cipher;
  try{cipher=await subtle.encrypt({name:'AES-GCM',iv,additionalData:magic,tagLength:128},secret,plaintext);}
  finally{new Uint8Array(plaintext).fill(0);}
  return {key,keyCheck:await keyFingerprint(key),file:new File([magic,iv,cipher],'encrypted-drop.bin',{type:'application/octet-stream'}),items};
}
export async function decryptDrop(packet,key){
  const subtle=requireCrypto(),bytes=new Uint8Array(packet);
  if(bytes.length<38||bytes.length>maxBytes||!magic.every((b,i)=>bytes[i]===b))throw new Error('Invalid encrypted transfer.');
  const raw=fromKey(key),secret=await subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);raw.fill(0);
  let plain;
  try{plain=await subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(4,16),additionalData:magic,tagLength:128},secret,bytes.subarray(16));}
  catch{throw new Error('Decryption failed. Check the original share link.');}
  const contents=new Uint8Array(plain);
  try{
    if(contents.length<5)throw new Error('Header missing');
    const headerLength=new DataView(plain).getUint32(0);
    if(headerLength<1||headerLength>maxManifest||4+headerLength>=contents.length)throw new Error('Invalid header length');
    const m=JSON.parse(decoder.decode(contents.subarray(4,4+headerLength)));
    if(!['files','text'].includes(m.kind)||!Array.isArray(m.files)||m.files.length<1||m.files.length>maxFiles||(m.kind==='text'&&m.files.length!==1))throw new Error('Invalid manifest');
    let offset=4+headerLength;
    const files=m.files.map(f=>{
      if(!f||!Number.isSafeInteger(f.bytes)||f.bytes<1||offset+f.bytes>contents.length||typeof f.name!=='string'||f.name.length>400)throw new Error('Invalid file');
      const name=safeName(f.name),data=contents.subarray(offset,offset+f.bytes);offset+=f.bytes;
      return {name,data};
    });
    if(offset!==contents.length)throw new Error('Invalid payload');
    if(m.kind==='text'){
      if(files[0].data.length>65536)throw new Error('Invalid text');
      const text=decoder.decode(files[0].data);contents.fill(0);return {kind:'text',text};
    }
    // Return views rather than making another full-sized cleartext copy.
    return {kind:'files',files};
  }catch{contents.fill(0);throw new Error('Invalid decrypted transfer.');}
}
// Request Drop: a distinct RSA-OAEP key pair is generated for each request.
const requestAlgorithm={name:'RSA-OAEP',hash:'SHA-256'};
const requestMagic=encoder.encode('CD02'),wrappedLength=256,requestOverhead=4+wrappedLength;
function decodeKeyPart(value,maxLength){
  if(typeof value!=='string'||value.length>maxLength||!/^[A-Za-z0-9_-]+$/.test(value))throw new Error('Invalid request key.');
  const raw=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  if(base64url(raw)!==value)throw new Error('Invalid request key.');
  return raw;
}
async function requestFingerprint(modulus){
  const n=decodeKeyPart(modulus,342);
  if(n.length!==256||n[0]<128)throw new Error('Invalid request public key.');
  return base64url(new Uint8Array(await requireCrypto().digest('SHA-256',n)));
}
export async function createRequestKeys(){
  const subtle=requireCrypto();
  const pair=await subtle.generateKey({...requestAlgorithm,modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['encrypt','decrypt']);
  const {n}=await subtle.exportKey('jwk',pair.publicKey);
  const privateKey=new Uint8Array(await subtle.exportKey('pkcs8',pair.privateKey));
  try{return {publicKey:n,privateKey:base64url(privateKey),keyCheck:await requestFingerprint(n)};}
  finally{privateKey.fill(0);}
}
export async function requestPublicKey(encoded,expected){
  if(await requestFingerprint(encoded)!==expected)throw new Error('The request encryption key is missing or incorrect. Use the complete upload link.');
  return requireCrypto().importKey('jwk',{kty:'RSA',n:encoded,e:'AQAB',alg:'RSA-OAEP-256',ext:true},requestAlgorithm,false,['encrypt']);
}
export async function requestPrivateKey(encoded,expected){
  const subtle=requireCrypto(),raw=decodeKeyPart(encoded,2400);
  try{
    const key=await subtle.importKey('pkcs8',raw,requestAlgorithm,true,['decrypt']);
    const {n,e}=await subtle.exportKey('jwk',key);
    if(e!=='AQAB'||await requestFingerprint(n)!==expected)throw new Error('The collection encryption key is incorrect.');
    return await subtle.importKey('pkcs8',raw,requestAlgorithm,false,['decrypt']);
  }finally{raw.fill(0);}
}
export function encryptedRequestSize(file){return requestOverhead+encryptedSize([file],'files');}
export async function encryptRequestFile(file,publicKey,limit=maxBytes){
  if(encryptedRequestSize(file)>Math.min(limit,maxBytes))throw new Error('Encrypted file exceeds the size limit.');
  const plan=await encryptDrop([file],'files',limit-requestOverhead);
  const raw=fromKey(plan.key);
  try{
    const wrapped=await requireCrypto().encrypt({name:'RSA-OAEP'},publicKey,raw);
    if(wrapped.byteLength!==wrappedLength)throw new Error('Invalid wrapped key.');
    return new File([requestMagic,wrapped,plan.file],'encrypted-drop.bin',{type:'application/octet-stream'});
  }finally{raw.fill(0);}
}
export async function decryptRequestFile(packet,privateKey){
  const bytes=new Uint8Array(packet);
  if(bytes.length<requestOverhead+38||bytes.length>maxBytes||!requestMagic.every((b,i)=>bytes[i]===b))throw new Error('Invalid encrypted request file.');
  let raw;
  try{
    raw=new Uint8Array(await requireCrypto().decrypt({name:'RSA-OAEP'},privateKey,bytes.subarray(4,requestOverhead)));
    const result=await decryptDrop(bytes.subarray(requestOverhead),base64url(raw));
    if(result.kind!=='files'||result.files.length!==1)throw new Error('Invalid request file.');
    return result.files[0];
  }catch{throw new Error('Could not decrypt this request file.');}
  finally{raw?.fill(0);}
}
// ZIP32, stored entries, generated locally after decryption. Names are flat,
// normalized, unique and never interpreted as HTML or directory paths.
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0;});
function crc32(data){let c=0xffffffff;for(const byte of data)c=(c>>>8)^crcTable[(c^byte)&255];return (c^0xffffffff)>>>0;}
export function bundleZip(files){
  if(!Array.isArray(files)||files.length<1||files.length>maxFiles||files.reduce((sum,f)=>sum+f.data.length,0)>maxBytes)throw new Error('Invalid ZIP size.');
  const names=uniqueNames(files),parts=[],central=[];let offset=0,centralSize=0;
  for(let i=0;i<files.length;i++){
    const data=files[i].data,name=encoder.encode(names[i]),crc=crc32(data);
    const local=new Uint8Array(30),l=new DataView(local.buffer);
    l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,0x0800,true);l.setUint16(12,33,true);l.setUint32(14,crc,true);l.setUint32(18,data.length,true);l.setUint32(22,data.length,true);l.setUint16(26,name.length,true);
    const c=new Uint8Array(46),d=new DataView(c.buffer);
    d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(8,0x0800,true);d.setUint16(14,33,true);d.setUint32(16,crc,true);d.setUint32(20,data.length,true);d.setUint32(24,data.length,true);d.setUint16(28,name.length,true);d.setUint32(42,offset,true);
    parts.push(local,name,data);central.push(c,name);offset+=local.length+name.length+data.length;centralSize+=c.length+name.length;
  }
  const end=new Uint8Array(22),e=new DataView(end.buffer);
  e.setUint32(0,0x06054b50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
  return new Blob([...parts,...central,end],{type:'application/zip'});
}
