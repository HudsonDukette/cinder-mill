/*
 * Checks the itch zip: it exists, holds only the player files at the zip root,
 * and every file inside matches the file in the repo. Prints the sha256 and byte size.
 * Run: node tools/verify.mjs
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ZIP = path.join(ROOT, 'cinder-mill-itch.zip');
const EXPECTED = ['index.html', 'js/engine.js', 'js/game.js', 'style.css'];

let ok = true;
function check(name, cond, detail = '') {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  -- ' + detail : ''));
  if (!cond) ok = false;
}

check('zip exists', fs.existsSync(ZIP));
if (!fs.existsSync(ZIP)) process.exit(1);

const listing = execFileSync('unzip', ['-Z1', ZIP], { encoding: 'utf8' }).split('\n').map((s) => s.trim()).filter((s) => s && !s.endsWith('/'));
check('zip holds exactly the player files at the root', JSON.stringify(listing.slice().sort()) === JSON.stringify(EXPECTED.slice().sort()), listing.join(', '));

const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'cinder-zip-'));
execFileSync('unzip', ['-q', ZIP, '-d', tmp]);
for (const f of EXPECTED) {
  const a = fs.readFileSync(path.join(ROOT, f));
  const b = fs.readFileSync(path.join(tmp, f));
  check(`zip copy of ${f} matches the repo file`, a.equals(b), `${b.length} bytes`);
}
fs.rmSync(tmp, { recursive: true, force: true });

const buf = fs.readFileSync(ZIP);
const sha = crypto.createHash('sha256').update(buf).digest('hex');
check('zip is under 1 MB (small enough for itch)', buf.length < 1024 * 1024, `${buf.length} bytes`);
console.log(`\nsha256: ${sha}\nbytes:  ${buf.length}`);
process.exit(ok ? 0 : 1);
