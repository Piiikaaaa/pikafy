const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pikafy', {
  load: () => ipcRenderer.invoke('load'),
  save: (d) => ipcRenderer.invoke('save', d),
  version: () => ipcRenderer.invoke('version'),
  update: () => ipcRenderer.invoke('update'),
  versionInfo: () => ipcRenderer.invoke('versionInfo'),
  installUpdate: () => ipcRenderer.invoke('installUpdate'),
  checkUpdate: (manual) => ipcRenderer.invoke('checkUpdate', manual),
  ready: () => ipcRenderer.invoke('ready'),
  sidecar: (id) => ipcRenderer.invoke('sidecar', id),
  lyricsOvh: (artist, title) => ipcRenderer.invoke('lyricsOvh', artist, title),
  geniusSearch: (q) => ipcRenderer.invoke('geniusSearch', q),
  geniusPage: (url) => ipcRenderer.invoke('geniusPage', url),
  artData: (url) => ipcRenderer.invoke('artData', url),
  library: () => ipcRenderer.invoke('library'),
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  onControl: (fn) => ipcRenderer.on('control', (_e, action) => fn(action)),
});
