const {test}=require('node:test')
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {input,auditInput}=require('../src/desktop/input.cjs')
const {Control}=require('../src/core/control.cjs')
const linux=process.platform==='linux'
test('web launches validate URLs, prefer desktop handlers, and omit secrets from diagnostics',async()=>{
 const calls=[],warnings=[]
 const deps={platform:'linux',env:{DISPLAY:':8',API_TOKEN:'secret'},session:async()=>({DISPLAY:':8'}),
  warn:m=>warnings.push(m),spawnApp:async(bin,opts)=>{
   calls.push([bin,opts])
   if(bin!=='firefox')throw Error('stderr contains secret')
  }}
 const args={action:'launch',app:'browser',url:'https://example.org/?key=secret'}
 for(const url of ['file:///etc/passwd','javascript:alert(1)','https://a:b@example.org','--new-window','https://a\nb']){
  await a.rejects(input({...args,url},deps),/URL/)
 }
 await a.rejects(input({...args,app:'files'},deps),/URL/)
 a.equal(calls.length,0)
 await input(args,deps)
 a.deepEqual(calls.map(x=>x[0]),['xdg-open','gio','firefox'])
 a.deepEqual(calls[2][1].args,[args.url])
 a.equal(calls[2][1].env.API_TOKEN,undefined)
 a.ok(warnings.length)
 a.doesNotMatch(JSON.stringify(warnings)+auditInput('input',args),/secret/)
})
test('standalone desktop commands require both grants and enforce sandbox and selected apps',{skip:!linux},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pc-gui-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const c=new Control(),w=await c.add(root),workspace=w.id
 const rules={input:'ask',terminal_start:'allow',execute_command:'allow'}
 const cfg={name:'GUI',inputApps:null,confirmGlobalInput:true,confirmAutomatic:true,rules:{[workspace]:rules}}
 const {id}=await c.save(cfg)
 c.pause(false)
 const seen=[]
 c.desktopInput=async r=>{seen.push(r.args);return {binary:'firefox',ok:true}}
 const call=(op,args)=>c.call(id,op,{workspace,...args},'local')
 const {pending}=await call('terminal_start',{command:'firefox'})
 a.ok(pending);a.equal(seen.length,0)
 await c.decide(pending,true)
 a.equal(seen[0].app,'firefox')
 a.equal(c.tasks.list()[0].status,'exited')
 rules.input='allow'
 await c.save({...cfg,id})
 const result=await call('execute_command',{command:'xdg-open https://example.org'})
 a.equal(result.exitCode,0)
 a.equal(seen[1].url,'https://example.org/')
 await c.save({...cfg,id,inputApps:[]})
 await a.rejects(call('terminal_start',{command:'firefox'}),/selected|denied/i)
 await c.save({...cfg,id,sandbox:{mode:'restricted',backend:'bubblewrap'}})
 await a.rejects(call('input',{action:'launch',app:'firefox'}),/sandbox/i)
 rules.input='off'
 await c.save({...cfg,id,sandbox:{mode:'native'}})
 await a.rejects(call('execute_command',{command:'firefox'}),/denied/i)
 a.equal(seen.length,2)
})
test('shell syntax, sandboxed requests and custom environments never enter the desktop shortcut',{skip:!linux},()=>{
 const {desktopCommand}=require('../src/desktop/launch.cjs')
 for(const command of ['firefox &','firefox; echo ok','firefox --profile test','xdg-open /tmp/test','xdg-open "$(echo foo)"','cd project && firefox','/tmp/firefox','xdg-open https://example.com?a=b&c=d']){
  a.equal(desktopCommand({command}),undefined)
 }
 for(const opts of [{sandbox:true},{env:{DISPLAY:':2'}},{shell:'cmd'}])a.equal(desktopCommand({command:'firefox',...opts}),undefined)
 a.equal(desktopCommand({command:"xdg-open 'https://example.org/?a=1&b=2'"}).url,'https://example.org/?a=1&b=2')
})
test('early failure, lost session, abort and missing handlers are reported without raw arguments',async()=>{
 const log=[]
 const deps={platform:'linux',session:async()=>({WAYLAND_DISPLAY:'wayland-1'}),warn:s=>log.push(s),spawnApp:async()=>{throw Object.assign(Error('secret'),{code:'EXIT',exitCode:1})}}
 const args={action:'launch',app:'firefox',url:'https://example.org/secret'}
 await a.rejects(input(args,deps),/exit 1/)
 await a.rejects(input(args,{...deps,session:async()=>{throw Error('secret')}}),/active Linux desktop/)
 await a.rejects(input(args,{...deps,spawnApp:async()=>{throw Object.assign(Error('secret'),{code:'ENOENT'})}}),/No installed/)
 a.doesNotMatch(log.join(' '),/secret|example.org/)
 const ac=new AbortController()
 await a.rejects(input(args,{...deps,signal:ac.signal,session:async()=>{ac.abort();return {DISPLAY:':1'}}}),/abort/i)
})
test('commandEnv inherits verified Linux desktop session vars without leaking secrets',async()=>{
 const {commandEnv}=require('../src/desktop/launch.cjs')
 const session=async()=>({
  DISPLAY:':0',
  WAYLAND_DISPLAY:'wayland-1',
  XDG_RUNTIME_DIR:'/run/user/1000',
  DBUS_SESSION_BUS_ADDRESS:'unix:path=/run/user/1000/bus',
  XAUTHORITY:'/home/user/.Xauthority',
  XDG_SESSION_TYPE:'wayland',
  XDG_CURRENT_DESKTOP:'Hyprland',
 })
 const hostEnv={PATH:'/usr/bin:/bin',HOME:'/home/user',USER:'user',API_TOKEN:'secret-1',AWS_SECRET_ACCESS_KEY:'secret-2',DISPLAY:'attacker:9'}
 const env=await commandEnv({platform:'linux',hostEnv,session})
 a.equal(env.DISPLAY,':0')
 a.equal(env.WAYLAND_DISPLAY,'wayland-1')
 a.equal(env.XDG_RUNTIME_DIR,'/run/user/1000')
 a.equal(env.DBUS_SESSION_BUS_ADDRESS,'unix:path=/run/user/1000/bus')
 a.equal(env.XAUTHORITY,'/home/user/.Xauthority')
 a.equal(env.XDG_SESSION_TYPE,'wayland')
 a.equal(env.XDG_CURRENT_DESKTOP,'Hyprland')
 a.equal(env.API_TOKEN,undefined)
 a.equal(env.AWS_SECRET_ACCESS_KEY,undefined)
 const withOverride=await commandEnv({platform:'linux',hostEnv,overrides:{DISPLAY:':9',CUSTOM:'ok'},session})
 a.equal(withOverride.DISPLAY,':9')
 a.equal(withOverride.CUSTOM,'ok')
 a.equal(withOverride.WAYLAND_DISPLAY,'wayland-1')
 const headless=await commandEnv({platform:'linux',hostEnv,session:async()=>{throw Error('no session')}})
 a.equal(headless.PATH,'/usr/bin:/bin')
 a.equal(headless.DISPLAY,undefined)
 a.equal(headless.WAYLAND_DISPLAY,undefined)
 a.equal(headless.API_TOKEN,undefined)
 const nonLinux=await commandEnv({platform:'darwin',hostEnv,session:async()=>{throw Error('should not be called')}})
 a.equal(nonLinux.PATH,'/usr/bin:/bin')
 a.equal(nonLinux.DISPLAY,undefined)
})
test('native runCommand and terminal_start inherit verified Linux desktop session while keeping sandboxes scrubbed',{skip:!linux},async t=>{
 const {workspace,runCommand}=require('../src/files/files.cjs')
 const {Tasks}=require('../src/execution/tasks.cjs')
 const {EventEmitter}=require('node:events')
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-cmd-env-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'Temp')
 const verifiedSession=async()=>({
  DISPLAY:':0',
  WAYLAND_DISPLAY:'wayland-1',
  XDG_RUNTIME_DIR:'/run/user/1000',
  DBUS_SESSION_BUS_ADDRESS:'unix:path=/run/user/1000/bus',
  XAUTHORITY:'/home/user/.Xauthority',
 })
 const prevSecret=process.env.PC_USE_CMD_ENV_SECRET
 process.env.PC_USE_CMD_ENV_SECRET='top-secret'
 t.after(()=>{
  if(prevSecret===undefined)delete process.env.PC_USE_CMD_ENV_SECRET
  else process.env.PC_USE_CMD_ENV_SECRET=prevSecret
 })
 let captured
 const fakeSpawn=(exe,args,opts)=>{
  captured={exe,args,opts}
  const child=new EventEmitter()
  child.pid=999998
  child.stdout=new EventEmitter()
  child.stderr=new EventEmitter()
  child.kill=()=>{}
  process.nextTick(()=>{
   child.stdout.emit('data',Buffer.from('ok'))
   child.emit('close',0,null)
  })
  return child
 }
 await runCommand(w,{command:'env'},undefined,{platform:'linux',spawn:fakeSpawn,session:verifiedSession})
 a.equal(captured.opts.env.DISPLAY,':0')
 a.equal(captured.opts.env.WAYLAND_DISPLAY,'wayland-1')
 a.equal(captured.opts.env.XDG_RUNTIME_DIR,'/run/user/1000')
 a.equal(captured.opts.env.DBUS_SESSION_BUS_ADDRESS,'unix:path=/run/user/1000/bus')
 a.equal(captured.opts.env.XAUTHORITY,'/home/user/.Xauthority')
 a.equal(captured.opts.env.PC_USE_CMD_ENV_SECRET,undefined)
 await runCommand(w,{command:'env',sandbox:true},undefined,{platform:'linux',findBwrap:()=>'/usr/bin/bwrap',spawn:fakeSpawn,session:verifiedSession})
 a.deepEqual(captured.opts.env,{PATH:'/usr/bin:/bin'})
 const tasks=new Tasks({session:verifiedSession})
 const started=await tasks.start({
  id:'c1',channel:'local',client:'Bot',workspace:'Temp',w,policy:{mode:'native'},
  args:{command:'printf "%s|%s|%s|%s|%s|%s\\n" "$DISPLAY" "$WAYLAND_DISPLAY" "$XDG_RUNTIME_DIR" "$DBUS_SESSION_BUS_ADDRESS" "$XAUTHORITY" "$PC_USE_CMD_ENV_SECRET"',shell:'sh'}
 })
 const res=await tasks.run({id:'c1',channel:'local',op:'terminal_read',args:{workspace:w.id,session:started.session,waitMs:2000}})
 a.equal(res.output.trim(),':0|wayland-1|/run/user/1000|unix:path=/run/user/1000/bus|/home/user/.Xauthority|')
})
