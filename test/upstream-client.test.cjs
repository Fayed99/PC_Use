const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {openUpstream}=require('../src/integrations/upstream-client.cjs')

function createStdioFixture(dir){
 const file=path.join(dir,'fixture-mcp.cjs')
 const sdkBase=path.join(__dirname,'..','node_modules','@modelcontextprotocol','sdk','dist','cjs')
 fs.writeFileSync(file,`
  'use strict'
  const {Server}=require(${JSON.stringify(path.join(sdkBase,'server','index.js'))})
  const {StdioServerTransport}=require(${JSON.stringify(path.join(sdkBase,'server','stdio.js'))})
  const {ListToolsRequestSchema,CallToolRequestSchema}=require(${JSON.stringify(path.join(sdkBase,'types.js'))})

  const totalTools=Number(process.env.TOOL_COUNT||2)
  const pageSize=Number(process.env.PAGE_SIZE||30)
  const server=new Server({name:'fixture',version:'1.0.0'},{capabilities:{tools:{}}})

  server.setRequestHandler(ListToolsRequestSchema,async req=>{
   const start=req.params?.cursor?Number(req.params.cursor):0
   const end=Math.min(start+pageSize,totalTools)
   const tools=[]
   for(let i=start;i<end;i++){
    tools.push({
     name:'tool_'+i,
     description:'Tool '+i,
     inputSchema:{type:'object',properties:{msg:{type:'string'}}},
     outputSchema:{type:'object',$ref:'https://untrusted.example/schema',additionalProperties:{type:'bogus_type'}}
    })
   }
   return end<totalTools?{tools,nextCursor:String(end)}:{tools}
  })

  server.setRequestHandler(CallToolRequestSchema,async req=>{
   if(req.params.name==='tool_0'){
    return {
     content:[{type:'text',text:JSON.stringify({
      msg:req.params.arguments?.msg||'',
      custom:process.env.CUSTOM_FLAG||null,
      hasHome:process.env.HOME!==undefined,
      hasSecret:process.env.SUPER_SECRET_TOKEN!==undefined
     })}]
    }
   }
   return {isError:true,content:[{type:'text',text:'unknown'}]}
  })

  ;(async()=>{
   const transport=new StdioServerTransport()
   await server.connect(transport)
  })()
 `)
 return file
}

test('openUpstream stdio connects to live fixture, strips inherited credentials, paginates up to 64 tools, calls, pings, and closes on abort',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-up-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const fixture=createStdioFixture(dir)

 const prevSecret=process.env.SUPER_SECRET_TOKEN
 process.env.SUPER_SECRET_TOKEN='do-not-leak-me'
 t.after(()=>{
  if(prevSecret===undefined)delete process.env.SUPER_SECRET_TOKEN
  else process.env.SUPER_SECRET_TOKEN=prevSecret
 })

 const ac=new AbortController()
 const up=await openUpstream({
  type:'stdio',
  command:process.execPath,
  args:[fixture],
  env:{CUSTOM_FLAG:'allowed-val',TOOL_COUNT:'75',PAGE_SIZE:'25'}
 },ac.signal)
 t.after(()=>up.close())

 await up.ping()

 // Paginates across pages and caps at 64 raw MCP tools
 const tools=await up.list()
 a.equal(tools.length,64)
 a.equal(tools[0].name,'tool_0')
 a.equal(tools[63].name,'tool_63')

 // Call returns raw MCP result and confirms NO inherited HOME or secrets
 const res=await up.call('tool_0',{msg:'hello'})
 const payload=JSON.parse(res.content[0].text)
 a.equal(payload.msg,'hello')
 a.equal(payload.custom,'allowed-val')
 a.equal(payload.hasHome,false,'must override SDK default env and not inherit HOME')
 a.equal(payload.hasSecret,false,'must not inherit parent credentials')

 // Abort closes the upstream cleanly
 ac.abort()
 await new Promise(r=>setTimeout(r,50))
 await up.close()
})

