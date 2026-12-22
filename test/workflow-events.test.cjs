'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const { matchesEvent } = require('../src/automation/workflow-events.cjs')

test('unfiltered legacy event trigger matches with undefined or valid relative path and rejects unsafe paths', () => {
  const trigger = { kind: 'event', event: 'file_updated' }
  a.equal(matchesEvent(trigger, 'file_updated'), true)
  a.equal(matchesEvent(trigger, 'file_updated', undefined), true)
  a.equal(matchesEvent(trigger, 'file_updated', 'docs/readme.md'), true)
  a.equal(matchesEvent(trigger, 'file_created', 'docs/readme.md'), false)
  a.equal(matchesEvent(trigger, 'file_updated', '../secret.txt'), false)
  a.equal(matchesEvent(trigger, 'file_updated', '/etc/passwd'), false)
  a.equal(matchesEvent(trigger, 'file_updated', 'a\\b.txt'), false)
})

test('exact case-sensitive path filter and mutual exclusivity with directory and extension', () => {
  const exact = { kind: 'event', event: 'file_created', path: 'src/App.tsx' }
  a.equal(matchesEvent(exact, 'file_created', 'src/App.tsx'), true)
  a.equal(matchesEvent(exact, 'file_created', 'src/app.tsx'), false)
  a.equal(matchesEvent(exact, 'file_created', 'src/App.tsx/extra'), false)
  a.equal(matchesEvent(exact, 'file_created', undefined), false)
  a.equal(matchesEvent(exact, 'file_updated', 'src/App.tsx'), false)

  // path is mutually exclusive with directory and extension
  a.equal(matchesEvent({ kind: 'event', event: 'file_created', path: 'src/a.ts', directory: 'src' }, 'file_created', 'src/a.ts'), false)
  a.equal(matchesEvent({ kind: 'event', event: 'file_created', path: 'src/a.ts', extension: '.ts' }, 'file_created', 'src/a.ts'), false)
  a.equal(matchesEvent({ kind: 'event', event: 'file_created', path: '.' }, 'file_created', '.'), false)
})

test('directory filter supports dot root and descendants with exact case-sensitive boundary', () => {
  const rootDir = { kind: 'event', event: 'file_moved', directory: '.' }
  a.equal(matchesEvent(rootDir, 'file_moved', 'notes.txt'), true)
  a.equal(matchesEvent(rootDir, 'file_moved', 'a/b/c.txt'), true)
  a.equal(matchesEvent(rootDir, 'file_moved', undefined), false)
  a.equal(matchesEvent(rootDir, 'file_moved', '.'), false)

  const subDir = { kind: 'event', event: 'file_updated', directory: 'src/ui' }
  a.equal(matchesEvent(subDir, 'file_updated', 'src/ui/app.js'), true)
  a.equal(matchesEvent(subDir, 'file_updated', 'src/ui/deep/mod.js'), true)
  a.equal(matchesEvent(subDir, 'file_updated', 'src/ui2/app.js'), false)
  a.equal(matchesEvent(subDir, 'file_updated', 'src/UI/app.js'), false)
  a.equal(matchesEvent(subDir, 'file_updated', 'src/ui'), false)
})

test('extension filter enforces literal dot + 1..16 ASCII alphanumeric and combines with directory', () => {
  const tsOnly = { kind: 'event', event: 'file_created', extension: '.ts' }
  a.equal(matchesEvent(tsOnly, 'file_created', 'index.ts'), true)
  a.equal(matchesEvent(tsOnly, 'file_created', 'src/index.ts'), true)
  a.equal(matchesEvent(tsOnly, 'file_created', 'src/index.TS'), false)
  a.equal(matchesEvent(tsOnly, 'file_created', '.ts'), false)
  a.equal(matchesEvent(tsOnly, 'file_created', 'src/.ts'), false)

  // Combined directory + extension
  const combo = { kind: 'event', event: 'file_updated', directory: 'docs', extension: '.md' }
  a.equal(matchesEvent(combo, 'file_updated', 'docs/guide.md'), true)
  a.equal(matchesEvent(combo, 'file_updated', 'docs/sub/guide.md'), true)
  a.equal(matchesEvent(combo, 'file_updated', 'docs/guide.txt'), false)
  a.equal(matchesEvent(combo, 'file_updated', 'other/guide.md'), false)

  // Invalid extensions rejected
  for (const badExt of ['', 'ts', '.', '.a-b', '.a_b', '.é', '.' + 'a'.repeat(17)]) {
    a.equal(matchesEvent({ kind: 'event', event: 'file_created', extension: badExt }, 'file_created', 'a' + badExt), false)
  }
})

test('validates trigger kind, event enum, debounceSeconds 1..300, and rejects unsafe paths', () => {
  // Valid debounceSeconds bounds
  a.equal(matchesEvent({ kind: 'event', event: 'file_created', debounceSeconds: 1 }, 'file_created', 'a.txt'), true)
  a.equal(matchesEvent({ kind: 'event', event: 'file_created', debounceSeconds: 300 }, 'file_created', 'a.txt'), true)

  // Invalid debounceSeconds
  for (const bad of [0, -1, 301, 1.5, NaN, '10', null]) {
    a.equal(matchesEvent({ kind: 'event', event: 'file_created', debounceSeconds: bad }, 'file_created', 'a.txt'), false)
  }

  // Invalid kind / event
  a.equal(matchesEvent({ kind: 'schedule', event: 'file_created' }, 'file_created', 'a.txt'), false)
  a.equal(matchesEvent({ kind: 'event', event: 'file_deleted' }, 'file_deleted', 'a.txt'), false)
  a.equal(matchesEvent(null, 'file_created', 'a.txt'), false)

  // Unsafe trigger or event paths rejected
  const unsafe = ['/abs.txt', '../up.txt', 'a/../b.txt', 'a/./b.txt', 'a//b.txt', 'a/b/', 'a\\b.txt', 'C:foo.txt', 'a\0b.txt']
  for (const badPath of unsafe) {
    a.equal(matchesEvent({ kind: 'event', event: 'file_created', path: badPath }, 'file_created', badPath), false)
    a.equal(matchesEvent({ kind: 'event', event: 'file_created', directory: badPath }, 'file_created', 'ok/a.txt'), false)
    a.equal(matchesEvent({ kind: 'event', event: 'file_created', directory: '.' }, 'file_created', badPath), false)
  }
})
