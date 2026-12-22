const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const {parseHTML}=require('linkedom')

async function mount(overrides={}){
 const {window}=parseHTML(fs.readFileSync('ui/index.html','utf8')),document=window.document
 window.localStorage={getItem:()=>null,setItem(){}}
 const state={
  folders:[],
  clients:[],
  paused:true,
  log:[],
  pending:[],
  local:'http://127.0.0.1:47663',
  volumes:[],
  ...overrides
 }
 const calls=[]
 const api={
  async invoke(cmd,p){
   calls.push({cmd,p})
   if(cmd==='proposeWorkflow')return {pending:'test'}
   return structuredClone(state)
  },
  onChange(){}
 }
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const tick=()=>new Promise(r=>setImmediate(r))
 const click=async selector=>{
  const el=document.querySelector(selector)
  a.ok(el,selector)
  el.click()
  await tick()
 }
 const ctx=vm.createContext({document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL})
 vm.runInContext(fs.readFileSync('ui/preferences.js','utf8'),ctx)
 vm.runInContext(fs.readFileSync('ui/app.js','utf8'),ctx)
 await tick()
 return {window,document,state,calls,tick,click}
}

test('sidebar navigation and back/forward buttons move through Settings',async()=>{
 const {document,click}=await mount()
 const heading=()=>document.querySelector('header h1').textContent
 const back=()=>document.querySelector('header [data-act="back"]')
 const forward=()=>document.querySelector('header [data-act="forward"]')

 a.equal(heading(),'Dashboard')
 a.equal(document.querySelector('aside [data-id="overview"]').getAttribute('aria-current'),'page')
 a.equal(back().disabled,true)
 a.equal(forward().disabled,true)

 await click('aside [data-id="clients"]')
 a.equal(heading(),'Connections')
 a.equal(back().textContent,'Back')
 a.equal(back().title,'Back to Dashboard')
 a.equal(document.querySelector('aside [data-id="clients"]').getAttribute('aria-current'),'page')
 a.equal(back().disabled,false)
 a.equal(forward().disabled,true)

 await click('aside [data-id="settings"]')
 a.equal(heading(),'Settings')
 a.equal(document.querySelector('aside [data-id="settings"]').getAttribute('aria-current'),'page')
 a.ok(document.querySelector('select[data-pref="startup"]'))
 a.ok(document.querySelector('#limits-heading'))
 a.equal(back().disabled,false)
 a.equal(forward().disabled,true)

 await click('header [data-act="back"]')
 a.equal(heading(),'Connections')
 a.equal(document.querySelector('aside [data-id="clients"]').getAttribute('aria-current'),'page')
 a.equal(back().disabled,false)
 a.equal(forward().disabled,false)
 a.equal(forward().textContent,'Forward')
 a.equal(forward().title,'Forward to Settings')

 await click('header [data-act="back"]')
 a.equal(heading(),'Dashboard')
 a.equal(document.querySelector('aside [data-id="overview"]').getAttribute('aria-current'),'page')
 a.equal(back().disabled,true)
 a.equal(forward().disabled,false)

 await click('header [data-act="forward"]')
 a.equal(heading(),'Connections')
 a.equal(back().disabled,false)
 a.equal(forward().disabled,false)

 await click('header [data-act="forward"]')
 a.equal(heading(),'Settings')
 a.ok(document.querySelector('select[data-pref="startup"]'))
 a.equal(back().disabled,false)
 a.equal(forward().disabled,true)
})

test('navigating to a new page clears forward history',async()=>{
 const {document,click}=await mount()
 const heading=()=>document.querySelector('header h1').textContent
 const back=()=>document.querySelector('header [data-act="back"]')
 const forward=()=>document.querySelector('header [data-act="forward"]')

 await click('aside [data-id="clients"]')
 await click('aside [data-id="settings"]')
 await click('header [data-act="back"]')
 a.equal(heading(),'Connections')
 a.equal(forward().disabled,false)

 await click('aside [data-id="history"]')
 a.equal(heading(),'Activity')
 a.equal(document.querySelector('aside [data-id="history"]').getAttribute('aria-current'),'page')
 a.equal(back().disabled,false)
 a.equal(forward().disabled,true)

 await click('header [data-act="back"]')
 a.equal(heading(),'Connections')
 a.equal(forward().disabled,false)

 await click('header [data-act="forward"]')
 a.equal(heading(),'Activity')
 a.equal(forward().disabled,true)
})

