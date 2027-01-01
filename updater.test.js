const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdater, idFor, sha } = require('../app/updater');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-'));
  const seedDir = path.join(root, 'seed');
  fs.mkdirSync(seedDir);
  fs.writeFileSync(path.join(seedDir, 'index.html'), 'v1');

  let served = {};
  let damaged = false;
  const fetch = async (url) => {
    const name = url.split('/').pop();
    if (name === 'manifest.json') {
      const files = Object.entries(served).map(([p, t]) => ({ path: p, sha256: sha(Buffer.from(t)) }));
      return new Response(JSON.stringify({ version: idFor(files), base: 'https://x/', files }));
    }
    return new Response(damaged ? 'broken' : served[name]);
  };
  const make = () => createUpdater({ dataDir: path.join(root, 'data'), seedDir, fetch });
  const read = (u, id) => fs.readFileSync(path.join(u.dirOf(id), 'index.html'), 'utf8');
  const url = 'https://x/manifest.json';

  let u = make();
  const first = u.startup();
  assert.strictEqual(read(u, first.id), 'v1');

  served = { 'index.html': 'v2' };
  damaged = true;
  await assert.rejects(u.check(url));
  assert.strictEqual(u.state.pending, null);

  damaged = false;
  assert.strictEqual(await u.check(url), 'ready');
  u = make();
  let next = u.startup();
  assert.ok(next.probation && read(u, next.id) === 'v2');
  u.confirm();

  served = { 'index.html': 'v3' };
  await u.check(url);
  u.startup();
  u.reject();
  assert.strictEqual(read(u, u.startup().id), 'v2');
  assert.strictEqual(await u.check(url), 'skipped');

  assert.ok(u.rollback());
  assert.strictEqual(read(u, u.state.current), 'v1');

  fs.writeFileSync(path.join(u.dirOf(u.state.current), 'index.html'), 'corrupt');
  assert.strictEqual(read(u, make().startup().id), 'v1');

  fs.rmSync(root, { recursive: true, force: true });
  console.log('Updater tests passed.');
})().catch((error) => { console.error(error); process.exit(1); });
