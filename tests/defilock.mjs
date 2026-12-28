/* Locked while the last resort waits (#135 review 5): both nodes of the DeFi
   screen answer 429, so each read falls back to the wallet's own reader, and
   waits there for a free slot. The shipped defi.js and chain.js, smart(),
   getJSON and the queue included; only fetch is a stand-in.

       node tests/defilock.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-defilock-'));
for (const f of ['defi.js', 'defi-parse.js', 'chain.js']) fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\?v=[0-9a-f]+/g, ''));
const w = (f, t) => fs.writeFileSync(path.join(dir, f), t);
w('package.json', '{"type":"module"}');
w('market.js', `export const DEC = {}, knownAsset = () => null, reserves = async () => null, txCandidates = async () => [], mapPrice = async () => null, poolPrice = async () => null;
export const mapLimit = async (l, n, f) => { const out = []; let i = 0; await Promise.all(Array.from({ length: Math.min(n, l.length) }, async () => { while (i < l.length) { const k = i++; out[k] = await f(l[k], k); } })); return out; };`);
w('shell.js', `export const $ = s => document.getElementById(s.slice(1)), buzz = () => {}, go = () => {}, tap = () => {};`);
w('state.js', `export const S = { ADDR: 'terra1locked', SAVED: null };`);
w('tokens.js', `export const fiatOf = t => (t.denom === 'uluna' ? 0.00004 * t.v : null), fiatNow = t => fiatOf(t), heldTokens = () => [], refreshBalances = () => {}, tokKey = t => t.denom || t.contract, setExtraUsd = () => {};`);
w('tx.js', `export const dryRunSwap = async () => {}, sendSwap = async () => {};`);
w('notify.js', `export const notify = () => {};`);
const store = {}, on = {}, els = {};
const el = id => els[id] || (els[id] = { id, textContent: '', innerHTML: '', hidden: false, dataset: {}, classList: { add(){}, remove(){}, contains: () => false, toggle(){} }, addEventListener(){}, querySelectorAll: () => [], querySelector: () => null });
globalThis.document = { getElementById: el, querySelector: s => el(s.replace('#', '')), querySelectorAll: () => [], documentElement: { lang: 'en' }, addEventListener(ev, fn){ (on[ev] = on[ev] || []).push(fn); }, dispatchEvent(){} };
globalThis.window = globalThis; globalThis.location = { search: '' };
globalThis.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
globalThis.setInterval = () => 0;
console.warn = () => {};
const rest = ms => new Promise(r => setTimeout(r, ms));

let free, locked = false, held = 0; const hold = new Promise(r => { free = r; });
const asked = [], after = [];
globalThis.fetch = async url => {
  const u = String(url);
  if (/busy/.test(u)) { held++; await hold; return { ok: true, status: 200, json: async () => ({ busy: 1 }) }; }
  const m = /\/smart\/(.+)$/.exec(decodeURIComponent(u)), msg = m ? Buffer.from(m[1], 'base64').toString() : u;
  if (/terra1locked/.test(msg)) (locked ? after : asked).push(msg);
  return { ok: false, status: 429, text: async () => 'slow down' };
};
const chain = await import(pathToFileURL(path.join(dir, 'chain.js')).href);
const busy = Array.from({ length: 24 }, (_, i) => chain.getJSON('https://x/busy' + i, 60000, 1).catch(() => {}));
await rest(1500);
await import(pathToFileURL(path.join(dir, 'defi.js')).href);
const fire = ev => (on[ev] || []).forEach(f => f({ detail: {} }));

group('both nodes busy, every slot taken, then a lock');
const slots = held;
fire('frontier:wallet'); await rest(1500);
ok('the nodes were asked about the wallet, and the rest waits for a slot', asked.length > 0 && slots > 0 && held === slots, asked.length + ' asked, ' + held + ' of ' + slots + ' held');
locked = true; fire('frontier:locked'); free(); await Promise.all(busy); await rest(3000);
ok('nothing with its address leaves after the lock', after.length === 0, after.join(' '));
ok('the queue still works', (await Promise.all(Array.from({ length: 12 }, () => chain.getJSON('https://x/busy', 5000, 1)))).length === 12);
report();
process.exit(0);
