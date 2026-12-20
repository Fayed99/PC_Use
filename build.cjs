const {execFileSync}=require('node:child_process')
const fs=require('node:fs')
const platform=process.argv[2]||process.platform
const arch=process.argv[2]?(platform==='darwin'?'arm64':'x64'):process.arch
const GOOS=platform==='win32'?'windows':platform
const dir=`bin/${({darwin:'mac',win32:'win'})[platform]||platform}-${arch}`
fs.mkdirSync(dir,{recursive:true})
execFileSync('go',['build','-buildvcs=false','-trimpath','-ldflags=-s -w','-o',dir+'/files'+(GOOS==='windows'?'.exe':''),'./helper'],{stdio:'inherit',env:{...process.env,CGO_ENABLED:'0',GOOS,GOARCH:arch==='x64'?'amd64':arch}})
