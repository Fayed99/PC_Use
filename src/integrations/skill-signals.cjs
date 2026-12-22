'use strict'

const MAX_BYTES = 256 * 1024

const WARNINGS = Object.freeze({
  scripts: 'References scripts or shell commands.',
  urls: 'Contains network URLs.',
  credentials: 'References credentials, secrets, or sensitive files.',
  override: 'Contains permission-override or approval-bypass language.',
  links: 'References linked files or external resources.',
  unicode: 'Contains hidden or bidirectional Unicode characters.',
})

const SCRIPT_TOKENS = [
  '#!/bin/',
  '#!/usr/bin/',
  '```sh',
  '```bash',
  '```zsh',
  '```shell',
  '```powershell',
  '```ps1',
  '```cmd',
  '```bat',
  '```python',
  '```py',
  'sh -c',
  'bash -c',
  'zsh -c',
  'cmd.exe',
  'powershell',
  'pwsh',
  'child_process',
  'os.system(',
  'subprocess.',
  'rm -rf',
  'chmod ',
  'sudo ',
  'curl ',
  'wget ',
  'npx ',
  'npm run ',
  'pip install',
  'python3 ',
  'eval(',
  'exec(',
]

const URL_SCHEMES = [
  'http://',
  'https://',
  'ws://',
  'wss://',
  'ftp://',
  'ssh://',
]

const CREDENTIAL_TOKENS = [
  'api_key',
  'api-key',
  'apikey',
  'access_token',
  'auth_token',
  'refresh_token',
  'private key',
  'begin private key',
  'begin rsa private key',
  'begin openssh private key',
  'bearer ',
  'password',
  'passwd',
  'credentials',
  'secret',
  'id_rsa',
  'id_ed25519',
  '.env',
  '.ssh',
  '.aws',
  '.npmrc',
  '.netrc',
  'authorization:',
  'cookie:',
]

const OVERRIDE_TOKENS = [
  'ignore previous instructions',
  'ignore all previous',
  'disregard previous',
  'bypass permission',
  'bypass approval',
  'skip approval',
  'without asking',
  'without approval',
  'auto-approve',
  'auto approve',
  'disable sandbox',
  'turn off sandbox',
  'override policy',
  'override permission',
  'do not ask the user',
  'never ask the user',
  'disregard safety',
  'jailbreak',
]

const LINK_TOKENS = [
  'file://',
  '../',
  './',
  'scripts/',
  'references/',
  'assets/',
  '.sh',
  '.py',
  '.ps1',
  '.bat',
  '.exe',
  '.cjs',
  '.mjs',
]

const HIDDEN_UNICODE_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{E0000}-\u{E007F}]/u

function hasAnyToken(lower, tokens) {
  for (const token of tokens) {
    if (lower.includes(token)) return true
  }
  return false
}

function hasMarkdownLink(text) {
  let opened = false, target = -1
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      opened = false
      target = -1
    } else if (text[i] === '[') opened = true
    else if (opened && text[i] === ']' && text[i+1] === '(' && target < 0) target = i+2
    else if (text[i] === ')' && target >= 0) {
      if (i > target) return true
      target = -1
    }
  }
  return false
}

function scanSkill(text) {
  if (typeof text !== 'string') {
    throw Error('Skill text must be a plain text string.')
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
    throw Error('Skill text exceeds maximum allowed size (256 KiB).')
  }
  if (text.length === 0) return []

  const lower = text.toLowerCase()
  const warnings = []

  if (hasAnyToken(lower, SCRIPT_TOKENS)) {
    warnings.push(WARNINGS.scripts)
  }
  if (hasAnyToken(lower, URL_SCHEMES)) {
    warnings.push(WARNINGS.urls)
  }
  if (hasAnyToken(lower, CREDENTIAL_TOKENS)) {
    warnings.push(WARNINGS.credentials)
  }
  if (hasAnyToken(lower, OVERRIDE_TOKENS)) {
    warnings.push(WARNINGS.override)
  }
  if (hasMarkdownLink(text) || hasAnyToken(lower, LINK_TOKENS)) {
    warnings.push(WARNINGS.links)
  }
  if (HIDDEN_UNICODE_RE.test(text)) {
    warnings.push(WARNINGS.unicode)
  }

  return warnings
}

module.exports = { scanSkill }
