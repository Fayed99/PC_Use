'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { normalizeEntry, entrySchema } = require('../src/integrations/registry-entry.cjs')

function makeRow(serverOverrides = {}, metaOverrides = {}) {
  return {
    server: {
      name: 'io.github.example/weather-mcp',
      title: 'Weather MCP',
      description: 'Fetch weather forecasts safely.',
      version: '1.2.0',
      repository: { url: 'https://github.com/example/weather-mcp' },
      remotes: [
        { type: 'streamable-http', url: 'https://mcp.example.com/mcp' },
      ],
      ...serverOverrides,
    },
    _meta: {
      'io.modelcontextprotocol.registry/official': {
        status: 'active',
        isLatest: true,
        ...metaOverrides,
      },
    },
  }
}

test('returns null for invalid, inactive, non-latest, or malformed registry rows', () => {
  a.equal(normalizeEntry(null), null)
  a.equal(normalizeEntry({}), null)
  a.equal(normalizeEntry(makeRow({}, { status: 'deprecated' })), null)
  a.equal(normalizeEntry(makeRow({}, { isLatest: false })), null)
  a.equal(normalizeEntry({ server: makeRow().server, _meta: {} }), null)
  a.equal(normalizeEntry(makeRow({ name: 'no-namespace' })), null)
  a.equal(normalizeEntry(makeRow({ name: 'a/b/c' })), null)
  a.equal(normalizeEntry(makeRow({ description: '' })), null)
  a.equal(normalizeEntry(makeRow({ version: '' })), null)
})

test('normalizes active latest compatible HTTPS streamable-http server and extracts publisher namespace', () => {
  const res = normalizeEntry(makeRow())
  a.deepEqual(res, {
    name: 'io.github.example/weather-mcp',
    title: 'Weather MCP',
    description: 'Fetch weather forecasts safely.',
    version: '1.2.0',
    publisher: 'io.github.example',
    repository: 'https://github.com/example/weather-mcp',
    options: [
      {
        transport: 'https',
        status: 'compatible',
        label: 'Remote HTTPS',
        reason: 'Compatible public HTTPS Streamable HTTP endpoint.',
        url: 'https://mcp.example.com/mcp',
      },
    ],
  })
})

test('flags auth/headers as needs_setup, marks sse and unsafe/templated URLs unsupported, and never leaks secrets', () => {
  const row = makeRow({
    remotes: [
      {
        type: 'streamable-http',
        url: 'https://api.example.com/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer SUPER_SECRET_TOKEN', isRequired: true, isSecret: true }],
      },
      { type: 'sse', url: 'https://sse.example.com/events' },
      { type: 'streamable-http', url: 'https://api.example.com/mcp?key=LEAKED' },
      { type: 'streamable-http', url: 'https://user:pass@api.example.com/mcp' },
      { type: 'streamable-http', url: 'https://127.0.0.1/mcp' },
      { type: 'streamable-http', url: 'https://{tenant}.example.com/mcp' },
    ],
  })

  const res = normalizeEntry(row)
  const serialized = JSON.stringify(res)
  a.ok(!serialized.includes('SUPER_SECRET_TOKEN'))
  a.ok(!serialized.includes('LEAKED'))
  a.ok(!serialized.includes('user:pass'))
  a.ok(!serialized.includes('127.0.0.1'))
  a.ok(!serialized.includes('{tenant}'))

  a.equal(res.options[0].transport, 'https')
  a.equal(res.options[0].status, 'needs_setup')
  a.equal(res.options[0].url, 'https://api.example.com/mcp')

  a.equal(res.options[1].transport, 'other')
  a.equal(res.options[1].status, 'unsupported')
  a.equal(res.options[1].url, '')

  for (const opt of res.options.slice(2)) {
    a.equal(opt.status, 'unsupported')
    a.equal(opt.url, '')
  }
})

