'use strict'
const path=require('node:path')
const {parseConfig,discover}=require('./src/integrations/upstreams.cjs')
const {parsePluginJSON}=require('./src/integrations/plugin-sdk.cjs')
const {readIntegrationFile}=require('./src/integrations/integration-file.cjs')
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const entry=(kind,status,...reasons)=>({kind,status,reasons})
const unsupported=(kind,reason)=>entry(kind,'unsupported',reason)
function report(format,rows){
 const entries=rows.map((e,i)=>({index:i+1,...e}))
 const states=new Set(rows.map(e=>e.status))
 return {format,status:states.size===1?rows[0].status:'partial',entries}
}
const reject=(format,message)=>report(format,[unsupported(format,message)])

// All output is selected from local labels. Never echo names, URLs, arguments,
// file paths, authentication headers, parser errors or instructions from a file.
function server(raw,alias){
 const external=alias!==undefined
 if(!object(raw)||Object.hasOwn(raw,'url')===Object.hasOwn(raw,'command'))
  return unsupported('MCP server','Specify exactly one endpoint or executable.')
 const config={...raw}
 const local=Object.hasOwn(raw,'command')
 const kind=local?'Local STDIO':'Remote HTTPS'
 const steps=[]
 if(external){
  if(Object.hasOwn(raw,'id'))return unsupported(kind,'Remove the conflicting server ID.')
  config.id=alias
  config.type??=local?'stdio':'https'
  if(config.type==='http'||config.type==='streamable-http')config.type='https'
  steps.push('Review and enter this entry separately in the PC Use server format.')
 }
 if(config.type!==(local?'stdio':'https'))return unsupported(kind,'Use STDIO or Streamable HTTP over public HTTPS. Legacy SSE is unavailable.')
 if(local){
  if(typeof config.command!=='string'||!config.command.trim()||/[\0\r\n]/.test(config.command))
   return unsupported(kind,'Invalid executable path.')
  if(!path.isAbsolute(config.command)){
   steps.push('Supply the absolute executable path for this operating system.')
   config.command=process.execPath // Validate the remaining fields without resolving or launching the requested command.
  }
 }else if(external&&Object.hasOwn(config,'headers')){
  const headers=config.headers
  if(!object(headers)||Object.keys(headers).length!==1||Object.hasOwn(config,'token')||
    Object.keys(headers)[0].toLowerCase()!=='authorization'||typeof Object.values(headers)[0]!=='string'||
    !/^Bearer [!-~]{1,4096}$/i.test(Object.values(headers)[0]))
   return unsupported(kind,'Only an optional bearer token is supported. Custom headers require a separate adapter.')
  delete config.headers
  steps.push('Supply a scoped bearer token privately in the token field.')
 }
 if(!parseConfig(config))return unsupported(kind,local?
  'Check the server ID, local path, arguments and environment. Extra fields are unsupported.':
  'Check the server ID and public HTTPS endpoint. Use port 443 without credentials, query parameters or fragments.')
 if(/\$\{|\{\{/.test(JSON.stringify(config)))steps.push('Resolve placeholders manually. PC Use does not expand configuration variables.')
 const warning=local?'Executable availability is unverified. Connecting runs code with your account privileges.':
  'DNS, authorization, server availability and tool support are unverified.'
 return entry(kind,steps.length?'needs_setup':'compatible',...steps,warning)
}
function tools(list){
 const format='MCP tool list'
 if(!Array.isArray(list)||!list.length||list.length>64)return reject(format,'Provide 1 to 64 tool definitions.')
 const names=new Set()
 for(const tool of list){
  if(!object(tool)||typeof tool.name!=='string')return reject(format,'Each tool needs a name and input schema.')
  if(names.has(tool.name))return reject(format,'Duplicate tool names prevent unambiguous routing.')
  names.add(tool.name)
 }
 return report(format,list.map(tool=>{
  try{
   discover([tool])
   return entry('MCP tool','compatible','Input shape supported. Only text results can be returned.')
  }catch{return unsupported('MCP tool','Use a supported tool name and up to 32 flat string, number, integer or boolean fields.')}
 }))
}
function inspectJSON(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>256*1024)return reject('JSON','Choose a JSON file up to 256 KiB.')
 let doc
 try{
  doc=JSON.parse(text)
  const visit=(value,depth)=>{
   if(depth>32)throw Error()
   if(value&&typeof value==='object')for(const key of Object.keys(value)){
    if(['__proto__','prototype','constructor'].includes(key))throw Error()
    visit(value[key],depth+1)
   }
  }
  visit(doc,0)
 }catch{return reject('JSON','Invalid JSON, excessive nesting or reserved keys.')}
 if(!object(doc))return reject('Unknown','Expected a JSON object.')
 const has=k=>Object.hasOwn(doc,k)
 const formats=[has('mcpServers'),has('tools'),has('url')||has('command'),has('openapi')||has('swagger'),has('manifest_version')]
 if(formats.filter(Boolean).length!==1)return reject('Unknown','Unrecognized or ambiguous document. Check one format at a time.')
 if(has('mcpServers')){
  if(Object.keys(doc).length!==1||!object(doc.mcpServers))return reject('MCP server map','Select a standalone mcpServers configuration.')
  const servers=Object.entries(doc.mcpServers)
  if(!servers.length||servers.length>64)return reject('MCP server map','Provide 1 to 64 entries.')
  return report('MCP server map',servers.map(([alias,raw])=>server(raw,alias)))
 }
 if(has('tools')){
  if(has('id')||has('version')||has('name')){
   const format='PC Use plugin'
   try{parsePluginJSON(text)}
   catch{return reject(format,'Invalid plugin. Check the 32 KiB limit, read-only operations and fixed relative paths.')}
   return report(format,[entry('Read-only plugin','compatible','Review the manifest in Plugin catalog before enabling it.')])
  }
  if(Object.keys(doc).some(k=>!['tools','nextCursor','_meta'].includes(k)))return reject('MCP tool list','Unexpected fields. Check the tools/list result object.')
  return tools(doc.tools)
 }
 if(has('openapi')||has('swagger'))return reject('OpenAPI','This version has no OpenAPI adapter.')
 if(has('manifest_version'))return reject('Browser extension','A browser extension requires its native host.')
 return report('PC Use MCP server',[server(doc)])
}
const inspectFile=file=>inspectJSON(readIntegrationFile(file))
module.exports={inspectJSON,inspectFile}
if(require.main===module){
 try{
  if(process.argv.length!==3)throw Error()
  const result=inspectFile(process.argv[2])
  console.log(JSON.stringify(result,null,2))
  if(result.status!=='compatible')process.exitCode=2
 }catch{
  console.error('Choose a readable local JSON file up to 256 KiB. Usage: node integration-check.cjs FILE')
  process.exitCode=1
 }
}
