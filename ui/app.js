'use strict'
const $=s=>document.querySelector(s), modal=$('dialog')
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const icon=n=>n?`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${window.icons?.[n]||''}</svg>`:''
const button=(act,title,symbol='',cls='',id='')=>`<button type="button" class="${cls}" data-act="${act}" data-id="${esc(id)}">${icon(symbol)}${esc(title)}</button>`
const pages={
 edit:['sliders-horizontal','File access','Set folder permissions for your assistant.'],
 clients:['plug','Connections','Manage each assistant and its access independently.'],
 folders:['folders','Workspaces','Adding a folder here does not change connection permissions.'],
 requests:['clipboard-check','Approvals','Review one-time requests before they run.'],
 monitor:['monitor','System','Live resource readings and feature compatibility.'],
 automation:['list-tree','Automations','Build a workflow and review it before it runs.'],
 tasks:['terminal','Tasks','Terminal sessions, workflows and scheduled requests.'],
 library:['plug','Plugins & skills','Install tools and review local skills. Manage sharing in Connections.'],
 servers:['server','MCP servers','Connect external tools and choose who can request them.'],
 recovery:['hard-drive','Recovery','Restore recent text edits and manage checkpoints.'],
 settings:['cog','Settings','Customize PC Use on this computer.'],
 history:['history','Activity','Search requests, review outcomes and export a report.'],
 overview:['layout-dashboard','Dashboard','Control what your AI assistants can do on this PC.'],
 setup:['settings-2','Server setup','Connect your assistant to this computer.']
}
const actions={
 input:['monitor','Mouse, keyboard and apps','Choose apps under Desktop input scope. System-wide input on Linux can affect any app. Use Browser automation for isolated PC Use browser windows.'],
 schedule:['clock-3','Scheduled requests','Schedule commands or propose workflows. You must review each workflow before it can run unattended.'],
 find_files:['search','Filter files','Search recursively by name, size, extension and date.'],
 semantic_search:['search','Semantic search','Rank small text files by related terms. Also requires Read.'],
 snapshot:['history','Monitor changes','Compare names and file details between recursive folder scans.'],
 compress_zip:['folder','Compress folder','Create a ZIP file from a directory and its subfolders.'],
 extract_zip:['folder-open','Extract archive','Unpack a ZIP into a new folder.'],
 upload_binary:['binary','Upload binary','Create a new binary file. Review its size and digest before approval.'],
 desktop:['monitor','Screen and clipboard','Access displays, screenshots, screen text or clipboard contents.'],
 metadata:['file-text','File details','Inspect file metadata without returning contents.'],
 duplicates:['copy','Find duplicates','Compare file contents recursively and return matching paths.'],
 terminal_start:['terminal','Terminal sessions','Start programs and send input. The assistant can read output and cancel its own sessions.'],
 browser:['globe','Browser automation','Use an isolated window or a tab you explicitly share through the PC Use extension.'],
 browse:['folder-open','Browse','List file names, folders and basic details.'],
 search:['search','Search','Find files by name or, with Read, by content.'],
 read:['eye','Read text','View UTF-8 text and source files.'],
 read_image:['image','Read images','Retrieve PNG, JPEG, WebP, GIF, BMP, or SVG images.'],
 read_binary:['binary','Read binary','Retrieve raw binary file bytes (base64 chunks).'],
 extract_document:['file-text','Extract documents','Read text from PDF, DOCX, ODT, XLSX, PPTX, HTML, and RTF documents.'],
 create:['file-plus','Create','Add new files and folders without overwriting.'],
 write:['file-pen-line','Write','Replace the full contents of an existing file.'],
 modify:['pencil-line','Modify','Replace a specific passage in an existing file.'],
 copy_file:['copy','Copy files','Copy text and binary files without overwriting.'],
 move_file:['folder-input','Move files','Move files between folders or workspaces without overwriting.'],
 rename_file:['text-cursor-input','Rename','Rename files and folders in place without overwriting.'],
 delete:['trash-2','Delete','Move a UTF-8 text file to Trash.'],
 execute_command:['terminal','Run commands','Run commands with your account permissions, including outside this folder.']
}
const sensitiveTools=['input','schedule','compress_zip','extract_zip','upload_binary','desktop','execute_command','terminal_start','browser']
const presets={
 readonly:{browse:'allow',search:'allow',read:'allow',read_image:'allow',extract_document:'allow'},
 readwrite:{browse:'allow',search:'allow',read:'allow',read_image:'allow',read_binary:'allow',extract_document:'allow',create:'allow',write:'allow',modify:'allow',copy_file:'allow',move_file:'allow',rename_file:'allow',delete:'ask'},
 browseronly:{browser:'ask'},
 full:{browse:'allow',search:'allow',read:'allow',read_image:'allow',read_binary:'allow',extract_document:'allow',create:'allow',write:'allow',modify:'allow',copy_file:'allow',move_file:'allow',rename_file:'allow',delete:'ask',execute_command:'ask',find_files:'allow',semantic_search:'ask',snapshot:'allow',schedule:'ask',input:'ask',compress_zip:'ask',extract_zip:'ask',upload_binary:'ask',desktop:'ask',metadata:'allow',duplicates:'ask',browser:'ask',terminal_start:'ask'}
}
const keys=Object.keys(actions),emptyRule=()=>Object.fromEntries(keys.map(k=>[k,'off']))
let state,page='overview',draft,current,rule,timer,draftBase,editingLimits=false
let inputAppsLoaded=false,discoveredApps=[],discoveredInstalled=[],inputAppsError=''
const resetInputAppsDiscovery=()=>{inputAppsLoaded=false;discoveredApps=[];discoveredInstalled=[];inputAppsError=''}
function normalizedInputApps(list){
 return Array.isArray(list)?list.map(a=>[String(a?.id||''),String(a?.name||'')]).sort((a,b)=>a[0].localeCompare(b[0])):null
}
const DEFAULT_SANDBOX_IMAGE='node:24-bookworm-slim'
const SANDBOX_LIMIT_DEFAULTS={cpus:2,memoryMB:512,pids:128,storageMB:128}
const SANDBOX_LIMIT_RANGES={cpus:[1,8],memoryMB:[128,8192],pids:[16,512],storageMB:[16,2048]}
function clampSandboxInt(v,key){
 const [min,max]=SANDBOX_LIMIT_RANGES[key],def=SANDBOX_LIMIT_DEFAULTS[key]
 if(v===undefined||v===null||v==='')return def
 const n=Math.floor(Number(v))
 if(!Number.isFinite(n))return def
 return Math.max(min,Math.min(max,n))
}
function normalizeSandbox(raw){
 if(!raw||typeof raw!=='object'||!['restricted','disposable','development'].includes(raw.mode))return {mode:'native'}
 const mode=raw.mode
 const backend=raw.backend==='podman'?'podman':raw.backend==='bubblewrap'&&mode!=='development'?'bubblewrap':'docker'
 if(backend==='bubblewrap')return {mode,backend:'bubblewrap',limits:{storageMB:clampSandboxInt(raw.limits?.storageMB,'storageMB')}}
 const image=typeof raw.image==='string'?raw.image:DEFAULT_SANDBOX_IMAGE
 return {
  mode,
  backend,
  image,
  limits:{
   cpus:clampSandboxInt(raw.limits?.cpus,'cpus'),
   memoryMB:clampSandboxInt(raw.limits?.memoryMB,'memoryMB'),
   pids:clampSandboxInt(raw.limits?.pids,'pids'),
   storageMB:clampSandboxInt(raw.limits?.storageMB,'storageMB')
  }
 }
}
function validateSandbox(raw){
 if(!raw||typeof raw!=='object'||raw.mode==='native')return {mode:'native'}
 if(!['restricted','disposable','development'].includes(raw.mode))throw Error('Choose a valid command environment mode.')
 const {mode,backend}=raw
 if(backend==='bubblewrap'){
  if(mode==='development')throw Error('Bubblewrap supports Linux offline modes only.')
  const storage=Number(raw.limits?.storageMB)
  if(!Number.isInteger(storage)||storage<16||storage>2048){$('#sandbox-storage')?.focus();throw Error('Storage limit must be an integer between 16 and 2048 MB.')}
  return {mode,backend:'bubblewrap',limits:{storageMB:storage}}
 }
 if(backend!=='docker'&&backend!=='podman')throw Error('Choose a valid sandbox backend.')
 const image=typeof raw.image==='string'?raw.image.trim():''
 if(!image){$('#sandbox-image')?.focus();throw Error('Enter a local container image name.')}
 const check=(field,id,label)=>{
  const [min,max]=SANDBOX_LIMIT_RANGES[field]
  const n=Number(raw.limits?.[field])
  if(!Number.isInteger(n)||n<min||n>max){$(id)?.focus();throw Error(`${label} must be an integer between ${min} and ${max}.`)}
  return n
 }
 return {
  mode,
  backend,
  image,
  limits:{
   cpus:check('cpus','#sandbox-cpus','CPU limit'),
   memoryMB:check('memoryMB','#sandbox-memory','Memory limit (MB)'),
   pids:check('pids','#sandbox-pids','PID limit'),
   storageMB:check('storageMB','#sandbox-storage','Storage limit (MB)')
  }
 }
}
function sandboxSnapshot(raw){
 if(!raw||raw.mode==='native')return ['native']
 if(raw.backend==='bubblewrap')return [raw.mode,'bubblewrap',String(raw.limits?.storageMB??'')]
 return [raw.mode,raw.backend||'',String(raw.image??''),String(raw.limits?.cpus??''),String(raw.limits?.memoryMB??''),String(raw.limits?.pids??''),String(raw.limits?.storageMB??'')]
}
function draftSnapshot(name=draft.name){
 const entries=Object.keys(draft.rules).sort().map(id=>[id,...keys.map(op=>draft.rules[id][op])])
 return JSON.stringify([name,draft.whole,normalizedInputApps(draft.inputApps),sandboxSnapshot(draft.sandbox),entries,entries.length?null:keys.map(op=>rule[op])])
}
const draftChanged=()=>draftSnapshot()!==draftBase
const reset=()=>{draft={name:'My assistant',rules:{},whole:false,inputApps:[],sandbox:{mode:'native'}};current=null;rule=emptyRule();resetInputAppsDiscovery();draftBase=draftSnapshot()}
reset()
const stamp=t=>new Date(t).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})
const notice=msg=>{clearTimeout(timer);$('#message').textContent=msg;timer=setTimeout(()=>$('#message').textContent='',5000)}
function show(title,html,accept='',act='',id='',cancel=accept?'Cancel':'Close'){
 modal.innerHTML=`<h1 id="dialogTitle">${esc(title)}</h1><div class="space">${html}</div><p class="problem" role="alert"></p><div class="buttons end"><button type="button" autofocus data-act="close">${esc(cancel)}</button>${accept?button(act,accept,'',act==='discard'?'danger':'primary',id):''}</div>`
 if(!modal.open)modal.showModal()
 else modal.querySelector('[autofocus]')?.focus({preventScroll:true})
 modal.scrollTop=0
}
function empty(symbol,title,desc,btn=''){return `<section class="panel empty">${icon(symbol)}<h2>${esc(title)}</h2><p>${esc(desc)}</p>${btn}</section>`}
const pick=()=>button('pick','Add folder','plus','pick')
const add=()=>button('new','New connection','plus','primary')
const webProviders=['ChatGPT','Gemini','Claude']
const providers=[...webProviders,'Other']
const providerMeta={
 ChatGPT:{
  path:'Choose + → Add custom MCP server.',
  callback:'Check that the callback belongs to ChatGPT.'
 },
 Gemini:{
  path:'Choose Custom apps → Add a custom app.',
  callback:'Check that the callback belongs to Google / Gemini.'
 },
 Claude:{
  path:'Choose + Add → Add custom connector.',
  callback:'Check that the callback belongs to Claude.'
 },
 Other:{
  custom:true,
  path:'Open your MCP client or agent settings and add a Streamable HTTP MCP server.',
  callback:'Check that the callback belongs to your client or agent.'
 }
}
const store={
 get(k){try{return sessionStorage.getItem('pcuse:'+k)}catch{return null}},
 set(k,v){try{if(v==null||v==='')sessionStorage.removeItem('pcuse:'+k);else sessionStorage.setItem('pcuse:'+k,String(v))}catch{}}
}
const cleanError=err=>String(err?.message||err||'Something went wrong.').replace(/^Error invoking remote method.*?Error: /,'')
const localBase=()=>state?.local&&/^http:\/\/127\.0\.0\.1:\d+$/.test(state.local)?state.local:'http://127.0.0.1:47663'
const localHost=()=>localBase().replace(/^http:\/\//,'')
const shortcuts=()=>`<div class="buttons shortcuts" role="group" aria-label="Open connector settings in your browser">${webProviders.map(p=>button('connector','Open '+p,'link-2','small',p)).join('')}</div>`
const help=()=>webProviders.map(p=>button('help',p+' guide','link-2','small text',p)).join('')
const hasAccess=c=>Object.values(c.rules).some(r=>Object.entries(r).some(([op,v])=>!(c.inputReview===true&&op==='input')&&(v==='ask'||v==='allow')))
const permanent=()=>Boolean(state?.origin&&!new URL(state.origin).hostname.endsWith('.trycloudflare.com'))
const selection=()=>state.folders.find(w=>w.id===current)
function editClient(c){
 draft=structuredClone(c)
 draft.inputApps=Array.isArray(c.inputApps)?c.inputApps.map(a=>({id:String(a?.id||''),name:String(a?.name||'')})):null
 draft.sandbox=normalizeSandbox(c.sandbox)
 for(const [id,saved] of Object.entries(draft.rules))draft.rules[id]={...emptyRule(),...saved}
 current=null;rule=emptyRule()
 if(c.whole){rule=Object.values(draft.rules)[0]||emptyRule();draft.rules={all:rule}}
 else if(Object.keys(c.rules).length)selectFolder(Object.keys(c.rules)[0])
 resetInputAppsDiscovery()
 draftBase=draftSnapshot()
 page='edit'
}
function openEditor(id){
 if(!id){reset();page='edit'}
 else{
  const c=state.clients.find(v=>v.id===id)
  if(!c)throw Error('This connection no longer exists.')
  editClient(c)
 }
}
function savedScope(){
 if(state.clients.length===1)editClient(state.clients[0])
 else reset()
}
function broadNotice(except){
 return state.clients.filter(c=>c.whole&&c.id!==except).map(c=>`<div class="warn"><div><strong>${esc(c.name)} has whole-computer permission.</strong> Adding a workspace does not restrict it.</div>${button('edit','Edit access','sliders-horizontal','small',c.id)}</div>`).join('')
}
function selectFolder(id){
 current=id
 if(!draft.rules[id])draft.rules[id]=Object.keys(draft.rules).length?emptyRule():structuredClone(rule)
 rule=draft.rules[id]
}
function counts(){
 const n=v=>keys.filter(k=>rule[k]===v).length
 return `<span class="allow">${icon('check')}${n('allow')} allowed</span><span class="ask">${icon('clock-3')}${n('ask')} need${n('ask')===1?'s':''} approval</span><span>${icon('x')}${n('off')} off</span>`
}
function limitsCard(){
 const lim=state.limits||{textMB:1,imageMB:10,binaryMB:4,docMB:20,copyMB:4096}
 const copyLabel=lim.copyMB===0?'Unlimited':`${lim.copyMB} MB`
 if(!editingLimits){
  return `<section class="panel pad limits-panel" aria-labelledby="limits-heading">
   <div class="bar">
    <div><h2 id="limits-heading">${icon('hard-drive')} File size limits</h2><small>Applies to all assistants. Same-workspace moves are always instant with no size limit.</small></div>
    ${button('editLimits','Edit limits','sliders-horizontal','small')}
   </div>
   <div class="limits-summary space">
    <span class="tag">Text: ${esc(lim.textMB)} MB</span>
    <span class="tag">Images: ${esc(lim.imageMB)} MB</span>
    <span class="tag">Binary: ${esc(lim.binaryMB)} MB</span>
    <span class="tag">Documents: ${esc(lim.docMB)} MB</span>
    <span class="tag">Copy / cross-move: ${esc(copyLabel)}</span>
   </div>
  </section>`
 }
 return `<section class="panel pad limits-panel" aria-labelledby="limits-heading">
  <div class="bar">
   <div><h2 id="limits-heading">${icon('hard-drive')} File size limits</h2><small>Edit maximum file sizes (MB). Set Copy / cross-workspace move to 0 for unlimited.</small></div>
  </div>
  <div class="limits-grid space">
   <label class="field" for="lim-text">Text files (MB)<input type="number" id="lim-text" min="1" max="64" value="${esc(lim.textMB)}"><small>1–64 MB (read, write, modify)</small></label>
   <label class="field" for="lim-image">Images (MB)<input type="number" id="lim-image" min="1" max="100" value="${esc(lim.imageMB)}"><small>1–100 MB (read_image)</small></label>
   <label class="field" for="lim-binary">Binary chunks (MB)<input type="number" id="lim-binary" min="1" max="50" value="${esc(lim.binaryMB)}"><small>1–50 MB per chunk</small></label>
   <label class="field" for="lim-doc">Documents (MB)<input type="number" id="lim-doc" min="1" max="200" value="${esc(lim.docMB)}"><small>1–200 MB (PDF, DOCX, etc.)</small></label>
   <label class="field" for="lim-copy">Copy / cross-move (MB)<input type="number" id="lim-copy" min="0" max="1048576" value="${esc(lim.copyMB)}"><small>0 = unlimited (default 4096)</small></label>
  </div>
  <div class="buttons space">${button('saveLimits','Save limits','check','primary small')}${button('cancelLimits','Cancel','','small')}${button('resetLimits','Reset defaults','','text small')}</div>
 </section>`
}
function unavailableByOp(){
 const map=new Map()
 for(const cap of Array.isArray(state?.capabilities)?state.capabilities:[]){
  if(cap?.id==='input'&&Array.isArray(draft.inputApps))continue
  if(cap?.id==='selectedApps'&&Array.isArray(draft.inputApps)&&cap.status==='unavailable')map.set('input',cap)
  if(!cap||!Array.isArray(cap.tools)||!cap.tools.length)continue
  if(cap.status!=='unavailable'&&cap.status!=='limited')continue
  const detail=String(cap.detail||'Unavailable on this computer.').trim()
  for(const op of cap.tools){
   if(!op)continue
   const prev=map.get(op)
   if(!prev||(cap.status==='unavailable'&&prev.status!=='unavailable')){
    map.set(op,{status:cap.status,name:String(cap.name||cap.id||''),detail})
   }
  }
 }
 return map
}
function inputScopeSummary(client){
 if(!Array.isArray(client?.inputApps))return 'System-wide (all apps)'
 if(!client.inputApps.length)return 'Selected running apps (none selected — desktop input blocked)'
 return 'Selected running apps: '+client.inputApps.map(a=>a.name||a.id).join(', ')
}
function broadeningInputScope(client){
 const saved=client?.id?state.clients.find(c=>c.id===client.id):null
 return Boolean(saved&&Array.isArray(saved.inputApps)&&!Array.isArray(client.inputApps))
}
function inputScopeCard(){
 const isLimited=Array.isArray(draft.inputApps)
 const selected=isLimited?draft.inputApps:[]
 const selectedIds=new Set(selected.map(a=>a.id))
 const runningIds=new Set(discoveredApps.map(a=>a.id))
 const toggle=`<div class="scope input-scope-toggle" role="group" aria-label="Desktop input scope">${[['inputScopeGlobal','System-wide','monitor',!isLimited],['inputScopeApps','Selected running apps','list-checks',isLimited]].map(([act,label,symbol,on])=>`<button type="button" data-act="${act}" aria-pressed="${on}">${icon(symbol)}${label}</button>`).join('')}</div>`
 if(!isLimited){
  return `<section id="input-scope-section" class="panel pad input-scope-panel" aria-labelledby="input-scope-heading">
   <div class="bar"><div><h2 id="input-scope-heading">${icon('monitor')} Desktop input scope</h2><small>Applies when Mouse, keyboard and apps is enabled for this connection.</small></div></div>
   <div class="space">${toggle}</div>
   <small class="space">System-wide control on Linux can affect any app on this computer. Switch to <strong>Selected running apps</strong> to restrict input to specific running app instances.</small>
  </section>`
 }
 const missing=selected.filter(a=>!runningIds.has(a.id))
 const runningRows=discoveredApps.map(app=>`<label class="check input-app-row"><input type="checkbox" data-input-app-id="${esc(app.id)}" data-input-app-name="${esc(app.name)}" ${selectedIds.has(app.id)?'checked':''}><span><strong>${esc(app.name||app.id)}</strong> <small class="inline-meta">PID ${esc(app.pid)}</small></span></label>`).join('')
 const missingRows=missing.map(app=>`<label class="check input-app-row is-missing"><input type="checkbox" data-input-app-id="${esc(app.id)}" data-input-app-name="${esc(app.name)}" checked><span><span class="rule-title"><strong>${esc(app.name||app.id)}</strong><span class="tag ${inputAppsLoaded?'denied':''}">${inputAppsLoaded?'Not running':'Saved selection'}</span></span>${inputAppsLoaded?'<small>This instance is no longer running. Reopen the app, refresh, and reselect it.</small>':''}</span></label>`).join('')
 const installedHtml=inputAppsLoaded&&discoveredInstalled.length
  ?`<details class="sub-details" id="installed-apps-list"><summary>Installed apps (${discoveredInstalled.length}) · informational</summary><small>Open an installed app first, then click Refresh running apps to select its running instance.</small><div class="installed-tags space">${discoveredInstalled.map(n=>`<span class="tag">${esc(n)}</span>`).join('')}</div></details>`
  :''
 return `<section id="input-scope-section" class="panel pad input-scope-panel" aria-labelledby="input-scope-heading">
  <div class="bar">
   <div><h2 id="input-scope-heading">${icon('monitor')} Desktop input scope</h2><small>Inspect controls, press buttons and replace field text in selected apps. Raw clicks and shortcuts are blocked. Reselect apps after restarting them.</small></div>
   ${button('discoverInputApps',inputAppsLoaded?'Refresh running apps':'List running apps','search','small')}
  </div>
  <div class="space">${toggle}</div>
  ${inputAppsError?`<p class="problem space" role="alert">${esc(inputAppsError)}</p>`:''}
  ${!selected.length?`<div class="warn" id="input-scope-empty">${icon('shield-alert')}<div><strong>No running apps selected.</strong> Desktop input is blocked until you check at least one running app instance.</div></div>`:''}
  ${missingRows||runningRows?`<div class="input-app-list space">${missingRows}${runningRows}</div>`:`<small class="space">${inputAppsLoaded?'No running app instances found. Open an app and click Refresh running apps.':'Click List running apps to choose running app instances.'}</small>`}
  <small class="space">This limits the input tool only. Commands, terminal sessions, screen capture and clipboard access have separate permissions.</small>
  ${installedHtml}
 </section>`
}
function sandboxSummary(client){
 const sb=normalizeSandbox(client?.sandbox)
 if(sb.mode==='native')return 'Native (runs directly with your OS account)'
 const modeLabel=sb.mode==='development'?'Development (bridge network)':sb.mode==='restricted'?'Restricted (offline)':'Disposable (offline)'
 const workDesc=sb.mode==='disposable'?'empty offline work directory, changes discarded':'filtered copy of working folder, changes discarded'
 if(sb.backend==='bubblewrap')return `${modeLabel} · bubblewrap · ${sb.limits.storageMB} MB storage — Linux offline, ${workDesc}`
 return `${modeLabel} · ${sb.backend} · ${sb.image||DEFAULT_SANDBOX_IMAGE} · ${sb.limits.cpus} CPU, ${sb.limits.memoryMB} MB RAM, ${sb.limits.pids} PIDs, ${sb.limits.storageMB} MB storage — ${workDesc}`
}
function sandboxWarning(client){
 const sb=normalizeSandbox(client?.sandbox)
 if(sb.mode==='native')return ''
 const parts=['Applies to commands and terminal sessions, including workflows.']
 if(sb.mode==='disposable'){
  parts.push('Each run starts with an empty offline work directory and discards changes on exit.')
 }else{
  parts.push('Each run starts with a filtered copy of the working folder and discards changes on exit.')
  if(sb.mode==='restricted'&&(sb.backend==='docker'||sb.backend==='podman'))parts.push('CLI restricted containers use the shared local runtime image offline.')
  else if(sb.mode==='development')parts.push('Development mode uses a bridge network and can access the network.')
  else parts.push('Runs offline without network access.')
 }
 return `<div class="warn sandbox-warn"><div><strong>Command environment · ${esc(sb.mode)}</strong><p>${esc(parts.join(' '))}</p></div></div>`
}
function sandboxCard(){
 const sb=draft.sandbox&&typeof draft.sandbox==='object'?draft.sandbox:{mode:'native'}
 const mode=sb.mode||'native'
 const backend=sb.backend||'docker'
 const modes=[
  ['native','Native'],
  ['restricted','Restricted (offline)'],
  ['disposable','Disposable (offline)'],
  ['development','Development (bridge network)']
 ]
 const modeToggle=`<div class="scope sandbox-mode-toggle" role="group" aria-label="Command environment mode">${modes.map(([id,label])=>`<button type="button" data-act="sandboxMode" data-id="${id}" aria-pressed="${mode===id}">${esc(label)}</button>`).join('')}</div>`
 let configHtml=''
 if(mode!=='native'){
  const backends=[
   ['docker','Docker',false],
   ['podman','Podman',false],
   ['bubblewrap','Bubblewrap (Linux offline)',mode==='development']
  ]
  const backendToggle=`<div class="scope sandbox-backend-toggle space" role="group" aria-label="Sandbox backend">${backends.map(([id,label,disabled])=>`<button type="button" data-act="sandboxBackend" data-id="${id}" aria-pressed="${backend===id}" ${disabled?'disabled data-locked="true"':''}>${esc(label)}</button>`).join('')}</div>`
  const lim=sb.limits||{}
  const fields=backend==='bubblewrap'
   ?`<div class="limits-grid space"><label class="field" for="sandbox-storage">Storage (MB)<input type="number" id="sandbox-storage" min="16" max="2048" step="1" value="${esc(lim.storageMB??128)}"><small>16–2048 MB</small></label></div>`
   :`<label class="field space" for="sandbox-image">Local container image<input type="text" id="sandbox-image" value="${esc(sb.image??DEFAULT_SANDBOX_IMAGE)}" placeholder="${DEFAULT_SANDBOX_IMAGE}" required><small>Local image name required. ${mode==='restricted'?'CLI restricted containers use this shared local runtime image offline with a filtered copy of the working folder.':mode==='development'?'Development containers use a filtered copy of the working folder and can access the network via bridge networking.':'Disposable containers start with an empty offline work directory and discard changes on exit.'}</small></label>
   <div class="limits-grid space">
    <label class="field" for="sandbox-cpus">CPUs<input type="number" id="sandbox-cpus" min="1" max="8" step="1" value="${esc(lim.cpus??2)}"><small>1–8</small></label>
    <label class="field" for="sandbox-memory">Memory (MB)<input type="number" id="sandbox-memory" min="128" max="8192" step="1" value="${esc(lim.memoryMB??512)}"><small>128–8192 MB</small></label>
    <label class="field" for="sandbox-pids">PIDs<input type="number" id="sandbox-pids" min="16" max="512" step="1" value="${esc(lim.pids??128)}"><small>16–512</small></label>
    <label class="field" for="sandbox-storage">Storage (MB)<input type="number" id="sandbox-storage" min="16" max="2048" step="1" value="${esc(lim.storageMB??128)}"><small>16–2048 MB</small></label>
   </div>`
  configHtml=backendToggle+fields
 }
 return `<section id="sandbox-section" class="panel pad sandbox-panel" aria-labelledby="sandbox-heading">
  <div class="bar"><div><h2 id="sandbox-heading">${icon('terminal')} Command environment</h2><small>Applies to commands and terminal sessions, including workflows. Restricted and development runs start with a filtered copy of the working folder; disposable runs start with an empty offline work directory. Changes are discarded on exit.</small></div></div>
  <div class="space">${modeToggle}</div>
  ${configHtml}
 </section>`
}
function editor(){
 if(draft.inputReview)return `<section id="editor-input-review" class="panel pad">
  <h2>Review desktop input for ${esc(draft.name)}</h2>
  <p>Mouse and keyboard control is off. Choose whether to keep it off or restore the previous rules before editing this connection.</p>
  <div class="buttons">${button('nav','Review in Connections','shield-alert','primary','clients')}${add()}</div>
 </section>`
 const whole=draft.whole
 const scope=`<div class="scope" role="group" aria-label="Access scope">${[['limited','Selected folders','folder',!whole],['whole','Whole computer','monitor',whole]].map(([act,label,symbol,on])=>`<button type="button" data-act="${act}" aria-pressed="${on}">${icon(symbol)}${label}</button>`).join('')}</div>`
 const list=Object.keys(draft.rules).map(id=>state.folders.find(w=>w.id===id)).filter(Boolean)
 const available=state.folders.filter(w=>!list.includes(w))
 const roots=draft.volumes?.length?draft.volumes.map(v=>v.root):state.volumes
 const choose=available.length?button('existing','Saved folders','folders','text'):''
 const locations=whole?`<div class="warn">${icon('shield-alert')}<div><strong>Whole computer: ${esc(roots.join(', ')||'no available volumes')}</strong><br>This can expose personal files. Only grant the actions this assistant needs.</div></div>`:
 list.length?`<div class="folders">${list.map(w=>button('folder',w.name+(w.available?'':' · unavailable'),'folder',w.id===current?'selected':'',w.id)).join('')}${choose}${pick()}</div>
 <div class="bar folderpath"><small>${esc(selection()?.root)}</small>${button('detach','Remove from rule','x','small text')}</div>`:
  `<div class="folderPrompt"><span class="item-icon">${icon('folder-plus')}</span><div><strong>Choose a folder to share</strong><small>Only selected folders and their contents are included.</small></div><div class="buttons">${choose}${pick()}</div></div>`
 const unavailableOps=unavailableByOp()
 const rows=keys.map(k=>{
 const [symbol,title,desc]=actions[k]
 const unavail=unavailableOps.get(k)
 const opts=[['off','Off'],['ask','Ask every time'],['allow','Allow']].map(([v,label])=>`<label class="choice"><input type="radio" name="${k}" value="${v}" ${rule[k]===v?'checked':''}><span>${label}</span></label>`).join('')
  return `<div class="rule ${k}${unavail?' is-unavailable':''}">${icon(symbol)}<div><div class="rule-title"><strong>${esc(title)}</strong>${unavail?'<span class="tag denied">Unavailable</span>':''}</div><small id="${k}-hint">${esc(desc)}</small>${k==='input'?button('showInputScope','Desktop input scope','chevron-right','text small'):''}${unavail?`<small id="${k}-unavail" class="rule-unavail">${esc(unavail.detail)}</small>`:''}</div>
 <div class="choices" role="radiogroup" aria-label="${esc(title)}" aria-describedby="${k}-hint${unavail?` ${k}-unavail`:''}">${opts}</div></div>`
 }).join('')
 const saved=state.clients.find(c=>c.id===draft.id)
 const hint=saved?.whole?'Choosing Selected folders removes whole-computer access immediately.':saved&&!Object.keys(saved.rules).length?'No access granted. Pick a preset or toggle permissions, then review and save.':saved?'Save to apply changes and end any trusted session.':'New connection. Pick a folder and a preset (like Read only), then save.'
 const noRuleYet=Object.keys(draft.rules).length&&!Object.values(rule).some(v=>v==='allow'||v==='ask')
  return `${broadNotice(draft.id)}<section class="panel pad config">
   <h2>Connection &amp; scope</h2>
  ${!saved&&state.clients.length>1?`<div class="bar existing-access"><p>Changing an existing connection?</p>${button('nav','Choose connection','plug','text small','clients')}</div>`:''}
  <small>${esc(hint)}</small>
 <div class="setup"><label class="field" for="name">Connection name<span class="name-input">${icon('plug')}<input type="text" maxlength="64" id="name" value="${esc(draft.name)}" placeholder="e.g. Claude" required></span></label>
 <div class="field">Access scope${scope}</div></div>${locations}</section>
 <section class="panel permissions"><div class="bar"><h2>${current&&!whole?'Permissions for '+esc(selection()?.name):'File permissions'}</h2><div class="buttons">${button('readonly','Read only','eye','small')}${button('readwrite','Read & write','file-pen-line','small')}${button('browseronly','Browser only','globe','small')}${button('full','Full access','terminal','small')}${button('reset','Turn all off','lock-keyhole','small')}</div></div><div class="pad-hint preset-hint"><small><strong>Browser only</strong> clears prior draft permissions across all folders and sets only Browser automation to Ask (isolated by default, with optional tab sharing and no OS mouse or keyboard input). Nothing changes until you review and save.</small></div>${noRuleYet?'<div class="pad-hint"><small>All permissions are currently off. Click <strong>Read only</strong>, <strong>Read &amp; write</strong>, <strong>Browser only</strong>, or <strong>Full access</strong> above — or toggle individual rows below.</small></div>':''}${rows}</section>
 ${inputScopeCard()}
 ${sandboxCard()}

 <div class="actions"><div id="counts" role="status" aria-label="Current permissions">${counts()}</div>${button('review','Review access','arrow-right','primary')}</div>`
}
function summary(client,compact=false){
 if(client.whole&&!client.rules.all)return summary({...client,rules:{all:Object.values(client.rules)[0]||emptyRule()}},compact)
 const pendingInput=client.inputReview===true&&client!==draft
 const folderSummaries=Object.entries(client.rules).map(([id,r])=>{
 const w=state.folders.find(x=>x.id===id)||client.volumes?.find(x=>x.id===id)
 const ops=value=>keys.filter(k=>{
  if(pendingInput&&k==='input')return value==='off'&&r[k]!=='allow'&&r[k]!=='ask'
  return r[k]===value
 }).map(k=>actions[k][1])
 const describe=value=>{
  const names=ops(value)
  const text=names.join(', ')||'None'
  if(!compact||names.length<=3)return text
  const label=value==='off'?`${names.length} tools off`:`${names.length} tools`
  return `<details class="rule-disclosure"><summary>${label}</summary><div class="rule-disclosure-list">${text}</div></details>`
 }
 const prevInput=pendingInput&&(r.input==='allow'||r.input==='ask')
  ?`<dt class="ask">Paused for review</dt><dd>${esc(actions.input[1])} (previous: ${r.input==='allow'?'Allowed':'Ask every time'} — currently off)</dd>`
  :''
 return `<div class="summary"><h3>${icon(id==='all'?'monitor':'folder')}${esc(id==='all'?'Whole computer':w?.name||'Unavailable folder')}</h3><small class="path">${esc(id==='all'?(client.volumes?.length?client.volumes.map(v=>v.root):state.volumes).join(', '):w?.root)}</small><dl>${[['allow','Allowed'],['ask',state.trust?.[client.id]&&client!==draft?'Ask by default':'Ask every time'],['off','Off']].map(([v,title])=>`<dt class="${v}">${title}</dt><dd>${describe(v)}</dd>`).join('')}${prevInput}</dl></div>`
 }).join('')
 const showScope=client.inputApps?.length||Object.values(client.rules).some(r=>r.input==='allow'||r.input==='ask')
 const showSandbox=(client.sandbox&&client.sandbox.mode&&client.sandbox.mode!=='native')||Object.values(client.rules).some(r=>r.execute_command==='allow'||r.execute_command==='ask'||r.terminal_start==='allow'||r.terminal_start==='ask')
 return folderSummaries+(showScope?`<div class="summary input-scope-summary"><h3>${icon('monitor')}Desktop input scope</h3><small>${esc(inputScopeSummary(client))}</small></div>`:'')+(showSandbox?`<div class="summary sandbox-summary"><h3>${icon('terminal')}Command environment</h3><small>${esc(sandboxSummary(client))}</small></div>`:'')
}
const automaticWarning='Commands and terminal sessions can reach files outside the selected folder. Desktop input can control apps within its configured scope (system-wide unless limited to selected running app instances). Screen, clipboard and browser access can expose secrets.'
function automaticReview(client){
 const allowed=sensitiveTools.filter(op=>Object.values(client.rules).some(rule=>rule[op]==='allow'))
 if(!allowed.length)return ''
 return `<div class="warn"><div><strong>Automatic access</strong><p>${allowed.map(op=>actions[op][1]).join(', ')}</p><p>${automaticWarning}</p></div></div>
 <label class="check"><input type="checkbox" id="confirmAutomatic">Allow these tools without further prompts whenever sharing is on.</label>`
}
function trustPanel(c){
 const grant=state.trust?.[c.id]
 if(!grant){
  if(!Object.values(c.rules).some(r=>Object.entries(r).some(([op,v])=>!(c.inputReview===true&&op==='input')&&v==='ask')))return ''
  return `<div class="trust-panel">${button('trust','Trusted session','clock-3','small',c.id)}<small>Skip repeated approvals for selected tools until a timer ends or you pause sharing.</small></div>`
 }
 return `<div class="trust-panel active"><div><strong>Trusted ${grant.until?'until '+stamp(grant.until):'until sharing pauses'}</strong>
 <small>${grant.tools.map(([folder,op])=>esc(trustFolder(c,folder))+' · '+actions[op][1]).join(', ')}</small></div>
 ${button('endTrust','End session','x','danger small',c.id)}</div>`
}
function trustFolder(c,id){
 return (c.whole?c.volumes:state.folders).find(w=>w.id===id)?.root||'Unavailable folder'
}
function trustDialog(c){
 const groups=Object.entries(c.rules).map(([id,r])=>{
  const choices=keys.filter(op=>!(c.inputReview===true&&op==='input')&&r[op]==='ask').map(op=>
   `<label class="check"><input type="checkbox" data-folder="${esc(id)}" value="${op}">${actions[op][1]}</label>`).join('')
  return choices?`<fieldset class="trust-tools"><legend>${esc(trustFolder(c,id))}</legend>${choices}</fieldset>`:''
 }).join('')
 show('Trusted session for '+c.name,`<p>Skip prompts for the checked tools on every sign-in using this connection. Saved permissions stay unchanged.</p>
 <label class="field">Duration<select id="trustDuration"><option value="15">15 minutes</option><option value="60">1 hour</option><option value="480">8 hours</option><option value="0">Until sharing pauses or PC Use closes</option></select></label>
 ${groups}${sandboxWarning(c)}<div class="warn">${automaticWarning}</div>
 <p>Pausing or editing access ends trust. Ending trust stops tracked tasks, browser sessions and schedules for this connection. Pending requests still need a decision.</p>`,
 'Start trusted session','startTrust',c.id)
}
function inputReviewWarning(c){
 if(c.inputReview!==true)return ''
 const hasAuto=Object.values(c.rules).some(r=>r.input==='allow')
 return `<div class="warn" role="alert" data-input-review="${esc(c.id)}">${icon('shield-alert')}<div><strong>One-time desktop input review required</strong><br>Desktop input is off for ${esc(c.name)}. Scope: ${esc(inputScopeSummary(c))}${hasAuto?' (your previous rules included automatic input without prompts)':''}. Either choice stops active work and ends temporary trust for this connection.<div class="buttons space">${button('keepInputOff','Keep off','lock-keyhole','primary small',c.id)}${button('restoreInput','Restore previous rules','shield-alert','small',c.id)}</div></div></div>`
}
let pluginCatalogOpen=true,pendingPluginInstall=null,upstreamsOpen=true,registryState=null,registryToken=0
function renderRegistryResults(){
 const st=registryState
 if(!st)return ''
 const q=st.filter.trim().toLowerCase()
 const tr=st.transport
 const visible=st.items.filter(item=>{
  if(q){
   const hay=[item?.name,item?.title,item?.description].join(' ').toLowerCase()
   if(!hay.includes(q))return false
  }
  if(tr&&tr!=='all'){
   const opts=Array.isArray(item?.options)?item.options:[]
   if(!opts.some(o=>o?.transport===tr))return false
  }
  return true
 })
 const listHtml=visible.length
  ?visible.map(item=>{
   const opts=Array.isArray(item?.options)?item.options:[]
   const tags=opts.map(o=>`<span class="tag ${o.status==='compatible'?'outcome':o.status==='needs_setup'?'ask':'denied'}">${esc(o.transport)} · ${esc(o.status)}</span>`).join('')
   const optRows=opts.length
    ?`<ul class="plugin-tools">${opts.map(o=>`<li><strong>${esc(o.label||o.transport)}</strong> (${esc(o.transport)} · ${esc(o.status)})${o.reason?` — ${esc(o.reason)}`:''}${o.url?` · <bdi>${esc(o.url)}</bdi>`:''}</li>`).join('')}</ul>`
    :'<small>No transport options listed.</small>'
   return `<details class="summary registry-item"><summary><strong>${esc(item?.title||item?.name)}</strong> <small>${esc(item?.name)}${item?.version?` v${esc(item.version)}`:''}</small> ${tags}</summary><div class="space">${item?.description?`<p>${esc(item.description)}</p>`:''}<small>${item?.publisher?`Publisher: ${esc(item.publisher)}`:''}${item?.repository?`${item?.publisher?' · ':''}Repository: <bdi>${esc(item.repository)}</bdi>`:''}</small>${optRows}</div></details>`
  }).join('')
  :`<p>${st.items.length?'No loaded entries match your local filter.':'No registry entries loaded yet.'}</p>`
 const moreBtn=st.hasMore&&!st.loading?`<div class="buttons space">${button('registryMore','Load more','plus','small')}</div>`:''
 return listHtml+moreBtn
}
function renderRegistryStatus(){
 const st=registryState
 if(!st)return ''
 if(st.loading)return 'Loading registry entries…'
 if(st.updatedAt>0)return `${st.search?'Results for “'+st.search+'”':'Catalog'} · ${stamp(st.updatedAt)}${st.stale?' · May be out of date':''} · ${st.items.length} loaded ${st.message||''}`
 return 'No cached entries yet. Choose Search / Refresh to query the official MCP registry.'
}
function updateRegistryView(){
 if(!modal.open||!registryState)return
 const statusEl=$('#registry-status')
 if(statusEl)statusEl.textContent=renderRegistryStatus()
 const resEl=$('#registry-results')
 if(resEl)resEl.innerHTML=renderRegistryResults()
 const prob=modal.querySelector('.problem')
 if(prob)prob.textContent=registryState.error||''
}
async function fetchRegistry(action,search){
 const tok=++registryToken
 if(!registryState)return
 registryState.loading=true
 registryState.error=''
 updateRegistryView()
 try{
  const res=await api.invoke('registryBrowse',{action,search})
  if(tok!==registryToken||!modal.open||!registryState)return
  registryState.search=search
  registryState.message=res?.message||''
  registryState.items=Array.isArray(res?.items)?res.items:[]
  registryState.hasMore=Boolean(res?.hasMore)
  registryState.updatedAt=Number(res?.updatedAt)||0
  registryState.stale=Boolean(res?.stale)
  registryState.loading=false
  updateRegistryView()
 }catch(err){
  if(tok!==registryToken||!modal.open||!registryState)return
  registryState.loading=false
  registryState.error=cleanError(err)
  updateRegistryView()
 }
}
function openRegistryModal(){
 registryState={items:[],hasMore:false,updatedAt:0,stale:false,search:'',filter:'',transport:'all',loading:true,error:''}
 const body=`<div class="warn">Read-only view of the official MCP registry. Compatibility checks cover format only. PC Use does not execute, install, open external links, or grant permissions from this dialog.</div><p>Search / Refresh and Load more contact the registry and send your search term. Filters below work offline.</p>
 <div class="bar space"><input type="search" id="registrySearch" maxlength="80" value="" placeholder="Registry name (min 3 chars or empty)">${button('registryRefresh','Search / Refresh','history','small')}</div>
 <div class="bar space"><input type="search" id="registryFilter" value="" placeholder="Filter loaded name, title, description"><select id="registryTransport"><option value="all">All transports</option><option value="https">https</option><option value="stdio">stdio</option><option value="other">other</option></select></div>
 <small id="registry-status" role="status">${esc(renderRegistryStatus())}</small>
 <div id="registry-results" class="space">${renderRegistryResults()}</div>`
 show('Browse MCP registry',body)
 void fetchRegistry('cached','')
}
function parseUpstreamConfig(raw){
 let cfg
 try{cfg=JSON.parse(String(raw||''))}catch{throw Error('Enter valid JSON configuration.')}
 if(!cfg||typeof cfg!=='object'||Array.isArray(cfg))throw Error('Configuration must be a JSON object.')
 const id=typeof cfg.id==='string'?cfg.id.trim():''
 if(!id||id.length>64)throw Error('Provide a server id up to 64 characters.')
 if(cfg.type==='https'){
  let u
  try{u=new URL(String(cfg.url||''))}catch{throw Error('Provide a valid HTTPS URL.')}
  if(u.protocol!=='https:')throw Error('Upstream URL must use https://.')
  const out={id,type:'https',url:u.href}
  if(cfg.token!==undefined){
   if(typeof cfg.token!=='string')throw Error('Token must be a string.')
   if(cfg.token)out.token=cfg.token
  }
  return out
 }
 if(cfg.type==='stdio'){
  const command=typeof cfg.command==='string'?cfg.command.trim():''
  if(!command||!(/^\/|^[A-Za-z]:[\\/]/.test(command)))throw Error('Stdio command must be an absolute path.')
  if(!Array.isArray(cfg.args)||!cfg.args.every(a=>typeof a==='string'))throw Error('Stdio args must be an array of strings.')
  const out={id,type:'stdio',command,args:[...cfg.args]}
  if(cfg.env!==undefined){
   if(!cfg.env||typeof cfg.env!=='object'||Array.isArray(cfg.env)||!Object.values(cfg.env).every(v=>typeof v==='string'))throw Error('Stdio env must be an object of string values.')
   out.env={...cfg.env}
  }
  return out
 }
 throw Error('Type must be "https" or "stdio".')
}
function upstreamsSection(){
 const list=Array.isArray(state?.upstreams)?state.upstreams:[]
 const savedClients=Array.isArray(state?.clients)?state.clients:[]
 const rows=list.length
  ?list.map(u=>{
   const tools=Array.isArray(u.tools)?u.tools:[]
   const toolList=tools.length
    ?`<ul class="plugin-tools">${tools.map(t=>{
     const fields=Array.isArray(t?.fields)&&t.fields.length?` (${t.fields.join(', ')})`:''
     return `<li><strong>${esc(t?.name)}</strong>${esc(fields)}</li>`
    }).join('')}</ul>`
    :'<small>No tools discovered.</small>'
   const grantRows=savedClients.length&&tools.length
    ?savedClients.map(c=>{
     const granted=new Set(Array.isArray(u.grants?.[c.id])?u.grants[c.id]:[])
     const checks=tools.map(t=>`<label class="check"><input type="checkbox" data-upstream-id="${esc(u.id)}" data-client-id="${esc(c.id)}" data-tool-name="${esc(t.name)}" ${granted.has(t.name)?'checked':''} ${state.paused?'disabled':''}><span>${esc(t.name)}</span></label>`).join('')
     return `<div class="summary"><small><strong>${esc(c.name)}</strong></small><div class="buttons">${checks}</div></div>`
    }).join('')
    :''
   return `<div class="row upstream-row"><div><div class="rule-title"><strong>${esc(u.id)}</strong><span class="tag">${esc(u.type)}</span><span class="tag">${esc(u.status||'connected')}</span></div>${toolList}${grantRows}</div><div class="buttons">${button('upstreamRemove','Remove','x','danger text small',u.id)}</div></div>`
  }).join('')
  :'<p>No MCP servers connected.</p>'
 return `<details id="upstream-servers" class="panel pad advanced-panel space"${upstreamsOpen?' open':''}>
  <summary><span class="summary-title">${icon('server')}<span>MCP servers</span></span><span class="summary-meta"><span class="tag">${list.length}</span><span class="chevron" aria-hidden="true">${icon('chevron-right')}</span></span></summary>
  <div class="advanced-body">
   <div class="bar"><small>Session-only upstream MCP servers. Every tool call asks for approval. Pausing sharing clears connected servers.</small><div class="buttons">${button('registryOpen','Browse registry','globe','small')}${button('integrationCheck','Check JSON file','list-checks','small')}${button('upstreamModal','Add MCP server','plus','small')}</div></div>
   <div class="space">${rows}</div>
  </div>
 </details>`
}
function pluginToolsHtml(tools){
 if(!Array.isArray(tools)||!tools.length)return '<small>No tools declared.</small>'
 return `<ul class="plugin-tools">${tools.map(t=>{
  const targetPath=t?.args&&typeof t.args==='object'?(t.args.path??t.args.cwd??''):''
  const meta=[t?.op?`op: ${t.op}`:'',targetPath?`path: ${targetPath}`:'',...Object.entries(t.args||{}).filter(([key])=>key!=='path').map(([key,value])=>key+'='+JSON.stringify(value))].filter(Boolean).join(' · ')
  return `<li><strong>${esc(t?.name)}</strong>${t?.description?` — ${esc(t.description)}`:''}${meta?` <small>(${esc(meta)})</small>`:''}</li>`
 }).join('')}</ul>`
}
function skillWarnings(r){
 return r.warnings.length?`<ul class="plugin-tools">${r.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}</ul>`:''
}
let skillFilter=''
function skillRows(){
 const query=skillFilter.trim().toLowerCase()
 return (state.skillCatalog||[]).filter(r=>(r.name+' '+r.description).toLowerCase().includes(query)).map(r=>{
  const owners=state.clients.filter(c=>state.skillGrants?.[c.id]?.includes(r.name)).map(c=>c.name)
  return `<div class="row plugin-row"><div><strong>${esc(r.name)}</strong> <span class="tag">${owners.length?'Shared with '+esc(owners.join(', ')):'Private'}</span><p>${esc(r.description)}</p></div>${button('skillView','View skill','list-checks','small',r.name)}</div>`
 }).join('')||'<p>No saved skills match.</p>'
}
function skillLibrary(){
 const rows=state.skillCatalog||[]
 if(!rows.length)return ''
 return `<h3 class="space">Saved skills · ${rows.length}/32</h3><small>Use Skills on a connection to manage sharing.</small>
  <input class="space" type="search" id="skillFilter" aria-label="Filter saved skills" placeholder="Filter saved skills" value="${esc(skillFilter)}">
  <div id="skillRows">${skillRows()}</div>`
}
function pluginCatalogSection(){
 const catalog=Array.isArray(state?.pluginCatalog)?state.pluginCatalog:[]
 const rows=catalog.length
  ?catalog.map(entry=>{
   const m=entry?.manifest||{}
   const symbol=m.id==='project_docs'?'file-text':m.id==='file_audit'?'search':'plug'
   const count=m.tools?.length||0
   return `<article class="plugin-card">
    <div class="bar"><span class="item-icon">${icon(symbol)}</span><h3>${esc(m.name||m.id)}</h3><span class="tag">${entry.builtin?'Built-in':'Custom'}</span></div>
    <p>${esc(m.description)}</p>
    <details><summary><span>${count} tool${count===1?'':'s'} ${icon('chevron-right')}</span><small>${m.version?'v'+esc(m.version):''}</small></summary>${pluginToolsHtml(m.tools)}</details>
    ${entry.builtin?'':button('pluginRemoveConfirm','Remove','x','danger text small',m.id)}
   </article>`
  }).join('')
  :'<p>No plugins installed.</p>'
 return `<details id="plugin-catalog" class="panel pad advanced-panel space"${pluginCatalogOpen?' open':''}>
  <summary><span class="summary-title">${icon('plug')}<span>Plugin catalog</span></span><span class="summary-meta"><span class="tag">${catalog.length}</span><span class="chevron" aria-hidden="true">${icon('chevron-right')}</span></span></summary>
  <div class="advanced-body">
   <div class="bar"><small>Enable plugins for each assistant in Connections. Access ends when sharing pauses or permissions change.</small><div class="buttons">${button('skillCheck','Check SKILL.md','list-checks','small')}${button('pluginPick','Install plugin…','plus','small')}</div></div>
   ${skillLibrary()}
   <div class="plugin-grid">${rows}</div>
  </div>
 </details>`
}
const openConnections=new Set()
function connectionOverview(c){
 const entries=Object.entries(c.rules||{})
 const folderCount=c.whole?(c.volumes?.length||state.volumes?.length||1):entries.length
 const folderNames=c.whole?[]:entries.map(([id])=>state.folders.find(x=>x.id===id)?.name).filter(Boolean)
 const pendingInput=c.inputReview===true
 let allowCount=0,askCount=0
 for(const [,r] of entries){
  if(!r||typeof r!=='object')continue
  for(const k of keys){
   if(pendingInput&&k==='input')continue
   if(r[k]==='allow')allowCount++
   else if(r[k]==='ask')askCount++
  }
 }
 const parts=[]
 if(!hasAccess(c))parts.push('No file access')
 else if(c.whole)parts.push('Whole computer')
 else if(folderNames.length&&folderNames.length<=3)parts.push(`${folderCount} ${folderCount===1?'folder':'folders'} (${folderNames.join(', ')})`)
 else parts.push(`${folderCount} ${folderCount===1?'folder':'folders'}`)
 if(allowCount||askCount){
  const counts=[]
  if(allowCount)counts.push(`${allowCount} allowed`)
  if(askCount)counts.push(`${askCount} ask`)
  parts.push(counts.join(', '))
 }
 parts.push(c.last?'Last request '+stamp(c.last):'No requests yet')
 return parts.join(' · ')
}
function clients(){
  const ids=new Set(state.clients.map(c=>c.id))
  for(const id of [...openConnections])if(!ids.has(id))openConnections.delete(id)
  return `<div class="bar space"><h2>Saved connections <span class="tag">${state.clients.length}</span></h2>${add()}</div>${webStatus()}`+
  (state.clients.length?state.clients.map(c=>{
   const activePlugins=Array.isArray(state.pluginGrants?.[c.id])?state.pluginGrants[c.id].length:0
   const isOpen=c.inputReview===true||openConnections.has(c.id)
   const scopeTag=`<span class="tag ${hasAccess(c)&&c.whole?'ask':''}">${!hasAccess(c)?'No file access':c.whole?'Whole computer':'Selected folders'}</span>`
   const trustTag=state.trust?.[c.id]?`<span class="tag allow">Trusted</span>`:''
   const reviewTag=c.inputReview===true?`<span class="tag ask">Input review</span>`:''
   const sandboxTag=c.sandbox?.mode&&c.sandbox.mode!=='native'?`<span class="tag">${esc(c.sandbox.mode[0].toUpperCase()+c.sandbox.mode.slice(1))}</span>`:''
   const expiryTag=c.expiresAt?`<span class="tag ask">Expires ${stamp(c.expiresAt)}</span>`:''
   return `<section class="panel connection-card"><details class="connection" data-connection-id="${esc(c.id)}"${isOpen?' open':''}><summary class="connection-summary"><div class="connection-overview"><span class="connection-chevron" aria-hidden="true">${icon('chevron-right')}</span><span class="item-icon">${icon('plug')}</span><div class="connection-meta"><strong class="connection-name">${esc(c.name)}</strong><small>${esc(connectionOverview(c))}</small></div></div><div class="connection-badges">${reviewTag}${trustTag}${sandboxTag}${expiryTag}${scopeTag}</div></summary><div class="connection-body">${inputReviewWarning(c)}<div class="connection-rules">${summary(c,true)||'<p>No folders assigned</p>'}</div>${trustPanel(c)}<div class="connection-footer">${options(c)}<div class="connection-secondary-actions">${button('edit','Edit access','sliders-horizontal','small',c.id)}${button('plugins',activePlugins?`Plugins (${activePlugins})`:'Plugins','plug','small',c.id)}${state.skillCatalog?.length?button('skills','Skills ('+(state.skillGrants?.[c.id]?.length||0)+')','list-checks','small',c.id):''}${button('duration',c.expiresAt?'Expires '+stamp(c.expiresAt):'Set time limit','clock-3','small',c.id)}${button('revoke','Revoke','unplug','danger text small',c.id)}</div></div></div></details></section>`
  }).join(''):empty('plug','No connections yet','Create a connection to choose folders and set file permissions.'))
}
const canQuickRead=c=>!c.whole&&!c.inputReview&&!hasAccess(c)&&Object.keys(c.rules).length>0
function browserFolders(c){
 return (c.whole?c.volumes:state.folders).filter(w=>['ask','allow'].includes(c.rules[w.id]?.browser))
}
function deviceControls(c){
 const access=state.deviceGrants?.find(d=>d.id===c.id)
 if(access)return access.devices.map(d=>d.disconnected?'<small>'+esc(d.id)+' · Disconnected</small>':button('disconnectDevice','Disconnect '+d.id+' · '+(d.online===null?'Checking':d.online?'Online':'Offline'),'x','small',c.id+':'+d.id)).join('')+button('stopDevices','Stop devices · '+stamp(access.expiresAt),'x','danger small',c.id)
 return state.deviceReady?button('reviewDevices','Share devices','monitor','small',c.id):''
}
function tabControls(c){
 const active=state.sharedTabs?.find(t=>t.id===c.id)
 if(active)return '<small>'+esc(active.origin)+' · Until '+stamp(active.expiresAt)+'</small>'+button('stopTab','Stop tab sharing','x','danger small',c.id)
 return browserFolders(c).length?button('shareTab','Share browser tab','globe','small',c.id):''
}
function options(c){
 if(!hasAccess(c)&&c.inputReview)return '<p>No file access. Review desktop input above before changing this connection.</p>'
 if(!hasAccess(c)&&c.whole)return `<div class="warn">No file access. Review the whole-computer scope before granting access.${button('edit','Edit access','sliders-horizontal','primary small',c.id)}</div>`
 if(!hasAccess(c))return `<div class="warn"><div><strong>No file access.</strong> Enable Read only in one click or edit permissions before connecting.</div>${Object.keys(c.rules).length?button('quickRead','Enable Read only','eye','primary small',c.id):button('edit','Edit access','sliders-horizontal','primary small',c.id)}</div>`
 if(!state.local||state.error)return '<p>Open Server setup to check the local server.</p>'
 const ready=state.web?.phase==='ready'
 const configured=permanent()
 return `<div class="buttons">
  ${configured?button('pair','Get pairing code','link-2','primary',c.id):''}
  ${button('chooseProvider','Permanent setup','link-2',configured?'':'primary',c.id)}
  ${button('web',ready?'Get temporary code':'Temporary setup','globe','',c.id)}
  ${button('local','Local setup','key-round','',c.id)}${tabControls(c)}${deviceControls(c)}
 </div>
 <small class="routeHint">Use a stable URL for remote access, a temporary Cloudflare link for a quick test, or a local key for apps on this computer.</small>`
}
function webStatus(){
 const web=state.web
 if(!web||web.phase==='off')return ''
 if(web.phase==='error')return `<div class="warn" role="alert">${icon('shield-alert')}<div><strong>Temporary connection stopped</strong><br>${esc(web.detail)}</div></div>`
 const ready=web.phase==='ready'
 return `<section class="panel pad web"><div class="bar"><h2>${icon('globe')} ${ready?'Temporary connection verified':esc(web.detail)}</h2>${button('webStop',ready?'Stop connection':'Cancel setup','x','small')}</div>${ready?`${copyField('webURL','MCP URL',web.origin+'/mcp')}<small>Keep PC Use open while connected. Stopping or restarting creates a new URL.</small>`:'<p role="status">Waiting for Cloudflare to publish and verify your address. This can take 1–2 minutes.</p>'}</section>`
}
function folders(){
  return `<div class="bar space"><h2>Saved folders <span class="tag">${state.folders.length}</span></h2>${pick()}</div>`+(state.folders.length?`<section class="panel">${state.folders.map(w=>`<div class="row"><div class="item-title"><span class="item-icon">${icon('folder')}</span><div><h3>${esc(w.name)}</h3><small class="path">${esc(w.root)}</small><small>${w.available?'Assigned to '+state.clients.filter(c=>c.rules[w.id]).length+' connections':'Unavailable. Remove and select again.'}</small></div></div><div class="buttons">${button('rename','Rename','','small',w.id)}${button('remove','Remove','','danger small',w.id)}</div></div>`).join('')}</section>`:empty('folders','No folders selected','Use Add folder to select a folder with your system file picker.'))
}
const workflowWarning='Approval authorizes every listed step without further prompts, including tools set to Ask. Unsandboxed commands can access your entire account. The definition is saved locally in plain text. Reject plans containing secrets. Only unchanged text edits can be rolled back. Calendar times use UTC. A when condition controls only its own file step. Later steps can still run. A text reference copies previous output into a new file.'
function workflowOverview(plan){
 if(!Array.isArray(plan?.steps)||!plan.trigger)return ''
 const t=plan.trigger
 const start=t.kind==='interval'?'Every '+t.seconds+' seconds':t.kind==='delay'?'After '+t.seconds+' seconds':t.kind==='calendar'?t.time+' UTC · '+t.days.map(day=>['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][day-1]).join(', '):t.kind==='event'?t.event.replaceAll('_',' '):'Signed webhook'
 return `<section class="workflow-overview"><h3>${esc(plan.name)}</h3>
  <p>${esc(start)} · Up to ${esc(plan.maxRuns)} run${plan.maxRuns===1?'':'s'} · Expires after ${esc(plan.ttlSeconds)} seconds</p>
  <ol>${plan.steps.map(s=>{
   const title=s.op==='browser'?'Browser · '+s.action:actions[s.op]?.[1]||s.op
   const target=s.path||s.command||s.url||s.selector||''
   return `<li><strong>${esc(title)}</strong> ${esc(target)}${s.when?`<small>Only if step ${esc(s.when.fromStep)} ${esc(s.when.operator.replaceAll('_',' '))} “${esc(s.when.value)}”</small>`:''}${s.text?.fromStep?`<small>Use output from step ${esc(s.text.fromStep)}</small>`:''}</li>`
  }).join('')}</ol></section>`
}
function workflowRows(){
 return (state.workflows||[]).map(j=>{
  const owner=state.clients.find(c=>c.id===j.id)
  const last=j.history.at(-1)
  return `<div class="row"><div><h3>${esc(j.plan.name)} · ${esc(j.state)}</h3><small>${esc(owner?.name)} · ${esc(j.plan.trigger.kind)} · ${j.runs} runs · ${last?esc(last.state)+' · ':''}Expires ${stamp(j.expiresAt)}</small></div><div class="buttons">${button('reviewWorkflow','Details','','small',j.key)}${button('workflowCancel','Remove','x','small',j.key)}</div></div>`
 }).join('')
}
function approvalEnvWarning(r){
 const env=r.environment
 if(env&&env.mode&&env.mode!=='native'){
  const backend=env.backend?` (${esc(env.backend)})`:''
  const loc=`${esc(r.workspace)}/${esc(r.cwd||'.')}`
  if(env.mode==='disposable')return `Runs in a disposable offline environment${backend} with an empty work directory. Changes are discarded on exit.`
  if(env.mode==='restricted')return `Runs in a restricted offline environment${backend} with a filtered copy of ${loc}. Changes are discarded on exit.`
  if(env.mode==='development')return `Runs in a development environment${backend} with a filtered copy of ${loc} and bridge network access. Changes are discarded on exit.`
  return `Runs in a ${esc(env.mode)} sandbox environment${backend}.`
 }
 if(r.op==='execute_command')return `This command can access files outside the workspace. Run it in ${esc(r.workspace)}/${esc(r.cwd||'.')}?`
 return r.details?.sandbox?'Linux sandbox with write access to the working directory.':'Runs as your OS user with access outside the workspace.'
}
function requests(){
  return state.pending.map(r=>`<section class="panel pad approval"><div class="bar"><div class="item-title"><span class="item-icon ask">${icon(actions[r.op]?.[0]||'clipboard-check')}</span><div><h2>${esc((r.op==='upstream'?'Upstream MCP tool':r.op==='workflow_resume'?'Resume workflow on this sign-in':r.op==='workflow_create'?'Unattended workflow':actions[r.op]?.[1])||(r.op==='bulk_files'?'Bulk file changes':null)||(r.op==='terminal_input'?'Send terminal input':null)||'Get version for '+r.forOperation)}</h2><small>${r.desktopDraft?'Desktop draft for':'Requested by'} ${esc(r.client)}${r.plugin?` via ${esc(r.plugin.id)}.${esc(r.plugin.tool)}`:''}</small></div></div><span class="tag ask">${icon('clock-3')} Expires ${stamp(r.expires)}</span></div><p class="request-path">${esc(r.workspace)} / <bdi>${esc(r.path)}</bdi></p>
 ${['workflow_create','workflow_resume'].includes(r.op)?workflowOverview(r.details):''}
 ${r.desktopLaunch?'<div class="warn">Launch on your desktop · '+esc(r.desktopLaunch)+'. The app can remain open after the terminal closes.</div>':''}
 ${r.op==='delete'?'<div class="warn">Move this file to Trash or Recycle Bin?</div>':''}
 ${r.op==='upstream'?`<div class="warn">External MCP server call (${esc(r.path)}). Untrusted arguments below may cause external effects or access data outside PC Use.</div><small>Untrusted arguments</small><pre>${esc(JSON.stringify(r.details??{},null,2))}</pre>`:r.details?`<div class="warn">${r.op==='workflow_resume'?'This sign-in will receive workflow history and control. '+workflowWarning:r.op==='workflow_create'?workflowWarning:r.op==='schedule'?'Each run checks Scheduled requests and Run commands.':r.op==='input'?(r.inputTarget?'Selected app · '+esc(r.inputTarget)+(r.details.action==='type'?' · Replaces the field contents.':''):r.details.action==='windows'?'List windows or approved apps.':'System-wide input can affect any application.'):r.op==='upload_binary'?'Binary file contents cannot be previewed. Only accept a file you expect.':r.op==='bulk_files'?'Review all changes. If a step fails, earlier changes remain.':r.op==='desktop'?'This action can expose private screen or clipboard data or replace your clipboard.':r.op==='browser'?'The website may receive data or change your account.':r.op==='terminal_input'?'Input may execute more commands.':approvalEnvWarning(r)}</div><pre>${esc(JSON.stringify(r.details,null,2))}</pre>`:''}
 ${r.op==='execute_command'?`<div class="warn">${approvalEnvWarning(r)}</div><pre>$ ${esc(r.command)}</pre>`:''}
 ${r.destination?`<p>Destination: ${r.destWorkspace?esc(r.destWorkspace)+' / ':''}<bdi>${esc(r.destination)}</bdi></p>`:''}
 ${r.newName?`<p>New name: <bdi>${esc(r.newName)}</bdi></p>`:''}
 ${r.folder?'<p>Create an empty folder.</p>':''}
 ${r.query?`<p>Search ${r.content||r.op==='semantic_search'?'contents':'names'} for “${esc(r.query)}”</p>`:''}
 ${r.diff?`<pre>${esc(r.diff)}</pre>`:''}
  <div class="buttons approval-actions">${button('deny','Deny','x','',r.key)}${button('approve',['workflow_create','workflow_resume'].includes(r.op)?'Authorize workflow':'Approve once','check','primary',r.key)}</div></section>`).join('')||empty('check-check','Nothing waiting','Actions set to Ask every time appear here for two minutes.')
}
let filterText='',selectedSession='',refreshTimer,capabilitiesOpen=false,pendingCheckpointReview=null
function checkpointsPanel(){
 const folders=Array.isArray(state.folders)?state.folders:[]
 const list=Array.isArray(state.checkpoints)?state.checkpoints:[]
 if(!folders.length&&!list.length)return ''
 const captureBar=folders.length
  ?`<div class="bar space"><label class="field" for="checkpoint-folder">Folder<select id="checkpoint-folder">${folders.map(f=>`<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}</select></label>${button('checkpointCapture','Capture checkpoint','history','small')}</div>`
  :''
 const rows=list.length
  ?list.map(cp=>`<div class="row"><div><h3>${esc(cp.name||cp.workspace)}</h3><small>${esc(cp.workspace)} · ${stamp(cp.time)} · ${esc(cp.files)} files${cp.skipped?` · ${esc(cp.skipped)} skipped`:''}</small></div><div class="buttons">${button('checkpointReview','Review changes','eye','small',cp.key)}${button('checkpointForget','Forget','x','danger text small',cp.key)}</div></div>`).join('')
  :'<small>No checkpoints captured yet.</small>'
 return `<section id="checkpoints-panel" class="panel pad" aria-labelledby="checkpoints-heading"><h2 id="checkpoints-heading">Text checkpoints</h2><small>Manual owner text snapshots for reviewing and restoring one file at a time.</small>${captureBar}<div class="space">${rows}</div></section>`
}
function recovery(){
 const backups=state.backups||[]
 return `${backups.length?`<details class="panel pad"><summary>Undo text edits (${backups.length})</summary><p>In memory until you close PC Use. Restore the most recent edit first.</p>${backups.map(b=>`<div class="row"><div><h3>${esc(b.workspace)} / ${esc(b.path)}</h3><small>${esc(b.client)} · ${stamp(b.time)}</small></div>${button('undoText','Undo','','small',b.key)}</div>`).join('')}</details>`:''}${checkpointsPanel()}`
}
function activity(){
 return `<label class="field">Search activity<input type="search" id="activityFilter" placeholder="Connection, path, shortcut or outcome" value="${esc(filterText)}"></label><small class="activity-hint">Agent input shows requested clicks and shortcuts. Typed text stays hidden. The latest 1,000 events are kept.</small><div class="bar">${button('exportAudit','Export activity','download','small')}<small>All events as JSON. Includes names and input summaries. File paths are omitted.</small></div><div id="matches">${history(1000,filterText)}</div>`
}
document.addEventListener('input',e=>{
 if(e.target.id!=='activityFilter')return
 filterText=e.target.value
 $('#matches').innerHTML=history(1000,filterText)
})
function capabilitiesReport(){
 const caps=Array.isArray(state?.capabilities)?state.capabilities:[]
 const counts={available:0,limited:0,unavailable:0}
 for(const c of caps){
  const st=Object.hasOwn(counts,c?.status)?c.status:'unavailable'
  counts[st]++
 }
 const badges=caps.length
  ?[
   counts.available?`<span class="tag outcome">${counts.available} available</span>`:'',
   counts.limited?`<span class="tag ask">${counts.limited} limited</span>`:'',
   counts.unavailable?`<span class="tag denied">${counts.unavailable} unavailable</span>`:''
  ].join('')
  :'<span class="tag">Not checked</span>'
 const rows=caps.length
  ?`<div class="cap-list" role="list">${caps.map(c=>{
   const st=Object.hasOwn(counts,c?.status)?c.status:'unavailable'
   const cls=st==='available'?'outcome':st==='limited'?'ask':'denied'
   const label=st==='available'?'Available':st==='limited'?'Limited':'Unavailable'
   const affected=Array.isArray(c.tools)?c.tools.filter(Boolean).map(op=>actions[op]?.[1]||op):[]
   return `<div class="cap-item" role="listitem" data-cap="${esc(c.id)}">
    <div class="cap-head"><strong>${esc(c.name||c.id)}</strong><span class="tag ${cls}">${label}</span></div>
    ${c.detail?`<small class="cap-detail">${esc(c.detail)}</small>`:''}
    ${affected.length?`<small class="cap-tools">Affected permissions: ${esc(affected.join(', '))}</small>`:''}
   </div>`
  }).join('')}</div>`
  :'<p class="cap-empty">No compatibility report yet. Choose Refresh to check this computer.</p>'
 return `<details id="capabilities-report" class="panel pad advanced-panel capabilities-panel"${capabilitiesOpen?' open':''}>
  <summary><span class="summary-title">${icon('list-checks')}<span>Feature compatibility</span></span><span class="summary-meta">${badges}<span class="chevron" aria-hidden="true">${icon('chevron-right')}</span></span></summary>
  <div class="advanced-body">
   <div class="bar cap-bar"><small>Informational check of system prerequisites on this computer — not your saved access grants.</small>${button('refreshCapabilities','Refresh','history','small')}</div>
   ${rows}
  </div>
 </details>`
}
function monitor(){
 return `<div class="monitor-layout">
  <section id="readings" class="panel pad">Reading system resources…</section>
  ${capabilitiesReport()}</div>`
}
let flowView='builder',workflowQuery='',workflowFilter='all'
function automationSection(){
 const saved=flowView==='saved'
 return `<div class="flow-hub">
  <div class="flow-switcher" role="group" aria-label="Automation views">
   <button type="button" data-flow-view="builder" aria-pressed="${!saved}">${icon('list-tree')}Builder</button>
   <button type="button" data-flow-view="saved" aria-pressed="${saved}">${icon('folders')}My automations <b id="flow-count">${state.workflows?.length||0}</b></button>
  </div>
  <div id="flow-builder-view" ${saved?'hidden':''}>${window.pcAutomation.render(state)}</div>
  <section id="flow-library" ${saved?'':'hidden'}>
   <div class="flow-filters">
    <input type="search" id="workflow-search" placeholder="Search by name, connection or folder" aria-label="Search automations" value="${esc(workflowQuery)}">
    <select aria-label="Filter automations by status" id="workflow-status">${[['all','All statuses'],['active','Active'],['paused','Paused'],['complete','Complete'],['attention','Failed or interrupted'],['expired','Expired']].map(([key,label])=>`<option value="${key}" ${workflowFilter===key?'selected':''}>${label}</option>`).join('')}</select>
    ${button('nav','Approvals','clipboard-check','small','requests')}
   </div>
   <div id="saved-workflows">${savedWorkflows()}</div>
  </section>
 </div>`
}
function savedWorkflows(){
 const jobs=state.workflows||[]
 if(!jobs.length)return '<p class="panel pad">No saved automations yet. Build a workflow and authorize it in Approvals to see it here.</p>'
 const list=jobs.slice().reverse().map(j=>{
  const owner=state.clients.find(c=>c.id===j.id)
  const folder=(owner?.whole?owner.volumes:state.folders)?.find(w=>w.id===j.workspace)
  const group=['waiting','running'].includes(j.state)?'active':['failed','interrupted'].includes(j.state)?'attention':j.state
  if(workflowFilter!=='all'&&workflowFilter!==group)return ''
  if(![j.plan.name,owner?.name,folder?.name,j.state].join(' ').toLowerCase().includes(workflowQuery.trim().toLowerCase()))return ''
  const t=j.plan.trigger, steps=j.plan.steps
  const label=t.kind==='delay'?'After '+t.seconds+'s':t.kind==='interval'?'Every '+t.seconds+'s':t.kind==='calendar'?t.time+' UTC':t.kind==='event'?t.event.replaceAll('_',' '):'Webhook'
  return `<article class="workflow-card panel">
   <div class="bar"><h3>${esc(j.plan.name)}</h3><span class="tag ${group==='active'?'outcome':group==='attention'?'denied':'muted'}">${esc(j.state)}</span></div>
   <small>${esc(owner?.name||'Unavailable connection')} · ${esc(folder?.name||folder?.root||'Unavailable folder')}</small>
   <div class="mini-flow">${icon('clock-3')} ${esc(label)}${steps.slice(0,4).map(s=>`<span title="${esc(actions[s.op]?.[1]||s.op)}">${icon('chevron-right')}${icon(actions[s.op]?.[0]||'activity')}</span>`).join('')}${steps.length>4?' +'+(steps.length-4):''}</div>
   <small>${steps.length} step${steps.length===1?'':'s'} · ${esc(j.runs)} of ${esc(j.plan.maxRuns)} runs</small>
   <small>${j.next&&j.state==='waiting'?'Next run '+stamp(j.next):'Expires '+stamp(j.expiresAt)}</small>
   <div class="buttons">${button('reviewWorkflow','Details & history','history','small',j.key)}${button('confirmFlowRemoval','Remove','trash-2','text small danger',j.key)}</div>
  </article>`
 }).join('')
 return list||'<p class="panel pad">No matching automations. Try another name or status.</p>'
}
function refreshWorkflowList(){
 const list=$('#saved-workflows')
 if(list)list.innerHTML=savedWorkflows()
 const count=$('#flow-count')
 if(count)count.textContent=String(state.workflows?.length||0)
}
document.addEventListener('input',e=>{
 if(e.target.id==='workflow-search'){workflowQuery=e.target.value;refreshWorkflowList()}
})
document.addEventListener('change',e=>{
 if(e.target.id==='workflow-status'){workflowFilter=e.target.value;refreshWorkflowList()}
})
document.addEventListener('click',e=>{
 const tab=e.target.closest('[data-flow-view]')
 if(!tab)return
 flowView=tab.dataset.flowView
 $('#flow-builder-view').hidden=flowView!=='builder'
 $('#flow-library').hidden=flowView!=='saved'
 for(const el of document.querySelectorAll('[data-flow-view]'))el.setAttribute('aria-pressed',String(el===tab))
})
let proposingWorkflow=false,submittedFlow=null
document.addEventListener('pc-workflow-review',async event=>{
 if(page!=='automation'||flowView!=='builder'||modal.open||proposingWorkflow)return
 if(state.paused||sharingUnavailable())return notice('Resume sharing before submitting a workflow for approval.')
 proposingWorkflow=true
 try{
  const result=await api.invoke('proposeWorkflow',event.detail)
  if(!result?.pending)throw Error('No approval request was created.')
  submittedFlow={key:result.pending,detail:event.detail}
  if(page==='automation')page='requests'
  await sync()
  const item=$('[data-act=approve][data-id="'+result.pending+'"]')?.closest('.approval')
  item?.scrollIntoView?.({block:'start'})
  notice('Workflow sent for review. It cannot run until you authorize it.')
 }catch(error){
  show('Check your workflow',`<p>${esc(cleanError(error))}</p><p>Check the workspace, scheduling permission and access for each step in Connections.</p>`)
 }finally{proposingWorkflow=false}
})
function tasks(){
 return `<div class="monitor-layout">
  <section class="monitor-section" aria-labelledby="terminal-heading">
   <h2 id="terminal-heading">Terminal sessions</h2>
   <div id="tasks" class="panel"></div>
   <pre id="terminalOutput" hidden></pre>
  </section>
  <section class="monitor-section" aria-labelledby="schedule-heading">
   <h2 id="schedule-heading">Scheduled requests</h2>
   <div id="scheduled" class="panel"></div>
  </section>
 </div>`
}
async function refreshMonitor(){
 const system=page==='monitor'
 const target=$(system?'#readings':'#tasks')
 if(!target)return
 try{
  if(system){
  const s=await api.invoke('resources')
  if(target!==$('#readings'))return
  const gb=n=>n==null?'—':(n/1073741824).toFixed(1)+' GiB'
  const percent=n=>n==null?'—':n+'%'
  const readings=[['CPU',percent(s.cpuPercent)],['Memory',gb(s.ramUsed)+' / '+gb(s.ramTotal)],['Disk free',gb(s.diskFree)+' / '+gb(s.diskTotal)],['Battery',percent(s.batteryPercent)]]
  $('#readings').innerHTML=`<h2>${esc(s.hostname)} · ${esc(s.platform)}</h2><div class="resource-grid">${readings.map(([k,v])=>`<div><small>${k}</small><strong>${esc(v)}</strong></div>`).join('')}</div><small>${esc((s.gpus||[]).join(' · ')||'GPU unavailable')} · Up ${s.uptime==null?'—':Math.floor(s.uptime/60)+' min'}</small>`
  }else{
  const [tasks,schedules]=await Promise.all([api.invoke('sessions'),api.invoke('schedules')])
  if(target!==$('#tasks'))return
  const html=tasks.map(t=>`<div class="row"><div><h3>${esc(t.client)} · ${esc(t.folder)}</h3><small>${esc(t.status)}${t.pid?' · PID '+esc(t.pid):''} · ${esc(t.command.slice(0,100))}</small></div><div class="buttons">${button('viewSession','Output','terminal','small',t.session)}${t.status==='running'?button('stopSession','Stop','x','danger small',t.session):''}</div></div>`).join('')||'<p class="pad">No terminal sessions yet.</p>'
  if(target.innerHTML!==html)target.innerHTML=html
  const scheduled=workflowRows()+schedules.map(s=>`<div class="row"><div><h3>${esc(s.client)} · ${esc(s.event||stamp(s.nextRunAt))}</h3><small>${esc(s.command.slice(0,100))}</small></div>${button('stopSchedule','Cancel','x','small',s.id+':'+s.key)}</div>`).join('')||'<p class="pad">No scheduled requests yet.</p>'
  if($('#scheduled').innerHTML!==scheduled)$('#scheduled').innerHTML=scheduled
  const pre=$('#terminalOutput')
  pre.hidden=!tasks.some(t=>t.session===selectedSession)
  if(!pre.hidden){
   const result=await api.invoke('output',selectedSession)
   if(pre.textContent!==result.output){pre.textContent=result.output;pre.scrollTop=pre.scrollHeight}
  }else pre.textContent=''
  }
 }catch(err){target.textContent=cleanError(err)}
 if(target===$(system?'#readings':'#tasks'))refreshTimer=setTimeout(refreshMonitor,1500)
}
function history(limit=1000,query=''){
 const rows=state.log.filter(r=>[r.client,r.workspace,r.path,r.op,actions[r.op]?.[1],r.inputDetail,r.plugin?.id,r.plugin?.tool,r.outcome].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
 if(query&&!rows.length)return '<p>No matching requests.</p>'
 return rows.length?`<section class="panel event-list">${rows.slice(0,limit).map(r=>`<div class="row event"><div class="item-title"><span class="item-icon">${icon(actions[r.op]?.[0]||'activity')}</span><div><h3>${esc(r.inputDetail||(r.op==='workflow_resume'?'Resume workflow on this sign-in':r.op==='workflow_create'?'Unattended workflow':actions[r.op]?.[1])||r.op)} <span class="muted">by ${esc(r.client)}${r.plugin?` via ${esc(r.plugin.id)}.${esc(r.plugin.tool)}`:''}</span></h3><small>${esc(r.workspace)}${r.inputDetail?' · '+esc((r.op==='workflow_resume'?'Resume workflow on this sign-in':r.op==='workflow_create'?'Unattended workflow':actions[r.op]?.[1])||'Terminal input'):' / <bdi>'+esc(r.path)+'</bdi>'}</small></div></div><div class="event-result"><strong class="tag ${['Allowed','Approved','Completed before cancellation'].includes(r.outcome)?'outcome':r.outcome==='Pending'?'ask':'muted'}">${esc(r.outcome)}</strong><small>${r.inputDetail?new Date(r.time).toLocaleString([],{dateStyle:'medium',timeStyle:'medium'}):stamp(r.time)}</small></div></div>`).join('')}</section>`:empty('history','No activity yet','File requests and their outcomes will appear here.')
}
const sharingUnavailable=()=>!state.local||state.error
const sharingName=()=>sharingUnavailable()?'Sharing unavailable':state.paused?'Sharing paused':'Sharing enabled'
const sharingButton=(cls='')=>sharingUnavailable()?button('nav','Server setup','settings-2',cls,'setup'):button('pause',state.paused?'Resume sharing':'Pause sharing',state.paused?'play':'pause',cls)
function activityChart(){
 const now=Date.now(),hour=3600000
 const buckets=Array(24).fill(0),agents=new Map()
 for(const {time,client} of state.log){
  const age=now-time
  if(!Number.isFinite(time)||age<0||age>=24*hour)continue
  buckets[23-Math.floor(age/hour)]++
  if(client)agents.set(client,(agents.get(client)||0)+1)
 }
 const total=buckets.reduce((a,b)=>a+b,0),peak=Math.max(1,...buckets)
 return `<section class="panel activity-chart">
  <h2>Last 24 hours</h2>
  ${state.log.length>=1000&&total===state.log.length?'<small>Showing the latest 1,000 events</small>':''}
  <div class="volume"><strong>${total}</strong> logged event${total===1?'':'s'}</div>
  <svg viewBox="0 0 288 88" preserveAspectRatio="none" role="img" aria-label="Hourly activity, oldest to newest. Peak of ${Math.max(...buckets)} events in one hour.">
   <path d="M0 6H288 M0 44H288 M0 82H288" stroke="#ffffff16" stroke-dasharray="3 4"/>
   ${buckets.map((n,i)=>{
    const height=n?6+n/peak*72:3
    return `<rect x="${i*12+2}" y="${86-height}" width="8" height="${height}" rx="3" data-count="${n}"><title>${24-i}–${23-i}h ago · ${n} events</title></rect>`
   }).join('')}
  </svg>
  <div class="chart-axis"><span>24h ago</span><span>12h ago</span><span>Now</span></div>
  ${agents.size?`<div class="top-agents"><h3>Most active assistants</h3>${[...agents].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,count])=>`<div><span>${esc(name)}</span><strong>${count}</strong></div>`).join('')}</div>`:''}
 </section>`
}
function sharingGraphic(live,unavailable){
 const glyph=unavailable?'M0 -13V3 M0 12v1':live?'M-14 0l10 10 19-21':'M-7 -11v22 M7 -11v22'
 return `<svg class="sharing-art" aria-hidden="true" viewBox="0 0 380 212" fill="none">
 <defs>
  <linearGradient id="panel-glass" x1="0" y1="0" x2=".9" y2="1"><stop stop-color="currentColor" stop-opacity=".6"/><stop offset=".58" stop-color="currentColor" stop-opacity=".15"/><stop offset="1" stop-color="currentColor" stop-opacity=".32"/></linearGradient>
  <linearGradient id="screen-glass" x2=".85" y2="1"><stop stop-color="currentColor" stop-opacity=".55"/><stop offset="1" stop-color="#141826"/></linearGradient>
  <pattern id="dash-grid" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".85" fill="currentColor" opacity=".36"/></pattern>
  <path id="plate" d="M100 143 Q92 139 100 135 L181 102 Q190 98 199 102 L280 135 Q288 139 280 143 L199 178 Q190 182 181 178Z"/>
 </defs>
 <rect width="380" height="212" fill="url(#dash-grid)"/>
 <g stroke="currentColor" stroke-linejoin="round">
  <path d="M0 91H48L91 134H175M380 68H323L270 121H221M380 176H314L290 152H241" stroke-dasharray="4 5" opacity=".65"/>
  <g fill="currentColor"><circle cx="48" cy="91" r="3"/><circle cx="323" cy="68" r="3"/><circle cx="314" cy="176" r="3"/></g>
  <use href="#plate" transform="translate(0 17)" fill="url(#panel-glass)" opacity=".35"/>
  <use href="#plate" transform="translate(0 8)" fill="url(#panel-glass)" opacity=".6"/>
  <use href="#plate" fill="url(#panel-glass)"/>
  <path d="M159 144H221M180 120L177 143H203L200 120" fill="#192f4b" stroke-width="2"/>
  <rect x="111" y="28" width="158" height="98" rx="13" fill="#0d1c32" stroke-width="2"/>
  <rect x="116" y="33" width="148" height="88" rx="9" fill="url(#screen-glass)"/>
  <path d="M117 41Q117 34 125 34H208L149 120H117Z" fill="white" opacity=".055" stroke="none"/>
  <circle cx="190" cy="77" r="29" fill="#0c192f" stroke-opacity=".5"/>
  <path transform="translate(190 77)" d="${glyph}" stroke-linecap="round" stroke-width="6"/>
 </g></svg>`
}
function activeInputBadge(){
 const parts=[]
 const ai=state?.activeInput
 if(ai&&typeof ai==='object'){
  parts.push(`<span class="status ask active-input-pill" id="active-input-indicator" role="status">${icon('monitor')}<span>${esc(ai.client||'Assistant')} controlling ${esc(ai.app||'Desktop')}</span></span>`)
 }
 const captures=Array.isArray(state?.screenCaptures)?state.screenCaptures:[]
 if(captures.length){
  const label=captures.length===1?`${captures[0].client||'Assistant'} screen capture active`:`${captures.length} screen capture sessions active`
  parts.push(`<span class="status ask active-input-pill" id="active-capture-indicator" role="status">${icon('monitor')}<span>${esc(label)}</span>${button('stopScreenCapture','Stop','x','small')}</span>`)
 }
 return parts.join('')
}
function dashboard(){
 const unavailable=sharingUnavailable(),live=!unavailable&&!state.paused
 const pending=state.pending.length
 const ai=state?.activeInput&&typeof state.activeInput==='object'?state.activeInput:null
 const activeInputBanner=ai
  ?`<div class="warn active-input-banner" id="overview-active-input" role="status">${icon('monitor')}<div><strong>Desktop input active:</strong> ${esc(ai.client||'Assistant')} is controlling ${esc(ai.app||'Desktop')}.</div></div>`
  :''
 const pendingInputReview=state.clients.filter(c=>c.inputReview===true)
 const inputReviewBanner=pendingInputReview.length
  ?`<div class="warn" role="alert" id="input-review-banner">${icon('shield-alert')}<div><strong>Desktop input review required</strong><br>Mouse and keyboard control is paused for ${esc(pendingInputReview.map(c=>c.name).join(', '))}. Review to keep it off or restore previous rules.</div>${button('nav','Review in Connections','arrow-right','small','clients')}</div>`
  :''
 const shortcut=typeof state.emergencyShortcut==='string'&&state.emergencyShortcut.trim()?state.emergencyShortcut.trim():''
 const stopHint=shortcut?`Press <code class="inline">${esc(shortcut)}</code> or use the button to pause sharing, sign out all agents and stop the temporary link.`:'Global shortcut unavailable. Emergency stop will pause sharing, sign out all agents and stop the temporary link.'
 const stats=[
   ['clipboard-check',pending,'Pending approvals','requests'],
   ['plug',state.clients.length,'Saved connections','clients'],
   ['folder',state.folders.length,'Saved folders','folders'],
   ['terminal',state.runningTerminals??'—','Running terminals','tasks'],
   ['server',state.upstreams?.length??0,'MCP servers','servers'],
   ['hard-drive',state.checkpoints?.length??0,'Checkpoints','recovery']
 ]
 const configured=state.clients.some(hasAccess)
 const primary=unavailable||live||configured?sharingButton('primary'):add()
 const hint=unavailable?'Check your local server to reconnect.':live?'Assistants can use the tools you’ve allowed.':configured?'Your assistants can’t use tools while sharing is paused.':'Create a connection to choose what your assistant can access.'
 return `${activeInputBanner}${inputReviewBanner}
  <div class="dashboard">
   <section class="sharing-console panel ${unavailable?'is-offline':live?'is-live':''}" aria-labelledby="sharing-title">
    <div class="sharing-copy">
     <h2 id="sharing-title"><i class="dot"></i>${sharingName()}</h2>
     <p>${hint}</p>
     <div class="buttons">${primary}${configured||live||unavailable?button('new','New connection','plus'):button('nav','Server setup','settings-2','','setup')}</div>
    </div>
    ${sharingGraphic(live,unavailable)}
    <div id="emergency-pause">${button('emergencyStop','Emergency stop','shield-alert','danger small')}<small>${stopHint}</small></div>
   </section>
   <section class="stats" aria-label="At a glance">${stats.map(([symbol,value,label,id])=>`<button type="button" class="stat" data-act="nav" data-id="${id}"><span class="item-icon">${icon(symbol)}</span><span class="stat-copy"><small>${label}</small><strong>${esc(value)}</strong></span>${icon('chevron-right')}</button>`).join('')}</section>
   <div class="dash-bottom">
    <section class="panel activity-panel"><div class="section-heading"><h2>Recent activity</h2>${button('nav','View all','arrow-right','text small','history')}</div>${history(5)}</section>
    ${activityChart()}
   </div>
  </div>`
}
function connectionMethods(){
 const host=localHost(),port=host.split(':')[1]
 return {
  ngrok:{
   name:'ngrok',hint:'Stable development URL · Account required',link:'Ngrok',
   steps:[
    'Install ngrok and configure your account token privately using the ngrok dashboard. Never paste it into PC Use or chat.',
    'Run this command on this computer. Keep the terminal open while connected.',
    {key:'ngrokCmd',value:'ngrok http http://'+host},
    'Copy the HTTPS forwarding address. Your assigned development domain stays with your account. A browser warning can interrupt sign-in.'
   ]},
  localhostrun:{
   name:'localhost.run',hint:'Quick test · SSH without an account',link:'LocalhostRun',
   steps:[
    'Use an OpenSSH client on this computer. The free route needs no account. Check the SSH host fingerprint before accepting a new host.',
    {key:'localhostRunCmd',value:'ssh -o ExitOnForwardFailure=yes -R 80:'+host+' nokey@localhost.run'},
    'Keep SSH running and copy the HTTPS address. Free hostnames rotate. When the address changes, save the new one and reconnect your assistant.'
   ]},
  pinggy:{
   name:'Pinggy',hint:'SSH · limited sessions',link:'Pinggy',
   steps:[
    'Use OpenSSH on this computer. Verify the SSH fingerprint before accepting a new host. If the free service prompts for a password, press Enter without typing a password.',
    {key:'pinggyCmd',value:'ssh -p 443 -o ExitOnForwardFailure=yes -R 0:'+host+' free.pinggy.io'},
    'Keep SSH running and copy the HTTPS link. Free sessions expire. After restarting, update the URL and pair again.'
   ]},
  tailscale:{
   name:'Tailscale Funnel',category:'remote',hint:'Stable URL · No domain needed',link:'Tailscale',
   steps:[
    'Install Tailscale and sign in. Enable HTTPS certificates and Funnel in the admin console. You do not need your own domain.',
    {key:'tailscaleCmd',value:'tailscale funnel --bg '+port},
    'Use the HTTPS address ending in .ts.net. With --bg, Funnel resumes after reboot. Keep PC Use running on the same local port.'
   ]},
  cloudflare:{
   name:'Cloudflare Named Tunnel',category:'remote',hint:'Your domain · Background service',link:'Cloudflare',
   steps:[
    'Use a domain on Cloudflare DNS. Create or select a tunnel and install its cloudflared connector as a service on this computer. Keep the connector token private.',
    'Under Routes → Add route → Published application, choose an unused hostname. Leave Path blank, select HTTP and enter this service address.',
    {key:'cloudflareService',value:host,label:'address'},
    'Wait for the connector to show Healthy. Use the public HTTPS address below.'
   ]},
  caddy:{
   name:'VPS + Caddy',category:'managed',hint:'Your VPS · Keep SSH connected',link:'Caddy',
   steps:[
    'Point a hostname you own at your VPS. Install Caddy there and allow inbound HTTPS and HTTP. Keep TCP port 47664 private.',
    'On this computer, replace user and vps.example.com with your SSH account and server. Verify the host fingerprint. Keep this session running.',
    {key:'vpsCmd',value:'ssh -N -o ExitOnForwardFailure=yes -R 127.0.0.1:47664:'+host+' user@vps.example.com'},
    'On the VPS, add this site to your Caddyfile with your real hostname. Validate and reload Caddy. Use that hostname below.',
    {key:'caddyConfig',value:'mcp.example.com {\n    reverse_proxy 127.0.0.1:47664\n}',label:'Caddyfile'}
   ]},
  relay:{
   name:'Custom HTTPS relay',category:'managed',hint:'Your existing proxy or relay',
   steps:[
    'Use a relay you trust that provides a dedicated HTTPS hostname for this device. Connect its local agent or reverse proxy to this upstream.',
    {key:'relayUpstream',value:'http://'+host,label:'upstream'},
    'Forward every path, including /mcp, /.well-known/* and the OAuth routes. Preserve Authorization, WWW-Authenticate and X-PC-Use-Instance. Use the public hostname or the loopback upstream as Host.',
    'Use a root hostname on HTTPS port 443. Relays that require a path prefix or a second login are incompatible.'
   ]}
 }
}
function parseRelayBundle(raw){
 let obj
 try{obj=JSON.parse(String(raw||''))}catch{throw Error('Enter a valid JSON bundle with origin and token.')}
 if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error('Bundle must be a JSON object.')
 let u
 try{u=new URL(String(obj.origin||'').trim())}catch{throw Error('Enter a valid HTTPS origin, such as https://mcp.example.com.')}
 if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.hash||u.search||u.port)throw Error('Origin must be a root HTTPS address with no path, query, or port.')
 if(u.hostname.endsWith('.trycloudflare.com'))throw Error('Temporary trycloudflare.com addresses cannot be used here.')
 const token=typeof obj.token==='string'?obj.token.trim():''
 if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Relay token must be exactly 43 base64url characters.')
 return {origin:u.origin,token}
}
function relayStatusBlock(){
 const r=state?.relay&&typeof state.relay==='object'?state.relay:{status:'offline',origin:''}
 const st=['offline','connecting','online','reconnecting','rejected'].includes(r.status)?r.status:'offline'
 const active=st==='connecting'||st==='online'||st==='reconnecting'
 const tone=st==='online'?'outcome':st==='rejected'?'denied':active?'ask':''
 return `<div id="relay-status" class="summary space"><div class="bar"><div><strong>Self-hosted relay</strong> <span class="tag ${tone}">${esc(st)}</span>${r.origin?` <small>${esc(r.origin)}</small>`:''}</div><div class="buttons">${button('relayModal','Connect self-hosted relay','link-2','small')}${active?button('relayStop','Disconnect relay','x','danger small'):''}</div></div><small>Optional built-in connector for your own HTTPS relay. Token stays in memory only; manual setup above still works.</small></div>`
}
function methodGuide(methods){
 const selected=methods[permMethod]
 const group=(title,category)=>{
  const choices=Object.entries(methods).filter(([,m])=>m.category===category).map(([id,m])=>
  `<button type="button" data-act="permMethod" data-id="${id}" aria-pressed="${permMethod===id}"><strong>${esc(m.name)}</strong><small>${esc(m.hint)}</small></button>`).join('')
  return `<div class="method-group" role="group" aria-label="${title}"><h4>${title}</h4><div class="method-grid">${choices}</div></div>`
 }
 let index=0
 const steps=selected.steps.map(s=>typeof s==='string'?`<p><strong>${++index}.</strong> ${esc(s)}</p>`:copyField(s.key,s.label||'command',s.value)).join('')
 return `${group('Recommended for remote access','remote')}${group('Your own infrastructure','managed')}${group('Development and quick tests')}
  <div class="method-guide"><div class="bar"><h3>${esc(selected.name)}</h3><div class="buttons">
  ${selected.link?button('connector',({tailscale:'Download Tailscale',cloudflare:'Cloudflare dashboard'})[permMethod]||'Provider guide','link-2','text small',selected.link):''}
  ${permMethod==='tailscale'?button('connector','Admin console','link-2','text small','TailscaleAdmin'):''}</div></div>
  ${steps}${permMethod==='relay'?relayStatusBlock():''}</div>`
}

let setupClient='',setupRoute='permanent',setupRouteChosen=false,setupProvider='ChatGPT',permMethod='tailscale'
const addressDrafts=new Map()
let originDraft='',originDirty=false,originError=''
let checkedLink=false,linkStatus='',linkTone=''
let localOpen=false,verifyOpen=false,aiPreviewOpen=false,setupSnapshot=''

function defaultRoute(){return state.web?.phase&&state.web.phase!=='off'?'temporary':'permanent'}
function hydrateSetupPreferences(){
 const preferred=store.get('connectionMethod')||state.connectionMethod||(state.origin?'relay':'tailscale')
 if(Object.hasOwn(connectionMethods(),preferred))permMethod=preferred
 const savedRoute=store.get('setupRoute')
 if(savedRoute==='temporary'||savedRoute==='permanent'){setupRoute=savedRoute;setupRouteChosen=true}
 else setupRoute=defaultRoute()
 const savedProvider=store.get('setupProvider')
 if(providers.includes(savedProvider))setupProvider=savedProvider
 const savedClient=store.get('setupClient')
 if(savedClient)setupClient=savedClient
 originDraft=permanent()&&(state.connectionMethod||'relay')===permMethod?state.origin:''
 localOpen=store.get('localOpen')==='1'
 verifyOpen=store.get('verifyOpen')==='1'
}

function setupRenderKey(){
 const clients=state.clients.filter(hasAccess).map(c=>`${c.id}:${c.name}:${c.whole?1:0}:${Object.keys(c.rules).length}`).join('|')
 return JSON.stringify([state.local||'',state.error||'',state.paused,state.origin||'',state.connectionMethod||'',state.web?.phase||'',state.web?.detail||'',state.web?.origin||'',state.relay?.status||'',state.relay?.origin||'',clients])
}

const failureNotes={
 offline:'Current issue: The local PC Use server is currently offline or unreachable on the loopback port.',
 'temp-failed':'Current issue: Starting or verifying the built-in temporary Cloudflare Quick Tunnel failed or stopped.',
 'origin-invalid':'Current issue: The public HTTPS address I entered was rejected by PC Use URL validation.',
 'permanent-verify-failed':'Current issue: PC Use could not verify my public HTTPS link (/mcp challenge or OAuth discovery).',
 'pair-failed':'Current issue: Preparing a pairing code or verifying the web link before pairing failed.'
}

function aiHelpBrief({route='temporary',stage='setup',provider=setupProvider,failure=''}={}){
 const local=localBase(),hostPort=localHost()
 const isPerm=route==='permanent'
 const method=connectionMethods()[stage==='pair'?(state.connectionMethod||'relay'):permMethod]||connectionMethods().relay
 const chosenProvider=providers.includes(provider)?provider:'a web AI assistant'
 const serverState=state?.local&&!state?.error?'online':'offline'
 const sharingState=state?.paused?'paused':'enabled'
 const routeStatus=isPerm
  ?(permanent()&&((state.connectionMethod||'relay')===permMethod||stage==='pair')?(checkedLink?'external address saved and verified':'external address saved, not yet verified'):'no address saved for this provider yet')
  :(state?.web?.phase==='ready'?'temporary tunnel verified and ready':state?.web?.phase==='error'?'temporary tunnel failed or stopped':state?.web?.phase==='starting'||state?.web?.phase==='checking'?'temporary tunnel starting or verifying':'temporary tunnel not started yet')
 const issueLine=failure&&failureNotes[failure]?`\n${failureNotes[failure]}\n`:''
 const routeGuidance=isPerm
  ?`Route details (${method.name}):
${method.steps.map(s=>'- '+(typeof s==='string'?s:s.value)).join('\n')}
- Forward the whole hostname to ${hostPort}. Save the public HTTPS origin in PC Use and run Check link before pairing.
- Verify /mcp returns a 401 resource_metadata challenge and both OAuth discovery documents return JSON without an intermediate login page.`
  :`Route details (temporary Cloudflare Quick Tunnel):
- PC Use starts and verifies its own built-in temporary tunnel when I click Start temporary setup. Do not start a second tunnel or modify DNS.
- Keep PC Use running while using the temporary connection; restarting the tunnel creates a new URL that must be updated in ${chosenProvider}.`
 const troubleHint=failure
  ?`\nTroubleshooting goal: diagnose the current issue step by step (for example local port availability, network/firewall/DNS propagation, tunnel connector health, service URL format, or OAuth discovery rules) and tell me the exact next check or fix.`
  :(stage==='pair'?`\nGoal right now: help me finish adding the /mcp URL with OAuth in ${chosenProvider}, complete the PC Use pairing page, and run a safe read-only test.`:`\nGoal right now: walk me through the remaining steps to connect ${chosenProvider} and run a safe read-only test.`)
 return `Help me connect ${chosenProvider} to the PC Use desktop app using ${isPerm?method.name:'temporary Cloudflare Quick Tunnel'}.

Current status (safe summary):
- Local loopback endpoint: ${local}/mcp (${serverState})
- Selected route: ${isPerm?'External connection':'Temporary connection'} (${routeStatus})
- File sharing: ${sharingState}${issueLine}
How to help (works in ordinary chat or as a local agent):
- If you are an ordinary chat assistant without access to my PC: ask one short question at a time, give me exact commands or clicks to run myself, and interpret what I report back without claiming you verified my PC.
- If you are an agent with local tools: check status safely before suggesting changes (for example confirming ${local}/mcp returns HTTP 401 locally without a token), and never modify DNS, install services, or edit files without my approval.

${routeGuidance}${troubleHint}

Privacy and safety boundaries:
- Never ask for or display my passwords, local keys, pairing codes, tunnel tokens, private file paths, or file contents.
- I will choose folder permissions (starting with a disposable test folder and Read only), handle any provider sign-in myself, enter the single-use pairing code only on my own PC Use pairing page, and resume sharing only when ready.
- Give me the exact next step.`
}

function aiHelpCard({route,stage='setup',provider=setupProvider,failure='',key='aiHelpBrief',compact=false}={}){
 const alert=Boolean(failure&&failureNotes[failure])
 const title=alert
  ?(route==='permanent'?'Need help fixing your external connection?':'Need help fixing your temporary connection?')
  :(stage==='pair'?'Need help finishing pairing?':`Get AI help with ${route==='permanent'?'external':'temporary'} setup`)
 const intro=alert
  ?'Copy this troubleshooting prompt into any AI chat or local agent. It describes only the current failure type — no secrets, hostnames, paths, identifiers, or raw errors.'
  :'Copy this prompt into an ordinary AI chat or an agent with terminal access. No secrets, pairing codes, local keys, file paths, connection names, hostnames, or raw errors are included.'
 const brief=aiHelpBrief({route,stage,provider,failure})
 return `<section class="panel pad ai-help ${alert?'is-alert':''} ${compact?'is-compact':''}" aria-labelledby="${key}-title">
  <div class="ai-help-head">
   <span class="item-icon ${alert?'ask':''}">${icon(alert?'shield-alert':'bot')}</span>
   <div><h3 id="${key}-title">${esc(title)}</h3><p>${esc(intro)}</p></div>
  </div>
  <div class="ai-help-actions">
   ${copyButton(key,alert?'troubleshooting AI prompt':'AI help prompt',alert?'primary small':'small')}
   <span class="tag">${alert?'Troubleshooting context':'Ordinary chat or agent'}</span>
  </div>
  <details class="agent-help" id="details-${key}" ${!compact&&aiPreviewOpen?'open':''}><summary>Preview prompt before copying</summary><pre id="${key}">${esc(brief)}</pre></details>
 </section>`
}

function providerSwitcher(inModal=false){
 const act=inModal?'modalProvider':'setupProvider'
 return `<div class="provider-bar"><span class="field-label" id="${inModal?'modal-':''}provider-label">Choose your assistant</span>
  <div class="scope provider-tabs" role="group" aria-labelledby="${inModal?'modal-':''}provider-label">${providers.map(p=>`<button type="button" data-act="${act}" data-id="${p}" aria-pressed="${setupProvider===p}">${esc(p)}</button>`).join('')}</div></div>`
}

function providerGuide(provider,inModal=false){
 const p=providers.includes(provider)?provider:'ChatGPT'
 const meta=providerMeta[p]
 if(meta.custom){
  return `<div class="provider-panel">
   <ol class="compact-steps">
    <li>${esc(meta.path)} (Works with Cursor, VS Code, Windsurf, Antigravity, OpenCode, or any MCP-compatible agent.)</li>
    <li>Paste your full URL ending in <code class="inline">/mcp</code> and select <strong>OAuth</strong> if prompted — or use a <strong>Local key</strong> under <em>Local app &amp; advanced options</em> for Bearer token auth on this PC.</li>
    <li>On the <strong>PC Use pairing page</strong>, check the browser address matches your link. ${esc(meta.callback)} Enter your 5-minute single-use pairing code — never paste it into chat.</li>
   </ol>
   ${inModal?'':'<small>Any client supporting MCP Streamable HTTP with OAuth 2.1 (PKCE) or Bearer tokens can connect.</small>'}
  </div>`
 }
 return `<div class="provider-panel">
  <ol class="compact-steps">
   <li>Click <strong>Open ${esc(p)}</strong> below. ${esc(meta.path)}</li>
   <li>Paste your full URL ending in <code class="inline">/mcp</code> and select <strong>OAuth</strong> if prompted.</li>
   <li>On the <strong>PC Use pairing page</strong>, check the browser address matches your link. ${esc(meta.callback)} Enter your 5-minute single-use pairing code — never paste it into chat.</li>
  </ol>
  <div class="buttons">${button('connector','Open '+p,'link-2','small',p)}${button('help',p+' official guide','link-2','small text',p)}</div>
  ${inModal?'':'<small>Providers control sign-in, plan eligibility, and workspace policies.</small>'}
 </div>`
}

function stepCard({num,title,status='',tone='',stateClass='',body}){
 return `<li class="panel pad step-card ${stateClass}">
  <div class="step-head">
   <span class="step-num ${stateClass}" aria-hidden="true">${stateClass==='is-done'?icon('check'):num}</span>
   <h3><span class="sr-only">Step ${num}: </span>${esc(title)}</h3>
   ${status?`<span class="tag ${tone}">${esc(status)}</span>`:''}
  </div>
  <div class="step-body">${body}</div>
 </li>`
}

function connectionScopeSummary(c){
 if(!c)return ''
 const folderCount=Object.keys(c.rules).length
 const allowsWrite=Object.values(c.rules).some(r=>['compress_zip','extract_zip','upload_binary','create','write','modify','delete','copy_file','move_file','rename_file','execute_command','terminal_start','browser','desktop'].some(op=>r[op]&&r[op]!=='off'))
 const scopeText=c.whole?'Whole computer':'Selected folders ('+folderCount+')'
 const permText=allowsWrite?'Includes edit/write permissions':'Read-only permissions'
 return `${scopeText} · ${permText}.`
}

function setup(){
 const matching=permanent()&&(state.connectionMethod||'relay')===permMethod
 const ready=matching&&!originDirty
 const clients=state.clients.filter(hasAccess)
 if(!clients.some(c=>c.id===setupClient))setupClient=clients[0]?.id||''
 const chosenClient=clients.find(c=>c.id===setupClient)
 const serverOk=Boolean(state.local&&!state.error)
 const canStart=Boolean(setupClient&&serverOk)
 const local=localBase(),hostPort=localHost()
 const tempPhase=state.web?.phase||'off'
 const tempReady=tempPhase==='ready'
 const tempBusy=tempPhase==='starting'||tempPhase==='checking'
 const tempErr=tempPhase==='error'
 const route=setupRoute==='permanent'?'permanent':'temporary'
 const tempFailure=!serverOk?'offline':tempErr?'temp-failed':''
 const permFailure=!serverOk?'offline':originError?'origin-invalid':linkTone==='error'?'permanent-verify-failed':''
 const actionGateHint=!serverOk
  ?'Local server is offline. Restart PC Use or check port availability first.'
  :!clients.length?'Create and save a connection with folder permissions above first.':''

 const firstNoAccess=state.clients.find(canQuickRead)
 const connectionSection=`<section class="panel pad setup-connection">
  <div class="bar">
   <div><h2>Connection</h2><small id="setup-client-hint">${clients.length?esc(connectionScopeSummary(chosenClient)):'Start with a disposable test folder and Read only permissions before connecting.'}</small></div>
   <div class="buttons">${chosenClient?button('edit','Edit access','sliders-horizontal','small',chosenClient.id):''}${add()}</div>
  </div>
  ${clients.length?`<div class="setup-client-row"><label class="field" for="setup-client">Assistant connection<select id="setup-client" aria-describedby="setup-client-hint">${clients.map(c=>`<option value="${esc(c.id)}" ${c.id===setupClient?'selected':''}>${esc(c.name)}${c.whole?' (whole computer)':''}</option>`).join('')}</select></label></div>`
  :`<div class="buttons space">${firstNoAccess?button('quickRead','Enable Read only for '+firstNoAccess.name,'eye','primary small',firstNoAccess.id):''}${state.clients.length?button('nav','Review saved connections','plug','small','clients'):''}</div>`}
 </section>`

 const routePicker=`<section class="route-section" aria-labelledby="route-heading">
  <div class="route-heading-row"><h2 id="route-heading">Choose a connection</h2><button type="button" class="small" data-act="showSetupHelp">${icon('bot')}Get AI help</button></div>
  <div class="route-picker" role="group" aria-labelledby="route-heading">
   <button type="button" class="route-card" data-act="setupRoute" data-id="permanent" aria-pressed="${route==='permanent'}" aria-describedby="route-permanent-desc">
    <span class="route-card-top"><span class="route-card-title">${icon('link-2')}<strong>External connection</strong></span><span class="tag ${ready&&checkedLink?'outcome':ready?'ask':''}">${ready&&checkedLink?'Verified':ready?'Saved':'Remote access'}</span></span>
    <span class="route-card-desc" id="route-permanent-desc">Keep the same URL with Tailscale Funnel, a named Cloudflare tunnel or your own server. Compare all seven options.</span>
   </button>
   <button type="button" class="route-card" data-act="setupRoute" data-id="temporary" aria-pressed="${route==='temporary'}" aria-describedby="route-temporary-desc">
    <span class="route-card-top"><span class="route-card-title">${icon('globe')}<strong>Temporary connection</strong></span><span class="tag ${tempReady?'outcome':'accent'}">${tempReady?'Running':'Quick test'}</span></span>
    <span class="route-card-desc" id="route-temporary-desc">PC Use starts a Cloudflare Quick Tunnel. No account needed. The URL changes on restart.</span>
   </button>
  </div>
 </section>`

 const sharingStep=num=>stepCard({
  num,
  title:'Enable sharing and run a safe test',
  status:!serverOk?'Offline':state.paused?'Paused':'Enabled',
  tone:!serverOk?'denied':state.paused?'ask':'outcome',
  stateClass:!serverOk?'is-error':!state.paused?'is-done':((route==='temporary'?tempReady:ready&&checkedLink)?'is-active':''),
  body:`<p id="sharing-step-hint">${!serverOk?'Local server must be online before enabling sharing.':state.paused?'Pairing works while sharing is paused. Once your assistant is paired, click Resume sharing to allow file requests for all saved connections.':'Sharing is active. Your assistant can request only what its saved folder permissions allow.'}</p>
   <div class="buttons space">${sharingButton(state.paused&&serverOk?'primary':'')}</div>
   <div class="test-prompt"><small>Safe first test in ${esc(setupProvider)}:</small><p>“Use PC Use to list my workspaces, then read hello.txt.”</p></div>`
 })

 let routeContent=''
 if(route==='temporary'){
  const step1State=tempReady?'is-done':tempErr||!serverOk?'is-error':'is-active'
  const step1Status=tempReady?'Verified':tempBusy?'Starting…':tempErr?'Failed':!serverOk?'Offline':'Next'
  const step1Tone=tempReady?'outcome':tempErr||!serverOk?'denied':tempBusy?'ask':''
  const tempBtnLabel=tempReady?'Get pairing code':'Start temporary setup'
  const step1Body=`<p id="temp-start-hint">${tempReady?'Your link is ready. Keep PC Use open while using it.':'PC Use creates a link through Cloudflare and checks that it works. This usually takes 1–2 minutes.'}</p>
   <div class="buttons space">
    <button type="button" class="primary" data-act="setupStart" data-id="web" aria-describedby="${actionGateHint?'temp-gate-hint':'temp-start-hint'}" ${canStart?'':'disabled data-locked="true"'}>${icon('globe')}${esc(tempBtnLabel)}</button>
    ${tempReady||tempBusy?button('webStop',tempReady?'Stop connection':'Cancel setup','x','small'):''}
   </div>
   ${actionGateHint?`<small class="gate-hint" id="temp-gate-hint">${esc(actionGateHint)}</small>`:''}
   <div id="webStatus">${webStatus()}</div>`

  const step2Body=`<p>Pick your assistant below, paste the temporary <code class="inline">/mcp</code> URL, and complete the PC Use pairing page with your 5-minute code.</p>
   ${providerSwitcher(false)}
   ${providerGuide(setupProvider,false)}`

  routeContent=`<section class="route-workspace" aria-label="Temporary connection instructions">
   <ol class="step-list">
    ${stepCard({num:1,title:'Start and verify your temporary connection',status:step1Status,tone:step1Tone,stateClass:step1State,body:step1Body})}
    ${stepCard({num:2,title:'Connect and pair in your assistant',status:tempReady?'Ready to pair':'After step 1',tone:tempReady?'':'',stateClass:tempReady&&state.paused?'is-active':'',body:step2Body})}
    ${sharingStep(3)}
   </ol>
   ${aiHelpCard({route:'temporary',stage:'setup',provider:setupProvider,failure:tempFailure,key:'temporaryBrief'})}
  </section>`
 }else{
  const methods=connectionMethods()
  const step1Body=methodGuide(methods)
  const saved=ready
  const originDescribedBy=originError?'origin-error origin-hint':'origin-hint'
  const step2State=originError?'is-error':saved?'is-done':'is-active'
  const step2Body=`<p>Paste the public HTTPS address for ${esc(methods[permMethod].name)}. Saving a different address pauses sharing and expires existing sign-ins.</p>
   <label class="field space" for="origin">Public HTTPS address
    <input type="url" id="origin" aria-invalid="${originError?'true':'false'}" aria-describedby="${originDescribedBy}" autocapitalize="none" spellcheck="false" placeholder="https://mcp.example.com" value="${esc(originDraft)}">
   </label>
   <small id="origin-hint" class="field-hint">Use the root address without a path or port. If your provider rotates the URL, save the new address and pair again.</small>
   <p class="problem" id="origin-error" role="alert" ${originError?'':'hidden'}>${esc(originError)}</p>
   ${state.origin&&!matching?'<p class="field-hint">The previous address stays configured until you save a replacement.</p>':''}
   <div class="buttons address-actions">
    ${button('endpoint','Save address','check',!ready||originDirty?'primary':'small')}
    ${ready?button('clearEndpoint','Clear address','x','danger text small'):''}
   </div>
   ${saved?`<div class="saved-mcp-url"><small>Full MCP URL to paste in your assistant:</small>${copyField('permanentURL','MCP URL',state.origin+'/mcp')}</div>`:''}`

  const canCheck=Boolean(saved&&serverOk)
  const step3State=linkTone==='error'?'is-error':checkedLink?'is-done':ready?'is-active':''
  const step3Status=checkedLink?'Verified':linkTone==='error'?'Check failed':saved?'Ready to verify':'After step 2'
  const step3Tone=checkedLink?'outcome':linkTone==='error'?'denied':ready?'ask':''
  const linkMsg=linkStatus||(checkedLink?'Link verified. You can pair while sharing is paused.':saved?'Run Check link to verify /mcp and OAuth discovery before pairing.':'Save your HTTPS address in Step 2 first.')
  const step3Body=`<p id="check-link-hint">PC Use tests your public <code class="inline">/mcp</code> challenge (HTTP 401) and both OAuth discovery documents (HTTP 200 JSON) without sending credentials.</p>
   <div class="buttons space">
    <button type="button" class="${ready&&!checkedLink?'primary':'small'}" data-act="checkPermanent" aria-describedby="check-link-hint" ${canCheck?'':'disabled data-locked="true"'}>${icon('check')}Check link</button>
   </div>
   <p id="link-status" role="status" class="status-line ${linkTone==='ok'||checkedLink?'on':linkTone==='error'?'problem':''}">${esc(linkMsg)}</p>
   <details class="sub-details" id="details-verify" ${verifyOpen?'open':''}><summary>Manual verification endpoints (optional)</summary>
    <p>From another network without a token, these three paths on your HTTPS origin should return HTTP 401 (with <code class="inline">resource_metadata</code>) and HTTP 200 JSON:</p>
    <pre>GET /mcp  →  401 Unauthorized (WWW-Authenticate: ... resource_metadata)
GET /.well-known/oauth-protected-resource/mcp  →  200 OK (JSON)
GET /.well-known/oauth-authorization-server  →  200 OK (JSON)</pre>
   </details>`

  const canPairPerm=Boolean(saved&&canStart)
  const step4Body=`<p id="perm-pair-hint">Generate a 5-minute single-use pairing code, then add or update your saved <code class="inline">/mcp</code> URL in your assistant.</p>
   <div class="buttons space">
    <button type="button" class="${checkedLink&&canPairPerm?'primary':''}" data-act="setupStart" data-id="pair" aria-describedby="${actionGateHint?'perm-gate-hint':'perm-pair-hint'}" ${canPairPerm?'':'disabled data-locked="true"'}>${icon('link-2')}Get pairing code</button>
    ${!canStart&&firstNoAccess?button('quickRead','Enable Read only','eye','primary small',firstNoAccess.id):''}
   </div>
   ${actionGateHint?`<small class="gate-hint" id="perm-gate-hint">${esc(actionGateHint)}</small>`:!ready?'<small class="gate-hint">Save and verify your public HTTPS address first.</small>':''}
   ${providerSwitcher(false)}
   ${providerGuide(setupProvider,false)}`

  const prereqText='<strong>You manage this connection</strong><small>Keep this PC awake and PC Use open. You manage the tunnel separately. Only use providers you trust and verify the link before sharing.</small>'
  routeContent=`<section class="route-workspace" aria-label="External connection instructions">
   <div class="prereq-note">${icon('shield-check')}<div>${prereqText}</div></div>
   <ol class="step-list">
    ${stepCard({num:1,title:'Choose a provider',status:matching?'Configured':'Required',tone:matching?'outcome':'',stateClass:matching?'is-done':'is-active',body:step1Body})}
    ${stepCard({num:2,title:'Save your public HTTPS address',status:originError?'Fix address':saved?'Saved':'Required',tone:originError?'denied':ready?'outcome':'',stateClass:step2State,body:step2Body})}
    ${stepCard({num:3,title:'Verify the route and OAuth discovery',status:step3Status,tone:step3Tone,stateClass:step3State,body:step3Body})}
    ${stepCard({num:4,title:'Connect and pair in your assistant',status:checkedLink?'Ready to pair':'After verification',tone:'',stateClass:checkedLink&&state.paused?'is-active':'',body:step4Body})}
    ${sharingStep(5)}
   </ol>
   ${aiHelpCard({route:'permanent',stage:'setup',provider:setupProvider,failure:permFailure,key:'permanentBrief'})}
  </section>`
 }

 const localSection=`<details class="panel pad advanced-panel" id="details-local" ${localOpen?'open':''}>
  <summary><span class="summary-title">${icon('key-round')} Local app &amp; advanced options</span><span class="summary-meta"><span class="tag">Loopback only · No tunnel</span><span class="chevron" aria-hidden="true">${icon('chevron-right')}</span></span></summary>
  <div class="advanced-body">
   <p id="local-hint">Use this for MCP clients running directly on this computer (Streamable HTTP). Web assistants cannot reach your loopback address directly. Local keys expire after one hour or when PC Use closes.</p>
   ${state.local?`${copyField('localURL','local URL',state.local+'/mcp')}<small>Authenticate requests with header <code class="inline">Authorization: Bearer &lt;local-key&gt;</code>.</small>`:'<p class="problem">Local server is offline.</p>'}
   <div class="buttons space"><button type="button" data-act="setupStart" data-id="local" aria-describedby="local-hint" ${canStart?'':'disabled data-locked="true"'}>${icon('key-round')}Create local key</button></div>
   <div class="advanced-links"><strong>All provider settings &amp; docs</strong>${shortcuts()}<div class="buttons">${help()}</div></div>
  </div>
 </details>`

 setupSnapshot=setupRenderKey()
 return `<div class="setup-flow">${connectionSection}${routePicker}${routeContent}${localSection}</div>`
}
function settings(){
 const upd=state.update||{current:state.version,available:false}
 const updateMsg=upd.available
  ?`Version v${esc(upd.latest)} is available on GitHub Releases for Linux, Windows, and macOS.`
  :upd.error
   ?`Update check failed: ${esc(upd.error)}`
   :upd.checkedAt
    ?`You are up to date (checked ${stamp(upd.checkedAt)}).`
    :'Check GitHub Releases for newer Linux, Windows, or macOS builds.'
 const updateSection=`<section class="panel pad update-panel" aria-labelledby="update-heading">
  <div class="bar">
   <div>
    <h2 id="update-heading">${icon('globe')} App updates <span class="tag">${upd.current||state.version?'v'+esc(upd.current||state.version):'Unknown'}</span></h2>
    <small>${updateMsg}</small>
   </div>
   <div class="buttons">
    ${upd.available?button('openUpdate','Download v'+upd.latest,'arrow-right','primary small',upd.downloadUrl||upd.releaseUrl):upd.error?button('openUpdate','Open Releases','arrow-right','small',upd.releaseUrl||''):''}
    ${button('checkUpdate','Check for updates','activity','small')}
   </div>
  </div>
 </section>`

 return window.pcPrefs.render(state)+limitsCard()+updateSection
}
const sidebarToggle=$('#sidebar-toggle')
const narrowWindow=window.matchMedia?.('(max-width:760px)')
let folded=false
try{folded=window.localStorage?.getItem('pc-use.sidebar')==='compact'}catch{}
function layoutSidebar(open=false){
 if(!sidebarToggle)return
 const compact=narrowWindow?.matches?!open:folded
 document.body.dataset.rail=compact?'compact':'expanded'
 sidebarToggle.title=compact?'Expand sidebar':'Collapse sidebar'
 sidebarToggle.setAttribute('aria-label',sidebarToggle.title)
 sidebarToggle.setAttribute('aria-expanded',String(!compact))
}
layoutSidebar()
narrowWindow?.addEventListener?.('change',()=>layoutSidebar())
sidebarToggle?.addEventListener('click',()=>{
 if(narrowWindow?.matches)return layoutSidebar(document.body.dataset.rail==='compact')
 folded=!folded
 layoutSidebar()
 try{window.localStorage?.setItem('pc-use.sidebar',document.body.dataset.rail)}catch{}
})
document.addEventListener('click',e=>{
 if(narrowWindow?.matches&&document.body.dataset.rail==='expanded'&&!e.target.closest('#sidebar-toggle'))layoutSidebar()
})
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&narrowWindow?.matches&&document.body.dataset.rail==='expanded'){
  layoutSidebar()
  sidebarToggle.focus()
 }
})
const visited=[],future=[]
let displayed
function chrome(){
 if(displayed!==page){
  if(displayed){
   visited.push(displayed)
   if(visited.length>64)visited.shift()
   future.length=0
  }
  displayed=page
  clearTimeout(timer)
  $('#message').textContent=''
 }
 const direction=(act,label,stack)=>{
  const destination=pages[stack.at(-1)]?.[1]
  const hint=destination?`${label} to ${destination}`:label
  return `<button type="button" title="${esc(hint)}" aria-label="${esc(hint)}" data-act="${act}" ${destination?'':'disabled'}>${icon('arrow-right')}${label}</button>`
 }
 const arrows=`<div class="directions" role="group" aria-label="Page history">${direction('back','Back',visited)}${direction('forward','Forward',future)}</div>`

 const focus=document.activeElement?.closest('aside button, header button')
 const headerFocus=focus?.closest('header')
 const nav=k=>{
  const count=k==='requests'?state.pending.length:0
  return `<button type="button" data-act="nav" title="${pages[k][1]}" data-id="${k}" ${k===page?'aria-current="page"':''}${count?` aria-label="Approvals, ${count} pending"`:''}><span class="nav-icon">${icon(pages[k][0])}</span><span class="nav-name">${pages[k][1]}</span>${count?`<b aria-hidden="true">${count}</b>`:''}</button>`
 }
 const group=(label,ids)=>`<div class="nav-group" role="group" aria-label="${label}"><div class="nav-label" aria-hidden="true">${label}</div>${ids.map(nav).join('')}</div>`
 $('nav').innerHTML=nav('overview')+group('Access',['clients','folders','edit'])+group('Monitoring',['requests','history','tasks','monitor','recovery'])+group('Extensions',['automation','library','servers'])
 $('#server').innerHTML=(state.update?.available?button('openUpdate','Update v'+state.update.latest,'arrow-right','primary small',state.update.downloadUrl||state.update.releaseUrl):'')+nav('setup')+nav('settings')+`<div class="serverState">${icon('server')}<div><strong>Local server</strong><small><i class="dot ${state.local?'on':'bad'}"></i>${state.local?'Online':'Offline'}</small></div></div>`
 $('header').innerHTML=`<div class="page-heading">${arrows}<div><h1 tabindex="-1">${pages[page][1]}</h1><p>${pages[page][2]}</p></div></div>${page==='overview'?(activeInputBadge()?`<div class="sharing">${activeInputBadge()}</div>`:''):`<div class="sharing">${activeInputBadge()}<span class="status ${sharingUnavailable()?'bad':state.paused?'':'on'}"><i class="dot"></i>${sharingName()}</span>${sharingButton()}</div>`}`
 if(focus){
  const target=headerFocus?`header [data-act="${focus.dataset.act}"]`:`aside [data-id="${focus.dataset.id}"]`
  $(target)?.focus({preventScroll:true})
 }
}
function syncOpenConnections(){
 for(const d of document.querySelectorAll('details.connection[data-connection-id]')){
  const cid=d.dataset.connectionId
  if(!cid)continue
  if(d.open||d.hasAttribute('open'))openConnections.add(cid)
  else openConnections.delete(cid)
 }
}
function draw(){
 syncOpenConnections()
 chrome()
 const keepFocus=page==='overview'&&document.activeElement?.matches('.sharing-console [data-act=pause]')
 $('#content').innerHTML=(state.error?`<div class="warn">${esc(state.error)}</div>`:'')+(page==='folders'?broadNotice():'')+({edit:editor,clients,requests,folders,history:activity,monitor,tasks,recovery,automation:automationSection,library:pluginCatalogSection,servers:upstreamsSection,overview:dashboard,setup,settings})[page]()
 clearTimeout(refreshTimer)
 if(page==='monitor'||page==='tasks')refreshMonitor()
 if(keepFocus)$('.sharing-console [data-act=pause]')?.focus({preventScroll:true})
}
function redrawPreservingFocus(){
 const active=document.activeElement
 const inContent=active&&$('#content')?.contains(active)
 let restore=null
 if(inContent){
  if(active.id)restore={id:active.id,start:active.selectionStart,end:active.selectionEnd}
  else if(active.dataset?.act)restore={act:active.dataset.act,dataId:active.dataset.id||''}
  else if(active.tagName==='SUMMARY'&&active.parentElement?.id)restore={summaryOf:active.parentElement.id}
 }
 draw()
 if(restore){
  let target=null
  if(restore.id)target=document.getElementById(restore.id)
  else if(restore.summaryOf)target=document.getElementById(restore.summaryOf)?.querySelector('summary')
  else if(restore.act)target=$('#content')?.querySelector(`[data-act="${restore.act}"]`+(restore.dataId?`[data-id="${restore.dataId}"]`:''))
  if(target){
   target.focus({preventScroll:true})
   if(typeof restore.start==='number'&&typeof target.setSelectionRange==='function'){
    try{target.setSelectionRange(restore.start,restore.end)}catch{}
   }
  }
 }
}
async function sync(full=true){
 const prevOrigin=state?.origin
 const oldPaused=state?.paused
 const prevUpdate=state?.update?JSON.stringify(state.update):''
 const next=await api.invoke('state')
 const initial=!state
 if(!initial&&next.emergencyCount>state.emergencyCount){
  if(modal.open)modal.close()
  notice('Emergency stop. Sharing paused. Pair again to reconnect agents.')
  full=true
 }
 state=next
 const code=modal.querySelector('#tabCode')
 if(code&&(state.paused||state.sharedTabs?.some(t=>t.id===code.dataset.owner)))modal.close()
 if(initial){savedScope();hydrateSetupPreferences();window.pcPrefs?.apply();page=window.pcPrefs?.get('startup')||'overview'}
 else{
  if(!originDirty)originDraft=permanent()&&(state.connectionMethod||'relay')===permMethod?state.origin:''
  if(prevOrigin!==undefined&&prevOrigin!==state.origin){checkedLink=false;linkStatus='';linkTone=''}
  if(!setupRouteChosen)setupRoute=defaultRoute()
 }
 if(draft.id&&!state.clients.some(c=>c.id===draft.id)||!draft.whole&&Object.keys(draft.rules).some(id=>!state.folders.some(w=>w.id===id))){
  reset();modal.close();full=true
 }
 if(draft.inputReview){
  const reviewed=state.clients.find(c=>c.id===draft.id&&!c.inputReview)
  if(reviewed){
   const previousPage=page
   editClient(reviewed)
   page=previousPage
   full=true
  }
 }
 if(!full&&page==='history'){chrome();$('#matches').innerHTML=history(1000,filterText)}
 else if(full||['requests','overview','clients','folders','recovery','library','servers'].includes(page))draw()
 else if(page==='automation'&&oldPaused!==state.paused)draw()
 else if(page==='automation'){
  chrome()
  refreshWorkflowList()
 }else if(page==='setup'){
  chrome()
  const nextKey=setupRenderKey()
  if(nextKey!==setupSnapshot)redrawPreservingFocus()
 }else if(page==='settings'&&JSON.stringify(state.update||null)!==prevUpdate){
  redrawPreservingFocus()
 }else chrome()
 if(modal.open&&pendingSetup?.quick&&$('#progress')&&state.web?.detail)$('#progress').textContent=state.web.detail
 if(modal.open&&$('#quickResult')&&state.web?.phase!=='ready'){modal.close();notice(state.web?.detail||'Web link stopped.')}
}
function connect(id){
 const c=state.clients.find(x=>x.id===id)
 if(!hasAccess(c))return show('Saved without file access','<p>All permissions are off. You can keep this connection disabled, or choose which file operations to allow.</p>','Edit access','edit',id,'Done')
 show('Connect '+c.name,`<p>Access saved. Choose how your assistant will connect.</p>${options(c)}<div id="secret"></div>`)
}
function copyField(key,label,value){
 return `<div class="copyLine"><code id="${key}">${esc(value)}</code>${copyButton(key,label)}</div>`
}
const copyButton=(key,label,cls='small')=>`<button type="button" class="${cls}" command="--copy" commandfor="${key}">${icon('copy')}Copy ${esc(label)}</button><small role="status"></small>`
const copyTimers=new WeakMap()
document.addEventListener('command',async e=>{
 if(e.command!=='--copy')return
 const feedback=e.source.nextElementSibling
 try{await navigator.clipboard.writeText(e.target.textContent);feedback.textContent='Copied'}
 catch{feedback.textContent='Copy failed. Select the text to copy it manually.'}
 clearTimeout(copyTimers.get(feedback))
 copyTimers.set(feedback,setTimeout(()=>feedback.replaceChildren(),2800))
},true)
let pendingSetup,expiry,modalRoute='temporary'
async function prepare(act,id){
 const c=state.clients.find(c=>c.id===id)
 if(!c||!hasAccess(c))throw Error('Choose a connection with saved permissions first.')
 const local=act==='local',quick=act==='web',route=quick?'temporary':'permanent'
 const routeTitle=local?'Local setup':quick?'Temporary connection':'External connection'
 modalRoute=route
 show(routeTitle,`<p id="progress" role="status">${local?'Creating a local key…':quick?'Starting temporary Cloudflare tunnel and verifying OAuth…':'Checking the external MCP address and OAuth discovery…'}</p>`)
 if(quick)modal.querySelector('[data-act=close]').textContent='Cancel'
 const task=pendingSetup={quick,element:$('#progress')}
 try{
  const result=await api.invoke(act,id)
  if(!modal.open||task.element!==$('#progress'))return
  if(!local&&!quick){checkedLink=true;linkTone='ok';linkStatus='Link verified. You can pair while sharing is paused.'}
  await sync(false)
  if(!modal.open||task.element!==$('#progress'))return
  if(quick&&state.web.phase!=='ready')throw Error('Web link stopped. Start again.')
  const address=quick?result.address:(local?state.local:state.origin)+'/mcp'
  const until=Date.now()+(local?3600000:300000)
  const label=local?'key':'code'
  const profileNote=`<div class="summary" id="permission-profile"><strong>Permission profile: ${esc(c.name)}</strong><small>Assistants paired with this profile share its saved permissions.</small></div>`
  const modalBody=local
   ?`<div>
    ${profileNote}
    <p class="on">${icon('check-check')} Local key ready</p>
    <h3 class="space">1. Use Streamable HTTP on this PC</h3>
    ${copyField('address','URL',address)}
    <h3>2. Use this key as the bearer token</h3>
    <div id="secret">${copyField('credential',label,result)}</div>
    <small>Keep the key private. Expires at ${new Date(until).toLocaleTimeString()}.</small>
    <div class="bar space"><strong>${state.paused?'Sharing paused':'Sharing enabled'}</strong>${state.paused?button('resume','Resume sharing','play','primary'):''}</div>
    ${state.paused?'<small>Resume after connecting to allow file requests for all saved connections.</small>':''}
    <div class="buttons">${button(act,`New ${label}`,'key-round','small',id)}</div>
   </div>`
   :`<div ${quick?'id="quickResult"':''}>
    ${profileNote}
    <p class="on">${icon('check-check')} Link verified. Sign-in is next.</p>
    <h3 class="space">1. Copy this MCP URL and open your assistant</h3>
    ${copyField('address','URL',address)}
    ${providerSwitcher(true)}
    <div id="modal-provider-guide">${providerGuide(setupProvider,true)}</div>
    <h3 class="space">2. Enter this code on the PC Use pairing page</h3>
    <div id="secret">${copyField('credential',label,quick?result.secret:result)}</div>
    <small>Single use. Check the hostname and callback before entering the code. Do not paste it into chat. Expires at ${new Date(until).toLocaleTimeString()}.</small>
    <p>${quick?'Keep PC Use open. Update the URL in your assistant after restarting the tunnel.':'Keep PC Use and your tunnel or relay running. If the public URL changes, update it here and reconnect your assistant.'}</p>
    <div class="bar space"><strong>${state.paused?'3. Sharing paused':'3. Sharing enabled'}</strong>${state.paused?button('resume','Resume sharing','play','primary'):''}</div>
    ${state.paused?'<small>Resume after pairing to allow file requests for all saved connections.</small>':''}
    <div class="buttons">${button(act,`New ${label}`,'key-round','small',id)}${quick?button('webStop','Stop connection','x','small'):''}</div>
    ${aiHelpCard({route,stage:'pair',provider:setupProvider,key:'pairingBrief',compact:true})}
   </div>`
   show(routeTitle,modalBody)
  clearTimeout(expiry)
  const secret=$('#secret')
  expiry=setTimeout(()=>secret.replaceChildren('Expired. Generate a new '+label+'.'),until-Date.now())
 }catch(err){
  if(task.element!==$('#progress')||!modal.open)return
  if(!local&&!quick){checkedLink=false;linkTone='error';linkStatus=cleanError(err)}
  const failure=!state.local||state.error?'offline':quick?'temp-failed':'pair-failed'
  const failHelp=local?'':aiHelpCard({route,stage:'troubleshoot',provider:setupProvider,failure,key:'failureBrief',compact:true})
  show('Could not connect',`<p role="alert">${esc(cleanError(err))}</p>
   <div class="buttons">${button(act,'Try again','','primary',id)}${!local?button('setupRouteNav','Open Server setup','settings-2','',route):''}${!local?button('local','Create local key','key-round','',id):''}</div>
   ${failHelp}`)
 }finally{if(task===pendingSetup)pendingSetup=null}
}


document.addEventListener('input',e=>{
 if(e.target.id==='relayBundle'){
  const output=$('#relayTarget')
  try{output.textContent=parseRelayBundle(e.target.value).origin}
  catch{output.textContent='Waiting for a valid relay bundle'}
 }
 if(e.target.id==='skillFilter'){
  skillFilter=e.target.value
  $('#skillRows').innerHTML=skillRows()
 }
 if(e.target.id==='registryFilter'&&registryState){
  registryState.filter=e.target.value
  updateRegistryView()
 }
 if(e.target.id==='name')draft.name=e.target.value
 if(e.target.id==='sandbox-image'&&draft.sandbox&&draft.sandbox.mode!=='native'){
  draft.sandbox.image=e.target.value
 }
 if(['sandbox-cpus','sandbox-memory','sandbox-pids','sandbox-storage'].includes(e.target.id)&&draft.sandbox&&draft.sandbox.mode!=='native'){
  const field=({['sandbox-cpus']:'cpus',['sandbox-memory']:'memoryMB',['sandbox-pids']:'pids',['sandbox-storage']:'storageMB'})[e.target.id]
  if(!draft.sandbox.limits)draft.sandbox.limits={}
  draft.sandbox.limits[field]=e.target.value===''?'':Number(e.target.value)
 }
 if(e.target.id==='origin'){
  const wasDirty=originDirty
  originDraft=e.target.value
  originDirty=originDraft.trim()!==(permanent()?state.origin:'')
  if(wasDirty!==originDirty&&permanent()){
   checkedLink=false;linkStatus='';linkTone='';originError=''
   redrawPreservingFocus()
   return
  }
  if(originError||e.target.getAttribute('aria-invalid')==='true'){
   originError=''
   e.target.setAttribute('aria-invalid','false')
   e.target.setAttribute('aria-describedby','origin-hint')
   const errEl=$('#origin-error')
   if(errEl){errEl.textContent='';errEl.hidden=true}
  }
 }
})
document.addEventListener('change',e=>{
 if(e.target.id==='registryTransport'&&registryState){
  registryState.transport=e.target.value||'all'
  updateRegistryView()
 }
 if(e.target.id==='setup-client'){
  setupClient=e.target.value
  store.set('setupClient',setupClient)
  redrawPreservingFocus()
 }
 if(e.target.type==='radio'){
  rule[e.target.name]=e.target.value
  $('#counts').innerHTML=counts()
 }
 if(e.target.matches('input[data-input-app-id]')){
  const appId=e.target.dataset.inputAppId
  const appName=e.target.dataset.inputAppName||appId
  if(!Array.isArray(draft.inputApps))draft.inputApps=[]
  if(e.target.checked){
   if(!draft.inputApps.some(a=>a.id===appId))draft.inputApps.push({id:appId,name:appName})
  }else{
   draft.inputApps=draft.inputApps.filter(a=>a.id!==appId)
  }
  draw()
  $(`input[data-input-app-id="${typeof CSS!=='undefined'&&CSS.escape?CSS.escape(appId):appId.replaceAll('"','\\"')}"]`)?.focus({preventScroll:true})
 }
 if(e.target.matches('input[data-upstream-id]')){
  const id=e.target.dataset.upstreamId,clientId=e.target.dataset.clientId
  const escAttr=v=>typeof CSS!=='undefined'&&CSS.escape?CSS.escape(v):String(v).replaceAll('"','\\"')
  const tools=[...document.querySelectorAll(`input[data-upstream-id="${escAttr(id)}"][data-client-id="${escAttr(clientId)}"]`)].filter(el=>el.checked!==undefined?el.checked:el.hasAttribute('checked')).map(el=>el.dataset.toolName)
  api.invoke('upstreamGrant',{id,clientId,tools}).then(()=>sync()).catch(err=>notice(cleanError(err)))
 }
 if((e.target.id==='confirm'||e.target.id==='confirmInputRestore'||e.target.id==='confirmGlobalInput'||e.target.id==='confirmCheckpointRestore')&&e.target.checked){
  e.target.removeAttribute('aria-invalid')
  modal.querySelector('.problem').textContent=''
 }
})
document.addEventListener('toggle',e=>{
 const el=e.target
 if(el.id==='details-local'){localOpen=el.open;store.set('localOpen',el.open?'1':'')}
 if(el.id==='details-verify'){verifyOpen=el.open;store.set('verifyOpen',el.open?'1':'')}
 if(el.id==='details-temporaryBrief'||el.id==='details-permanentBrief')aiPreviewOpen=el.open
 if(el.id==='capabilities-report')capabilitiesOpen=el.open
 if(el.id==='plugin-catalog')pluginCatalogOpen=el.open
 if(el.id==='upstream-servers')upstreamsOpen=el.open
},true)
document.addEventListener('click',async e=>{
 const btn=e.target.closest('button[data-act]')
 if(!btn||btn.disabled)return
 const {act,id}=btn.dataset
 const invoke=(cmd,p=id)=>api.invoke(cmd,p)
 if((act==='new'||act==='edit'&&id!==draft.id)&&draftChanged())
  return show('Discard unsaved changes?','<p>These edits won’t be saved. Choose Keep editing to return to your draft.</p>','Discard changes','discard',act==='edit'?id:'','Keep editing')
 try{
 btn.disabled=true;btn.dataset.busy='true'
 switch(act){
 case 'trust':return trustDialog(state.clients.find(c=>c.id===id))
 case 'plugins':{
  const c=state.clients.find(v=>v.id===id)
  if(!c)throw Error('Connection no longer exists.')
  const catalog=Array.isArray(state.pluginCatalog)?state.pluginCatalog:[]
  const granted=new Set(Array.isArray(state.pluginGrants?.[c.id])?state.pluginGrants[c.id]:[])
  const note=state.paused
   ?'<div class="warn">Sharing is paused. Resume sharing before applying plugin grants. Session grants clear automatically when sharing pauses or permissions change.</div>'
   :`<p>Session-only grants for ${esc(c.name)}. Plugins are never enabled automatically and clear when sharing pauses or permissions change.</p>`
  const body=catalog.length
   ?catalog.map(entry=>{
    const m=entry?.manifest||{}
    return `<div class="summary"><label class="check"><input type="checkbox" data-plugin-id="${esc(m.id)}" data-plugin-digest="${esc(entry.digest)}" ${granted.has(m.id)?'checked':''} ${state.paused?'disabled':''}><span><strong>${esc(m.name||m.id)}</strong>${m.version?` v${esc(m.version)}`:''} · ${entry.builtin?'Built-in':'Custom'}</span></label>${m.description?`<small>${esc(m.description)}</small>`:''}${pluginToolsHtml(m.tools)}</div>`
   }).join('')
   :'<p>No plugins in the catalog yet.</p>'
  return show('Plugins for '+c.name,note+body,!state.paused&&catalog.length?'Apply plugins':'','pluginGrant',c.id)}
 case 'pluginGrant':{
  if(state.paused)throw Error('Resume sharing before applying plugin grants.')
  const plugins=[...modal.querySelectorAll('input[data-plugin-id]')].filter(el=>el.checked).map(el=>({id:el.dataset.pluginId,digest:el.dataset.pluginDigest}))
  await invoke('pluginGrant',{id,plugins})
  modal.close();await sync();notice('Plugin grants updated for this session.');return}
 case 'skills':{
  const client=state.clients.find(c=>c.id===id)
  if(!client)throw Error('Connection no longer exists.')
  const granted=new Set(state.skillGrants?.[id]||[])
  const rows=(state.skillCatalog||[]).map(r=>`<div class="summary"><label class="check"><input type="checkbox" data-skill-name="${esc(r.name)}" data-digest="${esc(r.digest)}" ${granted.has(r.name)?'checked':''} ${state.paused?'disabled':''}><strong>${esc(r.name)}</strong></label><p>${esc(r.description)}</p>${skillWarnings(r)}</div>`).join('')
  return show('Skills for '+client.name,`<p>All sessions using this connection can read the selected descriptions and full instructions. No extra tool access is granted. Pausing sharing, changing permissions or restarting clears the selection.</p>
   ${state.paused?'<div class="warn">Resume sharing to select skills.</div>':''}${rows||'<p>Review and save a SKILL.md file in Plugin catalog first.</p>'}`,rows&&!state.paused?'Apply skills':'','skillGrant',id)}
 case 'skillGrant':{
  if(state.paused)throw Error('Resume sharing to select skills.')
  const skills=[...modal.querySelectorAll('[data-skill-name]')].filter(el=>el.checked).map(el=>({name:el.dataset.skillName,digest:el.dataset.digest}))
  await invoke('skillGrant',{id,skills})
  modal.close();await sync();notice('Skill access updated. Refresh the assistant’s tool list.');return}
 case 'skillInstall':
  await invoke('skillInstall')
  skillFilter=''
  modal.close();await sync();notice('Saved privately. Choose Skills on a connection to share.');return
 case 'skillView':{
  const r=await invoke('skillView')
  return show(r.name,`<p>${esc(r.description)}</p>${skillWarnings(r)}<pre>${esc(r.instructions)}</pre>`,'Remove…','skillRemoveConfirm',r.digest,'Close')}
 case 'skillRemoveConfirm':{
  const row=state.skillCatalog.find(r=>r.digest===id)
  if(!row)throw Error('Skill changed. Reopen the library.')
  return show('Remove '+row.name+'?', '<p>This removes the saved copy and ends access for all connections. The original file stays in place. Agents may retain text they already received.</p>','Remove skill','skillRemove',id)}
 case 'skillRemove':{
  const row=state.skillCatalog.find(r=>r.digest===id)
  if(!row)throw Error('Skill changed. Reopen the library.')
  await invoke('skillRemove',{name:row.name,digest:id})
  modal.close();await sync();notice('Skill removed.');return}
 case 'skillCheck':{
  const r=await api.invoke('skillCheck')
  if(!r)return
  const warnings=r.warnings.map(w=>`<li>${esc(w)}</li>`).join('')
  const details=[['Environment',r.compatibility],['Requested tools',r.tools]].filter(([,v])=>v)
   .map(([label,v])=>`<p><strong>${label}</strong> · <bdi>${esc(v)}</bdi></p>`).join('')
  return show('Agent skill review',`<div class="warn">Offline check of one file. Warnings can miss risks. PC Use never runs these instructions, reads linked files or grants access during review.</div>
   <div class="summary"><div class="rule-title"><strong><bdi>${esc(r.name)}</bdi></strong><span class="tag">${esc(r.status)}</span></div>
   <p><bdi>${esc(r.description)}</bdi></p>${details}</div>
   ${warnings?`<ul class="plugin-tools">${warnings}</ul>`:''}
   <p>${r.token?'Saving stores the name, description, warnings and displayed instructions in local settings as plain text. Check for secrets before saving. Sharing is off by default.':'Instructions exceed the 64 KiB import limit. Preview only.'}</p>
   <details class="summary"><summary>Preview untrusted instructions${r.truncated?' (truncated)':''}</summary><pre>${esc(r.preview)}</pre></details>`,r.token?'Save to library':'','skillInstall',r.token)}
 case 'pluginPick':{
  const manifest=await invoke('pluginPick')
  if(!manifest)return
  pendingPluginInstall=manifest
  return show('Review plugin manifest',`<div class="warn">Review every tool and underlying operation before installing. Installed plugins stay disabled until you explicitly grant them to a connection while sharing is on.</div><pre id="pluginManifestPreview">${esc(JSON.stringify(manifest,null,2))}</pre>`,'Install plugin','pluginInstall')}
 case 'pluginInstall':{
  if(!pendingPluginInstall)throw Error('No plugin manifest pending review.')
  const manifest=pendingPluginInstall
  pendingPluginInstall=null
  await invoke('pluginInstall',manifest)
  modal.close();await sync();notice('Plugin installed.');return}
 case 'pluginRemoveConfirm':{
  const entry=(state.pluginCatalog||[]).find(p=>p?.manifest?.id===id)
  if(!entry||entry.builtin)throw Error('Only custom plugins can be removed.')
  return show('Remove custom plugin?',`<p>Remove <strong>${esc(entry.manifest.name||entry.manifest.id)}</strong> from the plugin catalog? Active grants for this plugin will end.</p>`,'Remove plugin','pluginRemove',entry.manifest.id)}
 case 'pluginRemove':{
  await invoke('pluginRemove',id)
  modal.close();await sync();notice('Custom plugin removed.');return}
 case 'registryOpen':openRegistryModal();return
 case 'registryRefresh':{
  if(!registryState||registryState.loading)return
  const q=String($('#registrySearch')?.value||'').trim()
  if(q.length>0&&q.length<3)throw Error('Enter at least 3 characters or leave empty to browse.')
  void fetchRegistry('refresh',q)
  return}
 case 'registryMore':{
  if(!registryState||registryState.loading)return
  void fetchRegistry('more',registryState.search)
  return}
 case 'integrationCheck':{
  const report=await api.invoke('integrationCheck')
  if(!report)return
  const entries=Array.isArray(report.entries)?report.entries:[]
  const rows=entries.length
   ?entries.map(item=>{
    const reasons=Array.isArray(item?.reasons)&&item.reasons.length
     ?`<ul class="plugin-tools">${item.reasons.map(r=>`<li>${esc(r)}</li>`).join('')}</ul>`
     :''
    return `<div class="summary"><div class="rule-title"><strong>#${esc(item?.index)} · ${esc(item?.kind)}</strong><span class="tag">${esc(item?.status)}</span></div>${reasons}</div>`
   }).join('')
   :'<p>No entries reported.</p>'
  return show('Compatibility report',`<div class="warn">Offline format check only — no trust verification, execution, installation, or permission grant is performed. Supports local JSON for MCP configs, MCP tool lists, and PC Use plugins.</div><div class="summary"><strong>Format:</strong> ${esc(report.format)} · <strong>Status:</strong> <span class="tag">${esc(report.status)}</span></div>${rows}`)}
 case 'upstreamModal':return show('Connect MCP server',`<div class="warn"><strong>Local code execution &amp; HTTPS trust</strong><p>A <code>stdio</code> server executes local code at the specified absolute path with your OS account’s privileges. An <code>https</code> server receives tool calls and any bearer token over HTTPS — connect only to servers you trust. Credentials are session-only and cleared on close; pausing sharing clears all servers. Every tool call asks for approval.</p></div><label class="field space" for="upstreamConfig">Session-only JSON config<textarea id="upstreamConfig" rows="6" autocomplete="off" spellcheck="false" placeholder='{"id":"example","type":"https","url":"https://mcp.example.com"}'></textarea></label>`,'Connect server','upstreamConnect')
 case 'upstreamConnect':{
  const field=$('#upstreamConfig')
  const cfg=parseUpstreamConfig(field?.value)
  await invoke('upstreamConnect',cfg)
  if(field)field.value=''
  modal.close();await sync();notice('MCP server connected for this session.');return}
 case 'upstreamRemove':{
  await invoke('upstreamRemove',id)
  await sync();notice('MCP server removed.');return}
 case 'relayModal':return show('Connect self-hosted relay',`<div class="warn"><strong>Relay trust warning</strong><p>This relay sees all traffic, including secrets, file contents, and requests. Connecting pauses sharing and invalidates existing local and permanent sign-ins. Pausing again disconnects this relay. The relay token is held only in memory and is never saved, logged, or displayed.</p></div><label class="field space" for="relayBundle">Private JSON bundle<input id="relayBundle" type="password" autocomplete="off" spellcheck="false" placeholder="Paste the private relay JSON"></label><p>Check the destination before connecting.</p><bdi id="relayTarget">Waiting for a valid relay bundle</bdi>`,'Connect relay','relayConnect')
 case 'relayConnect':{
  const field=$('#relayBundle')
  const {origin,token}=parseRelayBundle(field?.value)
  await invoke('relayConnect',{origin,token})
  if(field)field.value=''
  checkedLink=false;linkStatus='';linkTone='';originError='';originDirty=false;addressDrafts.delete('relay')
  modal.close()
  await sync()
  originDraft=permanent()?state.origin:''
  draw()
  notice('Self-hosted relay connecting. Run Check link once online before pairing.')
  return}
 case 'relayStop':{
  await invoke('relayStop')
  await sync()
  draw()
  notice('Self-hosted relay disconnected.')
  return}
 case 'startTrust':{
  const tools=[...modal.querySelectorAll('input[data-folder]:checked')].map(el=>[el.dataset.folder,el.value])
  if(!tools.length)throw Error('Choose at least one tool.')
  await invoke('startTrust',{id,tools,minutes:Number($('#trustDuration').value)})
  modal.close();await sync();notice(state.paused?'Trust set. Sharing is still paused.':'Trusted session started.');return}
 case 'endTrust':await invoke('endTrust');await sync();notice('Session ended. Saved permissions apply.');return
 case 'keepInputOff':await invoke('reviewInput',{id,restore:false});await sync();notice('Desktop input kept off.');return
 case 'restoreInput':{
  const target=state.clients.find(c=>c.id===id)
  if(!target)throw Error('Connection no longer exists.')
  if(Object.values(target.rules).some(r=>r.input==='allow')){
   return show('Restore desktop input for '+target.name,`<div class="warn"><div><strong>System-wide automatic input</strong><p>Restoring previous rules re-enables OS mouse and keyboard control without per-action prompts whenever sharing is on. External native apps cannot be targeted individually; use Browser automation for isolated PC Use browser windows.</p></div></div><label class="check"><input type="checkbox" id="confirmInputRestore">I understand and want to restore system-wide automatic desktop input for ${esc(target.name)}.</label>`,'Restore previous rules','confirmRestoreInput',target.id)
  }
  await invoke('reviewInput',{id,restore:true});await sync();notice('Previous desktop input rules restored.');return}
 case 'confirmRestoreInput':{
  if(!$('#confirmInputRestore')?.checked){
   $('#confirmInputRestore')?.setAttribute('aria-invalid','true')
   $('#confirmInputRestore')?.focus()
   throw Error('Confirm system-wide automatic desktop input to continue.')
  }
  await invoke('reviewInput',{id,restore:true});modal.close();await sync();notice('Previous desktop input rules restored.');return}
 case 'duration':return show('Limit access time','<p>At expiry, PC Use stops active sessions and turns off every permission for this connection.</p><label class="field">Duration<select id="duration"><option value="15">15 minutes</option><option value="60">1 hour</option><option value="480">8 hours</option><option value="0">No time limit</option></select></label>','Apply','setDuration',id)
 case 'setDuration':await invoke('limitAccess',{id,minutes:Number($('#duration').value)});modal.close();await sync();return
 case 'confirmFlowRemoval':{
  const job=state.workflows.find(j=>j.key===id)
  if(job)return show('Remove automation?',`<p>Stop ${esc(job.plan.name)} and remove its saved plan and run history?</p>`,'Remove','workflowCancel',id)
  return
 }
 case 'reviewWorkflow':{
  const job=state.workflows.find(j=>j.key===id)
  const client=state.clients.find(c=>c.id===job.id)
  const hook=job.plan.trigger.kind==='webhook'&&job.state==='waiting'
  const paused=job.state==='paused'
  return show(job.plan.name,`<p>${esc(client.name)} · ${esc(trustFolder(client,job.workspace))}</p>${workflowOverview(job.plan)}<p class="warn">${workflowWarning}</p><small>Workflow ID · ${esc(job.key)}</small><pre>${esc(JSON.stringify(job.plan,null,2))}</pre><h3>Run history</h3><pre>${esc(JSON.stringify(job.history,null,2))}</pre>`,paused?'Authorize and resume':hook?'Generate new webhook secret':'',paused?'workflowResume':'workflowHook',id)
 }
 case 'workflowResume':case 'workflowCancel':
  await invoke(act);modal.close();await sync();return
 case 'workflowHook':{
  const {secret}=await invoke(act)
  return show('Webhook credentials',`<p>Sign empty POST requests with this secret. Generating a new secret invalidates the old one. Never share this secret in chat.</p>${copyField('hookUrl','URL',(state.origin||state.local)+'/workflow-hook/'+id)}${copyField('hookSecret','secret',secret)}`)
 }
 case 'stopSchedule':{
  const [client,key]=id.split(':')
  await invoke('stopSchedule',{id:client,key});draw();return
 }
 case 'exportAudit':if(await api.invoke('exportAudit'))notice('Activity report saved.');return
 case 'undoText':return show('Undo this edit?','<p>This restores the previous text only if the current file still matches the edit.</p>','Restore text','restoreText',id)
 case 'restoreText':await invoke('restore');modal.close();await sync();return
 case 'checkpointCapture':{
  const folderId=$('#checkpoint-folder')?.value
  if(!folderId)throw Error('Choose a folder first.')
  await invoke('checkpointCapture',folderId)
  await sync()
  notice('Checkpoint captured.')
  return}
 case 'checkpointReview':{
  const changed=await invoke('checkpointReview',id)
  const list=Array.isArray(changed)?changed:[]
  pendingCheckpointReview={key:id,changed:list}
  const body=list.length
   ?`<p>Select one changed file to review and confirm restore.</p><div class="stack">${list.map((item,idx)=>`<div class="row"><div><bdi>${esc(item.path)}</bdi></div>${button('checkpointConfirm','Restore file','history','small',String(idx))}</div>`).join('')}</div>`
   :'<p>No text files have changed since this checkpoint.</p>'
  return show('Review checkpoint changes',body)}
 case 'checkpointConfirm':{
  const item=pendingCheckpointReview?.changed?.[Number(id)]
  if(!item)throw Error('Checkpoint review is no longer active.')
  return show('Confirm file restore',`<p>Replace <bdi>${esc(item.path)}</bdi> with the checkpoint contents? Restore succeeds only if the file still matches the reviewed version.</p><label class="check"><input type="checkbox" id="confirmCheckpointRestore">I reviewed <bdi>${esc(item.path)}</bdi> and want to restore it.</label>`,'Restore file','checkpointRestore',id)}
 case 'checkpointRestore':{
  if(!$('#confirmCheckpointRestore')?.checked){
   $('#confirmCheckpointRestore')?.setAttribute('aria-invalid','true')
   $('#confirmCheckpointRestore')?.focus()
   throw Error('Confirm restoring this file to continue.')
  }
  const key=pendingCheckpointReview?.key
  const item=pendingCheckpointReview?.changed?.[Number(id)]
  if(!key||!item)throw Error('Checkpoint review is no longer active.')
  await invoke('checkpointRestore',{key,path:item.path,version:item.version})
  pendingCheckpointReview=null
  modal.close()
  await sync()
  notice('File restored from checkpoint.')
  return}
 case 'checkpointForget':{
  await invoke('checkpointForget',id)
  await sync()
  notice('Checkpoint forgotten.')
  return}
 case 'viewSession':selectedSession=id;draw();return
 case 'stopSession':await invoke('stopSession');draw();return
 case 'refreshCapabilities':{
  const updated=await invoke('refreshCapabilities')
  if(Array.isArray(updated))state.capabilities=updated
  else await sync(false)
  capabilitiesOpen=true
  redrawPreservingFocus()
  notice('Feature compatibility updated.')
  return}
 case 'close':{
  const keepEditing=modal.querySelector('[data-act=discard]')
  const upField=$('#upstreamConfig')
  if(upField)upField.value=''
  const rf=$('#relayBundle')
  if(rf)rf.value=''
  registryToken++;registryState=null
  modal.close()
  if(!keepEditing)return
  page='edit';draw();$('#name').focus();return}
 case 'back':case 'forward':{
  const [from,to]=act==='back'?[visited,future]:[future,visited]
  if(!from.length)return
  to.push(page)
  displayed=page=from.pop()
  await sync()
  $('main').scrollTop=0
  $('header h1').focus({preventScroll:true})
  return}
 case 'nav':{
  const fromSidebar=btn.closest('aside')
  page=id
  if(id==='edit'&&!draft.id&&state.clients.length&&!draftChanged())savedScope()
  await sync()
  $('main').scrollTop=0
  if(!fromSidebar)$('header h1').focus({preventScroll:true})
  return}
 case 'new':openEditor();break
 case 'edit':modal.close();if(id===draft.id&&draftChanged())page='edit';else openEditor(id);break
 case 'discard':modal.close();openEditor(id);break
 case 'pick':{
 const w=await invoke('pick')
 if(!w)return
 if(page==='edit')selectFolder(w.id)
 await sync();return}
 case 'existing':return show('Choose a workspace',`<div class="stack">${state.folders.filter(w=>!draft.rules[w.id]).map(w=>button('folder',w.name+' · '+w.root,'folder','',w.id)).join('')}</div>`)
 case 'folder':modal.close();if(!draft.rules[id])rule=emptyRule();selectFolder(id);break
 case 'detach':delete draft.rules[current];current=null;rule=emptyRule();if(Object.keys(draft.rules).length)selectFolder(Object.keys(draft.rules)[0]);break
 case 'whole':case 'limited':{
 if(draft.whole===(act==='whole'))return
 if(act==='limited'&&state.clients.some(c=>c.id===draft.id&&c.whole)){
  const editing=draft
  await invoke('restrict',editing.id)
  if(draft!==editing)return
  const savedName=state.clients.find(c=>c.id===editing.id)?.name||editing.name
  draft.volumes=[]
  draft.whole=false;current=null;rule=emptyRule();draft.rules={}
  draftBase=draftSnapshot(savedName)
  await sync()
  notice('Whole-computer access removed. Choose folders, review and save.')
  $('[data-act=limited]')?.focus({preventScroll:true})
  return
 }
 draft.whole=act==='whole';current=null;rule=emptyRule();draft.rules=draft.whole?{all:rule}:{};break}
 case 'showInputScope':{
  const section=$('#input-scope-section')
  section.scrollIntoView({block:'center'})
  section.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  btn.disabled=false;delete btn.dataset.busy;return}
 case 'inputScopeGlobal':draft.inputApps=null;break
 case 'inputScopeApps':if(!Array.isArray(draft.inputApps))draft.inputApps=[];break
 case 'sandboxMode':{
  if(id==='native'){draft.sandbox={mode:'native'};break}
  if(!['restricted','disposable','development'].includes(id))break
  const prev=draft.sandbox||{}
  const prevBackend=prev.backend==='podman'?'podman':prev.backend==='bubblewrap'&&id!=='development'?'bubblewrap':'docker'
  if(prevBackend==='bubblewrap'){
   draft.sandbox={mode:id,backend:'bubblewrap',limits:{storageMB:clampSandboxInt(prev.limits?.storageMB,'storageMB')}}
  }else{
   draft.sandbox={
    mode:id,
    backend:prevBackend,
    image:typeof prev.image==='string'&&prev.image.trim()?prev.image:DEFAULT_SANDBOX_IMAGE,
    limits:{
     cpus:clampSandboxInt(prev.limits?.cpus,'cpus'),
     memoryMB:clampSandboxInt(prev.limits?.memoryMB,'memoryMB'),
     pids:clampSandboxInt(prev.limits?.pids,'pids'),
     storageMB:clampSandboxInt(prev.limits?.storageMB,'storageMB')
    }
   }
  }
  break}
 case 'sandboxBackend':{
  if(!draft.sandbox||draft.sandbox.mode==='native')break
  const mode=draft.sandbox.mode
  if(id==='bubblewrap'){
   if(mode==='development')throw Error('Bubblewrap supports Linux offline modes only.')
   draft.sandbox={mode,backend:'bubblewrap',limits:{storageMB:clampSandboxInt(draft.sandbox.limits?.storageMB,'storageMB')}}
  }else if(id==='docker'||id==='podman'){
   draft.sandbox={
    mode,
    backend:id,
    image:typeof draft.sandbox.image==='string'&&draft.sandbox.image.trim()?draft.sandbox.image:DEFAULT_SANDBOX_IMAGE,
    limits:{
     cpus:clampSandboxInt(draft.sandbox.limits?.cpus,'cpus'),
     memoryMB:clampSandboxInt(draft.sandbox.limits?.memoryMB,'memoryMB'),
     pids:clampSandboxInt(draft.sandbox.limits?.pids,'pids'),
     storageMB:clampSandboxInt(draft.sandbox.limits?.storageMB,'storageMB')
    }
   }
  }
  break}
 case 'discoverInputApps':{
  const res=await invoke('listInputApps')
  inputAppsLoaded=true
  discoveredApps=Array.isArray(res?.apps)?res.apps.filter(a=>a&&a.id):[]
  discoveredInstalled=Array.isArray(res?.installed)?res.installed.filter(Boolean):[]
  inputAppsError=res?.error?String(res.error):''
  redrawPreservingFocus()
  return}
 case 'browseronly':{
  const ids=Object.keys(draft.rules)
  if(ids.length){
   for(const fid of ids)draft.rules[fid]=Object.assign(emptyRule(),presets.browseronly)
   rule=draft.whole?draft.rules.all:(draft.rules[current]||Object.assign(emptyRule(),presets.browseronly))
  }else Object.assign(rule,emptyRule(),presets.browseronly)
  notice('Browser only applied to draft across all folders. Review and save to apply.')
  break}
 case 'readonly':case 'readwrite':case 'full':case 'reset':Object.assign(rule,emptyRule(),presets[act]||{});break
 case 'quickRead':{
  const target=state.clients.find(c=>c.id===id)
  if(!target)throw Error('Connection no longer exists.')
  if(!canQuickRead(target))throw Error('Review the connection in Edit access first.')
  const next=structuredClone(target)
  const folderIds=Object.keys(next.rules)
  if(!folderIds.length)throw Error('Add a folder in Edit access first.')
  for(const fid of folderIds)next.rules[fid]=Object.assign(emptyRule(),presets.readonly)
  const saved=await invoke('save',{...next,confirmed:next.whole})
  if(saved?.id){setupClient=saved.id;store.set('setupClient',setupClient)}
  await sync()
  notice('Read-only access enabled for '+target.name+'. You can get a pairing code now.')
  return}
 case 'review':
 if(!draft.name.trim()){$('#name').focus();throw Error('Enter a connection name.')}
 if(!Object.keys(draft.rules).length){$('[data-act=pick]').focus();throw Error('Add a folder or choose Whole computer.')}
 validateSandbox(draft.sandbox)
 const broadenWarning=broadeningInputScope(draft)
  ?`<div class="warn"><div><strong>Broadening desktop input scope</strong><p>This changes desktop input from selected running apps to system-wide control across all apps.</p></div></div><label class="check"><input type="checkbox" id="confirmGlobalInput">I understand and want to broaden desktop input to system-wide control for ${esc(draft.name)}.</label>`
  :''
 return show('Review access for '+draft.name,summary(draft)+sandboxWarning(draft)+automaticReview(draft)+broadenWarning+(hasAccess(draft)?'<p>Authorized names, search results and file contents can be sent to the assistant. Pausing cannot recall data already sent.</p>':`<div class="warn"><div><strong>All permissions are off.</strong> Saving this way keeps the connection without file access.</div>${button('commitReadonly','Enable Read only & save','eye','primary small')}</div>`)+(draft.whole?`<div class="warn">Includes personal files on the listed volumes. System restrictions apply. App data, known key folders and special files are blocked. Other private files may still be exposed. Editing scripts can affect other programs.</div><label class="check"><input type="checkbox" id="confirm">I understand and want to grant whole-computer access to ${esc(draft.name)}.</label>`:''),'Save connection','commit')
 case 'commitReadonly':{
  const sandbox=validateSandbox(draft.sandbox)
  for(const fid of Object.keys(draft.rules))draft.rules[fid]=Object.assign(emptyRule(),presets.readonly)
  if(draft.whole&&!$('#confirm').checked){
   $('#confirm').setAttribute('aria-invalid','true')
   $('#confirm').focus()
   throw Error('Confirm whole-computer access to continue.')
  }
  const confirmGlobalInput=broadeningInputScope(draft)?$('#confirmGlobalInput')?.checked===true:false
  if(broadeningInputScope(draft)&&!confirmGlobalInput){
   $('#confirmGlobalInput').setAttribute('aria-invalid','true')
   $('#confirmGlobalInput').focus()
   throw Error('Confirm broadening desktop input to system-wide control to continue.')
  }
  const saved=await invoke('save',{...draft,sandbox,confirmed:draft.whole,...(confirmGlobalInput?{confirmGlobalInput:true}:{})})
  modal.close();reset();page='clients';await sync();if(saved?.id)connect(saved.id);return}
 case 'commit':{
 const sandbox=validateSandbox(draft.sandbox)
 if(draft.whole&&!$('#confirm').checked){
  $('#confirm').setAttribute('aria-invalid','true')
  $('#confirm').focus()
  throw Error('Confirm whole-computer access to continue.')
 }
 const confirmAutomatic=$('#confirmAutomatic')?.checked===true
 if(automaticReview(draft)&&!confirmAutomatic){
  $('#confirmAutomatic').focus()
  throw Error('Confirm automatic access or change the selected tools to Ask every time.')
 }
 const confirmGlobalInput=broadeningInputScope(draft)?$('#confirmGlobalInput')?.checked===true:false
 if(broadeningInputScope(draft)&&!confirmGlobalInput){
  $('#confirmGlobalInput').setAttribute('aria-invalid','true')
  $('#confirmGlobalInput').focus()
  throw Error('Confirm broadening desktop input to system-wide control to continue.')
 }
 const saved=await invoke('save',{...draft,sandbox,confirmed:draft.whole,confirmAutomatic,...(confirmGlobalInput?{confirmGlobalInput:true}:{})})
 modal.close();reset();page='clients';await sync();if(saved?.id)connect(saved.id);return}
 case 'rename':return show('Rename workspace',`<label class="field">Display name<input type="text" id="label" maxlength="64" value="${esc(state.folders.find(w=>w.id===id).name)}"></label>`,'Save name','saveName',id)
 case 'saveName':if(!$('#label').value.trim())throw Error('Enter a name.');await invoke('rename',{name:$('#label').value,id});modal.close();await sync();return
 case 'remove':{
 const broad=state.clients.filter(v=>v.whole).map(v=>v.name)
 return show('Remove workspace?',`<p>This removes direct access to this folder. Your files stay where they are.</p>${broad.length?`<div class="warn">Whole-computer access stays active for ${esc(broad.join(', '))}. Revoke those connections to stop their access.</div>`:''}`,'Remove workspace','removeNow',id)}
 case 'removeNow':await invoke('remove');if(draft.rules[id])reset();modal.close();await sync();return
 case 'revoke':return show('Revoke this connection?','<p>This stops future access and cancels pending requests. Other connections keep their permissions.</p>','Revoke access','revokeNow',id)
 case 'revokeNow':await invoke('revoke');if(draft.id===id)reset();modal.close();await sync();return
 case 'reviewDevices':{
  const registry=await invoke('devicePreview')
  const owner=state.clients.find(c=>c.id===id)
  show('Share paired devices with '+owner.name,`<p class="warn">The first sign-in to use these tools can read shared files, run every job allowed by each device and transfer files along the listed routes without further prompts. Local folder rules do not restrict remote devices. Review the policies on each machine first.</p><pre id="devicePreview">${esc(JSON.stringify(registry,null,2))}</pre>`,'Share for up to 1 hour','shareDevices',id)
  return
 }
 case 'shareDevices':await invoke('shareDevices',{id,registry:JSON.parse($('#devicePreview').textContent)});modal.close();await sync();return
 case 'disconnectDevice':{
  const [owner,device]=id.split(':')
  await invoke('disconnectDevice',{id:owner,device});await sync();return
 }
 case 'stopDevices':await invoke('stopDevices');await sync();return
 case 'shareTab':{
  if(state.paused)throw Error('Resume sharing before pairing a tab.')
  const client=state.clients.find(c=>c.id===id)
  const options=browserFolders(client).map(w=>`<option value="${esc(w.id)}">${esc(w.name||w.root)} · ${client.rules[w.id].browser==='allow'||state.trust?.[id]?.tools.some(([folder,op])=>folder===w.id&&op==='browser')?'Automatic':'Ask each time'}</option>`).join('')
  return show('Share a tab with '+client.name,`<label>Workspace and browser permission<select id="tabWorkspace">${options}</select></label><p>The PC Use extension gives this connection access to a logged-in site, including forms, screenshots and file transfers. Automatic access allows actions without prompts. Sharing continues in the background for up to an hour and stops when the tab changes origin.</p>`,'Get tab code','issueTab',id)
 }
 case 'issueTab':{
  const {code,expiresAt}=await invoke('issueTab',{id,workspace:$('#tabWorkspace').value})
  show('Pair one browser tab',`<p>Open the PC Use extension on the tab you want to share. Check the site and paste this single-use code within two minutes. Never send it to an assistant.</p>${copyField('tabCode','code',code)}`)
  const field=$('#tabCode')
  field.dataset.owner=id
  setTimeout(()=>{if(field.isConnected)field.parentElement.textContent='Code expired.'},Math.max(0,expiresAt-Date.now()))
  return
 }
 case 'stopTab':await invoke('stopTab');await sync();return
 case 'stopScreenCapture':await invoke('stopScreenCapture');await sync();return
 case 'emergencyStop':await api.invoke('emergencyStop');await sync();return
 case 'pause':await invoke('pause',!state.paused);await sync(false);return
 case 'editLimits':editingLimits=true;draw();return
 case 'cancelLimits':editingLimits=false;draw();return
 case 'saveLimits':{
  const next={
   textMB:Number($('#lim-text')?.value),
   imageMB:Number($('#lim-image')?.value),
   binaryMB:Number($('#lim-binary')?.value),
   docMB:Number($('#lim-doc')?.value),
   copyMB:Number($('#lim-copy')?.value)
  }
  await invoke('limits',next)
  editingLimits=false
  await sync(true)
  notice('File size limits saved.')
  return}
 case 'resetLimits':{
  await invoke('limits',{textMB:1,imageMB:10,binaryMB:4,docMB:20,copyMB:4096})
  editingLimits=false
  await sync(true)
  notice('File size limits reset to defaults.')
  return}
 case 'web':case 'pair':case 'local':return await prepare(act,id)
 case 'setupStart':return await prepare(id,setupClient)
  case 'showSetupHelp':{
   const help=$('.setup-flow .ai-help'),main=$('main')
   if(help&&main){
    const top=help.getBoundingClientRect().top-main.getBoundingClientRect().top+main.scrollTop-24
    main.scrollTo?.({top:Math.max(0,top),behavior:'smooth'})
    help.querySelector('button')?.focus({preventScroll:true})
   }
   return
  }
  case 'setupRoute':
  setupRoute=id==='permanent'?'permanent':'temporary'
  setupRouteChosen=true
  store.set('setupRoute',setupRoute)
  draw()
  $(`[data-act="setupRoute"][data-id="${setupRoute}"]`)?.focus({preventScroll:true})
  return
 case 'chooseProvider':
 case 'setupRouteNav':
  modal.close()
  if(act==='chooseProvider'){
   setupClient=id
   store.set('setupClient',id)
   if(!permanent()&&!originDirty&&!connectionMethods()[permMethod].category){
    permMethod='tailscale'
    store.set('connectionMethod',permMethod)
   }
  }
  setupRoute=act==='chooseProvider'||id==='permanent'?'permanent':'temporary'
  setupRouteChosen=true
  store.set('setupRoute',setupRoute)
  page='setup'
  await sync()
  $('main').scrollTop=0
  $('header h1').focus({preventScroll:true})
  return
 case 'setupProvider':
  if(providers.includes(id)){setupProvider=id;store.set('setupProvider',id)}
  draw()
  $(`[data-act="setupProvider"][data-id="${setupProvider}"]`)?.focus({preventScroll:true})
  return
 case 'permMethod':
  if(!Object.hasOwn(connectionMethods(),id)||id===permMethod)return
  addressDrafts.set(permMethod,originDraft)
  permMethod=id
  store.set('connectionMethod',id)
  originDraft=addressDrafts.get(id)??((state.connectionMethod||'relay')===id?state.origin||'':'')
  originDirty=originDraft!==state.origin
  checkedLink=false;linkStatus='';linkTone='';originError=''
  draw()
  $(`[data-act="permMethod"][data-id="${permMethod}"]`)?.focus({preventScroll:true})
  return
 case 'modalProvider':
  if(providers.includes(id)){setupProvider=id;store.set('setupProvider',id)}
  for(const tab of modal.querySelectorAll('[data-act="modalProvider"]'))tab.setAttribute('aria-pressed',String(tab.dataset.id===setupProvider))
  if($('#modal-provider-guide'))$('#modal-provider-guide').innerHTML=providerGuide(setupProvider,true)
  if($('#pairingBrief'))$('#pairingBrief').textContent=aiHelpBrief({route:modalRoute,stage:'pair',provider:setupProvider})
  modal.querySelector(`[data-act="modalProvider"][data-id="${setupProvider}"]`)?.focus({preventScroll:true})
  return
 case 'webStop':await invoke('webStop');modal.close();await sync(false);return
 case 'resume':await invoke('pause',false);modal.close();await sync(false);return
 case 'checkPermanent':{
  const verifying=permMethod
  const result=$('#link-status')
  linkStatus='Checking the public link and OAuth discovery…'
  linkTone=''
  if(result){result.textContent=linkStatus;result.className='status-line'}
  try{
   await invoke('checkPermanent')
   if(verifying!==permMethod||originDirty)return
   checkedLink=true;linkTone='ok';linkStatus='Link verified. You can pair while sharing is paused.'
  }catch(e){
   if(verifying!==permMethod||originDirty)return
   checkedLink=false;linkTone='error';linkStatus=cleanError(e)
  }
  redrawPreservingFocus()
  return}
 case 'clearEndpoint':{
  checkedLink=false;linkStatus='';linkTone='';originError=''
  await invoke('endpoint','')
  originDraft='';originDirty=false;addressDrafts.delete(permMethod)
  await sync()
  notice('External address cleared.')
  return}
 case 'endpoint':{
  checkedLink=false;linkStatus='';linkTone=''
  const field=$('#origin'),value=field?field.value:originDraft
  originDraft=value
  if(!value.trim())throw Error('Enter the HTTPS address provided by your tunnel or relay.')
  try{await invoke('endpoint',{address:value,method:permMethod})}
  catch(err){
   originError=cleanError(err)
   originDirty=true
   await sync(false)
   draw()
   const fresh=$('#origin')
   if(fresh)fresh.focus()
   return
  }
  originError='';originDirty=false;addressDrafts.delete(permMethod)
  await sync()
  originDraft=permanent()?state.origin:''
  draw()
  notice(state.origin?'Address saved. Run Check link before pairing.':'External address cleared.')
  return}
 case 'connector':case 'help':await invoke(act);return
 case 'checkUpdate':{
  const res=await invoke('checkUpdate')
  await sync(true)
  notice(res?.available?`Update available: v${res.latest}`:'You are on the latest version.')
  return}
 case 'openUpdate':await invoke('openUpdate',id);return
 case 'approve':case 'deny':{
  const result=await invoke('decide',{key:id,yes:act==='approve'})
  if(submittedFlow?.key===id){
   if(act==='approve'&&!result.error){flowView='saved';workflowQuery='';workflowFilter='all'}
   if(act==='approve'&&!result.error)document.dispatchEvent(new window.CustomEvent('pc-workflow-created',{detail:submittedFlow.detail}))
   submittedFlow=null
  }
  notice(result.error||'Approved');await sync();return
 }
 }
  draw()
  if(['new','edit','discard'].includes(act)&&page==='edit'){
   $('main').scrollIntoView?.({block:'start'})
   $('main').scrollTop=0
   $('header h1').focus()
  }
 if(['readonly','readwrite','browseronly','full','reset','limited','whole','folder','inputScopeGlobal','inputScopeApps','sandboxMode','sandboxBackend'].includes(act))$(`[data-act="${act}"][data-id="${id}"]`)?.focus({preventScroll:true})
 }catch(err){
 const msg=cleanError(err)
 if(modal.open)modal.querySelector('.problem').textContent=msg;else notice(msg)
 }finally{delete btn.dataset.busy;if(btn.isConnected&&!btn.hasAttribute('data-locked'))btn.disabled=false}
})
modal.addEventListener('close',()=>{
 if(modal.open)return
 clearTimeout(expiry)
 registryToken++;registryState=null
 const skillToken=modal.querySelector('[data-act=skillInstall]')?.dataset.id
 if(skillToken)api.invoke('skillCancel',skillToken).catch(()=>{})
 const upField=$('#upstreamConfig')
 if(upField)upField.value=''
 const rf=$('#relayBundle')
 if(rf)rf.value=''
 if(pendingSetup?.quick&&pendingSetup.element===$('#progress')&&state.web?.phase!=='ready')api.invoke('webStop').catch(e=>notice(e.message))
 modal.replaceChildren()
})
// Refresh only the aggregate, without loading commands or terminal output.
window.addEventListener('load',()=>window.setInterval(async()=>{
 if(document.hidden)return
 const count=$('.dashboard .stat[data-id=tasks] strong')
 if(!count)return
 try{
  const value=await api.invoke('runningTerminals')
  if(count.isConnected)count.textContent=String(value)
 }catch{count.textContent='—'}
},5000),{once:true})
// Age out old events even when no new activity arrives.
window.addEventListener("load",()=>window.setInterval(()=>{
 const chart=$('.dashboard .activity-chart')
 if(chart)chart.outerHTML=activityChart()
},60000),{once:true})
document.addEventListener('toggle',e=>{
 const target=e.target
 if(!target?.matches?.('details.connection[data-connection-id]'))return
 const cid=target.dataset.connectionId
 if(!cid)return
 if(target.open)openConnections.add(cid)
 else openConnections.delete(cid)
},{capture:true})
api.onChange(()=>sync(false).catch(e=>notice(e.message)))
api.onApprovals?.(()=>{if(state&&page!=='requests'){page='requests';draw()}})
sync().catch(e=>notice(e.message))
