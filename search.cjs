'use strict'
const {helper}=require('./files.cjs')
const {extname}=require('node:path')
const {setImmediate:yieldTurn}=require('node:timers/promises')
const {prepare,rankPrepared}=require('./search-rank.cjs')
const PAGE=512,BATCH=24,MAX_BYTES=256*1024
const indexing=new WeakSet()

// Snapshot ordering is workspace-relative and stable for an unchanged folder.
// Only the current snapshot participates in ranking, never the cache contents alone.
async function search(r,limits,cache,authorize){
 const {path,extension,minBytes=0,maxBytes=Infinity,modifiedSince,query='',offset=0}=r.args
 const semantic=r.op==='semantic_search'
 const limit=r.args.limit??(semantic?20:100)
 if(!Number.isInteger(offset)||offset<0||offset>3000||!Number.isInteger(limit)||limit<1||limit>100||minBytes>maxBytes)
  throw Error('Invalid search range or result limit.')
 const check=()=>{
  if(r.cancelled||Date.now()>=r.expires)throw Error('Permissions changed or search expired.')
  authorize()
 }
 if(semantic){
  if(indexing.has(cache))throw Error('Another search is indexing files. Try again shortly.')
  indexing.add(cache)
 }
 try{
  check()
  const scan=await helper(r.w,{op:'snapshot',path,parent:r.parent})
  check()
  const ext=extension&&'.'+extension.replace(/^\./,'').toLowerCase()
  const since=modifiedSince&&Date.parse(modifiedSince)
  const files=scan.entries.filter(e=>!e.folder&&e.size>=minBytes&&e.size<=maxBytes&&
   (!ext||extname(e.path).toLowerCase()===ext)&&(!modifiedSince||Date.parse(e.modified)>=since))
  if(!semantic){
   const needle=query.toLowerCase()
   const matches=files.filter(e=>e.path.toLowerCase().includes(needle))
   const nextOffset=matches.length>offset+limit?offset+limit:null
   return {items:matches.slice(offset,offset+limit),nextOffset,partial:scan.partial||nextOffset!==null}
  }
  const page=files.slice(offset,offset+PAGE)
  const nextOffset=files.length>offset+PAGE?offset+PAGE:null
  const eligible=page.filter(e=>e.size<=MAX_BYTES)
  const docs=[]
  let reused=0,truncated=0
  for(let i=0;i<eligible.length;i+=BATCH){
   check()
   const previous=new Map()
   const indexFiles=eligible.slice(i,i+BATCH).map(({path})=>{
    const hit=cache.get(r,path)
    if(hit)previous.set(path,hit)
    return {path,version:hit?.version||''}
   })
   const {entries}=await helper(r.w,{op:'index_batch',path,parent:r.parent||scan.parent,indexFiles,limits:{...limits,textMB:1}})
   check()
   for(const entry of entries){
    const {path,version,text}=entry
    let row=previous.get(path)
    if(typeof text==='string'){
     const prepared=prepare(path,text)
     row={version,prepared,truncated:entry.truncated||prepared.sampled}
     cache.set(r,path,row)
    }else if(row&&row.version===version)reused++
    else throw Error('Unverified index entry')
    docs.push(row.prepared)
    if(row.truncated)truncated++
   }
   await yieldTurn()
  }
  check()
  const ranked=rankPrepared(docs,query,limit+1)
  const moreResults=ranked.length>limit
  check()
  const skipped=page.length-docs.length
  return {items:ranked.slice(0,limit),moreResults,indexed:docs.length,reused,skipped,truncated,nextOffset,
   partial:scan.partial||moreResults||nextOffset!==null||skipped>0||truncated>0}
 }finally{
  if(semantic)indexing.delete(cache)
 }
}
module.exports={search}
