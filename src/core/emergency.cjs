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
 signal.throwIfAborted()
 if(request.cancelled)throw Error('Permissions changed')
 return await send(args,{signal})
}

function createPanelFocusController({getWin,captureFocus,restoreFocus,delayFn=ms=>delay(ms)}){
 let previousFocus=null
 let shownForApproval=false
 let wasMinimized=false
 let deciding=false
 const seenPending=new Set()
 let chain=Promise.resolve()

 const enqueue=fn=>{
  const next=chain.then(fn,fn)
  chain=next.catch(()=>{})
  return next
 }

 async function restoreWindowAndFocus({hidePanel,consumeToken,settle}){
  const win=getWin?.()
  if(hidePanel&&shownForApproval&&win&&!win.isDestroyed()){
   if(wasMinimized)win.minimize()
   else win.hide()
   shownForApproval=false
   wasMinimized=false
  }
  const token=previousFocus
  if(consumeToken)previousFocus=null
  if(token){
   const restored=await restoreFocus(token).catch(()=>false)
   if(restored&&settle)await delayFn(120)
  }
 }

 return {
  onPendingChange(pendingItems=[]){
   return enqueue(async()=>{
    const items=Array.isArray(pendingItems)?pendingItems:[]
    const currentKeys=new Set(items.map(p=>p.key))
    for(const key of [...seenPending])if(!currentKeys.has(key))seenPending.delete(key)
    const fresh=items.filter(p=>p&&p.key&&!seenPending.has(p.key)&&!p.desktopDraft)
    for(const key of currentKeys)seenPending.add(key)
    if(!fresh.length){
     if(currentKeys.size===0&&!deciding){
      previousFocus=null
      shownForApproval=false
      wasMinimized=false
     }
     return
    }
    const win=getWin?.()
    if(!win||win.isDestroyed())return
    const visible=typeof win.isVisible==='function'?win.isVisible():true
    const minimized=typeof win.isMinimized==='function'?win.isMinimized():false
    const focused=typeof win.isFocused==='function'?win.isFocused():false
    if(!previousFocus&&!focused){
     previousFocus=await captureFocus().catch(()=>null)
    }
    if(win.isDestroyed())return
    if(!visible){
     shownForApproval=true
     wasMinimized=false
     win.show()
     win.focus()
     win.webContents?.send?.('approvals')
    }else if(minimized){
     shownForApproval=true
     wasMinimized=true
     win.restore()
     win.focus()
     win.webContents?.send?.('approvals')
    }else if(!focused){
     win.show()
     win.focus()
     win.webContents?.send?.('approvals')
    }
   })
  },
  beforeDecide({key,yes,op,remainingPending=0}={}){
   return enqueue(async()=>{
    deciding=true
    if(key)seenPending.delete(key)
    if(yes===true&&(op==='input'||op==='desktop')){
     await restoreWindowAndFocus({
      hidePanel:remainingPending===0,
      consumeToken:remainingPending===0,
      settle:true,
     })
    }
   })
  },
  afterDecide({remainingPending=0}={}){
   return enqueue(async()=>{
    deciding=false
    if(remainingPending===0){
     await restoreWindowAndFocus({
      hidePanel:true,
      consumeToken:true,
      settle:false,
     })
    }
   })
  },
 }
}
module.exports={registerEmergency,stopSharing,dispatchInput,createPanelFocusController}