test('back, forward, and sidebar navigation through Settings retain an unsaved edit draft',async()=>{
 const folder={id:'abc',name:'Notes',root:'/notes',available:true}
 const client={id:'c1',name:'Saved assistant',whole:false,rules:{abc:{browse:'allow',read:'allow'}}}
 const {window,document,state,calls,click}=await mount({folders:[folder],clients:[client]})
 const heading=()=>document.querySelector('header h1').textContent

 await click('aside [data-id="edit"]')
 a.equal(heading(),'File access')
 const name=document.querySelector('#name')
 a.equal(name.value,'Saved assistant')
 a.equal(document.querySelector('input[name="write"][value="allow"]').hasAttribute('checked'),false)

 name.value='Unsaved draft'
 name.dispatchEvent(new window.Event('input',{bubbles:true}))
 await click('[data-act="readwrite"]')
 a.equal(document.querySelector('#name').value,'Unsaved draft')
 a.equal(document.querySelector('input[name="write"][value="allow"]').hasAttribute('checked'),true)

 await click('aside [data-id="settings"]')
 a.equal(heading(),'Settings')
 a.ok(document.querySelector('select[data-pref="startup"]'))

 await click('header [data-act="back"]')
 a.equal(heading(),'File access')
 a.equal(document.querySelector('#name').value,'Unsaved draft')
 a.equal(document.querySelector('input[name="write"][value="allow"]').hasAttribute('checked'),true)

 await click('header [data-act="forward"]')
 a.equal(heading(),'Settings')

 await click('aside [data-id="clients"]')
 a.equal(heading(),'Connections')
 await click('aside [data-id="edit"]')
 a.equal(heading(),'File access')
 a.equal(document.querySelector('#name').value,'Unsaved draft')
 a.equal(document.querySelector('input[name="write"][value="allow"]').hasAttribute('checked'),true)
 a.equal(calls.some(c=>c.cmd==='save'),false)
 a.equal(state.clients[0].name,'Saved assistant')
})

test('workflow review queues a separate approval and escapes all plan text',async()=>{
 const {document,window,click,tick,calls,state}=await mount({paused:false})
 window.pcAutomation={render:()=>'<div class="flow-editor"></div>'}
 await click('aside [data-id=automation]')
 const plan={name:'<script>alert(1)</script>',trigger:{kind:'delay',seconds:5},steps:[{op:'read',path:'<img src=x>'}],ttlSeconds:300,maxRuns:1}
 const detail={id:'c',plan}
 const review=()=>document.dispatchEvent(new window.CustomEvent('pc-workflow-review',{detail}))
 state.pending=[{key:'test',client:'Alice',workspace:'Notes',op:'workflow_create',desktopDraft:true,details:plan,expires:Date.now()+60000}]
 review()
 await tick()
 a.equal(calls.filter(c=>c.cmd==='proposeWorkflow').length,1)
 a.equal(calls.some(c=>c.cmd==='decide'),false)
 a.equal(document.querySelector('header h1').textContent,'Approvals')
 const summary=document.querySelector('.workflow-overview')
 a.ok(summary.textContent.includes('<img src=x>'))
 a.equal(summary.querySelector('img,script'),null)
 a.ok(document.querySelector('.approval').textContent.includes('Desktop draft for Alice'))
 review()
 await tick()
 a.equal(calls.filter(c=>c.cmd==='proposeWorkflow').length,1)
})

test('folding the sidebar preserves the current page and exposes an expand control',async()=>{
 const {document,click}=await mount()
 await click('aside [data-id=clients]')
 await click('#sidebar-toggle')
 a.equal(document.body.dataset.rail,'compact')
 a.equal(document.querySelector('#sidebar-toggle').getAttribute('aria-label'),'Expand sidebar')
 a.equal(document.querySelector('header h1').textContent,'Connections')
 await click('#sidebar-toggle')
 a.equal(document.body.dataset.rail,'expanded')
})

test('My automations shows multiple approved workflows, filters them and preserves the builder',async()=>{
 const job=(name,key,state)=>({key,id:'a',workspace:'w',history:[],runs:1,state,expiresAt:Date.now()+180000,
  plan:{name,trigger:{kind:'interval',seconds:300},maxRuns:4,steps:[{op:'read',path:'readme.md'}]}})
 const {document,window,click}=await mount({workflows:[job('Morning <img>','one','waiting'),job('Weekly export','two','paused')]})
 window.pcAutomation={render:()=>'<div class="flow-editor"><input id="draft-name"></div>'}
 await click('aside [data-id=automation]')
 document.querySelector('#draft-name').value='Unfinished work'
 await click('[data-flow-view=saved]')
 a.equal(document.querySelectorAll('.workflow-card').length,2)
 a.equal(document.querySelector('.workflow-card img'),null)
 const input=document.querySelector('#workflow-search')
 input.value='weekly'
 input.dispatchEvent(new window.Event('input',{bubbles:true}))
 a.equal(document.querySelectorAll('.workflow-card').length,1)
 a.equal(document.querySelector('.workflow-card h3').textContent,'Weekly export')
 await click('[data-flow-view=builder]')
 a.equal(document.querySelector('#draft-name').value,'Unfinished work')
})
