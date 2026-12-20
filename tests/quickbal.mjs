/* Balances: the full loader, the quick read after a transaction, the
   discovery sweep and staking's LUNC (assets/js/tokens.js, #91).

   This runs the shipped tokens.js itself - loadBalances, quickBalances,
   refreshBalances, openWallet, renderTokens - against a simulated node whose
   every answer waits until the test releases it, so answers can arrive in any
   order. Only what tokens.js talks to is replaced: chain.js (the node),
   market.js (storage and pools: none here), shell.js, and a small page.
   stake.js's delegation limit is lifted from the shipped file and reads the
   module's own luncRaw().

       node tests/quickbal.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve('assets/js');
const src = fs.readFileSync(path.join(SRC, 'tokens.js'), 'utf8');
const defi = fs.readFileSync(path.join(SRC, 'defi.js'), 'utf8');
const stake = fs.readFileSync(path.join(SRC, 'stake.js'), 'utf8');
const fnOf = (s, head) => { const i = s.indexOf(head); let d = 0; for (let j = s.indexOf('{', i); j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}' && --d === 0) return s.slice(i, j + 1); } };
const A = 'terra1' + 'a'.repeat(38), B = 'terra1' + 'b'.repeat(38);
const LTK = 'terra1ltk', JUR = 'terra1jur', NEW = 'terra1new', XYZ = 'terra1xyz';
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };

/* ---------------- the outside world ---------------- */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bal-'));
fs.writeFileSync(path.join(dir, 'chain.js'), `
const N = () => globalThis.__N;
export const CW20 = [], KNOWN_CW20 = {}, KNOWN_IBC = {}, LCD = 'L', THIN_LUNC = 0;
export const NATIVE = { uluna: { sym: 'LUNC', dec: 6 }, uusd: { sym: 'USTC', dec: 6 } };
export const amt = (raw, dec) => Number(raw || 0) / Math.pow(10, dec);
export const chainLogo = async (c, mkt) => (globalThis.__LOGO ? globalThis.__LOGO(c, mkt) : null);
export const clean = (s, n) => s == null ? s : String(s).slice(0, n || 99);
export const esc = s => String(s);
export const fmt = n => String(n);
export const usd = n => '$' + n;
export const iconHTML = () => '';
export const paintIcons = () => {};
export const prices = async () => ({});
export const getJSON = (url) => N().ask('bank', url);
export const smart = (c, q) => N().ask(Object.keys(q)[0], c);
`);
fs.writeFileSync(path.join(dir, 'market.js'), `
const C = () => globalThis.__CACHE;
export const DEC = {};
export const cacheGet = k => { const e = C().get(k); return e && !e.expired ? e.v : null; };
export const cacheGetStale = k => { const e = C().get(k); return e ? e.v : null; };
export const cacheSet = (k, v) => { C().set(k, { v }); };
export const cl8yList = async () => null;
export const graph = async () => ({ tokens: [] });
export const graphReady = () => false;
export const knownAsset = k => (globalThis.__ASSETS || {})[k] || null;
export async function mapLimit(xs, n, f){
  const out = new Array(xs.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k], k); } }));
  return out;
}
export const mapPrice = async () => null;
export const marketComplete = () => true;
export const owLogo = c => (globalThis.__OWLOGO || {})[c] || null;
export const owMarket = () => globalThis.__OW || Promise.resolve(null);
export const poolPrice = async () => null;
export const txCandidates = async () => globalThis.__TXC || [];
`);
fs.writeFileSync(path.join(dir, 'shell.js'), `
export const $ = s => document.getElementById(s.replace('#', ''));
export const go = () => {};
`);

// a page just big enough for the list: rows are real children, anything else
// a sub-element made on first use
function el(tag){
  const e = { tagName: tag, children: [], parent: null, attrs: {}, cls: new Set(), style: {}, dataset: {}, hidden: false, _t: '', _sub: {}, isConnected: true };
  e.classList = { add: x => e.cls.add(x), remove: x => e.cls.delete(x), toggle: (x, on) => { if (on === undefined ? !e.cls.has(x) : on) e.cls.add(x); else e.cls.delete(x); }, contains: x => e.cls.has(x) };
  Object.defineProperties(e, {
    className: { get: () => [...e.cls].join(' '), set: v => { e.cls = new Set(String(v).split(' ').filter(Boolean)); } },
    textContent: { get: () => e._t, set: v => { e._t = String(v); } },
    innerHTML: { get: () => e._h || '', set: v => { e.children = []; e._sub = {}; e._h = v; } },
    outerHTML: { get: () => '', set: () => {} },
    firstChild: { get: () => e.children[0] || null },
    nextSibling: { get: () => { const p = e.parent; return p ? p.children[p.children.indexOf(e) + 1] || null : null; } },
    offsetWidth: { get: () => 0 }
  });
  e.querySelector = sel => {
    if (/^li\./.test(sel)) return e.children.find(c => c.cls.has(sel.slice(3))) || null;
    return e._sub[sel] || (e._sub[sel] = el('x'));
  };
  e.querySelectorAll = sel => sel === 'li.row[data-k]' ? e.children.filter(c => c.cls.has('row') && c.attrs['data-k']) : [];
  e.appendChild = c => { c.remove(); c.parent = e; e.children.push(c); return c; };
  e.insertBefore = (c, ref) => { c.remove(); c.parent = e; const i = ref ? e.children.indexOf(ref) : -1; e.children.splice(i < 0 ? e.children.length : i, 0, c); return c; };
  e.remove = () => { if (e.parent) { e.parent.children.splice(e.parent.children.indexOf(e), 1); e.parent = null; } };
  e.setAttribute = (k, v) => { e.attrs[k] = String(v); };
  e.getAttribute = k => k in e.attrs ? e.attrs[k] : null;
  e.addEventListener = () => {};
  e.closest = () => null;
  return e;
}
const PAGE = new Map();
globalThis.document = { getElementById: id => PAGE.get(id) || (PAGE.set(id, el('div')), PAGE.get(id)), createElement: el,
  addEventListener(){}, dispatchEvent(){}, hidden: false };
