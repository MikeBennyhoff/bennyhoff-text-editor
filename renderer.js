/* Bennyhoff Text Editor - window logic */
const $ = (s) => document.querySelector(s);

function showError(msg) {
  const b = document.getElementById('errbar');
  if (b) { b.style.display = 'block'; b.textContent = '⚠ ' + msg; }
  console.error(msg);
}
window.addEventListener('error', (e) => showError(e.message));
window.addEventListener('unhandledrejection', (e) => showError((e.reason && e.reason.message) || String(e.reason)));

// Small shared helpers
const msg = (e) => (e && e.message) ? e.message : String(e);
const isUnder = (p, base) => p === base || p.startsWith(base + '\\') || p.startsWith(base + '/');
// After a file/folder at oldBase moves to newBase, fix any open tabs beneath it.
function rewriteTabPaths(oldBase, newBase) {
  state.tabs.forEach(t => {
    if (isUnder(t.path, oldBase)) {
      t.path = newBase + t.path.slice(oldBase.length);
      t.name = t.path.split(/[\\/]/).pop();
    }
  });
}

const lastToggle = { path: null, at: 0 }; // debounce for folder expand/collapse clicks

const state = {
  projects: [],          // array of root folder paths
  expanded: new Set(),   // dir paths currently expanded
  tabs: [],              // { path, name, mode, isMd, dirty, doc, view }
  active: -1,
  drafts: {},            // untitled tab id -> { name, content } (crash recovery)
  prefs: {
    codeFont: 'Cascadia Code', codeSize: 13,
    proseFont: 'Segoe UI', proseSize: 13,
    zoom: 1,
    autosave: true,
    wrap: true,
    lineNumbers: false,
    theme: 'dark',
    sidebarWidth: 240
  },
  session: { openFiles: [], active: null }  // saved-file tabs to reopen next launch
};

const FONTS = ['Cascadia Code', 'Consolas', 'Courier New', 'Segoe UI', 'Arial', 'Georgia', 'Times New Roman', 'Verdana'];
const SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24];

// ---- File text ---------------------------------------------------------------
// The editor works with \n; each tab remembers its file's line ending and encoding so saving keeps them.
const unix = (text) => text.replace(/\r\n?/g, '\n');
const fileFormat = (file) => ({ eol: file.text.includes('\r\n') ? '\r\n' : '\n', encoding: file.encoding });
const diskText = (t) => t.doc.getValue().replace(/\n/g, t.eol || '\n');
let reloading = false;   // set while Refresh puts disk content into a tab: that is not an edit

// ---- CodeMirror setup ------------------------------------------------------
const cm = CodeMirror.fromTextArea($('#cm-area'), {
  lineNumbers: false,
  theme: 'material-darker',
  inputStyle: 'contenteditable',
  spellcheck: true,
  autoCloseBrackets: true,
  matchBrackets: true,
  lineWrapping: true,
  mode: 'text/plain',
  // Enter on a "- item" line starts the next line with "- " too (and un-
  // indents an empty bullet line instead of endlessly repeating it). Falls
  // back to a plain newline outside Markdown, so this is safe to bind
  // globally rather than gating it on the active tab's mode.
  extraKeys: { Enter: 'newlineAndIndentContinueMarkdownList' }
});
cm.setSize('100%', '100%');

cm.on('change', () => {
  if (state.active < 0 || reloading) return;
  const t = state.tabs[state.active];
  if (!t.dirty) { t.dirty = true; renderTabs(); }
  scheduleAutosave(t);
});
// Files dropped on the editor are opened as tabs (see setupDragDrop), not pasted into the current file.
cm.on('drop', (_cm, e) => { if (e.dataTransfer && e.dataTransfer.files.length) e.preventDefault(); });
cm.on('cursorActivity', () => {
  const t = state.tabs[state.active];
  if (t) t.cursor = cm.getCursor();
  updateStatus();
});
cm.on('scroll', () => {
  const t = state.tabs[state.active];
  if (t) { const s = cm.getScrollInfo(); t.scroll = { left: s.left, top: s.top }; }
});

// ---- Languages -------------------------------------------------------------
// Single source of truth: look up by file extension OR by MIME.
const LANGS = [
  { mime: 'text/x-mssql',           label: 'T-SQL',      spell: false, md: false, ext: ['sql'] },
  { mime: 'text/x-markdown',        label: 'Markdown',   spell: true,  md: true,  ext: ['md', 'markdown'] },
  { mime: 'application/json',       label: 'JSON',       spell: false, md: false, ext: ['json'] },
  { mime: 'application/x-powershell', label: 'PowerShell', spell: false, md: false, ext: ['ps1', 'psm1'] },
  { mime: 'text/javascript',        label: 'JavaScript', spell: false, md: false, ext: ['js'] },
  { mime: 'text/html',              label: 'XML/HTML',   spell: false, md: false, ext: ['xml', 'html'] },
  { mime: 'text/csv',               label: 'CSV',        spell: false, md: false, csv: true, ext: ['csv'] }
];
const TEXT_LANG = { mime: 'text/plain', label: 'Text', spell: true, md: false, ext: [] };

// Only these file types show in the tree (folders always show).
const SHOWN_EXT = new Set(['txt', 'sql', 'md', 'markdown', 'csv']);
function isShownFile(name) {
  return SHOWN_EXT.has((name.split('.').pop() || '').toLowerCase());
}

function modeFor(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return LANGS.find(l => l.ext.includes(ext)) || TEXT_LANG;
}
function metaForMime(mime) {
  return LANGS.find(l => l.mime === mime) || TEXT_LANG;
}

// Markdown gets highlightFormatting so **bold** actually renders bold while
// editing (see .cm-strong/.cm-formatting-strong in styles.css), not just in
// Preview. Every other mode is unaffected -- passed through as the plain
// mime string CodeMirror already expects.
function modeOption(mime) {
  return mime === 'text/x-markdown' ? { name: mime, highlightFormatting: true } : mime;
}

// Convert the active tab to a chosen language (e.g. paste T-SQL into a text tab,
// then pick "T-SQL" to highlight it).
function setLanguage(mime) {
  const t = state.tabs[state.active];
  if (!t) return;
  const m = metaForMime(mime);
  t.mime = mime; t.label = m.label; t.spell = m.spell; t.isMd = m.md; t.isCsv = !!m.csv;
  if (!(t.isMd || t.isCsv) && t.view === 'preview') t.view = 'edit';
  cm.setOption('mode', modeOption(mime));
  cm.setOption('spellcheck', t.spell);
  const inp = cm.getInputField(); if (inp) inp.spellcheck = t.spell;
  $('#view-toggle').style.display = (t.isMd || t.isCsv) ? 'flex' : 'none';
  $('#md-bold-btn').style.display = $('#md-bullet-btn').style.display = t.isMd ? 'inline-block' : 'none';
  $('#sql-fmt-btn').style.display = $('#sql-copy-btn').style.display = t.mime === 'text/x-mssql' ? 'inline-block' : 'none';
  setView(t.view || 'edit');
  applyFont();
  updateStatus();
  if (t.dirty || t.unsaved) scheduleAutosave(t);
  cm.focus();
}

// ---- Tree ------------------------------------------------------------------
async function addProjectFolder() {
  try {
    if (!window.api || !window.api.pickFolder) {
      showError('Bridge not loaded: window.api is missing (preload failed).');
      return;
    }
    const p = await window.api.pickFolder();
    if (!p) return;
    if (!state.projects.includes(p)) {
      state.projects.push(p);
      state.expanded.add(p);
      await persist();
      renderTree();
    }
  } catch (e) {
    showError('Add folder failed: ' + msg(e));
  }
}

async function refreshWorkspace() {
  try {
    await renderTree();
    const changed = await reloadOpenFilesFromDisk();
    flashStatus(changed ? `Refreshed (${changed} file${changed > 1 ? 's' : ''} updated)` : 'Refreshed');
  } catch (e) { showError('Refresh failed: ' + msg(e)); }
}

