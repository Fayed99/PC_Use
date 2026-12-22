'use strict'
const {requireClean}=require('../core/credential-guard.cjs')

const { SkillCatalog } = require('./skill-catalog.cjs')

const MAX_GRANT_SKILLS = 32

class SkillAccess {
  constructor(control) {
    this.c = control
    this.catalog = new SkillCatalog(control.data)
    this.grants = new Map()
  }

  state() {
    return Object.fromEntries([...this.grants].map(([id, rows]) => [id, [...rows.keys()]]))
  }

  audit(client, path, outcome) {
    this.c.log({ client, workspace: 'Skills', args: { path }, op: 'Skill' }, outcome)
  }

  install(snapshot) {
    const summary = this.catalog.install(snapshot)
    this.audit('Owner', summary.name, 'Installed')
    return summary
  }

  clear(id) {
    if (id) this.grants.delete(id)
    else this.grants.clear()
  }

  revoke(id, name) {
    const rows = this.grants.get(id)
    if (!rows?.delete(name)) return
    if (!rows.size) this.grants.delete(id)
  }

  remove({ name, digest } = {}) {
    this.catalog.remove({ name, digest })
    for (const id of [...this.grants.keys()]) {
      this.revoke(id, name)
    }
    this.audit('Owner', name, 'Removed')
  }

  grant({ id, skills } = {}) {
    this.c.expire()
    if (!this.c.locations(id).length) throw Error('Choose an active connection.')
    if (!Array.isArray(skills) || skills.length > MAX_GRANT_SKILLS) throw Error('Invalid selection.')

    const next = new Map()
    for (const item of skills) {
      if (!item || typeof item.name !== 'string' || typeof item.digest !== 'string' || !item.name || !item.digest) {
        throw Error('Invalid selection.')
      }
      const row = this.catalog.get(item.name)
      requireClean(row)
      if (!row || row.digest !== item.digest || next.has(item.name)) {
        throw Error('Skill selection changed. Review it again.')
      }
      next.set(item.name, row.digest)
    }

    if (next.size) this.grants.set(id, next)
    else this.grants.delete(id)

    this.audit(
      this.c.client(id).name,
      [...next.keys()].join(', ') || '.',
      next.size ? 'Session selection updated' : 'Skills disabled'
    )
  }

  list(id) {
    this.c.expire()
    if (!this.c.locations(id).length) return []
    const granted = this.grants.get(id)
    if (!granted) return []

    const out = []
    for (const [name, digest] of granted) {
      let row
      try {
        row = this.catalog.get(name)
      } catch {
        continue
      }
      if (!row || row.digest !== digest) continue
      out.push({ name: row.name, description: row.description, digest: row.digest })
    }
    return out
  }

  read(id, { name, digest } = {}) {
    this.c.expire()
    if (!this.c.locations(id).length) throw Error('Skill unavailable.')
    if (typeof name !== 'string' || !name || typeof digest !== 'string' || !digest) {
      throw Error('Invalid skill request.')
    }

    const grantedDigest = this.grants.get(id)?.get(name)
    if (!grantedDigest) throw Error('Skill not enabled.')

    const row = this.catalog.get(name)
    if (!row || row.digest !== grantedDigest || row.digest !== digest) {
      throw Error('Skill changed. Ask the owner to review it.')
    }

    this.audit(this.c.client(id).name, row.name, 'Read')
    return { name: row.name, untrustedText: row.instructions }
  }
}

module.exports = { SkillAccess }
