const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const {parseHTML}=require('linkedom')
test('access editor starts closed, presets are reversible, review precedes save',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8'))
 const {document}=window,events=[]
 const state={folders:[],clients:[],paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[]}
 const folder={id:'abc',name:'Example',root:'/example',available:true}
 const api={async invoke(cmd,p){events.push({cmd,p});if(cmd==='pick'){
  const w=state.folders.length?{...folder,id:'xyz',name:'Other'}:folder
  state.folders.push(w);return w
 }return state},onChange(){}}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 document.querySelector('dialog').showModal=function(){this.open=true}
 document.querySelector('dialog').close=function(){this.open=false}
 const ctx=vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl})
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),ctx);await tick()
 a.equal(document.querySelector('header h1').textContent,'Dashboard')
 a.equal(document.querySelector('.sharing-console h2').textContent,'Sharing paused')
 await click('.sharing-console [data-act=new]')
 a.equal(document.querySelector('[data-act=inputScopeApps]').getAttribute('aria-pressed'),'true')
 await click('[data-act="pick"]')
 a.equal(document.querySelectorAll('input[value=off][checked]').length,27)
 a.equal(document.querySelectorAll('input[name="execute_command"][value=allow]').length,1)
 await click('[data-act="readonly"]')
 a.equal(document.querySelectorAll('input[value=allow][checked]').length,5)
 await click('[data-act="reset"]')
 a.equal(document.querySelectorAll('input[value=off][checked]').length,27)
 await click('[data-act="readonly"]')
 await click('[data-act="pick"]')
 a.equal(document.querySelectorAll('input[value=off][checked]').length,27)
 await click('[data-act="review"]')
 a.equal(events.some(e=>e.cmd==='save'),false)
 await click('[data-act="commit"]')
 a.equal(events.find(e=>e.cmd==='save').p.rules.abc.read,'allow')
 a.equal(events.find(e=>e.cmd==='save').p.rules.xyz.read,'off')
 await click('[data-act="new"]')
 await click('[data-act="whole"]')
 await click('[data-act="review"]')
 await click('[data-act="commit"]')
 a.equal(events.filter(e=>e.cmd==='save').length,1)
 a.equal(document.querySelector('#confirm').getAttribute('aria-invalid'),'true')
 document.querySelector('#confirm').checked=true
 await click('[data-act="commit"]')
 a.equal(events.filter(e=>e.cmd==='save').at(-1).p.confirmed,true)
})

test('drafts survive navigation and saved no-access connections can be edited directly',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folder={id:'abc',name:'Notes',root:'/notes',available:true}
 const state={folders:[folder],clients:[],paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[]}
 const api={async invoke(cmd,p){
  if(cmd==='save'){
   const saved={...p,id:'assistant'}
   state.clients=[saved]
   return saved
  }
  if(cmd==='pick')return folder
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}));await tick()
 await click('.sharing-console [data-act=new]')
 await click('[data-act=pick]')
 await click('[data-act=review]')
 a.match(dialog.textContent,/All permissions are off/)
 await click('[data-act=commit]')
 a.equal(dialog.querySelector('h1').textContent,'Saved without file access')
 a.equal(dialog.querySelector('[data-act=web], [data-act=local], [data-act=pair]'),null)
 await click('dialog [data-act=edit]')
 let name=document.querySelector('#name')
 a.equal(name.value,'My assistant')
 name.value='Still editing'
 name.dispatchEvent(new window.Event('input',{bubbles:true}))
 await click('aside [data-id=clients]')
 await click('#content [data-act=new]')
 a.equal(dialog.querySelector('h1').textContent,'Discard unsaved changes?')
 a.equal(dialog.querySelector('[autofocus]').textContent,'Keep editing')
 await click('dialog [data-act=close]')
 a.equal(document.querySelector('#name').value,'Still editing')
 await click('aside [data-id=clients]')
 await click('#content [data-act=edit]')
 a.equal(document.querySelector('#name').value,'Still editing')
 await click('aside [data-id=clients]')
 await click('#content [data-act=new]')
 await click('dialog [data-act=discard]')
 a.equal(document.querySelector('#name').value,'My assistant')
 a.equal(state.clients[0].name,'My assistant')
})

