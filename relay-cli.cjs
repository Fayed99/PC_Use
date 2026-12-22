'use strict'
const fs=require('node:fs')
const {randomBytes}=require('node:crypto')
const {parseBundle}=require('./src/connectivity/relay-link.cjs')
function init(origin,file){
 const config=parseBundle({origin,token:randomBytes(32).toString('base64url')})
 fs.writeFileSync(file,JSON.stringify(config)+'\n',{flag:'wx',mode:0o600})
}
function load(file){
 const stat=fs.lstatSync(file)
 if(!stat.isFile()||stat.size>4096||process.platform!=='win32'&&(stat.mode&0o077))throw Error('Use an owner-only relay file.')
 return parseBundle(JSON.parse(fs.readFileSync(file,'utf8')))
}
if(require.main===module){
 try{
  const [cmd,arg,value,...extra]=process.argv.slice(2)
  if(extra.length)throw Error()
  if(cmd==='init'&&value){
   init(arg,value)
   console.log('Private relay file created. Keep it outside the project and web root.')
  }else if(cmd==='serve'){
   const port=Number(value??8787)
   if(!Number.isInteger(port)||port<1||port>65535)throw Error()
   const server=require('./src/connectivity/relay-server.cjs').createRelay(load(arg))
   server.on('error',()=>{console.error('Relay listener unavailable.');process.exitCode=1})
   server.listen(port,'127.0.0.1',()=>console.log('PC Use relay listening on 127.0.0.1:'+port))
  }else throw Error()
 }catch{
  console.error('Check the HTTPS origin, file permissions and arguments. Init requires a new file.\nnode relay-cli.cjs init https://mcp.example.org PRIVATE_FILE\nnode relay-cli.cjs serve PRIVATE_FILE [PORT]')
  process.exitCode=1
 }
}
module.exports={init,load}
