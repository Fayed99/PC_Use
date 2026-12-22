'use strict';
const fs = require('node:fs');
const path = require('node:path').posix;
const execFileDefault = require('node:util').promisify(require('node:child_process').execFile);
const ALLOW = new Set(['XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY', 'DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_DESKTOP', 'DESKTOP_SESSION', 'XDG_SEAT']);
const TOK = /^[A-Za-z0-9._+-]{1,64}$/, DESK = /^[A-Za-z0-9._:+-]{1,64}$/, SID = /^[A-Za-z0-9_-]{1,64}$/;
const DISP = /^:(\d+)(?:\.\d+)?$/, DBUS = /^unix:path=(\/[^\0\r\n,;]+)$/, CTRL = /[\0\r\n]/;
const clean = (v) => (typeof v === 'string' && v.length > 0 && !CTRL.test(v) ? v : null);
const isAbs = (p) => Boolean(clean(p) && path.isAbsolute(p) && path.resolve(p) === p);
const stat = async (lstat, p) => { try { return await lstat(p); } catch { return null; } };
const first = async (fn, ...vs) => { for (const v of vs) { const r = await fn(v); if (r) return r; } return null; };
async function validRt(lstat, d, uid) {
  const s = isAbs(d) ? await stat(lstat, d) : null;
  return s && !s.isSymbolicLink() && s.isDirectory() && s.uid === uid && (s.mode & 0o077) === 0 ? d : null;
}
async function validWayland(lstat, v, rt, uid) {
  if (!rt || !clean(v) || (!path.isAbsolute(v) && !TOK.test(v))) return null;
  const p = path.isAbsolute(v) ? v : path.join(rt, v);
  if (path.resolve(p) !== p || !p.startsWith(rt + '/')) return null;
  const s = await stat(lstat, p);
  return s && !s.isSymbolicLink() && s.isSocket() && s.uid === uid ? v : null;
}
async function validDisplay(lstat, v, uid) {
  const m = clean(v) && DISP.exec(v);
  const d = m ? await stat(lstat, '/tmp/.X11-unix') : null;
  if (!d || d.isSymbolicLink() || !d.isDirectory()) return null;
  for (const name of [`X${m[1]}`, `X${m[1]}_`]) {
    const s = await stat(lstat, `/tmp/.X11-unix/${name}`);
    if (s && !s.isSymbolicLink() && s.isSocket() && (s.uid === uid || s.uid === 0)) return v;
  }
  return null;
}
async function validDbus(lstat, v, uid) {
  const m = clean(v) && DBUS.exec(v);
  const s = m && isAbs(m[1]) ? await stat(lstat, m[1]) : null;
  return s && !s.isSymbolicLink() && s.isSocket() && s.uid === uid ? v : null;
}
async function validXauth(lstat, v, uid) {
  const s = isAbs(v) ? await stat(lstat, v) : null;
  return s && !s.isSymbolicLink() && s.isFile() && s.uid === uid && (s.mode & 0o077) === 0 ? v : null;
}
function parseKV(out, onlyAllow) {
  const m = Object.create(null);
  for (const line of String(out || '').split('\n')) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i), v = clean(line.slice(i + 1));
    if (v && (!onlyAllow || ALLOW.has(k))) m[k] = v;
  }
  return m;
}
async function detectSession(uid, run, bin) {
  let out;
  try { out = (await run(bin, ['list-sessions', '--no-legend', '--no-pager'])).stdout; }
  catch { return { ok: false, sessions: [] }; }
  const sessions = [];
  let checked = 0;
  for (const line of String(out || '').split('\n')) {
    const [id, suid] = line.trim().split(/\s+/);
    if (!id || !SID.test(id) || Number(suid) !== uid) continue;
    if (++checked > 12) throw Error('Too many local sessions.');
    try {
      const r = await run(bin, ['show-session', id, '-p', 'Type', '-p', 'State', '-p', 'Active', '-p', 'Remote', '-p', 'Display', '-p', 'Seat', '-p', 'Class']);
      const p = parseKV(r.stdout, false);
      if ((p.State === 'active' || p.Active === 'yes') && p.Remote === 'no' && (!p.Class || p.Class === 'user') && (p.Type === 'wayland' || p.Type === 'x11')) sessions.push(p);
    } catch {}
  }
  return { ok: true, sessions };
}
async function linuxSession(env = process.env, deps = {}) {
  const src = env || {};
  const platform = deps.platform ?? process.platform;
  const uid = typeof deps.getuid === 'function' ? deps.getuid() : (typeof process.getuid === 'function' ? process.getuid() : -1);
  if (platform !== 'linux' || !Number.isInteger(uid) || uid < 0) throw Error('No unambiguous local graphical session.');
  const lstat = deps.lstat || fs.promises.lstat;
  const execFile = deps.execFile || execFileDefault;
  const opts = { timeout: deps.timeoutMs ?? 1500, maxBuffer: deps.maxBuffer ?? 65536 };
  const baseEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  const run = (b, a, e) => execFile(b, a, { ...opts, env: e ? { ...baseEnv, ...e } : baseEnv });
  const rt = await first((v) => validRt(lstat, v, uid), src.XDG_RUNTIME_DIR, `/run/user/${uid}`);
  const det = await detectSession(uid, run, deps.loginctlPath || '/usr/bin/loginctl');
  if (det.ok && det.sessions.length !== 1) throw Error('No unambiguous local graphical session.');
  const sess = det.ok ? det.sessions[0] : null;
  let sys = Object.create(null);
  if (rt && det.ok) {
    try { sys = parseKV((await run(deps.systemctlPath || '/usr/bin/systemctl', ['--user', 'show-environment'], { XDG_RUNTIME_DIR: rt })).stdout, true); }
    catch {}
  }
  const rawType = sess ? sess.Type : (clean(src.XDG_SESSION_TYPE) || sys.XDG_SESSION_TYPE || null);
  if (rawType && rawType !== 'wayland' && rawType !== 'x11') throw Error('No unambiguous local graphical session.');
  const wayland = await first((v) => validWayland(lstat, v, rt, uid), sys.WAYLAND_DISPLAY, src.WAYLAND_DISPLAY);
  const display = await first((v) => validDisplay(lstat, v, uid), sess && sess.Display, sys.DISPLAY, src.DISPLAY);
  if (sess && sess.Display && display && display.split('.')[0] !== sess.Display.split('.')[0]) throw Error('No unambiguous local graphical session.');
  const type = rawType || (wayland ? 'wayland' : display ? 'x11' : null);
  if (!type || (type === 'wayland' && !wayland) || (type === 'x11' && !display)) throw Error('No unambiguous local graphical session.');
  const out = { XDG_SESSION_TYPE: type };
  if (rt) out.XDG_RUNTIME_DIR = rt;
  if (type === 'wayland' && wayland) out.WAYLAND_DISPLAY = wayland;
  if (display) out.DISPLAY = display;
  const xauth = display ? await first((v) => validXauth(lstat, v, uid), sys.XAUTHORITY, src.XAUTHORITY) : null;
  if (xauth) out.XAUTHORITY = xauth;
  const dbus = await first((v) => validDbus(lstat, v, uid), sys.DBUS_SESSION_BUS_ADDRESS, src.DBUS_SESSION_BUS_ADDRESS, rt && 'unix:path=' + rt + '/bus');
  if (dbus) out.DBUS_SESSION_BUS_ADDRESS = dbus;
  for (const [k, re] of [['XDG_CURRENT_DESKTOP', DESK], ['XDG_SESSION_DESKTOP', TOK], ['DESKTOP_SESSION', TOK], ['XDG_SEAT', TOK]]) {
    const v = sys[k] || clean(src[k]) || (k === 'XDG_SEAT' && sess ? clean(sess.Seat) : null);
    if (v && re.test(v)) out[k] = v;
  }
  return out;
}
module.exports = { linuxSession };