test('quickRead enables Read only in one click from Connections',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folder={id:'abc',name:'Notes',root:'/notes',available:true}
 const state={folders:[folder],clients:[{id:'c1',name:'My assistant',whole:false,rules:{abc:{browse:'off',read:'off'}}}],paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',origin:'https://mcp.example.com',volumes:[]}
 const api={async invoke(cmd,p){
  if(cmd==='save'){state.clients=[p];return p}
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}));await tick()
 await click('aside [data-id=clients]')
 await click('[data-act="quickRead"]')
 a.equal(state.clients[0].rules.abc.read,'allow')
 a.equal(state.clients[0].rules.abc.read_image,'allow')
 a.equal(state.clients[0].rules.abc.extract_document,'allow')
 a.ok(document.querySelector('[data-act="pair"]'))
 a.equal(document.querySelector('[data-act="pair"]').textContent,'Get pairing code')
})

test('connections start collapsed with overview and remember open/closed state when toggled',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folders=[
  {id:'f1',name:'Downloads',root:'/home/user/Downloads',available:true},
  {id:'f2',name:'Music',root:'/home/user/Music',available:true},
 ]
 const state={
  folders,
  clients:[{
   id:'c1',
   name:'My assistant',
   whole:false,
   rules:{
    f1:{browse:'allow',read:'allow',write:'allow',modify:'allow',copy_file:'ask',move_file:'ask',rename_file:'ask',delete:'ask'},
    f2:{browse:'allow',read:'ask'},
   },
  }],
  paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],
 }
 let notifyChange
 const api={async invoke(){return structuredClone(state)},onChange(fn){notifyChange=fn}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()
 document.querySelector('aside [data-id=clients]').click()
 await tick()

 const details=document.querySelector('details.connection[data-connection-id="c1"]')
 a.ok(details,'connection renders as collapsible details element')
 a.equal(details.hasAttribute('open'),false,'starts collapsed by default')
 const summaryText=details.querySelector('summary.connection-summary').textContent
 a.match(summaryText,/My assistant/)
 a.match(summaryText,/2 folders \(Downloads, Music\)/)
 a.match(summaryText,/5 allowed, 5 ask/)
 a.match(summaryText,/Selected folders/)
 a.equal(details.querySelector('summary h1, summary h2, summary h3'),null,'no headings inside summary')
 a.equal(details.querySelector('summary button'),null,'no nested buttons inside summary')
 const disclosures=[...details.querySelectorAll('.connection-rules details.rule-disclosure summary')].map(s=>s.textContent)
 a.ok(disclosures.includes('4 tools'),'folder allow/ask lists with >3 tools are compacted into disclosures')

 // Simulate expanding and verify state persists across background sync
 details.open=true
 details.setAttribute('open','')
 details.dispatchEvent(new window.Event('toggle'))
 notifyChange()
 await tick()
 a.equal(document.querySelector('details.connection[data-connection-id="c1"]').hasAttribute('open'),true,'stays open after background re-render')

 // Simulate collapsing again and verify state persists
 const reopened=document.querySelector('details.connection[data-connection-id="c1"]')
 reopened.open=false
 reopened.removeAttribute('open')
 reopened.dispatchEvent(new window.Event('toggle'))
 notifyChange()
 await tick()
 a.equal(document.querySelector('details.connection[data-connection-id="c1"]').hasAttribute('open'),false,'stays collapsed after second toggle')
})

