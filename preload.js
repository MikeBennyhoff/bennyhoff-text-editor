const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  listDir: (dirPath) => ipcRenderer.invoke('list-dir', dirPath),
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
  writeFile: (filePath, content, encoding) => ipcRenderer.invoke('write-file', filePath, content, encoding),
  saveAs: (defaultName, content, encoding) => ipcRenderer.invoke('save-as', defaultName, content, encoding),
  pathForFile: (file) => webUtils.getPathForFile(file),
  baseName: (p) => ipcRenderer.invoke('base-name', p),
  createFile: (dir, name) => ipcRenderer.invoke('create-file', dir, name),
  createFolder: (dir, name) => ipcRenderer.invoke('create-folder', dir, name),
  renamePath: (oldPath, newPath) => ipcRenderer.invoke('rename-path', oldPath, newPath),
  trashPath: (p) => ipcRenderer.invoke('trash-path', p),
  pathKind: (p) => ipcRenderer.invoke('path-kind', p),
  dirName: (p) => ipcRenderer.invoke('dir-name', p),
  joinPath: (dir, name) => ipcRenderer.invoke('join-path', dir, name),
  resizeBy: (dx, dy) => ipcRenderer.invoke('resize-by', dx, dy),
  readClipboard: () => ipcRenderer.invoke('read-clipboard'),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  searchWorkspace: (roots, query) => ipcRenderer.invoke('search-workspace', roots, query),
  loadConfig: () => ipcRenderer.invoke('load-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  getLaunchFiles: () => ipcRenderer.invoke('get-launch-files'),
  onOpenExternal: (cb) => ipcRenderer.on('open-external', (_e, files) => cb(files))
});
