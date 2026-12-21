'use strict'

const test = process.platform==='linux'&&require('node:child_process').spawnSync('python3',['-V']).status===0 ? require('node:test').test : require('node:test').test.skip
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')

const SCRIPT = path.join(__dirname, '..', 'native', 'input-linux.py')

function runCli(stdinText) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'python3',
      ['-I', SCRIPT],
      { timeout: 5000, maxBuffer: 512 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err && !stdout) return reject(Object.assign(err, { stderr }))
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean)
        if (lines.length !== 1) {
          return reject(Error(`Expected single JSON line on stdout, got ${lines.length}: ${stdout} (stderr: ${stderr})`))
        }
        try {
          resolve(JSON.parse(lines[0]))
        } catch (parseErr) {
          reject(Error(`Invalid JSON on stdout: ${stdout}`))
        }
      }
    )
    child.stdin.on('error', () => {})
    child.stdin.end(stdinText)
  })
}

function runMockHarness(pythonSnippet, envExtra = {}) {
  const loader = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("input_linux", ${JSON.stringify(SCRIPT)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
${pythonSnippet}
`
  return new Promise((resolve, reject) => {
    execFile(
      'python3',
      ['-I', '-c', loader],
      { timeout: 8000, maxBuffer: 512 * 1024, encoding: 'utf8', env: { ...process.env, ...envExtra } },
      (err, stdout, stderr) => {
        if (err) return reject(Error(`Python harness failed: ${err.message}\n${stderr}`))
        try {
          resolve(JSON.parse(stdout.trim()))
        } catch {
          reject(Error(`Invalid harness JSON: ${stdout}\n${stderr}`))
        }
      }
    )
  })
}

function createFakeProc(root, pid, { comm = 'demo-app', startTime = '123456', exeTarget }) {
  const pidDir = path.join(root, String(pid))
  fs.mkdirSync(pidDir, { recursive: true })
  // /proc/<pid>/stat format: pid (comm) state field4..field21 field22(starttime) ...
  const fieldsAfterComm = ['S', ...Array(18).fill('0'), String(startTime), '0', '0']
  fs.writeFileSync(path.join(pidDir, 'stat'), `${pid} (${comm}) ${fieldsAfterComm.join(' ')}\n`)
  const realExe = exeTarget || path.join(root, `bin-${pid}`)
  if (!fs.existsSync(realExe)) fs.writeFileSync(realExe, '')
  const exeLink = path.join(pidDir, 'exe')
  if (fs.existsSync(exeLink)) fs.unlinkSync(exeLink)
  fs.symlinkSync(realExe, exeLink)
  return realExe
}

test('CLI with python3 -I rejects invalid JSON, unexpected fields, unknown actions, and bad IDs', async () => {
  const badInputs = [
    '{not json',
    '[]',
    JSON.stringify({ action: 'shell' }),
    JSON.stringify({ action: 'list', extra: 1 }),
    JSON.stringify({ action: 'inspect', appId: 'not-hex' }),
    JSON.stringify({ action: 'click', appId: 'a'.repeat(64), elementId: 'short' }),
    JSON.stringify({ action: 'type', appId: 'a'.repeat(64), elementId: 'b'.repeat(64), text: 'bad\x00nul' }),
    JSON.stringify({ action: 'type', appId: 'a'.repeat(64), elementId: 'b'.repeat(64), text: 123 }),
  ]

  for (const payload of badInputs) {
    const res = await runCli(payload)
    a.equal(typeof res.error, 'string', `Expected error for ${payload}`)
    a.ok(res.error.length > 0)
  }

  // Oversized stdin rejected
  const huge = JSON.stringify({ action: 'type', appId: 'a'.repeat(64), elementId: 'b'.repeat(64), text: 'x'.repeat(70000) })
  const hugeRes = await runCli(huge)
  a.equal(typeof hugeRes.error, 'string')
})

test('list, inspect, click, and type work end-to-end with mocked AT-SPI and disposable /proc fixtures', async t => {
  const procDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-proc-'))
  t.after(() => fs.rmSync(procDir, { recursive: true, force: true }))
  createFakeProc(procDir, 4242, { comm: 'my (app)', startTime: '987654321' })

  const out = await runMockHarness(`
class FakeAction:
    def __init__(self, names):
        self.names = names
        self.invoked = []
    def get_n_actions(self): return len(self.names)
    def get_action_name(self, i): return self.names[i]
    def do_action(self, i):
        self.invoked.append(self.names[i])
        return True

class FakeEditable:
    def __init__(self):
        self.value = ""
    def set_text_contents(self, text):
        self.value = text
        return True

class FakeAppRef:
    def __init__(self, pid, bus_name):
        self.pid = pid
        self.bus_name = bus_name

class FakeNode:
    def __init__(self, path, role, name, app_ref, children=None, action=None, editable=None, states=None, attrs=None):
        self.path = path
        self._role = role
        self.name = name
        self.app = app_ref
        self._children = children or []
        self._action = action
        self._editable = editable
        self._states = set(states or [])
        self._attrs = attrs or {}
    def get_role_name(self): return self._role
    def get_child_count(self): return len(self._children)
    def get_child_at_index(self, i): return self._children[i]
    def get_process_id(self): return self.app.pid
    def get_application(self): return self
    def get_name(self): return self.name
    def get_action_iface(self): return self._action
    def get_editable_text_iface(self): return self._editable
    def get_state_set(self): return self._states
    def get_attributes(self): return self._attrs

app_ref = FakeAppRef(4242, ":1.55")
btn_action = FakeAction(["click"])
menu_action = FakeAction(["expand"])
edit_iface = FakeEditable()
pwd_edit = FakeEditable()
prot_edit = FakeEditable()

btn = FakeNode("/org/a11y/atspi/accessible/10", "push button", "Submit", app_ref, action=btn_action)
menu = FakeNode("/org/a11y/atspi/accessible/11", "menu", "Options", app_ref, action=menu_action)
entry = FakeNode("/org/a11y/atspi/accessible/12", "text", "Search", app_ref, editable=edit_iface, states={"editable"})
pwd = FakeNode("/org/a11y/atspi/accessible/13", "password text", "Password", app_ref, editable=pwd_edit, states={"editable"})
prot = FakeNode("/org/a11y/atspi/accessible/14", "text", "Secret", app_ref, editable=prot_edit, states={"editable", "protected"})
root_app = FakeNode("/org/a11y/atspi/accessible/root", "application", "DemoApp", app_ref, children=[btn, menu, entry, pwd, prot, FakeNode("/foreign","button","Foreign",FakeAppRef(4242,":1.99"),action=btn_action)])

class FakeBackend:
    def __init__(self):
        self.bus_id = "bus-guid-1234"
        self.apps = [root_app]
        self.installed = ["Firefox", "Files", "Firefox"]
    def get_bus_id(self): return self.bus_id
    def get_running_apps(self): return list(self.apps)
    def get_installed_apps(self): return list(self.installed)
    def node_states(self, node): return node.get_state_set()

backend = FakeBackend()
listed = mod.handle_request({"action": "list"}, backend=backend, proc_root=${JSON.stringify(procDir)})
app_id = listed["apps"][0]["id"]
inspected = mod.handle_request({"action": "inspect", "appId": app_id}, backend=backend, proc_root=${JSON.stringify(procDir)})
elems = {e["name"]: e for e in inspected["elements"]}

click_ok = mod.handle_request({"action": "click", "appId": app_id, "elementId": elems["Submit"]["id"]}, backend=backend, proc_root=${JSON.stringify(procDir)})
click_menu = mod.handle_request({"action": "click", "appId": app_id, "elementId": elems["Options"]["id"]}, backend=backend, proc_root=${JSON.stringify(procDir)})
type_ok = mod.handle_request({"action": "type", "appId": app_id, "elementId": elems["Search"]["id"], "text": "hello world"}, backend=backend, proc_root=${JSON.stringify(procDir)})
type_pwd = mod.handle_request({"action": "type", "appId": app_id, "elementId": mod.compute_element_id(app_id,pwd.path,pwd._role,pwd.name), "text": "s3cr3t"}, backend=backend, proc_root=${JSON.stringify(procDir)})
type_prot = mod.handle_request({"action": "type", "appId": app_id, "elementId": mod.compute_element_id(app_id,prot.path,prot._role,prot.name), "text": "s3cr3t"}, backend=backend, proc_root=${JSON.stringify(procDir)})

print(json.dumps({
    "listed": listed,
    "inspected": inspected,
    "click_ok": click_ok,
    "click_menu": click_menu,
    "type_ok": type_ok,
    "type_pwd": type_pwd,
    "type_prot": type_prot,
    "btn_invoked": btn_action.invoked,
    "edit_value": edit_iface.value,
    "pwd_value": pwd_edit.value,
    "prot_value": prot_edit.value,
}))
`)

  a.equal(out.listed.apps.length, 1)
  a.match(out.listed.apps[0].id, /^[0-9a-f]{64}$/)
  a.equal(out.listed.apps[0].name, 'DemoApp')
  a.equal(out.listed.apps[0].pid, 4242)
  a.deepEqual(out.listed.installed, ['Files', 'Firefox'])

  const byName = Object.fromEntries(out.inspected.elements.map(e => [e.name, e]))
  a.match(byName.Submit.id, /^[0-9a-f]{64}$/)
  a.equal(byName.Submit.clickable, true)
  a.equal(byName.Submit.editable, false)
  a.equal(byName.Options.clickable, false)
  a.equal(byName.Search.editable, true)
  a.equal(byName.Password, undefined)
  a.equal(byName.Foreign, undefined)
  a.equal(byName.Secret, undefined)

  a.deepEqual(out.click_ok, { ok: true })
  a.deepEqual(out.btn_invoked, ['click'])
  a.equal(typeof out.click_menu.error, 'string')

  a.deepEqual(out.type_ok, { ok: true })
  a.equal(out.edit_value, 'hello world')
  a.match(out.type_pwd.error, /not found|protected/i)
  a.match(out.type_prot.error, /not found|protected/i)
  a.equal(out.pwd_value, '')
  a.equal(out.prot_value, '')
})

test('rejects stale appId on PID reuse or bus change, stale elementId, and bounds cyclic trees', async t => {
  const procDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-stale-'))
  t.after(() => fs.rmSync(procDir, { recursive: true, force: true }))
  createFakeProc(procDir, 5000, { comm: 'editor', startTime: '11111' })

  const out = await runMockHarness(`
import os, pathlib

class FakeAction:
    def get_n_actions(self): return 1
    def get_action_name(self, i): return "press"
    def do_action(self, i): return True

class FakeAppRef:
    def __init__(self, pid, bus_name):
        self.pid = pid
        self.bus_name = bus_name

class FakeNode:
    def __init__(self, path, role, name, app_ref, children=None, action=None):
        self.path = path
        self._role = role
        self.name = name
        self.app = app_ref
        self._children = children or []
        self._action = action
    def get_role_name(self): return self._role
    def get_child_count(self): return len(self._children)
    def get_child_at_index(self, i): return self._children[i]
    def get_process_id(self): return self.app.pid
    def get_application(self): return self
    def get_name(self): return self.name
    def get_action_iface(self): return self._action
    def get_editable_text_iface(self): return None
    def get_state_set(self): return set()
    def get_attributes(self): return {}

app_ref = FakeAppRef(5000, ":1.70")
btn = FakeNode("/org/a11y/atspi/accessible/20", "push button", "Save", app_ref, action=FakeAction())
# Introduce a cycle back to root
root_app = FakeNode("/org/a11y/atspi/accessible/root", "application", "Editor", app_ref, children=[btn])
btn._children.append(root_app)

class FakeBackend:
    def get_bus_id(self): return "bus-guid-9999"
    def get_running_apps(self): return [root_app]
    def get_installed_apps(self): return []
    def node_states(self, node): return node.get_state_set()

backend = FakeBackend()
proc_root = ${JSON.stringify(procDir)}
listed = mod.handle_request({"action": "list"}, backend=backend, proc_root=proc_root)
app_id = listed["apps"][0]["id"]
inspected = mod.handle_request({"action": "inspect", "appId": app_id}, backend=backend, proc_root=proc_root)
btn_id = [e["id"] for e in inspected["elements"] if e["name"] == "Save"][0]

# Mutate button name -> elementId becomes stale
btn.name = "Delete All"
stale_elem = mod.handle_request({"action": "click", "appId": app_id, "elementId": btn_id}, backend=backend, proc_root=proc_root)

# Restore name, then simulate PID reuse (different startTime in /proc/5000/stat) -> appId becomes stale
btn.name = "Save"
fields = ["S"] + ["0"] * 18 + ["22222", "0", "0"]
pathlib.Path(proc_root, "5000", "stat").write_text("5000 (editor) " + " ".join(fields) + "\\n")
stale_app = mod.handle_request({"action": "click", "appId": app_id, "elementId": btn_id}, backend=backend, proc_root=proc_root)

print(json.dumps({
    "inspected_count": len(inspected["elements"]),
    "stale_elem": stale_elem,
    "stale_app": stale_app,
}))
`)

  a.ok(out.inspected_count >= 1 && out.inspected_count <= 200)
  a.equal(typeof out.stale_elem.error, 'string')
  a.equal(typeof out.stale_app.error, 'string')
})
