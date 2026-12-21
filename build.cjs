const {execFileSync}=require('node:child_process')
const fs=require('node:fs')
const platform=process.argv[2]||process.platform
const arch=process.argv[2]?(platform==='darwin'?'arm64':'x64'):process.arch
const GOOS=platform==='win32'?'windows':platform
const dir=`bin/${({darwin:'mac',win32:'win'})[platform]||platform}-${arch}`
fs.mkdirSync(dir,{recursive:true})
execFileSync('go',['build','-buildvcs=false','-trimpath','-ldflags=-s -w','-o',dir+'/files'+(GOOS==='windows'?'.exe':''),'./helper'],{stdio:'inherit',env:{...process.env,CGO_ENABLED:'0',GOOS,GOARCH:arch==='x64'?'amd64':arch}})

// Native helpers live outside the ASAR so the OS can open them directly.
if(platform==='linux')fs.copyFileSync('native/input-linux.py',dir+'/input-linux.py')
if(platform==='win32')fs.copyFileSync('native/input-win.ps1',dir+'/input-win.ps1')
if(platform==='darwin'){
 if(process.platform!=='darwin')throw Error('Build the macOS accessibility helper on macOS.')
 execFileSync('swiftc',['-O','native/input-mac.swift','-o',dir+'/input-mac'],{stdio:'inherit'})
}