globalThis.localStorage = { getItem: () => null, setItem(){} };
globalThis.matchMedia = () => ({ matches: true });
globalThis.requestAnimationFrame = () => 0;
globalThis.CustomEvent = class { constructor(t, o){ this.type = t; this.detail = o && o.detail; } };
// timers that run only when the test moves the clock
let NOW = 0; const TIMERS = [];
globalThis.setTimeout = (f, ms) => { TIMERS.push({ at: NOW + (ms || 0), f }); return TIMERS.length; };
globalThis.setInterval = () => 0;
const tick = async ms => { NOW += ms; TIMERS.sort((a, b) => a.at - b.at); while (TIMERS.length && TIMERS[0].at <= NOW) TIMERS.shift().f(); await settle(); };
fs.writeFileSync(path.join(dir, 'tokens.js'), src.replace(/\?v=[0-9a-f]+/g, ''));

// a node whose every answer waits until the test releases it
function node(){
  const q = [];
  const ask = (kind, what) => new Promise((res, rej) => q.push({ kind, what, res, rej }));
  const pend = (kind, what) => q.filter(x => x.kind === kind && (what === undefined || x.what === what) && !x.done);
  const take = (kind, what, i) => { const x = pend(kind, what)[i || 0]; if (!x) throw new Error('no pending ' + kind + ' ' + (what || '') + ' #' + (i || 0)); x.done = true; return x; };
  return { q, pend, ask,
    // i counts the requests of that kind still waiting for an answer
    bank: (amounts, i, next) => take('bank', undefined, i).res({ balances: Object.entries(amounts).map(([denom, amount]) => ({ denom, amount })), pagination: { next_key: next || null } }),
    bankRaw: (balances, i) => take('bank', undefined, i).res({ balances, pagination: { next_key: null } }),
    cw: (c, amount, i) => take('balance', c, i).res({ data: { balance: amount } }),
    cwRaw: (c, body, i) => take('balance', c, i).res(body),
    fail: (kind, what, i) => take(kind, what, i).rej(Object.assign(new Error('timeout'), { status: 0 })),
    info: (c, i) => take('token_info', c, i).res({ data: { symbol: c.slice(6).toUpperCase(), decimals: 6, name: c } }) };
}

let NTH = 0;
async function wallet(opts){
  const N = node();
  globalThis.__N = N;
  if (!(opts && opts.keepCache)) globalThis.__CACHE = new Map();
  globalThis.__TXC = (opts && opts.txc) || [];
  globalThis.__ASSETS = {}; globalThis.__OW = null;
  if (opts && opts.snap) __CACHE.set('snap:' + A, { v: { found: opts.snap, px: {} } });
  PAGE.clear(); TIMERS.length = 0;
  if (!(opts && opts.keepCache)) for (const c of [LTK, JUR, NEW, XYZ]) __CACHE.set('ti:' + c, { v: { sym: c.slice(6).toUpperCase(), dec: 6, note: c, logo: null } });
  if (!(opts && opts.keepCache)) for (const a of [A, B]) {
    __CACHE.set('reg:' + a, { v: a === A ? [LTK, JUR] : [] });
    __CACHE.set('swept:' + a, { v: opts && opts.sweep ? 0 : Date.now() });
  }
  const T = await import(pathToFileURL(path.join(dir, 'tokens.js')).href + '?n=' + (++NTH));
  const limit = () => new Function('luncRaw', 'RESERVE', 'DATA', 'delegatedTo', fnOf(stake, 'function limits(f)') + '\nreturn limits;')(
    T.luncRaw, 20000000n, {}, () => 0n)({ kind: 'delegate' }).max;
  return Object.assign({}, T, { N, limit,
    screen: () => T.heldTokens().map(r => r.sym + '=' + r.v).join(' '),
    has: re => re.test(T.heldTokens().map(r => r.sym + '=' + r.v).join(' ')) });
}
// a wallet opened and read in full: 100 LUNC, 1 LTK, 5 JUR
async function opened(opts){
  const T = await wallet(opts);
  T.openWallet(A); await settle();
  T.N.bank({ uluna: '100000000' }); await settle();
  T.N.cw(LTK, '1000000'); T.N.cw(JUR, '5000000'); await settle();
  return T;
}
// the forced pass after a quick read waits for a running one, 300 ms at a time
const pump = async (T, n) => { for (let i = 0; i < (n || 3); i++) await tick(300); };

