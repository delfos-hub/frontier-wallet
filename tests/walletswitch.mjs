/* Switching wallets on a screen whose reads wait for the move (#77 review).

   Wallet A has a transaction in Activity and a GRAM purchase on Home; B has
   neither. Right after the switch, before any delayed read runs, B must show
   nothing of A's: no Activity rows, no deal amount, no Open button that goes to
   A's tab. After the delay B's own data is drawn. Both delays are run: 280 ms
   (desktop) and 460 ms (phone).

   The handlers are lifted from activity.js and gram.js as they are and run
   against small stand-ins for the page and the timers.

       node tests/walletswitch.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const act = fs.readFileSync(path.resolve('assets/js/activity.js'), 'utf8');
const gram = fs.readFileSync(path.resolve('assets/js/gram.js'), 'utf8');
const lift = (src, head) => {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('not found: ' + head);
  let d = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}' && --d === 0) return src.slice(i, j + 1);
  }
};
const A = 'terra1' + 'a'.repeat(38), B = 'terra1' + 'b'.repeat(38);

function page(){
  const els = {};
  const el = id => (els[id] = els[id] || { id, innerHTML: '', textContent: '', hidden: false, className: '',
    classList: (() => { const c = new Set(); return { add: x => c.add(x), remove: x => c.delete(x), toggle: (x, on) => { if (on === undefined ? !c.has(x) : on) c.add(x); else c.delete(x); }, contains: x => c.has(x) }; })(),
    querySelectorAll: () => [] });
  const L = {};
  const doc = { getElementById: el, addEventListener: (t, f) => { (L[t] = L[t] || []).push(f); }, documentElement: { classList: { contains: () => false } }, hidden: false };
  return { el, doc, fire: (t, detail) => (L[t] || []).forEach(f => f(detail ? { detail } : {})) };
}
// a localStorage of its own for each run
const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
// timers that run only when the test moves the clock
function clock(){
  let t = 0; const q = [];
  return { setTimeout: (f, ms) => { q.push({ at: t + ms, f }); return q.length; }, clearTimeout: () => {},
    advance(ms){ t += ms; q.sort((a, b) => a.at - b.at); while (q.length && q[0].at <= t) q.shift().f(); } };
}

for (const [where, dk, delay] of [['desktop', true, 280], ['phone', false, 460]]) {
  group('Activity, ' + where + ' (' + delay + ' ms)');
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    const txOf = { [A]: [{ txhash: 'A1' }], [B]: [{ txhash: 'B1' }] };
    const env = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'cachedFor', 'chainFor',
      `let ALL = [], LOADED = '', LOADED_FOR = '', MORE = true, SHOWN = 40;
       const $ = s => document.getElementById(s.replace('#', ''));
       const cached = me => cachedFor[me] || null;
       const clearSummary = () => { document.getElementById('ac-sum').innerHTML = ''; };
       function render(){ document.getElementById('ac-list').innerHTML = ALL.map(t => '<div class="ac-row" data-h="' + t.txhash + '">' + t.txhash + '</div>').join(''); }
       // the read itself: what the chain has for the wallet open now
       function load(){ const me = S.ADDR; if (LOADED === me) return; LOADED_FOR = me; ALL = chainFor[me].slice(); LOADED = me; render(); }
       ${act.slice(act.indexOf('const later = fn =>'), act.indexOf(';', act.indexOf('const later = fn =>')) + 1)}
       ${act.slice(act.indexOf("document.addEventListener('frontier:wallet', () => {"), act.indexOf('});', act.indexOf("document.addEventListener('frontier:wallet', () => {")) + 3)}
       return { load, later, rows: () => document.getElementById('ac-list').innerHTML };`)(P.doc, S, C.setTimeout, C.clearTimeout, {}, txOf);
    env.load();
    ok('A’s Activity shows A’s transaction', /data-h="A1"/.test(env.rows()));
    P.el('ac-sum').innerHTML = 'A figures';
    S.ADDR = B; P.fire('frontier:wallet');
    env.later(env.load);                     // B's Activity opened before its background read
    ok('right after the switch: no row of A’s, a reading state instead', !/A1/.test(env.rows()) && /Reading the chain/.test(env.rows()), env.rows());
    ok('and none of A’s figures', P.el('ac-sum').innerHTML === '');
    C.advance(delay - 1);
    ok('still nothing of A’s just before the read', !/A1/.test(env.rows()));
    C.advance(1);
    ok('after ' + delay + ' ms: B’s own transaction', /data-h="B1"/.test(env.rows()) && !/A1/.test(env.rows()), env.rows());
  }
  {
    // B has a kept list: shown at once instead of the reading state
    const P = page(), C = clock(), S = { ADDR: A };
    const env = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'cachedFor', 'chainFor',
      `let ALL = [], LOADED = '', LOADED_FOR = '', MORE = true, SHOWN = 40;
       const cached = me => cachedFor[me] || null;
       const clearSummary = () => {};
       function render(){ document.getElementById('ac-list').innerHTML = ALL.map(t => '<div class="ac-row">' + t.txhash + '</div>').join(''); }
       function load(){ const me = S.ADDR; LOADED_FOR = me; ALL = chainFor[me].slice(); LOADED = me; render(); }
       ${act.slice(act.indexOf("document.addEventListener('frontier:wallet', () => {"), act.indexOf('});', act.indexOf("document.addEventListener('frontier:wallet', () => {")) + 3)}
       return { load, rows: () => document.getElementById('ac-list').innerHTML };`)(P.doc, S, C.setTimeout, C.clearTimeout, { [B]: [{ txhash: 'Bkept' }] }, { [A]: [{ txhash: 'A1' }], [B]: [] });
    env.load();
    S.ADDR = B; P.fire('frontier:wallet');
    ok('B’s kept history is shown at once, nothing of A’s', /Bkept/.test(env.rows()) && !/A1/.test(env.rows()), env.rows());
  }

  group('GRAM card on Home, ' + where + ' (' + delay + ' ms)');
  {
    const P = page(), C = clock(), S = { ADDR: A };
    const card = P.el('xc-gram');
    const opened = [];
    const buys = { [A]: { x: { stage: 'announced', lunc: '25000000', gram: '3000000000', timeout: String(Date.now() + 3600e3) } }, [B]: {} };
    let market = 0;
    const env = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'buysFor', 'opened', 'marketRead', 'localStorage',
      `const $ = s => document.getElementById(s.replace('#', ''));
       const addrOf = () => S.ADDR;
       const card = $('#xc-gram');
       const now = () => Date.now(), lockOver = t => now() >= Number(t);
       const human = (raw, dec) => String(Number(raw) / Math.pow(10, dec));
       const hm = () => '1 h';
       const buysOf = a => buysFor[a] || {};
       const ownDeals = () => [];
       const mineFor = () => ({});
       const homeMarket = () => { marketRead(); };
       const onHome = () => true;
       const SEEN = new Set(), watchTakes = () => {};
       const badge = () => {}, waitingIn = () => [], knownTakes = () => [];
       let TAKES = []; const drawTakes = () => {}, load = () => {}; const drawKnown = () => {};
       function openSwap(name){ opened.push(name); }
       const NET = { name: 'testnet' };
       ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
       ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
       ${gram.slice(gram.indexOf('let HOME_AT = 0, HOME_TAB'), gram.indexOf(';', gram.indexOf('let HOME_AT = 0, HOME_TAB')) + 1)}
       ${lift(gram, 'function homeDeal(')}
       ${gram.slice(gram.indexOf('function homeCard(force)'), gram.indexOf('\n', gram.indexOf('function homeCard(force)')))}
       ${gram.slice(gram.indexOf('const later = fn =>'), gram.indexOf(';', gram.indexOf('const later = fn =>')) + 1)}
       ${gram.slice(gram.indexOf("let CARD_FOR = '';"), gram.indexOf('\n});', gram.indexOf("let CARD_FOR = '';")) + 4)}
       return { homeDeal, homeCard, later, paintBook, setBook: b => { BOOK_HOME = b; }, goDeal: () => openSwap(HOME_TAB), shown: () => !$('#xc-gram-deal').hidden };`)(P.doc, S, C.setTimeout, C.clearTimeout, buys, opened, () => { market++; }, mem());
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    env.homeDeal();
    ok('A’s Home shows the purchase and its amount', env.shown() && /Buying 25 LUNC/.test(P.el('xc-gram-deal-t').textContent), P.el('xc-gram-deal-t').textContent);
    env.goDeal();
    ok('A’s Open button goes to the Buy tab', opened.pop() === 'buy');
    S.ADDR = B; P.fire('frontier:wallet');
    env.later(() => env.homeCard(false));    // Home shown after the switch: the read waits for the move
    ok('right after the switch: B’s card shows no deal', !env.shown() && !card.classList.contains('busy') && !card.classList.contains('hot'));
    ok('its market stats are back in place of A’s amount', P.el('xc-gram-stats').hidden === false && P.el('xc-gram-acts').hidden === false);
    env.goDeal();
    ok('and the deal action no longer goes to A’s tab', opened.pop() === '');
    ok('the market read has not run yet', market === 0);
    C.advance(delay);
    ok('after ' + delay + ' ms: the market read runs, B still has no deal', market === 1 && !env.shown());
  }
}
group('GRAM Home card: the same book painted for the wallet that is open (#100 review)');
{
  const P = page(), C = clock(), S = { ADDR: A };
  let reads = 0;
  const env = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'buysFor', 'opened', 'marketRead', 'localStorage',
    `const $ = s => document.getElementById(s.replace('#', ''));
     const addrOf = () => S.ADDR;
     const card = $('#xc-gram');
     const now = () => Math.floor(Date.now() / 1000), lockOver = t => now() >= Number(t);
     const human = (raw, dec) => String(Number(raw) / Math.pow(10, dec));
     const hm = () => '1 h';
     const buysOf = a => buysFor[a] || {};
     const ownDeals = () => [];
     const mineFor = () => ({});
     // a refresh that fails (the offers service answers 503): the book stays
     const homeMarket = () => { marketRead(); };
     const onHome = () => true;
     const SEEN = new Set(), watchTakes = () => {};
     const badge = () => {}, waitingIn = () => [], knownTakes = () => [];
     let TAKES = []; const drawTakes = () => {}, load = () => {}; const drawKnown = () => {};
     function openSwap(name){ opened.push(name); }
     const NET = { name: 'testnet' };
     ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
     ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
     ${gram.slice(gram.indexOf('let HOME_AT = 0, HOME_TAB'), gram.indexOf(';', gram.indexOf('let HOME_AT = 0, HOME_TAB')) + 1)}
     ${lift(gram, 'function homeDeal(')}
     ${gram.slice(gram.indexOf('function homeCard(force)'), gram.indexOf('\n', gram.indexOf('function homeCard(force)')))}
     ${gram.slice(gram.indexOf('const later = fn =>'), gram.indexOf(';', gram.indexOf('const later = fn =>')) + 1)}
     ${gram.slice(gram.indexOf("let CARD_FOR = '';"), gram.indexOf('\n});', gram.indexOf("let CARD_FOR = '';")) + 4)}
     return { paintBook, homeCard, setBook: b => { BOOK_HOME = b; } };`)(P.doc, S, C.setTimeout, C.clearTimeout, {}, [], () => { reads++; }, mem());
  const card = () => ({ mine: !P.el('xc-gram-mine').hidden, line: P.el('xc-gram-mine-t').textContent, pill: P.el('xc-gram-live').hidden ? '' : P.el('xc-gram-live').textContent, price: P.el('xc-gram-price').textContent });
  // A is the only seller: one offer of A's
  P.fire('frontier:wallet', { addr: A });
  env.setBook({ offers: [{ maker: A, price: '50000000000', live: true, remaining_lunc: '20000000', expires: Math.floor(Date.now() / 1000) + 3600 }], policy: {} });
  env.paintBook();
  let c = card();
  ok('A: its own line, and "No other offers" for A to buy', c.mine && /Your offer is live/.test(c.line) && c.pill === 'No other offers' && c.price === '—', JSON.stringify(c));
  S.ADDR = B; P.fire('frontier:wallet', { addr: B });
  c = card();
  ok('switch to B, at once: A’s line is gone', !c.mine);
  ok('B sees A’s offer as one to buy: the count and the price, at once', c.pill === '1 offer live' && c.price === '1 GRAM = 20,000 LUNC', JSON.stringify(c));
  env.homeCard(true); C.advance(1000);
  c = card();
  ok('a failed refresh leaves B’s figures in place', c.pill === '1 offer live' && c.price === '1 GRAM = 20,000 LUNC' && !c.mine, JSON.stringify(c));
  S.ADDR = A; P.fire('frontier:wallet', { addr: A });
  c = card();
  ok('back to A: its line again, and nothing to buy', c.mine && c.pill === 'No other offers', JSON.stringify(c));
}
{
  // a wallet with nothing read for it and nothing kept: no figures, not another wallet's
  const P = page(), S = { ADDR: 'terra1' + 'd'.repeat(38) };
  const env = new Function('document', 'S', 'localStorage',
    `const $ = s => document.getElementById(s.replace('#', ''));
     const addrOf = () => S.ADDR, now = () => Math.floor(Date.now() / 1000), human = (r, d) => String(Number(r) / Math.pow(10, d));
     const NET = { name: 'testnet' };
     ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
     ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
     return { paintBook };`)(P.doc, S, mem());
  P.el('xc-gram-deal').hidden = true;
  P.el('xc-gram-price').textContent = '1 GRAM = 1 LUNC';
  env.paintBook();
  ok('nothing read and nothing kept for this wallet: dashes and no pill', P.el('xc-gram-live').hidden && P.el('xc-gram-price').textContent === '—' && P.el('xc-gram-mine').hidden);
}
const gov = fs.readFileSync(path.resolve('assets/js/gov.js'), 'utf8');
const notifySrc = fs.readFileSync(path.resolve('assets/js/notify.js'), 'utf8');
const C3 = 'terra1' + 'c'.repeat(38);
// the Activity handler with a render that marks the wallet on screen as the real one does
const mkAct = (P, C, S, cachedFor, chainFor) => new Function('document', 'S', 'setTimeout', 'clearTimeout', 'cachedFor', 'chainFor',
  `let ALL = [], LOADED = '', LOADED_FOR = '', MORE = true, SHOWN = 40, ON_SCREEN = '';
   const $ = s => document.getElementById(s.replace('#', ''));
   const cached = me => cachedFor[me] || null;
   const clearSummary = () => { document.getElementById('ac-sum').innerHTML = ''; };
   function render(){ ON_SCREEN = S.ADDR;
     document.getElementById('ac-list').innerHTML = ALL.map(t => '<div class="ac-row" data-h="' + t.txhash + '">' + t.txhash + '</div>').join('');
     document.getElementById('ac-note').textContent = ALL.length ? ALL.length + ' transactions read so far.' : ''; }
   function load(){ const me = S.ADDR; if (LOADED === me) return; LOADED_FOR = me; ALL = chainFor[me].slice(); LOADED = me; render(); }
   ${act.slice(act.indexOf('const later = fn =>'), act.indexOf(';', act.indexOf('const later = fn =>')) + 1)}
   ${act.slice(act.indexOf("document.addEventListener('frontier:wallet', () => {"), act.indexOf('});', act.indexOf("document.addEventListener('frontier:wallet', () => {")) + 3)}
   return { load, later, rows: () => document.getElementById('ac-list').innerHTML, note: () => document.getElementById('ac-note').textContent };`)(P.doc, S, C.setTimeout, C.clearTimeout, cachedFor, chainFor);

for (const [where, dk, delay] of [['desktop', true, 280], ['phone', false, 460]]) {
  group('#77 review on 5dfbf17, ' + where + ' (' + delay + ' ms)');
  // Activity: A -> B (B's kept row drawn, Activity not opened) -> C
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    const env = mkAct(P, C, S, { [B]: [{ txhash: 'Bkept' }] }, { [A]: [{ txhash: 'A1' }], [B]: [{ txhash: 'B1' }], [C3]: [{ txhash: 'C1' }] });
    env.load();
    S.ADDR = B; P.fire('frontier:wallet');
    ok('A -> B: B’s kept row, nothing of A’s', /Bkept/.test(env.rows()) && !/A1/.test(env.rows()));
    S.ADDR = C3; P.fire('frontier:wallet');
    env.later(env.load);
    ok('B -> C before C’s read: no row of B’s (or A’s), the reading state', !/Bkept|B1|A1/.test(env.rows()) && /Reading the chain/.test(env.rows()), env.rows());
    ok('and no count from another wallet', env.note() === '', env.note());
    C.advance(delay);
    ok('after the read: C’s own row only', /C1/.test(env.rows()) && !/Bkept|A1/.test(env.rows()), env.rows());
  }
  // Activity: A (count on screen) -> empty B
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    const env = mkAct(P, C, S, {}, { [A]: [{ txhash: 'A1' }, { txhash: 'A2' }], [B]: [] });
    env.load();
    ok('A’s count is on screen', /2 transactions/.test(env.note()));
    S.ADDR = B; P.fire('frontier:wallet'); env.later(env.load);
    ok('A -> empty B: no count of A’s under the reading state', env.note() === '' && /Reading the chain/.test(env.rows()), env.note());
    C.advance(delay);
    ok('after B’s read: B’s own (empty) state, still no count of A’s', env.note() === '' && !/A1/.test(env.rows()));
  }

  // Vote: A voted Yes, B has not voted
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    const obs = [];
    const kept = { [A]: { vote: 'Yes' } };
    const reads = [];
    const G = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'MutationObserver', 'kept', 'reads',
      `let DATA = null;
       const $ = s => document.getElementById(s.replace('#', ''));
       const addrOf = () => S.ADDR;
       const keptRaw = a => kept[a] || null;
       const keepRaw = r => { kept[r.addr] = r; };
       const build = k => Object.assign({}, k);
       const esc = String;
       const draw = () => { $('#gov-body').innerHTML = DATA.vote ? 'You voted ' + DATA.vote : 'You have not voted'; };
       const validators = () => Promise.resolve();
       const badgeFromData = () => {};
       const fetchRaw = a => new Promise(r => reads.push({ a, done: v => r(Object.assign({ addr: a }, v)) }));
       ${gov.slice(gov.indexOf('const later = fn =>'), gov.indexOf(';', gov.indexOf('const later = fn =>')) + 1)}
       ${gov.slice(gov.indexOf("let LOADING = '', LOAD_AGAIN = false;"), gov.indexOf('/* ---------------- one proposal'))}
       ${gov.slice(gov.indexOf("(function () {\n  const st = document.getElementById('st-gov');"), gov.indexOf('})();', gov.indexOf("(function () {\n  const st = document.getElementById('st-gov');")) + 5)}
       return { body: () => $('#gov-body').innerHTML };`)(P.doc, S, C.setTimeout, C.clearTimeout,
       class { constructor(cb){ this.cb = cb; } observe(el){ obs.push({ el, cb: this.cb }); } }, kept, reads);
    const st = P.el('st-gov');
    const open = () => { st.classList.add('on'); obs.filter(o => o.el === st).forEach(o => o.cb()); };
    const close = () => { st.classList.remove('on'); obs.filter(o => o.el === st).forEach(o => o.cb()); };
    open(); C.advance(delay); reads.shift().done({ vote: 'Yes' }); await new Promise(r => setTimeout(r, 0));
    ok('A’s Vote says You voted Yes', /You voted Yes/.test(G.body()), G.body());
    close();
    S.ADDR = B; P.fire('frontier:wallet');
    open();
    ok('B’s Vote opened: A’s vote is gone at once (reading state)', !/You voted Yes/.test(G.body()) && /Reading proposals/.test(G.body()), G.body());
    C.advance(delay - 1);
    ok('still no vote of A’s through the delay', !/You voted Yes/.test(G.body()));
    C.advance(1);
    ok('then B’s read starts', reads.length === 1 && reads[0].a === B);
    reads.shift().done({ vote: '' }); await new Promise(r => setTimeout(r, 0));
    ok('and B’s own state: not voted', /You have not voted/.test(G.body()), G.body());
    // B with a kept state: shown at once
    close(); S.ADDR = A; P.fire('frontier:wallet'); open();
    ok('back to A: A’s kept vote shown at once, before the read', /You voted Yes/.test(G.body()));
  }

  // GRAM: a waiting-buyer badge on screen, a late answer for A, and the New
  // buyer card through the real notification queue (notify.js)
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    P.doc.querySelector = () => null;
    P.doc.createElement = () => ({ addEventListener(){}, set textContent(v){}, set className(v){}, set type(v){} });
    ['nt-card', 'nt-btns'].forEach(id => { P.el(id).appendChild = () => {}; });
    const shows = [];
    const NT = new Function('document', '$', 'iconHTML', 'paintIcons', 'buzz', 'setInterval', 'clearInterval', 'window',
      notifySrc.replace(/^import .*$/mg, '') .replace(/^export .*$/mg, '') + '\nreturn { notify, dismiss };')(
      P.doc, q => P.doc.getElementById(q.replace('#', '')), () => '', () => {}, () => shows.push(P.el('nt-title').textContent),
      () => 0, () => {}, {});
    const asks = [];
    const take = { ton_lock: 'L1', status: 'pending', created: Date.now() / 1000, lunc: '5000000', gram: '1000000000' };
    const W = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'asks', 'notify', 'dismiss',
      `const $ = s => document.getElementById(s.replace('#', ''));
       const addrOf = () => S.ADDR;
       const card = $('#xc-gram');
       const now = () => Date.now() / 1000;
       const human = (raw, dec) => String(Number(raw) / Math.pow(10, dec));
       const hm = () => '1 h'; const left = () => '10 min';
       const buysOf = () => ({}); const ownDeals = () => []; const mineFor = () => ({});
       const LABS = true; let LOADING = false, TAKES = [], POLICY = { answer_window_sec: 900 };
       const setPolicy = () => {}; const resolveIds = () => Promise.resolve(); const checkFinished = () => {}; const finals = () => ({});
       const drawTakes = () => {}; const openDeal = () => {}; const drawKnown = () => {}; const load = () => {};
       const api = () => new Promise(r => asks.push(r));
       let HOME_AT = 0, HOME_TAB = '', WAITING_N = 0;
       const NET = { name: 'testnet' };
       ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
       ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
       ${lift(gram, 'function homeDeal(')}
       ${gram.slice(gram.indexOf("let CARD_FOR = '';"), gram.indexOf('\n});', gram.indexOf("let CARD_FOR = '';")) + 4)}
       ${gram.slice(gram.indexOf('const SEEN = new Set();'), gram.indexOf('function badge(n)'))}
       ${lift(gram, 'function badge(n)')}
       ${gram.slice(gram.indexOf('function windowLeft(t)'), gram.indexOf('// the Sell tab with this deal in view'))}
       ${lift(gram, 'async function watchTakes()')}
       let LAST_SWEEP = 0;
       return { watchTakes, n: () => $('#xc-gram-n'), deal: () => !$('#xc-gram-deal').hidden, go: () => $('#xc-gram-deal-go').textContent };`)(P.doc, S, C.setTimeout, C.clearTimeout, asks, NT.notify, NT.dismiss);
    const flush = () => new Promise(r => setTimeout(r, 0));
    const answer = async (takes) => { C.advance(0); const r = asks.shift(); if (r) r({ takes }); await flush(); await flush(); };
    const cardUp = () => P.el('nt-card').hidden === false;
    P.el('st-gram'); P.doc.hidden = false;
    S.ADDR = A; P.fire('frontier:wallet', { addr: A }); await answer([take]);
    ok('A: one buyer waiting, the badge shows 1 and the card says Answer', W.n().hidden === false && W.n().textContent === '1' && W.deal() && W.go() === 'Answer');
    ok('the New buyer card is up in A, once', cardUp() && shows.length === 1);
    S.ADDR = B; P.fire('frontier:wallet', { addr: B });
    ok('switch to B: the badge is cleared at once', W.n().hidden === true && W.deal() === false);
    ok('and A’s New buyer card leaves the screen', !cardUp());
    await answer([]);
    ok('B’s own answer (no buyer): still clear, no card shown in B', W.n().hidden === true && W.deal() === false && !cardUp() && shows.length === 1);
    // a poll for A still in flight lands after the switch
    S.ADDR = A; const w = W.watchTakes(); S.ADDR = B; P.fire('frontier:wallet', { addr: B });
    asks.shift()({ takes: [take, Object.assign({}, take, { ton_lock: 'L2' })] }); await w; await flush();
    ok('A’s late answer: no badge, no Answer on B’s card, no card shown in B', W.n().hidden === true && W.deal() === false && !cardUp() && shows.length === 1);
    await answer([]);
    // back on A: its card comes up from the queue, once
    S.ADDR = A; P.fire('frontier:wallet', { addr: A });
    ok('back on A: the New buyer card is up again', cardUp() && /5 LUNC for 1 GRAM/.test(P.el('nt-title').textContent));
    await answer([take]);
    ok('and the badge shows its waiting buyer again', W.n().hidden === false && W.n().textContent === '1' && W.go() === 'Answer');
    ok('the card appeared exactly once on the return (A’s read adds no second one)', shows.length === 2, JSON.stringify(shows));
    // A locked and unlocked: the same wallet keeps its card at once
    P.fire('frontier:wallet', { addr: A });
    ok('unlocking the same wallet keeps the badge and the Answer button, before any read', W.n().hidden === false && W.n().textContent === '1' && W.deal() && W.go() === 'Answer');
    ok('and no card is shown twice', shows.length === 2);
    // the server then says the buyer no longer waits: the card goes at once
    await answer([Object.assign({}, take, { status: 'answered' })]);
    ok('the server confirms the buyer no longer waits: the card leaves the screen at once', !cardUp() && W.n().hidden === true, P.el('nt-card').hidden);
    await answer([take]);
    ok('and it does not come back on a later read', !cardUp() && shows.length === 2);
  }
  // GRAM: older and incomplete takes answers keep the card; stale cards go in one step (#77 review on 6d15fdc)
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    P.doc.querySelector = () => null;
    P.doc.createElement = () => ({ addEventListener(){}, set textContent(v){}, set className(v){}, set type(v){} });
    ['nt-card', 'nt-btns'].forEach(id => { P.el(id).appendChild = () => {}; });
    const shows = [];
    const NT = new Function('document', '$', 'iconHTML', 'paintIcons', 'buzz', 'setInterval', 'clearInterval', 'window',
      notifySrc.replace(/^import .*$/mg, '') .replace(/^export .*$/mg, '') + '\nreturn { notify, dismiss };')(
      P.doc, q => P.doc.getElementById(q.replace('#', '')), () => '', () => {}, () => shows.push(P.el('nt-title').textContent),
      () => 0, () => {}, {});
    const asks = [];
    const take = { ton_lock: 'L1', status: 'pending', created: Date.now() / 1000, lunc: '5000000', gram: '1000000000' };
    const W = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'asks', 'notify', 'dismiss',
      `const $ = s => document.getElementById(s.replace('#', ''));
       const addrOf = () => S.ADDR;
       const card = $('#xc-gram');
       const now = () => Date.now() / 1000;
       const human = (raw, dec) => String(Number(raw) / Math.pow(10, dec));
       const hm = () => '1 h'; const left = () => '10 min';
       const buysOf = () => ({}); const ownDeals = () => []; const mineFor = () => ({});
       const LABS = true; let LOADING = false, TAKES = [], POLICY = { answer_window_sec: 900 };
       const setPolicy = () => {}; const resolveIds = () => Promise.resolve(); const checkFinished = () => {}; const finals = () => ({});
       const drawTakes = () => {}; const openDeal = () => {}; const drawKnown = () => {}; const load = () => {};
       const api = () => new Promise(r => asks.push(r));
       let HOME_AT = 0, HOME_TAB = '', WAITING_N = 0;
       const NET = { name: 'testnet' };
       ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
       ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
       ${lift(gram, 'function homeDeal(')}
       ${gram.slice(gram.indexOf("let CARD_FOR = '';"), gram.indexOf('\n});', gram.indexOf("let CARD_FOR = '';")) + 4)}
       ${gram.slice(gram.indexOf('const SEEN = new Set();'), gram.indexOf('function badge(n)'))}
       ${lift(gram, 'function badge(n)')}
       ${gram.slice(gram.indexOf('function windowLeft(t)'), gram.indexOf('// the Sell tab with this deal in view'))}
       ${lift(gram, 'async function watchTakes()')}
       let LAST_SWEEP = 0;
       return { watchTakes, n: () => $('#xc-gram-n'), deal: () => !$('#xc-gram-deal').hidden, go: () => $('#xc-gram-deal-go').textContent };`)(P.doc, S, C.setTimeout, C.clearTimeout, asks, NT.notify, NT.dismiss);
    const flush = () => new Promise(r => setTimeout(r, 0));
    const answer = async (takes) => { C.advance(0); const r = asks.shift(); if (r) r({ takes }); await flush(); await flush(); };
    const cardUp = () => P.el('nt-card').hidden === false;
    // one read of the takes, answered with this body
    const raw = async (body) => { const w = W.watchTakes(); await flush(); const r = asks.shift(); r(body); await w; await flush(); };
    const poll = takes => raw({ takes });
    const take2 = Object.assign({}, take, { ton_lock: 'L2', lunc: '7000000' });
    P.el('st-gram'); P.doc.hidden = false;
    P.fire('frontier:wallet', { addr: A }); await answer([take, take2]);
    ok('two buyers: the first card is up, the second waits in the queue', cardUp() && shows.length === 1);
    // an older read lands after a newer one
    const older = W.watchTakes(); const olderAsk = asks.shift();
    const newer = W.watchTakes(); asks.shift()({ takes: [take, take2] }); await newer; await flush();
    olderAsk({ takes: [] }); await older; await flush();
    ok('an older answer without the buyers, landing after a newer one, keeps the card and the badge',
      cardUp() && W.n().textContent === '2' && shows.length === 1, W.n().textContent);
    // incomplete answers
    const home2 = () => W.n().hidden === false && W.n().textContent === '2' && W.deal() && W.go() === 'Answer';
    await raw({});
    ok('an answer with no takes list keeps the card, the badge at 2 and Answer', cardUp() && shows.length === 1 && home2());
    await raw({ takes: [{ ton_lock: 'L1' }, { ton_lock: 'L2' }] });
    ok('both buyers listed without a status: card, badge 2 and Answer kept', cardUp() && shows.length === 1 && home2(), W.n().textContent);
    await raw({ takes: [], next: 'p2' });
    ok('a partial page { takes: [], next } that leaves them out: card, badge 2 and Answer kept', cardUp() && shows.length === 1 && home2(), W.n().textContent);
    // a complete empty list: both buyers gone, everything clears together
    await poll([]);
    ok('a complete empty list clears the badge and the Answer button', W.n().hidden === true && W.deal() === false);
    ok('and the card on screen in the same step', !cardUp());
    ok('the queued card is removed with it: no second card, no chime in between', shows.length === 1, JSON.stringify(shows));
    await poll([]);
    ok('nothing comes back on the next read', !cardUp() && shows.length === 1 && W.n().hidden === true);
  }
  // the Sell screen's read and the poll share one confirmed state, and a
  // wallet's Home comes back with its notification (#77 review on d25f319)
  {
    const mk = () => {
      const P = page(), C = clock(), S = { ADDR: A };
      P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
      const R = { rows: [], said: [], answered: 0, hist: [] };
      P.doc.querySelector = sel => { const m = /data-ton="([^"]+)"/.exec(sel); return m && R.rows.includes(m[1])
        ? { scrollIntoView(){}, classList: { remove(){}, add(){} }, offsetWidth: 0, querySelector: () => ({}) } : null; };
      P.doc.createElement = () => ({ addEventListener(){}, set textContent(v){}, set className(v){}, set type(v){} });
      ['nt-card', 'nt-btns'].forEach(id => { P.el(id).appendChild = () => {}; });
      const shows = [], cards = [];
      const NT = new Function('document', '$', 'iconHTML', 'paintIcons', 'buzz', 'setInterval', 'clearInterval', 'window',
        notifySrc.replace(/^import .*$/mg, '') .replace(/^export .*$/mg, '') + '\nreturn { notify, dismiss };')(
        P.doc, q => P.doc.getElementById(q.replace('#', '')), () => '', () => {}, () => shows.push(P.el('nt-title').textContent),
        () => 0, () => {}, {});
      const asks = [];
      const W = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'asks', 'notify', 'dismiss', 'R',
        `const $ = s => document.getElementById(s.replace('#', ''));
         const addrOf = () => S.ADDR;
         const card = $('#xc-gram');
         const now = () => Date.now() / 1000;
         const human = (raw, dec) => String(Number(raw) / Math.pow(10, dec));
         const hm = () => '1 h'; const left = () => '10 min';
         const buysOf = () => ({}); const ownDeals = () => []; const mineFor = () => ({});
         const LABS = true; let LOADING = false, TAKES = [], POLICY = { answer_window_sec: 900 };
         let POLICY_ERR = '', BAL = 0n, COMMIT = null, LOADED_FOR = '', BOOK = [];
         const readRoom = me => Promise.resolve({ me, balance: 0n, lunc: 0n }), balanceOf = () => Promise.resolve({}), setRoom = () => {};
         let LOAD_FOR = '', LOAD_GEN = 0;
         const PAUSED_MSG = '';
         const setPolicy = () => {}; const resolveIds = () => Promise.resolve(); const checkFinished = () => {}; const finals = () => ({});
         const NET = { lcd: '' }; const getJSON = () => Promise.resolve({});
         const showTon = () => {}, loadMarket = () => {}, drawOffers = () => {}, drawBook = () => {}, drawBuys = () => {},
               dutyPaint = () => {}, tgStatus = () => {}, preview = () => {}, report_ = () => {}, tonKey = () => 'k';
         const localStorage = { getItem: () => null };
         function say(id, t){ R.said.push(t || ''); }
         // the Sell tab draws a row for each buyer still waiting
         const drawTakes = l => { R.rows = l.filter(t => t.status === 'pending').map(t => t.ton_lock); R.hist.push(R.rows.slice()); };
         const go = () => { $('#st-gram').classList.add('on'); }; const tab = () => {};
         const answerTake = () => { R.answered++; };
         const CSS = { escape: x => x };
         const api = p => p === '/offers' ? Promise.resolve({ policy: {}, offers: [] }) : new Promise(r => asks.push(r));
         let HOME_AT = 0, HOME_TAB = '', WAITING_N = 0;
         ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
         ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
         ${lift(gram, 'function homeDeal(')}
         ${gram.slice(gram.indexOf("let CARD_FOR = '';"), gram.indexOf('\n});', gram.indexOf("let CARD_FOR = '';")) + 4)}
         ${gram.slice(gram.indexOf('const SEEN = new Set();'), gram.indexOf('function badge(n)'))}
         ${lift(gram, 'function badge(n)')}
         ${gram.slice(gram.indexOf('function windowLeft(t)'), gram.indexOf('// the Sell tab with this deal in view'))}
         ${lift(gram, 'async function openDeal(')}
         ${gram.slice(gram.indexOf('const TAKES_STATS = new Map();'), gram.indexOf('async function load()'))}
         ${lift(gram, 'async function load()')}
         ${lift(gram, 'async function watchTakes()')}
         let LAST_SWEEP = 0;
         return { watchTakes, load, n: () => $('#xc-gram-n'), deal: () => !$('#xc-gram-deal').hidden, go: () => $('#xc-gram-deal-go').textContent };`)(
        P.doc, S, C.setTimeout, C.clearTimeout, asks, n => { cards.push(n); NT.notify(n); }, NT.dismiss, R);
      P.el('st-gram'); P.doc.hidden = false;
      const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
      const raw = async body => { const w = W.watchTakes(); await flush(); asks.shift()(body); await w; await flush(); };
      return { P, C, S, R, W, NT, asks, shows, cards, flush, raw, cardUp: () => P.el('nt-card').hidden === false };
    };
    const take = { ton_lock: 'L1', status: 'pending', created: Date.now() / 1000, lunc: '5000000', gram: '1000000000' };
    const home = (E, k) => k ? E.W.n().hidden === false && E.W.n().textContent === String(k) && E.W.deal() && E.W.go() === 'Answer'
                             : E.W.n().hidden === true && E.W.deal() === false;
    // 1a. Answer on the notification, the Sell read returns a partial page
    {
      const E = mk();
      E.P.fire('frontier:wallet', { addr: A }); E.C.advance(0); E.asks.shift()({ takes: [take] }); await E.flush();
      ok('one confirmed buyer: badge 1, Answer and the card', home(E, 1) && E.cardUp() && E.cards.length === 1);
      const od = E.cards[0].actions[0].run(); await E.flush();
      E.asks.shift()({ takes: [], next: 'p2' });
      for (let k = 0; k < 25; k++) { E.C.advance(250); await E.flush(); }
      await od;
      ok('Answer, and Sell gets { takes: [], next }: the buyer is still there, its answer sheet opens',
        E.R.rows.includes('L1') && E.R.answered === 1, JSON.stringify(E.R));
      ok('no “no longer waiting” message, and Home still shows 1 with Answer', !E.R.said.some(t => /no longer waiting/.test(t)) && home(E, 1));
    }
    // 1b. a complete empty list on Sell, then a partial poll
    {
      const E = mk();
      E.P.fire('frontier:wallet', { addr: A }); E.C.advance(0); E.asks.shift()({ takes: [take] }); await E.flush();
      const ld = E.W.load(); await E.flush(); E.asks.shift()({ takes: [] }); await ld; await E.flush();
      ok('Sell reads a complete empty list: the row, the badge, Answer and the card go together', E.R.rows.length === 0 && home(E, 0) && !E.cardUp());
      await E.raw({ takes: [], next: 'p2' });
      ok('a partial poll afterwards cannot restore the row, the badge or the card', E.R.rows.length === 0 && home(E, 0) && !E.cardUp() && E.shows.length === 1);
    }
    // 3. A's Sell read still pending when B is opened: both answer orders
    for (const order of ['A first', 'B first']) {
      const E = mk();
      const tA = Object.assign({}, take, { ton_lock: 'LA' }), tB = Object.assign({}, take, { ton_lock: 'LB' });
      E.P.fire('frontier:wallet', { addr: A }); E.C.advance(0); E.asks.shift()({ takes: [tA] }); await E.flush();
      E.P.el('st-gram').classList.add('on');
      const la = E.W.load(); await E.flush();
      ok(order + ': A\u2019s Sell read is pending', E.asks.length === 1);
      E.R.hist = [];
      E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); await E.flush();
      const lb = E.W.load(); await E.flush();     // the user opens Sell on B
      ok(order + ': B issues its own Sell read at once', E.asks.length === 2, String(E.asks.length));
      const [askA, askB] = E.asks.splice(0, 2);
      const onlyB = () => E.R.hist.every(r => r.every(x => x === 'LB'));
      if (order === 'A first') {
        askA({ takes: [] }); await la; await E.flush();
        ok('A first: A\u2019s late empty list does not bring A\u2019s buyer onto B\u2019s Sell', onlyB() && !E.R.rows.includes('LA'), JSON.stringify(E.R.hist));
        askB({ takes: [tB] }); await lb; await E.flush();
      } else {
        askB({ takes: [tB] }); await lb; await E.flush();
        askA({ takes: [tA] }); await la; await E.flush();
      }
      ok(order + ': B\u2019s Sell shows B\u2019s buyer and only ever B\u2019s', E.R.rows.join() === 'LB' && onlyB(), JSON.stringify(E.R.hist));
      ok(order + ': B\u2019s Home shows its own buyer, nothing of A', E.W.n().textContent === '1');
    }
    // 4. Sell opened on A, back to Home, switch to B, then Sell again with B's read pending
    {
      const E = mk();
      const tA = Object.assign({}, take, { ton_lock: 'LA' });
      E.P.fire('frontier:wallet', { addr: A }); E.C.advance(0); E.asks.shift()({ takes: [tA] }); await E.flush();
      E.P.el('st-gram').classList.add('on');
      const la = E.W.load(); await E.flush(); E.asks.shift()({ takes: [tA] }); await la; await E.flush();
      ok('A\u2019s Sell shows A\u2019s buyer', E.R.rows.join() === 'LA');
      E.P.el('st-gram').classList.remove('on');                       // back to Home
      E.R.hist = [];
      E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B });
      E.C.advance(0); E.asks.shift()({ takes: [] }); await E.flush();  // B's background poll: no buyers
      ok('B\u2019s poll confirms an empty list', E.W.n().hidden === true);
      ok('the Sell rows already hold nothing of A, before Sell is shown', E.R.rows.length === 0, E.R.rows.join());
      E.P.el('st-gram').classList.add('on');                          // Sell again
      const lb = E.W.load(); await E.flush();
      ok('B\u2019s Sell request is pending', E.asks.length === 1);
      ok('while it is pending, Sell shows none of A\u2019s buyers', E.R.rows.length === 0 && !E.R.hist.some(r => r.includes('LA')), JSON.stringify(E.R.hist));
      E.asks.shift()({ takes: [] }); await lb; await E.flush();
      ok('and B\u2019s answer leaves it empty', E.R.rows.length === 0);
    }
    // 5. B's buyer removed by B's own poll on Home, then Sell opened with its read pending
    {
      const E = mk();
      const tB = Object.assign({}, take, { ton_lock: 'LB' });
      E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); E.C.advance(0); E.asks.shift()({ takes: [tB] }); await E.flush();
      ok('B on Home: one waiting buyer', E.W.n().textContent === '1' && E.W.n().hidden === false);
      E.S.ADDR = A; E.P.fire('frontier:wallet', { addr: A }); E.C.advance(0); E.asks.shift()({ takes: [] }); await E.flush();
      E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); E.C.advance(0); E.asks.shift()({ takes: [] }); await E.flush();
      ok('back on B, still on Home: B\u2019s poll returns a complete empty list, the badge clears', E.W.n().hidden === true);
      E.R.hist = [];
      E.P.el('st-gram').classList.add('on');
      const lb = E.W.load(); await E.flush();
      ok('Sell opens with its request pending', E.asks.length === 1);
      ok('and is empty at once: the removed buyer is not shown while it loads', E.R.rows.length === 0 && E.R.hist.length > 0 && !E.R.hist.some(r => r.includes('LB')), JSON.stringify(E.R.hist));
      E.asks.shift()({ takes: [] }); await lb; await E.flush();
      ok('and stays empty when the request answers', E.R.rows.length === 0 && !E.R.hist.some(r => r.includes('LB')));
    }
    // 2. back to A after an empty B, A's first read returns {}
    {
      const E = mk();
      E.P.fire('frontier:wallet', { addr: A }); E.C.advance(0); E.asks.shift()({ takes: [take] }); await E.flush();
      ok('A: badge 1, Answer and the card', home(E, 1) && E.cardUp());
      E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); E.C.advance(0); E.asks.shift()({ takes: [] }); await E.flush();
      ok('B is clear: no badge, no Answer, no card', home(E, 0) && !E.cardUp());
      E.S.ADDR = A; E.P.fire('frontier:wallet', { addr: A });
      ok('back on A, before any read: badge 1, Answer and the notification together', home(E, 1) && E.cardUp(), E.W.n().textContent);
      E.C.advance(0); E.asks.shift()({}); await E.flush();
      ok('A’s first read returns {}: all three stay', home(E, 1) && E.cardUp());
      await E.raw({ takes: [] });
      ok('a later complete empty list clears all three', home(E, 0) && !E.cardUp());
      E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); E.C.advance(0); E.asks.shift()({ takes: [] }); await E.flush();
      ok('and B is still clear', home(E, 0) && !E.cardUp());
    }
  }
  // per wallet: B's read does not hide A's usable answer (#77 review on d77c3f5)
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    P.doc.querySelector = () => null;
    P.doc.createElement = () => ({ addEventListener(){}, set textContent(v){}, set className(v){}, set type(v){} });
    ['nt-card', 'nt-btns'].forEach(id => { P.el(id).appendChild = () => {}; });
    const shows = [];
    const NT = new Function('document', '$', 'iconHTML', 'paintIcons', 'buzz', 'setInterval', 'clearInterval', 'window',
      notifySrc.replace(/^import .*$/mg, '') .replace(/^export .*$/mg, '') + '\nreturn { notify, dismiss };')(
      P.doc, q => P.doc.getElementById(q.replace('#', '')), () => '', () => {}, () => shows.push(P.el('nt-title').textContent),
      () => 0, () => {}, {});
    const asks = [];
    const take = { ton_lock: 'L1', status: 'pending', created: Date.now() / 1000, lunc: '5000000', gram: '1000000000' };
    const W = new Function('document', 'S', 'setTimeout', 'clearTimeout', 'asks', 'notify', 'dismiss',
      `const $ = s => document.getElementById(s.replace('#', ''));
       const addrOf = () => S.ADDR;
       const card = $('#xc-gram');
       const now = () => Date.now() / 1000;
       const human = (raw, dec) => String(Number(raw) / Math.pow(10, dec));
       const hm = () => '1 h'; const left = () => '10 min';
       const buysOf = () => ({}); const ownDeals = () => []; const mineFor = () => ({});
       const LABS = true; let LOADING = false, TAKES = [], POLICY = { answer_window_sec: 900 };
       const setPolicy = () => {}; const resolveIds = () => Promise.resolve(); const checkFinished = () => {}; const finals = () => ({});
       const drawTakes = () => {}; const openDeal = () => {}; const drawKnown = () => {}; const load = () => {};
       const api = () => new Promise(r => asks.push(r));
       let HOME_AT = 0, HOME_TAB = '', WAITING_N = 0;
       const NET = { name: 'testnet' };
       ${gram.slice(gram.indexOf('let MINE_GRAM'), gram.indexOf('function onHome()'))}
       ${gram.slice(gram.indexOf("const HOME_KEY = 'fw:gram:home:'"), gram.indexOf('async function homeMarket'))}
       ${lift(gram, 'function homeDeal(')}
       ${gram.slice(gram.indexOf("let CARD_FOR = '';"), gram.indexOf('\n});', gram.indexOf("let CARD_FOR = '';")) + 4)}
       ${gram.slice(gram.indexOf('const SEEN = new Set();'), gram.indexOf('function badge(n)'))}
       ${lift(gram, 'function badge(n)')}
       ${gram.slice(gram.indexOf('function windowLeft(t)'), gram.indexOf('// the Sell tab with this deal in view'))}
       ${lift(gram, 'async function watchTakes()')}
       let LAST_SWEEP = 0;
       return { watchTakes, n: () => $('#xc-gram-n'), deal: () => !$('#xc-gram-deal').hidden, go: () => $('#xc-gram-deal-go').textContent };`)(P.doc, S, C.setTimeout, C.clearTimeout, asks, NT.notify, NT.dismiss);
    const flush = () => new Promise(r => setTimeout(r, 0));
    const answer = async (takes) => { C.advance(0); const r = asks.shift(); if (r) r({ takes }); await flush(); await flush(); };
    const cardUp = () => P.el('nt-card').hidden === false;
    const cleanB = () => W.n().hidden === true && W.deal() === false && !cardUp();
    P.el('st-gram'); P.doc.hidden = false;
    P.fire('frontier:wallet', { addr: A }); await answer([take]);
    ok('A: a buyer, the card is up', cardUp() && shows.length === 1);
    // a second poll for A, held open
    const held = W.watchTakes(); const heldAns = asks.shift();
    S.ADDR = B; P.fire('frontier:wallet', { addr: B });
    await answer([]);
    ok('B: its poll completes, B is clear', cleanB());
    S.ADDR = A; P.fire('frontier:wallet', { addr: A });
    ok('back on A: A\u2019s card is up again', cardUp());
    C.advance(0); asks.shift()({}); await flush(); await flush();
    ok('A\u2019s new poll returns {}: the card stays', cardUp());
    heldAns({ takes: [] }); await held; await flush();
    ok('the held poll for A returns a complete empty list: the card goes at once', !cardUp() && W.n().hidden === true && W.deal() === false);
    S.ADDR = B; P.fire('frontier:wallet', { addr: B }); await answer([]);
    ok('and B stayed clear', cleanB());
  }
  // a queued card of A, and a card of B, when A's server read says A's buyer left
  {
    const P = page(), C = clock(), S = { ADDR: A };
    P.doc.documentElement.classList.contains = x => x === 'dk' && dk;
    P.doc.querySelector = () => null;
    P.doc.createElement = () => ({ addEventListener(){}, set textContent(v){}, set className(v){}, set type(v){} });
    ['nt-card', 'nt-btns'].forEach(id => { P.el(id).appendChild = () => {}; });
    const shows = [];
    const NT = new Function('document', '$', 'iconHTML', 'paintIcons', 'buzz', 'setInterval', 'clearInterval', 'window',
      notifySrc.replace(/^import .*$/mg, '') .replace(/^export .*$/mg, '') + '\nreturn { notify, dismiss };')(
      P.doc, q => P.doc.getElementById(q.replace('#', '')), () => '', () => {}, () => shows.push(P.el('nt-title').textContent),
      () => 0, () => {}, {});
    // a card queued behind another (A's second buyer waits behind the first)
    P.fire('frontier:wallet', { addr: A });
    NT.notify({ key: 'k1', title: 'first', wallet: A });
    NT.notify({ key: 'gram:take:L9', title: 'second', wallet: A });
    NT.notify({ key: 'gram:take:LB', title: 'B', wallet: B });
    NT.dismiss('gram:take:L9', A);
    NT.dismiss('gram:take:LB', A);      // A's read cannot take B's card away
    NT.dismiss('k1', A);
    ok('a dismissed card waiting in the queue is never shown', shows.length === 1 && shows[0] === 'first', JSON.stringify(shows));
    P.fire('frontier:wallet', { addr: B });
    ok('B\u2019s card is not taken away by a dismissal for A', !P.el('nt-card').hidden && /^B$/.test(P.el('nt-title').textContent), shows.join(','));
  }
}
ok('the real render marks the wallet whose rows are on screen', /function render\(\)\{\s*const me = [^;]+;\s*ON_SCREEN = me;/.test(act));
ok('Home shown draws the deal at once and only delays the market read',
  /new MutationObserver\(\(\) => \{ if \(onHome\(\) && card && !card\.hidden\) \{ homeDeal\(\); later\(\(\) => homeCard\(false\)\); \} \}\)/.test(gram));
report();
