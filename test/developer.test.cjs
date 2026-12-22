'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { commands, buildCommands, createCommandLookup } = require('../src/execution/developer.cjs')

const EXPECTED_KEYS = [
  'compose_logs',
  'docker_containers',
  'docker_images',
  'git_diff',
  'git_log',
  'git_status',
  'github_issues',
  'github_pulls',
  'go_test',
  'go_vet',
  'gpu_usage',
  'hardware',
  'installed_apps',
  'listening_ports',
  'mysql_databases',
  'network_interfaces',
  'npm_build',
  'npm_install',
  'npm_lint',
  'npm_packages',
  'npm_test',
  'postgres_databases',
  'processes',
  'services',
  'system_logs',
]

const mockEnv = (platform, bins = [], paths = []) => {
  const binSet = new Set(bins)
  const pathSet = new Set(paths)
  return buildCommands({
    platform,
    has: cmd => binSet.has(cmd),
    exists: p => pathSet.has(p),
  })
}

const assertSafeCommands = (cmds, platform) => {
  a.deepEqual(Object.keys(cmds).sort(), EXPECTED_KEYS)
  for (const [name, cmd] of Object.entries(cmds)) {
    a.equal(typeof cmd, 'string', `${platform}:${name} must be a string`)
    a.ok(cmd.trim().length > 0, `${platform}:${name} must be non-empty`)
    a.doesNotMatch(cmd, /\b(sudo|doas|pkexec|runas|powermetrics)\b/i, `${platform}:${name} must not elevate privileges`)
    a.doesNotMatch(cmd, /\b(nmap|masscan|arp-scan)\b/i, `${platform}:${name} must not scan the network`)
  }
}

test('default commands export preserves exact command names and safety invariants', () => {
  assertSafeCommands(commands, process.platform)
})

test('createCommandLookup resolves POSIX and Windows binaries from mocked filesystem', () => {
  const posixFiles = new Map([
    ['/usr/bin/git', { file: true, exec: true }],
    ['/usr/bin/dirbin', { file: false, exec: true }],
    ['/usr/bin/noexec', { file: true, exec: false }],
  ])
  const hasPosix = createCommandLookup({
    platform: 'linux',
    env: { PATH: '/usr/bin:/bin' },
    statSync: p => {
      const entry = posixFiles.get(p)
      if (!entry) throw Error('ENOENT')
      return { isFile: () => entry.file }
    },
    accessSync: p => {
      const entry = posixFiles.get(p)
      if (!entry || !entry.exec) throw Error('EACCES')
    },
  })
  a.equal(hasPosix('git'), true)
  a.equal(hasPosix('dirbin'), false)
  a.equal(hasPosix('noexec'), false)
  a.equal(hasPosix('missing'), false)
  a.equal(hasPosix(''), false)

  const winFiles = new Set([
    'C:\\Windows\\System32\\sc.exe',
    'C:\\Tools\\winget.EXE',
    'C:\\Program Files\\Git\\cmd\\git.EXE',
  ])
  const hasWin = createCommandLookup({
    platform: 'win32',
    env: {
      Path: '"C:\\Program Files\\Git\\cmd";C:\\Tools',
      PATHEXT: '.EXE;.CMD',
      SystemRoot: 'C:\\Windows',
    },
    statSync: p => {
      if (!winFiles.has(p)) throw Error('ENOENT')
      return { isFile: () => true }
    },
  })
  a.equal(hasWin('git'), true)
  a.equal(hasWin('winget'), true)
  a.equal(hasWin('sc.exe'), true)
  a.equal(hasWin('missing'), false)
})

