const {test}=require('node:test'),a=require('node:assert/strict')
const {SkillCatalog}=require('../src/integrations/skill-catalog.cjs')

function makeSnapshot(name='demo-skill',overrides={}){
 return {
  name,
  description:`Description for ${name}`,
  instructions:`# ${name}\nFollow these steps carefully.`,
  warnings:['Contains external links'],
  ...overrides
 }
}

test('SkillCatalog installs, lists summaries without instructions, gets full skill, persists in data.skills, and reloads',()=>{
 const data={}
 const catalog=new SkillCatalog(data)
 a.deepEqual(catalog.list(),[])
 a.throws(()=>catalog.get('demo-skill'))

 const snap=makeSnapshot('demo-skill')
 const summary=catalog.install(snap)

 // Summary has exact keys {name,description,digest,warnings} and no instructions
 a.deepEqual(Object.keys(summary).sort(),['description','digest','name','warnings'])
 a.equal(summary.name,'demo-skill')
 a.equal(summary.description,snap.description)
 a.deepEqual(summary.warnings,['Contains external links'])
 a.match(summary.digest,/^[0-9a-f]{64}$/)
 a.equal(summary.instructions,undefined)

 const listed=catalog.list()
 a.equal(listed.length,1)
 a.deepEqual(listed[0],summary)
 a.equal(listed[0].instructions,undefined)

 const full=catalog.get('demo-skill')
 a.deepEqual(Object.keys(full).sort(),['description','digest','instructions','name','warnings'])
 a.equal(full.instructions,snap.instructions)
 a.equal(full.digest,summary.digest)

 // Persisted in data.skills and survives reload
 a.equal(Array.isArray(data.skills),true)
 a.equal(data.skills.length,1)
 const reloaded=new SkillCatalog(data)
 a.deepEqual(reloaded.list(),[summary])
 a.deepEqual(reloaded.get('demo-skill'),full)
})

test('SkillCatalog makes defensive copies and preserves immutability',()=>{
 const data={}
 const catalog=new SkillCatalog(data)
 const snap=makeSnapshot('immut-skill')
 const summary=catalog.install(snap)

 // Mutate input snapshot after install
 snap.description='MUTATED INPUT'
 snap.instructions='MUTATED INSTRUCTIONS'
 snap.warnings.push('MUTATED WARNING')

 // Mutate returned summary and get() result
 summary.description='MUTATED SUMMARY'
 summary.warnings.push('SUMMARY MUTATION')
 const listed=catalog.list()
 listed[0].warnings.push('LIST MUTATION')
 const full=catalog.get('immut-skill')
 full.instructions='FULL MUTATION'
 full.warnings.push('FULL WARNING MUTATION')

 // Catalog state must remain untouched
 const fresh=catalog.get('immut-skill')
 a.equal(fresh.description,'Description for immut-skill')
 a.equal(fresh.instructions,'# immut-skill\nFollow these steps carefully.')
 a.deepEqual(fresh.warnings,['Contains external links'])
})

test('SkillCatalog rejects unexpected props, invalid input, duplicates, >65536 UTF-8 byte instructions, and >32 skills',()=>{
 const data={}
 const catalog=new SkillCatalog(data)

 // Unexpected properties rejected
 a.throws(()=>catalog.install({...makeSnapshot('extra-prop'),extra:true}))
 a.throws(()=>catalog.install({...makeSnapshot('extra-digest'),digest:'0'.repeat(64)}))

 // Invalid inputs rejected
 for(const bad of [
  null,
  undefined,
  'string',
  {},
  makeSnapshot(''),
  makeSnapshot('bad-desc',{description:123}),
  makeSnapshot('bad-inst',{instructions:null}),
  makeSnapshot('bad-warn',{warnings:'not-an-array'}),
  makeSnapshot('bad-warn-item',{warnings:[42]})
 ]){
  a.throws(()=>catalog.install(bad),`expected invalid snapshot to fail`)
 }

 // Exact 65536 UTF-8 bytes allowed; 65537 UTF-8 bytes (including multi-byte UTF-8) rejected
 const exact64k='a'.repeat(65536)
 const ok64k=catalog.install(makeSnapshot('exact-64k',{instructions:exact64k}))
 a.equal(ok64k.name,'exact-64k')

 a.throws(()=>catalog.install(makeSnapshot('over-ascii',{instructions:'a'.repeat(65537)})))
 // 'é' is 2 UTF-8 bytes: 32769 chars = 65538 UTF-8 bytes > 65536
 a.throws(()=>catalog.install(makeSnapshot('over-utf8',{instructions:'é'.repeat(32769)})))

 // Duplicate name rejected without overwriting
 a.throws(()=>catalog.install(makeSnapshot('exact-64k',{description:'overwrite attempt'})))
 a.equal(catalog.get('exact-64k').description,'Description for exact-64k')

 // Max 32 skills total (1 already installed -> 31 more succeed, 33rd throws)
 for(let i=0;i<31;i++){
  catalog.install(makeSnapshot(`skill-${i}`))
 }
 a.equal(catalog.list().length,32)
 a.throws(()=>catalog.install(makeSnapshot('skill-33')))
 a.equal(catalog.list().length,32)
})

test('SkillCatalog remove enforces digest binding and startup reload skips invalid stored records',()=>{
 const data={}
 const catalog=new SkillCatalog(data)
 const s1=catalog.install(makeSnapshot('removable'))

 // Mismatched, missing, or unknown name/digest throws and preserves skill
 a.throws(()=>catalog.remove({name:'removable',digest:'0'.repeat(64)}))
 a.throws(()=>catalog.remove({name:'removable'}))
 a.throws(()=>catalog.remove({name:'unknown',digest:s1.digest}))
 a.equal(catalog.list().length,1)

 // Exact {name,digest} removes skill from catalog and data.skills
 catalog.remove({name:'removable',digest:s1.digest})
 a.deepEqual(catalog.list(),[])
 a.equal(data.skills.length,0)
 a.throws(()=>catalog.get('removable'))

 // Corrupt stored records are skipped safely on startup reload
 const validSnap=makeSnapshot('good-one')
 const dirtyData={
  skills:[
   null,
   'corrupt',
   {name:'missing-fields'},
   {...makeSnapshot('unexpected-prop'),extra:1},
   makeSnapshot('oversize-stored',{instructions:'x'.repeat(65537)}),
   validSnap,
   makeSnapshot('good-one',{description:'duplicate stored'})
  ]
 }
 const safeCatalog=new SkillCatalog(dirtyData)
 a.equal(safeCatalog.list().length,1)
 a.equal(safeCatalog.list()[0].name,'good-one')
 a.equal(safeCatalog.get('good-one').description,'Description for good-one')
})
