'use strict'
const {requireClean}=require('../core/credential-guard.cjs')
const {PluginCatalog,bundledPlugins}=require('./plugin-catalog.cjs')
const {resolveTool}=require('./plugin-sdk.cjs')

class PluginAccess{
 constructor(control){
  this.c=control
  this.catalog=new PluginCatalog(control.data,bundledPlugins)
  this.grants=new Map()
 }
 state(){
  return Object.fromEntries([...this.grants].map(([id,rows])=>[id,[...rows.keys()]]))
 }
 install(manifest){
  const row=this.catalog.install(manifest)
  this.audit('Owner',row.manifest.id,'Installed')
  return row
 }
 audit(client,path,outcome){
  this.c.log({client,workspace:'Plugins',args:{path},op:'Plugin'},outcome)
 }
 clear(id){
  if(id)this.grants.delete(id)
  else this.grants.clear()
 }
 revoke(id,plugin){
  const rows=this.grants.get(id)
  if(!rows?.delete(plugin))return
  if(!rows.size)this.grants.delete(id)
  const match=r=>r.id===id&&r.plugin?.id===plugin
  for(const r of this.c.active.values())if(match(r))r.cancelled=true
  for(const map of [this.c.queue,this.c.done]){
   for(const [key,r] of map)if(match(r)){
    map.delete(key)
    if(map===this.c.queue)this.c.log(r,'Cancelled',false)
   }
  }
 }
 remove(plugin){
  this.catalog.remove(plugin)
  for(const id of this.grants.keys())this.revoke(id,plugin)
  this.audit('Owner',plugin,'Removed')
 }
 grant({id,plugins}){
  if(!this.c.locations(id).length)throw Error('Choose an active connection.')
  if(!Array.isArray(plugins)||plugins.length>34)throw Error('Invalid selection.')
  const next=new Map()
  for(const p of plugins){
   const row=this.catalog.get(p.id)
   requireClean(row.manifest)
   if(row.digest!==p.digest||next.has(p.id))throw Error('Plugin selection changed. Review it again.')
   next.set(p.id,row.digest)
  }
  for(const key of this.grants.get(id)?.keys()||[])if(!next.has(key))this.revoke(id,key)
  if(next.size)this.grants.set(id,next)
  this.audit(this.c.client(id).name,[...next.keys()].join(', ')||'.',next.size?'Session selection updated':'Plugins disabled')
 }
 require(id,key){
  const digest=this.grants.get(id)?.get(key)
  if(!digest)throw Error('Plugin not enabled.')
  const row=this.catalog.get(key)
  if(digest!==row.digest)throw Error('Plugin changed. Ask the owner to review it.')
  return row
 }
 list(id,workspace){
  this.c.expire()
  if(!this.c.locations(id).some(w=>w.id===workspace))throw Error('Workspace denied')
  const out=[]
  for(const key of this.grants.get(id)?.keys()||[]){
   const {manifest}=this.require(id,key)
   const tools=[]
   for(const {name,op,args} of manifest.tools){
    // The normal permission check also accounts for dependencies and temporary trust.
    try{
     const ask=this.c.check({id,op,args:{...args,workspace}})
     tools.push({name,op,args:{...args},permission:ask?'ask':'allow'})
    }catch{continue}
   }
   if(tools.length)out.push({id:key,version:manifest.version,tools})
  }
  return out
 }
 async run(id,channel,{workspace,plugin,tool,...input}){
  this.c.expire()
  const {manifest,digest}=this.require(id,plugin)
  const {op,args}=resolveTool(manifest,tool,input)
  return this.c.call(id,op,{...args,workspace},channel,false,{id:plugin,tool,digest})
 }
}
module.exports={PluginAccess}