// Reload every open tab's content from disk (e.g. files changed outside the app).
// Skipped per-tab for unsaved-new tabs or tabs with pending edits, so refresh never
// clobbers work in progress. Returns how many tabs picked up a disk change.
async function reloadOpenFilesFromDisk() {
  let changed = 0;
  for (const t of state.tabs) {
    if (t.unsaved || t.dirty) continue;
    let file;
    try { file = await window.api.readFile(t.path); }
    catch (_) { continue; } // file may have been moved/deleted since it was opened
    Object.assign(t, fileFormat(file));
    const content = unix(file.text);
    if (content === t.doc.getValue() || t.dirty) continue;
    changed++;
    if (t === state.tabs[state.active]) {
      const cur = cm.getCursor();
      const scroll = cm.getScrollInfo();
      reloading = true;
      try { t.doc.setValue(content); } finally { reloading = false; }
      cm.setCursor(cur);
      cm.scrollTo(scroll.left, scroll.top);
      if ((t.isMd || t.isCsv) && t.view === 'preview') setView('preview');
    } else {
      t.doc.setValue(content);
    }
  }
  return changed;
}

function copyPath(p) {
  window.api.copyText(p);
  flashStatus('Path copied');
}

function generatePassword(len = 12) {
  const sets = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ',
    'abcdefghijkmnopqrstuvwxyz',
    '23456789',
    '!@#$%^&*-_=+?',
  ];
  const all = sets.join('');
  const rnd = (n) => {
    // rejection sampling so there is no modulo bias
    const lim = Math.floor(0x100000000 / n) * n;
    const b = new Uint32Array(1);
    do { crypto.getRandomValues(b); } while (b[0] >= lim);
    return b[0] % n;
  };
  const chars = sets.map(s => s[rnd(s.length)]); // one of each class guaranteed
  while (chars.length < len) chars.push(all[rnd(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { // Fisher-Yates shuffle
    const j = rnd(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function copyNewPassword(insert = false) {
  const pw = generatePassword(12);
  window.api.copyText(pw);
  if (insert === true) cm.replaceSelection(pw, 'end');
  flashStatus('Password copied: ' + pw, 6000);
}

function removeProject(p) {
  state.projects = state.projects.filter(x => x !== p);
  state.expanded.delete(p);
  persist();
  renderTree();
}

// Overlapping renderTree() calls (e.g. a second click landing while the first
// click's render is still awaiting IPC for a folder listing) used to race and
// write to #tree concurrently, which could leave a click's expand/collapse
// looking like it "didn't take" or silently reverted. Chain calls so each one
// fully finishes before the next starts, in the order they were requested.
let _renderChain = Promise.resolve();
function renderTree() {
  _renderChain = _renderChain.then(() => _renderTreeImpl()).catch((e) => showError('Render failed: ' + msg(e)));
  return _renderChain;
}

async function _renderTreeImpl() {
  const tree = $('#tree');
  // Build off-screen, then swap in and restore the scroll position, so a
  // click on a folder updates in place instead of jumping the list to the top.
  const savedTop = tree.scrollTop;
  const buf = document.createElement('div');
  if (!state.projects.length) {
    const hint = document.createElement('div');
    hint.style.cssText = 'padding:14px;color:var(--text-mute);font-size:12px;line-height:1.6';
    hint.textContent = 'No projects yet. Click “+ Add” to add a project folder.';
    buf.appendChild(hint);
  }
  for (const root of state.projects) {
    const name = await window.api.baseName(root);
    await renderNode(buf, { name, path: root, isDir: true }, 0, true);
  }
  tree.replaceChildren(...buf.childNodes);
  tree.scrollTop = savedTop;
  $('#status-left').textContent =
    state.projects.length ? `${state.projects.length} project${state.projects.length > 1 ? 's' : ''}` : 'No workspace';
}

async function renderNode(container, entry, depth, isRoot) {
  const row = document.createElement('div');
  row.className = 'node' + (isRoot ? ' root' : '');
  row.style.paddingLeft = (6 + depth * 12) + 'px';
  const isOpen = state.expanded.has(entry.path);

  const tw = document.createElement('span');
  tw.className = 'tw';
  tw.textContent = entry.isDir ? (isOpen ? '▾' : '▸') : '';
  row.appendChild(tw);

  const ic = document.createElement('span');
  ic.className = 'ic';
  ic.textContent = entry.isDir ? '📁' : '📄';
  row.appendChild(ic);

  const nm = document.createElement('span');
  nm.className = 'name';
  nm.textContent = entry.name;
  row.appendChild(nm);

  if (isRoot) {
    const rm = document.createElement('span');
    rm.className = 'rm';
    rm.textContent = '✕';
    rm.title = 'Remove from workspace';
    rm.onclick = (e) => { e.stopPropagation(); removeProject(entry.path); };
    row.appendChild(rm);
  }

  if (entry.path === (state.tabs[state.active] && state.tabs[state.active].path)) row.classList.add('active');

  row.onclick = async () => {
    if (entry.isDir) {
      // Guard against a phantom double-fire (flaky mouse, or a stray second
      // click landing during the re-render) instantly re-toggling the same
      // folder back closed — that's the "blinks and does nothing" symptom.
      const now = Date.now();
      if (lastToggle.path === entry.path && now - lastToggle.at < 250) return;
      lastToggle.path = entry.path; lastToggle.at = now;
      if (state.expanded.has(entry.path)) state.expanded.delete(entry.path);
      else state.expanded.add(entry.path);
      persist();
      renderTree();
    } else {
      openFile(entry.path, entry.name);
    }
  };
  row.oncontextmenu = (e) => {
    e.preventDefault(); e.stopPropagation();
    let items;
    if (entry.isDir) {
      items = [
        { label: 'New Folder', action: () => createFolderHere(entry.path) },
        { sep: true },
        { label: 'New Text file here', action: () => createFileHere(entry.path, 'txt') },
        { label: 'New SQL file here', action: () => createFileHere(entry.path, 'sql') },
        { label: 'New Markdown file here', action: () => createFileHere(entry.path, 'md') },
        { sep: true },
        { label: 'Copy Path', action: () => copyPath(entry.path) },
        { label: 'Refresh', action: refreshWorkspace }
      ];
      if (isRoot) {
        items.push({ sep: true });
        items.push({ label: 'Remove from workspace', action: () => removeProject(entry.path) });
      } else {
        items.push({ sep: true });
        items.push({ label: 'Move to folder…', action: () => moveEntry(entry) });
        items.push({ label: 'Rename…', action: () => renameEntry(entry) });
        items.push({ label: 'Delete folder', action: () => deleteEntry(entry) });
      }
    } else {
      items = [
        { label: 'Open', action: () => openFile(entry.path, entry.name) },
        { sep: true },
        { label: 'Copy Path', action: () => copyPath(entry.path) },
        { label: 'Move to folder…', action: () => moveEntry(entry) },
        { label: 'Rename…', action: () => renameEntry(entry) },
        { label: 'Delete', action: () => deleteEntry(entry) }
      ];
    }
    showContextMenu(e.clientX, e.clientY, items);
  };

  if (entry.isDir) makeFolderDropTarget(row, entry.path);
  else makeDraggableFile(row, entry);

  container.appendChild(row);

  if (entry.isDir && isOpen) {
    const kids = document.createElement('div');
    kids.className = 'children';
    container.appendChild(kids);
    try {
      const entries = await window.api.listDir(entry.path);
      for (const child of entries) {
        if (!child.isDir && !isShownFile(child.name)) continue;
        await renderNode(kids, child, depth + 1, false);
      }
    } catch (e) {
      const err = document.createElement('div');
      err.style.cssText = 'padding-left:' + (18 + depth * 12) + 'px;color:#c66;font-size:12px';
      err.textContent = '⚠ ' + e.message;
      kids.appendChild(err);
    }
  }
}

// In-app text prompt (Electron blocks window.prompt). Resolves to string or null.
function askText(title, def) {
  return new Promise((resolve) => {
    const m = $('#modal'), inp = $('#modal-input');
    $('#modal-title').textContent = title;
    inp.value = def || '';
    m.classList.add('on');
    inp.focus(); inp.select();
    const cleanup = () => { $('#modal-ok').onclick = null; $('#modal-cancel').onclick = null; inp.onkeydown = null; };
    const done = (val) => { m.classList.remove('on'); cleanup(); resolve(val); };
    $('#modal-ok').onclick = () => done(inp.value.trim() || null);
    $('#modal-cancel').onclick = () => done(null);
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(inp.value.trim() || null); }
      else if (e.key === 'Escape') { e.preventDefault(); done(null); }
    };
  });
}

// ---- Context menu ----------------------------------------------------------
function showContextMenu(x, y, items) {
  const menu = $('#ctxmenu');
  menu.innerHTML = '';
  items.forEach(it => {
    if (it.sep) { const s = document.createElement('div'); s.className = 'sep'; menu.appendChild(s); return; }
    const el = document.createElement('div');
    el.className = 'mi';
    el.textContent = it.label;
    el.onclick = () => { hideContextMenu(); it.action(); };
    menu.appendChild(el);
  });
  menu.style.display = 'block';
  menu.style.left = Math.min(x, window.innerWidth - 190) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - (items.length * 30 + 12)) + 'px';
}
function hideContextMenu() { $('#ctxmenu').style.display = 'none'; }
window.addEventListener('click', hideContextMenu);
window.addEventListener('blur', hideContextMenu);

async function createFileHere(dir, ext) {
  const base = await askText(`New ${ext.toUpperCase()} file name:`, 'untitled');
  if (!base) return;
  const name = base.toLowerCase().endsWith('.' + ext) ? base : base + '.' + ext;
  try {
    const res = await window.api.createFile(dir, name);
    if (res.error) { showError(res.error); return; }
    if (!state.expanded.has(dir)) state.expanded.add(dir);
    await renderTree();
    openFile(res.path, name);
    flashStatus('Created ' + name);
  } catch (e) {
    showError('Create file failed: ' + msg(e));
  }
}

async function createFolderHere(dir) {
  const name = await askText('New folder name:', 'New folder');
  if (!name) return;
  try {
    const res = await window.api.createFolder(dir, name);
    if (res.error) { showError(res.error); return; }
    state.expanded.add(dir);
    state.expanded.add(res.path);
    await renderTree(); persist();
    flashStatus('Created folder ' + name);
  } catch (e) { showError('Create folder failed: ' + msg(e)); }
}

async function renameEntry(entry) {
  const newName = await askText('Rename to:', entry.name);
  if (!newName || newName === entry.name) return;
  try {
    const dir = await window.api.dirName(entry.path);
    const dest = await window.api.joinPath(dir, newName);
    const res = await window.api.renamePath(entry.path, dest);
    if (res.error) { showError(res.error); return; }
    rewriteTabPaths(entry.path, dest);
    await renderTree(); renderTabs(); persist();
    flashStatus('Renamed to ' + newName);
  } catch (e) { showError('Rename failed: ' + msg(e)); }
}

async function moveEntry(entry) {
  try {
    const target = await window.api.pickFolder();
    if (!target) return;
    const dest = await window.api.joinPath(target, entry.name);
    if (dest === entry.path) return;
    const res = await window.api.renamePath(entry.path, dest);
    if (res.error) { showError(res.error); return; }
    rewriteTabPaths(entry.path, dest);
    if (state.expanded.has(entry.path)) { state.expanded.add(dest); }
    await renderTree(); renderTabs(); persist();
    flashStatus('Moved ' + entry.name);
  } catch (e) { showError('Move failed: ' + msg(e)); }
}

async function deleteEntry(entry) {
  if (!confirm(`Send "${entry.name}" to the Recycle Bin?`)) return;
  try {
    const res = await window.api.trashPath(entry.path);
    if (res.error) { showError(res.error); return; }
    // Close any open tabs under the deleted path
    for (let i = state.tabs.length - 1; i >= 0; i--) {
      if (isUnder(state.tabs[i].path, entry.path)) {
        const gone = state.tabs[i];
        gone.dirty = false; // the file is in the Recycle Bin: do not ask, and do not write it back
        closeTab(i);
      }
    }
    await renderTree();
    flashStatus('Deleted ' + entry.name);
  } catch (e) { showError('Delete failed: ' + msg(e)); }
}

// ---- Tabs / files ----------------------------------------------------------
async function openFile(path, name) {
  const existing = state.tabs.findIndex(t => t.path === path);
  if (existing >= 0) { activateTab(existing); return; }
  let file;
  try { file = await window.api.readFile(path); }
  catch (e) { alert('Could not open file:\n' + e.message); return; }

  const m = modeFor(name);
  const doc = CodeMirror.Doc(unix(file.text), modeOption(m.mime));
  const tab = { ...fileFormat(file), path, name, mime: m.mime, label: m.label, spell: m.spell, isMd: m.md, isCsv: !!m.csv,
    dirty: false, doc, view: m.csv ? 'preview' : 'edit' };
  state.tabs.push(tab);
  activateTab(state.tabs.length - 1);
  renderTree();
}

function newFile(ext) {
  ext = ext || 'txt';
  const n = state.tabs.filter(t => t.unsaved).length;
  const name = `untitled${n ? '-' + n : ''}.${ext}`;
  const m = modeFor(name);
  const doc = CodeMirror.Doc('', modeOption(m.mime));
  const tab = { path: 'untitled-' + Date.now(), name,
    mime: m.mime, label: m.label, spell: m.spell, isMd: m.md, isCsv: !!m.csv, dirty: false, doc, view: 'edit', unsaved: true };
  state.tabs.push(tab);
  activateTab(state.tabs.length - 1);
}

function activateTab(i) {
  state.active = i;
  const t = state.tabs[i];
  cm.swapDoc(t.doc);
  if (t.scroll) cm.scrollTo(t.scroll.left, t.scroll.top);
  cm.setOption('spellcheck', t.spell);
  // enable browser spellcheck on the contenteditable input
  const inp = cm.getInputField();
  if (inp) inp.spellcheck = t.spell;
  $('#empty').style.display = 'none';
  $('#view-toggle').style.display = (t.isMd || t.isCsv) ? 'flex' : 'none';
  $('#md-bold-btn').style.display = $('#md-bullet-btn').style.display = t.isMd ? 'inline-block' : 'none';
  $('#sql-fmt-btn').style.display = $('#sql-copy-btn').style.display = t.mime === 'text/x-mssql' ? 'inline-block' : 'none';
  setView(t.view || 'edit');
  applyFont();
  renderTabs();
  renderTree();
  updateStatus();
  cm.focus();
  persist();
}

function closeTab(i, ev) {
  if (ev) ev.stopPropagation();
  const t = state.tabs[i];
  if (t.unsaved && t.doc.getValue() && !confirm(`${t.name} has not been saved to a file. Discard it?`)) return;
  if (!t.unsaved && t.dirty && !state.prefs.autosave && !confirm(`${t.name} has unsaved changes. Close anyway?`)) return;
  if (!t.unsaved && t.dirty && state.prefs.autosave) autosaveTab(t); else cancelAutosave(t);
  if (t.unsaved && state.drafts[t.path]) { delete state.drafts[t.path]; persist(); }
  state.tabs.splice(i, 1);
  if (state.active === i) {
    state.active = Math.min(i, state.tabs.length - 1);
    if (state.active >= 0) activateTab(state.active);
    else { $('#empty').style.display = 'flex'; cm.swapDoc(CodeMirror.Doc('', 'text/plain')); renderTabs(); updateStatus(); }
  } else if (state.active > i) {
    state.active--;
    renderTabs();
  } else renderTabs();
  renderTree();
  persist();
}

function isPinned(t) { return !t.unsaved && (state.prefs.pinned || []).includes(t.path); }
function togglePin(i) {
  const t = state.tabs[i];
  if (!t || t.unsaved) return;
  const p = new Set(state.prefs.pinned || []);
  if (p.has(t.path)) p.delete(t.path); else p.add(t.path);
  state.prefs.pinned = [...p];
  // pinned tabs sort to the front, keeping the active tab active
  const act = state.tabs[state.active];
  state.tabs.sort((a, b) => (isPinned(b) ? 1 : 0) - (isPinned(a) ? 1 : 0));
  state.active = state.tabs.indexOf(act);
  renderTabs(); persist();
}

function closeOtherTabs(i) {
  const keep = state.tabs[i];
  const others = state.tabs.filter(t => t !== keep && !isPinned(t));
  if (!others.length) return;
  const dirty = others.filter(t => t.unsaved ? t.doc.getValue() : t.dirty && !state.prefs.autosave);
  if (dirty.length &&
      !confirm(`${dirty.length} file(s) have unsaved changes:\n${dirty.map(t => t.name).join('\n')}\n\nClose anyway?`)) return;
  others.forEach(t => { if (!t.unsaved && t.dirty && state.prefs.autosave) autosaveTab(t); else cancelAutosave(t); });
  others.forEach(t => { if (t.unsaved && state.drafts[t.path]) delete state.drafts[t.path]; });
  const kept = state.tabs.filter(t => t === keep || isPinned(t));
  state.tabs.splice(0, state.tabs.length, ...kept);
  activateTab(state.tabs.indexOf(keep));
  renderTree();
  persist();
}

function renderTabs() {
  const box = $('#tabs');
  box.innerHTML = '';
  state.tabs.forEach((t, i) => {
    const el = document.createElement('div');
    el.className = 'tab' + (i === state.active ? ' active' : '');
    el.onclick = () => activateTab(i);
    el.oncontextmenu = (e) => {
      e.preventDefault(); e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: isPinned(t) ? 'Unpin' : 'Pin', action: () => togglePin(i) },
        { label: 'Close', action: () => closeTab(i) },
        { label: 'Close All But This', action: () => closeOtherTabs(i) }
      ]);
    };
    const label = document.createElement('span');
    label.textContent = t.name;
    el.appendChild(label);
    if (t.dirty) { const d = document.createElement('span'); d.className = 'dot'; d.textContent = '●'; el.appendChild(d); }
    if (isPinned(t)) {
      const pn = document.createElement('span');
      pn.className = 'pin'; pn.textContent = '📌'; pn.title = 'Pinned — right-click to unpin';
      el.appendChild(pn);
    } else {
      const x = document.createElement('span');
      x.className = 'x'; x.textContent = '✕';
      x.onclick = (e) => closeTab(i, e);
      el.appendChild(x);
    }
    box.appendChild(el);
  });
}

