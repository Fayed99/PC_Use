const {test}=require('node:test')
const a=require('node:assert/strict')
const {linuxSession}=require('../src/desktop/linux-session.cjs')
const uid=1000, runtime='/run/user/'+uid
function fixture(type,desktop){
 const values={XDG_RUNTIME_DIR:runtime,XDG_CURRENT_DESKTOP:desktop,XDG_SESSION_TYPE:type,API_TOKEN:'secret',
  DBUS_SESSION_BUS_ADDRESS:'unix:path='+runtime+'/bus',...(type==='wayland'?{WAYLAND_DISPLAY:'wayland-2'}:{DISPLAY:':3',XAUTHORITY:'/home/user/.Xauthority'})}
 const sockets=[runtime+'/bus',runtime+'/wayland-2','/tmp/.X11-unix/X3']
 const stat=async p=>{
  if(!sockets.includes(p)&&![runtime,values.XAUTHORITY,'/tmp/.X11-unix'].includes(p))throw Error('missing')
  return {uid,isSymbolicLink:()=>false,mode:0o700,isSocket:()=>sockets.includes(p),isFile:()=>p===values.XAUTHORITY,isDirectory:()=>p===runtime||p==='/tmp/.X11-unix'}
 }
 return {values,stat}
}
for(const [type,desktop] of [['wayland','Hyprland'],['wayland','GNOME'],['wayland','KDE'],['x11','XFCE'],['x11','X-Cinnamon']]){
 test('local '+desktop+' '+type+' inherits a verified environment without credentials',async()=>{
  const {values,stat}=fixture(type,desktop)
  const out=await linuxSession(values,{platform:'linux',getuid:()=>uid,lstat:stat,execFile:async()=>{throw Error('no systemd')}})
  a.equal(out.XDG_CURRENT_DESKTOP,desktop)
  a.equal(out.API_TOKEN,undefined)
  a.equal(out.XDG_SESSION_TYPE,type)
  a.equal(out.DBUS_SESSION_BUS_ADDRESS,values.DBUS_SESSION_BUS_ADDRESS)
  if(type==='wayland')a.equal(out.WAYLAND_DISPLAY,'wayland-2')
  else {a.equal(out.DISPLAY,':3');a.equal(out.XAUTHORITY,values.XAUTHORITY)}
 })
}
function manager(status,values,stat){
 return {platform:'linux',getuid:()=>uid,lstat:stat,execFile:async(bin,args,opts)=>{
  a.ok(opts.timeout<=1500)
  a.equal(opts.env.API_TOKEN,undefined)
  if(args[0]==='list-sessions')return {stdout:status.map((_,i)=>i+' 1000 user seat0').join('\n')}
  if(args[0]==='show-session')return {stdout:status[Number(args[1])]}
  a.equal(bin,'/usr/bin/systemctl')
  return {stdout:Object.entries(values).map(([k,v])=>k+'='+v).join('\n')}
 }}
}
test('recover the active user session without shell overrides or unrelated desktop secrets',async()=>{
 const {stat,values}=fixture('wayland','Hyprland')
 const active='Active=yes\nRemote=no\nType=wayland\nClass=user'
 const out=await linuxSession({DISPLAY:'attacker:0',API_TOKEN:'secret'},manager([active],values,stat))
 a.equal(out.WAYLAND_DISPLAY,'wayland-2')
 a.equal(out.DBUS_SESSION_BUS_ADDRESS,values.DBUS_SESSION_BUS_ADDRESS)
 a.equal(out.DISPLAY,undefined)
 a.equal(out.API_TOKEN,undefined)
 for(const sessions of [[],[active,active],[active.replace('Remote=no','Remote=yes')],[active.replace('Active=yes','Active=no')]]){
  await a.rejects(linuxSession(values,manager(sessions,values,stat)),/session/i)
 }
 await a.rejects(linuxSession({},manager([active],values,async p=>({...await stat(p),uid:1001}))),/session/i)
 await a.rejects(linuxSession({},manager([active],{...values,WAYLAND_DISPLAY:'../wayland-2'},stat)),/session/i)
})
test('no fallback to remote X11, guessed displays, or missing sockets',async()=>{
 const {stat}=fixture('x11','KDE')
 const deps={platform:'linux',lstat:stat,getuid:()=>uid,execFile:async()=>{throw Error('no systemd')}}
 for(const DISPLAY of [':99','localhost:10','remote:1','',':3;bad'])await a.rejects(linuxSession({DISPLAY},deps),/session/i)
})
test('accepts XWayland X<n>_ socket alongside verified Wayland session',async()=>{
 const sockets=[runtime+'/bus',runtime+'/wayland-1','/tmp/.X11-unix/X0_']
 const stat=async p=>{
  if(!sockets.includes(p)&&![runtime,'/tmp/.X11-unix'].includes(p))throw Error('missing')
  return {uid,isSymbolicLink:()=>false,mode:0o700,isSocket:()=>sockets.includes(p),isFile:()=>false,isDirectory:()=>p===runtime||p==='/tmp/.X11-unix'}
 }
 const values={XDG_RUNTIME_DIR:runtime,XDG_CURRENT_DESKTOP:'Hyprland',XDG_SESSION_TYPE:'wayland',WAYLAND_DISPLAY:'wayland-1',DISPLAY:':0',DBUS_SESSION_BUS_ADDRESS:'unix:path='+runtime+'/bus'}
 const active='Active=yes\nRemote=no\nType=wayland\nClass=user'
 const out=await linuxSession({},manager([active],values,stat))
 a.equal(out.WAYLAND_DISPLAY,'wayland-1')
 a.equal(out.DISPLAY,':0')
 a.equal(out.XDG_RUNTIME_DIR,runtime)
 a.equal(out.DBUS_SESSION_BUS_ADDRESS,values.DBUS_SESSION_BUS_ADDRESS)
})
