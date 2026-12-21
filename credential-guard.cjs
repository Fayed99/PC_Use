'use strict'

// Treat a matching field as a unit. Partial masks can leave fragments of
// quoted, escaped or multi-line credentials behind.
const patterns = [
  /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY-----/,
  /\b(?:sk-[\w-]{16,}|[srp]k_(?:live|test)_[a-z0-9]{12,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AIza[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{10,})/i,
  /\beyJ[\w-]{5,}\.[\w-]{6,}\.[\w-]{6,}/,
  /\bbearer\s+(?!(?:auth(?:entication|orization)?|token[s]?|scheme|credentials?)\b)[\w.~+/-]{6,}/i,
  /(?:^|[^a-z0-9])(?:(?:pg)?pass(?:word|wd)|pwd|secret|token|api[-_]?key|access[-_]?key(?:[-_]?id)?|private[-_]?key|auth(?:orization)?|cookie|session[-_]?id|clientSecret|(?:access|refresh|auth|id)Token|aws_secret_access_key)["']?\s*[:=]\s*\S/i,
  /--(?:password|passwd|token|secret|api[-_]?key|access[-_]?key|(?:access|refresh|auth)[-_]?token|client[-_]?secret|auth|cookie|user)\s+\S/i,
  /[a-z][a-z0-9+.-]{0,24}:\/\/[^/\s?#@]+@/i,
  /[?&#](?:code|key|sig(?:nature)?|session|sid|jwt|x-amz-signature)=\S/i
]
function hasCredential(text) {
  if (typeof text !== 'string' || !text) return false
  if (patterns.some(rx=>rx.test(text))) return true
  // Bare Basic auth must encode a user/password separator. This keeps
  // common titles such as "Basic project notes" usable.
  for (const [,token] of text.matchAll(/\bbasic\s+([a-z0-9+/]{4,}={0,2})/gi)) {
    if (Buffer.from(token,'base64').includes(58)) return true
  }
  // Query strings may contain percent-encoded field names or delimiters.
  if (text.includes('%')) {
    const decoded=text.replace(/%([0-9a-f]{2})/ig,(_,hex)=>String.fromCharCode(parseInt(hex,16)))
    return patterns.some(rx=>rx.test(decoded))
  }
  return false
}
const redact=value=>hasCredential(value)?'[REDACTED]':value

// Only for bounded, schema-validated records before saving or sharing.
function containsCredential(value) {
  if (typeof value==='string') return hasCredential(value)
  return !!value && typeof value==='object' && Object.values(value).some(containsCredential)
}
function requireClean(value) {
  if (containsCredential(value)) throw Error('Possible credential detected. Remove embedded secrets before saving or sharing.')
}
module.exports={hasCredential,redact,requireClean}