// ---- Save ------------------------------------------------------------------
async function save() {
  if (state.active < 0) return;
  const t = state.tabs[state.active];
  if (t.unsaved) return saveAs();
  try {
    cancelAutosave(t);
    await window.api.writeFile(t.path, diskText(t), t.encoding);
    t.dirty = false; renderTabs(); flashStatus('Saved');
  } catch (e) { alert('Save failed:\n' + e.message); }
}

async function saveAs() {
  if (state.active < 0) return;
  const t = state.tabs[state.active];
  const oldId = t.path;
  const newPath = await window.api.saveAs(t.name, diskText(t), t.encoding);
  if (!newPath) return;
  cancelAutosave(t);
  t.dirty = false;
  if (state.drafts[oldId]) { delete state.drafts[oldId]; }
  t.path = newPath;
  t.name = await window.api.baseName(newPath);
  t.unsaved = false;
  const m = modeFor(t.name);
  t.mime = m.mime; t.label = m.label; t.spell = m.spell; t.isMd = m.md; t.isCsv = !!m.csv;
  cm.swapDoc(t.doc, t.mime);
  activateTab(state.active);
  renderTree();
  flashStatus('Saved');
}

// ---- View (edit/preview for markdown & CSV) --------------------------------
function setView(view) {
  const t = state.tabs[state.active];
  if (!t) return;
  t.view = view;
  const isPreview = view === 'preview' && (t.isMd || t.isCsv);
  $('#preview').classList.toggle('on', isPreview);
  document.querySelector('.CodeMirror').style.visibility = isPreview ? 'hidden' : 'visible';
  document.querySelectorAll('#view-toggle button').forEach(b =>
    b.classList.toggle('active', b.dataset.view === view));
  if (isPreview) {
    const html = t.isCsv
      ? renderCsvTable(t.doc.getValue())
      : safeHtml(window.marked.parse(t.doc.getValue()));
    $('#preview .md-body').innerHTML = html;
    if (t.isCsv) wireCsvTools(t);
  }
  updateStatus();
}

