const {app,BrowserWindow,ipcMain,dialog,shell,globalShortcut,Tray,Menu,nativeImage}=require('electron')
const fs=require('node:fs'),path=require('node:path'),exec=require('node:util').promisify(require('node:child_process').execFile)
const {Control}=require('./src/core/control.cjs'),{workspace,available,block}=require('./src/files/files.cjs'),{start}=require('./src/connectivity/server.cjs')
const {RelayLink,parseBundle}=require('./src/connectivity/relay-link.cjs')
let changingEndpoint=false,registryCatalog
const skillReview=new (require('./src/integrations/skill-review.cjs').SkillReview)()
const {QuickTunnel,verify}=require('./src/connectivity/tunnel.cjs')
const {detectCapabilities,refreshCapabilities}=require('./src/core/capabilities.cjs')
const {registerEmergency,stopSharing,dispatchInput,createPanelFocusController}=require('./src/core/emergency.cjs')
const {captureActiveWindow,restoreActiveWindow}=require('./src/desktop/input.cjs')
const {createAppAccess,routeInput}=require('./src/desktop/app-access.cjs')
let appAccess,activeInput=null,emergency,tray=null,quitting=false
const checkpoints=new (require('./src/execution/sandbox-checkpoints.cjs').Checkpoints)()
const {Fleet,loadRegistry}=require('./devices.cjs')
function registryPath(){
 const isolated=app.commandLine.hasSwitch('user-data-dir')&&app.commandLine.hasSwitch('ephemeral-port')
 return path.join(app.getPath(isolated?'userData':'home'),'.ssh','pc-use','registry.json')
}
const {startTabBridge}=require('./src/desktop/tab-bridge.cjs')
let win,c,service,config,status='',volumes=[],timer,tunnel,updateInfo={current:require('./package.json').version,available:false}
function binDir(){
 const platform=({darwin:'mac',win32:'win'})[process.platform]||process.platform
 return app.isPackaged?path.join(process.resourcesPath,'bin'):path.join(__dirname,'bin',platform+'-'+process.arch)
}
const {DEFAULT_REPO:REPO,checkForUpdate}=require('./src/core/updates.cjs')
async function checkUpdate(){
 const current=require('./package.json').version
 try{
  updateInfo=await checkForUpdate({current,repo:REPO,platform:process.platform})
  changed()
  return updateInfo
 }catch(err){
  updateInfo={current,latest:updateInfo.latest||current,available:Boolean(updateInfo.available),releaseUrl:`https://github.com/${REPO}/releases`,downloadUrl:updateInfo.downloadUrl||`https://github.com/${REPO}/releases`,checkedAt:Date.now(),error:err.message}
  changed()
  throw err
 }
}
// Only public OAuth registrations persist across restarts.
let registrationsFile
const registrations={
 load:()=>registrationsFile&&fs.existsSync(registrationsFile)?JSON.parse(fs.readFileSync(registrationsFile,'utf8')):[],
 save:list=>{if(!registrationsFile)return;fs.writeFileSync(registrationsFile+'.tmp',JSON.stringify(list),{mode:0o600});fs.renameSync(registrationsFile+'.tmp',registrationsFile)}
}
const providers={Claude:'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',ChatGPT:'https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt',Gemini:'https://support.google.com/gemini/answer/17209137'}
const connectors={
 Ngrok:'https://ngrok.com/docs/getting-started/',
 LocalhostRun:'https://localhost.run/docs/',
 Pinggy:'https://pinggy.io/docs/',
 Caddy:'https://caddyserver.com/docs/quick-starts/reverse-proxy',
 ChatGPT:'https://chatgpt.com/plugins',
 Gemini:'https://gemini.google.com/apps',
 Claude:'https://claude.ai/customize/connectors',
 Cloudflare:'https://dash.cloudflare.com/?to=/:account/tunnels',
 Tailscale:'https://tailscale.com/download',
 TailscaleAdmin:'https://login.tailscale.com/admin/dns'
}
async function discover(){
 let roots=['/']
 if(process.platform==='win32'){
 const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
 roots=(await exec(ps,['-NoProfile','-NonInteractive','-Command','[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq "Fixed" -and $_.IsReady } | ForEach-Object { $_.RootDirectory.FullName }'],{encoding:'utf8',timeout:5000,windowsHide:true})).stdout.trim().split(/\r?\n/).filter(x=>/^[a-z]:\\$/i.test(x))
 }else if(process.platform==='darwin')roots.push('/Users')
 else{
 const mounts=(await fs.promises.readFile('/proc/self/mountinfo','utf8')).split('\n')
 for(const line of mounts){
 const [pre,post]=line.split(' - '),p=pre.split(' ')[4]
 if(p&&p!=='/'&&/^(ext[234]|btrfs|xfs|f2fs|zfs) \/dev\//.test(post)&&!/^\/(run|media|mnt|boot|var|etc|sys|proc|dev)(\/|$)/.test(p))roots.push(p.replaceAll('\\040',' '))
 }
 }
 const found=[]
 for(const root of new Set(roots))try{
 const w=await workspace(root,`Volume ${found.length+1}`,true)
 if(!found.some(v=>v.identity===w.identity))found.push(w)
 }catch{}
 return found
}
const panelFocus=createPanelFocusController({
 getWin:()=>win,
 captureFocus:()=>captureActiveWindow({ownPid:process.pid}),
 restoreFocus:token=>restoreActiveWindow(token),
})
function refreshTray(){
 if(!tray||tray.isDestroyed?.())return
 const visible=Boolean(win&&!win.isDestroyed()&&win.isVisible()&&!win.isMinimized())
 const pendingCount=c?c.pending().length:0
 const captures=c?.screenCapture?.list()||[]
 const statusLabel=c?.paused?'Sharing paused':pendingCount?`Sharing active · ${pendingCount} pending`:captures.length?'Sharing active · Screen capture active':'Sharing active'
 tray.setToolTip(`PC Use — ${statusLabel}`)
 tray.setContextMenu(Menu.buildFromTemplate([
  {label:visible?'Hide PC Use panel':'Open PC Use',click:()=>{
   if(!win||win.isDestroyed())return
   if(visible)win.hide()
   else{if(win.isMinimized())win.restore();win.show();win.focus()}
   refreshTray()
  }},
  {type:'separator'},
  ...(captures.length?[{label:'Stop screen capture',click:()=>{c?.stopScreenCapture();refreshTray()}}]:[]),
  {label:c?.paused?'Resume sharing':'Pause sharing',enabled:Boolean(c&&service&&!status),click:()=>{
   if(!c)return
   c.pause(!c.paused)
   refreshTray()
  }},
  {label:'Emergency stop',click:()=>emergencyStop()},
  {type:'separator'},
  {label:'Quit PC Use',click:()=>{quitting=true;app.quit()}},
 ]))
}
function changed(){
 clearTimeout(timer);timer=setTimeout(()=>{
  if(win&&!win.isDestroyed())win.webContents.send('changed')
  refreshTray()
 },80)
}
function notify(){
 if(config){
 try{fs.writeFileSync(config+'.tmp',JSON.stringify(c.data),{mode:0o600});fs.renameSync(config+'.tmp',config)}
 catch{c.paused=true;c.clear();status='Could not save settings. Sharing paused.'}
 }
 changed()
 if(c&&!app.commandLine.hasSwitch('ephemeral-port')){
  void panelFocus.onPendingChange(c.pending())
 }
}
async function listen(){
 const old=service;service=null;status='';await old?.close()
 const isolated=app.commandLine.hasSwitch('user-data-dir')&&app.commandLine.hasSwitch('ephemeral-port')
 try{service=await start(c,isolated?0:47663,{clients:registrations})}catch(e){status='Server unavailable · '+(e.code||'check settings')}
}
async function checkPermanent(){
 const current=service,origin=c.data.origin
 if(!current||status)throw Error('Local server is offline. Restart PC Use and try again.')
 if(!origin||new URL(origin).hostname.endsWith('.trycloudflare.com'))throw Error('Save your public HTTPS address first.')
 try{await verify(origin,current.marker,AbortSignal.timeout(9000))}
 catch{throw Error('Could not verify this address. Check that the tunnel or relay is running and forwards the entire hostname to '+current.local+' (leave the path blank).')}
 if(current!==service)throw Error('Address changed. Check again.')
}
const checks=new WeakMap()
 async function state(){
 const folders=c.data.folders
 const [capabilities]=await Promise.all([
  detectCapabilities({electron:require('electron'),binDir:binDir()}),
  ...folders.map(async w=>{
   if(!checks.has(w)){
    const check=available(w)
    checks.set(w,check)
    check.then(()=>setTimeout(()=>checks.delete(w),2000).unref())
   }
   w.available=await checks.get(w)
  })
 ])
  const {skills,...settings}=c.data
  return {...settings,runningTerminals:c.tasks.runningCount(),skillCatalog:c.skills.catalog.list(),skillGrants:c.skills.state(),relay:c.relay.state,upstreams:c.upstreams.state(),pluginCatalog:c.plugins.catalog.list(),pluginGrants:c.plugins.state(),checkpoints:checkpoints.list(),deviceReady:fs.existsSync(registryPath()),deviceGrants:[...c.deviceGrants.values()].map(({id,expiresAt,fleet})=>({id,expiresAt,devices:fleet.status})),sharedTabs:c.tabBridge?.status()||[],screenCaptures:c.screenCapture?.list()||[],activeInput,emergencyCount:c.emergencyCount||0,emergencyShortcut:emergency?.label??null,trust:Object.fromEntries(c.trust),backups:c.history(),limits:c.limits(),version:require('./package.json').version,update:updateInfo,paused:c.paused,pending:c.pending(),error:status,local:service?.local,volumes:volumes.map(w=>w.root),web:tunnel.state,capabilities}
}
function emergencyStop(){
 try{stopSharing(c,tunnel,win,service)}
 catch{
  status='Emergency cleanup incomplete. Quit PC Use and check for running tasks and tunnels.'
  changed()
 }
}
async function handle(e,cmd,p){
 if(e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame)throw Error('Desktop access only')
 switch(cmd){
 case 'state':return state()
 case 'exportAudit':{
  const picker=await dialog.showSaveDialog(win,{title:'Save activity report to a private folder',defaultPath:'pc-use-activity-'+Date.now()+'.json',filters:[{name:'JSON report',extensions:['json']}]})
  if(picker.canceled||!picker.filePath)return false
  await require('./src/core/audit-export.cjs').writeAudit(picker.filePath,c.data.log)
  c.ownerEvent('Activity exported')
  notify()
  return true
 }
 case 'refreshCapabilities':{
  const caps=await refreshCapabilities({electron:require('electron'),binDir:binDir()})
  changed()
  return caps
 }
 case 'listInputApps':{
  try{return await appAccess.list()}
  catch(err){return {apps:[],installed:[],error:err.message}}
 }
 case 'reviewInput':{
  c.reviewInput(p)
  if(status)throw Error(status)
  return
 }
 case 'startTrust':return c.startTrust(p)
 case 'endTrust':return c.endTrust(p)
 case 'limitAccess':return c.limitAccess(p.id,p.minutes)
 case 'proposeWorkflow':return c.proposeWorkflow(p.id,p.plan)
 case 'workflowResume':return c.workflows.resume(p)
 case 'workflowCancel':return c.workflows.cancel(p)
 case 'workflowHook':return c.workflows.issue(p)
 case 'schedules':return c.data.clients.flatMap(client=>c.automations.list({id:client.id}).map(s=>({...s,client:client.name})))
 case 'stopSchedule':return c.automations.cancel({id:p.id},p.key)
 case 'checkpointCapture':{
  const w=c.data.folders.find(w=>w.id===p)
  if(!w)throw Error('Select an available shared folder.')
  const result=await checkpoints.capture(w)
  if(!c.data.folders.includes(w)){checkpoints.forget(result.key);throw Error('Folder removed.')}
  changed()
  return result
 }
 case 'checkpointReview':return checkpoints.review(p)
 case 'checkpointRestore':{
  const result=await checkpoints.restore(p.key,p.path,p.version)
  if(result.restored)c.log({client:'Owner',workspace:c.data.folders.find(w=>w.id===result.workspace)?.name,op:'restore',args:{path:result.path}},'Restored from checkpoint')
  return result
 }
 case 'checkpointForget':checkpoints.forget(p);changed();return
 case 'restore':return c.restore(p)
 case 'resources':return require('./src/desktop/system.cjs').snapshot()
 case 'runningTerminals':return c.tasks.runningCount()
 case 'sessions':return c.tasks.list()
 case 'output':{
  const task=c.tasks.items.get(p)
  if(!task)throw Error('Terminal no longer available')
  return require('./src/execution/tasks.cjs').output(task)
 }
 case 'stopSession':{
  const task=c.tasks.items.get(p)
  if(task&&c.tasks.stop(p))c.log({client:task.client,workspace:task.folder,args:{},op:'terminal_cancel'},'Stopped by owner')
  return
 }
 case 'upstreamConnect':return c.upstreams.connect(p)
 case 'upstreamGrant':return c.upstreams.grant(p)
 case 'upstreamRemove':return c.upstreams.remove(p)
 case 'registryBrowse':return registryCatalog.browse(p)
 case 'skillCancel':skillReview.clear(p);return
 case 'skillInstall':return c.skills.install(skillReview.take(p))
 case 'skillGrant':return c.skills.grant(p)
 case 'skillView':return c.skills.catalog.get(p)
 case 'skillRemove':return c.skills.remove(p)
 case 'skillCheck':{
  skillReview.clear()
  const picker=await dialog.showOpenDialog(win,{properties:['openFile'],title:'Review a local SKILL.md',filters:[{name:'Agent skill',extensions:['md']}]})
  if(picker.canceled||picker.filePaths.length!==1)return null
  return skillReview.open(picker.filePaths[0])
 }
 case 'integrationCheck':{
  const picker=await dialog.showOpenDialog(win,{properties:['openFile'],title:'Check integration compatibility',filters:[{name:'JSON configuration',extensions:['json']}]})
  if(picker.canceled||picker.filePaths.length!==1)return null
  return require('./integration-check.cjs').inspectFile(picker.filePaths[0])
 }
 case 'pluginPick':{
  const picker=await dialog.showOpenDialog(win,{properties:['openFile'],title:'Review a PC Use plugin',filters:[{name:'Plugin manifest',extensions:['json']}]})
  if(picker.canceled||!picker.filePaths.length)return null
  return require('./tools/plugin-check.cjs').checkPluginFile(picker.filePaths[0])
 }
 case 'pluginInstall':return c.plugins.install(p)
 case 'pluginRemove':return c.plugins.remove(p)
 case 'pluginGrant':return c.plugins.grant(p)
 case 'pick':{
 const picker=await dialog.showOpenDialog(win,{properties:['openDirectory'],title:'Select a folder to share'})
 if(!picker.canceled)return c.add(picker.filePaths[0]);return null}
 case 'rename':{const w=c.data.folders.find(w=>w.id===p.id);if(w&&p.name.trim()&&p.name.length<=64){require('./src/core/credential-guard.cjs').requireClean(p.name);w.name=p.name.trim();notify()}break}
 case 'remove':checkpoints.removeWorkspace(p);c.remove(p);break
 case 'restrict':c.restrict(p);if(status)throw Error(status);return
 case 'save':{
 const old=c.data.clients.find(v=>v.id===p.id)
 const roots=old?.whole&&p.whole?old.volumes:volumes
 if(p.whole&&!p.confirmed)throw Error('Confirm whole computer access first.')
  const saved=await c.save(p,roots)
  if(status&&service)throw Error(status)
  return saved}
 case 'devicePreview':return loadRegistry(registryPath())
 case 'shareDevices':{
  const registry=loadRegistry(registryPath())
  if(JSON.stringify(registry)!==JSON.stringify(p.registry))throw Error('Device registry changed. Review it again.')
  const fleet=new Fleet(registry)
  c.shareDevices(p.id,fleet)
  if(c.deviceGrants.has(p.id))fleet.monitor(changed)
  break
 }
 case 'disconnectDevice':{
  const grant=c.deviceGrants.get(p.id)
  if(!grant)throw Error('Device access ended.')
  await grant.fleet.disconnect(p.device)
  changed()
  break
 }
 case 'stopDevices':c.stopDevices(p);notify();break
 case 'issueTab':
  if(!c.tabBridge)throw Error('Tab sharing needs local port 47664. Close any other PC Use instance and restart.')
  return c.tabBridge.issue(p.id,p.workspace)
 case 'stopTab':c.tabBridge?.clear(p);break
 case 'stopScreenCapture':c.stopScreenCapture(p);break
 case 'emergencyStop':emergencyStop();return
 case 'pause':if(!p&&(!service||status))throw Error('Start the server before sharing.');c.pause(p);break
 case 'limits':c.setLimits(p);break
 case 'checkUpdate':return checkUpdate()
 case 'openUpdate':{
  const url=typeof p==='string'&&p.startsWith(`https://github.com/${REPO}/`)?p:`https://github.com/${REPO}/releases`
  return shell.openExternal(url)}
 case 'decide':{
  const req=c.queue.get(p.key)
  const remaining=Math.max(0,c.queue.size-(req?1:0))
  const isolatedTest=app.commandLine.hasSwitch('ephemeral-port')
  if(!isolatedTest)await panelFocus.beforeDecide({key:p.key,yes:p.yes,op:req?.op,remainingPending:remaining})
  try{return await c.decide(p.key,p.yes)}
  finally{if(!isolatedTest)await panelFocus.afterDecide({key:p.key,yes:p.yes,op:req?.op,remainingPending:c.queue.size})}
 }
 case 'revoke':c.revoke(p);if(!c.data.clients.length)tunnel.stop();break
 case 'webStop':tunnel.stop();break
 case 'checkPermanent':return checkPermanent()
 case 'web':case 'pair':case 'local':{
  if(!service||status)throw Error('Check Server setup before connecting.')
  if(cmd==='local')return service.localToken(p)
  if(cmd==='web')return tunnel.pair(p)
   const current=service,generation=c.epoch
   await checkPermanent()
   if(generation!==c.epoch)throw Error('Sharing changed. Start pairing again.')
   return current.pair(p)}
 case 'connector':case 'help':{
  const destinations=cmd==='connector'?connectors:providers
  if(typeof p!=='string'||!Object.hasOwn(destinations,p))throw Error('Unknown destination')
  return shell.openExternal(destinations[p])}
 case 'relayStop':
  c.pause(true)
  return c.relay.state
 case 'relayConnect':{
  if(changingEndpoint)throw Error('Wait for the address change to finish.')
  let bundle
  try{bundle=parseBundle(p)}catch{throw Error('Use a valid private relay file with a public HTTPS hostname.')}
  changingEndpoint=true
  try{
   c.pause(true)
   tunnel.stop()
   c.data.origin=bundle.origin
   c.data.connectionMethod='relay'
   const starting=listen()
   const generation=c.epoch
   await starting
   notify()
   if(!service||status||!c.paused||generation!==c.epoch)throw Error('Relay setup interrupted. Review Server setup and try again.')
   c.relay.connect(bundle,service)
   return c.relay.state
  }finally{changingEndpoint=false}
 }
 case 'endpoint':{
  if(changingEndpoint)throw Error('Wait for the address change to finish.')
  const method=typeof p==='string'?'relay':p?.method
  if(!['ngrok','pinggy','localhostrun','tailscale','cloudflare','relay','caddy'].includes(method))throw Error('Unknown connection provider')
  if(typeof p!=='string')p=p.address
  let origin=''
  if(p.trim()){
  let u
  try{u=new URL(p.trim())}catch{throw Error('Enter a full HTTPS address, such as https://mcp.example.com.')}
  if(u.protocol!=='https:'||u.username||u.password||!['/','/mcp','/mcp/'].includes(u.pathname)||u.hash||u.search||u.port)throw Error('Enter an HTTPS address with no extra path other than /mcp.')
  if(u.hostname.endsWith('.trycloudflare.com'))throw Error('That is a temporary address. Use Start temporary setup instead.')
  origin=u.origin
  }
  c.data.connectionMethod=origin?method:undefined
  if(origin===c.data.origin&&service&&!status&&(!c.relay.session||method==='relay')){notify();return state()}
  changingEndpoint=true
  try{c.pause(true);c.data.origin=origin;await listen();notify()}
  finally{changingEndpoint=false}
  if(status)throw Error(status)
  break}
 default:throw Error('Unknown action')
 }
 return state()
}
if(!app.requestSingleInstanceLock())app.quit()
else{
 app.on('second-instance',()=>{if(win?.isMinimized())win.restore();win?.show();win?.focus()})
 app.whenReady().then(async()=>{
 const dir=app.getPath('userData');fs.mkdirSync(dir,{recursive:true,mode:0o700})
 const previous=path.join(app.getPath('appData'),'FolderPort')
 block.push(dir,previous,process.resourcesPath,path.dirname(process.execPath))
 registryCatalog=new (require('./src/integrations/registry-catalog.cjs').RegistryCatalog)(path.join(dir,'mcp-registry-cache.json'))
 const filename=path.join(dir,'access.json')
 const legacy=path.join(previous,'access.json')
 if(!app.commandLine.hasSwitch('user-data-dir')&&!fs.existsSync(filename)&&fs.existsSync(legacy)){
  fs.copyFileSync(legacy,filename,fs.constants.COPYFILE_EXCL)
 }
 const data=fs.existsSync(filename)?JSON.parse(fs.readFileSync(filename,'utf8')):undefined
  c=new Control(data,notify,process.platform==='linux'?undefined:p=>shell.trashItem(p));config=filename
  c.onCaptureChange=changed
  c.relay=new RelayLink(changed)
  c.expire()
  try{c.tabBridge=await startTabBridge(c,app.commandLine.hasSwitch('ephemeral-port')?0:47664)}
  catch(err){console.warn('Browser tab sharing unavailable',err.code)}
  appAccess=createAppAccess(binDir())
  c.desktopInput=async r=>{
   activeInput={client:r.client,app:r.inputTarget?.name||(r.inputApps?'Selected apps':'Desktop')}
   if(!win.isDestroyed())win.webContents.send('changed')
   try{return await routeInput(r,appAccess,req=>dispatchInput(win,req))}
   finally{activeInput=null;changed()}
  }
  tunnel=new QuickTunnel(c,path.join(binDir(),process.platform==='win32'?'cloudflared.exe':'cloudflared'),changed)
 registrationsFile=path.join(dir,'oauth-clients.json')
 volumes=await discover().catch(()=>[])
 await listen()
 win=new BrowserWindow({width:1180,height:900,minWidth:420,minHeight:460,icon:path.join(__dirname,'ui/icon.png'),backgroundColor:'#101010',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
 win.setMenu(null)
 const isTestMode=app.commandLine.hasSwitch('ephemeral-port')
 // Disposable desktop tests must never take over the owner's global shortcut or system tray.
 if(!isTestMode){
  emergency=registerEmergency(globalShortcut,emergencyStop)
  try{
   const img=nativeImage.createFromPath(path.join(__dirname,'ui/icon.png'))
   tray=new Tray(img.isEmpty()?path.join(__dirname,'ui/icon.png'):img.resize({width:22,height:22}))
   tray.on('click',()=>{
    if(!win||win.isDestroyed())return
    if(win.isVisible()&&!win.isMinimized()&&win.isFocused())win.hide()
    else{if(win.isMinimized())win.restore();win.show();win.focus()}
    refreshTray()
   })
   refreshTray()
  }catch{tray=null}
 }
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 win.webContents.on('will-navigate',e=>e.preventDefault())
 win.webContents.on('render-process-gone',()=>{c.pause(true);tunnel.stop()})
 win.webContents.on('did-start-loading',()=>{skillReview.clear();c.pause(true)})
 ipcMain.handle('desktop',handle)
 setInterval(()=>{if(!c.paused)c.upstreams.tick().catch(()=>c.pause(true))},15000).unref()
 setInterval(()=>{if(!c.paused)Promise.all([c.automations.tick(),c.workflows.tick()]).catch(()=>c.pause(true))},1000).unref()
 setInterval(()=>c.expire(),1000).unref()
 win.on('close',e=>{
  if(!quitting&&!isTestMode&&tray&&!tray.isDestroyed?.()){
   e.preventDefault()
   win.hide()
   refreshTray()
   return
  }
  c.pause(true)
 })
 win.on('show',()=>refreshTray())
 win.on('hide',()=>refreshTray())
 win.on('unresponsive',()=>c.pause(true))
 await win.loadFile(path.join(__dirname,'ui/index.html'))
 if(!isTestMode)setTimeout(()=>checkUpdate().catch(()=>{}),5000).unref()
 }).catch(e=>{dialog.showErrorBox('PC Use could not start',e.message);app.quit()})
 app.on('activate',()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus()}})
 app.on('window-all-closed',()=>{if(quitting||!tray)app.quit()})
 app.on('before-quit',()=>{quitting=true;c?.pause(true);emergency?.dispose();c?.clear();c?.tabBridge?.close();tunnel?.stop();service?.close();try{tray?.destroy()}catch{}})
}
