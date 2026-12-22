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
