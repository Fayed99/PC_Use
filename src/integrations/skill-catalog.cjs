'use strict'
const {requireClean}=require('../core/credential-guard.cjs')
const {createHash}=require('node:crypto')
const z=require('zod')
const safeText=z.string().refine(v=>v.trim().length>0&&!/[\p{Cf}\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(v))
const schema=z.strictObject({
 name:z.string().max(128).refine(v=>[...v].length<=64&&/^[\p{Ll}\p{Lo}\p{Nd}][\p{Ll}\p{Lo}\p{Nd}\p{M}-]*$/u.test(v)&&!v.endsWith('-')&&!v.includes('--')),
 description:safeText.max(2048).refine(v=>[...v].length<=1024),
 instructions:safeText.max(65536).refine(v=>Buffer.byteLength(v)<=65536),
 warnings:z.array(safeText.max(256)).max(20)
})
function summary({name,description,warnings,digest}){
 return {name,description,warnings:[...warnings],digest}
}
class SkillCatalog{
 constructor(data){
  this.data=data
  this.rows=new Map()
  if(Array.isArray(data.skills)){
   for(const item of data.skills.slice(0,32)){
    try{this.add(item)}catch{}
   }
   this.save()
  }
 }
 add(snapshot,installing=false){
  if(this.rows.size>=32)throw Error('Remove a skill first. The library holds 32 skills.')
  const result=schema.safeParse(snapshot)
  if(!result.success)throw Error('Invalid skill snapshot.')
  const row=result.data
  if(installing)requireClean(row)
  if(this.rows.has(row.name))throw Error('A skill with this name already exists. Remove it before importing another copy.')
  const digest=createHash('sha256').update(JSON.stringify(row)).digest('hex')
  const stored={...row,digest}
  this.rows.set(row.name,stored)
  return summary(stored)
 }
 save(){
  this.data.skills=[...this.rows.values()].map(({digest,...row})=>structuredClone(row))
 }
 install(snapshot){
  const result=this.add(snapshot,true)
  this.save()
  return result
 }
 list(){
  return [...this.rows.values()].map(summary).sort((a,b)=>a.name.localeCompare(b.name))
 }
 get(name){
  const row=this.rows.get(name)
  if(!row)throw Error('Skill unavailable.')
  return structuredClone(row)
 }
 remove({name,digest}){
  if(this.get(name).digest!==digest)throw Error('Skill changed. Review it again.')
  this.rows.delete(name)
  this.save()
 }
}
module.exports={SkillCatalog}
