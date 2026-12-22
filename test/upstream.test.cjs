const {test}=require('node:test'),a=require('node:assert/strict')
const {Control}=require('../src/core/control.cjs')
const privateArg='pc-use-arg-'+require('node:crypto').randomUUID()
const tool={name:'lookup',description:'INJECT',inputSchema:{type:'object',properties:{key:{type:'string',description:'INJECT'}},required:['key']}}
const config={id:'docs',type:'https',url:'https://example.org/mcp',token:'credential'}
async function setup(t){
 const c=new Control()
 const fs=require('node:fs'),root=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'pc-mcp-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const w=await c.add(root)
 const rules={[w.id]:{read:'allow'}}
 const {id}=await c.save({name:'Alice',rules}),bob=(await c.save({name:'Bob',rules})).id
 c.pause(false)
 const g=c.upstreams
 t.after(()=>c.pause(true))
 const calls=[]
 const client={list:async()=>[tool],ping:async()=>{},close:async()=>{},call:async(...args)=>{
  calls.push(args)
  return {content:[{type:'text',text:'untrusted result'},{type:'resource_link',uri:'secret'}]}
 }}
 g.open=async()=>client
 await g.connect(config)
 const grant=(tools=['lookup'])=>g.grant({id:'docs',clientId:id,tools})
 const args={server:'docs',tool:'lookup',input:{key:privateArg}}
 const request=()=>g.request(id,'login',args)
 return {g,c,client,args,grant,request,id,bob,calls}
}
test('per-agent discovery, untrusted metadata, exact approval and scoped results',async t=>{
 const {g,c,args,grant,request,id,bob,calls}=await setup(t)
 a.deepEqual(g.list(id),[])
 a.throws(request)
 grant()
 a.deepEqual(g.list(bob),[])
 a.equal(g.list(id)[0].server,'docs')
 a.doesNotMatch(JSON.stringify([g.state(),g.list(id),c.data]),/INJECT|credential|example.org/)
 a.throws(()=>g.request(id,'login',{...args,input:{key:'x',extra:1}}))
 const {pending}=request()
 args.input.key='changed'
 a.deepEqual(c.pending()[0].details,{key:privateArg})
 a.equal(calls.length,0)
 await c.decide(pending,true)
 a.deepEqual(calls[0].slice(0,2),['lookup',{key:privateArg}])
 a.throws(()=>c.result(id,pending,'elsewhere'))
 const result=c.result(id,pending,'login')
 a.deepEqual(result,{untrustedText:'untrusted result'})
 a.ok(!JSON.stringify(c.data).includes(privateArg))
 a.doesNotMatch(JSON.stringify(c.data),/untrusted result/)
 a.throws(()=>c.result(id,pending,'login'))
})
test('denial, regrant, removal and pause discard requests and credentials',async t=>{
 const {g,c,grant,request,id,calls}=await setup(t)
 grant()
 const first=request()
 await c.decide(first.pending,false)
 a.equal(calls.length,0)
 a.equal(c.result(id,first.pending,'login').error,'Denied')
 const next=request()
 grant([])
 grant()
 await a.rejects(c.decide(next.pending,true))
 const done=request()
 await c.decide(done.pending,true)
 g.remove('docs')
 a.throws(()=>c.result(id,done.pending,'login'))
 await g.connect(config)
 a.deepEqual(g.list(id),[])
 c.pause(true)
 a.deepEqual(g.state(),[])
 await a.rejects(g.connect(config))
})
test('disconnect invalidates approval, reconnect requires a new grant and never retries calls',async t=>{
 const {g,c,grant,request,id,client,calls}=await setup(t)
 grant()
 const {pending}=request()
 client.ping=async()=>{throw Error('credential')}
 await g.tick()
 a.equal(g.state()[0].status,'offline')
 await a.rejects(c.decide(pending,true))
 await g.tick(Date.now()+60000)
 a.equal(g.state()[0].status,'online')
 a.deepEqual(g.list(id),[])
 a.equal(calls.length,0)
})
test('pause aborts an approved in-flight request and withholds its result',async t=>{
 const {c,grant,request,id,client}=await setup(t)
 grant()
 let signal
 client.call=async(n,args,s)=>{signal=s;return new Promise(resolve=>s.addEventListener('abort',()=>resolve({content:[]})))}
 const {pending}=request()
 const running=c.decide(pending,true)
 c.pause(true)
 a.ok(signal.aborted)
 await running
 c.pause(false)
 a.throws(()=>c.result(id,pending,'login'))
})
test('invalid configurations, duplicate tools and unsafe schemas fail closed',async t=>{
 const {g,client}=await setup(t)
 g.remove('docs')
 for(const bad of [{...config,url:'http://example.org'},{...config,id:'../x'},{type:'stdio',command:'node',id:'local',args:[]},{...config,env:{}}])await a.rejects(g.connect(bad))
 client.list=async()=>[tool,tool]
 await a.rejects(g.connect(config))
 a.deepEqual(g.state(),[])
})
test('MCP discovery and routing isolate servers with the same tool name',async t=>{
 const {c,g,id,grant,args}=await setup(t)
 const {start}=require('../src/connectivity/server.cjs')
 const {Client}=require('@modelcontextprotocol/sdk/client/index.js')
 const {StreamableHTTPClientTransport}=require('@modelcontextprotocol/sdk/client/streamableHttp.js')
 const service=await start(c,0),client=new Client({name:'fixture',version:'1'})
 t.after(async()=>{await client.close();await service.close()})
 await client.connect(new StreamableHTTPClientTransport(new URL(service.local+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+service.localToken(id)}}}))
 const find=async()=> (await client.listTools()).tools.find(t=>t.name==='upstream_run')
 a.equal(await find(),undefined)
 grant()
 await g.connect({...config,id:'other'})
 g.grant({id:'other',clientId:id,tools:['lookup']})
 const {annotations}=await find()
 a.ok(annotations.destructiveHint&&annotations.openWorldHint&&!annotations.readOnlyHint)
 const call=async(name,params)=>JSON.parse((await client.callTool({name,arguments:params})).content[0].text)
 a.deepEqual((await call('upstream_list',{})).tools.map(t=>t.server),['docs','other'])
 const {pending}=await call('upstream_run',args)
 a.equal(c.pending()[0].path,'docs/lookup')
 await c.decide(pending,true)
 a.equal((await call('approval_result',{pending})).untrustedText,'untrusted result')
})
test('external approval rejects direction overrides and bounds preview arguments',async t=>{
 const {g,id,args,grant}=await setup(t)
 grant()
 for(const key of ['x\u202ey','a'.repeat(8193)])a.throws(()=>g.request(id,'login',{...args,input:{key}}))
})
test('external results redact bearer tokens and withhold oversized output',async t=>{
 const {c,client,request,grant,id}=await setup(t)
 grant()
 for(const text of ['credential','ACCESS_TOKEN=fake-private-phrase','x'.repeat(65537)]){
  client.call=async()=>({content:[{type:'text',text}]})
  const {pending}=request()
  await c.decide(pending,true)
  const result=c.result(id,pending,'login')
  if(text.length>65536)a.ok(result.error)
  else a.equal(result.untrustedText,'[redacted]')
 }
})
test('redaction does not rewrite its own replacement or persist credentials',async t=>{
 const {c,g,client,grant,id,request}=await setup(t)
 g.remove('docs')
 await g.connect({id:'docs',type:'stdio',command:process.execPath,args:[],env:{API_KEY:'sensitive',FLAG:'e'}})
 client.call=async()=>({content:[{type:'text',text:'sensitive'}]})
 grant()
 const {pending}=request()
 await c.decide(pending,true)
 a.equal(c.result(id,pending,'login').untrustedText,'[redacted]')
 a.doesNotMatch(JSON.stringify(c.data),/sensitive/)
})
