'use strict'
const {test}=require('node:test'),a=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {inspectJSON,inspectFile}=require('../integration-check.cjs')
const check=obj=>inspectJSON(JSON.stringify(obj))
const local={id:'sample',type:'stdio',command:process.execPath,args:[]}
const remote={id:'sample',type:'https',url:'https://example.org/mcp'}
const tool={name:'lookup',inputSchema:{type:'object',properties:{query:{type:'string'}}}}
test('shared validation accepts native configs without launching a process or fetching a URL',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-format-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const marker=path.join(dir,'executed')
 const out=check({...local,args:['-e','require("fs").writeFileSync('+JSON.stringify(marker)+',"bad")'],env:{KEY:'SECRET'}})
 a.equal(out.status,'compatible')
 a.ok(!fs.existsSync(marker))
 a.doesNotMatch(JSON.stringify(out),/SECRET|executed|writeFileSync/)
 a.equal(check(remote).status,'compatible')
 a.equal(check({...local,command:'npx'}).status,'needs_setup')
 for(const url of ['http://example.org','https://127.0.0.1','https://localhost','https://example.org/?key=SECRET','https://example.org:8443']){
  const report=check({...remote,url})
  a.equal(report.status,'unsupported')
  a.ok(!JSON.stringify(report).includes('SECRET'))
 }
})
test('external server maps report transport and missing setup per entry, without copying names, URLs or secrets',()=>{
 const report=check({mcpServers:{SECRET1:{command:'npx',args:['SECRET2']},private:{url:'https://example.org/mcp',headers:{Authorization:'Bearer SECRET3'}},old:{type:'sse',url:'https://example.org'}}})
 a.equal(report.status,'partial')
 a.deepEqual(report.entries.map(e=>e.status),['needs_setup','needs_setup','unsupported'])
 a.deepEqual(report.entries.map(e=>e.index),[1,2,3])
 a.doesNotMatch(JSON.stringify(report),/SECRET|example.org/)
 a.equal(check({mcpServers:{empty:{}}}).status,'unsupported')
 a.equal(check({mcpServers:{bad:{command:'/bin/app',url:remote.url}}}).status,'unsupported')
})
test('tool compatibility follows actual discovery and rejects ambiguous names or unsupported shapes',()=>{
 const complex={name:'complex',inputSchema:{type:'object',properties:{items:{type:'array'}}}}
 const report=check({tools:[tool,complex]})
 a.equal(report.status,'partial')
 a.deepEqual(report.entries.map(e=>e.status),['compatible','unsupported'])
 a.equal(check({tools:[tool,tool]}).status,'unsupported')
 a.equal(check({tools:[{...tool,inputSchema:{type:'object',properties:[]}}]}).status,'unsupported')
 a.equal(check({tools:[{...tool,inputSchema:{type:'object',properties:{key:{type:'string',oneOf:[]}}}}]}).status,'unsupported')
 a.equal(check({tools:Array(65).fill(tool)}).status,'unsupported')
})
test('local plugins use their real parser and unimplemented adapters are never marked ready',()=>{
 const file=path.join(__dirname,'../examples/plugins/project_notes.json')
 a.equal(inspectFile(file).status,'compatible')
 const plugin=JSON.parse(fs.readFileSync(file))
 plugin.tools[0].op='execute_command'
 a.equal(check(plugin).status,'unsupported')
 a.equal(check({openapi:'3.1.0',paths:{}}).status,'unsupported')
 a.equal(check({manifest_version:3,permissions:['tabs']}).status,'unsupported')
 a.equal(check({tools:[tool],mcpServers:{thing:local}}).status,'unsupported')
})
test('invalid and oversized documents return bounded diagnostics with no attacker text',()=>{
 for(const text of ['{"SECRET":','{"__proto__":{"SECRET":1}}','['.repeat(5000)+'0'+']'.repeat(5000),'SECRET'.repeat(50000),'null']){
  const report=inspectJSON(text)
  a.equal(report.status,'unsupported')
  a.ok(JSON.stringify(report).length<1000)
  a.ok(!JSON.stringify(report).includes('SECRET'))
 }
})
