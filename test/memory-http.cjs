// Drive the real HTTP parsers using paired streams, without binding a port.
const http=require('node:http')
const {Duplex,PassThrough}=require('node:stream')
module.exports=app=>async(url,init={})=>{
 const req=new Request(url,init),data=Buffer.from(await req.arrayBuffer())
 const incoming=new PassThrough(),outgoing=new PassThrough()
 const client=Duplex.from({readable:outgoing,writable:incoming})
 const server=Duplex.from({readable:incoming,writable:outgoing})
 for(const s of [client,server])Object.assign(s,{remoteAddress:'127.0.0.1',setTimeout(){return this},setNoDelay(){return this},setKeepAlive(){return this},destroySoon(){this.end()}})
 const listener=http.createServer(app)
 listener.emit('connection',server)
 return new Promise((resolve,reject)=>{
 const request=http.request(req.url,{method:req.method,headers:{...Object.fromEntries(req.headers),connection:'close','content-length':data.length},createConnection:()=>client},res=>{
 const chunks=[]
 res.on('data',chunk=>chunks.push(chunk))
 res.on('end',()=>{resolve(new Response([204,304].includes(res.statusCode)?null:Buffer.concat(chunks),{status:res.statusCode,headers:res.headers}));listener.close()})
 })
 request.on('error',reject);request.end(data)
 })
}
