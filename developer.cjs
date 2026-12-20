// Fixed invocations are shown verbatim in Approvals. Project scripts may run arbitrary code.
const windows=process.platform==='win32',mac=process.platform==='darwin'
const commands={
 git_status:'git status --short --branch',
 git_diff:'git --no-pager diff --no-ext-diff --stat',
 git_log:'git --no-pager log -20 --oneline',
 github_issues:'gh issue list --limit 30',
 github_pulls:'gh pr list --limit 30',
 npm_packages:'npm ls --depth=0',npm_install:'npm ci',npm_build:'npm run build',npm_test:'npm test',npm_lint:'npm run lint',
 go_test:'go test ./...',go_vet:'go vet ./...',
 docker_containers:'docker ps --all',docker_images:'docker images',compose_logs:'docker compose logs --tail 100',
 postgres_databases:'psql -X -w -l',mysql_databases:'mysql --batch -e "SHOW DATABASES"',
 processes:windows?'tasklist':'ps -eo pid,ppid,pcpu,pmem,comm',
 services:windows?'sc.exe query':mac?'launchctl list':'systemctl list-units --type=service --no-pager',
 listening_ports:windows?'netstat -ano':mac?'lsof -nP -iTCP -sTCP:LISTEN':'ss -lntu',
 network_interfaces:windows?'ipconfig':mac?'ifconfig':'ip -brief address',
 installed_apps:windows?'winget list':mac?'ls /Applications':'if command -v dpkg-query; then dpkg-query -W; elif command -v rpm; then rpm -qa; else pacman -Q; fi',
 hardware:windows?'systeminfo':mac?'system_profiler SPHardwareDataType':'lscpu',
 gpu_usage:'nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv',
 system_logs:windows?'wevtutil qe System /c:50 /rd:true /f:text':mac?'log show --last 1m --style compact':'journalctl --user -n 100 --no-pager'
}
module.exports={commands}
