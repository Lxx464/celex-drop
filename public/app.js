const $=id=>document.getElementById(id);
const show=(el,visible=true)=>el.classList.toggle('hidden',!visible);
const mk=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;};
function size(n){if(n<1024)return `${n} B`;const u=['KiB','MiB','GiB','TiB'];let x=n/1024,i=0;while(x>=1024&&i<u.length-1){x/=1024;i++;}return `${new Intl.NumberFormat('en-GB',{maximumFractionDigits:1}).format(x)} ${u[i]}`;}
const date=t=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short'}).format(t);
let noticeTimer;
function notice(text,error=false){const e=$('notice');e.textContent=text;e.classList.toggle('error',error);show(e);clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>show(e,false),5500);}
async function api(url,options={}){
  const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
  let b;try{b=await r.json();}catch{b={error:'Unexpected server response.'};}
  if(!r.ok){const e=new Error(b.error||'Request failed.');e.status=r.status;throw e;}return b;
}
function action(label,fn,cls=''){const b=mk('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;}
function uploader(file,url,headers,onProgress){return new Promise((resolve,reject)=>{
  const x=new XMLHttpRequest();x.open('POST',url);x.setRequestHeader('Content-Type','application/octet-stream');x.setRequestHeader('X-File-Name',encodeURIComponent(file.name));for(const [k,v] of Object.entries(headers))x.setRequestHeader(k,v);
  x.upload.onprogress=e=>{if(e.lengthComputable)onProgress(e.loaded/e.total*100);};
  x.onload=()=>{let b;try{b=JSON.parse(x.responseText);}catch{b={};}if(x.status>=200&&x.status<300)resolve(b);else reject(new Error(b.error||`Upload failed (${x.status}).`));};
  x.onerror=()=>reject(new Error('Connection interrupted.'));x.onabort=()=>reject(new Error('Upload cancelled.'));x.timeout=300000;x.ontimeout=()=>reject(new Error('Upload timed out.'));x.send(file);
});}
function mountDrop(zone,input,onFiles){let depth=0;zone.addEventListener('dragenter',e=>{e.preventDefault();depth++;zone.classList.add('over');});zone.addEventListener('dragover',e=>e.preventDefault());zone.addEventListener('dragleave',()=>{if(--depth<=0){depth=0;zone.classList.remove('over');}});zone.addEventListener('drop',e=>{e.preventDefault();depth=0;zone.classList.remove('over');onFiles([...e.dataTransfer.files]);});input.addEventListener('change',()=>{const files=[...input.files];input.value='';onFiles(files);});}
function uploadQueue({list,input,zone,endpoint,headers,canUpload,after}){
  let busy=false;
  async function run(files){if(!files.length)return;if(busy){notice('Wait for the current uploads to finish.');return;}busy=true;input.disabled=true;list.replaceChildren();let succeeded=0;
    try{for(const file of files){const row=mk('div','upload-line');const status=mk('div','',file.name);const progress=mk('progress');progress.max=100;progress.value=0;progress.setAttribute('aria-label',`Upload: ${file.name}`);row.append(status,progress);list.append(row);
      try{const invalid=canUpload?.(file);if(invalid)throw new Error(invalid);await uploader(file,endpoint,headers(),n=>progress.value=n);progress.value=100;status.textContent=`✓ ${file.name} – uploaded`;succeeded++;}
      catch(e){status.textContent=`${file.name} – ${e.message}`;status.classList.add('error-text');progress.remove();}
      await after?.();
    }}finally{busy=false;input.disabled=false;}
    notice(`${succeeded} of ${files.length} files uploaded.`,succeeded!==files.length);
  }
  mountDrop(zone,input,run);
}
function row(icon,heading,meta,buttons=[]){const r=mk('div','list-row'),info=mk('div','row-info'),actions=mk('div','actions');info.append(mk('strong','',heading),mk('div','row-meta',meta));r.append(mk('div','file-icon',icon),info);if(buttons.length){actions.append(...buttons);r.append(actions);}return r;}
const publicRoute=['/share','/receive','/receipt'].includes(location.pathname);
function mountQR(button,panel,input) {
  const canvas=panel.querySelector('canvas');let run=0;
  function reset(){run++;show(panel,false);button.textContent='Show QR code';button.setAttribute('aria-expanded','false');button.disabled=false;canvas.width=0;canvas.height=0;}
  button.addEventListener('click',async()=>{
    if(!panel.classList.contains('hidden')){reset();return;}
    const current=++run,url=input.value;if(!url)return;
    button.disabled=true;
    try{
      const {default:qrcode}=await import('/static/vendor/qrcode.mjs');
      if(current!==run||input.value!==url)return;
      const qr=qrcode(0,'M');qr.addData(url,'Byte');qr.make();
      const n=qr.getModuleCount(),scale=4;canvas.width=canvas.height=(n+8)*scale;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#101010';
      for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x))ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
      show(panel);button.textContent='Hide QR code';button.setAttribute('aria-expanded','true');
    }catch{notice('Could not generate the QR code. Copy the link instead.',true);}
    finally{if(current===run)button.disabled=false;}
  });
  return reset;
}
function mountPaste(button,onFiles,available) {
  function textFile(text){return text?[new File([text],'clipboard.txt',{type:'text/plain'})]:[];}
  document.addEventListener('paste',e=>{
    if(!available()||e.target.closest?.('input:not([type=file]), textarea, [contenteditable=true]'))return;
    if(!e.clipboardData)return;
    const files=[...e.clipboardData.files];
    const added=files.length?files:textFile(e.clipboardData.getData('text/plain'));
    if(added.length){e.preventDefault();onFiles(added);}
  });
  show(button);
  button.addEventListener('click',async()=>{
    if(!available())return;
    button.disabled=true;
    try{
      let added=[];
      if(navigator.clipboard?.read){
        for(const item of await navigator.clipboard.read()){
          const image=item.types.find(t=>['image/png','image/jpeg','image/webp','image/gif'].includes(t));
          if(image){const blob=await item.getType(image);added.push(new File([blob],`clipboard.${image.split('/')[1].replace('jpeg','jpg')}`,{type:image}));}
          else if(item.types.includes('text/plain'))added.push(...textFile(await (await item.getType('text/plain')).text()));
        }
      }else if(navigator.clipboard?.readText){added=textFile(await navigator.clipboard.readText());}
      else throw new Error('Clipboard unavailable');
      if(!available())return;
      if(added.length)onFiles(added);else notice('Clipboard is empty or contains an unsupported format.',true);
    }catch{notice('Clipboard access unavailable. Press Ctrl+V or Cmd+V to paste, or choose files.',true);}
    finally{button.disabled=$('inbox-files').disabled;}
  });
}
function requestDropUI(settings) {
  const form=$('request-drop-form'),result=$('request-drop-result'),button=$('create-request-drop');
  const upload=$('request-upload-url'),collection=$('request-collection-url');
  const resetQR=mountQR($('show-request-qr'),$('request-qr'),upload);
  $('request-drop-limit').textContent=`Up to ${settings.maxFiles} files · ${size(settings.maxTransfer)} total · stored until expiry`;
  form.addEventListener('submit',async e=>{
    e.preventDefault();button.disabled=true;$('mode-send').disabled=true;$('mode-text').disabled=true;
    try{
      const r=await api('/api/inbox/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({label:$('request-drop-label').value,hours:Number($('request-drop-hours').value)})});
      upload.value=r.uploadLink;collection.value=r.collectionLink;$('open-collection').href=r.collectionLink;
      $('request-drop-meta').textContent=`Expires ${date(r.expires)}`;
      show(form,false);show(result);$('copy-request-link').focus();
    }catch(e){notice(e.message,true);}
    finally{button.disabled=false;$('mode-send').disabled=false;$('mode-text').disabled=false;}
  });
  $('copy-request-link').addEventListener('click',()=>copyValue(upload,$('copy-request-status')));
  $('copy-collection-link').addEventListener('click',()=>copyValue(collection,$('copy-collection-status')));
  $('new-request-drop').addEventListener('click',()=>{
    upload.value=collection.value='';$('open-collection').href='#';$('copy-request-status').textContent=$('copy-collection-status').textContent='';
    resetQR();form.reset();show(result,false);show(form);$('request-drop-label').focus();
  });
}
function mountModes(settings,switchTransfer){
  show($('drop-modes'));requestDropUI(settings);
  function mode(kind){
    if(kind!=='request'&&!switchTransfer(kind))return;
    for(const [id,value] of [['mode-send','files'],['mode-text','text'],['mode-request','request']])$(id).setAttribute('aria-pressed',String(kind===value));
    show($('share-mode'),kind!=='request');show($('request-mode'),kind==='request');
    $('inbox-title').textContent=kind==='request'?'Request files':kind==='text'?'Share text':'Share files';
    $('inbox-desc').textContent=kind==='request'?'Create an upload link and collect files privately.':kind==='text'?'Paste text and share a link the recipient can open and copy.':'Upload your files and share one download link.';
  }
  $('mode-send').addEventListener('click',()=>mode('files'));
  $('mode-text').addEventListener('click',()=>mode('text'));
  $('mode-request').addEventListener('click',()=>mode('request'));
}
function transferUI(settings) {
  const input=$('inbox-files'),zone=$('inbox-drop'),start=$('start-transfer'),list=$('selected-list');
  const textInput=$('text-input'),protect=$('protect-transfer'),password=$('transfer-password');
  let files=[],busy=false,staging=null,failed=0,mode='files';
  const textBytes=()=>new TextEncoder().encode(textInput.value).length;
  const resetQR=mountQR($('show-transfer-qr'),$('transfer-qr'),$('transfer-url'));
  show($('transfer-settings'));
  function renderSelection(){
    const total=files.reduce((n,f)=>n+f.size,0),locked=busy||Boolean(staging),isText=mode==='text',bytes=textBytes();
    $('selected-summary').textContent=`${files.length} ${files.length===1?'file':'files'} · ${size(total)}`;
    list.replaceChildren();
    for(const [i,f] of files.entries()){
      const remove=action('Remove',()=>{files.splice(i,1);renderSelection();},'subtle');remove.disabled=busy||Boolean(staging);remove.setAttribute('aria-label',`Remove ${f.name}`);
      list.append(row('↧',f.name,size(f.size),[remove]));
    }
    show($('selected-files'),files.length>0);
    show($('file-compose'),!isText);show($('text-compose'),isText);
    $('text-size').textContent=`${size(bytes)} / ${size(settings.maxText)}`;$('text-size').classList.toggle('error-text',bytes>settings.maxText);
    for(const id of ['inbox-files','mode-send','mode-text','mode-request','paste-files','clear-files','transfer-hours','text-input','protect-transfer','transfer-password'])$(id).disabled=locked;
    show($('transfer-password-field'),protect.checked);
    start.disabled=busy||(!staging&&(isText?(!bytes||bytes>settings.maxText):!files.length));
    start.textContent=busy?'Uploading…':staging?'Retry creating link':'Create link';
  }
  function addFiles(added){
    if(busy||staging||mode!=='files')return;
    const valid=added.filter(f=>f.size>0&&f.size<=settings.maxFile);
    if(valid.length!==added.length)notice('Empty or oversized files were skipped.',true);
    if(files.length+valid.length>settings.maxFiles||[...files,...valid].reduce((n,f)=>n+f.size,0)>settings.maxTransfer){notice('The transfer exceeds the file count or total size limit.',true);return;}
    files.push(...valid);renderSelection();
  }
  mountDrop(zone,input,addFiles);
  mountPaste($('paste-files'),addFiles,()=>mode==='files'&&!busy&&!staging&&!$('share-mode').classList.contains('hidden')&&!$('transfer-compose').classList.contains('hidden'));
  $('clear-files').addEventListener('click',()=>{files=[];renderSelection();});
  textInput.addEventListener('input',renderSelection);protect.addEventListener('change',()=>{if(!protect.checked)password.value='';renderSelection();if(protect.checked)password.focus();});
  async function finish(){
    const result=await api('/api/inbox/transfer/finish',{method:'POST',headers:{Authorization:`Bearer ${staging}`}});
    $('transfer-url').value=result.link;
    $('transfer-result-meta').textContent=`${result.text?'Text Drop':result.count+' '+(result.count===1?'file':'files')}${result.protected?' · Password protected':''} · Expires ${date(result.expires)}`;
    $('transfer-partial').textContent='Some uploads failed. This link contains only the files on the server.';
    show($('transfer-partial'),failed>0);
    $('transfer-success-list').replaceChildren(...result.files.map(f=>row('↧',f.name,size(f.bytes))));
    show($('transfer-success-list'),!result.text);
    $('transfer-help').textContent=result.protected?'The recipient must enter the password. Share it separately. Save both links now.':'Anyone with this link can access the transfer until expiry. Save both links now.';
    show($('receipt-section'),Boolean(result.receiptLink));$('receipt-url').value=result.receiptLink||'';$('open-receipt').href=result.receiptLink||'#';
    $('new-transfer').textContent=result.text?'Share more text':'Send more files';
    show($('transfer-compose'),false);show($('transfer-result'));$('copy-transfer').focus();staging=null;password.value='';
  }
  start.addEventListener('click',async()=>{
    if(busy||(!staging&&(mode==='text'?(!textBytes()||textBytes()>settings.maxText):!files.length)))return;
    if(!staging&&protect.checked&&(Array.from(password.value).length<8||Array.from(password.value).length>128)){notice('Use a password of 8–128 characters.',true);password.focus();return;}
    busy=true;renderSelection();
    try{
      if(!staging){
        const result=await api('/api/inbox/transfer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hours:Number($('transfer-hours').value),mode,...(protect.checked?{password:password.value}:{})})});
        staging=result.token;failed=0;password.value='';$('inbox-list').replaceChildren();renderSelection();
        const queue=mode==='text'?[new File([textInput.value],'text.txt',{type:'text/plain'})]:files;
        for(const file of queue){
          const line=mk('div','upload-line'),status=mk('div','',file.name),progress=mk('progress');
          progress.max=100;progress.value=0;progress.setAttribute('aria-label',`Upload: ${file.name}`);line.append(status,progress);$('inbox-list').append(line);
          try{await uploader(file,'/api/inbox/transfer/upload',{Authorization:`Bearer ${staging}`},n=>progress.value=n);progress.value=100;status.textContent=`✓ ${file.name} – uploaded`;}
          catch(e){failed++;status.textContent=`${file.name} – ${e.message}`;status.classList.add('error-text');progress.remove();}
        }
      }
      start.textContent='Creating link…';await finish();
    }catch(e){if(e.status===400||e.status===404){staging=null;}notice(e.message,true);}
    finally{busy=false;renderSelection();}
  });
  $('copy-transfer').addEventListener('click',()=>copyValue($('transfer-url'),$('transfer-copy-status')));
  $('copy-receipt').addEventListener('click',()=>copyValue($('receipt-url'),$('receipt-copy-status')));
  function reset(){
    resetQR();files=[];textInput.value='';staging=null;failed=0;protect.checked=false;password.value='';
    $('transfer-url').value=$('receipt-url').value='';$('open-receipt').href='#';$('transfer-copy-status').textContent=$('receipt-copy-status').textContent='';
    $('inbox-list').replaceChildren();show($('transfer-result'),false);show($('transfer-compose'));renderSelection();
  }
  $('new-transfer').addEventListener('click',()=>{reset();(mode==='text'?textInput:input).focus();});
  renderSelection();
  return next=>{
    if(next===mode)return true;
    if(busy||staging)return false;
    if(!$('transfer-result').classList.contains('hidden')){
      if(!confirm('Start another transfer? Save the current share and receipt links first.'))return false;
      reset();
    }
    mode=next;renderSelection();if(mode==='text')textInput.focus();return true;
  };
}
async function copyValue(input,status,label='Link'){
  try{await navigator.clipboard.writeText(input.value);status.textContent=label+' copied.';}
  catch{input.focus();input.select();status.textContent='Copy the selected '+label.toLowerCase()+' manually.';}
}
if($('inbox-view')){
  try {
    const settings=await api('/api/inbox');
    $('inbox-limit').textContent=settings.sharing?`Max. ${size(settings.maxFile)} per file · ${size(settings.maxTransfer)} per transfer · ${settings.maxFiles} files`:`Max. ${size(settings.maxFile)} per file · Stored for ${settings.retentionHours} hours`;
    $('inbox-files').disabled=false;
    if(settings.sharing){mountModes(settings,transferUI(settings));}
    else{
      $('inbox-title').textContent='Send files';$('inbox-desc').textContent='Files are delivered privately to the server owner.';
      uploadQueue({list:$('inbox-list'),input:$('inbox-files'),zone:$('inbox-drop'),endpoint:'/api/inbox/upload',headers:()=>({}),canUpload:file=>file.size>settings.maxFile?'File too large.':null});
    }
  } catch(e) { $('inbox-limit').textContent=e.message;notice(e.message,true); }
}else if(publicRoute){
  // Navigating between two share URLs may only change the fragment. Reauthorize and discard the previous view.
  window.addEventListener('hashchange',()=>location.reload());
  const secret=location.hash.slice(1),kind=location.pathname==='/share'?'share':location.pathname==='/receipt'?'receipt':'request';
  const h={Authorization:`Bearer ${secret}`};let state;
  async function refreshPublic(){state=await api(`/api/public/${kind}`,{headers:h});return state;}
  function loadingError(e){show($('public-loading'));$('public-loading').classList.add('error-text');$('public-loading').textContent=e.message;}
  async function renderReceipt(){
    await refreshPublic();show($('public-loading'),false);show($('receipt-content'));show($('recipient-note'),false);
    $('receipt-meta').textContent=state.revoked?'Revoked':'Expires '+date(state.expires);
    $('receipt-downloads').textContent=state.downloads;$('receipt-last-download').textContent=state.lastDownload?'Last: '+date(state.lastDownload):'No downloads yet';
    show($('receipt-text-stat'),state.text);$('receipt-text-views').textContent=state.textViews;$('receipt-last-text').textContent=state.lastTextView?'Last: '+date(state.lastTextView):'No text views yet';
  }
  async function renderRecipient(){
    await refreshPublic();
    const text=state.text?await api('/api/public/text',{headers:h}):null;
    show($('public-loading'),false);show($('unlock-form'),false);show($('public-content'));
    if(kind==='share'){
      $('public-title').textContent=state.text?'Text Drop':state.name;
      $('public-detail').textContent=`${state.collection?`${state.files.length} ${state.files.length===1?'file':'files'} · `:''}${size(state.bytes)} · Expires ${date(state.expires)}`;
      $('download-token').value=secret;$('download-unlock').disabled=!h['X-Drop-Unlock'];$('download-unlock').value=h['X-Drop-Unlock']||'';show($('download-form'),!state.collection||state.files.length>0);
      if(state.collection){
        show($('collection-controls'));show($('collection-empty'),state.files.length===0);show($('close-collection'),state.accepting);
        $('collection-state').textContent=state.accepting?'Accepting uploads':'Uploads closed';
        $('refresh-collection').addEventListener('click',()=>location.reload());
        $('close-collection').addEventListener('click',async()=>{
          if(!confirm('Close this upload link? Received files will still be available until expiry.'))return;
          $('close-collection').disabled=true;try{await api('/api/public/collect/close',{method:'POST',headers:h});location.reload();}catch(e){notice(e.message,true);$('close-collection').disabled=false;}
        });
      }
      if(state.files?.length>1){
        $('download-choice').disabled=false;$('download-choice').value='all';$('download-button').textContent='Download all (ZIP)';show($('shared-files'));
        for(const f of state.files){
          const form=mk('form','file-download');form.method='POST';form.action='/api/public/download';
          for(const [name,value] of [['token',secret],['file',f.id],...(h['X-Drop-Unlock']?[['unlock',h['X-Drop-Unlock']]]:[])]){const field=mk('input');field.type='hidden';field.name=name;field.value=value;form.append(field);}
          const button=mk('button','','Download');button.type='submit';button.setAttribute('aria-label',`Download ${f.name}`);form.append(button);
          $('shared-files').append(row('↧',f.name,size(f.bytes),[form]));
        }
      }else if(state.files?.length===1){
        $('download-choice').disabled=false;$('download-choice').value=state.files[0].id;
        if(state.collection){show($('shared-files'));$('shared-files').append(row('↧',state.files[0].name,size(state.files[0].bytes)));}
      }
      if(text){
        $('received-text').value=text.text;show($('text-result'));
        $('download-button').textContent='Download text';$('download-button').classList.remove('primary');
        $('copy-text').addEventListener('click',()=>copyValue($('received-text'),$('text-copy-status'),'Text'));
      }
    }
    else{
      $('public-title').textContent=state.label;$('public-detail').textContent=`Send files · Expires ${date(state.expires)}`;show($('public-upload'));
      function quota(){$('public-quota').textContent=`${state.remainingFiles} files left · ${size(state.remainingBytes)} available · max. ${size(state.maxFile)} per file`;}
      quota();uploadQueue({list:$('public-list'),input:$('public-files'),zone:$('public-drop'),endpoint:'/api/public/upload',headers:()=>h,canUpload:file=>file.size>state.maxFile?'File too large.':file.size>state.remainingBytes||state.remainingFiles<1?'Link limit reached.':null,after:async()=>{try{await refreshPublic();quota();}catch(e){notice(e.message,true);}}});
    }
  }
  try{
    if(!/^[A-Za-z0-9_-]{43}$/.test(secret))throw new Error('The link is incomplete.');
    if(kind==='receipt'){
      await renderReceipt();
      $('refresh-receipt').addEventListener('click',async()=>{
        $('refresh-receipt').disabled=true;try{await renderReceipt();}catch(e){show($('receipt-content'),false);loadingError(e);}finally{$('refresh-receipt').disabled=false;}
      });
    }else await renderRecipient();
  }catch(e){
    if(kind==='share'&&e.status===401){
      show($('public-loading'),false);show($('unlock-form'));$('unlock-password').focus();
      $('unlock-form').addEventListener('submit',async e=>{
        e.preventDefault();$('unlock-submit').disabled=true;$('unlock-error').textContent='';
        try{
          const r=await api('/api/public/unlock',{method:'POST',headers:{...h,'Content-Type':'application/json'},body:JSON.stringify({password:$('unlock-password').value})});
          h['X-Drop-Unlock']=r.unlock;$('unlock-password').value='';
          await renderRecipient();$('public-title').setAttribute('tabindex','-1');$('public-title').focus();
        }catch(e){
          if(e.status===404){show($('unlock-form'),false);show($('public-content'),false);loadingError(e);}
          else{show($('public-content'),false);show($('unlock-form'));$('unlock-error').textContent=e.message;}
        }finally{$('unlock-submit').disabled=false;}
      });
    }else{show($('public-content'),false);loadingError(e);}
  }
}else{
  let csrf='',state=null,grantKind='request',grantFile='';
  function loggedOut(){csrf='';state=null;show($('login-view'));show($('dashboard'),false);show($('logout'),false);}
  function loggedIn(){show($('login-view'),false);show($('dashboard'));show($('logout'));}
  async function write(url,method='POST',data){return api(url,{method,headers:{'X-CSRF-Token':csrf,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});}
  async function perform(fn){try{await fn();}catch(e){if(e.status===401)loggedOut();notice(e.message,true);}}
  function render(){
    $('storage-number').textContent=size(state.used);$('storage-detail').textContent=`of ${size(state.limit)} used`;$('storage-bar').value=Math.min(100,state.used/state.limit*100);$('max-file').textContent=`Max. ${size(state.maxFile)} per file`;
    $('link-status').textContent=state.publicEnabled?'External links enabled':'External links disabled';$('link-status').classList.toggle('on',state.publicEnabled);$('new-request').disabled=!state.publicEnabled;show($('inbox-status'),state.inboxEnabled);$('inbox-status').textContent='Public uploads enabled · max. 24 h';
    const files=$('file-list');files.replaceChildren();
    if(!state.files.length)files.append(mk('p','empty','No files uploaded yet.'));
    for(const f of state.files){const d=mk('a','button','Download');d.href=`/api/file/${f.id}`;const s=action('Share',()=>openGrant('share',f));s.disabled=!state.publicEnabled;const del=action('Delete',()=>perform(async()=>{if(!confirm(`Delete “${f.name}”? It will no longer be downloadable.`))return;await write(`/api/file/${f.id}`,'DELETE');await refresh();notice('File deleted.');}),'subtle danger');files.append(row('↧',f.name,`${size(f.bytes)} · ${f.source?.startsWith('inbox:')?'Public transfer':f.source==='inbox'?'Public inbox':f.source?'Received':'Uploaded'} · until ${date(f.expires)}`,[d,s,del]));}
    const grants=$('grant-list');grants.replaceChildren();
    if(!state.grants.length)grants.append(mk('p','empty','No links yet.'));
    for(const g of state.grants){let meta=`${g.kind==='share'?'Download':'Upload request'} · ${g.revoked?'Revoked':`until ${date(g.expires)}`}`;if(g.kind==='request')meta+=` · ${g.used_files}/${g.max_files} files · ${size(g.used_bytes)}/${size(g.max_bytes)}`;const buttons=[];if(!g.revoked)buttons.push(action('Revoke',()=>perform(async()=>{if(!confirm('Revoke this link?'))return;await write(`/api/grant/${g.id}`,'DELETE');await refresh();notice('Link revoked.');}),'subtle danger'));grants.append(row(g.kind==='share'?'↗':'↑',g.label,meta,buttons));}
  }
  async function refresh(){state=await api('/api/dashboard');render();}
  $('login-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;try{const b=await api('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('password').value})});csrf=b.csrf;$('password').value='';await refresh();loggedIn();}catch(err){notice(err.message,true);}finally{button.disabled=false;}});
  $('logout').addEventListener('click',()=>perform(async()=>{await write('/api/logout');loggedOut();}));$('refresh').addEventListener('click',()=>perform(refresh));
  uploadQueue({list:$('upload-list'),input:$('files-input'),zone:$('drop-zone'),endpoint:'/api/upload',headers:()=>({'X-CSRF-Token':csrf,'X-Retention-Hours':$('retention').value}),canUpload:file=>state&&file.size>state.maxFile?'File too large.':null,after:()=>perform(refresh)});
  function openGrant(kind,file){grantKind=kind;grantFile=file?.id||'';$('protect-grant').checked=false;$('grant-password').value='';show($('admin-protection'),kind==='share');show($('grant-password-field'),false);$('grant-password').required=false;show($('admin-receipt'),false);$('admin-receipt-status').textContent='';$('admin-receipt-url').value='';$('open-admin-receipt').href='#';$('grant-title').textContent=kind==='request'?'Request files':'Share file';$('file-context').textContent=file?.name||'';show($('file-context'),kind==='share');show($('request-fields'),kind==='request');$('request-label').required=kind==='request';for(const id of ['request-label','max-files','max-mib'])$(id).disabled=kind!=='request';$('max-mib').max=Math.floor(state.limit/1048576);$('max-mib').value=Math.min(200,Number($('max-mib').max));$('grant-desc').textContent=kind==='request'?'Recipients can only upload files. Received files stay in private storage for 7 days.':'Recipients can only download this file. The link expires no later than the file.';show($('grant-form'));show($('link-result'),false);$('copy-status').textContent='';$('grant-dialog').showModal();}
  $('new-request').addEventListener('click',()=>openGrant('request'));$('close-dialog').addEventListener('click',()=>$('grant-dialog').close());$('finish-link').addEventListener('click',()=>$('grant-dialog').close());
  $('protect-grant').addEventListener('change',()=>{const enabled=$('protect-grant').checked;show($('grant-password-field'),enabled);$('grant-password').required=enabled;if(enabled)$('grant-password').focus();else $('grant-password').value='';});
  $('copy-admin-receipt').addEventListener('click',()=>copyValue($('admin-receipt-url'),$('admin-receipt-status')));
  $('grant-form').addEventListener('submit',async e=>{e.preventDefault();e.submitter.disabled=true;try{const payload={kind:grantKind,hours:Number($('grant-hours').value)};if(grantKind==='share'){payload.fileId=grantFile;if($('protect-grant').checked)payload.password=$('grant-password').value;}else Object.assign(payload,{label:$('request-label').value,maxFiles:Number($('max-files').value),maxBytes:Number($('max-mib').value)*1048576});const result=await write('/api/grants','POST',payload);$('result-url').value=result.link;$('grant-password').value='';if(result.receiptLink){$('admin-receipt-url').value=result.receiptLink;$('open-admin-receipt').href=result.receiptLink;show($('admin-receipt'));}show($('grant-form'),false);show($('link-result'));await refresh();}catch(err){notice(err.message,true);}finally{e.submitter.disabled=false;}});
  $('copy-link').addEventListener('click',()=>copyValue($('result-url'),$('copy-status')));
  try{const r=await api('/api/session');csrf=r.csrf;await refresh();loggedIn();}catch(e){loggedOut();if(e.status!==401)notice(e.message,true);}
}
