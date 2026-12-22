'use strict'
const {requireClean}=require('../core/credential-guard.cjs')
const z=require('zod')
const fs=require('node:fs')
const {randomUUID}=require('node:crypto')
const {fetchPage}=require('./registry-fetch.cjs')
const {normalizeEntry}=require('./registry-entry.cjs')
const {validateEndpoint}=require('./upstream-http.cjs')
const MAX_DISK=4*1024*1024,MAX_PAGES=10,MAX_ROWS=300
const plain=max=>z.string().max(max).regex(/^[^\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]*$/u)
const cursor=plain(1024)
const request=z.strictObject({action:z.enum(['cached','refresh','more']),search:plain(80).transform(s=>s.trim()).refine(s=>!s||s.length>=3)})
const url=plain(2048).refine(value=>{
 if(!value)return true
 try{validateEndpoint(value);return !/[{}]|%7[bd]/i.test(value)}catch{return false}
})
const option=z.strictObject({transport:z.enum(['https','stdio','other']),status:z.enum(['compatible','needs_setup','unsupported']),
 label:plain(512),reason:plain(512),url})
const listing=z.strictObject({name:plain(256).min(1),publisher:plain(256).min(1),version:plain(128).min(1),
 title:plain(256),description:plain(1024),repository:url,options:z.array(option).min(1).max(16)})
const cacheSchema=z.strictObject({schema:z.literal(1),updatedAt:z.number().int().positive(),items:z.array(listing).max(MAX_ROWS),
 cursor,previous:z.array(cursor).max(MAX_PAGES),pages:z.number().int().min(1).max(MAX_PAGES)})
function readCache(file){
 if(!file)return null
 let fd
 try{
  const stat=fs.lstatSync(file)
  if(!stat.isFile()||stat.size>MAX_DISK)return null
  fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0))
  const current=fs.fstatSync(fd)
  if(!current.isFile()||current.ino!==stat.ino||current.dev!==stat.dev||current.size!==stat.size)return null
  const buf=Buffer.alloc(stat.size+1)
  let offset=0
  while(offset<buf.length){
   const count=fs.readSync(fd,buf,offset,buf.length-offset,offset)
   if(!count)break
   offset+=count
  }
  if(offset!==stat.size)return null
  const data=cacheSchema.parse(JSON.parse(buf.toString('utf8',0,stat.size)))
  return data
 }catch{return null}
 finally{if(fd!==undefined)fs.closeSync(fd)}
}
function persist(file,page){
 if(!file)return false
 const temp=file+'.'+randomUUID()+'.tmp'
 try{
  const data=JSON.stringify(page)
  if(Buffer.byteLength(data)>MAX_DISK)return false
  fs.writeFileSync(temp,data,{flag:'wx',mode:0o600})
  fs.renameSync(temp,file)
  return true
 }catch{
  try{fs.unlinkSync(temp)}catch{}
  return false
 }
}
function merge(raw,old){
 if(!Array.isArray(raw?.servers)||raw.servers.length>30||raw.metadata?.count!==raw.servers.length)throw Error()
 const rows=new Map((old?.items||[]).map(item=>[item.name,item]))
 let accepted=0
 for(const record of raw.servers){
  try{
   const parsed=listing.safeParse(normalizeEntry(record))
   if(!parsed.success)continue
   rows.set(parsed.data.name,parsed.data)
   accepted++
  }catch{continue}
 }
 if(!accepted&&raw.servers.length&&raw.servers.every(row=>!row?.server?.name))throw Error()
 const previous=old?[...old.previous,old.cursor]:[]
 const pages=(old?.pages||0)+1
 let next=cursor.parse(raw.metadata.nextCursor??'')
 let message=accepted<raw.servers.length?'Some listings were unavailable or unsupported.':''
 if(next&&(previous.includes(next)||pages>=MAX_PAGES||rows.size>=MAX_ROWS)){
  next=''
  message='Browsing limit reached. Search by name to narrow the results.'
 }
 return {data:{schema:1,updatedAt:old?.updatedAt||Date.now(),items:[...rows.values()].slice(0,MAX_ROWS),cursor:next,previous,pages},message}
}
function view(data,message='',stale=false){
 return {items:data?.items||[],updatedAt:data?.updatedAt||0,hasMore:!!data?.cursor,stale:stale||!!data&&(data.updatedAt>Date.now()||Date.now()-data.updatedAt>3600000),message}
}
class RegistryCatalog{
 constructor(file,fetcher=fetchPage){
  this.file=file
  this.fetcher=fetcher
  this.busy=false
 }
 async browse(input){
  const parsed=request.safeParse(input)
  if(!parsed.success)throw Error('Enter 3–80 characters for online search or leave the name blank.')
  const {action,search}=parsed.data
  requireClean(search)
  if(this.catalog===undefined)this.catalog=readCache(this.file)
  const current=search?(this.query===search?this.results:null):this.catalog
  if(action==='cached')return view(current)
  if(this.busy)throw Error('A registry request is already in progress.')
  const old=action==='more'?current:null
  if(action==='more'&&!old?.cursor)throw Error('Refresh the matching search before loading another page.')
  this.busy=true
  try{
   const raw=await this.fetcher({search,cursor:old?.cursor||''})
   const result=merge(raw,old)
   if(search){
    this.query=search
    this.results=result.data
   }else{
    this.catalog=result.data
    if(!persist(this.file,this.catalog))result.message='Results available for this session only. Could not update the disk cache.'
   }
   return view(result.data,result.message)
  }catch{
   if(current)return view(current,'Registry unavailable. Showing previous results.',true)
   throw Error('Registry unavailable. Check your connection or try again later.')
  }finally{this.busy=false}
 }
}
module.exports={RegistryCatalog}
