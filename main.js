const { app, BrowserWindow, ipcMain, dialog, shell, Menu, MenuItem, clipboard } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');

let win;
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'folderpad-config.json');

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    title: 'Bennyhoff Text Editor',
    backgroundColor: '#1e1e1e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  });
  win.setMenuBarVisibility(false);

  // The window never leaves the editor: a link in a previewed file opens in your web browser instead.
  // The window asks to stay open when Auto-save is off and a file has unsaved changes.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Keep editing', 'Close without saving'],
      defaultId: 0, cancelId: 0, message: 'Some files have unsaved changes.' });
    if (choice === 1) event.preventDefault();
  });

  const openOutside = (url) => { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); };
  win.webContents.on('will-navigate', (event, url) => { event.preventDefault(); openOutside(url); });
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  win.loadFile('index.html');
  win.once('ready-to-show', () => win.show());

  try { win.webContents.session.setSpellCheckerLanguages(['en-US']); } catch (_) {}

  // Build the right-click menu, including spell-check suggestions.
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return; // tree rows use their own JS menu
    const menu = new Menu();
    const sugg = params.dictionarySuggestions || [];
    for (const s of sugg) {
      menu.append(new MenuItem({ label: s, click: () => win.webContents.replaceMisspelling(s) }));
    }
    if (sugg.length) menu.append(new MenuItem({ type: 'separator' }));
    if (params.misspelledWord) {
      menu.append(new MenuItem({
        label: 'Add to dictionary',
        click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      }));
      menu.append(new MenuItem({ type: 'separator' }));
    }
    menu.append(new MenuItem({ role: 'cut', enabled: params.editFlags.canCut }));
    menu.append(new MenuItem({ role: 'copy', enabled: params.editFlags.canCopy }));
    menu.append(new MenuItem({ role: 'paste', enabled: params.editFlags.canPaste }));
    menu.append(new MenuItem({ role: 'selectAll' }));
    menu.popup();
  });
}

// --- Open files passed on the command line (double-click / Open with) -------
// Files that arrive before the renderer has finished booting are queued and
// handed over via 'get-launch-files'; after that they are pushed live.
let rendererReady = false;
const pendingFiles = [];

function filesFromArgv(argv, cwd = process.cwd()) {
  return argv.slice(app.isPackaged ? 1 : 2)
    .filter(a => a && !a.startsWith('-'))
    .map(a => path.resolve(cwd, a))
    .filter(a => { try { return fsSync.statSync(a).isFile(); } catch { return false; } });
}

function deliverFiles(files) {
  if (!files.length) return;
  if (rendererReady && win && !win.isDestroyed()) win.webContents.send('open-external', files);
  else pendingFiles.push(...files);
}

ipcMain.handle('get-launch-files', () => {
  rendererReady = true;
  return pendingFiles.splice(0);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, workingDirectory) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    deliverFiles(filesFromArgv(argv, workingDirectory));
  });
  pendingFiles.push(...filesFromArgv(process.argv));
  app.whenReady().then(createWindow);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// --- Folder / file bridge -------------------------------------------------

// Since Electron 43 a dialog with no folder opens in Downloads, so remember the last folder used here.
let lastDialogDir = '';

ipcMain.handle('pick-folder', async () => {
  const res = await dialog.showOpenDialog(win, { defaultPath: lastDialogDir || undefined, properties: ['openDirectory'] });
  if (res.canceled || !res.filePaths.length) return null;
  lastDialogDir = path.dirname(res.filePaths[0]);
  return res.filePaths[0];
});

