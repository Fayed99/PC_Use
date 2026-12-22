const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const {parseHTML}=require('linkedom')

const html=fs.readFileSync('ui/index.html','utf8')
const script=fs.readFileSync('ui/app.js','utf8')
const tick=()=>new Promise(r=>setImmediate(r))

async function mount(overrides={},opts={}){
 const {window}=parseHTML(html)
 const {document}=window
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
 let onChangeCb=null
 const api={
  async invoke(cmd,p){
   calls.push({cmd,p})
   return structuredClone(state)
  },
  onChange(cb){onChangeCb=cb}
 }
 const dialog=document.querySelector('dialog')
 dialog.showModal=function(){this.open=true}
 dialog.close=function(){this.open=false}
 const sandbox={document,window,api,setTimeout,clearTimeout,structuredClone,console,navigator:{},Intl,URL}
 if(typeof opts.now==='number'){
  const fixedNow=opts.now
  class FakeDate extends Date{
   constructor(...args){super(...(args.length?args:[fixedNow]))}
   static now(){return fixedNow}
  }
  sandbox.Date=FakeDate
 }
 vm.runInContext(script,vm.createContext(sandbox))
 await tick()
 const click=async selector=>{
  const el=document.querySelector(selector)
  a.ok(el,selector)
  el.click()
  await tick()
 }
 return {document,window,state,calls,click,triggerChange:async()=>{if(onChangeCb){onChangeCb();await tick()}}}
}

test('Dashboard heading, sidebar item, and active overview page id',async()=>{
 const {document,click}=await mount()
 a.equal(document.querySelector('header h1').textContent,'Dashboard')
 const navBtn=document.querySelector('aside nav button[data-id="overview"]')
 a.ok(navBtn)
 a.equal(navBtn.getAttribute('aria-current'),'page')
 a.equal(navBtn.querySelector('.nav-name').textContent,'Dashboard')
 a.equal(navBtn.getAttribute('title'),'Dashboard')

 await click('aside [data-id="clients"]')
 a.equal(document.querySelector('aside nav button[data-id="overview"]').getAttribute('aria-current'),null)
 await click('aside [data-id="overview"]')
 a.equal(document.querySelector('header h1').textContent,'Dashboard')
 a.equal(document.querySelector('aside nav button[data-id="overview"]').getAttribute('aria-current'),'page')
})

test('.sharing-console reflects paused, live, and offline states',async()=>{
 const folder={id:'f1',name:'Docs',root:'/docs',available:true}
 const client={id:'c1',name:'Claude',whole:false,rules:{f1:{read:'allow'}}}

 {
  const {document}=await mount({folders:[folder],clients:[client],paused:true})
  const consoleEl=document.querySelector('.sharing-console')
  a.ok(consoleEl)
  a.equal(consoleEl.classList.contains('is-live'),false)
  a.equal(consoleEl.classList.contains('is-offline'),false)
  a.equal(consoleEl.querySelector('h2').textContent,'Sharing paused')
  a.ok(consoleEl.querySelector('[data-act="pause"]'))
 }

 {
  const {document}=await mount({folders:[folder],clients:[client],paused:false})
  const consoleEl=document.querySelector('.sharing-console')
  a.ok(consoleEl)
  a.equal(consoleEl.classList.contains('is-live'),true)
  a.equal(consoleEl.classList.contains('is-offline'),false)
  a.equal(consoleEl.querySelector('h2').textContent,'Sharing enabled')
  a.ok(consoleEl.querySelector('[data-act="pause"]'))
 }

 {
  const {document}=await mount({folders:[folder],clients:[client],paused:false,local:''})
  const consoleEl=document.querySelector('.sharing-console')
  a.ok(consoleEl)
  a.equal(consoleEl.classList.contains('is-offline'),true)
  a.equal(consoleEl.classList.contains('is-live'),false)
  a.equal(consoleEl.querySelector('h2').textContent,'Sharing unavailable')
  a.ok(consoleEl.querySelector('[data-act="nav"][data-id="setup"]'))
 }

 {
  const {document}=await mount({folders:[folder],clients:[client],paused:false,error:'Port in use'})
  const consoleEl=document.querySelector('.sharing-console')
  a.ok(consoleEl)
  a.equal(consoleEl.classList.contains('is-offline'),true)
  a.equal(consoleEl.classList.contains('is-live'),false)
  a.equal(consoleEl.querySelector('h2').textContent,'Sharing unavailable')
 }
})

