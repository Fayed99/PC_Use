const {test}=require('node:test'),a=require('node:assert/strict')
const {Control}=require('../src/core/control.cjs'),{createService}=require('../src/connectivity/server.cjs')

test('only public OAuth registrations survive restart; prior confidential records are removed',async t=>{
 const base='http://127.0.0.1:47663'
 let disk=JSON.stringify([{origin:base+'/',client:{client_id:'old',client_secret:'legacy',token_endpoint_auth_method:'client_secret_post'}}])
 const clients={load:()=>JSON.parse(disk),save:rows=>{disk=JSON.stringify(rows)}}
 function open(origin=''){
  const c=new Control()
  c.data.origin=origin
  const s=createService(c,47663,{clients})
  t.after(()=>s.reset())
  return require('./memory-http.cjs')(s.app)
 }
 const request=open()
 a.deepEqual(JSON.parse(disk),[])
 const redirect_uri='https://assistant.example/callback'
 async function register(method){
  const r=await request(base+'/register',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({redirect_uris:[redirect_uri],token_endpoint_auth_method:method})})
  a.equal(r.status,201)
  return r.json()
 }
 const publicClient=await register('none'),privateClient=await register('client_secret_post')
 a.ok(privateClient.client_secret)
 a.ok(!disk.includes(privateClient.client_secret))
 a.deepEqual(JSON.parse(disk).map(row=>row.client.client_id),[publicClient.client_id])
 const authorize=(fetch,client_id)=>fetch(base+'/authorize?'+new URLSearchParams({client_id,redirect_uri,
  response_type:'code',code_challenge_method:'S256',code_challenge:'x'.repeat(43),resource:base+'/mcp'}))
 a.equal((await authorize(request,privateClient.client_id)).status,200)
 const restarted=open()
 a.equal((await authorize(restarted,publicClient.client_id)).status,200)
 a.equal((await authorize(restarted,privateClient.client_id)).status,400)
 // With a rewritten Host, loopback discovery must still point to the configured issuer.
 const origin='https://files.example',remote=open(origin)
 const challenge=await remote(base+'/mcp')
 a.equal(challenge.status,401)
 a.ok(challenge.headers.get('www-authenticate').includes(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`))
 const metadata=await remote(base+'/.well-known/oauth-authorization-server').then(r=>r.json())
 a.equal(metadata.issuer,origin+'/')
 a.equal(metadata.registration_endpoint,origin+'/register')
 a.equal((await authorize(remote,publicClient.client_id)).status,400)
 a.deepEqual(JSON.parse(disk),[])
})
