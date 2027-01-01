// Runs before the game's own script. Backs up saves before a new version, restores them after a rollback.
const { ipcRenderer } = require('electron');
const KEYS = ['stats', 'opts', 'bestLevel'];

try {
  const boot = ipcRenderer.sendSync('boot');
  if (boot.restore) {
    for (const k of KEYS) if (typeof boot.restore[k] === 'string') localStorage.setItem(k, boot.restore[k]);
  }
  if (boot.backup) {
    ipcRenderer.send('backup', Object.fromEntries(KEYS.map((k) => [k, localStorage.getItem(k)])));
  }
} catch {}