group('the full loader');
{
  const T = await opened();
  ok('a wallet opens: 100 LUNC, 1 LTK, 5 JUR', T.has(/LUNC=100\b/) && T.has(/LTK=1\b/) && T.has(/JUR=5\b/), T.screen());
  ok('staking reads the same 100 LUNC, and offers 80 after the 20 kept for fees', T.luncRaw() === 100000000 && T.limit() === 80000000n);
}

group('right after a transaction: the bank drawn the moment it answers');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '99000000' }, 0); await settle();
  ok('the quick bank answer is on Home before any token is read', T.has(/LUNC=99\b/) && T.N.pend('balance').length > 0, T.screen());
  ok('and staking spends the same 99', T.luncRaw() === 99000000);
}

group('a first reward: native and CW20');
{
  const T = await opened();
  T.refreshBalances(true, ['native:uusd', 'cw20:' + NEW]); await settle();
  T.N.bank({ uluna: '100000000', uusd: '7000000' }, 0); await settle();
  ok('7 USTC gets its row from the bank answer', T.has(/USTC=7\b/), T.screen());
  T.N.cw(LTK, '1000000'); T.N.cw(JUR, '5000000'); T.N.cw(NEW, '3000000'); await settle();
  ok('3 NEW gets its row', T.has(/NEW=3\b/), T.screen());
  ok('and is remembered for every pass', (__CACHE.get('reg:' + A).v || []).includes(NEW));
}

group('#91 (Paco 1): Home and staking agree, A -> B -> A, the first read of A last');
{
  const T = await wallet();
  T.openWallet(A); await settle();          // first full read of A: pending
  T.openWallet(B); await settle();
  T.openWallet(A); await settle();          // the latest full read of A
  const banks = T.N.pend('bank');
  ok('three bank reads pending: A (first), B, A (latest)', banks.length === 3, String(banks.length));
  T.N.bank({ uluna: '150000000' }, 2); await settle();
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('the latest read of A: Home 150, staking offers 130', T.has(/LUNC=150\b/) && T.limit() === 130000000n, T.screen() + ' ' + T.limit());
  T.N.bank({ uluna: '100000000' }, 0); await settle();
  T.N.pend('balance').forEach(() => {});
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  ok('the first read of A returns 100 last: Home still 150, staking still 130', T.has(/LUNC=150\b/) && T.limit() === 130000000n, T.screen() + ' ' + T.limit());
}
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();       // quick Q1, full pass P1
  T.refreshBalances(true, []); await settle();       // quick Q2, waits for P1
  const banks = T.N.pend('bank');
  ok('Q1, P1 and Q2 have asked the bank', banks.length === 3, String(banks.length));
  T.N.bank({ uluna: '150000000' }, 2); await settle();
  ok('the newer quick read confirms 150', T.has(/LUNC=150\b/) && T.limit() === 130000000n, T.screen());
  T.N.bank({ uusd: '1' }, 1); await settle();        // P1, asked before Q2, without LUNC
  ok('an older bank answer without LUNC does not remove the row', T.has(/LUNC=150\b/), T.screen());
  ok('and staking still offers 130', T.limit() === 130000000n);
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  ok('when the older pass draws its own list, Home still has 150 LUNC', T.has(/LUNC=150\b/) && T.limit() === 130000000n, T.screen());
}

group('#91 (Paco 2): a reward the discovery sweep found empty stays gone');
{
  const T = await opened({ sweep: false });
  __CACHE.set('swept:' + A, { v: 0 });
  globalThis.__TXC = [NEW];
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();   // quick Q asks the bank, the full pass P too
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // Q's bank: Q then asks LTK, JUR, NEW
  ok('the quick read has asked NEW', T.N.pend('balance', NEW).length === 1);
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // P's bank
  T.N.cw(LTK, '1000000', 1); T.N.cw(JUR, '5000000', 1); await settle();
  ok('the sweep asks NEW after the quick read did', T.N.pend('balance', NEW).length === 2);
  T.N.cw(NEW, '0', 1); await settle();                         // the sweep: a confirmed zero
  T.N.cw(NEW, '3000000', 0); await settle();                   // the older quick answer, last
  T.N.cw(LTK, '1000000'); T.N.cw(JUR, '5000000'); await settle();
  ok('the older positive answer does not bring NEW back', !T.has(/NEW=/), T.screen());
  ok('nor is it remembered from that answer', !(__CACHE.get('reg:' + A).v || []).includes(NEW));
}

