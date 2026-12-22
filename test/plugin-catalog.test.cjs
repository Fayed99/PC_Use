const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module')

// Use real plugin-sdk.cjs when present; provide a strict contract stub only if t12 has not landed it yet.
const sdkPath=path.join(__dirname,'..','src','integrations','plugin-sdk.cjs')
let restoreResolve=null
if(!fs.existsSync(sdkPath)){
 const IDENT=/^[a-z][a-z0-9_]{0,31}$/
 const OPS=new Set(['browse','read','metadata','duplicates','snapshot','search','find_files','semantic_search'])
 const stubSdk={
  definePlugin(raw){
   if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid plugin')
   const {id,name,description,version,tools,...rest}=raw
   if(Object.keys(rest).length)throw Error('Unexpected plugin fields')
   if(typeof id!=='string'||!IDENT.test(id))throw Error('Invalid plugin id')
   if(typeof name!=='string'||!name.trim())throw Error('Invalid plugin name')
   if(typeof description!=='string'||!description.trim())throw Error('Invalid plugin description')
   if(version!=='1.0.0')throw Error('Invalid plugin version')
   if(!Array.isArray(tools)||!tools.length)throw Error('Invalid plugin tools')
   const seen=new Set()
   for(const t of tools){
    if(!t||typeof t!=='object'||!IDENT.test(t.name)||seen.has(t.name)||!OPS.has(t.op)||!t.args||typeof t.args!=='object')throw Error('Invalid tool')
    seen.add(t.name)
   }
   return structuredClone({id,name,description,version,tools})
  },
  parsePluginJSON(text){
   if(typeof text!=='string')throw Error('Expected JSON string')
   return stubSdk.definePlugin(JSON.parse(text))
  }
 }
 const origLoad=Module._load
 Module._load=function(request,parent,isMain){
  if(request==='./plugin-sdk.cjs'&&parent?.filename===path.join(__dirname,'..','src','integrations','plugin-catalog.cjs')){
   return stubSdk
  }
  return origLoad.apply(this,arguments)
 }
 restoreResolve=()=>{Module._load=origLoad}
}

const {PluginCatalog,bundledPlugins}=require('../src/integrations/plugin-catalog.cjs')

function makePlugin(id,overrides={}){
 return {
  id,
  name:`Plugin ${id}`,
  description:`Read-only helper ${id}.`,
  version:'1.0.0',
  tools:[{name:'list_root',description:'Browse root.',op:'browse',args:{path:'.'}}],
  ...overrides
 }
}

test('bundledPlugins provides 2 valid read-only plugins and PluginCatalog lists deep-cloned rows with canonical sha256 digests',()=>{
 a.equal(Array.isArray(bundledPlugins),true)
 a.equal(bundledPlugins.length,2)
 const data={}
 const catalog=new PluginCatalog(data,bundledPlugins)

 // Builtins are NOT stored in data.plugins
 a.deepEqual(data.plugins,[])

 const rows=catalog.list()
 a.equal(rows.length,2)
 for(const row of rows){
  a.equal(row.builtin,true)
  a.match(row.digest,/^[0-9a-f]{64}$/)
  a.ok(row.manifest.id)
  a.ok(row.manifest.tools.length>=2)
 }

 // Deep clone guarantee: mutating returned row must not mutate catalog state
 const first=catalog.get(bundledPlugins[0].id)
 first.manifest.name='MUTATED'
 a.notEqual(catalog.get(bundledPlugins[0].id).manifest.name,'MUTATED')

 // Canonical digest is stable across key insertion order
 const d1={},d2={}
 const c1=new PluginCatalog(d1)
 const c2=new PluginCatalog(d2)
 const r1=c1.install({id:'alpha',name:'Alpha',description:'Desc',version:'1.0.0',tools:[{name:'go',description:'Go',op:'read',args:{path:'README.md'}}]})
 const r2=c2.install({tools:[{args:{path:'README.md'},op:'read',description:'Go',name:'go'}],version:'1.0.0',description:'Desc',name:'Alpha',id:'alpha'})
 a.equal(r1.digest,r2.digest)
})

test('PluginCatalog installs custom plugins (object or JSON), refuses duplicates/builtin conflicts/>32, removes only custom, and skips invalid on startup',()=>{
 const badData={
  plugins:[
   makePlugin('valid_startup'),
   {id:'BAD-ID',name:'Broken'},
   'not json',
   makePlugin('valid_startup'), // duplicate
   makePlugin('project_docs') // conflicts with builtin
  ]
 }
 const catalog=new PluginCatalog(badData,bundledPlugins)
 a.equal(catalog.list().length,3) // 2 builtins + 1 valid custom
 a.equal(badData.plugins.length,1)
 a.equal(badData.plugins[0].id,'valid_startup')

 // Install via JSON string
 const installed=catalog.install(JSON.stringify(makePlugin('custom_one')))
 a.equal(installed.builtin,false)
 a.equal(installed.manifest.id,'custom_one')
 a.match(installed.digest,/^[0-9a-f]{64}$/)
 a.equal(badData.plugins.length,2)

 // Refuse duplicate/replacement and built-in conflicts
 a.throws(()=>catalog.install(makePlugin('custom_one')),/already installed/i)
 a.throws(()=>catalog.install(makePlugin('project_docs')),/built-in/i)

 // Cannot remove built-in or missing plugin
 a.throws(()=>catalog.remove('project_docs'),/built-in/i)
 a.throws(()=>catalog.remove('no_such_plugin'),/not found/i)
 a.throws(()=>catalog.get('no_such_plugin'),/not found/i)

 // Remove custom succeeds and updates data.plugins
 catalog.remove('custom_one')
 a.throws(()=>catalog.get('custom_one'),/not found/i)
 a.equal(badData.plugins.length,1)

 // Cap at 32 custom plugins
 const capData={}
 const capCatalog=new PluginCatalog(capData,bundledPlugins)
 for(let i=0;i<32;i++)capCatalog.install(makePlugin(`p_${i}`))
 a.equal(capData.plugins.length,32)
 a.throws(()=>capCatalog.install(makePlugin('p_32')),/32/)

 if(restoreResolve)restoreResolve()
})
