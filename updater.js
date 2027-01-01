// Keeps game versions in <userData>/versions/<id>. No Electron code here, so it can be tested with plain Node.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const safePath = (p) => typeof p === 'string' && /^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(p);
const idFor = (files) =>
  sha(files.map((f) => `${f.path}:${f.sha256}`).sort().join('\n')).slice(0, 16);

function listFiles(dir, prefix = '') {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? listFiles(dir, rel) : [rel];
  });
}

function createUpdater({ dataDir, seedDir, fetch }) {
  const versions = path.join(dataDir, 'versions');
  const stateFile = path.join(dataDir, 'update-state.json');
  const dirOf = (id) => path.join(versions, id);
  fs.mkdirSync(versions, { recursive: true });

  let state = { current: null, previous: null, pending: null, tries: 0, bad: [] };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch {}
  const save = () => {
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };

  function intact(id) {
    if (!id) return false;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dirOf(id), '.manifest.json'), 'utf8'));
      return m.files.every((f) => sha(fs.readFileSync(path.join(dirOf(id), f.path))) === f.sha256);
    } catch { return false; }
  }

  function finish(tmp, id, files) {
    fs.writeFileSync(path.join(tmp, '.manifest.json'), JSON.stringify({ version: id, files }));
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    fs.renameSync(tmp, dirOf(id));
  }

  // The copy of the game shipped inside the installer: used on first run and as a last resort.
  function installSeed() {
    const files = listFiles(seedDir).map((p) => ({ path: p, sha256: sha(fs.readFileSync(path.join(seedDir, p))) }));
    const id = idFor(files);
    if (!intact(id)) {
      const tmp = `${dirOf(id)}.partial`;
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.cpSync(seedDir, tmp, { recursive: true });
      finish(tmp, id, files);
    }
    return id;
  }

  function prune(seed) {
    const keep = new Set([state.current, state.previous, state.pending, seed]);
    for (const name of fs.readdirSync(versions)) {
      if (!keep.has(name)) fs.rmSync(dirOf(name), { recursive: true, force: true });
    }
  }

  let seed;

  return {
    get state() { return state; },
    dirOf,

    // Decide which version to run. probation = a new version that has not proved it works yet.
    startup() {
      seed = installSeed();
      if (state.pending && (state.tries >= 2 || !intact(state.pending))) this.reject();
      if (!intact(state.current)) state.current = intact(state.previous) ? state.previous : seed;
      let result = { id: state.current, probation: false };
      if (state.pending) {
        state.tries += 1;
        result = { id: state.pending, probation: true };
      }
      save();
      prune(seed);
      return result;
    },

    confirm() {
      if (!state.pending) return;
      state.previous = state.current;
      state.current = state.pending;
      state.pending = null;
      state.tries = 0;
      save();
    },

    reject() {
      if (!state.pending) return;
      state.bad = [...state.bad, state.pending].slice(-20);
      state.pending = null;
      state.tries = 0;
      save();
    },

    rollback() {
      if (!intact(state.previous) || state.previous === state.current) return false;
      state.bad = [...state.bad, state.current].slice(-20);
      state.current = state.previous;
      state.previous = null;
      state.pending = null;
      save();
      return true;
    },

    // Returns 'ready', 'current' or 'skipped'. Throws when offline or when a download is damaged.
    async check(manifestUrl) {
      const get = async (url) => {
        const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(120000) });
        if (!res.ok) throw new Error(`${res.status} for ${url}`);
        return Buffer.from(await res.arrayBuffer());
      };
      const m = JSON.parse((await get(manifestUrl)).toString('utf8'));
      const valid = Array.isArray(m.files) && typeof m.base === 'string' &&
        m.files.every((f) => safePath(f.path) && /^[a-f0-9]{64}$/.test(f.sha256)) &&
        m.files.some((f) => f.path === 'index.html') && m.version === idFor(m.files);
      if (!valid) throw new Error('The update list is not valid.');
      if (m.version === state.current) { state.pending = null; save(); return 'current'; }
      if (state.bad.includes(m.version)) return 'skipped';
      if (m.version === state.pending && intact(m.version)) return 'ready';

      const tmp = `${dirOf(m.version)}.partial`;
      fs.rmSync(tmp, { recursive: true, force: true });
      try {
        for (const f of m.files) {
          // Reuse unchanged files (the music) instead of downloading them again.
          let buf = null;
          try {
            const local = fs.readFileSync(path.join(dirOf(state.current), f.path));
            if (sha(local) === f.sha256) buf = local;
          } catch {}
          if (!buf) buf = await get(new URL(f.path, m.base).href);
          if (sha(buf) !== f.sha256) throw new Error(`${f.path} arrived damaged.`);
          fs.mkdirSync(path.dirname(path.join(tmp, f.path)), { recursive: true });
          fs.writeFileSync(path.join(tmp, f.path), buf);
        }
        finish(tmp, m.version, m.files);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      state.pending = m.version;
      state.tries = 0;
      save();
      return 'ready';
    },
  };
}

module.exports = { createUpdater, idFor, sha, listFiles };
