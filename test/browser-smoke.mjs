// Optional: requires Playwright and its installed Chromium (or set CHROMIUM_PATH).
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import net from 'node:net';
const require=createRequire(import.meta.url),{chromium}=require('playwright');
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const base=`http://127.0.0.1:${port}`,data=mkdtempSync(path.join(tmpdir(),'celex-browser-')),password='browser-test-password-2026';
const child=spawn(process.execPath,['--max-old-space-size=32','--max-semi-space-size=1','server.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',APP_ORIGIN:base,PUBLIC_ORIGIN:base,PUBLIC_LINKS_ENABLED:'1',PUBLIC_INBOX_ENABLED:'1',ADMIN_PASSWORD:password,DATA_DIR:data},stdio:'ignore'});
let browser;
async function checkBrand(page, light=false){
  const brand=await page.evaluate(async()=>{
    await document.fonts.ready;
    const css=getComputedStyle(document.documentElement);
    const loaded=[...document.fonts].filter(font=>font.status==='loaded').map(font=>font.family.replace(/[\"']/g,''));
    const signet=document.querySelector('.brand img');
    return {ink:css.getPropertyValue('--brand-ink').trim(),paper:css.getPropertyValue('--brand-paper').trim(),lime:css.getPropertyValue('--brand-lime').trim(),background:getComputedStyle(document.body).backgroundColor,inter:loaded.includes('Inter'),mono:loaded.includes('Martian Mono'),mark:signet?.complete&&signet.naturalWidth>0,fits:document.documentElement.scrollWidth<=innerWidth};
  });
  assert.deepEqual(brand,{ink:'#101010',paper:'#F8F7F2',lime:'#E1FF24',background:light?'rgb(248, 247, 242)':'rgb(16, 16, 16)',inter:true,mono:true,mark:true,fits:true});
}
// Layout contracts: the same live state must remain usable at the Celex breakpoints.
async function checkLayout(page,state,controls){
  const viewport=page.viewportSize();
  const originalMedia=await page.evaluate(()=>({
    colorScheme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',
    reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches?'reduce':'no-preference'
  }));
  for(const scheme of ['dark','light']){
    await page.emulateMedia({colorScheme:scheme,reducedMotion:'reduce'});
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:900});
      const report=await page.evaluate(async selectors=>{
        await document.fonts.ready;
        return {fits:document.documentElement.scrollWidth<=innerWidth,controls:selectors.map(selector=>{
          const el=document.querySelector(selector),rect=el?.getBoundingClientRect();
          return {selector,visible:Boolean(rect?.width&&rect?.height),inside:Boolean(rect&&rect.left>=0&&rect.right<=innerWidth+1),height:rect?.height,select:el?.tagName==='SELECT',paddingRight:el?parseFloat(getComputedStyle(el).paddingRight):0,appearance:el?getComputedStyle(el).appearance:''};
        })};
      },controls);
      assert.ok(report.fits,`${state} overflows at ${width}px / ${scheme}`);
      for(const control of report.controls){
        assert.ok(control.visible&&control.inside,`${state} ${control.selector} is clipped at ${width}px / ${scheme}`);
        assert.ok(control.height>=44,`${state} ${control.selector} is too small at ${width}px / ${scheme}`);
        if(control.select)assert.ok(control.paddingRight>=40&&control.appearance==='none','Select chevron needs its own inset');
      }
      if(process.env.SCREENSHOT_DIR&&(width===320||width===1280))await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,`layout-${state}-${width}-${scheme}.png`),fullPage:true});
    }
  }
  await page.setViewportSize(viewport);
  await page.emulateMedia(originalMedia);
}
/** The reader's own device settings: larger browser text, a touch screen and increased contrast. */
async function checkDeviceSettings(url, ready, prepare = async () => {}) {
  const large = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--blink-settings=defaultFontSize=24'] });
  try {
    const context = await large.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await page.locator(ready).first().waitFor();
    await prepare(page);
    const report = await page.evaluate(() => {
      const shown = [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().width && !el.closest('svg'));
      const size = (el) => parseFloat(getComputedStyle(el).fontSize);
      return {
        body: size(document.body),
        // innerWidth grows with the content on phones, so compare with the screen.
        fits: document.documentElement.scrollWidth <= screen.width,
        // 11px at the usual text size of 16px is 16.5px here.
        small: shown.filter((el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()) && size(el) < 16.4).map((el) => el.outerHTML.slice(0, 80)),
      };
    });
    assert.deepEqual(report, { body: 22.5, fits: true, small: [] }, 'Text follows the size set in the browser');
  } finally { await large.close(); }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.locator(ready).first().waitFor();
  await prepare(page);
  // iPhone browsers zoom into fields whose text is smaller than 16px.
  const fields = await page.evaluate(() => [...document.querySelectorAll('select, textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=color])')].filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).map((el) => el.outerHTML.slice(0, 80)));
  assert.deepEqual(fields, [], 'Fields on touch screens use at least 16px');
  for (const colorScheme of ['dark', 'light']) {
    const line = async (contrast) => {
      await page.emulateMedia({ colorScheme, contrast });
      return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--line').trim());
    };
    assert.notEqual(await line('more'), await line('no-preference'), `Increased contrast strengthens lines, ${colorScheme}`);
  }
  await context.close();
}
try{
  for(let i=0;i<80;i++){try{if((await fetch(base+'/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,25));}
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox']});
  const desktop=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'dark',acceptDownloads:true});const page=await desktop.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.locator('#inbox-files').waitFor({state:'attached'});await page.getByText('Max.',{exact:false}).first().waitFor();await checkBrand(page);
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-inbox-desktop.png'),fullPage:true});
  await checkDeviceSettings(base,'#start-transfer',async device=>{await device.locator('#inbox-files').setInputFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('notes')});await device.locator('#selected-files').waitFor();});
  await checkLayout(page,'send',['#inbox-drop .primary','#paste-files','#transfer-hours','#start-transfer']);
  const longName='very-long-file-name-'.repeat(9)+'report.txt';
  await page.locator('#inbox-files').setInputFiles({name:longName,mimeType:'text/plain',buffer:Buffer.from('layout fixture')});
  await page.locator('#selected-list').getByText(longName,{exact:true}).waitFor();
  await checkLayout(page,'selection',['#selected-list .actions button','#start-transfer']);
  await page.getByRole('button',{name:'Remove '+longName}).click();

  await page.evaluate(()=>{const data=new DataTransfer();data.setData('text/plain','Clipboard content');document.body.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));});
  await page.locator('#selected-list').getByText('clipboard.txt',{exact:true}).waitFor();await page.getByRole('button',{name:'Remove clipboard.txt'}).click();
  await page.evaluate(()=>{const data=new DataTransfer();data.items.add(new File([new Uint8Array([137,80,78,71])],'snapshot.png',{type:'image/png'}));document.body.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));});
  await page.locator('#selected-list').getByText('snapshot.png',{exact:true}).waitFor();await page.getByRole('button',{name:'Remove snapshot.png'}).click();
  await page.locator('#inbox-files').setInputFiles([{name:'Inbox Test.txt',mimeType:'text/plain',buffer:Buffer.from('anonymous upload')},{name:'Second Test.txt',mimeType:'text/plain',buffer:Buffer.from('second file')}]);
  await page.locator('#selected-list').getByText('Second Test.txt',{exact:true}).waitFor();await page.locator('#transfer-hours').selectOption('6');
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-transfer-selection.png'),fullPage:true});
  await page.locator('#start-transfer').click();await page.locator('#transfer-result').waitFor({state:'visible'});const transfer=await page.locator('#transfer-url').inputValue();assert.match(transfer,/\/share#[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);assert.equal(await page.locator('#encrypt-transfer').count(),0);
  await page.locator('#show-transfer-qr').click();await page.locator('#transfer-qr canvas').waitFor({state:'visible'});
  assert.equal(await page.locator('#transfer-qr canvas').evaluate(c=>c.width>100&&c.width===c.height&&c.getContext('2d').getImageData(0,0,1,1).data[0]===255),true);
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-transfer-result.png'),fullPage:true});
  await checkLayout(page,'transfer-result',['#copy-transfer','#show-transfer-qr','#new-transfer']);
  assert.equal(await page.locator('#show-transfer-qr').getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('a[href="/admin"]').count(),0);await page.goto(base+'/admin');await page.locator('#password').waitFor({state:'visible'});
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-admin-login.png'),fullPage:true});
  await page.locator('#password').fill(password);await page.locator('#login-form button[type=submit]').click();await page.locator('#dashboard').waitFor({state:'visible'});await page.locator('#file-list').getByText('encrypted-drop.bin',{exact:true}).waitFor();await checkBrand(page);
  await checkLayout(page,'dashboard',['#new-request','#drop-zone .primary','#retention','#refresh']);
  await page.locator('#files-input').setInputFiles({name:'Smoke Test.txt',mimeType:'text/plain',buffer:Buffer.from('Celex Drop test')});await page.locator('#file-list').getByText('Smoke Test.txt',{exact:true}).waitFor();
  await page.locator('#file-list .list-row').filter({hasText:'Smoke Test.txt'}).getByRole('button',{name:'Share'}).click();await page.locator('#grant-form button[type=submit]').click();await page.locator('#link-result').waitFor({state:'visible'});const share=await page.locator('#result-url').inputValue();await page.locator('#finish-link').click();
  const guest=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'light',acceptDownloads:true});const guestPage=await guest.newPage();guestPage.on('pageerror',e=>errors.push(e.message));guestPage.on('response',r=>{if(r.url()===base+'/api/public/download'&&r.status()>=400)console.error('Public download failed:',r.status());});await guestPage.goto(base);await guestPage.getByRole('heading',{name:'Share files'}).waitFor();await guestPage.getByText('Max.',{exact:false}).first().waitFor();await checkBrand(guestPage,true);assert.equal(await guestPage.locator('a[href="/admin"]').count(),0);if(process.env.SCREENSHOT_DIR)await guestPage.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-inbox-mobile.png'),fullPage:true});await guestPage.goto(transfer);await guestPage.locator('#retrieve-transfer').click();await guestPage.getByRole('heading',{name:'2 files'}).waitFor();
  await checkLayout(guestPage,'recipient',['#save-local','#shared-files .actions button']);
  const [single]=await Promise.all([guestPage.waitForEvent('download'),guestPage.getByRole('button',{name:'Download Inbox Test.txt'}).click()]);assert.equal(readFileSync(await single.path(),'utf8'),'anonymous upload');
  const [archive]=await Promise.all([guestPage.waitForEvent('download'),guestPage.getByRole('button',{name:'Download all (ZIP)'}).click()]);assert.equal(archive.suggestedFilename(),'Celex-Drop.zip');assert.equal(readFileSync(await archive.path()).readUInt32LE(0),0x04034b50);
  if(process.env.SCREENSHOT_DIR)await guestPage.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-transfer-recipient.png'),fullPage:true});
  assert.equal(await guestPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await guestPage.goto(share);await guestPage.locator('#retrieve-transfer').click();await guestPage.getByRole('heading',{name:'Smoke Test.txt'}).waitFor();const [download]=await Promise.all([guestPage.waitForEvent('download'),guestPage.getByRole('button',{name:'Download file'}).click()]);assert.equal(readFileSync(await download.path(),'utf8'),'Celex Drop test');
  await page.locator('#new-request').click();await page.locator('#request-label').fill('Receive files');await page.locator('#grant-form button[type=submit]').click();await page.locator('#link-result').waitFor({state:'visible'});const request=await page.locator('#result-url').inputValue(),adminCollect=await page.locator('#admin-receipt-url').inputValue();await page.locator('#finish-link').click();
  await guestPage.goto(request);await guestPage.getByRole('heading',{name:'Receive files'}).waitFor();await guestPage.locator('#public-files').setInputFiles({name:'Mobile Test.txt',mimeType:'text/plain',buffer:Buffer.from('mobile upload')});await guestPage.getByText('✓ Mobile Test.txt – uploaded').waitFor();
  const adminCollection=await desktop.newPage();await adminCollection.goto(adminCollect);await adminCollection.locator('#retrieve-transfer').click();
  await adminCollection.getByText('Mobile Test.txt',{exact:true}).waitFor();
  const [adminReceived]=await Promise.all([adminCollection.waitForEvent('download'),adminCollection.locator('#save-local').click()]);
  assert.equal(readFileSync(await adminReceived.path(),'utf8'),'mobile upload');
  await page.locator('#refresh').click();assert.equal(await page.locator('#file-list').getByText('Mobile Test.txt',{exact:true}).count(),0);
  // A pasted report link reaches the server without its decryption key.
  const reportBodies=[];page.on('request',r=>{if(r.url().includes('/api/report'))reportBodies.push(r.postData());});
  await page.locator('#report-link').fill(share);await page.locator('#report-form button').click();await page.locator('#report-result .list-row').waitFor();
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-report.png'),fullPage:true});
  page.once('dialog',d=>d.accept());await page.locator('#report-result').getByRole('button',{name:'Block and delete'}).click();await page.locator('#report-result').getByText('Blocked',{exact:false}).waitFor();
  assert.equal(await page.locator('#report-result button').count(),0);await page.locator('#file-list').getByText('Smoke Test.txt',{exact:true}).waitFor();
  const [reportToken,reportKey]=share.split('#')[1].split('.');assert.equal(reportBodies.length,2);assert.ok(reportKey&&reportBodies.every(b=>b.includes(reportToken)&&!b.includes(reportKey)));
  if(process.env.SCREENSHOT_DIR){await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-desktop.png'),fullPage:true});await guestPage.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-public-mobile.png'),fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'celex-dashboard-mobile.png'),fullPage:true});}
  assert.equal(await guestPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const requestPage=await desktop.newPage();requestPage.on('pageerror',e=>errors.push(e.message));
  await requestPage.goto(base);await requestPage.locator('#mode-request').click();await checkLayout(requestPage,'request-form',['#request-drop-label','#request-drop-hours','#create-request-drop']);await requestPage.locator('#request-drop-label').fill('Browser Request Test');await requestPage.locator('#create-request-drop').click();await requestPage.locator('#request-drop-result').waitFor({state:'visible'});
  const sendLink=await requestPage.locator('#request-upload-url').inputValue(),collectLink=await requestPage.locator('#request-collection-url').inputValue();
  assert.match(sendLink,/\/receive#/);assert.match(collectLink,/\/share#/);assert.notEqual(new URL(sendLink).hash,new URL(collectLink).hash);
  await requestPage.locator('#show-request-qr').click();await requestPage.locator('#request-qr canvas').waitFor({state:'visible'});
  if(process.env.SCREENSHOT_DIR)await requestPage.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'request-drop.png'),fullPage:true});
  await checkLayout(requestPage,'request-result',['#copy-request-link','#copy-collection-link','#open-collection','#new-request-drop']);
  const collectPage=await desktop.newPage();collectPage.on('pageerror',e=>errors.push(e.message));await collectPage.goto(collectLink);await collectPage.locator('#collection-empty').waitFor({state:'visible'});
  await checkLayout(collectPage,'collection-empty',['#refresh-collection','#close-collection']);
  await guestPage.goto(sendLink);await guestPage.getByRole('heading',{name:'Browser Request Test'}).waitFor();await guestPage.locator('#public-files').setInputFiles({name:'Requested.txt',mimeType:'text/plain',buffer:Buffer.from('Request Drop test')});await guestPage.getByText('✓ Requested.txt – uploaded').waitFor();
  await collectPage.locator('#refresh-collection').click();await collectPage.locator('#retrieve-transfer').click();await collectPage.getByText('Requested.txt',{exact:true}).waitFor();const [received]=await Promise.all([collectPage.waitForEvent('download'),collectPage.getByRole('button',{name:'Download file'}).click()]);assert.equal(readFileSync(await received.path(),'utf8'),'Request Drop test');
  collectPage.once('dialog',d=>d.accept());await collectPage.locator('#close-collection').click();await collectPage.getByText('Uploads closed',{exact:true}).waitFor();
  await guestPage.reload();await guestPage.getByText('Link is invalid, expired or revoked.',{exact:true}).waitFor();
  assert.equal(await collectPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const textPage=await desktop.newPage();textPage.on('pageerror',e=>errors.push(e.message));
  await textPage.goto(base);await textPage.locator('#mode-text').click();
  const sample='<b>Text Drop</b>\nGrüße',dropPassword='browser-drop-password';
  await textPage.locator('#text-input').fill(sample);await textPage.locator('#protect-transfer').check();await textPage.locator('#transfer-password').fill(dropPassword);
  await checkLayout(textPage,'text-compose',['#text-input','#transfer-hours','#transfer-password','#start-transfer']);
  await textPage.locator('#start-transfer').click();await textPage.locator('#receipt-section').waitFor({state:'visible'});
  const textLink=await textPage.locator('#transfer-url').inputValue(),receiptLink=await textPage.locator('#receipt-url').inputValue();
  assert.match(receiptLink,/\/receipt#/);assert.notEqual(new URL(textLink).hash,new URL(receiptLink).hash);
  await checkLayout(textPage,'text-result',['#copy-transfer','#copy-receipt','#open-receipt','#new-transfer']);
  const receiptPage=await desktop.newPage();receiptPage.on('pageerror',e=>errors.push(e.message));
  await receiptPage.goto(receiptLink);await receiptPage.locator('#receipt-content').waitFor({state:'visible'});assert.equal(await receiptPage.locator('#receipt-downloads').textContent(),'0');assert.equal(await receiptPage.locator('#receipt-text-views').textContent(),'0');
  await guestPage.goto(textLink);await guestPage.locator('#unlock-form').waitFor({state:'visible'});
  assert.equal(await guestPage.locator('#text-result').isVisible(),false);assert.equal(await guestPage.locator('#download-form').isVisible(),false);
  await checkLayout(guestPage,'protected-unlock',['#unlock-password','#unlock-submit']);
  await guestPage.locator('#unlock-password').fill('wrong-password');await guestPage.locator('#unlock-submit').click();await guestPage.waitForFunction(()=>/password/i.test(document.querySelector('#unlock-error').textContent));
  await guestPage.locator('#unlock-password').fill(dropPassword);await guestPage.locator('#unlock-submit').click();await guestPage.locator('#retrieve-transfer').click();await guestPage.locator('#received-text').waitFor({state:'visible'});
  assert.equal(await guestPage.locator('#received-text').inputValue(),sample);assert.equal(await guestPage.locator('#received-text').getAttribute('readonly'),'');
  await checkLayout(guestPage,'received-text',['#received-text','#copy-text','#save-local']);
  const [textDownload]=await Promise.all([guestPage.waitForEvent('download'),guestPage.locator('#save-local').click()]);assert.equal(readFileSync(await textDownload.path(),'utf8'),sample);
  await receiptPage.locator('#refresh-receipt').click();await receiptPage.waitForFunction(()=>document.querySelector('#receipt-downloads').textContent==='1');assert.equal(await receiptPage.locator('#receipt-text-views').textContent(),'0');
  await checkLayout(receiptPage,'receipt',['#refresh-receipt']);
  await guestPage.reload();await guestPage.locator('#unlock-form').waitFor({state:'visible'});
  // Private control permits revocation without admin credentials.
  await checkLayout(receiptPage,'transfer-control',['#revoke-transfer','#delete-transfer']);
  receiptPage.once('dialog',d=>d.accept());await receiptPage.locator('#revoke-transfer').click();
  await receiptPage.waitForFunction(()=>document.querySelector('#receipt-meta').textContent.startsWith('Revoked'));
  await guestPage.reload();await guestPage.getByText('Link is invalid, expired or revoked.',{exact:true}).waitFor();
  // Encrypted single-use multi-file transfer: key never appears in HTTP requests.
  const encryptedPage=await desktop.newPage();encryptedPage.on('pageerror',e=>errors.push(e.message));
  const sent=[];encryptedPage.on('request',request=>{if(request.url().includes('/api/inbox/transfer')&&request.method()==='POST')sent.push(request.postDataBuffer());});
  await encryptedPage.goto(base);await encryptedPage.locator('#transfer-settings').waitFor({state:'visible'});
  await encryptedPage.locator('#inbox-files').setInputFiles([
    {name:'Confidential name.txt',mimeType:'text/plain',buffer:Buffer.from('CONFIDENTIAL_CONTENT_A')},
    {name:'Second name.txt',mimeType:'text/plain',buffer:Buffer.from('CONFIDENTIAL_CONTENT_B')}
  ]);
  await encryptedPage.locator('#one-time-transfer').check();assert.equal(await encryptedPage.locator('#encrypt-transfer').count(),0);
  await checkLayout(encryptedPage,'encrypted-compose',['#transfer-hours','#start-transfer']);
  await encryptedPage.locator('#start-transfer').click();await encryptedPage.locator('#receipt-section').waitFor({state:'visible'});
  const encryptedLink=await encryptedPage.locator('#transfer-url').inputValue(),encryptedReceipt=await encryptedPage.locator('#receipt-url').inputValue();
  assert.match(encryptedLink,/\/share#[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
  const [capability,key]=new URL(encryptedLink).hash.slice(1).split('.');
  for(const body of sent.filter(Boolean))for(const value of [key,'Confidential name.txt','CONFIDENTIAL_CONTENT_A','CONFIDENTIAL_CONTENT_B'])assert.ok(!body.includes(Buffer.from(value)));
  await encryptedPage.locator('#show-transfer-qr').click();await encryptedPage.locator('#transfer-qr canvas').waitFor({state:'visible'});
  const encryptedRecipient=await guest.newPage();encryptedRecipient.on('pageerror',e=>errors.push(e.message));
  await encryptedRecipient.goto(base+'/share#'+capability);await encryptedRecipient.getByText('The encryption key is missing or incorrect. Use the complete share link.',{exact:true}).waitFor();
  await encryptedRecipient.goto(encryptedLink);await encryptedRecipient.locator('#retrieve-transfer').waitFor({state:'visible'});
  await checkLayout(encryptedRecipient,'encrypted-recipient',['#retrieve-transfer']);
  const privateReceipt=await desktop.newPage();privateReceipt.on('pageerror',e=>errors.push(e.message));
  await privateReceipt.goto(encryptedReceipt);await privateReceipt.locator('#receipt-content').waitFor({state:'visible'});
  assert.equal(await privateReceipt.locator('#receipt-downloads').textContent(),'0');
  await encryptedRecipient.locator('#retrieve-transfer').click();await encryptedRecipient.locator('#save-local').waitFor({state:'visible'});
  await encryptedRecipient.getByText('Confidential name.txt',{exact:true}).waitFor();
  await checkLayout(encryptedRecipient,'decrypted-files',['#save-local','#shared-files .actions button']);
  const [decryptedZip]=await Promise.all([encryptedRecipient.waitForEvent('download'),encryptedRecipient.locator('#save-local').click()]);
  const zipData=readFileSync(await decryptedZip.path());assert.equal(zipData.readUInt32LE(0),0x04034b50);assert.ok(zipData.includes(Buffer.from('CONFIDENTIAL_CONTENT_A')));assert.ok(zipData.includes(Buffer.from('CONFIDENTIAL_CONTENT_B')));
  await privateReceipt.locator('#refresh-receipt').click();await privateReceipt.waitForFunction(()=>document.querySelector('#receipt-downloads').textContent==='1');
  await encryptedRecipient.reload();await encryptedRecipient.getByText('This one-time transfer has already been used.',{exact:true}).waitFor();
  privateReceipt.once('dialog',d=>d.accept());await privateReceipt.locator('#delete-transfer').click();await privateReceipt.waitForFunction(()=>document.querySelector('#receipt-meta').textContent.startsWith('Deleted'));
  await encryptedRecipient.reload();await encryptedRecipient.getByText('Link is invalid, expired or revoked.',{exact:true}).waitFor();
  // Single-use encrypted text is not retrieved just by opening the recipient page.
  const onceText=await desktop.newPage();onceText.on('pageerror',e=>errors.push(e.message));
  await onceText.goto(base);await onceText.locator('#mode-text').click();await onceText.locator('#text-input').fill('Single-use note');
  await onceText.locator('#one-time-transfer').check();await onceText.locator('#start-transfer').click();await onceText.locator('#receipt-section').waitFor({state:'visible'});
  const onceTextLink=await onceText.locator('#transfer-url').inputValue();
  await guestPage.goto(onceTextLink);await guestPage.locator('#retrieve-transfer').waitFor({state:'visible'});assert.equal(await guestPage.locator('#received-text').isVisible(),false);
  await guestPage.reload();await guestPage.locator('#retrieve-transfer').click();await guestPage.locator('#received-text').waitFor({state:'visible'});
  assert.equal(await guestPage.locator('#received-text').inputValue(),'Single-use note');
  await guestPage.reload();await guestPage.getByText('This one-time transfer has already been used.',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);console.log('Browser smoke test passed: desktop login/upload/share, mobile anonymous download/request upload, dashboard update, no horizontal overflow or page errors.');
}finally{await browser?.close();child.kill();await new Promise(r=>child.once('exit',r));rmSync(data,{recursive:true,force:true});}