ipcMain.handle('list-dir', async (_e, dirPath) => {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  return entries
    .filter(d => !d.name.startsWith('.'))
    .map(d => ({ name: d.name, path: path.join(dirPath, d.name), isDir: d.isDirectory() }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
});

// A file is saved back the way it was read. Anything that is not UTF-8 or UTF-16 LE is refused rather than damaged.
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString('utf16le', 2), encoding: 'utf16le' };
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? buf.subarray(3) : buf);
    return { text, encoding: bom ? 'utf8bom' : 'utf8' };
  } catch {
    throw new Error('This file is not UTF-8 or UTF-16 text, so it was not opened (saving it would damage it).');
  }
}
function encodeText(text, encoding) {
  if (encoding === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (encoding === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  return Buffer.from(text, 'utf8');
}

ipcMain.handle('read-file', async (_e, filePath) => decodeText(await fs.readFile(filePath)));

ipcMain.handle('write-file', async (_e, filePath, content, encoding) => {
  await fs.writeFile(filePath, encodeText(content, encoding));
  return true;
});

ipcMain.handle('save-as', async (_e, defaultName, content, encoding) => {
  const res = await dialog.showSaveDialog(win, {
    defaultPath: path.join(lastDialogDir, defaultName || 'untitled.txt'),
    filters: [
      { name: 'Text', extensions: ['txt'] },
      { name: 'Markdown', extensions: ['md'] },
      { name: 'SQL', extensions: ['sql'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (res.canceled || !res.filePath) return null;
  lastDialogDir = path.dirname(res.filePath);
  await fs.writeFile(res.filePath, encodeText(content, encoding));
  return res.filePath;
});

ipcMain.handle('base-name', (_e, p) => path.basename(p));

// Create an empty file inside dir; fails if it already exists.
ipcMain.handle('create-file', async (_e, dir, name) => {
  const full = path.join(dir, name);
  try {
    await fs.writeFile(full, '', { flag: 'wx' }); // wx = fail if exists
    return { path: full };
  } catch (e) {
    if (e.code === 'EEXIST') return { error: 'A file named "' + name + '" already exists here.' };
    return { error: e.message };
  }
});

// Create a new subfolder inside dir; fails if it already exists.
ipcMain.handle('create-folder', async (_e, dir, name) => {
  const full = path.join(dir, name);
  try {
    await fs.mkdir(full);
    return { path: full };
  } catch (e) {
    if (e.code === 'EEXIST') return { error: 'A folder named "' + name + '" already exists here.' };
    return { error: e.message };
  }
});

// Rename (or move) a path to a new full path; fails if destination exists.
ipcMain.handle('rename-path', async (_e, oldPath, newPath) => {
  try {
    if (oldPath.toLowerCase() !== newPath.toLowerCase()) {   // changing only the letter case is the same file
      try { await fs.access(newPath); return { error: 'A file named "' + path.basename(newPath) + '" already exists.' }; }
      catch { /* good: does not exist */ }
    }
    await fs.rename(oldPath, newPath);
    return { path: newPath };
  } catch (e) { return { error: e.message }; }
});

// Send a file/folder to the OS recycle bin (reversible).
ipcMain.handle('trash-path', async (_e, p) => {
  try { await shell.trashItem(p); return { ok: true }; }
  catch (e) { return { error: e.message }; }
});

// Report whether a path is a directory, a file, or missing.
ipcMain.handle('path-kind', async (_e, p) => {
  try { const st = await fs.stat(p); return st.isDirectory() ? 'dir' : 'file'; }
  catch { return 'missing'; }
});

ipcMain.handle('resize-by', (_e, dx, dy) => {
  if (!win) return;
  const [w, h] = win.getSize();
  win.setSize(Math.max(500, Math.round(w + dx)), Math.max(360, Math.round(h + dy)));
});

ipcMain.handle('dir-name', (_e, p) => path.dirname(p));
ipcMain.handle('join-path', (_e, dir, name) => path.join(dir, name));

ipcMain.handle('read-clipboard', () => clipboard.readText());
ipcMain.handle('copy-text', async (_e, text) => {
  await clipboard.writeText(text == null ? '' : String(text));
  return true;
});

// --- Search across all notes ----------------------------------------------

const SEARCH_EXT = new Set(['txt', 'sql', 'md', 'markdown', 'csv']);
const SEARCH_MAX_FILES = 5000;
const SEARCH_MAX_RESULTS = 500;
const SEARCH_MAX_PER_FILE = 30;

async function collectSearchableFiles(dir, out) {
  if (out.length >= SEARCH_MAX_FILES) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch { return; }
  for (const d of entries) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) await collectSearchableFiles(full, out);
    else if (SEARCH_EXT.has((d.name.split('.').pop() || '').toLowerCase())) out.push(full);
    if (out.length >= SEARCH_MAX_FILES) return;
  }
}

// Search every file (of the shown types) under the given project roots for a
// plain-text query. Returns { path, line, text } hits, capped so a huge
// workspace or a very common term can't stall the UI.
ipcMain.handle('search-workspace', async (_e, roots, query) => {
  const q = (query || '').trim().toLowerCase();
  if (!q) return [];
  const files = [];
  for (const root of roots) await collectSearchableFiles(root, files);

  const results = [];
  let truncated = files.length >= SEARCH_MAX_FILES;
  for (const file of files) {
    if (results.length >= SEARCH_MAX_RESULTS) { truncated = true; break; }
    let text;
    try { text = decodeText(await fs.readFile(file)).text; }
    catch { continue; }
    if (!text.toLowerCase().includes(q)) continue;
    const lines = text.split(/\r\n|\n/);
    let inFile = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].toLowerCase().includes(q)) continue;
      results.push({ path: file, line: i, text: lines[i].slice(0, 300) });
      inFile++;
      if (inFile >= SEARCH_MAX_PER_FILE || results.length >= SEARCH_MAX_RESULTS) {
        if (inFile >= SEARCH_MAX_PER_FILE) truncated = true;
        break;
      }
    }
  }
  return { results, truncated };
});

// --- Config persistence ---------------------------------------------------

ipcMain.handle('load-config', async () => {
  try {
    return JSON.parse(await fs.readFile(CONFIG_PATH(), 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('save-config', async (_e, cfg) => {
  await fs.writeFile(CONFIG_PATH(), JSON.stringify(cfg, null, 2), 'utf8');
  return true;
});
