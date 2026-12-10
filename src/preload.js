const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pikafy', {
  load: () => ipcRenderer.invoke('load'),
  save: (d) => ipcRenderer.invoke('save', d),
  version: () => ipcRenderer.invoke('version'),
  update: () => ipcRenderer.invoke('update'),
  checkUpdate: (manual) => ipcRenderer.invoke('checkUpdate', manual),
  ready: () => ipcRenderer.invoke('ready'),
  library: () => ipcRenderer.invoke('library'),
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  onControl: (fn) => ipcRenderer.on('control', (_e, action) => fn(action)),
});