test('.stat links display counts and navigate to target pages',async()=>{
 const now=Date.UTC(2026,5,15,12,30,0)
 const {document,click}=await mount({
  runningTerminals:2,upstreams:[{id:"m1",tools:[]}],checkpoints:[],
  pending:[
   {key:'p1',op:'read',client:'Claude',workspace:'Docs',path:'a.txt',expires:now+120000},
   {key:'p2',op:'write',client:'Claude',workspace:'Docs',path:'b.txt',expires:now+120000}
  ],
  clients:[
   {id:'c1',name:'Claude',whole:false,rules:{f1:{read:'allow'}}},
   {id:'c2',name:'Gemini',whole:false,rules:{f1:{read:'allow'}}},
   {id:'c3',name:'ChatGPT',whole:false,rules:{}}
  ],
  folders:[
   {id:'f1',name:'Docs',root:'/docs',available:true}
  ]
 },{now})

 const stats=document.querySelectorAll('.stat')
 a.equal(stats.length,6)

 const expected=[
  ['requests','2'],
  ['clients','3'],
  ['folders','1'],
  ['tasks','2'],
  ['servers','1'],
  ['recovery','0']
 ]
 for(const [id,count] of expected){
  const stat=document.querySelector(`.stat[data-act="nav"][data-id="${id}"]`)
  a.ok(stat,`expected .stat for ${id}`)
  a.equal(stat.querySelector('strong').textContent,count)
 }

 for(const [id] of expected){
  await click(`.stat[data-act="nav"][data-id="${id}"]`)
  a.equal(document.querySelector(`aside [data-id="${id}"]`).getAttribute('aria-current'),'page')
  await click('aside [data-id="overview"]')
 }
})

test('emergencyStop control is present on Dashboard and invokes emergencyStop',async()=>{
 const {document,calls,click}=await mount()
 a.ok(document.querySelector('[data-act="emergencyStop"]'))
 await click('[data-act="emergencyStop"]')
 a.equal(calls.some(c=>c.cmd==='emergencyStop'),true)
})

test('.activity-chart renders 24 hourly [data-count] buckets and ignores future or >24h log entries',async()=>{
 const HOUR=3600_000
 const MIN=60_000
 const now=Date.UTC(2026,5,15,12,30,0)

 {
  const {document}=await mount({log:[]},{now})
  const chart=document.querySelector('.activity-chart')
  a.ok(chart)
  const bars=[...document.querySelectorAll('.activity-chart [data-count]')]
  a.equal(bars.length,24)
  for(const bar of bars)a.equal(bar.getAttribute('data-count'),'0')
 }

 const entry=time=>({time,op:'read',client:'Claude',workspace:'Docs',path:'note.txt',outcome:'Allowed'})
 const log=[
  entry(now-5*MIN),
  entry(now-10*MIN),
  entry(now-20*MIN),
  entry(now-2*HOUR-5*MIN),
  entry(now-2*HOUR-15*MIN),
  entry(now-23*HOUR-10*MIN),
  entry(now+MIN),
  entry(now+5*HOUR),
  entry(now-24*HOUR-MIN),
  entry(now-72*HOUR)
 ]
 const {document}=await mount({log},{now})
 const bars=[...document.querySelectorAll('.activity-chart [data-count]')]
 a.equal(bars.length,24)
 const counts=bars.map(el=>Number(el.getAttribute('data-count')))
 a.equal(counts[23],3)
 a.equal(counts[21],2)
 a.equal(counts[0],1)
 a.equal(counts.reduce((sum,n)=>sum+n,0),6)
 a.equal(document.querySelector(".top-agents strong").textContent,"6")
 a.equal(document.querySelectorAll(".activity-panel .event").length,5)
})
