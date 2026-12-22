'use strict'
const path = require('node:path')
const yaml = require('js-yaml')
const {readSkillFile} = require('./src/integrations/integration-file.cjs')
const {scanSkill} = require('./src/integrations/skill-signals.cjs')

const fields = new Set(['name','description','compatibility','license','metadata','allowed-tools'])
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value,max) => typeof value === 'string' && value.trim() && [...value].length <= max
const visible = value => value.replace(/[\p{Cf}\x00-\x08\x0b-\x1f\x7f-\x9f]/gu,'�')

function parseHeader(header) {
  if (Buffer.byteLength(header)>16384) throw Error('Skill metadata exceeds 16 KiB.')
  try {
    const data = yaml.load(header,{
      schema: yaml.JSON_SCHEMA,
      maxDepth: 8,
      listener(event,state) {
        if (event==='close' && state.anchor!=null) throw Error()
      }
    })
    if (!plain(data)) throw Error()
    return data
  } catch {
    throw Error('Use a simple YAML mapping with unique fields, no anchors and no custom tags.')
  }
}

function inspectSkill(source,folder,full=false) {
  if (typeof source!=='string' || Buffer.byteLength(source)>262144 || source.includes('\0')) throw Error('Select a UTF-8 skill up to 256 KiB.')
  const lines = source.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n').split('\n')
  const end = lines.findIndex((line,i)=>i>0 && line.trimEnd()==='---')
  if (lines[0].trimEnd()!=='---' || end<2) throw Error('Enclose skill metadata between two lines containing --- .')
  const data = parseHeader(lines.slice(1,end).join('\n'))
  const body = lines.slice(end+1).join('\n').trim()
  const {name,description,compatibility,license,metadata} = data
  if (!text(name,64) || !/^[\p{Ll}\p{Lo}\p{Nd}][\p{Ll}\p{Lo}\p{Nd}\p{M}-]*$/u.test(name) || name.endsWith('-') || name.includes('--'))
    throw Error('Use a name of up to 64 lowercase letters or digits with single hyphens between words.')
  if (!text(description,1024)) throw Error('Include a description of 1–1,024 characters.')
  if (!body) throw Error('Include Markdown instructions after the metadata.')
  if (compatibility!==undefined && !text(compatibility,500)) throw Error('Use up to 500 characters for compatibility.')
  if (license!==undefined && typeof license!=='string') throw Error('Use text for the license field.')
  if (metadata!==undefined && (!plain(metadata) || Object.values(metadata).some(v=>typeof v!=='string')))
    throw Error('Use a mapping of strings for metadata. Quote numeric values.')

  const warnings = new Set(scanSkill(source.replace(/^\ufeff/,'')))
  if (folder!==name) warnings.add('The parent folder must match the skill name.')
  if (Object.keys(data).some(key=>!fields.has(key))) warnings.add('Extra fields may depend on another assistant. PC Use ignores them.')
  if (compatibility) warnings.add('Check the stated environment requirements on the target device.')
  const tools = data['allowed-tools']
  if (tools!==undefined) warnings.add(text(tools,1024)
    ? 'Requested tools receive no permissions from this check.'
    : 'Unsupported tool declaration. Use a space-separated list of tools.')
  const preview = visible(full ? body : body.slice(0,4096))
  const details = [description,compatibility||'',text(tools,1024)?tools:'']
  if (details.some(v=>visible(v)!==v)) warnings.add('Hidden characters were replaced in the displayed metadata.')
  return {name,description:visible(description.trim()),compatibility:visible(details[1]),tools:visible(details[2]),
    preview,truncated:!full && body.length>4096,status:warnings.size?'Review required':'Format matches',warnings:[...warnings]}
}

function inspectFile(file) {
  return inspectSkill(readSkillFile(file),path.basename(path.dirname(file)))
}
module.exports = {inspectSkill,inspectFile}

if (require.main===module) {
  try {
    if (process.argv.length!==3 || /^(?:\\\\|\/\/)/.test(process.argv[2])) throw Error()
    const {status,warnings}=inspectFile(path.resolve(process.argv[2]))
    console.log(JSON.stringify({status,warnings},null,2))
  } catch {
    console.error('Could not validate the skill. Select a readable local SKILL.md with valid metadata and instructions.')
    process.exitCode=1
  }
}
