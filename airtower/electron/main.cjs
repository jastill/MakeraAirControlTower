const { app, BrowserWindow, dialog, shell, session } = require('electron');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

let win, server;
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function open() {
  win = new BrowserWindow({ width: 1360, height: 860, minWidth: 700, minHeight: 560, title: 'Airtower', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const home = new URL(server.url).origin;
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== home) e.preventDefault(); });
  win.on('close', (e) => {
    if (!server.app.running) return;
    const pick = dialog.showMessageBoxSync(win, { type: 'warning', message: 'A job is running', detail: 'The machine keeps cutting after Airtower closes, and you will not be able to stop it from here.', buttons: ['Keep Airtower open', 'Close anyway'], defaultId: 0, cancelId: 0 });
    if (pick === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
  void win.loadURL(server.url);
}
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
  try { const { start } = await import(pathToFileURL(join(__dirname, '../dist/server.mjs')).href); server = await start(); }
  catch (e) { dialog.showErrorBox('Airtower could not start', e && e.code === 'EADDRINUSE' ? 'Another copy of Airtower, or another program, is using port 4319. Close it and try again.' : String((e && e.stack) || e)); return app.quit(); }
  open(); app.on('activate', () => { if (!win) open(); });
});
app.on('window-all-closed', () => { if (server) { server.close(); server.app.close(); } app.quit(); });
