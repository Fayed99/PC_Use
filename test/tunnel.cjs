const {test}=require('node:test'),a=require('node:assert/strict')
const {EventEmitter,once}=require('node:events'),{PassThrough}=require('node:stream')
const {Control}=require('../src/core/control.cjs'),{QuickTunnel,verify}=require('../src/connectivity/tunnel.cjs')

function fixture(t){
 const control=new Control()
 control.data.clients.push({id:'one',name:'Test',rules:{},volumes:[]})
 const child=new EventEmitter()
 child.stderr=new PassThrough()
 child.pid=1234
 child.exitCode=null
 child.kill=()=>{child.exitCode=0;child.emit('exit',0)}
 const tunnel=new QuickTunnel(control,'fixture',()=>{},{
  dns:async()=>{},
  launch:(_,args)=>{
   child.url=args.at(-1)
   child.emit('launch')
   return child
  },
  probe:(origin,marker,signal)=>verify(origin,marker,signal,(url,init)=>fetch(url.replace(origin,child.url),init))
 })
 t.after(()=>tunnel.stop())
 return {tunnel,child,control}
}
test('cancel or lose a tunnel during startup without leaving a listener',async t=>{
 for(const stop of [true,false]){
  const {tunnel,child}=fixture(t)
  const launched=once(child,'launch')
  const result=tunnel.pair('one')
  await launched
  await a.rejects(tunnel.pair('one'),/already/)
  if(stop)tunnel.stop();else child.kill()
  await a.rejects(result,/canceled|stopped/)
  a.equal(tunnel.state.phase,stop?'off':'error')
  await a.rejects(fetch(child.url))
 }
})
test('verify, reissue, isolate addresses, and shut down on child exit',async t=>{
 const {tunnel,child,control}=fixture(t)
 control.data.origin='https://proxy.example'
 const launched=once(child,'launch')
 const result=tunnel.pair('one')
 await launched
 child.stderr.write('https://other.example\n| https://demo-test.try')
 child.stderr.write('cloudflare.com  |\n')
 const first=await result
 a.equal(first.address,'https://demo-test.trycloudflare.com/mcp')
 a.equal(control.data.origin,'https://proxy.example')
 a.equal(tunnel.state.phase,'ready')
 const next=await tunnel.pair('one')
 a.ok(first.secret!==next.secret)
 a.ok(!JSON.stringify([control.data,tunnel.state]).includes(next.secret))
 child.kill()
 a.equal(tunnel.state.phase,'error')
 a.equal(tunnel.state.origin,'')
 await a.rejects(fetch(child.url))
})
