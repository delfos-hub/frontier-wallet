/* A cold start with a token held in hand and in a pool (#135 review 7). The
   wallet opens on its saved list, twelve hours old; the pool has moved since.
   The shipped tokens.js, defi.js and defi-parse.js, a fresh pair of modules at
   each start over the same storage; the node and the market are stand-ins.

       node tests/deficold.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const ME = 'terra1' + 'm'.repeat(38), TOK = 'terra1tok', PAIR = 'terra1pair';
const real = setTimeout, clock = Date.now;
let skew = 0; Date.now = () => clock() + skew;
globalThis.setTimeout = (f, ms, ...a) => real(f, (ms || 0) / 50, ...a);
globalThis.setInterval = () => 0;
console.warn = () => {};
const wait = async (f, ms = 4000) => { const t = clock(); while (clock() - t < ms) { if (f()) return true; await new Promise(r => real(r, 5)); } return false; };
const rest = (ms = 200) => new Promise(r => real(r, ms));

const store = {};
globalThis.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
const W = globalThis.W = { S: { ADDR: '', SAVED: null }, cache: {}, extra: [], asked: 0, priceHold: null, balHold: null, usd: 2, lunc: 0.00004, pair: ['250000000000', '5000000'] };
W.quote = async c => { if (c !== TOK) return null; W.asked++; const p = W.usd / W.lunc; if (W.priceHold) await W.priceHold; return { inLunc: p, depth: 1e9, hops: 1 }; };
globalThis.fetch = async url => {
  const m = /contract\/([^/]+)\/smart\/(.+)$/.exec(decodeURIComponent(String(url))) || [];
  if (m[1] === PAIR) return { ok: true, status: 200, json: async () => ({ data: { lp_tokens: '1000', share_of_pool: '0.1', asset1_amount: W.pair[0], asset2_amount: W.pair[1] } }) };
  return { ok: false, status: 500, text: async () => 'Generic error: nothing here' };
};

// a page: every element answers to everything
let on = {};
const any = () => {
  const e = { children: [], attrs: {}, cls: new Set(), style: {}, dataset: {}, hidden: false, textContent: '', innerHTML: '', offsetWidth: 0, isConnected: true, firstChild: null, nextSibling: null };
  const sub = {};
  Object.assign(e, { classList: { add: c => e.cls.add(c), remove: c => e.cls.delete(c), contains: c => e.cls.has(c), toggle(){} }, addEventListener(){}, dispatchEvent(){}, appendChild: c => c, insertBefore: c => c, remove(){}, closest: () => null,
    setAttribute: (k, v) => { e.attrs[k] = String(v); }, getAttribute: k => (k in e.attrs ? e.attrs[k] : null), querySelector: s => sub[s] || (sub[s] = any()), querySelectorAll: () => [] });
  return e;
};
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: true });
globalThis.requestAnimationFrame = () => 0;
globalThis.CustomEvent = class { constructor(t, o){ this.type = t; this.detail = o && o.detail; } };
const HELD = '1000000';                                   // one token in hand

const CHAIN = `const W = globalThis.W;
export const LCD = 'https://a.test', LCD2 = 'https://b.test', CW20 = ['${TOK}'], KNOWN_CW20 = {}, KNOWN_IBC = {}, THIN_LUNC = 0;
export const NATIVE = { uluna: { sym: 'LUNC', dec: 6 }, uusd: { sym: 'USTC', dec: 6 } };
export const amt = (r, d) => Number(r || 0) / Math.pow(10, d === undefined ? 6 : d);
export const clean = (s, n) => String(s == null ? '' : s).slice(0, n || 99), esc = String, fmt = String, usd = v => '$' + Number(v).toFixed(2), iconHTML = () => '', paintIcons = () => {}, chainLogo = async () => null;
export const prices = async () => ({ LUNC: W.lunc });
export const getJSON = async u => { if (/balances/.test(u)) { if (W.balHold) await W.balHold; return { balances: [], pagination: { next_key: null } }; } return {}; };
export const smart = async (c, m) => { if (m.token_info) return { data: { symbol: 'TOK', decimals: 6, name: 'Tok' } }; if (m.balance) { if (W.balHold) await W.balHold; return { data: { balance: c === '${TOK}' ? '${HELD}' : '0' } }; } throw Object.assign(new Error('no'), { status: 500, body: 'Generic error' }); };`;
const MARKET = `const W = globalThis.W, C = W.cache;
export const DEC = {}, knownAsset = () => null, cl8yList = async () => null, graph = async () => ({ tokens: [] }), graphReady = () => false, marketComplete = () => true, owLogo = () => null, owMarket = async () => null, txCandidates = async () => [], mapPrice = async () => null;
export const cacheGet = k => (C[k] ? JSON.parse(C[k]) : null), cacheGetStale = cacheGet, cacheSet = (k, v) => { C[k] = JSON.stringify(v); };
export const reserves = async c => (c === '${PAIR}' ? [{ key: 'native:uluna', raw: '1' }, { key: 'cw20:${TOK}', raw: '1' }] : null), poolPrice = c => W.quote(c);
export async function mapLimit(xs, n, f){ const o = []; for (let i = 0; i < xs.length; i++) o.push(await f(xs[i], i)); return o; }`;

let T = null;
async function start(){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-deficold-')), w = (f, t) => fs.writeFileSync(path.join(dir, f), t);
  for (const f of ['tokens.js', 'defi.js', 'defi-parse.js']) w(f, fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\?v=[0-9a-f]+/g, ''));
  w('package.json', '{"type":"module"}'); w('chain.js', CHAIN); w('market.js', MARKET);
  w('shell.js', `export const $ = s => document.getElementById(s.slice(1)), buzz = () => {}, go = () => {}, tap = () => {};`);
  w('state.js', `export const S = globalThis.W.S;`);
  w('tx.js', `export const dryRunSwap = async () => {}, sendSwap = async () => {};`);
  w('notify.js', `export const notify = () => {};`);
  on = {}; const here = on, els = {}, get = id => els[id] || (els[id] = any());
  globalThis.document = { getElementById: get, querySelector: s => get(s.replace('#', '')), querySelectorAll: () => [], createElement: any, documentElement: { lang: 'en' }, hidden: false,
    addEventListener(ev, fn){ (here[ev] = here[ev] || []).push(fn); }, dispatchEvent(e){ (here[e.type] || []).forEach(f => f(e)); } };
  T = await import(pathToFileURL(path.join(dir, 'tokens.js')).href);
  await import(pathToFileURL(path.join(dir, 'defi.js')).href);
  W.S.ADDR = ME; T.openWallet(ME);
}
const lock = async () => { await rest(); (on['frontier:locked'] || []).forEach(f => f({ detail: {} })); W.S.ADDR = ''; await rest(); };
const home = () => JSON.parse(store['fw:earn:home:' + ME] || '{}');
const inHand = () => { const r = T.heldTokens().find(t => t.contract === TOK); return r ? T.fiatOf(r) : null; };
const near = (a, b) => a !== null && a !== undefined && Math.abs(a - b) < 1e-6;

store['fw:earn:found:' + ME] = JSON.stringify({ at: Date.now(), swept: Date.now() + 9e9, tried: Date.now() + 9e9, left: [], list: [{ kind: 'pool', contract: PAIR }] });

for (const how of ['the balances at once', 'the balances late', 'the quote late']) {
  group('opened twelve hours later: ' + how);
  Object.assign(W, { usd: 2, pair: ['250000000000', '5000000'], priceHold: null, balHold: null });
  delete store['fw:earn:home:' + ME]; delete store['fw:perm:px:cw20:' + TOK]; delete W.cache['snap:' + ME];
  await start();
  ok('250,000 LUNC and 5 tokens at $2, one more in hand: $20 and $2', await wait(() => near(home().total, 20) && near(inHand(), 2)), JSON.stringify([home(), inHand()]));
  ok('the list is saved', await wait(() => W.cache['snap:' + ME]));
  await lock();
  // twice the tokens in the pool, at a quarter of the price
  skew += 12 * 3600e3; W.usd = 0.5; W.pair = ['125000000000', '10000000']; W.asked = 0;
  let bal, quote; const seen = [];
  if (how === 'the balances late') W.balHold = new Promise(r => { bal = r; });
  if (how === 'the quote late') W.priceHold = new Promise(r => { quote = r; });
  await start();
  const until = clock() + 700; while (clock() < until) { if (home().total !== undefined) seen.push(home().total); await rest(10); }
  ok('the position is $10, never $25', near(home().total, 10) && !seen.some(v => v > 20.0001), JSON.stringify([home(), [...new Set(seen)]]));
  ok('the market was asked about the token', W.asked > 0);
  if (how === 'the quote late') ok('marked as an estimate until the quote comes', home().est === true && home().low === true, JSON.stringify(home()));
  W.balHold = null; W.priceHold = null; if (bal) bal(); if (quote) quote();
  ok('and the token in hand $0.50, once read', await wait(() => near(inHand(), 0.5)), inHand());
  let good = true;
  for (const min of [4, 11]) { await lock(); skew += min * 60e3; await start(); await rest(500); if (!near(home().total, 10) || !near(inHand(), 0.5)) good = false; }
  ok('the same after 4 and 11 more minutes', good, JSON.stringify([home(), inHand()]));
  await lock();
}

group('the page stays open, the list is not read again');
{
  // the pool behind the row in hand was read half an hour ago
  await start(); await rest(500);
  skew += 1800e3; W.usd = 0.25; W.pair = ['62500000000', '10000000'];           // $2.50 a side
  const seen = []; (on['frontier:refresh'] || []).slice(-1).forEach(f => f({ detail: {} }));
  const until = clock() + 700; while (clock() < until) { seen.push(home().total); await rest(10); }
  ok('a refresh of the positions: $5, with a price of today', near(home().total, 5) && !seen.some(v => v > 10.0001), JSON.stringify([home(), [...new Set(seen)]]));
}
report();
process.exit(0);