group('#91 (Paco 3): an incomplete CW20 read');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000' }, 1); await settle();         // the full pass's bank
  T.N.fail('balance', LTK, 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('a timeout in the full read keeps the row with 1', T.has(/LTK=1\b/), T.screen());
}
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // quick: asks LTK, JUR
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // full: asks LTK, JUR
  T.N.cwRaw(LTK, { data: {} }, 1); T.N.cw(JUR, '5000000', 1); await settle();
  ok('the full read gives JSON without a balance: 1 is kept', T.has(/LTK=1\b/), T.screen());
  T.N.cw(LTK, '3000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('a valid quick answer of 3 then shows 3 on Home', T.has(/LTK=3\b/), T.screen());
}
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000' }, 1); await settle();
  T.N.cw(LTK, '0', 0); T.N.cw(JUR, '0', 0); await settle();
  ok('a confirmed zero still updates the wallet', T.has(/LTK=0\b/) && T.has(/JUR=0\b/), T.screen());
}

group('#91 (Pablo 1): the quick LUNC is not lost to a full pass that answered first');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();                 // Q asks the bank, then P
  T.N.bank({ uluna: '150000000', uusd: '7000000' }, 1); await settle();   // P's bank first
  ok('the full pass’s bank answer is on Home at once: 150 LUNC, 7 USTC', T.has(/LUNC=150\b/) && T.has(/USTC=7\b/), T.screen());
  ok('staking offers the same 130', T.limit() === 130000000n);
  T.N.bank({ uluna: '150000000', uusd: '7000000' }, 0); await settle();   // Q's, older
  ok('Q’s older answer changes nothing', T.has(/LUNC=150\b/) && T.has(/USTC=7\b/) && T.limit() === 130000000n, T.screen());
}

group('#91 (Pablo 2): each token read has its own number');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();                 // Q1 asks the bank, then the full pass P
  await tick(5000);                                            // Q2, the retry: asked after P's bank
  T.N.bank({ uluna: '100000000' }, 2); await settle();         // Q2's bank: Q2 asks LTK before P does
  T.N.bank({ uluna: '100000000' }, 1); await settle();         // P's bank: P asks LTK now
  ok('Q2 and then P have asked LTK', T.N.pend('balance', LTK).length === 2);
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); await settle();   // Q2: 1
  T.N.cw(LTK, '9000000', 0); T.N.cw(JUR, '5000000', 0); await settle();   // P, asked later: 9
  ok('the full pass asked LTK after the quick read: its 9 wins', T.has(/LTK=9\b/), T.screen());
}

group('#91 (Pablo 3): the order is kept per wallet, A -> B -> A');
{
  const T = await opened();
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();    // Q1 and the full pass P
  await tick(5000);                                            // Q2, the retry
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // Q1's bank: Q1 asks LTK, JUR, NEW
  T.N.bank({ uluna: '100000000' }, 1); await settle();         // Q2's bank: Q2 asks them too
  ok('both quick reads asked NEW', T.N.pend('balance', NEW).length === 2);
  T.N.cw(LTK, '1000000', 1); T.N.cw(JUR, '5000000', 1); T.N.cw(NEW, '0', 1); await settle();   // Q2: NEW confirmed zero
  ok('Q2 confirms NEW at zero', !T.has(/NEW=/), T.screen());
  T.openWallet(B); await settle();
  T.N.bank({ uluna: '30000000' }, T.N.pend('bank').length - 1); await settle();   // B is read
  ok('B is read: 30 LUNC', T.has(/LUNC=30\b/) && !T.has(/LTK=/), T.screen());
  T.openWallet(A); await settle();
  const banks = T.N.pend('bank');
  T.N.bank({ uluna: '100000000' }, banks.length - 1); await settle();   // A's new full read
  T.N.cw(LTK, '1000000', 1); T.N.cw(JUR, '5000000', 1); await settle();
  ok('back on A, read in full', T.has(/LUNC=100\b/) && T.has(/LTK=1\b/), T.screen());
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); T.N.cw(NEW, '3000000', 0); await settle();   // Q1's older answers
  ok('after B and back, the older 3 does not bring NEW back', !T.has(/NEW=/), T.screen());
}

group('#91 (Pablo 4): staking on B never uses the LUNC of A');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '150000000' }, 0); await settle();
  ok('A: 150', T.luncRaw() === 150000000);
  T.openWallet(B); await settle();
  ok('B, before its bank answers: nothing to stake, not A’s 130', T.luncRaw() === 0 && T.limit() === 0n, String(T.limit()));
  const bi = T.N.pend('bank').length - 1;
  T.N.fail('bank', undefined, bi); await settle();
  ok('B’s read fails: still nothing of A’s', T.luncRaw() === 0);
  T.openWallet(A); await settle();
  ok('back on A: A’s 150 again', T.luncRaw() === 150000000);
}

