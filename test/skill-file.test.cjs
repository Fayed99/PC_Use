const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {readSkillFile,readIntegrationFile,_internal}=require('../src/integrations/integration-file.cjs')

test('readSkillFile reads valid absolute local SKILL.md and preserves readIntegrationFile unchanged',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-skill-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))

 const skillPath=path.join(dir,'SKILL.md')
 fs.writeFileSync(skillPath,'---\nname: demo\n---\nHello UTF-8 বাংলা\n','utf8')
 a.equal(readSkillFile(skillPath),'---\nname: demo\n---\nHello UTF-8 বাংলা\n')

 const jsonPath=path.join(dir,'plugin.json')
 fs.writeFileSync(jsonPath,'{"id":"demo"}','utf8')
 a.equal(readIntegrationFile(jsonPath),'{"id":"demo"}')
 a.throws(()=>readIntegrationFile(skillPath),/\.json/i)
})

test('readSkillFile rejects relative paths, wrong basenames, UNC/device paths, symlinks, oversized, and non-UTF-8 files',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-skill-bad-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))

 // Relative paths, wrong basename / casing, UNC / device paths, control chars
 for(const bad of [
  '',
  'SKILL.md',
  './SKILL.md',
  'nested/SKILL.md',
  path.join(dir,'skill.md'),
  path.join(dir,'SKILL.MD'),
  path.join(dir,'README.md'),
  path.join(dir,'SKILL.json'),
  '\\\\server\\share\\SKILL.md',
  '//server/share/SKILL.md',
  '\\\\?\\C:\\SKILL.md',
  path.join(dir,'SKILL.md\0'),
  path.join(dir,'SKILL.md\n')
 ]){
  a.throws(()=>readSkillFile(bad),`expected ${JSON.stringify(bad)} to be rejected`)
 }

 // Missing file
 a.throws(()=>readSkillFile(path.join(dir,'missing','SKILL.md')),/unavailable/i)

 // Directory named SKILL.md
 const dirSkill=path.join(dir,'dir-case','SKILL.md')
 fs.mkdirSync(dirSkill,{recursive:true})
 a.throws(()=>readSkillFile(dirSkill),/regular file/i)

 // Symlink named SKILL.md
 const realTarget=path.join(dir,'target.txt')
 fs.writeFileSync(realTarget,'hello')
 const symSkill=path.join(dir,'sym-case','SKILL.md')
 fs.mkdirSync(path.dirname(symSkill),{recursive:true})
 try {
  fs.symlinkSync(realTarget,symSkill)
  a.throws(()=>readSkillFile(symSkill),/regular file|opened safely/i)
 } catch(err) {
  if(process.platform!=='win32'||err.code!=='EPERM')throw err
  t.diagnostic('Windows account lacks symlink creation privileges')
 }

 // Oversized > 256 KiB
 const bigSkill=path.join(dir,'big-case','SKILL.md')
 fs.mkdirSync(path.dirname(bigSkill),{recursive:true})
 fs.writeFileSync(bigSkill,'x'.repeat(_internal.MAX_BYTES+1))
 a.throws(()=>readSkillFile(bigSkill),/maximum size|256 KiB/i)

 // Binary (NUL byte) and invalid UTF-8
 const binSkill=path.join(dir,'bin-case','SKILL.md')
 fs.mkdirSync(path.dirname(binSkill),{recursive:true})
 fs.writeFileSync(binSkill,Buffer.from([0x61,0x00,0x62]))
 a.throws(()=>readSkillFile(binSkill),/UTF-8/i)

 const badUtf8=path.join(dir,'utf8-case','SKILL.md')
 fs.mkdirSync(path.dirname(badUtf8),{recursive:true})
 fs.writeFileSync(badUtf8,Buffer.from([0xff,0xfe,0xfd]))
 a.throws(()=>readSkillFile(badUtf8),/UTF-8/i)
})
