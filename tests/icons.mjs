/* Token logos after a failed load (chain.js iconHTML / paintIcons).

   One failed load used to be stored as a miss: a local file that had worked
   was not tried for 3 days, a remote url for 7, and the logo stayed gone
   after the network came back. Each "open" below is a fresh import of the
   shipped chain.js over the same localStorage.

       node tests/icons.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (detail ? '\n       ' + detail : '')); } };

const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
// the network: which urls exist, whether anything answers, and what was asked
// html: a missing file answered with 200 and index.html, as Cloudflare Pages does
const net = { up: true, html: false, files: new Set(), loads: [], heads: [] };
globalThis.Image = class {
  set src(u) { this._s = u; net.loads.push(u); setTimeout(() => (net.up && net.files.has(u) ? this.onload() : this.onerror()), 1); }
  get src() { return this._s; }
};
globalThis.fetch = async (u, init) => {
  net.heads.push(u + ' ' + (init && init.method));
  if (!net.up) throw new TypeError('Failed to fetch');
  const has = net.files.has(u);
  if (!net.html) return { status: has ? 200 : 404, ok: has };
  const type = has ? 'image/png' : 'text/html; charset=utf-8';
  return { status: 200, ok: true, headers: { get: k => (k.toLowerCase() === 'content-type' ? type : null) } };
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
fs.writeFileSync(path.join(dir, 'shell.js'), 'export const $ = () => null;');
const src = fs.readFileSync(path.resolve('assets/js/chain.js'), 'utf8').replace(/\?v=[0-9a-f]+/g, '');
let opens = 0;
async function open() {
  const f = path.join(dir, 'chain-' + (++opens) + '.js');
  fs.writeFileSync(f, src);
  return import(pathToFileURL(f).href);
}
const wait = ms => new Promise(r => setTimeout(r, ms));
// one row drawn and painted: the candidates and the image it ends with
async function draw(mod, t) {
  const html = mod.iconHTML(t);
  const cands = (html.match(/data-icons="([^"]*)"/) || [])[1].replace(/&amp;/g, '&');
  let shown = null;
  const el = { getAttribute: a => (a === 'data-icons' ? cands : a === 'data-sym' ? t.sym : ''), set textContent(v) {},
    removeAttribute() {}, classList: { remove() {}, add() {} }, appendChild: img => { shown = img.src; } };
  mod.paintIcons({ querySelectorAll: () => [el] });
  await wait(40);
  return { cands: cands ? cands.split('|') : [], shown };
}
const settle = () => wait(600);                          // the stores are written after 500 ms

const JURIS = 'assets/tokens/JURIS.png';
const CID = 'QmLogo';
const IPFS_URL = 'https://ipfs.io/ipfs/' + CID, DWEB_URL = 'https://dweb.link/ipfs/' + CID;

console.log('a local logo that worked');
{
  net.files = new Set([JURIS]);
  let m = await open();
  ok('it loads', (await draw(m, { sym: 'JURIS' })).shown === JURIS);
  await settle();
  net.up = false;                                        // no signal for a moment
  ok('no network: no image, as expected', (await draw(m, { sym: 'JURIS' })).shown === null);
  await settle();
  net.up = true;
  let r = await draw(m, { sym: 'JURIS' });
  ok('the network is back: the same open shows it again', r.shown === JURIS, JSON.stringify(r));
  m = await open();
  ok('and so does the next open', (await draw(m, { sym: 'JURIS' })).shown === JURIS);
  // the image fails while the server still has the file (a tab in the background)
  net.files.delete(JURIS); net.heads.length = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => { net.heads.push(u); return { status: 200 }; };
  m = await open();
  await draw(m, { sym: 'JURIS' }); await settle();
  globalThis.fetch = realFetch; net.files.add(JURIS);
  m = await open();
  ok('an image that failed while the server answered 200 is not a miss', (await draw(m, { sym: 'JURIS' })).shown === JURIS);
}

console.log('a local file that is really missing');
{
  net.files = new Set(); net.heads.length = 0;
  let m = await open();
  let r = await draw(m, { sym: 'NOPE' });
  ok('every candidate fails: a placeholder', r.shown === null && r.cands.length === 3, JSON.stringify(r));
  await settle();
  ok('the server is asked once per candidate', net.heads.length === 3, JSON.stringify(net.heads));
  m = await open(); net.loads.length = 0;
  r = await draw(m, { sym: 'NOPE' });
  ok('404 on each: remembered, the next open asks for nothing', r.cands.length === 0 && net.loads.length === 0, JSON.stringify(r));
  // nothing answers: no miss
  net.up = false; net.heads.length = 0;
  m = await open();
  await draw(m, { sym: 'OTHER' }); await settle();
  net.up = true;
  m = await open();
  ok('no answer from the server: nothing remembered, searched again', (await draw(m, { sym: 'OTHER' })).cands.length === 3);
}

console.log('a host that answers a missing file with 200 and index.html (Cloudflare Pages)');
{
  net.html = true; net.files = new Set(['assets/tokens/LUNC.png']); net.heads.length = 0;
  let m = await open();
  await draw(m, { sym: 'CFMISS' }); await settle();
  m = await open(); net.loads.length = 0;
  let r = await draw(m, { sym: 'CFMISS' });
  ok('200 text/html for each candidate: remembered as a miss', r.cands.length === 0 && net.loads.length === 0, JSON.stringify(r));
  // the image failed, but the server has the file as an image: not a miss
  net.files.delete('assets/tokens/LUNC.png');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, ok: true, headers: { get: () => 'image/png' } });
  m = await open();
  await draw(m, { sym: 'LUNC' }); await settle();
  globalThis.fetch = realFetch; net.files.add('assets/tokens/LUNC.png');
  m = await open();
  ok('200 image/png: not a miss, the logo shows on the next open', (await draw(m, { sym: 'LUNC' })).shown === 'assets/tokens/LUNC.png');
  // a 503 proves nothing
  globalThis.fetch = async () => ({ status: 503, ok: false, headers: { get: () => 'text/html' } });
  m = await open();
  await draw(m, { sym: 'CF503' }); await settle();
  globalThis.fetch = realFetch;
  m = await open();
  ok('a 503 is not a miss: searched again', (await draw(m, { sym: 'CF503' })).cands.length === 3);
  net.html = false;
}

console.log('a remote logo (marketing_info on IPFS)');
{
  net.files = new Set([IPFS_URL]);
  let m = await open();
  ok('it loads from ipfs.io', (await draw(m, { sym: 'ZZZ', logo: IPFS_URL })).shown === IPFS_URL);
  net.up = false;
  await draw(m, { sym: 'ZZZ', logo: IPFS_URL });
  net.up = true; net.loads.length = 0;
  let r = await draw(m, { sym: 'ZZZ', logo: IPFS_URL });
  ok('after a failure it is not asked again in the same open', !net.loads.includes(IPFS_URL), JSON.stringify(net.loads));
  await settle();
  m = await open();
  r = await draw(m, { sym: 'ZZZ', logo: IPFS_URL });
  ok('the next open tries it again and it shows', r.shown === IPFS_URL, JSON.stringify(r));
  await settle();
  ok('a load that worked clears its failures', !JSON.parse(store.get('fw:icons:fails') || '{}')[IPFS_URL], store.get('fw:icons:fails'));
}

console.log('ipfs.io down, dweb.link up');
{
  net.files = new Set([DWEB_URL]);
  const m = await open();
  const r = await draw(m, { sym: 'YYY', logo: IPFS_URL });
  ok('the second gateway is tried and shows the logo', r.shown === DWEB_URL && r.cands[1] === DWEB_URL, JSON.stringify(r));
  await settle();
}

console.log('a remote url that is really gone');
{
  const GONE = 'https://free-host.test/ltk.png';
  net.files = new Set();
  for (let k = 1; k <= 3; k++) {
    const m = await open(); net.loads.length = 0;
    await draw(m, { sym: 'LTK', logo: GONE }); await draw(m, { sym: 'LTK', logo: GONE });
    ok('open ' + k + ': asked once, not on every render', net.loads.filter(u => u === GONE).length === 1, JSON.stringify(net.loads));
    await settle();
  }
  const m = await open();
  ok('after failing on 3 opens it is dead: not asked', !(await draw(m, { sym: 'LTK', logo: GONE })).cands.includes(GONE));
}

console.log('the misses stored by the previous version');
{
  store.clear();
  store.set('fw:icons', JSON.stringify({ JURIS: -Date.now() }));
  store.set('fw:icons:dead', JSON.stringify({ [IPFS_URL]: Date.now() }));
  net.files = new Set([JURIS, IPFS_URL]);
  const m = await open();
  ok('are dropped: the old keys are gone', !store.has('fw:icons') && !store.has('fw:icons:dead'));
  ok('a logo stuck as a miss shows again', (await draw(m, { sym: 'JURIS' })).shown === JURIS);
  ok('a url stuck as dead shows again', (await draw(m, { sym: 'ZZZ', logo: IPFS_URL })).shown === IPFS_URL);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
