const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { createUpdater } = require('./updater');

const NAME = 'Mischiveous Cheeses';
const CHECK_EVERY = 30 * 60 * 1000;
const PROBATION_MS = Number(!app.isPackaged && process.env.MC_PROBATION_MS) || 8000;

// A fixed data folder and a fixed address (game://app) keep saves through every update and reinstall.
app.setName(NAME);
app.setPath('userData', (!app.isPackaged && process.env.MC_USER_DATA) || path.join(app.getPath('appData'), NAME));
protocol.registerSchemesAsPrivileged([
  { scheme: 'game', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const config = require('./config.json');
const manifestUrl = (!app.isPackaged && process.env.MC_MANIFEST_URL) || config.manifestUrl;
const seedDir = app.isPackaged ? path.join(process.resourcesPath, 'seed') : path.join(__dirname, '..', 'game');
const backupFile = () => path.join(app.getPath('userData'), 'save-backup.json');

let win, updater, activeDir, probation = false, restore = null, checking = null;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.mp3': 'audio/mpeg', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function serve(request) {
  const rel = decodeURIComponent(new URL(request.url).pathname).slice(1) || 'index.html';
  const file = path.resolve(activeDir, rel);
  if (!file.startsWith(activeDir + path.sep)) return new Response('', { status: 403 });
  let data;
  try { data = fs.readFileSync(file); } catch { return new Response('', { status: 404 }); }
  const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') || '');
  if (!range) return new Response(data, { headers });
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
  if (start > end) return new Response('', { status: 416 });
  headers['content-range'] = `bytes ${start}-${end}/${data.length}`;
  return new Response(data.subarray(start, end + 1), { status: 206, headers });
}

const log = (text) => {
  console.log(text);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'update.log'), `${new Date().toISOString()} ${text}\n`); } catch {}
};

// Load a version. A new one must run for a few seconds without script errors, or the old one comes back.
function loadGame() {
  const next = updater.startup();
  activeDir = updater.dirOf(next.id);
  probation = next.probation;
  log(`Loading ${next.id}${probation ? ' (new)' : ''}`);

  if (probation) watch();
  win.loadURL('game://app/index.html').catch(() => {});
}

function watch() {
  const wc = win.webContents;
  let done = false, timer = null;
  const end = (ok, why) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    wc.off('console-message', onConsole).off('render-process-gone', onGone).off('did-finish-load', onLoad);
    if (ok) {
      updater.confirm();
      probation = false;
      log('New version works.');
      return;
    }
    log(`New version failed (${why}). Going back.`);
    updater.reject();
    try { restore = JSON.parse(fs.readFileSync(backupFile(), 'utf8')); } catch {}
    setImmediate(loadGame);
  };
  const onConsole = (event) => {
    if (event.level === 'error' && /Uncaught/.test(event.message)) end(false, event.message);
  };
  const onGone = () => end(false, 'the game crashed');
  const onLoad = () => {
    timer = setTimeout(async () => {
      const ok = await wc.executeJavaScript('!!document.querySelector("canvas")').catch(() => false);
      end(ok, 'no game screen');
    }, PROBATION_MS);
  };
  wc.on('console-message', onConsole).on('render-process-gone', onGone).on('did-finish-load', onLoad);
}

function checkForUpdates() {
  if (!manifestUrl) return Promise.resolve('unset');
  if (probation) return Promise.resolve('busy');
  checking ||= updater.check(manifestUrl)
    .then((result) => {
      if (result === 'ready') win.setTitle(`${NAME} (update ready: reopen to apply)`);
      return result;
    })
    .catch((error) => { log(`Update check failed: ${error.message}`); return 'failed'; })
    .finally(() => { checking = null; });
  return checking;
}

function menu() {
  const say = (message, buttons = ['OK']) => dialog.showMessageBox(win, { title: NAME, message, buttons, cancelId: buttons.length - 1 });
  const checkNow = async () => {
    const result = await checkForUpdates();
    if (result === 'ready') {
      const { response } = await say('An update is ready. Restart the game now? The run in progress will be lost.', ['Restart now', 'Later']);
      if (response === 0) loadGame();
      return;
    }
    say({
      current: 'You have the latest version.',
      skipped: 'The newest version failed here before, so it was skipped. Upload a fixed one.',
      failed: 'Could not check. Are you online? Your installed version still works.',
      unset: 'No update address is set in this build.',
      busy: 'The game is still checking the last update. Try again in a few seconds.',
    }[result]);
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: 'Game',
    submenu: [
      { label: 'Check for updates', click: checkNow },
      { label: 'Go back to previous version', click: () => (updater.rollback() ? loadGame() : say('There is no previous version yet.')) },
      { label: 'Open data folder', click: () => shell.openPath(app.getPath('userData')) },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      { role: 'quit' },
    ],
  }]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    updater = createUpdater({ dataDir: app.getPath('userData'), seedDir, fetch: (url, init) => net.fetch(url, init) });
    protocol.handle('game', serve);
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    ipcMain.on('boot', (event) => { event.returnValue = { restore, backup: probation }; restore = null; });
    ipcMain.on('backup', (_event, data) => fs.writeFileSync(backupFile(), JSON.stringify(data)));

    win = new BrowserWindow({
      width: 1100, height: 850, title: NAME, autoHideMenuBar: true, backgroundColor: '#000000',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.on('page-title-updated', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('game://app/')) event.preventDefault(); });

    menu();
    loadGame();
    setTimeout(checkForUpdates, PROBATION_MS + 2000);
    setInterval(checkForUpdates, CHECK_EVERY);
  });
}