test('System compatibility report is collapsible, escaped, and refreshes via refreshCapabilities',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const caps=[
  {id:'files',name:'File helper',status:'available',detail:'Rooted file operations ready.',tools:[]},
  {id:'desktop',name:'Screen & clipboard',status:'limited',detail:'Install tesseract for OCR.',tools:[]},
  {id:'input',name:'Desktop <input>',status:'unavailable',detail:'Install xdotool <b>first</b>.',tools:['input']}
 ]
 const refreshed=[
  {id:'files',name:'File helper',status:'available',detail:'Rooted file operations ready.',tools:[]},
  {id:'desktop',name:'Screen & clipboard',status:'available',detail:'All desktop tools ready.',tools:[]},
  {id:'input',name:'Desktop <input>',status:'available',detail:'xdotool detected.',tools:[]}
 ]
 const state={folders:[],clients:[],paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],capabilities:caps}
 const calls=[]
 const api={async invoke(cmd,p){
  calls.push({cmd,p})
  if(cmd==='refreshCapabilities'){state.capabilities=refreshed;return structuredClone(refreshed)}
  if(cmd==='resources')return {hostname:'box',platform:'linux',cpuPercent:10,ramUsed:1073741824,ramTotal:4294967296,diskFree:10737418240,diskTotal:21474836480,batteryPercent:null,gpus:[],uptime:3600}
  if(cmd==='sessions'||cmd==='schedules')return []
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 const timers=[]
 const trackTimeout=(fn,ms)=>{const t=setTimeout(fn,ms);timers.push(t);return t}
 try{
  vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout:trackTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
  await tick()
  await click('aside [data-id=monitor]')
  const report=document.querySelector('#capabilities-report')
  a.ok(report)
  a.equal(report.hasAttribute('open'),false)
  a.match(report.querySelector('summary').textContent,/1 available/)
  a.match(report.querySelector('summary').textContent,/1 limited/)
  a.match(report.querySelector('summary').textContent,/1 unavailable/)
  a.equal(report.querySelector('b'),null)
  a.match(report.textContent,/Install xdotool <b>first<\/b>\./)
  a.match(report.textContent,/Mouse, keyboard and apps/)
  a.match(report.textContent,/prerequisites/i)
  a.doesNotMatch(report.textContent,/stay blocked even if granted/i)
  a.equal(document.querySelector('#tasks'),null)
  await click('[data-act="refreshCapabilities"]')
  a.equal(calls.filter(c=>c.cmd==='refreshCapabilities').length,1)
  const updated=document.querySelector('#capabilities-report')
  a.equal(updated.hasAttribute('open'),true)
  a.match(updated.querySelector('summary').textContent,/3 available/)
  a.match(updated.textContent,/xdotool detected\./)
  await click('aside [data-id=tasks]')
  a.ok(document.querySelector('.monitor-section #terminal-heading + #tasks'))
  a.ok(document.querySelector('.monitor-section #schedule-heading + #scheduled'))
 }finally{
  for(const t of timers)clearTimeout(t)
 }
})

test('Edit access shows unavailable reasons, preserves saved grants, allows turning off, and clarifies input scope',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folder={id:'abc',name:'Notes',root:'/notes',available:true}
 const state={
  folders:[folder],
  clients:[{id:'c1',name:'My assistant',whole:false,rules:{abc:{browse:'allow',input:'ask',desktop:'allow'}}}],
  paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],
  capabilities:[
   {id:'input',name:'Desktop input',status:'unavailable',detail:'Wayland session blocks <input> synthesis.',tools:['input']},
   {id:'desktop',name:'Screen & clipboard',status:'limited',detail:'Clipboard tool missing.',tools:['desktop']}
  ]
 }
 let savedPayload=null
 const api={async invoke(cmd,p){
  if(cmd==='save'){savedPayload=structuredClone(p);state.clients=[savedPayload];return savedPayload}
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()
 await click('aside [data-id=clients]')
 await click('[data-act="edit"]')

 // Wording for input clarifies system-wide vs separate Browser automation
 const inputHint=document.querySelector('#input-hint').textContent
 a.match(inputHint,/system-wide/i)
 a.match(inputHint,/Browser automation/i)

 // Unavailable reasons shown and escaped beside affected permissions
 const inputReason=document.querySelector('#input-unavail')
 a.ok(inputReason)
 a.equal(inputReason.textContent,'Wayland session blocks <input> synthesis.')
 a.equal(document.querySelector('#desktop-unavail').textContent,'Clipboard tool missing.')
 a.match(document.querySelector('.rule.input .choices').getAttribute('aria-describedby'),/input-unavail/)

 // Saved grants are preserved (never silently changed)
 a.equal(document.querySelector('input[name="input"][value="ask"]').hasAttribute('checked'),true)
 a.equal(document.querySelector('input[name="desktop"][value="allow"]').hasAttribute('checked'),true)

 // Affected permissions can be turned off
 const inputOff=document.querySelector('input[name="input"][value="off"]')
 a.equal(inputOff.disabled,false)
 inputOff.checked=true
 inputOff.dispatchEvent(new window.Event('change',{bubbles:true}))
 await tick()
 await click('[data-act="review"]')
 const confirmAuto=document.querySelector('#confirmAutomatic')
 if(confirmAuto)confirmAuto.checked=true
 await click('[data-act="commit"]')
 a.equal(savedPayload.rules.abc.input,'off')
 a.equal(savedPayload.rules.abc.desktop,'allow')
})

