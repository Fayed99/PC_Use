const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('api',{invoke:(cmd,p)=>ipcRenderer.invoke('desktop',cmd,p),onChange:fn=>ipcRenderer.on('changed',()=>fn()),onApprovals:fn=>ipcRenderer.on('approvals',()=>fn())})
