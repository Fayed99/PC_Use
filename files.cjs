const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const {execFile,spawn}=require('node:child_process')
const platform=({darwin:'mac',win32:'win'})[process.platform]||process.platform
const bin=process.resourcesPath&&__dirname.endsWith('app.asar')?path.join(process.resourcesPath,'bin'):path.join(__dirname,'bin',platform+'-'+process.arch)
const binary=path.join(bin,process.platform==='win32'?'files.exe':'files')
const key=crypto.randomBytes(32).toString('hex')
const block=[__dirname]
function unpack(out){
 if(!out)throw Error('File helper unavailable')
 const result=JSON.parse(out)
 if(result.error)throw Error(result.error)
 return result
}
async function workspace(folder,name,whole=false){
 const root=await fs.promises.realpath(folder)
 if(process.platform==='win32'&&!/^[A-Za-z]:\\/.test(root))throw Error('Choose a local drive.')
 if(!whole&&root===path.parse(root).root)throw Error('Use Whole computer to share a drive.')
 const {id,mount}=await worker({op:'inspect',root,path:'.',block})
 if(!whole&&mount)throw Error('Use Whole computer to share a volume root.')
 return {root,name:name||path.basename(root)||root,id:crypto.randomUUID(),identity:id,whole}
}
async function available(w){
 try{return (await worker({op:'inspect',root:w.root,path:'.',block})).id===w.identity}catch{return false}
}
function worker(request){
 return new Promise((resolve,reject)=>{
  const timeout=request.op==='inspect'?3000:['copy_file','move_file','extract_zip','compress_zip'].includes(request.op)?120000:request.op==='extract_document'?30000:12000
  const lim=request.limits||{}
  const peakMB=Math.max(16,Number(lim.textMB)||1,Number(lim.imageMB)||10,Number(lim.binaryMB)||4)
  const maxBuffer=Math.max(32,Math.ceil(peakMB*1.5)+8)*1024*1024
  const child=execFile(binary,[],{timeout,maxBuffer,windowsHide:true},(err,out)=>{
    try{if(err)throw Error('File worker timed out or stopped');resolve(unpack(out))}catch(e){reject(e)}
  })
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(request))
 })
}
async function runCommand(w,{command,cwd='.',timeoutMs=30000},signal){
 if(typeof command!=='string'||!command.trim()||command.length>8192)throw Error('Provide a command up to 8192 characters.')
 const resolved=await worker({op:'resolve_cwd',root:w.root,id:w.identity,path:cwd||'.',block})
 signal?.throwIfAborted()
 const ms=Math.max(1000,Math.min(120000,Number(timeoutMs)||30000))
 const maxBytes=256*1024
 const shell=process.platform==='win32'?process.env.ComSpec||'cmd.exe':'/bin/sh'
 const args=process.platform==='win32'?['/d','/s','/c',command]:['-c',command]
 return new Promise((resolve,reject)=>{
  let stdout='',stderr='',total=0,truncated=false,timedOut=false,settled=false
  const child=spawn(shell,args,{cwd:resolved.cwd,windowsHide:true,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']})
  const finish=res=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',killTree);resolve(res)}
  const killTree=()=>{
   try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL')}catch{try{child.kill('SIGKILL')}catch{}}
  }
  signal?.addEventListener('abort',killTree,{once:true})
 const timer=setTimeout(()=>{timedOut=true;killTree()},ms)
  const collect=(which,chunk)=>{
   if(total>=maxBytes){truncated=true;return}
   const room=maxBytes-total
   const slice=chunk.length>room?chunk.subarray(0,room):chunk
   if(chunk.length>room)truncated=true
   total+=slice.length
   if(which==='out')stdout+=slice.toString('utf8')
   else stderr+=slice.toString('utf8')
  }
  child.stdout.on('data',c=>collect('out',c))
  child.stderr.on('data',c=>collect('err',c))
  child.on('error',err=>{if(settled)return;settled=true;clearTimeout(timer);reject(Error('Could not start command: '+err.message))})
  child.on('close',(code,signal)=>finish({exitCode:code??(signal?128:1),signal:signal||undefined,stdout,stderr,timedOut,truncated,cwd:cwd||'.'}))
 })
}
async function helper(w,args,trash){
 const stage='.folderport-'+crypto.randomUUID()
 const request={...args,root:w.root,id:w.identity,block,key,stage,nativeTrash:process.platform==='linux'&&!trash}
 const result=await worker(request)
 if(!result.staged)return result
 const target=path.join(w.root,args.path),dir=path.join(path.dirname(target),stage),item=path.join(dir,path.basename(target))
 const recovery={...request,parent:result.parent,stageID:result.stageID}
 try{
  await worker({...recovery,op:'verify'})
  if(await fs.promises.realpath(item)!==item)throw Error()
  await trash(item)
 }catch{
  try{await worker({...recovery,op:'restore'})}
  catch{throw Error('Trash failed. Check the hidden recovery folder '+stage)}
  throw Error('Trash unavailable. File restored.')
 }
 // Keep the empty stage for native Restore, which targets this directory.
 return {trashed:true}
}
module.exports={helper,runCommand,workspace,available,block}
