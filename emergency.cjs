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

function stopSharing(control,tunnel,win){
 try{control.pause(true)}
 finally{
  try{tunnel.stop()}
  finally{
   if(!win.isDestroyed()){
    if(win.isMinimized())win.restore()
    win.show()
   }
  }
 }
}

async function dispatchInput(win,request,send=require('./input.cjs').input){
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
