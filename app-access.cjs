'use strict'
const path=require('node:path')
const {execFile}=require('node:child_process')
const {auditInput,_internal:{validateText}}=require('./input.cjs')
const validId=id=>typeof id==='string'&&/^[0-9a-f]{64}$/.test(id)
function normalizeApps(value){
 if(value===null)return null
 if(!Array.isArray(value)||value.length>64)throw Error('Invalid application list. Select up to 64 running apps.')
 const seen=new Set()
 return value.map(app=>{
  if(!validId(app?.id)||seen.has(app.id)||typeof app.name!=='string'||!app.name.trim()||app.name.length>160)throw Error('Invalid application selection. Refresh running apps.')
  seen.add(app.id)
  return {id:app.id,name:app.name}
 })
}
function authorizeInput(client,r){
 const args=r.args
 if(client.inputApps===undefined||client.inputApps===null){
  if(args.appId!==undefined||args.elementId!==undefined||args.action==='inspect')throw Error('Select applications in Edit access before targeting controls.')
  return
 }
 const apps=normalizeApps(client.inputApps)
 if(!apps.length)throw Error('No running applications selected. Input denied.')
 if(!['windows','inspect','click','type'].includes(args.action))throw Error('Restricted input supports windows, inspect, click and type only.')
 const fields=['action','workspace']
 if(args.action!=='windows')fields.push('appId')
 if(['click','type'].includes(args.action))fields.push('elementId')
 if(args.action==='type')fields.push('text')
 if(Object.keys(args).some(key=>!fields.includes(key)))throw Error('Restricted input does not accept pointer coordinates, buttons or shortcuts.')
 if(args.action==='windows'){
  r.inputApps=apps
  return
 }
 const app=apps.find(a=>a.id===args.appId)
 if(!app)throw Error('Application denied. Use windows to list approved instances.')
 if(fields.includes('elementId')&&!validId(args.elementId))throw Error('Inspect the selected app first and provide an elementId.')
 if(args.action==='type')validateText(args.text)
 r.inputTarget=app
 r.inputDetail=app.name+' · '+(args.action==='click'?'Click control':auditInput('input',args))
}
function command(bin,platform=process.platform){
 if(platform==='linux')return ['python3',['-I',path.join(bin,'input-linux.py')]]
 if(platform==='win32')return [path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-File',path.join(bin,'input-win.ps1')]]
 if(platform==='darwin')return [path.join(bin,'input-mac'),[]]
 throw Error('Selected app control is unavailable on this platform.')
}
function nativeRequest(bin,payload,signal){
 signal?.throwIfAborted()
 const [file,args]=command(bin)
 return new Promise((resolve,reject)=>{
  const child=execFile(file,args,{signal,timeout:12000,killSignal:'SIGKILL',maxBuffer:1024*1024,windowsHide:true},(err,out)=>{
   if(signal?.aborted)return reject(signal.reason)
   if(err)return reject(Error('App control unavailable. Check accessibility support and the installed helper.'))
   try{
    const result=JSON.parse(out.replace(/^\uFEFF/,''))
    if(result.error)return reject(Error(String(result.error).slice(0,300)))
    resolve(result)
   }catch{reject(Error('Invalid application helper response.'))}
  })
  child.stdin?.on('error',()=>{}).end(JSON.stringify(payload)+'\n')
 })
}
function createAppAccess(bin,request=(args,signal)=>nativeRequest(bin,args,signal)){
 async function list(signal){
  const result=await request({action:'list'},signal)
  if(!Array.isArray(result.apps))throw Error('Application list unavailable.')
  const apps=result.apps.filter(a=>validId(a?.id)&&Number.isSafeInteger(a.pid)&&a.pid>0&&a.pid!==process.pid&&typeof a.name==='string'&&a.name.trim())
   .slice(0,256).map(a=>({name:a.name.slice(0,160),id:a.id,pid:a.pid}))
  const installed=Array.isArray(result.installed)?result.installed.filter(s=>typeof s==='string').slice(0,512).map(s=>s.slice(0,160)):[]
  return {apps,installed}
 }
 async function run(r){
  const {action,appId,elementId,text}=r.args,signal=r.abort.signal
  signal.throwIfAborted()
  if(action==='windows'){
   const {apps}=await list(signal)
   return {apps:apps.filter(a=>r.inputApps.some(approved=>approved.id===a.id)).map(({id,name})=>({id,name}))}
  }
  if(!r.inputTarget||r.inputTarget.id!==appId)throw Error('Application denied.')
  const result=await request({action,appId,elementId,text},signal)
  if(action==='inspect'&&Array.isArray(result.elements)){
   return {elements:result.elements.filter(e=>validId(e?.id)).slice(0,500).map(e=>({
    id:e.id,role:String(e.role||'').slice(0,80),name:String(e.name||'').slice(0,200),
    clickable:e.clickable===true,editable:e.editable===true
   }))}
  }
  if(['type','click'].includes(action)&&result.ok===true)return {ok:true}
  throw Error('Selected control unavailable. Inspect this application again.')
 }
 return {list,run}
}
function routeInput(r,api,globalInput){
 if(r.inputApps||r.inputTarget)return api.run(r)
 if(r.args.appId!==undefined||r.args.elementId!==undefined||r.args.action==='inspect')throw Error('Application denied.')
 return globalInput(r)
}
module.exports={routeInput,normalizeApps,authorizeInput,createAppAccess,command}
