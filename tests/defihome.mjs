/* The home card and the total know the DeFi positions without the DeFi screen
   ever being opened. The shipped defi.js runs here against stand-ins for the
   chain, the token list and the page; only the grdx contract answers. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-defihome-'));
for (const f of ['defi.js', 'defi-parse.js']) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
const w = (f, t) => fs.writeFileSync(path.join(dir, f), t);
w('package.json', '{"type":"module"}');
w('chain.js', `const W = globalThis.W;
export const LCD = 'https://a.test', LCD2 = 'https://b.test';
export const amt = (r, d) => Number(r || 0) / Math.pow(10, d === undefined ? 6 : d);
export const clean = s => String(s || ''), fmt = String, iconHTML = x => '<i>' + x.sym + '</i>', paintIcons = () => {}, usd = v => '$' + v.toFixed(2);
export const getJSON = async u => W.get(u);
export const smart = async (c, m) => W.smart(c, m);`);
w('market.js', `export const DEC = {}, knownAsset = () => null, reserves = async c => (c === 'terra1pair' ? (globalThis.W.pairKeys || ['native:uluna', 'cw20:terra1late']).map(key => ({ key, raw: '1' })) : null), txCandidates = async (a, stop) => { globalThis.W.tx.push(a); return []; }, mapPrice = async () => null;
export const poolPrice = async c => { if (globalThis.W.priceHold) await globalThis.W.priceHold; const l = globalThis.W.lateInLunc; return c === 'terra1late' && l !== 0 ? { inLunc: l || 50000 } : null; };
export async function mapLimit(l, n, f){ const o = []; for (let i = 0; i < l.length; i++) o.push(await f(l[i], i)); return o; }`);
w('shell.js', `export const $ = s => document.getElementById(s.slice(1)), buzz = () => {}, go = () => {}, tap = () => {};`);
w('state.js', `export const S = globalThis.W.S;`);
w('tokens.js', `const W = globalThis.W;
export const fiatOf = t => (W.lunc > 0 && t.denom === 'uluna' ? W.lunc * t.v : null), fiatNow = t => fiatOf(t), heldTokens = () => [], refreshBalances = () => {}, tokKey = t => t.denom || t.contract;
export const setExtraUsd = v => { W.extra.push(v); };`);
w('tx.js', `export const dryRunSwap = async () => {}, sendSwap = async () => {};`);
w('notify.js', `export const notify = () => {};`);

const GRDX = 'terra1dttut659lxn35m7elu794rglzjzmph3a7v8cs6866qn0csa05u7sk0jg3s';
const store = {}, on = {}, els = {};
const el = id => els[id] || (els[id] = { id, textContent: '', innerHTML: '', hidden: false, dataset: {}, cls: new Set(),
  classList: { add(c){ els[id].cls.add(c); }, remove(c){ els[id].cls.delete(c); }, contains: c => els[id].cls.has(c), toggle(){} },
  addEventListener(ev, fn){ on[id + ':' + ev] = fn; }, querySelectorAll: () => [], querySelector: () => null });
globalThis.document = { getElementById: el, querySelector: s => el(s.replace('#', '')), querySelectorAll: () => [], documentElement: { lang: 'en' },
  addEventListener(ev, fn){ (on[ev] = on[ev] || []).push(fn); }, dispatchEvent(){} };
globalThis.window = globalThis;
globalThis.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
globalThis.setInterval = () => 0;
const real = setTimeout;
globalThis.setTimeout = (f, ms) => real(f, (ms || 0) / 50);
console.warn = () => {};
const W = globalThis.W = { S: { ADDR: 'terra1aaa' }, lunc: 0, extra: [], asked: [], down: false, stake: {}, hold: null,
  farm: {}, priceHold: null, nameHold: null, listDown: false, farmDown: false, pastDown: false, pastHold: null, tx: [], slow: false, slowHold: null,
  async get(u){
    if (W.pastHold && /message.sender/.test(decodeURIComponent(u))) await W.pastHold;
    if (W.pastDown && /\/txs\?/.test(u)) throw new Error('no history');
    if (W.down || (W.listDown && /code\/10920\//.test(u))) throw new Error('down');
    return /code\/\d+\/contracts/.test(u) ? { contracts: /10920/.test(u) ? ['terra1farm'].concat(W.slow ? ['terra1slow'] : []) : [] } : {};
  },
  async smart(c, m){
    W.asked.push(c + ' ' + JSON.stringify(m));
    if (W.hold) await W.hold;
    if (W.down) throw new Error('HTTP 503');
    return W.answer(c, m);
  } };
// the contracts are read over fetch: only GRDX staking knows somebody
const TOK = 'terra1tok';
globalThis.fetch = async url => {
  const u = decodeURIComponent(String(url)), c = (u.match(/contract\/([^/]+)\/smart\/(.+)$/) || []), m = c[2] ? JSON.parse(atob(c[2])) : {};
  W.asked.push(c[1]);
  if (W.hold) await W.hold;
  if (W.down) throw new TypeError('offline');
  const key = Object.keys(m)[0], who = JSON.stringify(m);
  let data = null;
  if (c[1] === GRDX) data = key === 'config' ? { token_address: 'uluna-less' } : (Object.keys(W.stake).filter(a => who.includes(a)).map(a => [{ amount: W.stake[a] }])[0] || []);
  if (c[1] === 'terra1farm') {
    if (W.farmDown) throw new TypeError('offline');
    const a = Object.keys(W.farm).filter(x => who.includes(x))[0];
    data = key === 'config' ? { token_contract: 'terra1late' } : key === 'stake' ? { stake: { amount: a ? W.farm[a] : '0' } } : {};
  }
  if (c[1] === 'terra1farm' && key === 'stake' && W.stakeHold) { W.stakeAsked = true; const h = W.stakeHold; W.stakeHold = null; await h; }
  if (c[1] === 'terra1pair') data = W.pair && who.includes('terra1ttt') ? { lp_tokens: '1000', share_of_pool: '0.1', asset1_amount: W.pair[0], asset2_amount: W.pair[1] } : null;
  if (c[1] === 'terra1slow') { if (W.slowHold) await W.slowHold; data = key === 'config' ? { token_contract: 'terra1late' } : key === 'stake' ? { stake: { amount: '0' } } : {}; }
  if (c[1] === 'terra1late') { if (W.nameHold) await W.nameHold; data = { symbol: 'LATE', decimals: 6 }; }
  if (data === null) return { ok: false, status: 500, text: async () => 'Generic error: nothing here' };
  return { ok: true, json: async () => ({ data }) };
};
await import(pathToFileURL(path.join(dir, 'defi.js')).href);
const fire = ev => (on[ev] || []).forEach(f => f({ detail: {} }));
const wait = async (f, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await new Promise(r => real(r, 5)); } return false; };
const home = a => JSON.parse(store['fw:earn:home:' + a] || '{}');
const settled = () => new Promise(r => real(r, 120));
const last = () => W.extra[W.extra.length - 1];
// the token has a price from before, kept on the device
store['fw:perm:px:cw20:uluna-less'] = JSON.stringify({ u: 2, at: Date.now() });

group('a wallet opened here for the first time');
W.stake.terra1aaa = '5000000';
fire('frontier:wallet');
await settled();
ok('nothing is read before LUNC has a price: the balances go first', W.asked.length === 0);
W.lunc = 0.00004;
ok('then home finds the position without the DeFi screen', await wait(() => home('terra1aaa').n === 1), JSON.stringify(home('terra1aaa')));
ok('and the total has it, in one step', last() === 10 && !W.extra.some(v => v > 0 && v !== 10), JSON.stringify(W.extra));
ok('the card says so', /^1 position/.test(els['earn-sub'].textContent) && els['earn-home-total'].textContent === '$10.00', els['earn-sub'].textContent);
await settled();

group('opened again');
{
  const n = W.asked.length;
  fire('frontier:wallet'); await settled();
  ok('not read again within ten minutes', W.asked.length === n);
  ok('the kept line is back at once', last() === 10);
}

group('a payment after reopening the wallet (review of #135)');
W.extra.length = 0;
fire('frontier:tx'); await settled();
ok('the card and the total keep the positions', home('terra1aaa').n === 1 && !W.extra.some(v => v !== 10), JSON.stringify(W.extra));

group('a refresh that gets no answer');
W.down = true; W.extra.length = 0;
fire('frontier:refresh'); await settled(); await settled();
ok('the position and the total stay', home('terra1aaa').n === 1 && !W.extra.some(v => v !== 10), JSON.stringify(W.extra));
W.down = false;
const clock = Date.now; let skew = 0; Date.now = () => clock() + skew;
skew = 3600e3;      // the resting nodes are asked again

group('another wallet while the first is being read');
{
  let free; W.hold = new Promise(r => { free = r; });
  W.stake.terra1bbb = '1000000'; W.extra.length = 0;
  fire('frontier:refresh'); await settled();
  W.S.ADDR = 'terra1bbb'; fire('frontier:wallet'); await settled();
  W.hold = null; free();
  ok('the second wallet is read right after', await wait(() => home('terra1bbb').n === 1), JSON.stringify(home('terra1bbb')));
  ok('with its own amount', home('terra1bbb').total === 2 && last() === 2, JSON.stringify([home('terra1bbb'), W.extra]));
  ok('the first wallet keeps its line', home('terra1aaa').n === 1 && home('terra1aaa').total === 10);
}

group('the DeFi screen opened during a home scan');
{
  await settled(); skew += 3600e3;
  let free; W.hold = new Promise(r => { free = r; });
  fire('frontier:wallet'); await settled();
  const n = W.asked.length;
  els['st-earn'].cls.add('on'); on['earn-open:click'](); await settled();
  W.hold = null; free(); await settled(); await settled();
  ok('its own scan still runs, after it', W.asked.length > n + 4, W.asked.length - n);
}
els['st-earn'].cls.delete('on');

group('a first opening with the nodes down (review of #135)');
{
  await settled(); skew += 3600e3;
  W.S.ADDR = 'terra1ccc'; W.stake.terra1ccc = '3000000'; W.down = true;
  fire('frontier:wallet'); await settled(); await settled();
  ok('nothing is found, and nothing is said to be missing for good', !home('terra1ccc').n);
  W.down = false; skew += 3600e3;
  ok('read again by itself once they answer, not ten minutes later', await wait(() => home('terra1ccc').n === 1, 9000), JSON.stringify(home('terra1ccc')));
  ok('with its amount', home('terra1ccc').total === 6 && last() === 6, String(last()));
}

group('a position that is really gone');
{
  await settled(); await settled(); skew += 3600e3;
  delete W.stake.terra1ccc;
  fire('frontier:refresh');
  ok('leaves the card and the total', await wait(() => home('terra1ccc').n === 0 && last() === 0), JSON.stringify([home('terra1ccc'), last()]));
}

group('a name that arrives after the wallet was changed (review of #135)');
{
  const n = () => W.asked.length;
  W.S.ADDR = 'terra1ddd'; skew += 3600e3; fire('frontier:wallet');
  ok('a wallet with nothing: read, and zero', await wait(() => home('terra1ddd').n === 0 && last() === 0));
  await settled(); await settled();
  let free; W.nameHold = new Promise(r => { free = r; });
  W.S.ADDR = 'terra1eee'; W.farm.terra1eee = '5000000'; fire('frontier:wallet');
  await wait(() => W.asked.includes('terra1late'));
  W.extra.length = 0;
  W.S.ADDR = 'terra1ddd'; fire('frontier:wallet');
  W.nameHold = null; free(); await settled(); await settled();
  ok('nothing of it reaches the wallet open now', home('terra1ddd').n === 0 && !W.extra.some(v => v > 0), JSON.stringify(W.extra));
  const before = n(); await settled();
  ok('and nothing more is asked for the one left', n() === before);
}

group('a price still on its way (review of #135)');
{
  skew += 25 * 3600e3;                                   // the daily limit on the sweep is over
  let free; W.priceHold = new Promise(r => { free = r; });
  W.S.ADDR = 'terra1eee'; fire('frontier:wallet');
  await wait(() => W.asked.filter(x => x === 'terra1farm').length > 3); await settled();
  W.priceHold = null; free();
  ok('the sweep finds the position', await wait(() => home('terra1eee').total === 10), JSON.stringify(home('terra1eee')));
  await settled();
  delete store['fw:perm:px:cw20:terra1late'];
  W.extra.length = 0; skew += 25 * 3600e3;               // the kept price is over a day old
  W.priceHold = new Promise(r => { free = r; });
  fire('frontier:refresh'); await settled(); W.priceHold = null; free();
  await wait(() => W.extra.length > 0); await settled();
  ok('the total waits for it instead of going through zero', W.extra.length > 0 && !W.extra.some(v => v !== 10), JSON.stringify(W.extra));
}

group('a sweep with something missing (review of #135)');
{
  const found = a => JSON.parse(store['fw:earn:found:' + a] || '{}');
  const reads = () => W.asked.filter(x => x === 'terra1farm').length;
  for (const k in store) if (/fw:earn:code:/.test(k)) delete store[k];
  W.listDown = true; W.S.ADDR = 'terra1fff'; W.farm.terra1fff = '5000000'; skew += 3600e3;
  fire('frontier:wallet'); await wait(() => found('terra1fff').at); await settled();
  ok('a list that did not come leaves the sweep open', !found('terra1fff').swept && !home('terra1fff').n);
  W.listDown = false; skew += 3600e3;
  const n = reads(); fire('frontier:refresh'); await settled(); await settled();
  ok('home tries it once a day, not at every opening', reads() === n);
  W.farmDown = true; skew += 24 * 3600e3;
  const t0 = found('terra1fff').tried;
  fire('frontier:refresh'); await wait(() => found('terra1fff').tried > t0); await settled();
  ok('a contract that gave no answer is kept by name', !!found('terra1fff').swept && found('terra1fff').left[0].contract === 'terra1farm', JSON.stringify(found('terra1fff')));
  W.farmDown = false; skew += 25 * 3600e3;
  fire('frontier:refresh');
  ok('and found the next day, without Scan again', await wait(() => home('terra1fff').total === 10), JSON.stringify(home('terra1fff')));
  await settled();
  ok('nothing is left to ask then', !found('terra1fff').left.length, JSON.stringify(found('terra1fff')));
}
const nap = ms => new Promise(r => real(r, ms));
const grdx = () => W.asked.filter(x => x === GRDX).length;
// the kept price is dropped, so the next one is asked for on the pools
const noPrice = () => { for (const k in store) if (/fw:perm:px:cw20:terra1late/.test(k)) delete store[k]; };

group('locked while a price is on its way (review 2 of #135)');
{
  await settled(); await settled();
  let free; W.priceHold = new Promise(r => { free = r; }); noPrice();
  skew += 3600e3; W.S.ADDR = 'terra1ggg'; W.stake.terra1ggg = '5000000';
  // the position's token loses its kept price: the total waits for it
  const had = store['fw:perm:px:cw20:uluna-less']; delete store['fw:perm:px:cw20:uluna-less'];
  fire('frontier:wallet'); const n0 = grdx();
  await wait(() => grdx() > n0); await nap(60);
  fire('frontier:locked'); W.priceHold = null; free(); await settled(); await settled();
  store['fw:perm:px:cw20:uluna-less'] = JSON.stringify({ u: 2, at: Date.now() });
  const n = grdx(); skew += 60e3;
  fire('frontier:wallet'); await settled(); await settled();
  ok('opened again a minute later: read again, not taken as done', grdx() > n, grdx() - n);
  if (!store['fw:perm:px:cw20:uluna-less']) store['fw:perm:px:cw20:uluna-less'] = had;
}

group('an old success does not stop the retries (review 2 of #135)');
{
  await settled(); await settled(); skew += 3600e3;
  W.S.ADDR = 'terra1hhh'; W.stake.terra1hhh = '5000000'; fire('frontier:wallet');
  await wait(() => home('terra1hhh').n === 1); await settled();
  skew += 11 * 60e3; W.down = true; fire('frontier:wallet'); await settled(); await settled();
  W.down = false; W.stake.terra1hhh = '7000000'; skew += 3600e3;
  ok('back online, the new amount comes by itself', await wait(() => home('terra1hhh').total === 14, 9000), JSON.stringify(home('terra1hhh')));
}

group('a retry waiting when the wallet is locked (review 2 of #135)');
{
  await settled(); await settled(); skew += 3600e3;
  W.S.ADDR = 'terra1iii'; W.stake.terra1iii = '5000000'; W.down = true; fire('frontier:wallet');
  await settled(); await settled();
  fire('frontier:locked'); W.down = false; skew += 3600e3; await settled();
  const n = W.asked.length;
  await nap(1700);                                       // the one-minute retry is at 1.2 s here
  ok('nothing is read behind the PIN', W.asked.length === n, W.asked.length - n);
  ok('and nothing is kept', !home('terra1iii').n && !Object.keys(JSON.parse(store['fw:earn:pos:terra1iii'] || '{}')).length);
  fire('frontier:refresh'); await settled();
  ok('a refresh behind the PIN reads nothing either', W.asked.length === n, W.asked.length - n);
  fire('frontier:wallet');
  ok('opened: read at once', await wait(() => home('terra1iii').n === 1));
}

group('Scan again with a list and a contract missing (review 2 of #135)');
{
  await settled(); await settled(); skew += 3600e3;
  const found = a => JSON.parse(store['fw:earn:found:' + a] || '{}');
  W.S.ADDR = 'terra1jjj'; W.farm.terra1jjj = '5000000'; W.farmDown = true;
  store['fw:perm:px:cw20:terra1late'] = JSON.stringify({ u: 2, at: Date.now() });
  fire('frontier:wallet'); await wait(() => (found('terra1jjj').left || []).length); await settled();
  ok('one contract is left to ask', found('terra1jjj').left.length === 1);
  skew += 25 * 3600e3; W.listDown = true;
  for (const k in store) if (/fw:earn:code:/.test(k)) delete store[k];
  on['earn-rescan:click'](); await wait(() => !found('terra1jjj').swept); await settled(); await settled();
  ok('it stays on the list, and the sweep is open again', found('terra1jjj').left.length === 1 && !found('terra1jjj').swept, JSON.stringify(found('terra1jjj')));
  W.farmDown = false; W.listDown = false; skew += 25 * 3600e3;
  store['fw:perm:px:cw20:terra1late'] = JSON.stringify({ u: 2, at: Date.now() });
  fire('frontier:wallet');
  ok('home finds it, without Scan again', await wait(() => home('terra1jjj').n === 1), JSON.stringify(home('terra1jjj')));
}

group('the LUNC price is late (review 2 of #135)');
{
  await settled(); await settled(); skew += 3600e3;
  W.S.ADDR = 'terra1kkk'; W.stake.terra1kkk = '5000000'; W.lunc = 0;
  const n = W.asked.length; fire('frontier:wallet'); await nap(900);      // 45 s
  ok('nothing is read without it', W.asked.length === n);
  W.lunc = 0.00004; store['fw:perm:px:cw20:uluna-less'] = JSON.stringify({ u: 2, at: Date.now() });
  ok('it comes after 45 s: the positions are read', await wait(() => home('terra1kkk').total === 10), JSON.stringify(home('terra1kkk')));
  await settled(); skew += 3600e3; W.lunc = 0; fire('frontier:wallet'); await settled();
  fire('frontier:locked'); W.lunc = 0.00004; await settled(); const k = W.asked.length; await settled();
  ok('locked while waiting: nothing is read', W.asked.length === k);
}
group('a history that never answers (Pablo, #135)');
{
  await settled(); await settled(); skew += 25 * 3600e3;
  W.S.ADDR = 'terra1lll'; W.farm.terra1lll = '5000000'; W.lunc = 0.00004; W.pastDown = true;
  store['fw:perm:px:cw20:terra1late'] = JSON.stringify({ u: 2, at: Date.now() });
  fire('frontier:wallet');
  ok('the sweep from home still finds the position', await wait(() => home('terra1lll').total === 10), JSON.stringify(home('terra1lll')));
  W.pastDown = false;
}

group('a sweep cut short by a lock (#135 review 3)');
{
  await settled(); await settled(); skew += 25 * 3600e3;
  const found = a => JSON.parse(store['fw:earn:found:' + a] || '{}');
  for (const k in store) if (/fw:earn:code:/.test(k)) delete store[k];
  const price = () => { store['fw:perm:px:cw20:terra1late'] = JSON.stringify({ u: 2, at: Date.now() }); };
  W.S.ADDR = 'terra1mmm'; W.farm.terra1mmm = '5000000'; W.slow = true; price();
  let free; W.slowHold = new Promise(r => { free = r; });
  fire('frontier:wallet');
  ok('the first contract is found, the second still pending', await wait(() => home('terra1mmm').total === 10 && W.asked.includes('terra1slow')), JSON.stringify(home('terra1mmm')));
  ok('it is written down already, and the day is not used up', found('terra1mmm').list.some(j => j.contract === 'terra1farm') && found('terra1mmm').left.length === 1 && !found('terra1mmm').tried, JSON.stringify(found('terra1mmm')));
  fire('frontier:locked'); free(); await settled(); await settled();
  let low = false;
  for (const min of [1, 11, 21]) {
    skew += min === 1 ? 60e3 : 10 * 60e3; price();
    fire('frontier:wallet'); await settled(); await settled();
    if (home('terra1mmm').total !== 10) low = true;
    fire('frontier:locked'); await settled();
  }
  ok('opened again after 1, 11 and 21 minutes: the $10 stays', !low, JSON.stringify(home('terra1mmm')));
  ok('and the sweep went on to its end', found('terra1mmm').left.length === 0 && found('terra1mmm').tried > 0, JSON.stringify(found('terra1mmm')));
  W.slow = false; W.slowHold = null;
}

group('locked while the history is read (#135 review 3)');
{
  await settled(); await settled(); skew += 3600e3;
  W.S.ADDR = 'terra1nnn'; let free; W.pastHold = new Promise(r => { free = r; }); const n = W.tx.length, g0 = grdx();
  fire('frontier:wallet'); await wait(() => grdx() > g0); await settled(); await settled();
  fire('frontier:locked'); free(); W.pastHold = null; await settled(); await settled();
  ok('the transfers of the address are not asked for then', W.tx.length === n, W.tx.slice(n).join());
}
{
  const m = fs.readFileSync(path.join(SRC, 'market.js'), 'utf8'), a = m.indexOf('async function txCandidates(');
  const run = async stopAt => {
    const asked = [], cached = [];
    const f = new Function('cacheGet', 'cacheSet', 'getJSON', 'LCD', 'return ' + m.slice(a, m.indexOf('\n}\n', a) + 2))(() => null, k => cached.push(k),
      async u => { asked.push(/recipient/.test(decodeURIComponent(u)) ? 'recipient' : 'to'); return { tx_responses: [{ logs: [{ events: [{ type: 'wasm', attributes: [{ key: '_contract_address', value: 'terra1x' }] }] }] }] }; }, '');
    const list = await f('terra1nnn', stopAt === undefined ? undefined : () => asked.length >= stopAt);
    return [asked.join(), cached.length, list.length].join('|');
  };
  ok('locked before: no request, nothing kept', await run(0) === '|0|0', await run(0));
  ok('locked during wasm.to: wasm.recipient is not asked, nothing kept', await run(1) === 'to|0|0', await run(1));
  ok('locked during the last one: nothing kept', await run(2) === 'to,recipient|0|0', await run(2));
  ok('without a check, as before (tokens, NFTs)', await run() === 'to,recipient|1|1', await run());
}

group('locked while a staking read is pending (#135 review 4)');
{
  await settled(); await settled(); skew += 25 * 3600e3;
  store['fw:perm:px:cw20:terra1late'] = JSON.stringify({ u: 2, at: Date.now() });
  W.S.ADDR = 'terra1ooo'; W.farm.terra1ooo = '5000000';
  let free; W.stakeAsked = false; W.stakeHold = new Promise(r => { free = r; });
  fire('frontier:wallet'); await wait(() => W.stakeAsked); await settled();
  fire('frontier:locked'); const n = W.asked.length; free(); await settled(); await settled();
  ok('a balance comes back: rewards and unstaking are not asked for', W.asked.length === n, W.asked.slice(n).join());
  ok('and nothing of it is kept', !home('terra1ooo').n);
}

group('a price that comes after the lock (#135 review 4)');
{
  const px = 'fw:perm:px:cw20:terra1late';
  const old = async () => { await settled(); await settled(); skew += 25 * 3600e3; delete store[px]; };
  // known on the card already
  store[px] = JSON.stringify({ u: 2, at: Date.now() });
  W.S.ADDR = 'terra1ppp'; W.farm.terra1ppp = '5000000'; fire('frontier:wallet');
  await wait(() => home('terra1ppp').total === 10);
  await old(); fire('frontier:locked');
  let free; W.priceHold = new Promise(r => { free = r; }); W.extra.length = 0;
  fire('frontier:wallet'); await nap(400);                 // 20 s: the scan went on without the price
  ok('the card keeps the $10 meanwhile', home('terra1ppp').total === 10 && !W.extra.some(v => v !== 10), JSON.stringify([home('terra1ppp'), W.extra]));
  fire('frontier:locked'); W.priceHold = null; free(); await settled();
  let low = false;
  for (const min of [1, 11, 21]) {
    skew += min === 1 ? 60e3 : 600e3; fire('frontier:wallet'); await settled(); await settled();
    if (home('terra1ppp').total !== 10 || last() !== 10) low = true;
    fire('frontier:locked'); await settled();
  }
  ok('opened again after 1, 11 and 21 minutes: $10', !low, JSON.stringify(home('terra1ppp')));

  // the amount of today, not the one of then
  await old(); W.farm.terra1ppp = '3000000'; W.priceHold = new Promise(r => { free = r; });
  fire('frontier:wallet'); await nap(400);
  ok('part of it left meanwhile: the old price over the new amount', home('terra1ppp').total === 6, JSON.stringify(home('terra1ppp')));
  fire('frontier:locked'); await old();
  // gone, and an unrelated one in its place, same number of positions
  delete W.farm.terra1ppp; W.stake.terra1ppp = '7000000';
  const had = store['fw:perm:px:cw20:uluna-less']; delete store['fw:perm:px:cw20:uluna-less'];
  fire('frontier:wallet'); await nap(400);
  ok('another position does not inherit the value', home('terra1ppp').n === 1 && !(home('terra1ppp').total > 0) , JSON.stringify(home('terra1ppp')));
  fire('frontier:locked'); W.priceHold = null; free(); store['fw:perm:px:cw20:uluna-less'] = had || JSON.stringify({ u: 2, at: Date.now() });
  await settled();

  // first found by the long sweep, with one valued position beside it
  await old(); store['fw:perm:px:cw20:uluna-less'] = JSON.stringify({ u: 2, at: Date.now() });
  W.S.ADDR = 'terra1qqq'; W.stake.terra1qqq = '5000000'; W.farm.terra1qqq = '5000000';
  W.priceHold = new Promise(r => { free = r; });
  fire('frontier:wallet'); await wait(() => home('terra1qqq').n === 2); await nap(400);
  ok('found by the sweep, not priced yet', home('terra1qqq').total === 10 && home('terra1qqq').low === true, JSON.stringify(home('terra1qqq')));
  fire('frontier:locked'); W.priceHold = null; free(); await settled();
  skew += 60e3; fire('frontier:wallet');
  ok('opened again a minute later: both count', await wait(() => home('terra1qqq').total === 20 && last() === 20), JSON.stringify(home('terra1qqq')));
  await settled(); const n = grdx(); skew += 60e3; fire('frontier:locked'); fire('frontier:wallet'); await settled();
  ok('complete now: not read again within ten minutes', grdx() === n, grdx() - n);
}

group('a watched address open before this file has run (#135 review 4)');
{
  await settled(); await settled(); skew += 3600e3;
  const start = async saved => { W.S.ADDR = ''; W.S.SAVED = saved; W.asked.length = 0; await import(pathToFileURL(path.join(dir, 'defi.js')).href + '?again=' + saved.addr); };
  W.stake.terra1rrr = '5000000'; W.stake.terra1sss = '5000000';
  await start({ addr: 'terra1sss' }); await settled();
  ok('a wallet with a PIN is not read before it opens', W.asked.length === 0 && !home('terra1sss').n);
  await start({ addr: 'terra1rrr', watch: true });
  ok('the watched one is read at once', await wait(() => home('terra1rrr').total === 10), JSON.stringify(home('terra1rrr')));
}

group('a pair, one side of it not priced yet (#135 review 5)');
{
  await settled(); await settled(); skew += 3600e3;
  const px = 'fw:perm:px:cw20:terra1late';
  W.S.SAVED = null; W.S.ADDR = 'terra1ttt'; W.lunc = 0.00004; W.pair = ['250000000000', '5000000'];
  store['fw:earn:found:terra1ttt'] = JSON.stringify({ at: Date.now(), swept: Date.now(), tried: Date.now(), left: [], list: [{ kind: 'pool', contract: 'terra1pair' }] });
  store[px] = JSON.stringify({ u: 2, at: Date.now() });
  fire('frontier:wallet');
  ok('250,000 LUNC and 5 tokens at $2: $20', await wait(() => home('terra1ttt').total === 20), JSON.stringify(home('terra1ttt')));
  await settled(); fire('frontier:locked'); await settled();
  // a day later the pool has moved: twice the tokens, each worth a quarter; the quote is late
  skew += 25 * 3600e3; delete store[px]; W.pair = ['125000000000', '10000000'];
  let free; W.priceHold = new Promise(r => { free = r; }); W.extra.length = 0;
  fire('frontier:wallet'); await nap(400);
  ok('meanwhile twice the side that has a price, $10, never the old price over the new amount', Math.abs(home('terra1ttt').total - 10) < 1e-9 && !W.extra.some(v => v > 20.0001), JSON.stringify([home('terra1ttt').total, W.extra]));
  ok('and it is marked as waiting for the price', home('terra1ttt').low === true && home('terra1ttt').est === true);
  fire('frontier:locked'); W.lateInLunc = 12500; W.priceHold = null; free(); await settled();
  const n = W.asked.length; skew += 60e3; fire('frontier:wallet');
  await wait(() => W.asked.length > n && home('terra1ttt').low === false);
  ok('opened again a minute later: read again, $10 with both prices', Math.abs(home('terra1ttt').total - 10) < 1e-9 && home('terra1ttt').est === false && Math.abs(last() - 10) < 1e-9, JSON.stringify(home('terra1ttt')));
  // a pair whose other side never had a price: an estimate, and no reading at every opening
  await settled(); fire('frontier:locked'); await settled(); skew += 25 * 3600e3;
  delete store[px]; delete store['fw:earn:home:terra1ttt']; W.lateInLunc = 0;
  fire('frontier:wallet'); await wait(() => home('terra1ttt').n === 1); await settled(); await settled();
  ok('a side that never had a price: the estimate stands', Math.abs(home('terra1ttt').total - 10) < 1e-9 && home('terra1ttt').low === false, JSON.stringify(home('terra1ttt')));
  W.pair = null;
}

group('a pair and a quote that goes, or is hours old (#135 review 6)');
{
  const px = 'fw:perm:px:cw20:terra1late', near = v => Math.abs(home('terra1ttt').total - v) < 1e-9 && Math.abs(last() - v) < 1e-9;
  const all = v => W.extra.length > 0 && W.extra.every(x => Math.abs(x - v) < 1e-9);
  const fresh = async () => {
    await settled(); fire('frontier:locked'); await settled(); await settled(); skew += 25 * 3600e3;
    delete store[px]; delete store['fw:earn:home:terra1ttt']; W.S.ADDR = 'terra1ttt'; W.S.SAVED = null;
    W.lunc = 0.00004; W.lateInLunc = 50000;      // $2
  };
  // one side has never had a price
  await fresh();
  W.pair = ['777000000', '5000000']; W.pairKeys = ['cw20:terra1never', 'cw20:terra1late'];
  fire('frontier:wallet'); await wait(() => home('terra1ttt').n === 1); await settled(); await settled();
  ok('5 tokens at $2, the other side never priced: about $20', near(20) && home('terra1ttt').est === true, JSON.stringify(home('terra1ttt')));
  fire('frontier:locked'); await settled(); skew += 25 * 3600e3; delete store[px]; W.lateInLunc = 0; W.extra.length = 0;
  fire('frontier:wallet'); await settled(); await settled();
  ok('a day later the market gives no quote: still $20, asked again soon', all(20) && near(20) && home('terra1ttt').est && home('terra1ttt').low, JSON.stringify([home('terra1ttt'), W.extra]));
  fire('frontier:locked'); W.lateInLunc = 50000;
  let good = true;
  for (const ms of [60e3, 600e3]) { skew += ms; fire('frontier:wallet'); await settled(); await settled(); if (!near(20) || !all(20)) good = false; fire('frontier:locked'); await settled(); }
  ok('the quote is back: $20 after 1 and 11 minutes, never half', good && home('terra1ttt').low === false, JSON.stringify([home('terra1ttt'), W.extra]));
  W.pairKeys = null;

  // a quote from twelve hours ago, the pool moved since
  await fresh();
  W.pair = ['250000000000', '5000000'];
  fire('frontier:wallet'); await wait(() => home('terra1ttt').total === 20); await settled();
  ok('250,000 LUNC and 5 tokens at $2: $20, both prices in', near(20) && !home('terra1ttt').est && !home('terra1ttt').low, JSON.stringify(home('terra1ttt')));
  fire('frontier:locked'); await settled(); skew += 12 * 3600e3;
  W.pair = ['125000000000', '10000000']; W.lateInLunc = 12500;                // $0.50
  let free; W.priceHold = new Promise(r => { free = r; }); W.extra.length = 0;
  fire('frontier:wallet'); await nap(400);
  ok('the new quote is late: about $10, not $25', near(10) && !W.extra.some(v => v > 20.0001), JSON.stringify([home('terra1ttt'), W.extra]));
  ok('marked as an estimate, and read again at the next opening', home('terra1ttt').est === true && home('terra1ttt').low === true);
  fire('frontier:locked'); W.priceHold = null; free(); await settled();
  good = true;
  for (const ms of [60e3, 600e3]) { skew += ms; W.extra.length = 0; fire('frontier:wallet'); await settled(); await settled(); if (!near(10) || !all(10) || home('terra1ttt').est) good = false; fire('frontier:locked'); await settled(); }
  ok('it came while locked: $10 with both prices after 1 and 11 minutes', good && home('terra1ttt').low === false, JSON.stringify([home('terra1ttt'), W.extra]));
  W.pair = null; delete store['fw:earn:found:terra1ttt'];

  // the same lateness on a single token: the old price stands, not for ten minutes
  await fresh(); W.S.ADDR = 'terra1uuu'; W.farm.terra1uuu = '5000000';
  store['fw:earn:found:terra1uuu'] = JSON.stringify({ at: Date.now(), swept: Date.now(), tried: Date.now(), left: [], list: [{ kind: 'stake', contract: 'terra1farm' }] });
  fire('frontier:wallet'); await wait(() => home('terra1uuu').total === 10); await settled();
  fire('frontier:locked'); await settled(); skew += 12 * 3600e3; W.lateInLunc = 12500;
  W.priceHold = new Promise(r => { free = r; }); fire('frontier:wallet'); await nap(400);
  ok('a staked token, its quote late: marked', home('terra1uuu').low === true, JSON.stringify(home('terra1uuu')));
  fire('frontier:locked'); W.priceHold = null; free(); await settled(); skew += 60e3; fire('frontier:wallet');
  ok('a minute later: the new price', await wait(() => Math.abs(home('terra1uuu').total - 2.5) < 1e-9), JSON.stringify(home('terra1uuu')));
}
report();