test('Browser only preset clears prior grants across all workspaces in draft, sets only browser to ask, and waits for review/save',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folders=[
  {id:'abc',name:'Docs',root:'/docs',available:true},
  {id:'xyz',name:'Code',root:'/code',available:true}
 ]
 const state={
  folders,
  clients:[{
   id:'c1',
   name:'My assistant',
   whole:false,
   rules:{
    abc:{browse:'allow',read:'allow',write:'allow',input:'ask',execute_command:'ask'},
    xyz:{browse:'allow',delete:'ask',desktop:'allow',browser:'allow'}
   }
  }],
  paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[]
 }
 const saves=[]
 const api={async invoke(cmd,p){
  if(cmd==='save'){const s=structuredClone(p);saves.push(s);state.clients=[s];return s}
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()
 await click('aside [data-id=clients]')
 await click('[data-act="edit"]')

 // Disclosure hint explains scope
 const hint=document.querySelector('.preset-hint')?.textContent||''
 a.match(hint,/clears prior draft permissions across all folders/i)
 a.match(hint,/isolated by default, with optional tab sharing/i)
 a.match(hint,/no OS mouse or keyboard input/i)

 // Apply Browser only preset
 await click('[data-act="browseronly"]')
 a.equal(saves.length,0,'must not save before review and commit')
 a.equal(document.querySelectorAll('input[value=ask][checked]').length,1)
 a.equal(document.querySelector('input[name="browser"][value="ask"]').hasAttribute('checked'),true)
 a.equal(document.querySelectorAll('input[value=off][checked]').length,26)

 // Switch to second workspace and verify prior grants were cleared there too
 await click('[data-act="folder"][data-id="xyz"]')
 a.equal(document.querySelectorAll('input[value=ask][checked]').length,1)
 a.equal(document.querySelector('input[name="browser"][value="ask"]').hasAttribute('checked'),true)
 a.equal(document.querySelectorAll('input[value=off][checked]').length,26)

 // Saved state still untouched until review + commit
 a.equal(state.clients[0].rules.abc.read,'allow')
 a.equal(state.clients[0].rules.xyz.desktop,'allow')

 await click('[data-act="review"]')
 a.equal(saves.length,0)
 await click('[data-act="commit"]')
 a.equal(saves.length,1)
 for(const fid of ['abc','xyz']){
  a.equal(saves[0].rules[fid].browser,'ask')
  for(const [op,val] of Object.entries(saves[0].rules[fid])){
   if(op!=='browser')a.equal(val,'off',`expected ${fid}.${op} to be off`)
  }
 }
})

test('inputReview shows overview link, keeps pending input off in summary, supports Keep off and confirmed Restore',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folder={id:'abc',name:'Docs',root:'/docs',available:true}
 const state={
  folders:[folder],
  clients:[
   {id:'c-auto',name:'Auto <bot>',whole:false,inputReview:true,rules:{abc:{browse:'allow',input:'allow'}}},
   {id:'c-ask',name:'Ask bot',whole:false,inputReview:true,rules:{abc:{input:'ask'}}}
  ],
  paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],
  emergencyShortcut:'Ctrl+Shift+Pause'
 }
 const calls=[]
 const api={async invoke(cmd,p){
  calls.push({cmd,p})
  if(cmd==='reviewInput'){
   const target=state.clients.find(c=>c.id===p.id)
   if(target){
    target.inputReview=false
    if(!p.restore)for(const r of Object.values(target.rules))r.input='off'
   }
   return {ok:true}
  }
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()

 // Overview links to Connections for pending inputReview and displays emergencyShortcut
 const banner=document.querySelector('#input-review-banner')
 a.ok(banner,'expected overview input review banner')
 a.match(banner.textContent,/Auto <bot>/)
 a.equal(banner.querySelector('bot'),null)
 const emergency=document.querySelector('#emergency-pause')
 a.ok(emergency,'expected emergency pause row in overview')
 a.match(emergency.textContent,/Ctrl\+Shift\+Pause/)
 a.match(emergency.textContent,/pause sharing/i)

 // Follow overview link to Connections
 await click('#input-review-banner [data-act="nav"][data-id="clients"]')
 const cards=[...document.querySelectorAll('.connection')]
 a.equal(cards.length,2)

 // Pending input must NOT be displayed as enabled under Allowed or Ask every time, while old rule remains visible for review
 const autoCard=cards[0]
 const autoWarn=autoCard.querySelector('[data-input-review="c-auto"]')
 a.ok(autoWarn)
 const dts=[...autoCard.querySelectorAll('.summary dt')]
 const allowDd=dts.find(el=>el.className==='allow')?.nextElementSibling?.textContent||''
 const askDd=dts.find(el=>el.className==='ask'&&el.textContent==='Ask every time')?.nextElementSibling?.textContent||''
 a.doesNotMatch(allowDd,/Mouse, keyboard and apps/)
 a.doesNotMatch(askDd,/Mouse, keyboard and apps/)
 a.match(autoCard.textContent,/Mouse, keyboard and apps/)

 // Ask-only client with inputReview should not be treated as having active access
 const askCard=cards[1]
 a.equal(askCard.querySelector('[data-act=quickRead]')!==null,false)
 a.match(askCard.textContent,/No file access/)

 // Keep off calls reviewInput {id, restore:false} and syncs
 await click('[data-input-review="c-ask"] [data-act="keepInputOff"]')
 a.deepEqual({...calls.find(c=>c.cmd==='reviewInput')?.p},{id:'c-ask',restore:false})
 a.equal(document.querySelector('[data-input-review="c-ask"]'),null)

 // Restore previous rules for automatic input requires explicit confirmation
 await click('[data-input-review="c-auto"] [data-act="restoreInput"]')
 a.equal(dialog.open,true)
 a.equal(calls.filter(c=>c.cmd==='reviewInput').length,1)
 await click('dialog [data-act="confirmRestoreInput"]')
 a.equal(calls.filter(c=>c.cmd==='reviewInput').length,1)
 a.equal(document.querySelector('#confirmInputRestore').getAttribute('aria-invalid'),'true')
 document.querySelector('#confirmInputRestore').checked=true
 await click('dialog [data-act="confirmRestoreInput"]')
 a.deepEqual({...calls.filter(c=>c.cmd==='reviewInput').at(-1).p},{id:'c-auto',restore:true})
 a.equal(document.querySelector('[data-input-review="c-auto"]'),null)
})

test('overview shows unavailable fallback when emergencyShortcut is null',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const state={folders:[],clients:[],paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],emergencyShortcut:null}
 const api={async invoke(){return structuredClone(state)},onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()
 const emergency=document.querySelector('#emergency-pause')
 a.ok(emergency)
 a.match(emergency.textContent,/unavailable/i)
 a.match(emergency.textContent,/Pause sharing/i)
 a.ok(emergency.querySelector('[data-act=emergencyStop]'))
})