group('#91 (Pablo 5): a token whose details time out keeps its row');
{
  const T = await opened();
  __CACHE.get('ti:' + LTK).expired = true;                      // the record is old: token_info is asked
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000' }, 1); await settle();
  T.N.fail('token_info', LTK, 0); T.N.fail('marketing_info', LTK, 0); await settle();
  T.N.cw(LTK, '2000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('token_info times out, the balance answers 2: the row shows 2', T.has(/LTK=2\b/), T.screen());
}
{
  const T = await opened();
  __CACHE.delete('ti:' + LTK);                                  // no record at all: the row this wallet knows
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000' }, 1); await settle();
  T.N.fail('token_info', LTK, 0); T.N.fail('marketing_info', LTK, 0); await settle();
  T.N.cw(LTK, '2000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('with no record left, the details the wallet had are used: 2', T.has(/LTK=2\b/), T.screen());
}

group('#91 (Pablo 6): the sweep does not take an answer without a balance for zero');
{
  const T = await opened();
  __CACHE.set('swept:' + A, { v: 0 });
  globalThis.__TXC = [XYZ];
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000' }, 1); await settle();
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  T.N.cwRaw(XYZ, { data: {} }); await settle();
  await tick(1500);                                             // the slower pass over what did not answer
  ok('the sweep asks it again in its slower pass', T.N.pend('balance', XYZ).length === 1);
  T.N.cwRaw(XYZ, { data: {} }); await settle();
  ok('still no balance: kept in sweepfail, asked again next open', (__CACHE.get('sweepfail:' + A).v || []).includes(XYZ), JSON.stringify(__CACHE.get('sweepfail:' + A)));
}

group('#91 review 2 (Paco 1): an IBC token whose decimals become known later');
{
  const T = await opened();
  const IBC = 'ibc/ABC';
  let mapLoaded; globalThis.__OW = new Promise(r => { mapLoaded = r; });   // the asset map is still loading
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '100000000', [IBC]: '100000000' }, 1); await settle();   // the full pass's bank, before the map
  __ASSETS['native:' + IBC] = { sym: 'XIBC', dec: 8 };                      // the map loads: 8 decimals
  mapLoaded(null); globalThis.__OW = null; await settle();
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  const r = T.heldTokens().find(x => x.denom === IBC);
  ok('after the full pass: 1 XIBC (8 decimals), not 100', r && r.dec === 8 && r.v === 1 && (T.screen().match(/ibc|IBC/g) || []).length === 1, T.screen());
}

group('#91 review 2 (Paco 2): an older complete bank answer cannot add a coin');
{
  const T = await wallet();
  T.openWallet(A); await settle();          // A's first read: pending
  T.openWallet(B); await settle();
  T.openWallet(A); await settle();          // A's newest read
  T.N.bank({ uluna: '150000000' }, 2); await settle();
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('A’s newest complete answer: 150 LUNC, no USTC', T.has(/LUNC=150\b/) && !T.has(/USTC=/), T.screen());
  T.N.bank({ uluna: '100000000', uusd: '7000000' }, 0); await settle();      // A's older answer
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  ok('the older answer with 7 USTC: no USTC row, LUNC still 150', !T.has(/USTC=/) && T.has(/LUNC=150\b/) && T.limit() === 130000000n, T.screen());
}

group('#91 review 2 (Paco 3): the saved list on reopening');
const SNAP = () => [{ sym: 'LUNC', v: 100, dec: 6, denom: 'uluna', note: '' }, { sym: 'LTK', v: 1, dec: 6, contract: LTK, note: LTK }, { sym: 'JUR', v: 5, dec: 6, contract: JUR, note: JUR }];
{
  const T = await wallet({ snap: SNAP() });
  T.openWallet(A); await settle();
  ok('the saved list is drawn: 1 LTK', T.has(/LTK=1\b/), T.screen());
  T.N.bank({ uluna: '100000000' }); await settle();
  T.N.fail('balance', LTK); T.N.cw(JUR, '5000000'); await settle();
  ok('LTK’s balance times out: the saved 1 LTK stays', T.has(/LTK=1\b/), T.screen());
}
{
  const T = await wallet({ snap: SNAP() });
  __CACHE.delete('ti:' + LTK);
  T.openWallet(A); await settle();
  T.N.bank({ uluna: '100000000' }); await settle();
  T.N.fail('token_info', LTK); T.N.fail('marketing_info', LTK); await settle();
  T.N.cw(LTK, '2000000'); T.N.cw(JUR, '5000000'); await settle();
  ok('the balance answers 2 but the details time out: the saved details are used, 2 LTK', T.has(/LTK=2\b/), T.screen());
}

group('#91 review 2 (Paco 4): a first receipt is on Home as soon as staking has it');
{
  const T = await wallet();
  T.openWallet(B); await settle();                       // an empty wallet; its full pass held open
  T.refreshBalances(true, []); await settle();
  T.N.bank({ uluna: '150000000' }, 1); await settle();   // the quick read
  ok('staking offers 130', T.limit() === 130000000n);
  ok('and Home shows the 150 LUNC already', T.has(/LUNC=150\b/), T.screen());
}

group('#91 review 2 (Paco 5): an unreadable amount is not a zero');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.bankRaw([{ denom: 'uluna' }], 0); await settle();               // amount missing
  ok('uluna listed without an amount: 100 LUNC kept', T.has(/LUNC=100\b/) && T.luncRaw() === 100000000, T.screen());
  T.N.bankRaw([{ denom: 'uluna', amount: 'abc' }], 0); await settle();  // not a number (the full pass)
  T.N.cw(LTK, '1000000'); T.N.cw(JUR, '5000000'); await settle();
  ok('a non-numeric amount: still 100, for staking too', T.has(/LUNC=100\b/) && T.limit() === 80000000n, T.screen());
  await tick(5000);                                                    // the retry
  T.N.bank({}, 0); await settle();                                     // a valid answer without LUNC
  ok('a later valid reading can still set it to zero', !T.has(/LUNC=[1-9]/) && T.luncRaw() === 0, T.screen());
}