test('Linux systemd distributions (Debian, Fedora/openSUSE, Arch, NixOS)', () => {
  const debian = mockEnv(
    'linux',
    ['git', 'gh', 'npm', 'go', 'docker', 'psql', 'mysql', 'ps', 'systemctl', 'ss', 'ip', 'dpkg-query', 'lscpu', 'nvidia-smi', 'journalctl'],
    ['/run/systemd/system']
  )
  assertSafeCommands(debian, 'linux-debian')
  a.equal(debian.installed_apps, 'dpkg-query -W')
  a.equal(debian.services, 'systemctl list-units --type=service --no-pager')
  a.equal(debian.system_logs, 'journalctl --user -n 100 --no-pager')
  a.equal(debian.hardware, 'lscpu')
  a.equal(debian.gpu_usage, 'nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv')
  a.equal(debian.listening_ports, 'ss -lntu')
  a.equal(debian.network_interfaces, 'ip -brief address 2>/dev/null || ip addr')

  const fedora = mockEnv(
    'linux',
    ['podman', 'mariadb', 'rpm', 'systemctl', 'journalctl', 'lscpu', 'amd-smi'],
    ['/run/systemd/system']
  )
  assertSafeCommands(fedora, 'linux-fedora')
  a.equal(fedora.installed_apps, 'rpm -qa')
  a.equal(fedora.docker_containers, 'podman ps --all')
  a.equal(fedora.docker_images, 'podman images')
  a.equal(fedora.compose_logs, 'podman compose logs --tail 100')
  a.equal(fedora.mysql_databases, 'mariadb --batch -e "SHOW DATABASES"')
  a.equal(fedora.gpu_usage, 'amd-smi metric')

  const arch = mockEnv(
    'linux',
    ['pacman', 'systemctl', 'journalctl', 'lscpu', 'rocm-smi'],
    ['/run/systemd/system']
  )
  assertSafeCommands(arch, 'linux-arch')
  a.equal(arch.installed_apps, 'pacman -Q')
  a.equal(arch.gpu_usage, 'rocm-smi --showuse --showmemuse')

  const nixos = mockEnv(
    'linux',
    ['nix-store', 'rpm', 'systemctl', 'journalctl', 'lspci', 'grep'],
    ['/run/systemd/system', '/run/current-system']
  )
  assertSafeCommands(nixos, 'linux-nixos')
  a.equal(nixos.installed_apps, 'nix-store --query --requisites /run/current-system')
  a.match(nixos.gpu_usage, /^lspci -nn \| grep -iE/)
})

