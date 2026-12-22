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
test('cancellation while hidden interrupts the grace period and restores the window',async()=>{
 const events=[],abort=new AbortController()
 const win={isDestroyed:()=>false,hide:()=>events.push('hide'),showInactive:()=>events.push('show')}
 const request=dispatchInput(win,{abort,args:{action:'type'}},()=>assert.fail())
 abort.abort()
 await assert.rejects(request,{name:'AbortError'})
 assert.deepEqual(events,['hide','show'])
})
test('dispatch uses the owner cancellation signal and never hides the window for listing',async()=>{
 const abort=new AbortController()
 const result=await dispatchInput({}, {abort,args:{action:'windows'}},(args,deps)=>{
  assert.equal(deps.signal,abort.signal)
  return args.action
 })
 assert.equal(result,'windows')
})

test('emergency invalidates sessions and stops tunnels even if pause cleanup throws',()=>{
 const events=[]
 assert.throws(()=>stopSharing({pause(){throw Error('cleanup')}},{stop(){events.push('stop')}},
  {isDestroyed:()=>true},{revokeSessions(){events.push('revoke')}}),/cleanup/)
 assert.deepEqual(events,['revoke','stop'])
})
