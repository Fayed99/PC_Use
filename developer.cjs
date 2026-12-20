// Fixed invocations are shown verbatim in Approvals. Project scripts may run arbitrary code.
const fs=require('node:fs')
const path=require('node:path')

function createCommandLookup({platform=process.platform,env=process.env,statSync=fs.statSync,accessSync=fs.accessSync}={}){
 const win=platform==='win32'
 const pathApi=win?path.win32:path.posix
 const rawPath=win?(env.PATH||env.Path||''):(env.PATH||'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin')
 const dirs=rawPath.split(win?';':':').map(d=>d.trim().replace(/^"|"$/g,'')).filter(Boolean)
 if(win&&env.SystemRoot){
  const sys32=pathApi.join(env.SystemRoot,'System32')
  if(!dirs.some(d=>d.toLowerCase()===sys32.toLowerCase()))dirs.push(sys32)
 }
 const exts=win?(env.PATHEXT||'.COM;.EXE;.BAT;.CMD').split(';').map(e=>e.trim()).filter(Boolean):['']
 const cache=new Map()
 return function has(cmd){
  if(!cmd||typeof cmd!=='string')return false
  if(cache.has(cmd))return cache.get(cmd)
  let found=false
  const candidates=win&&/\.[a-z0-9]+$/i.test(cmd)?[cmd]:exts.map(ext=>cmd+ext)
  for(const dir of dirs){
   for(const name of candidates){
    const full=pathApi.join(dir,name)
    try{
     if(!statSync(full).isFile())continue
     if(!win)accessSync(full,fs.constants.X_OK)
     found=true
     break
    }catch{}
   }
   if(found)break
  }
  cache.set(cmd,found)
  return found
 }
}

function missing(platform,message){
 const clean=String(message).replace(/[\r\n]+/g,' ').trim()
 if(platform==='win32')return `echo ${clean.replace(/[&|<>%^()"]/g,'')} 1>&2 & exit /b 127`
 return `printf '%s\\n' '${clean.replace(/'/g,"'\\''")}' >&2; exit 127`
}

function pick(platform,fallbackMessage,candidates){
 for(const [ok,cmd] of candidates)if(ok)return cmd
 return missing(platform,fallbackMessage)
}

function hint(platform,map){
 return map[platform]||map.linux
}

