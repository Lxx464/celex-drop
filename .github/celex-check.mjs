// Static CSS audit. Existing differences are advisory during migration.
import {readFileSync,appendFileSync} from 'node:fs'
const read=path=>readFileSync(path,'utf8')
const spec=JSON.parse(read('.github/celex-design.json'))
const app=process.env.GITHUB_REPOSITORY?.split('/').pop() || process.argv[2]
const config={
 'celex-drop':[['public/style.css'],'.primary',['dark','light']],
 'celex-cloud':[['public/styles.css'],'.primary',['dark','light']],
 'celex-capital':[['src/styles/02-tokens.css','src/styles/04-primitives.css'],'.cx-btn--primary',['dark']],
 celexportfolio:[['app/globals.css'],'.btn-solid',['light','dark']]
}
if(!config[app]) throw Error('Unsupported app. Update the Celex CSS source mapping.')
const [files,selector,modes]=config[app]
const source=files.map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g,'')
const notes=[]
function warn(message){notes.push(message);console.warn('::warning::'+message)}
function blocks(css,mode){
 const rules=[]
 function walk(str){
  let start=0,depth=0,head,body
  for(let i=0;i<str.length;i++){
   if(str[i]===';' && !depth) start=i+1
   if(str[i]==='{' && depth++===0){head=str.slice(start,i).trim();body=i+1}
   if(str[i]==='}' && --depth===0){
    const value=str.slice(body,i)
    start=i+1
    const theme=head.match(/(?:prefers-color-scheme\s*:\s*|data-theme\s*=\s*['"]?)(light|dark)/i)?.[1]
    if(theme && theme!==mode)continue
    if(/^@(layer|media|supports)\b/.test(head))walk(value)
    else rules.push([head,value])
   }
  }
  if(depth)throw Error('Unbalanced CSS block')
 }
 walk(css)
 return rules
}
for(const mode of modes){
 const vars=new Map()
 let bg
 for(const [head,body] of blocks(source,mode)){
  if(/:root|^html|^body|^\.cx(?:\[|$)/.test(head)){
   for(const [,key,value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g))vars.set(key,value.trim())
  }
  if(head.split(',').map(s=>s.trim()).includes(selector)){
   const value=body.match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/)?.[1]
   if(value)bg=value.trim()
  }
 }
 if(!bg)throw Error('Missing primary background for '+selector+' ('+mode+')')
 for(let n=0;n<12 && /^var\(--[\w-]+\)$/.test(bg);n++){
   const key=bg.slice(4,-1)
   if(!vars.has(key))throw Error('Unresolved primary color '+key)
   bg=vars.get(key)
 }
 if(bg.toLowerCase()!==spec.action[mode]) warn(mode+' '+selector+' background should use '+spec.action[mode])
}
for(const role of ['sans','mono','display']){
 const family=spec[role]
 if(!family || !source.toLowerCase().includes(family.toLowerCase()))warn('Check '+role+' font declaration: '+family)
}
const report=['## Celex UI '+spec.version,files.join(', '),'Static CSS checks only. Font presence does not verify rendering.',...notes.map(n=>'- '+n)]
if(!notes.length)report.push('No differences detected in the checked rules.')
if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,report.join('\n\n')+'\n')
console.log(app+' — '+notes.length+' advisory findings')
