const {helper}=require('./files.cjs')
const {extname}=require('node:path')
const stop=new Set('the are and from for with that this was have has can not you your into our its were what how where when who which'.split(' '))
function terms(text){
 return (text.toLowerCase().match(/[\p{L}\p{N}]{2,48}/gu)||[]).filter(word=>!stop.has(word))
}
function normalize(vector){
 const norm=Math.sqrt(vector.reduce((s,x)=>s+x*x,0))
 if(norm)for(let i=0;i<vector.length;i++)vector[i]/=norm
 return norm
}
function dot(a,b){return a.reduce((s,x,i)=>s+x*b[i],0)}
// Latent semantic indexing over the document Gram matrix. Only document vectors
// and term postings are materialized. The corpus is bounded before tokenization.
function rank(docs,query){
 const n=docs.length
 if(!n)return []
 const postings=new Map(),vectors=docs.map(doc=>{
  const counts=new Map()
  for(const token of terms(doc.path+' '+doc.text).slice(0,1024)){
   if(!counts.has(token))postings.set(token,(postings.get(token)||0)+1)
   counts.set(token,(counts.get(token)||0)+1)
  }
  return counts
 })
 const vector=words=>{
  let sum=0
  for(const [term,count] of words){
   const value=(1+Math.log(count))*(1+Math.log((n+1)/(1+(postings.get(term)||0))))
   words.set(term,value);sum+=value*value
  }
  for(const [term,val] of words)words.set(term,val/Math.sqrt(sum))
  return words
 }
 const cosine=(a,b)=>{
  let score=0
  for(const [term,val] of a)score+=val*(b.get(term)||0)
  return score
 }
 vectors.forEach(vector)
 const q=vector(new Map(terms(query).map(t=>[t,1])))
 const lexical=vectors.map(v=>cosine(q,v))
 const gram=vectors.map(a=>vectors.map(b=>cosine(a,b)))
 const latent=Array(n).fill(0)
 for(let k=0;k<Math.min(8,Math.ceil(n/3));k++){
  let v=Array.from({length:n},(_,i)=>1+Math.sin((k+1)*(i+1)))
  for(let j=0;j<16;j++){
   v=gram.map(row=>dot(row,v))
   if(normalize(v)<1e-9)break
  }
  const lambda=dot(v,gram.map(row=>dot(row,v)))
  if(lambda<1e-8)break
  const weight=dot(v,lexical)
  for(let i=0;i<n;i++){
   latent[i]+=weight*v[i]
   for(let j=0;j<n;j++)gram[i][j]-=lambda*v[i]*v[j]
  }
 }
 return docs.map(({path},i)=>({path,score:Number((0.65*lexical[i]+0.35*latent[i]).toFixed(5))}))
  .filter(d=>d.score>0.005).sort((a,b)=>b.score-a.score).slice(0,20)
}
async function search(r,limits){
 const {path,extension,minBytes=0,maxBytes=Infinity,modifiedSince,query=''}=r.args
 const scan=await helper(r.w,{op:'snapshot',path,parent:r.parent})
 const files=scan.entries.filter(e=>!e.folder&&e.size>=minBytes&&e.size<=maxBytes&&
  (!extension||extname(e.path).toLowerCase()===('.'+extension.replace(/^\./,'')).toLowerCase())&&
  (!modifiedSince||Date.parse(e.modified)>=Date.parse(modifiedSince)))
 if(r.op==='find_files'){
  const matches=files.filter(e=>e.path.toLowerCase().includes(query.toLowerCase()))
  return {items:matches.slice(0,100),partial:scan.partial||matches.length>100}
 }
 const docs=[]
 let skipped=0
 for(const entry of files.slice(0,64)){
  if(r.cancelled)throw Error('Permissions changed')
  if(entry.size>256*1024){skipped++;continue}
  try{
   const {text}=await helper(r.w,{op:'read',path:entry.path,limits:{...limits,textMB:1}})
   docs.push({path:entry.path,text:text.slice(0,8192)})
  }catch{skipped++}
 }
 return {items:rank(docs,query),indexed:docs.length,skipped,partial:scan.partial||files.length>64||skipped>0}
}
module.exports={search,rank}