test('desktop input scope discovers running apps via explicit button, shows missing/installed, saves inputApps, and requires confirmGlobalInput when broadening',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const folder={id:'abc',name:'Docs',root:'/docs',available:true}
 const state={
  folders:[folder],
  clients:[{
   id:'c1',
   name:'Scoped bot',
   whole:false,
   inputApps:[{id:'old-1',name:'Closed <App>'}],
   rules:{abc:{browse:'allow',input:'ask'}}
  }],
  paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],
  activeInput:null
 }
 const calls=[],saves=[]
 const api={async invoke(cmd,p){
  calls.push({cmd,p})
  if(cmd==='listInputApps'){
   return {
    apps:[{id:'run-1',name:'Calculator',pid:4242},{id:'run-2',name:'Notes <b>App</b>',pid:5151}],
    installed:['Calculator','Firefox','GIMP'],
    error:''
   }
  }
  if(cmd==='save'){
   const s=structuredClone(p)
   saves.push(s)
   state.clients=[s]
   return s
  }
  return structuredClone(state)
 },onChange(){}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()

 // Saved connections card shows per-app desktop input scope
 await click('aside [data-id=clients]')
 a.match(document.querySelector('.connection').textContent,/Selected running apps: Closed <App>/)
 a.equal(document.querySelector('.connection app'),null)

 // Opening Edit access must NOT auto-invoke listInputApps
 await click('[data-act="edit"]')
 a.equal(calls.filter(c=>c.cmd==='listInputApps').length,0)
 a.equal(document.querySelector('[data-act="inputScopeApps"]').getAttribute('aria-pressed'),'true')

 // Explicit discovery button invokes listInputApps
 await click('[data-act="discoverInputApps"]')
 a.equal(calls.filter(c=>c.cmd==='listInputApps').length,1)

 // Running apps shown as checkboxes, missing instance marked not running, installed shown as informational
 const calcBox=document.querySelector('input[data-input-app-id="run-1"]')
 const notesBox=document.querySelector('input[data-input-app-id="run-2"]')
 const missingBox=document.querySelector('input[data-input-app-id="old-1"]')
 a.ok(calcBox&&!calcBox.hasAttribute('checked'))
 a.ok(notesBox&&!notesBox.hasAttribute('checked'))
 a.ok(missingBox&&missingBox.hasAttribute('checked'))
 a.match(document.querySelector('#input-scope-section').textContent,/Not running/)
 a.match(document.querySelector('#input-scope-section').textContent,/reopen/i)
 a.match(document.querySelector('#installed-apps-list').textContent,/Firefox/)
 a.equal(document.querySelector('#installed-apps-list input[type="checkbox"]'),null)

 // Uncheck missing instance -> empty [] shows blocked warning
 missingBox.checked=false
 missingBox.dispatchEvent(new window.Event('change',{bubbles:true}))
 await tick()
 a.ok(document.querySelector('#input-scope-empty'))

 // Check Calculator and save
 const freshCalcBox=document.querySelector('input[data-input-app-id="run-1"]')
 freshCalcBox.checked=true
 freshCalcBox.dispatchEvent(new window.Event('change',{bubbles:true}))
 await tick()
 await click('[data-act="review"]')
 a.match(dialog.textContent,/Selected running apps: Calculator/)
 await click('[data-act="commit"]')
 a.equal(saves.length,1)
 a.deepEqual(saves[0].inputApps.map(x=>({id:x.id,name:x.name})),[{id:'run-1',name:'Calculator'}])

 // Re-edit and switch from limited to system-wide: requires confirmGlobalInput:true
 await click('aside [data-id=clients]')
 await click('[data-act="edit"]')
 await click('[data-act="inputScopeGlobal"]')
 await click('[data-act="review"]')
 a.ok(document.querySelector('#confirmGlobalInput'))
 await click('[data-act="commit"]')
 a.equal(saves.length,1,'must not save broadened scope without explicit confirmation')
 a.equal(document.querySelector('#confirmGlobalInput').getAttribute('aria-invalid'),'true')
 document.querySelector('#confirmGlobalInput').checked=true
 await click('[data-act="commit"]')
 a.equal(saves.length,2)
 a.equal(saves[1].inputApps,null)
 a.equal(saves[1].confirmGlobalInput,true)
})