function buildCommands({platform=process.platform,has=createCommandLookup({platform}),exists=fs.existsSync}={}){
 const win=platform==='win32',mac=platform==='darwin'
 const systemd=!win&&!mac&&exists('/run/systemd/system')
 const req=(bin,cmd,hints)=>has(bin)?cmd:missing(platform,hint(platform,hints))
 const gitHints={
  win32:'git is not installed. Install Git for Windows via winget install Git.Git and ensure git is on PATH.',
  darwin:'git is not installed. Run xcode-select --install or install git via Homebrew.',
  linux:'git is not installed. Install git using your distribution package manager.'
 }
 const ghHints={
  win32:'gh is not installed. Install GitHub CLI via winget install GitHub.cli.',
  darwin:'gh is not installed. Install GitHub CLI via brew install gh.',
  linux:'gh is not installed. Install GitHub CLI gh using your distribution package manager.'
 }
 const npmHints={
  win32:'npm is not installed. Install Node.js via winget install OpenJS.NodeJS.LTS.',
  darwin:'npm is not installed. Install Node.js via brew install node or nodejs.org.',
  linux:'npm is not installed. Install nodejs and npm using your distribution package manager.'
 }
 const goHints={
  win32:'go is not installed. Install Go via winget install GoLang.Go.',
  darwin:'go is not installed. Install Go via brew install go.',
  linux:'go is not installed. Install go using your distribution package manager or go.dev.'
 }
 const containerHints={
  win32:'No container CLI found. Install Docker Desktop or Podman and ensure it is on PATH.',
  darwin:'No container CLI found. Install Docker Desktop, Colima, or Podman.',
  linux:'No container CLI found. Install docker or podman using your distribution package manager.'
 }
 const composeHints={
  win32:'No compose CLI found. Install Docker Compose plugin or podman-compose.',
  darwin:'No compose CLI found. Install Docker Desktop or podman-compose.',
  linux:'No compose CLI found. Install docker compose plugin, docker-compose, or podman-compose.'
 }
 const psqlHints={
  win32:'psql is not installed. Install PostgreSQL client tools and add psql to PATH.',
  darwin:'psql is not installed. Install PostgreSQL client via brew install libpq.',
  linux:'psql is not installed. Install postgresql-client using your distribution package manager.'
 }
 const mysqlHints={
  win32:'No MySQL or MariaDB client found. Install MySQL or MariaDB client tools and add them to PATH.',
  darwin:'No MySQL or MariaDB client found. Install via brew install mysql-client or mariadb.',
  linux:'No MySQL or MariaDB client found. Install mariadb-client or mysql-client using your distribution package manager.'
 }

 return {
  git_status:req('git','git status --short --branch',gitHints),
  git_diff:req('git','git --no-pager diff --no-ext-diff --stat',gitHints),
  git_log:req('git','git --no-pager log -20 --oneline',gitHints),
  github_issues:req('gh','gh issue list --limit 30',ghHints),
  github_pulls:req('gh','gh pr list --limit 30',ghHints),
  npm_packages:req('npm','npm ls --depth=0',npmHints),
  npm_install:req('npm','npm ci',npmHints),
  npm_build:req('npm','npm run build',npmHints),
  npm_test:req('npm','npm test',npmHints),
  npm_lint:req('npm','npm run lint',npmHints),
  go_test:req('go','go test ./...',goHints),
  go_vet:req('go','go vet ./...',goHints),
  docker_containers:pick(platform,hint(platform,containerHints),[
   [has('docker'),'docker ps --all'],
   [has('podman'),'podman ps --all']
  ]),
  docker_images:pick(platform,hint(platform,containerHints),[
   [has('docker'),'docker images'],
   [has('podman'),'podman images']
  ]),
  compose_logs:pick(platform,hint(platform,composeHints),[
   [has('docker'),'docker compose logs --tail 100'],
   [has('docker-compose'),'docker-compose logs --tail 100'],
   [has('podman-compose'),'podman-compose logs --tail 100'],
   [has('podman'),'podman compose logs --tail 100']
  ]),
  postgres_databases:req('psql','psql -X -w -l',psqlHints),
  mysql_databases:pick(platform,hint(platform,mysqlHints),[
   [has('mysql'),'mysql --batch -e "SHOW DATABASES"'],
   [has('mariadb'),'mariadb --batch -e "SHOW DATABASES"']
  ]),
  processes:win?pick(platform,'Process listing unavailable. Ensure tasklist or powershell is on PATH.',[
   [has('tasklist')||has('tasklist.exe'),'tasklist'],
   [has('powershell'),'powershell -NoProfile -Command "Get-Process | Select-Object Id,ProcessName,CPU,WS | Format-Table -AutoSize"']
  ]):mac?pick(platform,'Process listing unavailable. Ensure ps is available on PATH.',[
   [has('ps'),'ps -eo pid,ppid,pcpu,pmem,comm']
  ]):pick(platform,'Process listing unavailable. Install procps or busybox ps.',[
   [has('ps'),'ps -eo pid,ppid,pcpu,pmem,comm 2>/dev/null || ps -o pid,ppid,comm']
  ]),
  services:win?pick(platform,'Service listing unavailable. Ensure sc.exe or powershell is on PATH.',[
   [has('sc.exe')||has('sc'),'sc.exe query'],
   [has('powershell'),'powershell -NoProfile -Command "Get-Service | Select-Object Status,Name,DisplayName | Format-Table -AutoSize"']
  ]):mac?pick(platform,'Service listing unavailable. Ensure launchctl is available on PATH.',[
   [has('launchctl'),'launchctl list']
  ]):pick(platform,'No supported Linux service manager detected. Expected active systemd, OpenRC, runit, s6, or SysVinit.',[
   [systemd&&has('systemctl'),'systemctl list-units --type=service --no-pager'],
   [has('rc-status'),'rc-status --all'],
   [has('rc-service'),'rc-service --list'],
   [has('sv')&&exists('/var/service'),'sv status /var/service/* 2>/dev/null || ls -1 /var/service'],
   [has('s6-rc'),'s6-rc -a list'],
   [has('service'),'service --status-all'],
   [exists('/etc/init.d')&&has('ls'),'ls -1 /etc/init.d']
  ]),
  listening_ports:win?pick(platform,'Listening ports unavailable. Ensure netstat or powershell is on PATH.',[
   [has('netstat')||has('netstat.exe'),'netstat -ano'],
   [has('powershell'),'powershell -NoProfile -Command "Get-NetTCPConnection -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess | Format-Table -AutoSize"']
  ]):mac?pick(platform,'Listening ports unavailable. Ensure lsof or netstat is available on PATH.',[
   [has('lsof'),'lsof -nP -iTCP -sTCP:LISTEN'],
   [has('netstat'),'netstat -anv -p tcp']
  ]):pick(platform,'Listening ports unavailable. Install iproute2 for ss, net-tools for netstat, or lsof.',[
   [has('ss'),'ss -lntu'],
   [has('netstat'),'netstat -lntu'],
   [has('lsof'),'lsof -nP -iTCP -sTCP:LISTEN'],
   [exists('/proc/net/tcp')&&has('cat'),'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || cat /proc/net/tcp']
  ]),
  network_interfaces:win?pick(platform,'Network interface listing unavailable. Ensure ipconfig or powershell is on PATH.',[
   [has('ipconfig')||has('ipconfig.exe'),'ipconfig'],
   [has('powershell'),'powershell -NoProfile -Command "Get-NetIPAddress | Select-Object InterfaceAlias,AddressFamily,IPAddress | Format-Table -AutoSize"']
  ]):mac?pick(platform,'Network interface listing unavailable. Ensure ifconfig or networksetup is available on PATH.',[
   [has('ifconfig'),'ifconfig'],
   [has('networksetup'),'networksetup -listallhardwareports']
  ]):pick(platform,'Network interface listing unavailable. Install iproute2 for ip or net-tools for ifconfig.',[
   [has('ip'),'ip -brief address 2>/dev/null || ip addr'],
   [has('ifconfig'),'ifconfig -a'],
   [exists('/sys/class/net')&&has('ls'),'ls -1 /sys/class/net']
  ]),
  installed_apps:win?pick(platform,'Installed apps listing unavailable. Install App Installer for winget or ensure powershell is on PATH.',[
   [has('winget'),'winget list'],
   [has('choco'),'choco list'],
   [has('scoop'),'scoop list'],
   [has('powershell'),'powershell -NoProfile -Command "Get-ItemProperty HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*,HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* -ErrorAction SilentlyContinue | Where-Object DisplayName | Select-Object DisplayName,DisplayVersion | Sort-Object DisplayName | Format-Table -AutoSize"']
  ]):mac?pick(platform,'Installed apps listing unavailable. Ensure /Applications, brew, or system_profiler is available.',[
   [exists('/Applications')&&has('ls'),'ls /Applications'],
   [has('brew'),'brew list'],
   [has('system_profiler'),'system_profiler SPApplicationsDataType -detailLevel mini']
  ]):pick(platform,'No supported Linux package manager found. Expected dpkg-query, rpm, pacman, apk, nix, xbps-query, flatpak, or snap.',[
   [exists('/run/current-system')&&has('nix-store'),'nix-store --query --requisites /run/current-system'],
   [has('dpkg-query'),'dpkg-query -W'],
   [has('rpm'),'rpm -qa'],
   [has('pacman'),'pacman -Q'],
   [has('apk'),'apk info -v'],
   [has('nix-env'),'nix-env -q'],
   [has('nix'),'nix profile list'],
   [has('xbps-query'),'xbps-query -l'],
   [has('flatpak'),'flatpak list --app'],
   [has('snap'),'snap list']
  ]),
  hardware:win?pick(platform,'Hardware info unavailable. Ensure systeminfo or powershell is on PATH.',[
   [has('systeminfo')||has('systeminfo.exe'),'systeminfo'],
   [has('powershell'),'powershell -NoProfile -Command "Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer,Model,NumberOfLogicalProcessors,TotalPhysicalMemory | Format-List"']
  ]):mac?pick(platform,'Hardware info unavailable. Ensure system_profiler or sysctl is available on PATH.',[
   [has('system_profiler'),'system_profiler SPHardwareDataType'],
   [has('sysctl'),'sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize']
  ]):pick(platform,'Hardware info unavailable. Install util-linux for lscpu or ensure /proc/cpuinfo is readable.',[
   [has('lscpu'),'lscpu'],
   [exists('/proc/cpuinfo')&&exists('/proc/meminfo')&&has('grep')&&has('head')&&has('uname'),'uname -m -r && grep -E "^(model name|Hardware|processor)" /proc/cpuinfo | head -n 16 && head -n 3 /proc/meminfo'],
   [exists('/proc/cpuinfo')&&has('head'),'head -n 20 /proc/cpuinfo'],
   [has('uname'),'uname -a']
  ]),
  gpu_usage:has('nvidia-smi')?'nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv':win?pick(platform,'GPU telemetry unavailable. Install NVIDIA drivers for nvidia-smi, AMD SMI, or ensure powershell is on PATH.',[
   [has('amd-smi'),'amd-smi metric'],
   [has('powershell'),'powershell -NoProfile -Command "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion,Status | Format-Table -AutoSize"']
  ]):mac?pick(platform,'GPU info unavailable. Ensure system_profiler is available on PATH.',[
   [has('system_profiler'),'system_profiler SPDisplaysDataType']
  ]):pick(platform,'GPU telemetry unavailable. Install nvidia-smi, amd-smi, rocm-smi, or pciutils for lspci.',[
   [has('amd-smi'),'amd-smi metric'],
   [has('rocm-smi'),'rocm-smi --showuse --showmemuse'],
   [has('lspci')&&has('grep'),'lspci -nn | grep -iE "vga|3d|display" || printf \'%s\\n\' \'No PCI GPU detected.\''],
   [exists('/sys/class/drm')&&has('ls'),'ls -1 /sys/class/drm']
  ]),
  system_logs:win?pick(platform,'System logs unavailable. Ensure wevtutil or powershell is on PATH.',[
   [has('wevtutil')||has('wevtutil.exe'),'wevtutil qe System /c:50 /rd:true /f:text'],
   [has('powershell'),'powershell -NoProfile -Command "Get-WinEvent -LogName System -MaxEvents 50 | Format-Table TimeCreated,LevelDisplayName,ProviderName,Message -AutoSize"']
  ]):mac?pick(platform,'System logs unavailable. Ensure macOS log command or readable /var/log/system.log is available.',[
   [has('log'),'log show --last 1m --style compact'],
   [exists('/var/log/system.log')&&has('tail'),'tail -n 100 /var/log/system.log']
  ]):pick(platform,'System logs unavailable. No active systemd journalctl or readable /var/log/messages or /var/log/syslog found.',[
   [systemd&&has('journalctl'),'journalctl --user -n 100 --no-pager'],
   [exists('/var/log/messages')&&has('tail'),'tail -n 100 /var/log/messages'],
   [exists('/var/log/syslog')&&has('tail'),'tail -n 100 /var/log/syslog'],
   [has('dmesg')&&has('tail'),'dmesg | tail -n 100']
  ])
 }
}

const commands=buildCommands()
module.exports={commands,buildCommands,createCommandLookup}
