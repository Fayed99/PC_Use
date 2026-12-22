// Simulate the user-provided HTTPS tunnel without exposing a public port.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const tls=require('node:tls'),https=require('node:https'),http=require('node:http')
const {execFileSync}=require('node:child_process')
const {start}=require('../src/connectivity/server.cjs')
module.exports=async(c,t)=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-tls-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','key','-out','cert'],{cwd:dir,stdio:'ignore'})
 const cert=fs.readFileSync(dir+'/cert','utf8'),key=fs.readFileSync(dir+'/key')
 const trusted=tls.getCACertificates()
 tls.setDefaultCACertificates([cert])
 t.after(()=>tls.setDefaultCACertificates(trusted))
 let service
 const proxy=https.createServer({key,cert},(req,res)=>{
  const upstream=http.request(service.local+req.url,{method:req.method,headers:{...req.headers,'x-forwarded-proto':'https'}},reply=>{
   res.writeHead(reply.statusCode,reply.headers);reply.pipe(res)
  })
  upstream.on('error',()=>res.destroy())
  req.pipe(upstream)
 })
 await new Promise((ok,no)=>proxy.once('error',no).listen(0,'127.0.0.1',ok))
 t.after(()=>new Promise(resolve=>{proxy.close(resolve);proxy.closeAllConnections()}))
 c.data.origin='https://127.0.0.1:'+proxy.address().port
 service=await start(c,0)
 return service
}
