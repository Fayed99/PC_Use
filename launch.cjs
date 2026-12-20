const {execFileSync}=require('node:child_process')
require('./build.cjs')
let electron=process.env.ELECTRON_PATH
if(!electron)try{electron=require('electron')}catch{electron=process.platform==='linux'&&require('node:fs').existsSync('/usr/bin/electron43')?'electron43':'electron'}
execFileSync(electron,['.'],{stdio:'inherit'})
