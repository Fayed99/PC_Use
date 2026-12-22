// Use a real form submission: fetch with a hand-written Origin misses browser policy.
const {test}=require('node:test'),assert=require('node:assert/strict')
const {randomUUID,randomBytes,createHash}=require('node:crypto')
const {chromium}=require('playwright-core')
const {Control}=require('../src/core/control.cjs'),{start}=require('../src/connectivity/server.cjs')

test('browser pairing: accept the same-origin form and reject opaque origins',async t=>{
 const id=randomUUID(),control=new Control()
 control.data.clients.push({id,name:'Browser test',rules:{},volumes:[]})
 const service=await start(control,0)
 t.after(()=>service.close())
 const base=service.origin,redirect='https://assistant.example/callback'
 const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true})
 t.after(()=>browser.close())
 const page=await browser.newPage()
 await page.route('https://assistant.example/**',route=>route.fulfill({body:'Callback received'}))
 const registration=await fetch(base+'/register',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'none'})}).then(r=>r.json())
 const verifier=randomBytes(40).toString('base64url')
 const params=new URLSearchParams({client_id:registration.client_id,redirect_uri:redirect,response_type:'code',
  code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),resource:base+'/mcp'})
 await page.goto(base+'/authorize?'+params)
 const ticket=await page.locator('input[name=ticket]').inputValue()
 const pin=service.pair(id)
 const rejected=await fetch(base+'/pair',{method:'POST',headers:{origin:'null'},body:new URLSearchParams({ticket,pin}),redirect:'manual'})
 assert.equal(rejected.status,403)
 await page.locator('input[name=pin]').fill(pin)
 const [response]=await Promise.all([page.waitForResponse(base+'/pair'),page.getByRole('button').click()])
 assert.equal(response.status(),303)
 assert.equal(response.request().headers().origin,base)
 await page.waitForURL(redirect+'?*')
 assert.ok(new URL(page.url()).searchParams.has('code'))
})
