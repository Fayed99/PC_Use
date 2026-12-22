const {test}=require('node:test')
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {Control}=require('../src/core/control.cjs')
const {input,auditInput}=require('../src/desktop/input.cjs')
const appId='a'.repeat(64),elementId='d'.repeat(64),other='b'.repeat(64)
const app={id:appId,name:'Editor'}
async function setup(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pc-scope-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const c=new Control(),w=await c.add(root)
 const config={name:'Example',rules:{[w.id]:{input:'allow',read:'allow'}},inputApps:[app],confirmAutomatic:true}
 const {id}=await c.save(config)
 c.pause(false)
 return {c,id,w,config,call:(action,params={})=>c.call(id,'input',{workspace:w.id,action,...params},'local')}
}
test('app restrictions survive edits, reloads and empty lists without falling back to global input',async t=>{
 const {c,id,w,config,call}=await setup(t)
 const {inputApps,...base}=config
 await c.save({...base,id})
 a.deepEqual(new Control(structuredClone(c.data)).client(id).inputApps,[app])
 await a.rejects(c.save({...base,id,inputApps:null}),/confirm/i)
 await a.rejects(c.save({...base,id,inputApps:[{id:'fake',name:'Example'}]}),/application/i)
 await c.save({...base,id,inputApps:[]})
 await a.rejects(call('click',{appId,elementId}),/denied|select/i)
 a.equal(c.permission(c.client(id),w.id,'read'),'allow')
 await c.save({...base,id,inputApps:null,confirmGlobalInput:true})
 a.equal(c.client(id).inputApps,null)
})
test('restricted input blocks global actions and wrong targets before approval or dispatch',async t=>{
 const {c,id,w,config,call}=await setup(t)
 let hits=0
 c.desktopInput=()=>{hits++}
 for(const action of ['shortcut','launch','focus','close','move','scroll','drag'])await a.rejects(call(action,{appId,elementId}),/restricted|selected/i)
 for(const args of [{},{appId:other,elementId},{appId},{appId,elementId,x:1,y:1},{appId,elementId,button:'right'}])await a.rejects(call('click',args))
 a.equal(hits,0)
 await c.save({...config,id,rules:{[w.id]:{input:'ask'}}})
 await a.rejects(call('inspect',{appId:other}),/denied/i)
 a.equal(c.pending().length,0)
 c.startTrust({id,minutes:15,tools:[[w.id,'input']]})
 await a.rejects(call('type',{appId:other,elementId,text:'secret'}),/denied/i)
 a.equal(hits,0)
})
test('only targeted actions reach the native adapter, with no text in the audit log',async t=>{
 const {c,call}=await setup(t)
 c.desktopInput=r=>r.inputTarget
 a.deepEqual(await call('inspect',{appId}),app)
 a.deepEqual(await call('type',{appId,elementId,text:'private text'}),app)
 a.ok(c.data.log[0].inputDetail.includes('Editor'))
 a.ok(!JSON.stringify(c.data.log).includes('private text'))
 a.ok(auditInput('input',{action:'inspect',appId}))
})
test('system-wide helpers block OS shortcuts before issuing any commands',async()=>{
 for(const keys of [['super','t'],['cmd','r'],['win','r'],['meta','tab'],['alt','tab'],['alt','f4'],['ctrl','alt','delete'],['shift','ctrl','f12']]){
  let ran=false
  await a.rejects(input({action:'shortcut',keys},{platform:'linux',env:{DISPLAY:':1'},runFile:async()=>{ran=true}}),/blocked/i)
  a.equal(ran,false)
 }
})
test('agent discovery hides other apps, installed names, process IDs and unexpected fields',async t=>{
 const {c,call}=await setup(t)
 const {createAppAccess}=require('../src/desktop/app-access.cjs')
 const api=createAppAccess('',async({action})=>action==='list'?{
  apps:[{...app,pid:101},{name:'Private',id:other,pid:102}],installed:['Other']
 }:{elements:[{id:elementId,role:'button',name:'Submit',clickable:true,password:'secret'}]})
 c.desktopInput=api.run
 a.deepEqual(await call('windows'),{apps:[app]})
 a.deepEqual(await call('inspect',{appId}),{elements:[{id:elementId,role:'button',name:'Submit',clickable:true,editable:false}]})
})
test('a stale or unavailable helper cannot fall back to the global keyboard',async t=>{
 const {c,call}=await setup(t)
 const {createAppAccess}=require('../src/desktop/app-access.cjs')
 const api=createAppAccess('',async()=>{throw Error('stale app')})
 const {routeInput}=require('../src/desktop/app-access.cjs')
 c.desktopInput=r=>routeInput(r,api,()=>a.fail('global input'))
 await a.rejects(call('type',{appId,elementId,text:'secret'}),/stale app/)
})
test('approval identifies the exact selected app, and removing its grant cancels a pending click',async t=>{
 const {c,call,id,config,w}=await setup(t)
 await c.save({...config,id,rules:{[w.id]:{input:'ask'}}})
 const {pending}=await call('click',{appId,elementId})
 a.equal(c.pending()[0].inputTarget,'Editor')
 await c.save({...config,id,inputApps:[]})
 await a.rejects(c.decide(pending,true),/expired|cancelled/i)
})
