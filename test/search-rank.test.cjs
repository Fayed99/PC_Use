const {test}=require('node:test'),a=require('node:assert/strict')
const {prepare,rankPrepared}=require('../src/files/search-rank.cjs')

test('prepare returns compact object without original text, caps 512 unique terms and 32 KiB content, handles Unicode/Bengali and code identifiers',()=>{
 const raw='parseWorkflowJSON user_auth_token বাংলা ভাষা কাজ করে'
 const doc=prepare('src/authHelper.js',raw)
 a.equal(doc.path,'src/authHelper.js')
 a.equal(doc.text,undefined,'must not store original text')
 a.equal(typeof doc.terms,'object')

 // Code identifiers split into subterms + normalized
 a.ok(doc.terms.parse>0)
 a.ok(doc.terms.workflow>0)
 a.ok(doc.terms.json>0)
 a.ok(doc.terms.user>0)
 a.ok(doc.terms.auth>0)
 a.ok(doc.terms.token>0)

 // Bengali with combining marks (matras/virama) preserved cleanly
 a.ok(doc.terms['বাংলা']>0)
 a.ok(doc.terms['ভাষা']>0)
 a.ok(doc.terms['কাজ']>0)
 a.ok(doc.terms['করে']>0)

 // Cap at 512 unique terms per document
 const manyTerms=Array.from({length:700},(_,i)=>`term_${i}_unique`).join(' ')
 const capped=prepare('many.txt',manyTerms)
 a.ok(Object.keys(capped.terms).length<=512)

 // Cap content scanning at 32 KiB (marker placed past 32 KiB must not be indexed)
 const bigPrefix='alpha '.repeat(6000) // ~36 KiB
 const bigDoc=prepare('big.txt',bigPrefix+' tailmarkerxyz')
 a.equal(bigDoc.terms.tailmarkerxyz,undefined)
})

test('rankPrepared preserves train -> notes.md then routes.md, excludes unrelated .md files, boosts exact filenames, breaks ties deterministically, and caps 512 docs',()=>{
 const corpus=[
  prepare('notes.md','train station tickets railway'),
  prepare('routes.md','station railway arrivals'),
  prepare('plants.md','garden plants seeds'),
  prepare('plants.txt','garden plants seeds')
 ]
 const trainRes=rankPrepared(corpus,'train')
 a.deepEqual(trainRes.map(r=>r.path),['notes.md','routes.md'])
 a.ok(trainRes[0].score>trainRes[1].score)
 a.ok(trainRes.every(r=>r.score>0))

 // Strong exact filename match ranks first
 const exactRes=rankPrepared(corpus,'routes.md')
 a.equal(exactRes[0].path,'routes.md')

 // Bengali query with combining marks matches Bengali document
 const bnDocs=[
  prepare('bn.txt','বাংলা ভাষা ও সাহিত্য'),
  prepare('en.txt','english literature')
 ]
 const bnRes=rankPrepared(bnDocs,'বাংলা')
 a.deepEqual(bnRes.map(r=>r.path),['bn.txt'])

 // Deterministic tie-breaking by path ascending
 const tied=[
  prepare('z.txt','quantum physics'),
  prepare('a.txt','quantum physics'),
  prepare('m.txt','quantum physics')
 ]
 const tieRes=rankPrepared(tied,'quantum')
 a.deepEqual(tieRes.map(r=>r.path),['a.txt','m.txt','z.txt'])

 // Caps corpus at 512 documents (doc #513 at index 512 is ignored)
 const docs515=Array.from({length:515},(_,i)=>prepare(`d${String(i).padStart(3,'0')}.txt`,i===514?'onlyin514':'common filler'))
 a.deepEqual(rankPrepared(docs515,'onlyin514'),[])
 a.equal(rankPrepared(docs515,'common',10).length,10)
})
test('an exact filename outranks a repeated rare keyword in a large folder',()=>{
 const docs=[prepare('quartz.md',''),prepare('unrelated.txt','quartz '.repeat(20))]
 for(let i=0;i<100;i++)docs.push(prepare(i+'.txt','filler '.repeat(20)))
 a.equal(rankPrepared(docs,'quartz')[0].path,'quartz.md')
})
