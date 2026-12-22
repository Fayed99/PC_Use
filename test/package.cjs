// Check that every desktop package contains the current sources and its own helper.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const asar=require('@electron/asar')
const platforms={
 'linux-x64':'linux-unpacked/resources',
 'mac-arm64':'mac-arm64/PC Use.app/Contents/Resources',
 'win-x64':'win-unpacked/resources'
}
const native=(({win32:'win',darwin:'mac'})[process.platform]||process.platform)+'-'+process.arch
const target=process.argv[2]==='native'?native:process.argv[2]
if(target)assert.ok(Object.hasOwn(platforms,target),'Unsupported package: '+target)
const pkg=require('../package.json')
const uiFiles=fs.readdirSync('ui',{recursive:true,withFileTypes:true})
 .filter(entry=>entry.isFile())
 .map(entry=>path.join(entry.parentPath,entry.name))
const sources=[...pkg.build.fileOptions.files.filter(file=>file.endsWith('.cjs')),...uiFiles]
for(const [platform,location] of Object.entries(platforms)){
 if(target&&target!==platform)continue
 const dir=path.resolve('dist',location),file=platform.startsWith('win')?'files.exe':'files'
 assert.ok(fs.readFileSync(path.join(dir,'bin',file)).equals(fs.readFileSync(path.join('bin',platform,file))),platform+' helper mismatch')
 const inputHelper=platform.startsWith('linux')?'input-linux.py':platform.startsWith('win')?'input-win.ps1':'input-mac'
 for(const name of [inputHelper,'cloudflared'+path.extname(file),'cloudflared-LICENSE.txt']){
  const shipped=path.join(dir,'bin',name)
  assert.ok(fs.readFileSync(shipped).equals(fs.readFileSync(path.join('bin',platform,name))),platform+' mismatch: '+name)
  if(name==='cloudflared'||name==='input-mac')fs.accessSync(shipped,fs.constants.X_OK)
 }
 const archive=path.join(dir,'app.asar')
 assert.equal(JSON.parse(asar.extractFile(archive,'package.json')).version,pkg.version,platform+' version mismatch')
 for(const source of sources){
  assert.ok(asar.extractFile(archive,path.normalize(source)).equals(fs.readFileSync(source)),platform+' differs: '+source)
 }
 console.log(platform+' sources and native helper match')
}