// Previewed Markdown is untrusted, so only plain formatting is kept. A <template> parses it without loading anything.
const PREVIEW_TAGS = new Set(['A', 'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'DIV', 'EM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'I',
  'IMG', 'INPUT', 'KBD', 'LI', 'OL', 'P', 'PRE', 'S', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL']);
const DROPPED_WHOLE = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'SVG', 'MATH']);
const PREVIEW_ATTRS = {
  href: (el, v) => el.tagName === 'A' && /^(https?:|mailto:|#)/i.test(v),
  src: (el, v) => el.tagName === 'IMG' && /^data:image\//i.test(v),
  alt: () => true, title: () => true,
  align: (el, v) => /^(left|right|center)$/i.test(v),
  start: (el, v) => /^\d+$/.test(v),
  class: (el, v) => el.tagName === 'CODE' && /^language-[\w-]+$/.test(v),
  type: (el, v) => el.tagName === 'INPUT' && v === 'checkbox', checked: () => true, disabled: () => true
};
function safeHtml(html) {
  const holder = document.createElement('template');
  holder.innerHTML = html;
  const clean = (parent) => {
    for (const el of [...parent.children]) {
      if (DROPPED_WHOLE.has(el.tagName.toUpperCase())) { el.remove(); continue; }
      clean(el);
      if (!PREVIEW_TAGS.has(el.tagName) || (el.tagName === 'INPUT' && el.getAttribute('type') !== 'checkbox')) { el.replaceWith(...el.childNodes); continue; }
      for (const a of [...el.attributes]) {
        const ok = Object.hasOwn(PREVIEW_ATTRS, a.name) && PREVIEW_ATTRS[a.name](el, a.value.trim());
        if (!ok) el.removeAttribute(a.name);
      }
      if (el.tagName === 'INPUT') el.setAttribute('disabled', '');
    }
  };
  clean(holder.content);
  return holder.innerHTML;
}

// ---- CSV pretty-printing -----------------------------------------------
// Minimal RFC4180-ish parser: handles quoted fields, embedded commas/newlines,
// and "" as an escaped quote. Good enough for real-world exported CSVs.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const CSV_MAX_ROWS = 2000;
// Sort (click a header) and filter (box above the table) the CSV preview.
// Works on the rendered rows only; the file itself is never changed.
function wireCsvTools(t) {
  const body = $('#preview .md-body');
  const table = body.querySelector('table');
  if (!table) return;
  const tools = document.createElement('div');
  tools.id = 'csv-tools';
  tools.innerHTML = '<input type="text" id="csv-filter" placeholder="Filter rows…" spellcheck="false"><span id="csv-count"></span>';
  body.insertBefore(tools, table);
  const tbody = table.tBodies[0];
  const rows = [...tbody.rows];
  const ths = [...table.tHead.rows[0].cells];
  let sortCol = -1, sortDir = 1;
  const count = () => { $('#csv-count').textContent = `${rows.filter(r => r.style.display !== 'none').length} of ${rows.length} rows`; };
  const apply = () => {
    const q = $('#csv-filter').value.toLowerCase();
    rows.forEach(r => { r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    count();
  };
  $('#csv-filter').oninput = apply;
  ths.forEach((th, c) => {
    th.classList.add('sortable');
    th.title = 'Click to sort';
    th.onclick = () => {
      sortDir = sortCol === c ? -sortDir : 1; sortCol = c;
      const val = r => r.cells[c].textContent.trim();
      const num = s => { const n = parseFloat(s.replace(/[$,%\s]/g, '')); return isNaN(n) ? null : n; };
      rows.sort((a, b) => {
        const x = val(a), y = val(b), nx = num(x), ny = num(y);
        const cmp = (nx !== null && ny !== null) ? nx - ny : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
        return cmp * sortDir;
      });
      rows.forEach(r => tbody.appendChild(r));
      ths.forEach((h, i) => { h.textContent = h.textContent.replace(/ [▲▼]$/, '') + (i === c ? (sortDir > 0 ? ' ▲' : ' ▼') : ''); });
    };
  });
  count();
}
function renderCsvTable(text) {
  const rows = parseCsv(text);
  if (!rows.length) return '<div style="color:var(--text-mute)">Empty CSV</div>';
  const header = rows[0];
  const body = rows.slice(1, 1 + CSV_MAX_ROWS);
  let html = '<table><thead><tr>' + header.map(h => `<th>${escapeHtml(h)}</th>`).join('') + '</tr></thead><tbody>';
  for (const r of body) {
    html += '<tr>' + header.map((_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('') + '</tr>';
  }
  html += '</tbody></table>';
  if (rows.length - 1 > CSV_MAX_ROWS) {
    html += `<div style="color:var(--text-mute);margin-top:8px;font-size:12px">Showing first ${CSV_MAX_ROWS} rows of ${rows.length - 1}.</div>`;
  }
  return html;
}

// ---- Search across all notes ------------------------------------------------
let searchDebounce = null;

// The search box lives in the top bar; the panel is just its results dropdown.
function showSearchPanel() { $('#search-panel').classList.add('on'); }
function openSearch() {
  const inp = $('#search-input');
  inp.focus();
  inp.select();
  if (inp.value.trim()) runSearch(inp.value);
}
function closeSearch() {
  $('#search-panel').classList.remove('on');
  $('#search-input').value = '';
  $('#search-results').innerHTML = '';
  cm.focus();
}

// "Root / sub / folder / file.txt" label for a hit, relative to whichever
// project root contains it (falls back to the raw path if none match).
function relLabel(filePath) {
  for (const root of state.projects) {
    if (isUnder(filePath, root)) {
      const rootName = root.split(/[\\/]/).pop();
      const rest = filePath.slice(root.length).replace(/^[\\/]/, '');
      return rest ? rootName + ' / ' + rest.replace(/[\\/]/g, ' / ') : rootName;
    }
  }
  return filePath;
}

function highlightHtml(text, q) {
  const esc = escapeHtml(text);
  if (!q) return esc;
  const qEsc = escapeHtml(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return esc.replace(new RegExp(qEsc, 'ig'), (m) => `<mark>${m}</mark>`);
}

async function runSearch(query) {
  const box = $('#search-results');
  const status = $('#search-status');
  if (!query.trim()) { box.innerHTML = ''; $('#search-panel').classList.remove('on'); return; }
  showSearchPanel();
  if (!state.projects.length) { box.innerHTML = ''; status.textContent = 'Add a project folder first'; return; }
  status.textContent = 'Searching…';
  let resp;
  try { resp = await window.api.searchWorkspace(state.projects, query); }
  catch (e) { status.textContent = 'Search failed: ' + msg(e); return; }
  if ($('#search-input').value !== query) return; // a newer search superseded this one
  const { results = [], truncated = false } = resp || {};
  box.innerHTML = '';
  if (!results.length) { status.textContent = 'No matches'; return; }
  status.textContent = `${results.length} match${results.length > 1 ? 'es' : ''}${truncated ? ' (showing first results)' : ''}`;

  let lastPath = null;
  for (const r of results) {
    if (r.path !== lastPath) {
      lastPath = r.path;
      const head = document.createElement('div');
      head.className = 'search-file';
      const name = r.path.split(/[\\/]/).pop();
      head.innerHTML = `${escapeHtml(name)}<span class="rel">${escapeHtml(relLabel(r.path))}</span>`;
      box.appendChild(head);
    }
    const row = document.createElement('div');
    row.className = 'search-hit';
    row.innerHTML = `<span class="ln">${r.line + 1}</span>${highlightHtml(r.text.trim(), query)}`;
    row.onclick = () => jumpToHit(r);
    box.appendChild(row);
  }
}

async function jumpToHit(r) {
  closeSearch();
  const name = r.path.split(/[\\/]/).pop();
  try { await openFile(r.path, name); }
  catch (e) { showError('Could not open file: ' + msg(e)); return; }
  const t = state.tabs[state.active];
  if (t && (t.isMd || t.isCsv) && t.view === 'preview') setView('edit');
  cm.setCursor({ line: r.line, ch: 0 });
  cm.scrollIntoView({ line: r.line, ch: 0 }, 120);
  cm.focus();
}

function wireSearch() {
  $('#search-open').onclick = openSearch;
  $('#search-input').addEventListener('focus', () => {
    const v = $('#search-input').value;
    if (v.trim()) runSearch(v);
  });
  $('#search-input').addEventListener('input', (e) => {
    clearTimeout(searchDebounce);
    const q = e.target.value;
    searchDebounce = setTimeout(() => runSearch(q), 200);
  });
  $('#search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  });
  $('#search-panel').addEventListener('mousedown', (e) => {
    if (e.target.id === 'search-panel') closeSearch();
  });
}

// ---- Font / zoom -----------------------------------------------------------
function applyFont() {
  const t = state.tabs[state.active];
  const useCode = t && !t.spell;   // code files use code font, prose uses prose font
  const family = useCode ? state.prefs.codeFont : state.prefs.proseFont;
  const size = (useCode ? state.prefs.codeSize : state.prefs.proseSize) * state.prefs.zoom;
  const wrap = document.querySelector('.CodeMirror');
  if (wrap) { wrap.style.fontFamily = `"${family}", monospace`; wrap.style.fontSize = size + 'px'; }
  cm.refresh();
  $('#zoom-pct').textContent = Math.round(state.prefs.zoom * 100) + '%';
  // reflect current tab's font/size in the pickers
  $('#font-family').value = family;
  $('#font-size').value = String(useCode ? state.prefs.codeSize : state.prefs.proseSize);
}

function setZoom(z) {
  state.prefs.zoom = Math.max(0.5, Math.min(3, z));
  applyFont(); persist();
}

function applyTheme() {
  const light = state.prefs.theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  cm.setOption('theme', light ? 'default' : 'material-darker');
  const btn = $('#theme-btn');
  if (btn) btn.textContent = light ? '☀ Light' : '☾ Dark';
}
function toggleTheme() {
  state.prefs.theme = state.prefs.theme === 'light' ? 'dark' : 'light';
  applyTheme(); persist();
}

// ---- Markdown formatting toolbar (Bold / Bullet) ---------------------------
// Plain Markdown text in and out -- **bold**, "- item" -- rendered live by
// modeOption()'s highlightFormatting, not a separate rich-text format, so a
// .md file stays a normal .md file wherever else it's read.
function toggleMdBold() {
  const t = state.tabs[state.active];
  if (!t || !t.isMd) return;
  if (cm.somethingSelected()) {
    const sel = cm.getSelection();
    if (sel.startsWith('**') && sel.endsWith('**') && sel.length >= 4) {
      cm.replaceSelection(sel.slice(2, -2), 'around');
    } else {
      cm.replaceSelection('**' + sel + '**', 'around');
    }
  } else {
    const pos = cm.getCursor();
    cm.replaceRange('****', pos);
    cm.setCursor({ line: pos.line, ch: pos.ch + 2 });
  }
  cm.focus();
}

function toggleMdBullet() {
  const t = state.tabs[state.active];
  if (!t || !t.isMd) return;
  const from = cm.getCursor('from'), to = cm.getCursor('to');
  cm.operation(() => {
    for (let ln = from.line; ln <= to.line; ln++) {
      const text = cm.getLine(ln);
      if (text.trim() && !text.replace(/^\s*/, '').startsWith('- ')) {
        cm.replaceRange('- ' + text, { line: ln, ch: 0 }, { line: ln, ch: text.length });
      }
    }
  });
  cm.focus();
}

function applyWrap() {
  cm.setOption('lineWrapping', !!state.prefs.wrap);
  const c = $('#wrap'); if (c) c.checked = !!state.prefs.wrap;
}

function applyLineNumbers() {
  cm.setOption('lineNumbers', !!state.prefs.lineNumbers);
  const c = $('#linenums'); if (c) c.checked = !!state.prefs.lineNumbers;
}

function applySidebarWidth() {
  const w = Math.max(140, Math.min(600, state.prefs.sidebarWidth || 240));
  $('#sidebar').style.width = w + 'px';
}

// Bottom-right grip to resize the whole window.
function setupResizeGrip() {
  const g = $('#resize-grip');
  if (!g) return;
  let on = false;
  g.addEventListener('mousedown', (e) => { on = true; e.preventDefault(); });
  window.addEventListener('mousemove', (e) => {
    if (!on) return;
    if (e.movementX || e.movementY) window.api.resizeBy(e.movementX, e.movementY);
  });
  window.addEventListener('mouseup', () => { on = false; });
}

// Drag the divider between the file tree and the editor.
function setupSplitter() {
  const sp = $('#splitter');
  let dragging = false;
  sp.addEventListener('mousedown', (e) => {
    dragging = true; sp.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const left = $('#body').getBoundingClientRect().left;
    state.prefs.sidebarWidth = e.clientX - left;
    applySidebarWidth();
    cm.refresh();
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; sp.classList.remove('dragging');
    document.body.style.cursor = '';
    persist();
  });
}

// ---- Status bar ------------------------------------------------------------
function updateStatus() {
  const t = state.tabs[state.active];
  const right = $('#status-right');
  if (!t) { right.textContent = ''; return; }
  const ls = $('#lang-select'); if (ls) ls.value = t.mime;
  const cur = cm.getCursor();
  const parts = [];
  parts.push(`<span class="pill">${t.label}${(t.isMd || t.isCsv) ? ' · ' + (t.view === 'preview' ? 'Preview' : 'Edit') : ''}</span>`);
  parts.push(`Ln ${cur.line + 1}, Col ${cur.ch + 1}`);
  parts.push(Math.round(state.prefs.zoom * 100) + '%');
  parts.push(t.spell ? 'Spell check on' : 'Spell check off');
  right.innerHTML = parts.join(' · ');
}
function flashStatus(msg, ms = 1200) {
  const left = $('#status-left');
  const old = left.textContent;
  left.textContent = msg;
  setTimeout(() => { left.textContent = old; }, ms);
}

// ---- Persistence -----------------------------------------------------------
const autosaveTimers = new Map();
function twoDigit(n) { return n < 10 ? '0' + n : '' + n; }
function timeNow() { const d = new Date(); return `${twoDigit(d.getHours())}:${twoDigit(d.getMinutes())}:${twoDigit(d.getSeconds())}`; }

function scheduleAutosave(t) {
  if (!state.prefs.autosave || !t) return;
  cancelAutosave(t);
  autosaveTimers.set(t, setTimeout(() => { autosaveTimers.delete(t); autosaveTab(t); }, 1000));
}
function cancelAutosave(t) {
  clearTimeout(autosaveTimers.get(t));
  autosaveTimers.delete(t);
}

async function autosaveTab(t) {
  try {
    const content = t.doc.getValue();
    if (t.unsaved) {
      state.drafts[t.path] = { name: t.name, content };
      await persist();
      flashStatus('Draft saved ' + timeNow());
    } else {
      await window.api.writeFile(t.path, diskText(t), t.encoding);
      t.dirty = false; renderTabs();
      flashStatus('Auto-saved ' + timeNow());
    }
  } catch (e) {
    showError('Auto-save failed: ' + msg(e));
  }
}

// Best-effort flush of everything when the window is closing.
window.addEventListener('beforeunload', (e) => {
  try {
    state.tabs.forEach(t => {
      if (t.unsaved) state.drafts[t.path] = { name: t.name, content: t.doc.getValue() };
      else if (t.dirty && state.prefs.autosave) window.api.writeFile(t.path, diskText(t), t.encoding);
      else if (t.dirty) e.returnValue = false;   // main.js asks before closing
    });
    persist();
  } catch (_) {}
});

function snapshotSession() {
  const openFiles = state.tabs.filter(t => !t.unsaved)
    .map(t => ({ path: t.path, cursor: t.cursor || null, scroll: t.scroll || null }));
  const active = state.tabs[state.active] ? state.tabs[state.active].path : null;
  state.session = { openFiles, active };
}
async function persist() {
  snapshotSession();
  await window.api.saveConfig({
    projects: state.projects,
    expanded: [...state.expanded],
    drafts: state.drafts,
    prefs: state.prefs,
    session: state.session
  });
}

// ---- Toolbar / menu wiring -------------------------------------------------
function buildPickers() {
  const ff = $('#font-family');
  FONTS.forEach(f => { const o = document.createElement('option'); o.value = f; o.textContent = f; ff.appendChild(o); });
  const fs = $('#font-size');
  SIZES.forEach(s => { const o = document.createElement('option'); o.value = s; o.textContent = s; fs.appendChild(o); });
  ff.onchange = () => {
    const t = state.tabs[state.active];
    if (t && !t.spell) state.prefs.codeFont = ff.value; else state.prefs.proseFont = ff.value;
    applyFont(); persist();
  };
  fs.onchange = () => {
    const t = state.tabs[state.active];
    const v = parseInt(fs.value, 10);
    if (t && !t.spell) state.prefs.codeSize = v; else state.prefs.proseSize = v;
    applyFont(); persist();
  };
}

// --- Insert date, Time Card, SQL helpers -------------------------------------
const WEEKDAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function todayParts() {
  const d = new Date();
  return { iso: `${d.getFullYear()}-${twoDigit(d.getMonth() + 1)}-${twoDigit(d.getDate())}`, day: WEEKDAYS[d.getDay()] };
}
function weekdayOf(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? WEEKDAYS[new Date(+m[1], +m[2] - 1, +m[3]).getDay()] : '';
}
function insertDate() {
  if (state.active < 0) return;
  const p = todayParts();
  cm.replaceSelection(`${p.iso} - ${p.day} - `);
  cm.focus();
}

// "date - weekday - CODE - 1.5 h - description", appended to the current file
// (not saved until you save / autosave runs).
function tcLine() {
  const date = $('#tc-date').value.trim(), code = $('#tc-code').value.trim();
  const hrs = $('#tc-hours').value.trim(), desc = $('#tc-desc').value.trim();
  return `${date} - ${weekdayOf(date)} - ${code} - ${hrs} h - ${desc}`;
}
function openTimeCard() {
  if (state.active < 0) { flashStatus('Open an hours file first'); return; }
  const m = $('#tc-modal');
  $('#tc-date').value = todayParts().iso;
  $('#tc-code').value = ''; $('#tc-hours').value = ''; $('#tc-desc').value = '';
  const upd = () => { $('#tc-preview').textContent = tcLine(); };
  ['#tc-date', '#tc-code', '#tc-hours', '#tc-desc'].forEach(s => { $(s).oninput = upd; });
  upd();
  m.classList.add('on');
  $('#tc-code').focus();
  const close = () => { m.classList.remove('on'); cm.focus(); };
  const ok = () => {
    if (!$('#tc-code').value.trim() || !/^\d+(\.\d+)?$/.test($('#tc-hours').value.trim())) {
      $('#tc-preview').textContent = 'Code and numeric hours are required.'; return;
    }
    const last = cm.lastLine();
    const endsBlank = cm.getLine(last) === '';
    cm.replaceRange((endsBlank ? '' : '\n') + tcLine() + '\n', { line: last, ch: cm.getLine(last).length });
    cm.setCursor(cm.lastLine(), 0);
    close();
  };
  $('#tc-ok').onclick = ok;
  $('#tc-cancel').onclick = close;
  m.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); ok(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
}

// Copy the selection, or the statement under the cursor (blank-line / GO delimited).
function currentSqlStatement() {
  if (cm.somethingSelected()) return cm.getSelection();
  const isBreak = (s) => s.trim() === '' || /^\s*go\s*$/i.test(s);
  let a = cm.getCursor().line, b = a;
  if (isBreak(cm.getLine(a))) return '';
  while (a > 0 && !isBreak(cm.getLine(a - 1))) a--;
  while (b < cm.lastLine() && !isBreak(cm.getLine(b + 1))) b++;
  return cm.getRange({ line: a, ch: 0 }, { line: b, ch: cm.getLine(b).length });
}
async function copySqlStatement() {
  const s = currentSqlStatement();
  if (!s.trim()) { flashStatus('Nothing to copy'); return; }
  await window.api.copyText(s);
  flashStatus('SQL copied');
}

// Conservative formatter: uppercases keywords and starts major clauses on a new
// line. Leaves strings, comments and [bracketed names] untouched.
const SQL_KW = new Set(['select','from','where','group by','order by','having','join','inner join','left join','right join','full join','cross join','outer join','on','and','or','union all','union','insert into','values','update','set','delete','with','as','case','when','then','else','end','distinct','top','not','null','is','in','exists','between','like','create','alter','drop','table','view','declare','begin','exec','into','asc','desc','over','partition by','by']);
const SQL_BREAK = new Set(['from','where','group by','order by','having','union all','union','inner join','left join','right join','full join','cross join','outer join','join','set','values']);
function formatSql(src) {
  const tok = /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\[[^\]]*\]|"[^"]*"|\b[A-Za-z_]+\b)/g;
  const words = [];
  let out = '', last = 0, m, pend = null;
  // first pass: tokenise, then merge two-word keywords (group by, left join, ...)
  while ((m = tok.exec(src))) words.push({ t: m[0], s: m.index, e: m.index + m[0].length });
  for (let i = 0; i < words.length; i++) {
    let w = words[i];
    out += src.slice(last, w.s);
    last = w.e;
    let t = w.t;
    if (!/^(--|\/\*|'|\[|")/.test(t)) {
      let lower = t.toLowerCase();
      const nx = words[i + 1];
      if (nx && /^[ \t]+$/.test(src.slice(w.e, nx.s)) && SQL_KW.has(lower + ' ' + nx.t.toLowerCase())) {
        lower = lower + ' ' + nx.t.toLowerCase();
        t = src.slice(w.s, nx.e);
        last = nx.e; i++;
      }
      if (SQL_KW.has(lower)) {
        t = lower.toUpperCase();
        if (SQL_BREAK.has(lower) && out.trim() && !/\n[ \t]*$/.test(out)) out = out.replace(/[ \t]+$/, '') + '\n';
      }
    }
    out += t;
  }
  return out + src.slice(last);
}
function formatSqlCmd() {
  if (cm.somethingSelected()) cm.replaceSelection(formatSql(cm.getSelection()));
  else {
    const cur = cm.getCursor(), scroll = cm.getScrollInfo();
    cm.setValue(formatSql(cm.getValue()));
    cm.setCursor(cur); cm.scrollTo(scroll.left, scroll.top);
  }
  cm.focus();
}

// --- Find in current file (Ctrl+F) ----------------------------------------
let findMarks = [], findIdx = -1;
function clearFindMarks() { findMarks.forEach(m => m.clear()); findMarks = []; }
function runFind(step) {
  clearFindMarks();
  const q = $('#find-input').value, cnt = $('#find-count');
  if (!q) { cnt.textContent = ''; findIdx = -1; return; }
  const fold = !$('#find-case').checked;
  const hits = [];
  for (let cur = cm.getSearchCursor(q, { line: 0, ch: 0 }, { caseFold: fold }); cur.findNext();) {
    hits.push({ from: cur.from(), to: cur.to() });
    if (hits.length >= 5000) break;
  }
  if (!hits.length) { cnt.textContent = 'No matches'; findIdx = -1; return; }
  if (step === 0) {          // typing: first match at/after the cursor
    const c = cm.getCursor('from');
    findIdx = hits.findIndex(h => h.from.line > c.line || (h.from.line === c.line && h.from.ch >= c.ch));
    if (findIdx < 0) findIdx = 0;
  } else findIdx = (findIdx + step + hits.length) % hits.length;
  hits.forEach((h, i) => findMarks.push(cm.markText(h.from, h.to, { className: i === findIdx ? 'cm-find-cur' : 'cm-find-hit' })));
  const h = hits[findIdx];
  cm.setSelection(h.from, h.to);
  cm.scrollIntoView({ from: h.from, to: h.to }, 80);
  cnt.textContent = `${findIdx + 1} of ${hits.length}${hits.length >= 5000 ? '+' : ''}`;
}
function openFind() {
  const t = state.tabs[state.active];
  if (!t) return;
  $('#findbar').classList.add('on');
  const inp = $('#find-input');
  const sel = cm.getSelection();
  if (sel && !sel.includes('\n')) inp.value = sel;
  inp.focus(); inp.select();
  runFind(0);
}
function closeFind() { $('#findbar').classList.remove('on'); clearFindMarks(); cm.focus(); }
function wireFind() {
  $('#find-input').addEventListener('input', () => runFind(0));
  $('#find-case').onchange = () => runFind(0);
  $('#find-next').onclick = () => runFind(1);
  $('#find-prev').onclick = () => runFind(-1);
  $('#find-close').onclick = closeFind;
  $('#find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runFind(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
}

function wire() {
  wireFind();
  $('#sql-fmt-btn').onclick = formatSqlCmd;
  $('#sql-copy-btn').onclick = copySqlStatement;
  $('#add-folder').onclick = addProjectFolder;
  $('#refresh').onclick = refreshWorkspace;
  $('#lang-select').onchange = (e) => setLanguage(e.target.value);
  $('#tsql-btn').onclick = () => setLanguage('text/x-mssql');
  $('#theme-btn').onclick = toggleTheme;
  $('#pw-btn').onclick = () => copyNewPassword();
  cm.getWrapperElement().addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // Only move the cursor when the click is OUTSIDE the current selection;
    // moving it first cleared the selection and hid Cut/Copy.
    const clickPos = cm.coordsChar({ left: e.clientX, top: e.clientY }, 'window');
    const insideSel = cm.listSelections().some(r => {
      const a = r.from(), b = r.to();
      return !r.empty() && (clickPos.line > a.line || (clickPos.line === a.line && clickPos.ch >= a.ch))
        && (clickPos.line < b.line || (clickPos.line === b.line && clickPos.ch <= b.ch));
    });
    if (!insideSel) cm.setCursor(clickPos);
    const hasSel = cm.somethingSelected();
    const items = [];
    if (hasSel) {
      items.push({ label: 'Cut', action: async () => { await window.api.copyText(cm.getSelection()); cm.replaceSelection(''); cm.focus(); } });
      items.push({ label: 'Copy', action: async () => { await window.api.copyText(cm.getSelection()); cm.focus(); } });
    }
    items.push({ label: 'Paste', action: async () => { const txt = await window.api.readClipboard(); if (txt) cm.replaceSelection(txt); cm.focus(); } });
    items.push({ label: 'Select all', action: () => { cm.execCommand('selectAll'); cm.focus(); } });
    items.push({ label: 'Find…', action: openFind });
    items.push({ label: 'Insert date', action: insertDate });
    if (state.tabs[state.active] && state.tabs[state.active].mime === 'text/x-mssql') {
      items.push({ label: 'Format SQL', action: formatSqlCmd });
      items.push({ label: 'Copy statement', action: copySqlStatement });
    }
    items.push({ sep: true });
    showContextMenu(e.clientX, e.clientY, items.concat([
      { label: 'Generate password', action: () => { cm.focus(); copyNewPassword(true); } },
    ]));
  });
  $('#wrap').onchange = (e) => { state.prefs.wrap = e.target.checked; applyWrap(); persist(); };
  $('#linenums').onchange = (e) => { state.prefs.lineNumbers = e.target.checked; applyLineNumbers(); persist(); };
  setupDragDrop();
  setupSplitter();
  setupResizeGrip();
  wireSearch();
  $('#autosave').onchange = (e) => {
    state.prefs.autosave = e.target.checked;
    persist();
    if (state.prefs.autosave) state.tabs.filter(t => t.dirty).forEach(scheduleAutosave);
  };
  $('#zoom-in').onclick = () => setZoom(state.prefs.zoom + 0.1);
  $('#zoom-out').onclick = () => setZoom(state.prefs.zoom - 0.1);
  document.querySelectorAll('#menubar .menu-item').forEach(el => {
    el.onclick = () => {
      const c = el.dataset.cmd;
      if (c === 'undo') { cm.undo(); cm.focus(); }
      else if (c === 'redo') { cm.redo(); cm.focus(); }
      else if (c === 'copy') {
        const s = cm.getSelection();
        if (s) window.api.copyText(s);
        cm.focus();
      }
      else if (c === 'open-folder') addProjectFolder();
      else if (c === 'save') save();
      else if (c === 'save-as') saveAs();
      else if (c === 'new-txt') newFile('txt');
      else if (c === 'new-sql') newFile('sql');
      else if (c === 'refresh') refreshWorkspace();
      else if (c === 'timecard') openTimeCard();
      else if (c === 'insert-date') insertDate();
    };
  });
  document.querySelectorAll('#view-toggle button').forEach(b =>
    b.onclick = () => setView(b.dataset.view));
  $('#md-bold-btn').onclick = toggleMdBold;
  $('#md-bullet-btn').onclick = toggleMdBullet;

  // Keyboard: save, zoom
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
    else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
      const t = state.tabs[state.active];
      if (t && t.isMd) { e.preventDefault(); toggleMdBold(); }
    }
    else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveAs(); }
    else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); }
    else if (e.ctrlKey && !e.shiftKey && e.key === ';') { e.preventDefault(); insertDate(); }
    else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      const t = state.tabs[state.active];
      if (t && t.isMd) setView(t.view === 'preview' ? 'edit' : 'preview');
    }
    else if (e.ctrlKey && (e.key === '=' || e.key === '+')) { e.preventDefault(); setZoom(state.prefs.zoom + 0.1); }
    else if (e.ctrlKey && e.key === '-') { e.preventDefault(); setZoom(state.prefs.zoom - 0.1); }
    else if (e.ctrlKey && e.key === '0') { e.preventDefault(); setZoom(1); }
    else if (e.key === 'F5') { e.preventDefault(); refreshWorkspace(); }
    else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); }
  });

  // Ctrl + mouse wheel zoom
  $('#pane').addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(state.prefs.zoom + (e.deltaY < 0 ? 0.1 : -0.1));
  }, { passive: false });
}

