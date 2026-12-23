const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  onStats: (cb) => ipcRenderer.on('stats', (_e, d) => cb(d)),
  onChar: (cb) => ipcRenderer.on('char', (_e, id) => cb(id)),
  onVisibility: (cb) => ipcRenderer.on('visibility', (_e, v) => cb(!!v)),
  stats: () => ipcRenderer.invoke('pet:stats'),
  char: () => ipcRenderer.invoke('pet:char'),
  setIgnore: (flag) => ipcRenderer.send('pet:set-ignore', !!flag),
  setBalance: (v) => ipcRenderer.send('pet:set-balance', Number(v)),
  onBalance: (cb) => ipcRenderer.on('balance', (_e, v) => cb(v)),
  setNick: (v) => ipcRenderer.send('pet:set-nick', String(v)),
  setLobbyCode: (v) => ipcRenderer.send('pet:set-lobby-code', String(v)),
  onLobbyPrefill: (cb) => ipcRenderer.on('lobby-prefill', (_e, v) => cb(String(v || ''))),
  sendLobbyChat: (kind, data) => ipcRenderer.send('pet:lobby-chat', { kind, data }),
  closeLobbyInput: () => ipcRenderer.send('pet:close-lobby-input'),
  onLobbyChat: (cb) => ipcRenderer.on('lobby-chat', (_e, m) => cb(m)),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  log: (msg) => ipcRenderer.send('pet:log', String(msg)),
});
