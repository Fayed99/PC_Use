const {test}=require('node:test'),a=require('node:assert/strict'),crypto=require('node:crypto')
const {parseRequest,parseResponse,allowedRoute,MAX_FRAME}=require('../src/connectivity/relay-protocol.cjs')

const ID=crypto.randomUUID()
const HOOK_ID=crypto.randomUUID()

test('MAX_FRAME is 12 MiB and allowedRoute allows only explicit PC Use routes and rejects traversal/absolute/control chars',()=>{
 a.equal(MAX_FRAME,12*1024*1024)

 // Allowed routes
 for(const [method,p] of [
  ['POST','/mcp'],
  ['GET','/mcp'],
  ['DELETE','/mcp'],
  ['OPTIONS','/mcp'],
  ['GET','/.well-known/oauth-protected-resource'],
  ['GET','/.well-known/oauth-protected-resource/mcp'],
  ['GET','/.well-known/oauth-authorization-server'],
  ['GET','/authorize?client_id=abc&response_type=code'],
  ['POST','/register'],
  ['POST','/token'],
  ['POST','/revoke'],
  ['POST','/pair'],
  ['POST',`/workflow-hook/${HOOK_ID}`],
  ['GET','/icon.png'],
  ['GET','/favicon.ico'],
  ['GET','/apple-touch-icon.png']
 ]){
  a.equal(allowedRoute(method,p),true,`expected ${method} ${p} to be allowed`)
 }

 // Disallowed routes, methods, absolute URLs, traversal, control chars
 for(const [method,p] of [
  ['GET','/'],
  ['GET','/admin'],
  ['POST','/mcp/extra'],
  ['GET','/.well-known/openid-configuration'],
  ['GET','/pair'],
  ['GET',`/workflow-hook/${HOOK_ID}`],
  ['POST','/workflow-hook/not-a-uuid'],
  ['POST','https://example.com/mcp'],
  ['POST','//evil.com/mcp'],
  ['POST','/mcp/../pair'],
  ['GET','/authorize/../token'],
  ['POST','/mcp/%2e%2e/pair'],
  ['POST','/mcp\r\nX-Injected: 1'],
  ['POST','/mcp\0'],
  ['POST','/mcp\\evil'],
  ['POST','/icon.png']
 ]){
  a.equal(allowedRoute(method,p),false,`expected ${method} ${p} to be rejected`)
 }
})

test('parseRequest and parseResponse enforce strict JSON frames, allowlisted headers, and 8 MiB strict base64 body',()=>{
 const bodyB64=Buffer.from('{"jsonrpc":"2.0"}').toString('base64')
 const req=parseRequest({
  id:ID,
  method:'POST',
  path:'/mcp',
  headers:{
   'authorization':'Bearer tok',
   'content-type':'application/json',
   'mcp-protocol-version':'2025-03-26',
   'x-pc-time':'1700000000',
   'x-pc-nonce':ID,
   'x-pc-signature':'a'.repeat(64),
   'cookie':'session=secret',
   'host':'evil.example',
   'x-forwarded-for':'1.2.3.4',
   'forwarded':'for=1.2.3.4',
   'cf-connecting-ip':'1.2.3.4',
   'x-real-ip':'1.2.3.4',
   'connection':'keep-alive',
   'transfer-encoding':'chunked'
  },
  body:bodyB64
 })
 a.equal(req.id,ID)
 a.equal(req.method,'POST')
 a.equal(req.path,'/mcp')
 a.equal(req.body,bodyB64)
 a.deepEqual(req.headers,{
  'authorization':'Bearer tok',
  'content-type':'application/json',
  'mcp-protocol-version':'2025-03-26',
  'x-pc-time':'1700000000',
  'x-pc-nonce':ID,
  'x-pc-signature':'a'.repeat(64)
 })

 const res=parseResponse({
  id:ID,
  status:200,
  headers:{
   'content-type':'application/json',
   'x-pc-use-instance':ID,
   'www-authenticate':'Bearer resource_metadata="https://x"',
   'access-control-allow-origin':'*',
   'cache-control':'no-store',
   'set-cookie':'a=b',
   'connection':'close',
   'x-forwarded-host':'evil'
  },
  body:''
 })
 a.equal(res.status,200)
 a.deepEqual(res.headers,{
  'content-type':'application/json',
  'x-pc-use-instance':ID,
  'www-authenticate':'Bearer resource_metadata="https://x"',
  'access-control-allow-origin':'*',
  'cache-control':'no-store'
 })

 // Reject extra keys, non-UUID id, non-lowercase header, CR/LF header injection, invalid base64, >8 MiB body, bad status
 a.throws(()=>parseRequest({id:ID,method:'POST',path:'/mcp',headers:{},body:'',extra:1}))
 a.throws(()=>parseRequest({id:'not-uuid',method:'POST',path:'/mcp',headers:{},body:''}))
 a.throws(()=>parseRequest({id:ID,method:'POST',path:'/mcp',headers:{Authorization:'Bearer x'},body:''}))
 a.throws(()=>parseRequest({id:ID,method:'POST',path:'/mcp',headers:{'content-type':'text/plain\r\nEvil: 1'},body:''}))
 a.throws(()=>parseRequest({id:ID,method:'POST',path:'/mcp',headers:{},body:'not!valid!base64'}))
 a.throws(()=>parseRequest({id:ID,method:'POST',path:'/mcp',headers:{},body:'YWJj='}))
 a.throws(()=>parseResponse({id:ID,status:101,headers:{},body:''}))
 a.throws(()=>parseResponse({id:ID,status:600,headers:{},body:''}))
 a.throws(()=>parseResponse({id:ID,status:200,headers:{},body:'',extra:1}))

 // > 8 MiB decoded body rejected in both directions
 const over8MiB=Buffer.alloc(8*1024*1024+1,65).toString('base64')
 a.throws(()=>parseRequest({id:ID,method:'POST',path:'/mcp',headers:{},body:over8MiB}),/8 MiB|body/i)
 a.throws(()=>parseResponse({id:ID,status:200,headers:{},body:over8MiB}),/8 MiB|body/i)
})
test('reply headers are safe for Node HTTP serialization',()=>{
 for(const value of ['invalid\x01value','not-latin-\u2603','hidden\x7f'])a.throws(()=>parseResponse({id:ID,status:200,headers:{location:value},body:''}))
})
