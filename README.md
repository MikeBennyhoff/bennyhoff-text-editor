# Bennyhoff Text Editor

**What it does:** A Windows text and SQL editor that works on folders, with Markdown and CSV preview.  
**Who it is for:** DBAs, developers and writers who keep notes and scripts in folders.  
**Install:** run the installer from the [Releases page](https://github.com/MikeBennyhoff/bennyhoff-text-editor/releases/latest).  
**More:** [Free tools](https://bps-corp.com/Free/Tools). SQL Server audits, monitoring and AI tools: [Bennyhoff Products and Services](https://bps-corp.com).

A desktop notepad that works on folders. Add one or more project folders, open the
files in tabs, and write.

## What it does

- Folder tree for several projects, with new file, new folder, rename, move, delete to
  the recycle bin and copy path.
- Tabs that come back when you reopen the editor, autosave and crash recovery.
- Highlighting for T-SQL, Markdown, JSON and PowerShell.
- Preview for Markdown, and CSV shown as a table you can filter.
- Spell check (US English), light and dark themes, search across your folders.
- Small extras: insert today's date, add a time card line to an hours file, format
  T-SQL, generate a password.

The folder tree and search cover `.txt`, `.sql`, `.md`, `.markdown` and `.csv` files.
Open other text files by dragging them onto the window.

## Run it

Needs [Node.js](https://nodejs.org) 22.12 or later. Made and used on Windows; other systems have not
been tried.

```
npm install
npm start
```

To build a copy you can run without Node.js:

```
npm run dist:portable    # a folder under dist\
npm run dist             # an installer under installer\
```

The installer on the Releases page and the program inside it are signed by Bennyhoff Products And Services LLC; Windows may still warn on a new release.
A build you make yourself is not signed.

## Things to know

- The editor can read, change and delete the files you open it on. Changes are saved
  automatically unless you turn Auto-save off.
- It opens UTF-8 and UTF-16 (little-endian) text and saves each file with the same
  encoding and line endings. Other encodings are not opened.
- The Markdown preview keeps plain formatting only: no scripts, styles or remote
  images. Web links open in your browser.
- Settings are kept in your user profile, in `%APPDATA%\folderpad`.
- It is built on Electron 45. Each Electron release gets security updates for a limited
  time, so keep it current, above all before you open files you do not trust.
- The first `npm start` downloads Electron itself, so it needs a network connection.

## Built with

[Electron](https://www.electronjs.org), [CodeMirror](https://codemirror.net/5/) and
[marked](https://marked.js.org), each under its own MIT license.

## License

[MIT](LICENSE). It comes as it is, with no warranty.