group('#91 review 3 (Paco 1): a stale full refresh cannot add 7 USTC');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();            // Q1 and the full pass P, held open
  await tick(5000);                                       // Q2, asked after P
  T.N.bank({ uluna: '150000000' }, 2); await settle();     // Q2: 150 LUNC, no USTC
  ok('the later quick read: 150 LUNC, no USTC', T.has(/LUNC=150\b/) && !T.has(/USTC=/), T.screen());
  T.N.bank({ uluna: '100000000', uusd: '7000000' }, 1); await settle();   // P's older answer
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  ok('the full pass has drawn its own list', T.N.pend('balance').length === 0);
  ok('the older full pass draws its list: still 150 LUNC and no USTC row', T.has(/LUNC=150\b/) && !T.has(/USTC=/) && T.limit() === 130000000n, T.screen());
}

group('#91 review 3 (Paco 2): an unreadable LUNC amount');
{
  const T = await opened();
  T.refreshBalances(true, ['native:uluna']); await settle();
  T.N.bankRaw([{ denom: 'uluna' }], 0); await settle();   // named, listed, amount missing
  ok('LUNC named by the transaction and listed without an amount: Home 100, 80 to delegate', T.has(/LUNC=100\b/) && T.limit() === 80000000n, T.screen() + ' ' + T.limit());
}
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();            // Q, then the full pass P
  T.N.bankRaw([{ denom: 'uluna', amount: 'abc' }], 1); await settle();   // P, newer: no usable LUNC
  T.N.bank({ uluna: '150000000' }, 0); await settle();     // Q, earlier: a valid 150
  ok('a newer answer without a usable LUNC does not block an older valid 150: Home 150, 130 to delegate', T.has(/LUNC=150\b/) && T.limit() === 130000000n, T.screen() + ' ' + T.limit());
}

group('#91 review 3 (Paco 3): a first CW20 reward survives a wallet switch and a restart');
{
  const T = await opened();
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();
  T.N.bank({ uluna: '100000000' }, 0); await settle();     // quick: asks LTK, JUR, NEW
  T.N.cw(NEW, '3000000'); await settle();                  // 3 NEW confirmed
  T.openWallet(B); await settle();                         // B open while LTK and JUR are pending
  T.N.cw(LTK, '1000000', 0); T.N.cw(JUR, '5000000', 0); await settle();
  ok('NEW is kept in A’s list though B is open', (__CACHE.get('reg:' + A).v || []).includes(NEW), JSON.stringify(__CACHE.get('reg:' + A).v));
  const R = await wallet({ keepCache: true });              // a cold restart, same storage
  R.openWallet(A); await settle();
  R.N.bank({ uluna: '100000000' }); await settle();
  ok('reopening A asks NEW’s balance', R.N.pend('balance', NEW).length === 1);
  for (const c of [LTK, JUR]) if (R.N.pend('balance', c).length) R.N.cw(c, '1000000');
  R.N.cw(NEW, '3000000'); await settle();
  ok('and shows 3 NEW', R.has(/NEW=3\b/), R.screen());
}

group('#91 review 3 (Pablo): staking does not use the saved LUNC');
{
  const T = await wallet({ snap: [{ sym: 'LUNC', v: 100, dec: 6, denom: 'uluna', note: '' }] });
  T.openWallet(A); await settle();
  ok('the saved list shows 100 LUNC', T.has(/LUNC=100\b/), T.screen());
  ok('staking offers nothing until the chain answers', T.luncRaw() === 0 && T.limit() === 0n);
  T.N.bank({ uluna: '100000000' }); await settle();
  ok('then 80', T.limit() === 80000000n);
}

group('#91 review 4 (Paco 1): a first CW20 reward claimed just before a switch');
{
  const T = await opened();
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();   // the claim on A: quick bank pending (and A's full pass)
  T.openWallet(B); await settle();                            // switch before the bank answers
  T.N.bank({ uluna: '100000000' }, 0); await settle();        // A's quick bank answers
  ok('A’s quick read still asks the token the claim named', T.N.pend('balance', NEW).length === 1);
  T.N.cw(NEW, '3000000'); await settle();
  await tick(5000);                                           // the retry: B is open, it does not run
  ok('B shows nothing of A’s reward', !T.has(/NEW=/), T.screen());
  ok('NEW is kept in A’s list', (__CACHE.get('reg:' + A).v || []).includes(NEW));
  T.openWallet(A); await settle();
  T.N.bank({ uluna: '100000000' }, T.N.pend('bank').length - 1); await settle();
  ok('reopening A asks NEW’s balance', T.N.pend('balance', NEW).length === 1);
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  T.N.cw(NEW, '3000000'); await settle();
  ok('and shows 3 NEW', T.has(/NEW=3\b/), T.screen());
}

