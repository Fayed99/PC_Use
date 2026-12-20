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
 a.equal(document.querySelector('header h1').textContent,'Overview')
 a.equal(document.querySelector('.sharing-console h2').textContent,'Sharing paused')
 await click('.sharing-console [data-act=new]')
 await click('[data-act="pick"]')
 a.equal(document.querySelectorAll('input[value=off][checked]').length,27)
 a.equal(document.querySelectorAll('input[name="execute_command"][value=allow]').length,0)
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
