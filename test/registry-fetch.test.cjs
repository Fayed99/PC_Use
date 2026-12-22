const {test}=require('node:test'),a=require('node:assert/strict')
const {fetchPage}=require('../src/integrations/registry-fetch.cjs')

function streamOf(chunks){
 let i=0
 return new ReadableStream({
  pull(controller){
   if(i<chunks.length)controller.enqueue(chunks[i++])
   else controller.close()
  }
 })
}

test('fetchPage builds fixed registry URL with safe params, no credentials/redirects, and parses {servers,metadata}',async()=>{
 const calls=[]
 const mockFetch=async(url,init)=>{
  calls.push({url:String(url),init})
  const payload=Buffer.from(JSON.stringify({servers:[{server:{name:'demo/tool'}}],metadata:{nextCursor:'abc',count:1}}))
  return new Response(streamOf([payload]),{
   status:200,
   headers:{'content-type':'application/json; charset=utf-8'}
  })
 }

 const res=await fetchPage({search:'  postgres  ',cursor:'cur_123'},{fetch:mockFetch})
 a.equal(calls.length,1)
 const parsedUrl=new URL(calls[0].url)
 a.equal(parsedUrl.origin,'https://registry.modelcontextprotocol.io')
 a.equal(parsedUrl.pathname,'/v0.1/servers')
 a.equal(parsedUrl.searchParams.get('version'),'latest')
 a.equal(parsedUrl.searchParams.get('limit'),'30')
 a.equal(parsedUrl.searchParams.get('search'),'postgres')
 a.equal(parsedUrl.searchParams.get('cursor'),'cur_123')
 a.equal(calls[0].init.credentials,'omit')
 a.equal(calls[0].init.redirect,'error')
 a.equal(calls[0].init.method,'GET')
 a.ok(calls[0].init.signal instanceof AbortSignal)
 a.deepEqual(res,{servers:[{server:{name:'demo/tool'}}],metadata:{nextCursor:'abc',count:1}})

 // Empty search/cursor omitted from query string
 await fetchPage({},{fetch:mockFetch})
 const u2=new URL(calls[1].url)
 a.equal(u2.searchParams.has('search'),false)
 a.equal(u2.searchParams.has('cursor'),false)
})

test('fetchPage validates search/cursor bounds, enforces 2 MiB streaming cap, bad MIME/status, 429, and timeout',async()=>{
 const noopFetch=async()=>{throw Error('should not be called')}

 // Parameter validation
 await a.rejects(fetchPage({search:'ab'},{fetch:noopFetch}),/3 and 80/i)
 await a.rejects(fetchPage({search:'x'.repeat(81)},{fetch:noopFetch}),/3 and 80/i)
 await a.rejects(fetchPage({search:'abc\ndef'},{fetch:noopFetch}),/search/i)
 await a.rejects(fetchPage({cursor:'c'.repeat(1025)},{fetch:noopFetch}),/cursor/i)
 await a.rejects(fetchPage({cursor:'bad\0cur'},{fetch:noopFetch}),/cursor/i)

 // 429 rate limit generic safe error (does not leak raw body)
 await a.rejects(fetchPage({},{
  fetch:async()=>new Response('SECRET INTERNAL RATE LIMIT STACK',{status:429,headers:{'content-type':'application/json'}})
 }),err=>/rate limit/i.test(err.message)&&!err.message.includes('SECRET'))

 // 500 server error generic safe error
 await a.rejects(fetchPage({},{
  fetch:async()=>new Response('SECRET DB ERROR',{status:500,headers:{'content-type':'application/json'}})
 }),err=>/failed/i.test(err.message)&&!err.message.includes('SECRET'))

 // Bad MIME type rejected
 await a.rejects(fetchPage({},{
  fetch:async()=>new Response('<html>nope</html>',{status:200,headers:{'content-type':'text/html'}})
 }),/unsupported/i)

 // Malformed JSON and missing servers array rejected
 await a.rejects(fetchPage({},{
  fetch:async()=>new Response('{bad json',{status:200,headers:{'content-type':'application/json'}})
 }),/invalid json/i)
 await a.rejects(fetchPage({},{
  fetch:async()=>new Response(JSON.stringify({metadata:{}}),{status:200,headers:{'content-type':'application/json'}})
 }),/invalid/i)

 // Streaming size bound > 2 MiB cancels stream and rejects
 let cancelled=false
 const bigChunk=new Uint8Array(1024*1024+1)
 const overStream=new ReadableStream({
  start(controller){
   controller.enqueue(bigChunk)
   controller.enqueue(bigChunk)
  },
  cancel(){cancelled=true}
 })
 await a.rejects(fetchPage({},{
  fetch:async()=>new Response(overStream,{status:200,headers:{'content-type':'application/json'}})
 }),/size limit/i)
 a.equal(cancelled,true)

 // Timeout includes body read
 await a.rejects(fetchPage({},{
  timeoutMs:40,
  fetch:async(_url,init)=>{
   const slowBody=new ReadableStream({
    start(controller){
     init.signal.addEventListener('abort',()=>controller.error(new Error('aborted')))
    }
   })
   return new Response(slowBody,{status:200,headers:{'content-type':'application/json'}})
  }
 }),/timed out/i)
})
