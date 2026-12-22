const {test}=require('node:test'),a=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {Control}=require('../src/core/control.cjs')
const offline={mode:'restricted',backend:'bubblewrap',limits:{storageMB:32}}
const missing={mode:'restricted',backend:'docker',image:'pc-use-no-such-image:fixture',limits:{cpus:1,memoryMB:256,pids:32,storageMB:32}}
async function setup(t,sandbox){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pc-sbx-run-'))
 const c=new Control()
 t.after(()=>{c.pause(true);fs.rmSync(root,{recursive:true,force:true})})
 const w=await c.add(root)
 const config={name:'test',confirmAutomatic:true,rules:{[w.id]:{execute_command:'allow',terminal_start:'allow',schedule:'ask'}},sandbox}
 const {id}=await c.save(config)
 c.pause(false)
 const call=(op,args)=>c.call(id,op,{workspace:w.id,...args},'local')
 fs.writeFileSync(path.join(root,'input'),'sample')
 fs.writeFileSync(path.join(root,'.env'),'secret')
 return {c,config,call,root,w,id}
}
test('owner sandbox survives edits and rejects downgrades and invalid settings',async t=>{
 const {c,config,id,call}=await setup(t,missing)
 const {sandbox,...rest}=config
 await c.save({...rest,id})
 a.equal(c.client(id).sandbox.mode,'restricted')
 await a.rejects(call('terminal_start',{command:'echo hi',sandbox:false}),/weaken|disable/i)
 await a.rejects(c.save({...config,id,sandbox:{mode:'invalid'}}))
 await a.rejects(call('execute_command',{command:'echo wrong > escaped'}),/image|docker|runtime|context/i)
})
test('invalid persisted policy cannot dispatch commands',async t=>{
 const {c,id,call}=await setup(t,missing)
 c.client(id).sandbox={mode:'bad'}
 await a.rejects(call('execute_command',{command:'echo hi'}))
})
test('native commands do not inherit process credentials',async t=>{
 const {call}=await setup(t)
 const key='PC_USE_SANDBOX_SECRET'
 process.env[key]='secret-for-test'
 try{
  const r=await call('execute_command',{command:process.platform==='win32'?'echo %PC_USE_SANDBOX_SECRET%':'echo "$PC_USE_SANDBOX_SECRET"'})
  a.doesNotMatch(r.stdout,/secret-for-test/)
 }finally{delete process.env[key]}
})
test('offline commands and terminals see a private copy, disposable starts empty',{skip:process.platform!=='linux'},async t=>{
 const {c,root,id,config,call}=await setup(t,offline)
 const {spawnSync}=require('node:child_process')
 const probe=spawnSync('bwrap',['--unshare-all','--ro-bind','/','/','--','/bin/true'])
 if(probe.status!==0)return t.skip('Bubblewrap user namespaces unavailable')
 const command='cat input && test ! -e .env && echo changed > input && echo ok'
 const out=await call('execute_command',{command})
 a.equal(out.exitCode,0,out.stderr)
 a.equal(out.stdout,'sampleok\n')
 const {session}=await call('terminal_start',{command})
 let result
 for(let i=0;i<30;i++){
  result=await call('terminal_read',{session,waitMs:500})
  if(result.status!=='running')break
  await new Promise(r=>setTimeout(r,30))
 }
 a.equal(result.output,'sampleok\n')
 a.equal(fs.readFileSync(path.join(root,'input'),'utf8'),'sample')
 await c.save({...config,id,sandbox:{...offline,mode:'disposable'}})
 const empty=await call('execute_command',{command:'test ! -e input && echo clean'})
 a.equal(empty.stdout,'clean\n',empty.stderr)
})
