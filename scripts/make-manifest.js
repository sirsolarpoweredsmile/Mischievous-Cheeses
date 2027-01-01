// Writes manifest.json for the files in game/. Usage: node scripts/make-manifest.js <base url>
const fs = require('fs');
const path = require('path');
const { idFor, sha, listFiles } = require('../app/updater');

const dir = path.join(__dirname, '..', 'game');
const base = process.argv[2];
if (!base || !base.endsWith('/')) throw new Error('Give the base URL, ending with /');

// Refuse to publish a game whose script does not even parse.
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(code);

const files = listFiles(dir).map((p) => ({ path: p, sha256: sha(fs.readFileSync(path.join(dir, p))) }));
fs.writeFileSync(path.join(__dirname, '..', 'manifest.json'), JSON.stringify({ version: idFor(files), base, files }, null, 2));
console.log('Version', idFor(files));
