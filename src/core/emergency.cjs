'use strict'
const {setTimeout:delay}=require('node:timers/promises')
const accelerator='Control+Shift+F12'

function registerEmergency(shortcuts,stop){
 // Registration can fail on a busy accelerator or unsupported desktop.
 try{
  if(shortcuts.register(accelerator,stop)){
   return {label:'Ctrl+Shift+F12',dispose:()=>shortcuts.unregister(accelerator)}
  }
 }catch{}
 return {label:null,dispose(){}}
}

function stopSharing(control,tunnel,win,service){
 // Always attempt every independent stop action, even if one backend fails.
 let failure
 function attempt(fn){
  try{fn()}catch(error){failure??=error}
 }
 attempt(()=>control.pause(true))
 attempt(()=>service?.revokeSessions())
 attempt(()=>tunnel.stop())
 attempt(()=>{
  if(!win.isDestroyed()){
   if(win.isMinimized())win.restore()
   win.show()
  }
 })
 control.emergencyCount=(control.emergencyCount||0)+1
 control.ownerEvent?.(failure?'Emergency stop · check cleanup':'Emergency stop')
 control.notify?.()
 if(failure)throw failure
}

async function dispatchInput(win,request,send=require('../desktop/input.cjs').input){
 const {args,abort:{signal}}=request
 const direct=['move','click','scroll','drag','type','shortcut'].includes(args.action)
 signal.throwIfAborted()
 if(direct)win.hide()
 try{
  if(direct)await delay(600,undefined,{signal})
  signal.throwIfAborted()
  if(request.cancelled)throw Error('Permissions changed')
  return await send(args,{signal})
 }finally{
  if(direct&&!win.isDestroyed())win.showInactive()
 }
}
module.exports={registerEmergency,stopSharing,dispatchInput}