group('#91 review 4 (Paco 2): a stale full answer after an unreadable retry');
{
  const T = await wallet();
  T.openWallet(A); await settle();                            // the initial full read P, held open
  T.refreshBalances(true, []); await settle();                // a later quick read Q1
  T.N.bank({ uluna: '150000000' }, 1); await settle();        // Q1: 150 LUNC, no USTC
  ok('the later quick read confirms 150 and no USTC', T.has(/LUNC=150\b/) && !T.has(/USTC=/), T.screen());
  await tick(5000);                                           // the five-second retry Q2
  T.N.bankRaw([{ denom: 'uluna', amount: '150000000' }, { denom: 'uusd' }], 1); await settle();   // Q2 lists uusd without an amount
  T.N.bank({ uluna: '100000000', uusd: '7000000' }, 0); await settle();   // the initial full answer, last
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  ok('the full pass has drawn its own list', T.N.pend('balance').length === 0);
  ok('Home still shows 150 LUNC and no USTC row', T.has(/LUNC=150\b/) && !T.has(/USTC=/), T.screen());
}

group('#91 review 5 (Paco): a first reward that read zero is asked again when its wallet reopens');
{
  const T = await opened();
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();   // the claim on A
  T.openWallet(B); await settle();
  T.N.bank({ uluna: '100000000' }, 0); await settle();        // A's quick bank
  T.N.cw(NEW, '0'); await settle();                           // the block before: zero
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  await tick(5000);                                           // B stays open past the retry
  ok('B shows nothing of A’s reward', !T.has(/NEW=/), T.screen());
  T.openWallet(A); await settle();                            // the reward is credited by now
  T.N.bank({ uluna: '100000000' }, T.N.pend('bank').length - 1); await settle();
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  ok('reopening A asks NEW again', T.N.pend('balance', NEW).length === 1);
  T.N.cw(NEW, '3000000'); await settle();
  ok('and shows the credited 3 NEW', T.has(/NEW=3\b/), T.screen());
  ok('NEW is now in A’s list', (__CACHE.get('reg:' + A).v || []).includes(NEW));
}
{
  // the same, then a restart before A is opened again
  const T = await opened();
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();
  T.openWallet(B); await settle();
  T.N.bank({ uluna: '100000000' }, 0); await settle();
  T.N.cw(NEW, '0'); await settle();
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  await tick(5000);
  const R = await wallet({ keepCache: true });                 // the app restarted
  R.openWallet(A); await settle();
  R.N.bank({ uluna: '100000000' }); await settle();
  for (const c of [LTK, JUR]) while (R.N.pend('balance', c).length) { R.N.cw(c, '1000000'); await settle(); }
  ok('after a restart, A still asks NEW', R.N.pend('balance', NEW).length === 1);
  R.N.cw(NEW, '3000000'); await settle();
  ok('and shows 3 NEW', R.has(/NEW=3\b/), R.screen());
}

group('#91 review 6 (Paco): a first reward whose details time out survives a restart');
{
  const T = await opened();
  __CACHE.delete('ti:' + NEW);                                 // no saved details for the new token
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();    // the claim on A
  ok('the named token is kept for A before any read', (__CACHE.get('follow:' + A).v || []).some(x => x.c === NEW));
  T.openWallet(B); await settle();
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // A's quick bank
  T.N.cw(NEW, '3000000'); await settle();                      // the balance: 3
  T.N.fail('token_info', NEW); T.N.fail('marketing_info', NEW); await settle();   // the details time out
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  await tick(5000);                                            // B open past the retry
  ok('still kept for A after the timeout', (__CACHE.get('follow:' + A).v || []).some(x => x.c === NEW));
  const R = await wallet({ keepCache: true });                  // the app restarted
  R.openWallet(A); await settle();
  R.N.bank({ uluna: '100000000' }); await settle();
  for (const c of [LTK, JUR]) while (R.N.pend('balance', c).length) { R.N.cw(c, '1000000'); await settle(); }
  ok('reopening A asks NEW’s balance', R.N.pend('balance', NEW).length === 1);
  R.N.info(NEW); R.N.fail('marketing_info', NEW); R.N.cw(NEW, '3000000'); await settle();   // the details answer now
  ok('and shows the 3 NEW', R.has(/NEW=3\b/), R.screen());
  ok('identified and on A’s list: no longer kept for a check', (__CACHE.get('reg:' + A).v || []).includes(NEW) && !(__CACHE.get('follow:' + A).v || []).some(x => x.c === NEW));
}

