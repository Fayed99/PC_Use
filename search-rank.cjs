'use strict'

const MAX_CONTENT_BYTES = 32 * 1024
const MAX_TERMS_PER_DOC = 512
const MAX_DOCS = 512
const MAX_QUERY_TERMS = 32
const MAX_SEED_DOCS = 16
const MAX_EXPANSION_TERMS = 16

const STOP_WORDS = new Set(
 'the are and from for with that this was have has can not you your into our its were what how where when who which'.split(' ')
)

const RAW_TOKEN_RE = /[\p{L}\p{M}\p{N}_]+/gu
const CAMEL_SPLIT_RE = /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu

function sliceUtf8(str, maxBytes) {
 if (typeof str !== 'string' || !str) return ''
 const buf = Buffer.from(str, 'utf8')
 if (buf.length <= maxBytes) return str
 // Avoid splitting in the middle of a multi-byte UTF-8 codepoint.
 let end = maxBytes
 while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
 return buf.subarray(0, end).toString('utf8')
}

function addNormalizedToken(out, raw) {
 if (raw.length > 48) return
 const cleaned = raw.replace(/^_+|_+$/g, '').toLowerCase()
 if (cleaned.length < 2 || cleaned.length > 48) return
 if (STOP_WORDS.has(cleaned)) return
 out.push(cleaned)
}

function tokenize(text) {
 if (typeof text !== 'string' || !text) return []
 const normalized = text.normalize('NFC')
 const matches = normalized.match(RAW_TOKEN_RE)
 if (!matches) return []
 const out = []
 for (const token of matches) {
  const hasUnderscore = token.includes('_')
  const snakeParts = hasUnderscore ? token.split('_').filter(Boolean) : [token]
  for (const part of snakeParts) {
   const camelParts = part.split(CAMEL_SPLIT_RE).filter(Boolean)
   if (hasUnderscore || camelParts.length > 1) {
    for (const sub of camelParts) addNormalizedToken(out, sub)
   }
  }
  addNormalizedToken(out, token)
 }
 return out
}

function prepare(filePath, text) {
 const cleanPath = String(filePath ?? '')
 const bounded = sliceUtf8(typeof text === 'string' ? text : '', MAX_CONTENT_BYTES)
 const tokens = tokenize(bounded)
 const counts = new Map()
 for (const t of tokens) {
  counts.set(t, (counts.get(t) || 0) + 1)
 }

 const entries = [...counts.entries()]
 if (entries.length > MAX_TERMS_PER_DOC) {
  entries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  entries.length = MAX_TERMS_PER_DOC
 } else {
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
 }

 const terms = Object.create(null)
 let length = 0
 for (const [term, count] of entries) {
  terms[term] = count
  length += count
 }

 return {
  path: cleanPath,
  terms,
  sampled: counts.size > MAX_TERMS_PER_DOC,
  length
 }
}

function basenameInfo(filePath) {
 const norm = String(filePath ?? '').normalize('NFC').toLowerCase()
 const slash = Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\'))
 const base = slash >= 0 ? norm.slice(slash + 1) : norm
 const dot = base.lastIndexOf('.')
 const stem = dot > 0 ? base.slice(0, dot) : base
 return { full: norm, base, stem }
}

