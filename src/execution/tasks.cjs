const {spawn,execFile}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {helper}=require('../files/files.cjs')
const {redact}=require('../core/credential-guard.cjs')
const {commandEnv}=require('../desktop/launch.cjs')
const windows=process.platform==='win32'
const capacity=262144
const owns=(t,r)=>t.id===r.id&&t.channel===r.channel&&t.workspace===r.args.workspace
function summary(t){
 const {session,client,folder,command,status,started,ended,exitCode}=t
 return {session,client:redact(client),folder:redact(folder),command:redact(command),status,started,ended,exitCode,pid:t.child.pid}
}
function output(t,cursor=0){
 const start=t.cursor-t.output.length
 return {...summary(t),cursor:t.cursor,truncated:cursor<start,output:t.output.slice(Math.max(0,cursor-start))}
}
class Tasks{
 items=new Map()
 constructor(opts={}){
  this.session=opts.session
 }
 runningCount(){
  return [...this.items.values()].filter(t=>t.status==='running').length
 }
 list(r){
  return [...this.items.values()].filter(t=>!r||owns(t,r)).map(summary)
 }
 get(r){
  const t=this.items.get(r.args.session)
  if(!t||!owns(t,r))throw Error('Unknown terminal')
  return t
 }
 clear(matches){
  for(const [key,t] of this.items)if(matches(t)){this.stop(key);this.items.delete(key)}
 }
 stop(key,status='cancelled'){
  const t=this.items.get(key)
  if(!t||t.status!=='running')return false
  const pid=t.child.pid
  if(pid){
   if(windows)execFile(process.env.SystemRoot+'\\System32\\taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:5000},err=>{if(err)t.child.kill()})
   else try{process.kill(-pid,'SIGKILL')}catch{t.child.kill()}
  }
  t.finish(status)
  return true
 }
 async run(r){
  const a=r.args
  if(r.op==='terminal_start')return this.start(r)
  if(r.op==='terminal_list')return {sessions:this.list(r)}
  const t=this.get(r)
  if(r.op==='terminal_cancel')return {cancelled:this.stop(t.session)}
  if(r.op==='terminal_input'){
   if(t.status!=='running'||!t.child.stdin.writable)throw Error('Terminal closed')
   if(t.child.stdin.writableLength>65536)throw Error('Input buffer full')
   if(a.eof)t.child.stdin.end(a.input)
   else t.child.stdin.write(a.input)
   return {sent:true}
  }
  if(a.cursor>t.cursor)throw Error('Invalid cursor')
  if(a.waitMs&&t.status==='running'&&(a.cursor||0)===t.cursor){
   await new Promise(resolve=>{
    const wake=()=>{clearTimeout(timer);t.listeners.delete(wake);resolve()}
    const timer=setTimeout(wake,Math.min(a.waitMs,5000))
    t.listeners.add(wake)
   })
  }
  return output(t,a.cursor)
 }
 completedLaunch(r,output){
  // Keep a readable receipt, never a cancellable handle to the user's GUI.
  if(this.items.size>=32){
   const old=[...this.items.values()].find(t=>t.status!=='running')
   this.items.delete(old.session)
  }
  const t={session:randomUUID(),id:r.id,channel:r.channel,workspace:r.w.id,
   client:redact(r.client),folder:redact(r.workspace),command:r.inputDetail,
   status:'exited',exitCode:0,started:Date.now(),ended:Date.now(),
   output,cursor:output.length,child:{pid:null}}
  this.items.set(t.session,t)
  return summary(t)
 }
 async start(r){
  const {cwd='.',command,shell=windows?'cmd':'sh',env={},timeoutMs=3600000,sandbox=false}=r.args
  const resolved=await helper(r.w,{op:'resolve_cwd',path:cwd})
  if(r.cancelled)throw Error('Permissions changed')
  if(this.runningCount()>=8)throw Error('Eight terminals already running')
  if(this.items.size>=32){
   const old=[...this.items.values()].find(t=>t.status!=='running')
   this.items.delete(old.session)
  }
  const shells=windows?{cmd:process.env.ComSpec,powershell:process.env.SystemRoot+'\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'}:{sh:'/bin/sh',bash:'/bin/bash',zsh:'/bin/zsh'}
  const isolated=await require('./sandbox.cjs').prepare(r.w,r.args,r.policy,r.abort?.signal)
  if(!isolated&&(!Object.hasOwn(shells,shell)||!shells[shell]))throw Error('Shell unavailable')
  let exe=shells[shell],args=shell==='cmd'?['/d','/s','/c',command]:shell==='powershell'?['-NoProfile','-Command',command]:['-c',command]
  // Do not pass the desktop process's cloud credentials and agent tokens to shells.
  let environment
  if(!isolated&&!sandbox){
   environment=await commandEnv({hostEnv:process.env,overrides:env,session:this.session})
   if(r.cancelled)throw Error('Permissions changed')
  }
  if(isolated){
   if(r.cancelled||this.runningCount()>=8){
    await isolated.cleanup()
    throw Error('Session cancelled or terminal limit reached.')
   }
   exe=isolated.exe;args=isolated.args
  }else if(sandbox){
   if(process.platform!=='linux'||r.w.whole)throw Error('Sandbox requires a Linux folder workspace')
   const fs=require('node:fs')
   args=['--unshare-all','--die-with-parent','--new-session','--clearenv','--setenv','PATH','/usr/bin:/bin','--setenv','HOME','/tmp',
    ...Object.entries(env).flatMap(([k,v])=>['--setenv',k,v]),
    ...['/usr','/bin','/lib','/lib64'].filter(p=>fs.existsSync(p)).flatMap(p=>['--ro-bind',p,p]),
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--bind',resolved.cwd,'/work','--chdir','/work',exe,...args]
   exe='/usr/bin/bwrap'
  }
  let child
  try{
   child=spawn(exe,args,{cwd:isolated?.cwd||resolved.cwd,env:isolated?.env||(sandbox?{PATH:'/usr/bin:/bin'}:environment),windowsHide:true,detached:!windows,stdio:'pipe'})
  }catch(e){await isolated?.cleanup();throw e}
  const t={session:randomUUID(),id:r.id,channel:r.channel,workspace:r.w.id,folder:redact(r.workspace),client:redact(r.client),command:redact(command),child,
   started:Date.now(),status:'running',cursor:0,output:'',listeners:new Set()}
  this.items.set(t.session,t)
  const wake=()=>{for(const fn of t.listeners)fn()}
  const timer=setTimeout(()=>this.stop(t.session,'timed out'),Math.min(timeoutMs,86400000))
  t.finish=(status,exitCode)=>{
   if(t.status!=='running')return
   clearTimeout(timer)
   if(isolated)void isolated.cleanup().catch(()=>{t.status='cleanup failed';wake()})
   Object.assign(t,{status,exitCode,ended:Date.now()})
   wake()
  }
  child.stdin.on('error',()=>{})
  for(const stream of [child.stdout,child.stderr])stream.setEncoding('utf8').on('data',chunk=>{
   t.cursor+=chunk.length
   t.output=(t.output+chunk).slice(-capacity)
   wake()
  })
  child.once('close',code=>t.finish('exited',code))
  await new Promise((resolve,reject)=>{
   child.once('spawn',resolve)
   child.once('error',()=>{t.finish('failed');reject(Error('Unable to launch shell or sandbox'))})
  })
  return summary(t)
 }
}
module.exports={Tasks,output}
