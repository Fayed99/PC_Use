// Opt-in OpenSSH integration test. Uses short-lived keys and a loopback-only daemon.
const {test}=require('node:test'),a=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net')
const {execFileSync,spawn}=require('node:child_process')
const {once}=require('node:events')
const {Fleet,loadRegistry}=require('../devices.cjs')
const {Client}=require('@modelcontextprotocol/sdk/client/index.js')
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js')
test('mutually authenticated SSH workers with distinct forced commands',{timeout:30000},async t=>{
 const base=fs.mkdtempSync(path.join(os.homedir(),'.pc-ssh-test-'))
 const p=f=>path.join(base,f)
 const write=(f,s)=>fs.writeFileSync(p(f),s,{mode:0o600})
 const key=name=>{
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',p(name)])
  return fs.readFileSync(p(name+'.pub'),'utf8').trim()
 }
 const socket=net.createServer().listen(0,'127.0.0.1')
 await once(socket,'listening')
 const {port}=socket.address()
 await new Promise(r=>socket.close(r))
 const user=os.userInfo().username
 const host=key('host')
 const keys=[],config=[],devices=[]
 for(const id of ['alpha','beta']){
  fs.mkdirSync(p(id))
  write(id+'.json',JSON.stringify({id,root:p(id),permissions:id==='alpha'?['health','read_binary']:['upload_binary'],jobs:[{name:'check',command:'echo done',cwd:'.',timeoutMs:3000,sandbox:false}]}))
  const args=[process.execPath,path.resolve('devices.cjs'),'serve',p(id+'.json')]
  a.ok(args.every(x=>!/[\n'"]/.test(x)))
  keys.push('restrict,command="'+args.map(x=>"'"+x+"'").join(' ')+'" '+key(id+'-key'))
  config.push(['Host '+id,'  HostName 127.0.0.1','  User '+user,'  Port '+port,'  IdentitiesOnly yes','  IdentityFile "'+p(id+'-key')+'"','  UserKnownHostsFile "'+p('hosts')+'"','  GlobalKnownHostsFile none'].join('\n'))
  devices.push({id,alias:id})
 }
 write('authorized',keys.join('\n')+'\n')
 write('hosts','[127.0.0.1]:'+port+' '+host+'\n')
 write('config',config.join('\n')+'\n')
 write('registry',JSON.stringify({config:p('config'),devices,workflows:[],transfers:[{from:'alpha',to:'beta'}]}))
 write('sshd_config',['ListenAddress 127.0.0.1','Port '+port,'HostKey "'+p('host')+'"','PidFile "'+p('pid')+'"','AuthorizedKeysFile "'+p('authorized')+'"','AllowUsers '+user,'UsePAM no','PasswordAuthentication no','KbdInteractiveAuthentication no','AuthenticationMethods publickey','DisableForwarding yes','PermitTTY no'].join('\n')+'\n')
 const sshd=process.env.PC_SSHD||'/usr/sbin/sshd'
 const daemon=spawn(sshd,['-D','-e','-f',p('sshd_config')],{stdio:['ignore','ignore','pipe']})
 let log=''
 daemon.stderr.on('data',b=>log+=b.toString())
 const fleet=new Fleet(loadRegistry(p('registry')))
 t.after(async()=>{await fleet.close();daemon.kill();fs.rmSync(base,{recursive:true,force:true})})
 for(let i=0;i<100&&!log.includes('Server listening')&&daemon.exitCode===null;i++)await new Promise(r=>setTimeout(r,20))
 a.match(log,/Server listening/)
 const status=await fleet.call('devices',{})
 a.ok(status.devices.every(d=>d.online),log)
 write('alpha/message','authenticated')
 await fleet.call('device_transfer',{from:'alpha',to:'beta',path:'message',destination:'result'})
 a.equal(fs.readFileSync(p('beta/result'),'utf8'),'authenticated')
 await fleet.close()
 const client=new Client({name:'coordinator-test',version:'1'})
 try{
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('devices.cjs'),'coordinate',p('registry')]}))
  const run=await client.callTool({name:'device_parallel',arguments:{tasks:devices.map(({id})=>({device:id,job:'check'}))}})
  a.equal(JSON.parse(run.content[0].text).state,'complete')
  const denied=await client.callTool({name:'device_job',arguments:{device:'alpha',job:'check',command:'echo not-allowed'}})
  a.ok(denied.isError)
 }finally{await client.close()}
 write('hosts','[127.0.0.1]:'+port+' '+key('wrong')+'\n')
 const rejected=new Fleet(loadRegistry(p('registry')))
 try{a.ok((await rejected.call('devices',{})).devices.every(d=>!d.online))}finally{await rejected.close()}
})
