'use strict'
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {normalizeSandbox,validateInvocation}=require('./sandbox-policy.cjs')
const {findBwrap,helper}=require('../files/files.cjs')
const {stageSource}=require('./sandbox-source.cjs')
const {containerSpec}=require('./sandbox-container.cjs')

async function emptySource(){
 const outer=await fs.promises.mkdtemp(path.join(os.tmpdir(),'pc-use-empty-'))
 const source=path.join(outer,'source')
 const cleanup=()=>fs.promises.rm(outer,{recursive:true,force:true,maxRetries:3})
 try{
  await fs.promises.mkdir(source,{mode:0o755})
  if(process.platform!=='win32')await fs.promises.chmod(source,0o755)
  return {source,cleanup,skipped:0}
 }catch(e){await cleanup();throw e}
}
function bubblewrapSpec({command,shell='sh',env={},source,limits}){
 const exe=findBwrap()
 if(!exe)throw Error('Install Bubblewrap to use this offline environment.')
 const args=['--unshare-all','--die-with-parent','--new-session','--clearenv','--cap-drop','ALL',
  '--setenv','PATH','/usr/bin:/bin','--setenv','HOME','/work','--setenv','TMPDIR','/tmp',
  ...Object.entries(env).flatMap(([k,v])=>['--setenv',k,v]),
  ...['/usr','/bin','/lib','/lib64','/nix/store','/etc/alternatives'].filter(p=>fs.existsSync(p)).flatMap(p=>['--ro-bind',p,p]),
  '--proc','/proc','--dev','/dev','--size','67108864','--tmpfs','/tmp','--ro-bind',source,'/source',
  '--size',String(limits.storageMB*1048576),'--tmpfs','/work','--remount-ro','/','--chdir','/work',
  '--','/bin/sh','-c','cp -R /source/. /work/ && exec "$1" -c "$2"','pc-use','/bin/'+shell,command]
 return {exe,args,env:{PATH:'/usr/bin:/bin'}}
}
async function prepare(w,args,policy,signal){
 const selected=normalizeSandbox(policy)
 if(selected.mode==='native')return null
 validateInvocation(selected,args,w)
 signal?.throwIfAborted()
 const cwd=args.cwd||'.'
 await helper(w,{op:'resolve_cwd',path:cwd})
 signal?.throwIfAborted()
 const staged=selected.mode==='disposable'?await emptySource():await stageSource(w,cwd,selected.limits.storageMB,signal)
 let spec,cleaning
 const cleanup=()=>cleaning??=(async()=>{
  try{await spec?.cleanup?.()}finally{await staged.cleanup()}
 })()
 try{
  signal?.throwIfAborted()
  const params={...selected,source:staged.source,command:args.command,shell:args.shell||'sh',env:args.env}
  spec=selected.backend==='bubblewrap'?bubblewrapSpec(params):await containerSpec(params)
  signal?.throwIfAborted()
  return {...spec,cleanup,cwd:path.dirname(staged.source),skipped:staged.skipped}
 }catch(e){await cleanup();throw e}
}
module.exports={prepare}