// ---- Drag & drop -----------------------------------------------------------
function setupDragDrop() {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  // Dropping OS files/folders anywhere in the window
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    stop(e);
    for (const f of e.dataTransfer.files) {
      const p = window.api.pathForFile(f);
      if (!p) continue;
      const kind = await window.api.pathKind(p);
      if (kind === 'dir') {
        if (!state.projects.includes(p)) { state.projects.push(p); state.expanded.add(p); }
      } else if (kind === 'file') {
        const name = await window.api.baseName(p);
        openFile(p, name);
      }
    }
    await persist(); renderTree();
  });
}

// Attach internal drag (move file into folder). Called from renderNode.
function makeDraggableFile(row, entry) {
  row.draggable = true;
  row.ondragstart = (e) => { e.dataTransfer.setData('application/x-fp-path', entry.path); e.dataTransfer.effectAllowed = 'move'; };
}
function makeFolderDropTarget(row, folderPath) {
  row.ondragover = (e) => {
    if (e.dataTransfer.types.includes('application/x-fp-path')) { e.preventDefault(); row.style.background = 'var(--accent-bg)'; }
  };
  row.ondragleave = () => { row.style.background = ''; };
  row.ondrop = async (e) => {
    const src = e.dataTransfer.getData('application/x-fp-path');
    row.style.background = '';
    if (!src) return;
    e.preventDefault(); e.stopPropagation();
    try {
      const name = await window.api.baseName(src);
      const dest = await window.api.joinPath(folderPath, name);
      if (dest === src) return;
      const res = await window.api.renamePath(src, dest);
      if (res.error) { showError(res.error); return; }
      rewriteTabPaths(src, dest);
      state.expanded.add(folderPath);
      await renderTree(); renderTabs(); persist();
      flashStatus('Moved ' + name);
    } catch (err) { showError('Move failed: ' + msg(err)); }
  };
}

