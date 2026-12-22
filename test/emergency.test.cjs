const {test}=require('node:test')
const assert=require('node:assert/strict')
const {registerEmergency,stopSharing,dispatchInput}=require('../src/core/emergency.cjs')

test('only advertise an acquired global shortcut and release only that shortcut',()=>{
 const calls=[]
 let callback
 const shortcut={
  register(key,fn){calls.push(key);callback=fn;return true},
  unregister(key){calls.push(key)}
 }
 const handle=registerEmergency(shortcut,()=>calls.push('paused'))
 assert.equal(handle.label,'Ctrl+Shift+F12')
 callback()
 handle.dispose()
 assert.deepEqual(calls,['Control+Shift+F12','paused','Control+Shift+F12'])
})
test('unavailable and conflicting shortcut registrations leave manual pause usable',()=>{
 for(const register of [()=>false,()=>{throw Error('unsupported')}]){
  const handle=registerEmergency({register},()=>assert.fail())
  assert.equal(handle.label,null)
  handle.dispose()
 }
})
test('emergency always pauses first, stops the temporary tunnel and restores the owner window',()=>{
 const events=[]
 stopSharing({pause:value=>events.push(value)}, {stop:()=>events.push('stop')},
  {isDestroyed:()=>false,isMinimized:()=>true,restore:()=>events.push('restore'),show:()=>events.push('show')})
 assert.deepEqual(events,[true,'stop','restore','show'])
})
test('dispatchInput executes silently without hiding, showing, minimizing or focusing the panel',async()=>{
 const events=[]
 const win={
  isDestroyed:()=>false,
  hide:()=>events.push('hide'),
  show:()=>events.push('show'),
  showInactive:()=>events.push('showInactive'),
  minimize:()=>events.push('minimize'),
  focus:()=>events.push('focus'),
 }
 for(const action of ['move','click','scroll','drag','type','shortcut','windows','focus','close']){
  const abort=new AbortController()
  const res=await dispatchInput(win,{abort,args:{action}},(args,deps)=>{
   assert.equal(deps.signal,abort.signal)
   return {ok:true,action:args.action}
  })
  assert.deepEqual(res,{ok:true,action})
 }
 assert.deepEqual(events,[])
 const preAborted=new AbortController()
 preAborted.abort()
 await assert.rejects(dispatchInput(win,{abort:preAborted,args:{action:'type'}},()=>assert.fail()),{name:'AbortError'})
 await assert.rejects(dispatchInput(win,{abort:new AbortController(),cancelled:true,args:{action:'type'}},()=>assert.fail()),/Permissions changed/)
 assert.deepEqual(events,[])
})

test('panel focus controller stays silent without approvals, surfaces only on explicit approval, and restores previous focus',async()=>{
 const {createPanelFocusController}=require('../src/core/emergency.cjs')
 const events=[]
 let visible=false,focused=false,minimized=false
 const win={
  isDestroyed:()=>false,
  isVisible:()=>visible,
  isFocused:()=>focused,
  isMinimized:()=>minimized,
  show:()=>{visible=true;events.push('show')},
  hide:()=>{visible=false;focused=false;events.push('hide')},
  minimize:()=>{minimized=true;focused=false;events.push('minimize')},
  restore:()=>{minimized=false;visible=true;events.push('restore')},
  focus:()=>{focused=true;events.push('focus')},
  webContents:{send:ch=>events.push('ipc:'+ch)},
 }
 const restored=[]
 const ctrl=createPanelFocusController({
  getWin:()=>win,
  captureFocus:async()=>{events.push('capture');return {backend:'hyprland',id:'0xabc'}},
  restoreFocus:async token=>{restored.push(token);events.push('restore:'+token.id);return true},
  delayFn:async()=>{},
 })

 // Silent MCP requests with no pending approvals never touch the window
 await ctrl.onPendingChange([])
 await ctrl.onPendingChange([])
 assert.deepEqual(events,[])

 // Desktop-initiated drafts do not steal focus
 await ctrl.onPendingChange([{key:'draft-1',desktopDraft:true,op:'workflow_create'}])
 assert.deepEqual(events,[])

 // Explicit remote approval captures previous app and surfaces hidden panel
 await ctrl.onPendingChange([{key:'req-1',op:'input'}])
 assert.deepEqual(events,['capture','show','focus','ipc:approvals'])

 // Approving an input action hides the panel and restores previous focus BEFORE dispatch
 events.length=0
 await ctrl.beforeDecide({key:'req-1',yes:true,op:'input',remainingPending:0})
 assert.deepEqual(events,['hide','restore:0xabc'])
 assert.deepEqual(restored,[{backend:'hyprland',id:'0xabc'}])

 // Non-input approval on a visible unfocused panel restores focus without hiding the user's open window
 events.length=0;restored.length=0;visible=true;focused=false;minimized=false
 await ctrl.onPendingChange([{key:'req-2',op:'write'}])
 assert.deepEqual(events,['capture','show','focus','ipc:approvals'])
 events.length=0
 await ctrl.beforeDecide({key:'req-2',yes:true,op:'write',remainingPending:0})
 assert.deepEqual(events,[])
 await ctrl.afterDecide({key:'req-2',yes:true,op:'write',remainingPending:0})
 assert.deepEqual(events,['restore:0xabc'])
 assert.equal(visible,true)
})

test('emergency invalidates sessions and stops tunnels even if pause cleanup throws',()=>{
 const events=[]
 assert.throws(()=>stopSharing({pause(){throw Error('cleanup')}},{stop(){events.push('stop')}},
  {isDestroyed:()=>true},{revokeSessions(){events.push('revoke')}}),/cleanup/)
 assert.deepEqual(events,['revoke','stop'])
})
