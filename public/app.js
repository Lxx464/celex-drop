const $=id=>document.getElementById(id);
const show=(el,visible=true)=>el.classList.toggle('hidden',!visible);
const mk=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;};
function size(n){if(n<1024)return `${n} B`;const u=['KiB','MiB','GiB','TiB'];let x=n/1024,i=0;while(x>=1024&&i<u.length-1){x/=1024;i++;}return `${new Intl.NumberFormat('de-DE',{maximumFractionDigits:1}).format(x)} ${u[i]}`;}
const date=t=>new Intl.DateTimeFormat('de-DE',{dateStyle:'medium',timeStyle:'short'}).format(t);
let noticeTimer;
function notice(text,error=false){const e=$('notice');e.textContent=text;e.classList.toggle('error',error);show(e);clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>show(e,false),5500);}
async function api(url,options={}){
  const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
  let b;try{b=await r.json();}catch{b={error:'Unerwartete Serverantwort.'};}
  if(!r.ok){const e=new Error(b.error||'Anfrage fehlgeschlagen.');e.status=r.status;throw e;}return b;
}
function action(label,fn,cls=''){const b=mk('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;}
function uploader(file,url,headers,onProgress){return new Promise((resolve,reject)=>{
  const x=new XMLHttpRequest();x.open('POST',url);x.setRequestHeader('Content-Type','application/octet-stream');x.setRequestHeader('X-File-Name',encodeURIComponent(file.name));for(const [k,v] of Object.entries(headers))x.setRequestHeader(k,v);
  x.upload.onprogress=e=>{if(e.lengthComputable)onProgress(e.loaded/e.total*100);};
  x.onload=()=>{let b;try{b=JSON.parse(x.responseText);}catch{b={};}if(x.status>=200&&x.status<300)resolve(b);else reject(new Error(b.error||`Upload fehlgeschlagen (${x.status}).`));};
  x.onerror=()=>reject(new Error('Verbindung unterbrochen.'));x.onabort=()=>reject(new Error('Upload abgebrochen.'));x.timeout=300000;x.ontimeout=()=>reject(new Error('Upload-Zeitlimit erreicht.'));x.send(file);
});}
function mountDrop(zone,input,onFiles){let depth=0;zone.addEventListener('dragenter',e=>{e.preventDefault();depth++;zone.classList.add('over');});zone.addEventListener('dragover',e=>e.preventDefault());zone.addEventListener('dragleave',()=>{if(--depth<=0){depth=0;zone.classList.remove('over');}});zone.addEventListener('drop',e=>{e.preventDefault();depth=0;zone.classList.remove('over');onFiles([...e.dataTransfer.files]);});input.addEventListener('change',()=>{const files=[...input.files];input.value='';onFiles(files);});}
function uploadQueue({list,input,zone,endpoint,headers,canUpload,after}){
  let busy=false;
  async function run(files){if(!files.length)return;if(busy){notice('Bitte warte, bis die laufenden Uploads beendet sind.');return;}busy=true;input.disabled=true;list.replaceChildren();let succeeded=0;
    try{for(const file of files){const row=mk('div','upload-line');const status=mk('div','',file.name);const progress=mk('progress');progress.max=100;progress.value=0;progress.setAttribute('aria-label',`Upload: ${file.name}`);row.append(status,progress);list.append(row);
      try{const invalid=canUpload?.(file);if(invalid)throw new Error(invalid);await uploader(file,endpoint,headers(),n=>progress.value=n);progress.value=100;status.textContent=`✓ ${file.name} – hochgeladen`;succeeded++;}
      catch(e){status.textContent=`${file.name} – ${e.message}`;status.classList.add('error-text');progress.remove();}
      await after?.();
    }}finally{busy=false;input.disabled=false;}
    notice(`${succeeded} von ${files.length} Dateien hochgeladen.`,succeeded!==files.length);
  }
  mountDrop(zone,input,run);
}
function row(icon,heading,meta,buttons=[]){const r=mk('div','list-row'),info=mk('div','row-info'),actions=mk('div','actions');info.append(mk('strong','',heading),mk('div','row-meta',meta));r.append(mk('div','file-icon',icon),info);if(buttons.length){actions.append(...buttons);r.append(actions);}return r;}
const publicRoute=location.pathname==='/share'||location.pathname==='/receive';
if($('inbox-view')){
  try {
    const settings=await api('/api/inbox');
    $('inbox-limit').textContent=`Max. ${size(settings.maxFile)} pro Datei · Speicherung: ${settings.retentionHours} Stunden`;
    $('inbox-files').disabled=false;show($('manage-link'),settings.adminAtSameOrigin);
    uploadQueue({list:$('inbox-list'),input:$('inbox-files'),zone:$('inbox-drop'),endpoint:'/api/inbox/upload',headers:()=>({}),canUpload:file=>file.size>settings.maxFile?'Datei zu groß.':null});
  } catch(e) { $('inbox-limit').textContent=e.message;notice(e.message,true); }
}else if(publicRoute){
  const secret=location.hash.slice(1),kind=location.pathname==='/share'?'share':'request';
  const h={Authorization:`Bearer ${secret}`};let state;
  async function refreshPublic(){state=await api(`/api/public/${kind}`,{headers:h});return state;}
  try{
    if(!/^[A-Za-z0-9_-]{43}$/.test(secret))throw new Error('Der Link ist unvollständig.');
    await refreshPublic();show($('public-loading'),false);show($('public-content'));
    if(kind==='share'){$('public-title').textContent=state.name;$('public-detail').textContent=`${size(state.bytes)} · gültig bis ${date(state.expires)}`;$('download-token').value=secret;show($('download-form'));}
    else{
      $('public-title').textContent=state.label;$('public-detail').textContent=`Dateien senden · gültig bis ${date(state.expires)}`;show($('public-upload'));
      function quota(){$('public-quota').textContent=`Noch ${state.remainingFiles} Datei(en) · ${size(state.remainingBytes)} verfügbar · max. ${size(state.maxFile)} pro Datei`;}
      quota();uploadQueue({list:$('public-list'),input:$('public-files'),zone:$('public-drop'),endpoint:'/api/public/upload',headers:()=>h,canUpload:file=>file.size>state.maxFile?'Datei zu groß.':file.size>state.remainingBytes||state.remainingFiles<1?'Link-Limit erreicht.':null,after:async()=>{try{await refreshPublic();quota();}catch(e){notice(e.message,true);}}});
    }
  }catch(e){$('public-loading').classList.add('error-text');$('public-loading').textContent=e.message;}
}else{
  let csrf='',state=null,grantKind='request',grantFile='';
  function loggedOut(){csrf='';state=null;show($('login-view'));show($('dashboard'),false);show($('logout'),false);}
  function loggedIn(){show($('login-view'),false);show($('dashboard'));show($('logout'));}
  async function write(url,method='POST',data){return api(url,{method,headers:{'X-CSRF-Token':csrf,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});}
  async function perform(fn){try{await fn();}catch(e){if(e.status===401)loggedOut();notice(e.message,true);}}
  function render(){
    $('storage-number').textContent=size(state.used);$('storage-detail').textContent=`von ${size(state.limit)} verwendet`;$('storage-bar').value=Math.min(100,state.used/state.limit*100);$('max-file').textContent=`Max. ${size(state.maxFile)} pro Datei`;
    $('link-status').textContent=state.publicEnabled?'Externe Links aktiviert':'Externe Links deaktiviert';$('link-status').classList.toggle('on',state.publicEnabled);$('new-request').disabled=!state.publicEnabled;show($('inbox-status'),state.inboxEnabled);$('inbox-status').textContent='Öffentlicher Eingang aktiv · 24 h';
    const files=$('file-list');files.replaceChildren();
    if(!state.files.length)files.append(mk('p','empty','Noch keine Dateien hochgeladen.'));
    for(const f of state.files){const d=mk('a','button','Download');d.href=`/api/file/${f.id}`;const s=action('Teilen',()=>openGrant('share',f));s.disabled=!state.publicEnabled;const del=action('Löschen',()=>perform(async()=>{if(!confirm(`„${f.name}“ wirklich löschen? Alle zugehörigen Freigaben werden ungültig.`))return;await write(`/api/file/${f.id}`,'DELETE');await refresh();notice('Datei gelöscht.');}),'subtle danger');files.append(row('↧',f.name,`${size(f.bytes)} · ${f.source==='inbox'?'Öffentlicher Eingang':f.source?'Empfangen':'Hochgeladen'} · bis ${date(f.expires)}`,[d,s,del]));}
    const grants=$('grant-list');grants.replaceChildren();
    if(!state.grants.length)grants.append(mk('p','empty','Noch keine Links.'));
    for(const g of state.grants){let meta=`${g.kind==='share'?'Download':'Upload-Anfrage'} · ${g.revoked?'Widerrufen':`bis ${date(g.expires)}`}`;if(g.kind==='request')meta+=` · ${g.used_files}/${g.max_files} Dateien · ${size(g.used_bytes)}/${size(g.max_bytes)}`;const buttons=[];if(!g.revoked)buttons.push(action('Widerrufen',()=>perform(async()=>{if(!confirm('Diesen Link widerrufen?'))return;await write(`/api/grant/${g.id}`,'DELETE');await refresh();notice('Link widerrufen.');}),'subtle danger'));grants.append(row(g.kind==='share'?'↗':'↑',g.label,meta,buttons));}
  }
  async function refresh(){state=await api('/api/dashboard');render();}
  $('login-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;try{const b=await api('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('password').value})});csrf=b.csrf;$('password').value='';await refresh();loggedIn();}catch(err){notice(err.message,true);}finally{button.disabled=false;}});
  $('logout').addEventListener('click',()=>perform(async()=>{await write('/api/logout');loggedOut();}));$('refresh').addEventListener('click',()=>perform(refresh));
  uploadQueue({list:$('upload-list'),input:$('files-input'),zone:$('drop-zone'),endpoint:'/api/upload',headers:()=>({'X-CSRF-Token':csrf,'X-Retention-Hours':$('retention').value}),canUpload:file=>state&&file.size>state.maxFile?'Datei zu groß.':null,after:()=>perform(refresh)});
  function openGrant(kind,file){grantKind=kind;grantFile=file?.id||'';$('grant-title').textContent=kind==='request'?'Upload anfragen':'Datei teilen';$('file-context').textContent=file?.name||'';show($('file-context'),kind==='share');show($('request-fields'),kind==='request');$('request-label').required=kind==='request';for(const id of ['request-label','max-files','max-mib'])$(id).disabled=kind!=='request';$('max-mib').max=Math.floor(state.limit/1048576);$('max-mib').value=Math.min(200,Number($('max-mib').max));$('grant-desc').textContent=kind==='request'?'Empfänger können nur Dateien senden. Empfangene Dateien bleiben 7 Tage im privaten Speicher.':'Empfänger können nur diese Datei herunterladen. Der Link endet spätestens mit der Datei.';show($('grant-form'));show($('link-result'),false);$('copy-status').textContent='';$('grant-dialog').showModal();}
  $('new-request').addEventListener('click',()=>openGrant('request'));$('close-dialog').addEventListener('click',()=>$('grant-dialog').close());$('finish-link').addEventListener('click',()=>$('grant-dialog').close());
  $('grant-form').addEventListener('submit',async e=>{e.preventDefault();e.submitter.disabled=true;try{const payload={kind:grantKind,hours:Number($('grant-hours').value)};if(grantKind==='share')payload.fileId=grantFile;else Object.assign(payload,{label:$('request-label').value,maxFiles:Number($('max-files').value),maxBytes:Number($('max-mib').value)*1048576});const result=await write('/api/grants','POST',payload);$('result-url').value=result.link;show($('grant-form'),false);show($('link-result'));await refresh();}catch(err){notice(err.message,true);}finally{e.submitter.disabled=false;}});
  $('copy-link').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('result-url').value);$('copy-status').textContent='Link kopiert.';}catch{$('result-url').focus();$('result-url').select();$('copy-status').textContent='Bitte markierten Link manuell kopieren.';}});
  try{const r=await api('/api/session');csrf=r.csrf;await refresh();loggedIn();}catch(e){loggedOut();if(e.status!==401)notice(e.message,true);}
}
