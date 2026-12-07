const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  // 'inset' when the page draws the title bar (macOS), so it leaves room for the window buttons.
  titleBar: process.platform === 'darwin' ? 'inset' : 'native',
  updateState: () => ipcRenderer.invoke('update:state'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateState: (listener) => {
    ipcRenderer.on('update:state', (_event, state) => listener(state));
  },
  authRedirect: () => ipcRenderer.invoke('auth:redirect'),
  onAuthCallback: (listener) => {
    ipcRenderer.on('auth:callback', (_event, url) => listener(url));
  },
  onOfficeLink: (listener) => {
    ipcRenderer.on('office:open', (_event, listingId) => listener(listingId));
  },
  onReportLink: (listener) => {
    ipcRenderer.on('report:open', (_event, url) => listener(url));
  },
  onQuitRequest: (listener) => {
    ipcRenderer.on('quit:request', (_event, count) => listener(count));
  },
  // The app's icon for the season decorating the office, or the normal one for null (src/season-icon.ts).
  setSeasonIcon: (id) => ipcRenderer.invoke('season:icon', id),
  micAccess: (ask) => ipcRenderer.invoke('mic:access', ask),
  chooseFolder: (prompt) => ipcRenderer.invoke('folder:choose', prompt),
  resolveQuit: (confirmed) => ipcRenderer.invoke('quit:resolve', confirmed),
  renderDay: (job) => ipcRenderer.invoke('day:render', job),
  saveDay: (account, name) => ipcRenderer.invoke('day:save', account, name),
  onDayProgress: (listener) => {
    ipcRenderer.on('day:progress', (_event, news) => listener(news));
  },
  // The Preview tab: a worker's app in a <webview>, or popped out into a window of the office's page showing only that.
  preview: {
    // Each worker's app keeps its cookies and storage to itself (main.ts checks the name).
    partition: (agentId) => ipcRenderer.sendSync('preview:partition', agentId),
    own: (webContentsId, agentId) => ipcRenderer.invoke('preview:own', webContentsId, agentId),
    tabs: (agentId, webContentsIds, current) => ipcRenderer.invoke('preview:tabs', agentId, webContentsIds, current),
    popOut: (agentId, urls, current, appUrl) => ipcRenderer.invoke('preview:popout', agentId, urls, current, appUrl),
    popped: () => ipcRenderer.invoke('preview:popped'),
    waiting: (agentId, waiting) => ipcRenderer.invoke('preview:waiting', agentId, waiting),
    onWaiting: (listener) => {
      ipcRenderer.on('preview:waiting', (_event, agentId, waiting) => listener(agentId, waiting));
    },
    popIn: (agentId) => ipcRenderer.invoke('preview:popin', agentId),
    command: (agentId, command) => ipcRenderer.invoke('preview:command', agentId, command),
    shot: (agentId) => ipcRenderer.invoke('preview:shot', agentId),
    save: (name, bytes) => ipcRenderer.invoke('preview:save', name, bytes),
    navigate: (agentId, action, url) => ipcRenderer.invoke('preview:navigate', agentId, action, url),
    shown: (agentId) => ipcRenderer.invoke('preview:shown', agentId),
    onEvent: (listener) => {
      ipcRenderer.on('preview:event', (_event, agentId, message) => listener(agentId, message));
    },
    onPoppedIn: (listener) => {
      ipcRenderer.on('preview:popped-in', (_event, agentId, pages) => listener(agentId, pages));
    },
  },
});
