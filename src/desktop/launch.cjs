'use strict'
const {spawn}=require('node:child_process')
const os=require('node:os')

function webURL(value){
 if(typeof value==='string'&&value.length<=4096&&/^https?:\/\//i.test(value)&&!/[\s\\\x00-\x1f\x7f]/.test(value)){
  try{
   const url=new URL(value)
   if(!url.username&&!url.password)return url.href
  }catch{}
 }
 throw Error('Provide an HTTP or HTTPS URL without embedded credentials.')
}

// Only standalone commands qualify. Never interpret shell syntax or forward a
// remote terminal's PATH, loader options or working directory to the desktop.
function desktopCommand({command,sandbox,env,shell}){
 if(process.platform!=='linux'||sandbox||typeof command!=='string'||(env&&Object.keys(env).length)||shell&&!['sh','bash','zsh'].includes(shell))return
 const match=/^(?:\/usr\/bin\/)?(firefox|thunar|nautilus|dolphin|code|gedit|kate|mousepad|mpv|vlc|xdg-open|gio open)(?: +(?:"([^"$`\\]+)"|'([^']+)'|([^\s;&|<>()$`'"\\]+)))?$/.exec(command.trim())
 if(!match)return
 const [,bin,dq,sq,raw]=match
 const target=dq??sq??raw
 const opener=bin==='xdg-open'||bin==='gio open'
 if(target===undefined)return opener?undefined:{action:'launch',app:bin}
 if(!opener&&bin!=='firefox')return
 if(!/^https?:/i.test(target))return
 return {action:'launch',app:opener?'browser':'firefox',url:webURL(target)}
}

function launchEnv(env,session){
 const base={PATH:'/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/snap/bin',HOME:os.homedir()}
 for(const key of ['USER','LOGNAME','LANG','LC_ALL','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_DATA_DIRS','XDG_CACHE_HOME','XDG_CONFIG_DIRS']){
  if(env[key])base[key]=env[key]
 }
 return {...base,...session}
}

const COMMAND_ENV_ALLOW=['PATH','HOME','USER','LANG','LC_ALL','TMPDIR','TEMP','TMP','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_DATA_DIRS','XDG_CACHE_HOME','XDG_CONFIG_DIRS','SystemRoot','ComSpec','USERPROFILE','APPDATA','LOCALAPPDATA','PATHEXT']

// Build a sanitized environment for native (non-sandboxed) shell commands.
// Strips host credentials while inheriting a verified local Linux desktop session.
async function commandEnv({platform=process.platform,hostEnv=process.env,overrides={},session}={}){
 const out={...overrides}
 for(const name of COMMAND_ENV_ALLOW){
  if(hostEnv[name]!==undefined&&!Object.hasOwn(out,name))out[name]=hostEnv[name]
 }
 if(platform==='linux'){
  try{
   const detect=typeof session==='function'?session:require('./linux-session.cjs').linuxSession
   const detected=await detect(hostEnv)
   if(detected&&typeof detected==='object'){
    for(const [name,value] of Object.entries(detected)){
     if(value!==undefined&&!Object.hasOwn(out,name))out[name]=value
    }
   }
  }catch{}
 }
 return out
}

// GUI processes have no terminal pipes or controlling terminal. Observe early
// failures (including desktop helpers exiting nonzero) before reporting success.
function detached(binary,{args,env,signal}){
 return new Promise((resolve,reject)=>{
  signal?.throwIfAborted()
  const child=spawn(binary,args,{env,cwd:env.HOME,detached:true,stdio:'ignore',shell:false})
  let timer,settled=false
  const finish=err=>{
   if(settled)return
   settled=true
   clearTimeout(timer)
   signal?.removeEventListener('abort',abort)
   child.unref()
   if(err)reject(err)
   else resolve({pid:child.pid})
  }
  const abort=()=>{child.kill();finish(signal.reason)}
  child.once('error',finish)
  child.once('exit',code=>finish(code===0?null:Object.assign(Error('Application exited during startup.'),{code:'EXIT',exitCode:code})))
  signal?.addEventListener('abort',abort,{once:true})
  timer=setTimeout(()=>finish(),900)
 })
}
module.exports={desktopCommand,webURL,launchEnv,commandEnv,detached}