function rankPrepared(preparedArray, query, limit = 20) {
 if (!Array.isArray(preparedArray) || !preparedArray.length) return []
 if (typeof query !== 'string' || !query.trim()) return []

 const maxResults = Math.max(1, Math.min(MAX_DOCS, Math.floor(Number(limit) || 20)))
 const docs = preparedArray.slice(0, MAX_DOCS)
 const n = docs.length

 const qTokens = tokenize(query)
 const qUnique = [...new Set(qTokens)].slice(0, MAX_QUERY_TERMS)
 const qLower = query.normalize('NFC').toLowerCase().trim()
 if (!qUnique.length && !qLower) return []

 // Restrict posting lists to query terms and terms from the strongest matches.
 // A 512-file batch can have over 260,000 distinct terms.
 const postings = new Map()
 const docLens = docs.map(doc=>doc.length || 1)
 const totalLen = docLens.reduce((sum,n)=>sum+n,0)
 for (const term of qUnique) {
  const list = []
  for (let i=0;i<n;i++) {
   const tf=docs[i].terms[term]
   if (typeof tf==='number' && tf>0) list.push([i,tf])
  }
  if(list.length)postings.set(term,list)
 }
 const avgLen = totalLen / n || 1
 const k1 = 1.2
 const b = 0.75
 const idfOf = df => Math.log(1 + (n - df + 0.5) / (df + 0.5))

 const exact = new Set()
 const directScores = new Float64Array(n)
 const contentHits = new Float64Array(n)

 // Phase 1: BM25 direct content hits + strong filename/path hits.
 for (const qt of qUnique) {
  const list = postings.get(qt)
  if (!list) continue
  const idf = idfOf(list.length)
  for (let p = 0; p < list.length; p++) {
   const [docIdx, tf] = list[p]
   const norm = tf + k1 * (1 - b + b * (docLens[docIdx] / avgLen))
   const s = idf * ((tf * (k1 + 1)) / norm)
   directScores[docIdx] += s
   contentHits[docIdx] += s
  }
 }

 const qSet = new Set(qUnique)
 for (let i = 0; i < n; i++) {
  const info = basenameInfo(docs[i]?.path)
  if (qLower && (info.base === qLower || info.stem === qLower || info.full === qLower)) {
   exact.add(i)
  } else if (qUnique.length) {
   const pTokens = new Set(tokenize(docs[i]?.path || ''))
   let pathMatches = 0
   for (const qt of qUnique) {
    if (pTokens.has(qt)) pathMatches++
   }
   if (pathMatches > 0) {
    directScores[i] += 0.8 * (pathMatches / qUnique.length)
   }
  }
 }

 // Phase 2: Bounded one-hop co-occurrence semantic expansion from top direct content-hit seeds.
 const seeds = []
 for (let i = 0; i < n; i++) {
  if (contentHits[i] > 0) seeds.push([i, contentHits[i]])
 }
 seeds.sort((a, b) => b[1] - a[1] || a[0] - b[0])
 if (seeds.length > MAX_SEED_DOCS) seeds.length = MAX_SEED_DOCS

 const semanticScores = new Float64Array(n)
 if (seeds.length > 0) {
  const candidates = new Set()
  for (const [i] of seeds) {
   for (const term of Object.keys(docs[i].terms))if(!qSet.has(term))candidates.add(term)
  }
  for(let i=0;i<n;i++){
   const terms=docs[i].terms
   for(const term in terms){
    if(!candidates.has(term))continue
    if(!postings.has(term))postings.set(term,[])
    postings.get(term).push([i,terms[term]])
   }
  }
  const coWeights = new Map()
  const maxSeedScore = seeds[0][1] || 1
  for (const [docIdx, sScore] of seeds) {
   const seedWeight = sScore / maxSeedScore
   const termMap = docs[docIdx]?.terms || {}
   for (const [term, tf] of Object.entries(termMap)) {
    if (qSet.has(term) || typeof tf !== 'number' || tf <= 0) continue
    const list = postings.get(term)
    if (!list || list.length < 2) continue
    if (n >= 5 && list.length > n * 0.8) continue
    const weight = seedWeight * idfOf(list.length) * (1 + Math.log(tf))
    coWeights.set(term, (coWeights.get(term) || 0) + weight)
   }
  }

  const expanded = [...coWeights.entries()]
   .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
   .slice(0, MAX_EXPANSION_TERMS)

  if (expanded.length > 0) {
   const maxCo = expanded[0][1] || 1
   for (const [term, w] of expanded) {
    const list = postings.get(term)
    if (!list) continue
    const termFactor = (w / maxCo) * idfOf(list.length)
    for (let p = 0; p < list.length; p++) {
     const [docIdx, tf] = list[p]
     const norm = tf + k1 * (1 - b + b * (docLens[docIdx] / avgLen))
     semanticScores[docIdx] += termFactor * ((tf * (k1 + 1)) / norm)
    }
   }
  }
 }

 // Keep exact filename hits ahead of repeated content matches at any corpus size.
 const exactBoost = 1 + Math.max(...directScores) + 0.35 * Math.max(...semanticScores)
 const results = []
 for (let i = 0; i < n; i++) {
  const total = directScores[i] + 0.35 * semanticScores[i] + (exact.has(i) ? exactBoost : 0)
  if (total > 0) {
   results.push({
    path: String(docs[i]?.path ?? ''),
    score: Number(total.toFixed(6))
   })
  }
 }

 results.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
 return results.slice(0, maxResults)
}

module.exports = { prepare, rankPrepared }
