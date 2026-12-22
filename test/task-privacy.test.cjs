const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {workspace}=require('../src/files/files.cjs')
const {Tasks,output}=require('../src/execution/tasks.cjs')

test('Tasks redacts sensitive command and display labels in start/list/read/output and does not retain plaintext command, while preserving execution and stdout/stderr',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-task-priv-'))

 const win=process.platform==='win32'
 if(win)fs.writeFileSync(path.join(dir,'emit.cjs'),'process.stdout.write("out-ok\\n");process.stderr.write("err-ok\\n")\n')
 const nodeExe=process.execPath.includes(' ')?'node':process.execPath
 const shell=win?'cmd':'sh'
 const w=await workspace(dir,'Work')
 const tasks=new Tasks()
 t.after(async()=>{
  tasks.clear(()=>true)
  await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:8})
 })

 const fakeSecret='FAKE_API_TOKEN=synth_not_real_99887766'
 const cmd=win
  ?`set ${fakeSecret} && ${nodeExe} emit.cjs`
  :`${fakeSecret} sh -c 'printf "out-ok\\n"; printf "err-ok\\n" >&2'`
 const req={
  op:'terminal_start',
  id:'client-1',
  channel:'ch-1',
  client:'Assistant Bearer synth_client_tok_123',
  workspace:'Folder API_KEY=synth_folder_key_456',
  w,
  args:{workspace:w.id,cwd:'.',command:cmd,shell}
 }

 const started=await tasks.run(req)
 a.equal(started.command,'[REDACTED]')
 a.equal(started.client,'[REDACTED]')
 a.equal(started.folder,'[REDACTED]')

 // Long-lived task object must not retain plaintext command or sensitive labels
 const stored=tasks.items.get(started.session)
 a.ok(stored)
 a.equal(stored.command,'[REDACTED]')
 a.equal(stored.client,'[REDACTED]')
 a.equal(stored.folder,'[REDACTED]')
 a.equal(String(stored.command).includes('synth_not_real_99887766'),false)

 // list() returns redacted metadata
 const listed=tasks.list({id:'client-1',channel:'ch-1',args:{workspace:w.id}})
 a.equal(listed.length,1)
 a.equal(listed[0].command,'[REDACTED]')
 a.equal(listed[0].client,'[REDACTED]')
 a.equal(listed[0].folder,'[REDACTED]')

 // read and output() return redacted metadata while preserving exact stdout/stderr
 const readRes=await tasks.run({
  op:'terminal_read',
  id:'client-1',
  channel:'ch-1',
  args:{workspace:w.id,session:started.session,cursor:0,waitMs:2000}
 })
 a.equal(readRes.command,'[REDACTED]')
 a.equal(readRes.client,'[REDACTED]')
 a.equal(readRes.folder,'[REDACTED]')

 let finalOut=output(stored,0)
 for(let i=0;i<20&&finalOut.status==='running';i++){
  await new Promise(r=>setTimeout(r,25))
  finalOut=output(stored,0)
 }
 a.equal(finalOut.command,'[REDACTED]')
 a.equal(finalOut.client,'[REDACTED]')
 a.equal(finalOut.folder,'[REDACTED]')
 a.equal(finalOut.exitCode,0)
 a.match(finalOut.output,/out-ok/)
 a.match(finalOut.output,/err-ok/)

 // Benign command and labels remain unredacted
 const benignCmd=win?'echo plain-ok':'printf "plain-ok"'
 const benign=await tasks.run({
  op:'terminal_start',
  id:'client-1',
  channel:'ch-1',
  client:'Plain assistant',
  workspace:'Docs',
  w,
  args:{workspace:w.id,cwd:'.',command:benignCmd,shell}
 })
 a.equal(benign.command,benignCmd)
 a.equal(benign.client,'Plain assistant')
 a.equal(benign.folder,'Docs')
 const clean=tasks.items.get(benign.session)
 if(clean.status==='running')await require('node:events').once(clean.child,'close',{signal:AbortSignal.timeout(10000)})
 a.equal(clean.exitCode,0)
 a.match(clean.output,/plain-ok/)
})

test('output() and Tasks.list() always redact sensitive metadata across platforms',()=>{
 const tasks=new Tasks()
 const task={
  session:'s1',
  id:'client-1',
  channel:'ch-1',
  workspace:'ws-1',
  client:'Bot TOKEN=synth_cross_123456',
  folder:'Dir SECRET=synth_dir_654321',
  command:'API_KEY=synth_cmd_987654 echo ok',
  child:{pid:1234},
  started:1000,
  ended:1001,
  status:'exited',
  exitCode:0,
  cursor:2,
  output:'ok',
  listeners:new Set()
 }
 tasks.items.set('s1',task)

 const listed=tasks.list()
 a.equal(listed[0].command,'[REDACTED]')
 a.equal(listed[0].client,'[REDACTED]')
 a.equal(listed[0].folder,'[REDACTED]')

 const out=output(task,0)
 a.equal(out.command,'[REDACTED]')
 a.equal(out.client,'[REDACTED]')
 a.equal(out.folder,'[REDACTED]')
 a.equal(out.output,'ok')
})