// ---- Boot ------------------------------------------------------------------
// Phase 1 (fast): paint the shell immediately so the window feels instant.
async function boot() {
  buildPickers();
  wire();
  const cfg = await window.api.loadConfig();
  if (cfg) {
    state.projects = cfg.projects || [];
    state.expanded = new Set(cfg.expanded || state.projects);
    state.drafts = cfg.drafts || {};
    state.session = cfg.session || { openFiles: [], active: null };
    Object.assign(state.prefs, cfg.prefs || {});
  }
  $('#autosave').checked = state.prefs.autosave;
  applyTheme();
  applyWrap();
  applyLineNumbers();
  applySidebarWidth();
  updateStatus();
  // Defer the disk-heavy work (tree + reopening files) until after first paint.
  requestAnimationFrame(() => setTimeout(loadWorkspace, 0));
}

// Phase 2 (deferred): tree + session reload, with files read in parallel.
async function loadWorkspace() {
  await renderTree();

  // Reopen last session's saved files — read them all concurrently.
  const items = (state.session.openFiles || [])
    .map(it => (typeof it === 'string' ? { path: it } : it))
    .filter(it => it && it.path);
  const loaded = await Promise.all(items.map(async (it) => {
    try {
      if (await window.api.pathKind(it.path) !== 'file') return null;
      const [file, name] = await Promise.all([
        window.api.readFile(it.path),
        window.api.baseName(it.path)
      ]);
      return { it, file, name };
    } catch { return null; }
  }));
  for (const r of loaded) {
    if (!r) continue;
    const m = modeFor(r.name);
    const doc = CodeMirror.Doc(unix(r.file.text), modeOption(m.mime));
    const tab = { ...fileFormat(r.file), path: r.it.path, name: r.name, mime: m.mime, label: m.label,
      spell: m.spell, isMd: m.md, isCsv: !!m.csv, dirty: false, doc, view: m.csv ? 'preview' : 'edit' };
    if (r.it.cursor) { tab.cursor = r.it.cursor; doc.setCursor(r.it.cursor); }
    if (r.it.scroll) tab.scroll = r.it.scroll;
    state.tabs.push(tab);
  }

  // Restore any unsaved drafts from a previous session (crash recovery)
  const ids = Object.keys(state.drafts);
  for (const id of ids) {
    const d = state.drafts[id];
    const m = modeFor(d.name);
    const doc = CodeMirror.Doc(d.content, modeOption(m.mime));
    state.tabs.push({ path: id, name: d.name, mime: m.mime, label: m.label,
      spell: m.spell, isMd: m.md, isCsv: !!m.csv, dirty: true, doc, view: 'edit', unsaved: true });
  }

  // Activate the previously-active tab if we can find it
  let activeIdx = state.tabs.findIndex(t => t.path === (state.session && state.session.active));
  if (activeIdx < 0 && state.tabs.length) activeIdx = 0;
  if (activeIdx >= 0) activateTab(activeIdx);
  else renderTabs();
  if (ids.length) flashStatus('Recovered ' + ids.length + ' draft(s)');

  applyFont();
  updateStatus();

  // Files handed to us by the OS (double-click / Open with), now and later.
  const openExternal = async (files) => {
    for (const f of files || []) await openFile(f, await window.api.baseName(f));
  };
  window.api.onOpenExternal(openExternal);
  await openExternal(await window.api.getLaunchFiles());
}
boot();
