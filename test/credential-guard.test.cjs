'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { hasCredential, redact } = require('../src/core/credential-guard.cjs')

const FAKE_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlN5bnRoZXRpYyJ9.' +
  'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'

const FAKE_GHP = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
const FAKE_GH_PAT = 'github_pat_' + '11AAAAAA00000000000000_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const FAKE_OPENAI = 'sk-' + 'projFakeSyntheticToken0123456789ABCDEF'
const FAKE_BASIC = 'Authorization: Basic ' + Buffer.from('alice:synthetic-pass').toString('base64')
const FAKE_BEARER = 'Authorization: Bearer synthetic_bearer_token_987654321'

test('detects and redacts Basic/Bearer, JSON secrets, shell --token, cookies, URL userinfo/query, provider tokens, PEM keys, and JWTs', () => {
  const positives = [
    FAKE_BASIC,
    FAKE_BEARER,
    '{"password":"synthetic-password-123"}',
    '{"api_key":"synthetic_api_key_value_456"}',
    'curl --token synthetic_cli_token_789 https://api.example.test/v1',
    'cli --token=synthetic_cli_token_789',
    'Cookie: session=synthetic_cookie_value_abc',
    'Set-Cookie: sid=synthetic_sid_xyz; HttpOnly; Secure',
    'https://alice:syntheticpass@api.example.test/v1/items',
    'https://api.example.test/callback?access_token=synthetic_access_tok_123',
    `Exported ${FAKE_GHP} in output`,
    `Using ${FAKE_GH_PAT}`,
    `Key is ${FAKE_OPENAI}`,
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----',
    `Token: ${FAKE_JWT}`,
  ]

  for (const sample of positives) {
    a.equal(hasCredential(sample), true, `Expected hasCredential=true for: ${sample.slice(0, 60)}`)
    a.equal(redact(sample), '[REDACTED]', `Expected whole "[REDACTED]" for: ${sample.slice(0, 60)}`)
  }
})

test('avoids false positives on ordinary text, filenames, and standalone env var names', () => {
  const negatives = [
    '',
    'Summarize the quarterly roadmap and open issues.',
    'docs/password-policy.md',
    'src/auth/token-budget.json',
    'README.md mentions Bearer authentication and OAuth flows.',
    'Set OPENAI_API_KEY in your local environment before running.',
    'Check GITHUB_TOKEN and API_KEY in CI settings.',
    'Read process.env.PASSWORD or $ACCESS_TOKEN from the host.',
    'https://api.example.test/v1/docs?page=2&sort=asc',
    'git commit -m "update cookie banner copy"',
  ]

  for (const sample of negatives) {
    a.equal(hasCredential(sample), false, `Unexpected false positive for: ${sample}`)
    a.equal(redact(sample), sample, `Expected untouched text for: ${sample}`)
  }
})

test('handles large adversarial strings in linear time without backtracking', () => {
  const adversarial = [
    'a'.repeat(256 * 1024),
    'password '.repeat(28000),
    '='.repeat(200000),
    'https://example.test/?'.repeat(10000),
  ]

  for (const text of adversarial) {
    const t0 = Date.now()
    const detected = hasCredential(text)
    const out = redact(text)
    const elapsed = Date.now() - t0
    a.ok(elapsed < 500, `Adversarial scan took too long (${elapsed}ms)`)
    a.equal(detected, false)
    a.equal(out, text)
  }

  // Credential appended at end of large benign string is still detected and redacted cleanly
  const largeWithSecret = 'hello world '.repeat(20000) + FAKE_GHP
  const t0 = Date.now()
  a.equal(hasCredential(largeWithSecret), true)
  a.equal(redact(largeWithSecret), '[REDACTED]')
  a.ok(Date.now() - t0 < 500)
})

test('ordinary Basic prose is preserved while encoded query keys and authentication headers are hidden',()=>{
 for(const text of ['Basic example workflow','Basic project notes','Basic editing instructions','Use the Bearer token from your account.'])a.equal(redact(text),text)
 for(const text of ['https://example.test/?%61ccess%5ftoken=fake-token','Authorization: Bearer token-fake-000','Basic YWJjOmRlZg==','https://example.test/?authToken=fake','https://example.test/?client_secret=fake','cli --refresh-token fake','X-API-Key: fake','PGPASSWORD=fake','--access-key fake'])a.equal(redact(text),'[REDACTED]')
})