test('activeInput displays visible indicator in header and overview while active and hides when null',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 let onChangeCb=null
 const state={
  folders:[],clients:[],paused:false,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[],
  activeInput:{client:'Helper <AI>',app:'Calculator'}
 }
 const api={async invoke(){return structuredClone(state)},onChange(cb){onChangeCb=cb}}
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{const el=document.querySelector(selector);a.ok(el,selector);el.click();await tick()}
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()

 // Visible in header and overview with escaped values
 a.ok(document.querySelector('header #active-input-indicator'))
 a.match(document.querySelector('header #active-input-indicator').textContent,/Helper <AI> controlling Calculator/)
 a.ok(document.querySelector('#overview-active-input'))
 a.match(document.querySelector('#overview-active-input').textContent,/Helper <AI>/)
 a.equal(document.querySelector('header ai'),null)

 // Also visible in header on other pages
 await click('aside [data-id=clients]')
 a.ok(document.querySelector('header #active-input-indicator'))

 // Disappears when activeInput becomes null
 state.activeInput=null
 onChangeCb()
 await tick()
 a.equal(document.querySelector('header #active-input-indicator'),null)
})

test('Activity exports only by owner action and does not pass a renderer path',async()=>{
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 const state={folders:[],clients:[],paused:true,log:[],pending:[],local:'http://127.0.0.1:47663',volumes:[]}
 const calls=[]
 const api={async invoke(cmd,p){if(cmd==='exportAudit'){calls.push(p);return false}return structuredClone(state)},onChange(){}}
 const tick=()=>new Promise(r=>setImmediate(r))
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}))
 await tick()
 document.querySelector('aside [data-id=history]').click()
 await tick()
 a.equal(calls.length,0)
 document.querySelector('[data-act=exportAudit]').click()
 await tick()
 a.deepEqual(calls,[undefined])
})