group('#91 review 7 (Paco): a reward identified while other reads are pending survives a restart');
{
  const T = await opened();
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();
  T.N.bank({ uluna: '100000000' }, 0); await settle();         // quick: asks LTK, JUR, NEW
  T.N.cw(NEW, '3000000'); await settle();                      // NEW identified (its details are known)
  ok('LTK and JUR still pending', T.N.pend('balance', LTK).length > 0 && T.N.pend('balance', JUR).length > 0);
  const inReg = (__CACHE.get('reg:' + A).v || []).includes(NEW);
  const inFollow = (__CACHE.get('follow:' + A) ? __CACHE.get('follow:' + A).v : []).some(x => x.c === NEW);
  ok('at that moment NEW is on A’s list (or still followed)', inReg || inFollow, JSON.stringify({ inReg, inFollow }));
  const R = await wallet({ keepCache: true });                  // restart now, the other reads never answer
  R.openWallet(A); await settle();
  R.N.bank({ uluna: '100000000' }); await settle();
  for (const c of [LTK, JUR]) while (R.N.pend('balance', c).length) { R.N.cw(c, '1000000'); await settle(); }
  ok('reopening A asks NEW', R.N.pend('balance', NEW).length === 1);
  R.N.cw(NEW, '3000000'); await settle();
  ok('and shows 3 NEW', R.has(/NEW=3\b/), R.screen());
}

group('what is not known is not changed');
{
  const T = await opened();
  T.refreshBalances(true, []); await settle();
  T.N.fail('bank', undefined, 0); await settle();
  T.N.cw(LTK, '2000000', 0); T.N.fail('balance', JUR, 0); await settle();
  ok('a failed bank read keeps LUNC, a failed token read keeps its number', T.has(/LUNC=100\b/) && T.has(/JUR=5\b/) && T.has(/LTK=2\b/) && T.luncRaw() === 100000000, T.screen());
}


group('a token whose logo could not be read keeps the one it had');
{
  const PIC = 'https://logos.test/ltk.png';
  const T = await wallet();
  __CACHE.set('ti:' + LTK, { v: { sym: 'LTK', dec: 6, note: LTK, logo: PIC }, expired: true });   // older than 6 h
  globalThis.__LOGO = null;
  T.openWallet(A); await settle();
  T.N.bank({ uluna: '100000000' }); await settle();
  T.N.info(LTK); T.N.fail('marketing_info', LTK); await settle();
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  let rec = __CACHE.get('ti:' + LTK).v;
  ok('marketing_info did not answer: the record keeps the logo it had', rec.logo === PIC && rec.logoUnread > 0, JSON.stringify(rec));
  ok('and the row shows it', (T.heldTokens().find(r => r.contract === LTK) || {}).logo === PIC, JSON.stringify(T.heldTokens()));
  // within 15 minutes the record is used as it is
  T.refreshBalances(true, []); await settle();
  while (T.N.pend('bank').length) { T.N.bank({ uluna: '100000000' }); await settle(); }
  ok('a read within 15 minutes does not ask again', T.N.pend('marketing_info', LTK).length === 0);
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  // after 15 minutes it asks again, and an answer replaces the mark
  __CACHE.get('ti:' + LTK).v.logoUnread = Date.now() - 16 * 60 * 1000;
  globalThis.__LOGO = async () => PIC;
  T.refreshBalances(true, []); await settle();
  while (T.N.pend('bank').length) { T.N.bank({ uluna: '100000000' }); await settle(); }
  ok('after 15 minutes the next read asks marketing_info again', T.N.pend('marketing_info', LTK).length === 1);
  T.N.info(LTK); T.N.pend('marketing_info', LTK)[0].res({ data: { logo: { url: PIC } } }); T.N.pend('marketing_info', LTK)[0].done = true; await settle();
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  rec = __CACHE.get('ti:' + LTK).v;
  ok('answered: the logo is kept and the mark is gone', rec.logo === PIC && !rec.logoUnread, JSON.stringify(rec));
  // a token that really has no logo is not asked again and again
  T.refreshBalances(true, []); await settle();
  while (T.N.pend('bank').length) { T.N.bank({ uluna: '100000000' }); await settle(); }
  ok('a read record is not asked again within its 6 hours', T.N.pend('marketing_info', LTK).length === 0);
  globalThis.__LOGO = null;
}

group('a logo from the market map: no mark, no re-read');
{
  const T = await wallet();
  __CACHE.delete('ti:' + LTK);
  globalThis.__LOGO = null; globalThis.__OWLOGO = { [LTK]: 'https://map.test/ltk.png' };
  T.openWallet(A); await settle();
  T.N.bank({ uluna: '100000000' }); await settle();
  T.N.info(LTK); T.N.fail('marketing_info', LTK); await settle();
  for (const c of [LTK, JUR]) while (T.N.pend('balance', c).length) { T.N.cw(c, '1000000'); await settle(); }
  const rec = __CACHE.get('ti:' + LTK).v;
  ok('marketing_info failed but the map has a logo: used, not marked', rec.logo === 'https://map.test/ltk.png' && !rec.logoUnread, JSON.stringify(rec));
  globalThis.__OWLOGO = null;
}

group('where it is used');
ok('a claim names every token its positions hold or pay out', /refreshBalances\(true, keysOf\(p\)\)/.test(defi) && /refreshBalances\(true, \[\]\.concat\(\.\.\.use\.map\(it => keysOf\(it\.p\)\)\)\)/.test(defi));
ok('staking spends luncRaw()', /luncRaw\(\)/.test(stake));
report();
