'use strict'
const {requireClean}=require('../core/credential-guard.cjs')
const {randomUUID}=require('node:crypto')
const path=require('node:path')
const {readSkillFile}=require('./integration-file.cjs')
const {inspectSkill}=require('../../skill-check.cjs')

class SkillReview{
 clear(token){
  if(!token||this.pending?.token===token)this.pending=null
 }
 open(file){
  this.clear()
  const report=inspectSkill(readSkillFile(file),path.basename(path.dirname(file)),true)
  requireClean(report)
  const {name,description,warnings,preview:instructions}=report
  if(Buffer.byteLength(instructions)>65536){
   return {...report,preview:instructions.slice(0,4096),truncated:true}
  }
  const token=randomUUID()
  this.pending={token,expires:Date.now()+300000,snapshot:{name,description,instructions,warnings:[...warnings]}}
  return {...report,token}
 }
 take(token){
  const pending=this.pending
  if(!pending||pending.token!==token||pending.expires<=Date.now())throw Error('Review the skill again before saving.')
  this.clear()
  return pending.snapshot
 }
}
module.exports={SkillReview}
