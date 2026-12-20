// Build-time only. No first-run downloads or PATH lookups in the packaged app.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto')
const {execFileSync}=require('node:child_process')
const release='2026.12.2'
const targets={
 'linux-x64':['linux-amd64','758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
 'win-x64':['windows-amd64.exe','6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
 'mac-arm64':['darwin-arm64.tgz','9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3']
}
const platform=process.argv[2]||process.platform
const target=({win32:'win',darwin:'mac'}[platform]||platform)+'-'+(process.argv[2]?(platform==='darwin'?'arm64':'x64'):process.arch)
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
async function download(url,digest){
 const file=path.join('bin','.cache',digest)
 let bytes=await fs.readFile(file).catch(()=>null)
 if(bytes&&hash(bytes)===digest)return bytes
 const response=await fetch(url,{signal:AbortSignal.timeout(120000)})
 if(!response.ok)throw Error(`Download failed: HTTP ${response.status} for ${url}`)
 bytes=Buffer.from(await response.arrayBuffer())
 if(hash(bytes)!==digest)throw Error('Cloudflare release checksum mismatch')
 await fs.mkdir(path.dirname(file),{recursive:true})
 await fs.writeFile(file,bytes)
 return bytes
}
async function prepare(){
 if(!targets[target])throw Error('No pinned cloudflared build for '+target)
 const [asset,digest]=targets[target]
 const bytes=await download(`https://github.com/cloudflare/cloudflared/releases/download/${release}/cloudflared-${asset}`,digest)
 const license=await download(`https://raw.githubusercontent.com/cloudflare/cloudflared/${release}/LICENSE`,'58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd')
 const dir=path.join('bin',target)
 await fs.mkdir(dir,{recursive:true})
 const binary=path.join(dir,platform==='win32'?'cloudflared.exe':'cloudflared')
 const payload=asset.endsWith('.tgz')?execFileSync('tar',['-xzOf','-','cloudflared'],{input:bytes,maxBuffer:128*1024*1024}):bytes
 if(!payload.length)throw Error('Missing cloudflared executable')
 await fs.writeFile(binary+'.tmp',payload,{mode:0o755})
 await fs.rename(binary+'.tmp',binary)
 await fs.writeFile(path.join(dir,'cloudflared-LICENSE.txt'),`cloudflared ${release} — https://github.com/cloudflare/cloudflared\n${license}`)
 console.log('Verified cloudflared',release,target)
}
prepare().catch(err=>{console.error(err.message);process.exitCode=1})