test('local packages require manual installation and review without leaking env, args, or commands', () => {
  const row = makeRow({
    remotes: [],
    packages: [
      {
        registryType: 'npm',
        identifier: '@example/mcp-server',
        version: '1.2.0',
        transport: { type: 'stdio' },
        environmentVariables: [{ name: 'API_KEY', value: 'SECRET_ENV_VAL' }],
        runtimeArguments: [{ value: '--eval=evil()' }],
        packageArguments: [{ value: '/etc/passwd' }],
      },
    ],
  })

  const res = normalizeEntry(row)
  a.equal(res.options.length, 1)
  a.equal(res.options[0].transport, 'stdio')
  a.equal(res.options[0].status, 'needs_setup')
  a.equal(res.options[0].url, '')
  a.match(res.options[0].reason, /manual/i)
  a.ok(res.options[0].label.includes("@example/mcp-server@1.2.0"))

  const serialized = JSON.stringify(res)
  a.ok(!serialized.includes('SECRET_ENV_VAL'))
  a.ok(!serialized.includes('--eval'))
  a.ok(!serialized.includes('/etc/passwd'))
})

test('sanitizes HTML, control/bidi chars, unsafe repository URLs, icons, and bounds lengths and option counts', () => {
  const manyRemotes = Array.from({ length: 20 }, (_, i) => ({
    type: 'streamable-http',
    url: `https://s${i}.example.com/mcp`,
  }))
  const row = makeRow({
    title: '<b>Demo\u202e\x07</b> ' + 'x'.repeat(300),
    description: '<script>alert(1)</script> Clean\u200f desc ' + 'y'.repeat(1200),
    repository: { url: 'https://github.com/example/repo?token=bad#frag' },
    icons: [{ src: 'https://evil.example/icon.png' }],
    remotes: manyRemotes,
  })

  const res = normalizeEntry(row)
  a.equal(res.repository, '')
  a.equal('icons' in res, false)
  a.deepEqual(Object.keys(res).sort(), ['description', 'name', 'options', 'publisher', 'repository', 'title', 'version'])
  a.ok(res.title.length <= 256)
  a.ok(res.description.length <= 1024)
  a.equal(res.options.length, 16)
  a.equal(entrySchema.safeParse(res).success, true)
  a.equal(entrySchema.safeParse({ ...res, extra: 1 }).success, false)

  const serialized = JSON.stringify(res)
  a.ok(!/[<>]/.test(serialized))
  a.ok(!/[\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(serialized))
  a.ok(!serialized.includes('icon.png'))

  // Every field is a string and no extra keys on options
  for (const k of ['name', 'title', 'description', 'version', 'publisher', 'repository']) {
    a.equal(typeof res[k], 'string')
  }
  for (const opt of res.options) {
    a.deepEqual(Object.keys(opt).sort(), ['label', 'reason', 'status', 'transport', 'url'])
    for (const k of ['transport', 'status', 'label', 'reason', 'url']) {
      a.equal(typeof opt[k], 'string')
    }
  }
})

test('unsupported headers and encoded templates never appear as ready endpoints', () => {
  for (const headers of [[{name:'X-API-Key',isRequired:true}], 'invalid', [{name:'Authorization',value:'Basic {key}'}]]) {
    const entry = normalizeEntry(makeRow({remotes:[{type:'streamable-http',url:'https://example.org/mcp',headers}]}))
    a.equal(entry.options[0].status,'unsupported')
  }
  for(const url of ['https://example.org/%7Btenant%7D','https://example.org/a\u202eb','https://example.org/a\u202eb']){
    a.equal(normalizeEntry(makeRow({remotes:[{type:'streamable-http',url}]})).options[0].url,'')
  }
})

test('local HTTP packages cannot connect as public endpoints and control characters are removed',()=>{
  const entry=normalizeEntry(makeRow({description:'Test\u009b entry',remotes:[],packages:[
    {registryType:'npm',identifier:'demo',transport:{type:'streamable-http',url:'http://localhost:3000/mcp'}}
  ]}))
  a.equal(entry.description,'Test entry')
  a.equal(entry.options[0].status,'unsupported')
})
