import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encryptDrop,decryptDrop,keyFingerprint,encryptedSize,bundleZip} from '../public/encryption.mjs';
import {crc32} from 'node:zlib';

test('encrypted envelopes hide original filenames and bytes, preserve files, and use unique keys and nonces',async()=>{
  const files=[new File(['secret contents'],'confidential.txt'),new File([Uint8Array.of(0,255,1,128)],'CONFIDENTIAL.txt')];
  const a=await encryptDrop(files,'files'),b=await encryptDrop(files,'files');
  assert.equal(a.file.name,'encrypted-drop.bin');
  assert.equal(a.file.size,encryptedSize(files,'files'));
  assert.notEqual(a.key,b.key);assert.notEqual(a.keyCheck,b.keyCheck);
  assert.equal(await keyFingerprint(a.key),a.keyCheck);
  const bytes=Buffer.from(await a.file.arrayBuffer());assert.equal(bytes.subarray(0,4).toString(),'CD01');
  assert.ok(!bytes.includes(Buffer.from('secret contents')));assert.ok(!bytes.includes(Buffer.from('confidential.txt')));
  const result=await decryptDrop(bytes,a.key);
  assert.equal(result.kind,'files');assert.equal(result.files[0].name,'confidential.txt');assert.equal(result.files[1].name,'CONFIDENTIAL (2).txt');
  assert.equal(Buffer.from(result.files[0].data).toString(),'secret contents');assert.deepEqual([...result.files[1].data],[0,255,1,128]);
  await assert.rejects(decryptDrop(bytes,b.key),/Decryption failed/);
  for(const index of [0,5,20,bytes.length-1]){
    const altered=Buffer.from(bytes);altered[index]^=1;
    await assert.rejects(decryptDrop(altered,a.key));
  }
  await assert.rejects(decryptDrop(bytes.subarray(0,-1),a.key));
  await assert.rejects(encryptDrop(files,'files',a.file.size-1),/size limit/);
});
test('encrypted text is literal UTF-8, and locally generated ZIP checks CRCs and safe filenames',async()=>{
  const text='<script>no execution</script>\nGrüße 🔒';
  const a=await encryptDrop([new File([text],'text.txt')],'text');
  assert.deepEqual(await decryptDrop(await a.file.arrayBuffer(),a.key),{kind:'text',text});
  await assert.rejects(encryptDrop([new File(['x'.repeat(65537)],'text.txt')],'text'),/too large/);
  const zip=Buffer.from(await bundleZip([{name:'../unsafe.txt',data:Uint8Array.of(1,2,3)},{name:'CON',data:Uint8Array.of(4,5)}]).arrayBuffer());
  let offset=0;
  for(const expected of [[1,2,3],[4,5]]){
    assert.equal(zip.readUInt32LE(offset),0x04034b50);
    const n=zip.readUInt16LE(offset+26),len=zip.readUInt32LE(offset+18),name=zip.subarray(offset+30,offset+30+n).toString('utf8');
    assert.ok(!/[\\/]/.test(name));assert.notEqual(name,'CON');
    const data=zip.subarray(offset+30+n,offset+30+n+len);
    assert.deepEqual([...data],expected);assert.equal(zip.readUInt32LE(offset+14),crc32(data));offset+=30+n+len;
  }
  assert.equal(zip.readUInt32LE(offset),0x02014b50);assert.equal(zip.readUInt32LE(zip.length-22),0x06054b50);
});

test('request encryption keeps private keys separate, authenticates content and rejects incorrect keys or modified envelopes',async()=>{
  const {createRequestKeys,requestPublicKey,requestPrivateKey,encryptRequestFile,decryptRequestFile,encryptedRequestSize}=await import('../public/encryption.mjs');
  const a=await createRequestKeys(),b=await createRequestKeys();
  const pub=await requestPublicKey(a.publicKey,a.keyCheck),priv=await requestPrivateKey(a.privateKey,a.keyCheck);
  await assert.rejects(requestPublicKey(b.publicKey,a.keyCheck));
  await assert.rejects(requestPrivateKey(b.privateKey,a.keyCheck));
  await assert.rejects(requestPrivateKey(a.publicKey,a.keyCheck));
  const file=new File(['confidential request bytes'],'confidential request filename.txt');
  const cipher=await encryptRequestFile(file,pub);assert.equal(cipher.size,encryptedRequestSize(file));
  const bytes=Buffer.from(await cipher.arrayBuffer());assert.equal(bytes.subarray(0,4).toString(),'CD02');
  assert.ok(!bytes.includes(Buffer.from(file.name)));assert.ok(!bytes.includes(Buffer.from('confidential request bytes')));
  const result=await decryptRequestFile(bytes,priv);assert.equal(result.name,file.name);assert.equal(Buffer.from(result.data).toString(),'confidential request bytes');
  await assert.rejects(decryptRequestFile(bytes,await requestPrivateKey(b.privateKey,b.keyCheck)));
  for(const index of [0,5,259,260,280,bytes.length-1]){
    const modified=Buffer.from(bytes);modified[index]^=1;await assert.rejects(decryptRequestFile(modified,priv));
  }
  await assert.rejects(encryptRequestFile(file,pub,cipher.size-1),/size limit/);
});