test('Linux non-systemd distributions (Alpine OpenRC, runit, s6, SysVinit, minimal)', () => {
  const alpine = mockEnv(
    'linux',
    ['apk', 'rc-status', 'ps', 'netstat', 'ip', 'tail', 'uname', 'grep', 'head', 'ls'],
    ['/var/log/messages', '/proc/cpuinfo', '/proc/meminfo', '/sys/class/drm']
  )
  assertSafeCommands(alpine, 'linux-alpine')
  a.equal(alpine.installed_apps, 'apk info -v')
  a.equal(alpine.services, 'rc-status --all')
  a.equal(alpine.system_logs, 'tail -n 100 /var/log/messages')
  a.equal(alpine.listening_ports, 'netstat -lntu')
  a.match(alpine.hardware, /\/proc\/cpuinfo.*\/proc\/meminfo/)
  a.equal(alpine.gpu_usage, 'ls -1 /sys/class/drm')
  a.equal(alpine.processes, 'ps -eo pid,ppid,pcpu,pmem,comm 2>/dev/null || ps -o pid,ppid,comm')

  // systemctl/journalctl binaries present but systemd is NOT active (/run/systemd/system missing)
  const nonSystemdWithStubs = mockEnv(
    'linux',
    ['systemctl', 'journalctl', 'service', 'tail', 'flatpak', 'cat', 'ifconfig'],
    ['/var/log/syslog', '/proc/net/tcp']
  )
  assertSafeCommands(nonSystemdWithStubs, 'linux-non-systemd-stubs')
  a.equal(nonSystemdWithStubs.services, 'service --status-all')
  a.equal(nonSystemdWithStubs.system_logs, 'tail -n 100 /var/log/syslog')
  a.equal(nonSystemdWithStubs.installed_apps, 'flatpak list --app')
  a.equal(nonSystemdWithStubs.listening_ports, 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || cat /proc/net/tcp')
  a.equal(nonSystemdWithStubs.network_interfaces, 'ifconfig -a')

  const runit = mockEnv('linux', ['sv', 'dmesg', 'tail', 'xbps-query'], ['/var/service'])
  a.equal(runit.services, 'sv status /var/service/* 2>/dev/null || ls -1 /var/service')
  a.equal(runit.system_logs, 'dmesg | tail -n 100')
  a.equal(runit.installed_apps, 'xbps-query -l')

  const s6 = mockEnv('linux', ['s6-rc', 'nix-env'])
  a.equal(s6.services, 's6-rc -a list')
  a.equal(s6.installed_apps, 'nix-env -q')
})

test('macOS primary commands and fallbacks', () => {
  const macPrimary = mockEnv(
    'darwin',
    ['git', 'ps', 'launchctl', 'lsof', 'ifconfig', 'ls', 'system_profiler', 'log'],
    ['/Applications']
  )
  assertSafeCommands(macPrimary, 'darwin-primary')
  a.equal(macPrimary.processes, 'ps -eo pid,ppid,pcpu,pmem,comm')
  a.equal(macPrimary.services, 'launchctl list')
  a.equal(macPrimary.listening_ports, 'lsof -nP -iTCP -sTCP:LISTEN')
  a.equal(macPrimary.network_interfaces, 'ifconfig')
  a.equal(macPrimary.installed_apps, 'ls /Applications')
  a.equal(macPrimary.hardware, 'system_profiler SPHardwareDataType')
  a.equal(macPrimary.gpu_usage, 'system_profiler SPDisplaysDataType')
  a.equal(macPrimary.system_logs, 'log show --last 1m --style compact')

  const macFallback = mockEnv(
    'darwin',
    ['netstat', 'networksetup', 'brew', 'sysctl', 'tail'],
    ['/var/log/system.log']
  )
  assertSafeCommands(macFallback, 'darwin-fallback')
  a.equal(macFallback.listening_ports, 'netstat -anv -p tcp')
  a.equal(macFallback.network_interfaces, 'networksetup -listallhardwareports')
  a.equal(macFallback.installed_apps, 'brew list')
  a.equal(macFallback.hardware, 'sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize')
  a.equal(macFallback.system_logs, 'tail -n 100 /var/log/system.log')
})

test('Windows primary commands and PowerShell/package-manager fallbacks', () => {
  const winPrimary = mockEnv(
    'win32',
    ['git', 'tasklist', 'sc.exe', 'netstat', 'ipconfig', 'winget', 'systeminfo', 'nvidia-smi', 'wevtutil']
  )
  assertSafeCommands(winPrimary, 'win32-primary')
  a.equal(winPrimary.processes, 'tasklist')
  a.equal(winPrimary.services, 'sc.exe query')
  a.equal(winPrimary.listening_ports, 'netstat -ano')
  a.equal(winPrimary.network_interfaces, 'ipconfig')
  a.equal(winPrimary.installed_apps, 'winget list')
  a.equal(winPrimary.hardware, 'systeminfo')
  a.equal(winPrimary.gpu_usage, 'nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv')
  a.equal(winPrimary.system_logs, 'wevtutil qe System /c:50 /rd:true /f:text')

  const winFallback = mockEnv('win32', ['powershell'])
  assertSafeCommands(winFallback, 'win32-fallback')
  a.match(winFallback.processes, /Get-Process/)
  a.match(winFallback.services, /Get-Service/)
  a.match(winFallback.listening_ports, /Get-NetTCPConnection/)
  a.match(winFallback.network_interfaces, /Get-NetIPAddress/)
  a.match(winFallback.installed_apps, /CurrentVersion\\Uninstall/)
  a.match(winFallback.hardware, /Win32_ComputerSystem/)
  a.match(winFallback.gpu_usage, /Win32_VideoController/)
  a.match(winFallback.system_logs, /Get-WinEvent/)

  a.equal(mockEnv('win32', ['choco']).installed_apps, 'choco list')
  a.equal(mockEnv('win32', ['scoop']).installed_apps, 'scoop list')
})

test('unavailable utilities return clear platform-specific guidance and non-zero exit', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const empty = mockEnv(platform, [], [])
    assertSafeCommands(empty, `${platform}-empty`)
    for (const [name, cmd] of Object.entries(empty)) {
      if (platform === 'win32') {
        a.match(cmd, /^echo .+ 1>&2 & exit \/b 127$/, `win32:${name} missing command format`)
      } else {
        a.match(cmd, /^printf '%s\\n' '.+' >&2; exit 127$/, `${platform}:${name} missing command format`)
      }
    }
    a.match(empty.git_status, platform === 'win32' ? /winget/ : platform === 'darwin' ? /xcode-select/ : /package manager/)
    a.match(empty.services, platform === 'win32' ? /sc\.exe/ : platform === 'darwin' ? /launchctl/ : /systemd.*OpenRC/)
    a.match(empty.gpu_usage, platform === 'win32' ? /nvidia-smi/ : platform === 'darwin' ? /system_profiler/ : /rocm-smi/)
  }
})
