// One workspace per process. Local OS account or SSH authenticates the caller.
const {Control}=require('./src/core/control.cjs')
const {protocol}=require('./src/connectivity/server.cjs')
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js')
const {randomUUID}=require('node:crypto')
const path=require('node:path')

async function main(){
 const root=process.argv[2]
 if(process.argv.length!==3||!root||!path.isAbsolute(root))throw Error('Usage: node headless.cjs /absolute/path/to/shared-folder')
 const control=new Control(), workspace=await control.add(root)
 const allowed=['browse','search','read','read_binary','read_image','extract_document','metadata','duplicates','snapshot']
 const rules=Object.fromEntries(allowed.map(name=>[name,'allow']))
 const client=await control.save({name:'Standard input',rules:{[workspace.id]:rules}})
 const server=protocol(control,client.id,randomUUID(),undefined,new Set(['workspaces',...allowed]))
 control.pause(false)
 process.stdin.once('end',()=>control.pause(true))
 await server.connect(new StdioServerTransport())
}
main().catch(err=>{console.error(err.message);process.exitCode=1})
