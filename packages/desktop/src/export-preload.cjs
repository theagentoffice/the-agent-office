// The timelapse's hidden export window (timelapse.ts): the page encodes, this side captures and saves.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('timelapse', {
  capture: () => ipcRenderer.invoke('timelapse:capture'),
  words: () => ipcRenderer.invoke('timelapse:words'),
  progress: (k) => ipcRenderer.send('timelapse:progress', k),
  finish: (mp4) => ipcRenderer.invoke('timelapse:finish', mp4),
  fail: (message) => ipcRenderer.send('timelapse:fail', message),
});
