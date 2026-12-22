const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto')
const {Control}=require('../src/core/control.cjs'),{createService,start}=require('../src/connectivity/server.cjs')
const {Client}=require('@modelcontextprotocol/sdk/client/index.js')
const {StreamableHTTPClientTransport}=require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const live=process.env.FOLDERPORT_LIVE==='1'
const redirect_uri='https://example.org/callback'
async function register(fetch,base){
 const response=await fetch(base+'/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'Test',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})})
 a.equal(response.status,201)
 const {client_id}=await response.json()
 a.ok(client_id)
 return client_id
}
async function authorize(fetch,base,client_id,pin,status=303){
 const verifier=crypto.randomBytes(40).toString('base64url')
 const auth=await fetch(base+'/authorize?'+new URLSearchParams({client_id,redirect_uri,response_type:'code',code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),state:'foo',resource:base+'/mcp'}))
 a.equal(auth.headers.get('referrer-policy'),'strict-origin')
 const html=await auth.text(),ticket=html.match(/name="ticket" value="([^"]+)"/)?.[1];a.ok(ticket)
 const approved=await fetch(base+'/pair',{method:'POST',headers:{origin:base},body:new URLSearchParams({ticket,pin}),redirect:'manual'})
 a.equal(approved.status,status)
 if(status!==303)return
 a.equal(approved.headers.get('referrer-policy'),'no-referrer')
 const url=new URL(approved.headers.get('location'))
 a.equal(url.searchParams.get('state'),'foo')
 a.equal(url.searchParams.get('iss'),base+'/')
 return {grant_type:'authorization_code',client_id,code:url.searchParams.get('code'),redirect_uri,code_verifier:verifier,resource:base+'/mcp/'}
}
for(const mode of live?['TCP','HTTPS proxy','Self-hosted relay']:['In memory'])test(mode+': MCP over HTTP, OAuth pairing, fresh policy and revocation',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-http-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 fs.writeFileSync(dir+'/note.txt','hello')
 // Exercise the real helper's staged delete without touching the desktop Trash.
 const c=new Control(undefined,undefined,item=>fs.renameSync(item,dir+'/trashed')),w=await c.add(dir,'Notes')
 const x=await c.save({name:'Test',rules:{[w.id]:{read:'allow',browse:'allow',search:'allow',modify:'ask'}}});c.pause(false)
 const s=mode==='Self-hosted relay'?await require('./relay-fixture.cjs')(c,t):mode==='HTTPS proxy'?await require('./https-proxy.cjs')(c,t):live?await start(c,0):createService(c,47663)
 const fetch=s.fetch||(live?globalThis.fetch:require('./memory-http.cjs')(s.app))
 t.after(()=>{c.pause(true);if(!s.link)return live?s.close():s.reset()})
 const base=s.origin,uri=base+'/mcp'
 const denied=await fetch(uri)
 a.equal(denied.status,401)
 a.ok(denied.headers.get('www-authenticate').includes(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`))
 const metadata=await fetch(base+'/.well-known/oauth-protected-resource/mcp').then(r=>r.json())
 a.equal(metadata.resource,uri)
 a.deepEqual(metadata.authorization_servers,[base+'/'])
 a.deepEqual(await fetch(s.local+'/.well-known/oauth-protected-resource').then(r=>r.json()),metadata)
 const issuer=await fetch(base+'/.well-known/oauth-authorization-server').then(r=>r.json())
 a.equal(issuer.issuer,base+'/')
 a.equal(issuer.token_endpoint,base+'/token')
 a.equal(issuer.revocation_endpoint,base+'/revoke')
 a.ok(issuer.revocation_endpoint_auth_methods_supported.includes('none'))
 // Web assistants send their own Origin; /mcp still requires a bearer token.
 a.equal((await fetch(uri,{headers:{origin:'https://other.example'}})).status,401)
 const preflight=await fetch(uri,{method:'OPTIONS',headers:{origin:'https://other.example','access-control-request-method':'POST'}})
 a.equal(preflight.status,204)
 a.match(preflight.headers.get('access-control-allow-headers'),/Authorization/i)
 const client_id=await register(fetch,base)
 const params=new URLSearchParams(await authorize(fetch,base,client_id,s.pair(x.id)))
 const tokens=await fetch(base+'/token',{method:'POST',body:params}).then(r=>r.json())
 a.ok(tokens.access_token)
 a.equal((await fetch(base+'/token',{method:'POST',body:params})).status,400)
 const requestInit={headers:{Authorization:'Bearer '+tokens.access_token}}
 for(const method of ['GET','DELETE']){
  const response=await fetch(uri,{...requestInit,method})
  a.equal(response.status,405)
  a.equal(response.headers.get('allow'),'POST')
 }
 const client=new Client({name:'test',version:'1'})
 await client.connect(new StreamableHTTPClientTransport(new URL(uri),{requestInit,fetch}))
 t.after(()=>client.close())
 await client.ping()
 const names=(await client.listTools()).tools.map(tool=>tool.name).sort()
 a.deepEqual(names,['approval_result','browse','browser','bulk_files','compress_zip','copy_file','create','delete','desktop','developer','duplicates','execute_command','extract_document','extract_zip','find_files','input','metadata','modify','move_file','read','read_binary','read_image','rename_file','schedule','schedule_cancel','schedule_list','search','semantic_search','snapshot','terminal_cancel','terminal_input','terminal_list','terminal_read','terminal_start','upload_binary','version','workflow_cancel','workflow_create','workflow_list','workflow_resume','workspaces','write'])
 const call=(name,args={})=>client.callTool({name,arguments:args})
 a.equal(JSON.parse((await call('workspaces')).content[0].text)[0].id,w.id)
 const args={workspace:w.id,path:'note.txt'}
 const data=async(...args)=>JSON.parse((await call(...args)).content[0].text)
 const file=await data('read',args)
 a.equal(file.text,'hello')
 const root={...args,path:'.'}
 a.equal((await data('browse',root)).items[0].path,args.path)
 a.equal((await data('search',{...root,query:'hello',content:true})).items[0].path,args.path)
 const {pending}=await data('modify',{...args,version:file.version,find:'ello',text:'i'})
 a.deepEqual(await data('approval_result',{pending}),{pending})
 await c.decide(pending,true)
 a.ok((await data('approval_result',{pending})).updated)
 a.equal((await call('approval_result',{pending})).isError,true)
 a.equal((await data('read',args)).text,'hi')
 a.equal((await call('create',{...args,text:'oops'})).isError,true)
 await c.save({...x,rules:{[w.id]:{create:'allow',write:'allow',delete:'allow'}}})
 a.equal((await call('read',args)).isError,true)
 const draft={workspace:w.id,path:'draft.txt'}
 a.equal((await call('create',{...draft,text:'first'})).isError,false)
 const {version}=await data('version',{...draft,forOperation:'write'})
 a.ok((await data('write',{...draft,version,text:'second'})).updated)
 a.equal((await call('delete',{...draft,version})).isError,true)
 const current=await data('version',{...draft,forOperation:'delete'})
 a.ok((await data('delete',{...draft,version:current.version})).trashed)
 a.equal(fs.readFileSync(dir+'/trashed','utf8'),'second')
 c.pause(true)
 a.equal((await client.listTools()).tools.length,names.length)
 const paused=await call('workspaces')
 a.equal(paused.isError,true);a.match(paused.content[0].text,/Sharing paused/)
 c.pause(false)
 c.revoke(x.id)
 a.equal((await fetch(uri,requestInit)).status,401)
 const refresh=new URLSearchParams({grant_type:'refresh_token',client_id,refresh_token:tokens.refresh_token})
 a.equal((await fetch(base+'/token',{method:'POST',body:refresh}).then(r=>r.json())).error,'invalid_grant')
 if(s.link){
  c.relay=s.link
  // The desktop stops immediately. The relay observes the socket closing asynchronously.
  const disconnected=s.waitForDisconnect()
  c.pause(true)
  a.equal(s.link.state.status,'offline')
  await disconnected
  a.equal((await fetch(uri)).status,503)
 }
})

async function oauth(t){
 const c=new Control(),id=crypto.randomUUID()
 c.data.clients.push({id,name:'Test',rules:{},volumes:[]})
 const s=createService(c,47663),base=s.origin,fetch=require('./memory-http.cjs')(s.app)
 t.after(()=>s.reset())
 const client_id=await register(fetch,base)
 const pair=(pin=s.pair(id),status)=>authorize(fetch,base,client_id,pin,status)
 const post=(endpoint,params)=>fetch(base+endpoint,{method:'POST',body:new URLSearchParams({client_id,...params})})
 const exchange=params=>post('/token',params).then(r=>r.json())
 const refresh=(refresh_token,extra)=>exchange({grant_type:'refresh_token',refresh_token,...extra})
 const ping=token=>fetch(base+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,accept:'application/json, text/event-stream','content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})}).then(r=>r.status)
 return {c,s,fetch,base,pair,exchange,refresh,ping,post,pin:()=>s.pair(id),local:()=>s.localToken(id)}
}
if(!live)test('pairing replacement, one-time use, PKCE and credential lifetimes',async t=>{
 let now=Date.now()
 t.mock.method(Date,'now',()=>now)
 const {pair,exchange,refresh,ping,pin,local}=await oauth(t)
 const replaced=pin(),current=pin()
 await pair(replaced,400)
 const params=await pair(current)
 await pair(current,400)
 a.equal((await exchange({...params,code_verifier:'a'.repeat(43)})).error,'invalid_grant')
 now+=60000
 a.equal((await exchange(params)).error,'invalid_grant')
 const expired=pin()
 now+=300000
 await pair(expired,400)
 const tokens=await exchange(await pair()),desktop=local()
 a.equal(tokens.expires_in,3600)
 a.equal(await ping(desktop),200)
 a.equal(await ping(tokens.access_token),200)
 now+=3600000
 a.equal(await ping(desktop),401)
 a.equal(await ping(tokens.access_token),401)
 const renewed=await refresh(tokens.refresh_token)
 a.equal(await ping(renewed.access_token),200)
 now+=7*86400000
 a.equal((await refresh(renewed.refresh_token)).error,'invalid_grant')
})

if(!live)test('refresh rotates once and revocation ends only the corresponding pairing',async t=>{
 const {fetch,base,pair,exchange,refresh,ping,post}=await oauth(t)
 const first=await exchange(await pair())
 const other=await exchange(await pair())
 const wrongClient=await register(fetch,base)
 a.equal((await refresh(first.refresh_token,{client_id:wrongClient})).error,'invalid_grant')
 a.equal((await refresh(first.refresh_token,{resource:'https://other.example/mcp'})).error,'invalid_target')
 const next=await refresh(first.refresh_token,{resource:base,scope:'files'})
 a.ok(next.refresh_token&&next.refresh_token!==first.refresh_token)
 a.equal((await refresh(first.refresh_token)).error,'invalid_grant')
 await post('/revoke',{token:next.refresh_token,client_id:wrongClient})
 a.equal(await ping(next.access_token),200)
 a.equal((await post('/revoke',{token:next.refresh_token})).status,200)
 a.equal((await refresh(next.refresh_token)).error,'invalid_grant')
 a.equal(await ping(next.access_token),401)
 a.equal(await ping(first.access_token),401)
 a.equal(await ping(other.access_token),200)
 a.equal((await post('/revoke',{token:other.access_token})).status,200)
 a.equal(await ping(other.access_token),401)
 a.ok((await refresh(other.refresh_token)).access_token)
})

if(!live)test('new MCP tools: image, binary, document, copy, move, rename, and approval-gated command',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-newtools-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const wDir=path.join(dir,'ws'),subDir=path.join(wDir,'sub')
 fs.mkdirSync(subDir,{recursive:true})
 // 1x1 PNG
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
 fs.writeFileSync(path.join(wDir,'pixel.png'),png)
 fs.writeFileSync(path.join(wDir,'blob.bin'),Buffer.from([0,1,2,3,4,5,6,7]))
 fs.writeFileSync(path.join(wDir,'doc.html'),'<html><body><h1>Hello</h1><p>World &amp; PC Use</p></body></html>')
 const c=new Control(),w=await c.add(wDir,'Work')
 // An unconfirmed command grant must fall back to ask.
 const x=await c.save({name:'Assistant',rules:{[w.id]:{
  browse:'allow',read:'allow',read_image:'allow',read_binary:'allow',
  extract_document:'allow',copy_file:'allow',move_file:'allow',rename_file:'allow',
  execute_command:'allow'
 }}})
 a.equal(x.rules[w.id].execute_command,'ask')
 c.pause(false)
 const s=createService(c,47663),base=s.origin,fetch=require('./memory-http.cjs')(s.app)
 t.after(()=>s.reset())
 const client=new Client({name:'test',version:'1'})
 await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+s.localToken(x.id)}},fetch}))
 t.after(()=>client.close())
 const call=(name,args={})=>client.callTool({name,arguments:args})
 const data=async(...args)=>JSON.parse((await call(...args)).content[0].text)

 // read_image returns native MCP image content block
 const imgRes=await call('read_image',{workspace:w.id,path:'pixel.png'})
 a.equal(imgRes.isError,false)
 a.equal(imgRes.content[0].type,'image')
 a.equal(imgRes.content[0].mimeType,'image/png')
 a.equal(imgRes.content[0].data,png.toString('base64'))

 // read_binary with offset/length
 const binRes=await data('read_binary',{workspace:w.id,path:'blob.bin',offset:2,length:4})
 a.equal(Buffer.from(binRes.base64,'base64').toString('hex'),'02030405')
 a.equal(binRes.eof,false)

 // extract_document
 const docRes=await data('extract_document',{workspace:w.id,path:'doc.html'})
 a.equal(docRes.format,'html')
 a.match(docRes.text,/Hello/)
 a.match(docRes.text,/World & PC Use/)

 // copy_file, rename_file, move_file
 a.equal((await data('copy_file',{workspace:w.id,path:'blob.bin',destination:'blob-copy.bin'})).copied,true)
 a.equal((await data('rename_file',{workspace:w.id,path:'blob-copy.bin',newName:'blob-renamed.bin'})).renamed,true)
 a.equal((await data('move_file',{workspace:w.id,path:'blob-renamed.bin',destination:'sub/blob-moved.bin'})).moved,true)
 a.equal(fs.existsSync(path.join(subDir,'blob-moved.bin')),true)

 // Unconfirmed command permission still requires approval
 const cmdQueued=await data('execute_command',{workspace:w.id,command:'echo pc-use-ok'})
 a.ok(cmdQueued.pending)
 a.equal(c.pending()[0].command,'echo pc-use-ok')
 await c.decide(cmdQueued.pending,true)
 const cmdOut=await data('approval_result',{pending:cmdQueued.pending})
 a.equal(cmdOut.exitCode,0)
 a.match(cmdOut.stdout,/pc-use-ok/)
 c.startTrust({id:x.id,minutes:15,tools:[[w.id,'execute_command']]})
 a.equal((await data('workspaces',{}))[0].permissions.execute_command,'allow')
 a.match((await data('execute_command',{workspace:w.id,command:'echo pc-use-trusted'})).stdout,/pc-use-trusted/)
 c.endTrust(x.id)
 a.equal((await data('workspaces',{}))[0].permissions.execute_command,'ask')
})

if(!live)test('emergency stop retires credentials and pending pairings while preserving owner settings',async t=>{
 const {c,s,pair,exchange,refresh,ping,pin,local}=await oauth(t)
 const issued=await exchange(await pair()),desktop=local(),pending=await pair(),code=pin()
 c.pause(false)
 c.pause(true)
 c.pause(false)
 a.equal(await ping(desktop),200)
 require('../src/core/emergency.cjs').stopSharing(c,{stop(){}},{isDestroyed:()=>true},s)
 a.equal(c.paused,true)
 a.equal(c.data.clients.length,1)
 a.equal(c.data.log[0].outcome,'Emergency stop')
 c.pause(false)
 a.equal(await ping(desktop),401)
 a.equal(await ping(issued.access_token),401)
 a.equal((await refresh(issued.refresh_token)).error,'invalid_grant')
 a.equal((await exchange(pending)).error,'invalid_grant')
 await pair(code,400)
 a.equal(await ping((await exchange(await pair())).access_token),200)
})
