const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('duet', {
  state: () => ipcRenderer.invoke('duet:state'),
  action: (name, args) => ipcRenderer.invoke('duet:action', name, args),
  onState: callback => { ipcRenderer.on('duet:state', (_event, state) => callback(state)); }
});