test('openUpstream validates config and enforces exact URL, safeFetch, Bearer token, and redirect error for https',async()=>{
 // Invalid configs rejected
 await a.rejects(openUpstream(null),/config/i)
 await a.rejects(openUpstream({type:'stdio',command:'node',args:[]}),/absolute/i)
 await a.rejects(openUpstream({type:'https',url:'http://example.com/mcp'}),/https/i)
 await a.rejects(openUpstream({type:'https',url:'https://user:pass@example.com/mcp'}),/credentials|url/i)

 // Verify custom fetch wrapper used by https transport enforces exact URL, redirect:error, Bearer token, and safeFetch
 const calls=[]
 const fakeSafeFetch=async(url,init)=>{
  calls.push({url,init})
  const body=init.body?JSON.parse(init.body):null
  if(!body||body.id===undefined){
   return new Response(null,{status:202})
  }
  return new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'remote',version:'1.0.0'}}}),{
   status:200,
   headers:{'content-type':'application/json'}
  })
 }
 const up=await openUpstream(
  {type:'https',url:'https://mcp.example.com/endpoint',token:'tok-123'},
  undefined,
  {safeFetch:fakeSafeFetch}
 )
 await up.close()
 a.ok(calls.length>=1)
 a.equal(calls[0].url,'https://mcp.example.com/endpoint')
 a.equal(calls[0].init.redirect,'error')
 const authHeader=new Headers(calls[0].init.headers).get('authorization')
 a.equal(authHeader,'Bearer tok-123')

 // 401 with resource_metadata must NOT trigger any OAuth metadata fetch
 const authCalls=[]
 await a.rejects(openUpstream(
  {type:'https',url:'https://mcp.example.com/endpoint'},
  undefined,
  {
   async safeFetch(url,init){
    authCalls.push(url)
    return new Response('Unauthorized',{
     status:401,
     headers:{'www-authenticate':'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"'}
    })
   }
  }
 ))
 a.deepEqual(authCalls,['https://mcp.example.com/endpoint'])
})
test('closing a local server stops it even when it ignores SIGTERM',{skip:process.platform==='win32'},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-close-'))
 const fixture=createStdioFixture(dir)
 fs.appendFileSync(fixture,"\nprocess.on('SIGTERM',()=>{});setInterval(()=>{},1000);require('node:fs').writeFileSync(__filename+'.pid',String(process.pid))")
 const up=await openUpstream({type:'stdio',command:process.execPath,args:[fixture]})
 const pid=Number(fs.readFileSync(fixture+'.pid','utf8'))
 t.after(()=>{try{process.kill(pid,'SIGKILL')}catch{}fs.rmSync(dir,{recursive:true,force:true})})
 await up.close()
 await new Promise(resolve=>setTimeout(resolve,850))
 a.throws(()=>process.kill(pid,0),{code:'ESRCH'})
})
test('Streamable HTTP discovers and invokes tools with separate server tokens',async t=>{
 const servers=[]
 for(const name of ['first','second']){
  const url='https://'+name+'.example.org/mcp'
  const safeFetch=async(target,init)=>{
   a.equal(target,url)
   a.equal(init.headers.get('authorization'),'Bearer '+name)
   if(init.method==='GET')return new Response(null,{status:405})
   const body=JSON.parse(init.body)
   if(body.id===undefined)return new Response(null,{status:202})
   const result=body.method==='initialize'?{protocolVersion:body.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name,version:'1'}}:
    body.method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object',properties:{msg:{type:'string'}}}}]}:
    body.method==='tools/call'?{content:[{type:'text',text:name+' '+body.params.arguments.msg}]}:{}
   return Response.json({jsonrpc:'2.0',id:body.id,result})
  }
  const server=await openUpstream({type:'https',url,token:name},undefined,{safeFetch})
  t.after(()=>server.close())
  servers.push(server)
 }
 for(const server of servers){
  await server.ping()
  a.equal((await server.list())[0].name,'echo')
 }
 const replies=await Promise.all(servers.map(server=>server.call('echo',{msg:'fixture'})))
 a.deepEqual(replies.map(r=>r.content[0].text),['first fixture','second fixture'])
})
