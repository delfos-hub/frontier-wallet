/* USDT on Tron <-> LUNC, the seller's side (docs/HTLC-TRON.md in delfos-hub/widgets).

   A seller offers LUNC for USDT and names a Tron address to be paid on. A
   buyer locks USDT on Tron (HtlcTron), with the Delfos fee and the TRX that
   pays the relayer's claim, and announces the take. The seller then:
     1. checks the buyer's lock on Tron itself (tron-htlc.js checkTronTake):
        the take's terms are the lock's own (keccak id), open on Tron, paying
        the Tron address of the offer this device signed, enough USDT,
        committed to this very take, the pinned treasury and relayer, and
        lasting long enough for a Terra lock that leaves the buyer time;
     2. with one PIN, locks the buyer's LUNC on Terra (the same HTLC as the
        GRAM swap) and signs the answer (htlc-take-locked v2, chain tron);
     3. hands the deal to the relayer, which releases the USDT to the
        seller's Tron address once the buyer claims the LUNC.
   Nothing here needs a Tron key: the seller only names an address. The
   buyer's side (paying from TronLink or WalletConnect) is the next step.

   Shares the GRAM screen's consent sheet, Terms of Use and Terra helpers
   (gram.js exports them); the TON flow is not touched. Records are kept per
   network and address under fw:tron:*, apart from the GRAM ones. */
import { getJSON, iconHTML, paintIcons } from './chain.js';
import { rateOk, swapRates } from './swaprate.js';
import { readRoom, ROOM_TEXT } from './commit.js';
import { GRAM_NET } from './gram-net.js';
import { $, buzz, go, report as report_ } from './shell.js';
import { S } from './state.js';
import { sendSwap, signArbitrary, toRaw } from './tx.js';
import { notify, dismiss } from './notify.js';
import { currentLang, formatRaw, rawFromNumber } from './amount.js';
import { now } from './clock.js';
import { api, consent, say, left, esc, feeFor, feeLine, lockIdOf, clockProblem, chainSkew, lockOver, needTerms, backNote,
  relayerUrl, terraPolicy, taxBpsFor, pausedMsg, pairNotice, repaint, LABS } from './gram.js';
import { checkTronTake, isTron, lockState, solidLockState, pinTronPolicy, terraTimeoutFor, answerFloorFor, usdtFor, luncBoundsFor, dealRange } from './tron-htlc.js';

const NET = GRAM_NET;
const TRON = NET.tron || null;
const addrOf = () => S.ADDR || (S.SAVED && S.SAVED.addr) || '';
const canSign = () => !!(S.SAVED && S.SAVED.blob);
const ceilDiv = (a, b) => (a + b - 1n) / b;
const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
const sha256hex = async u => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', u)), b => b.toString(16).padStart(2, '0')).join('');
const short = a => a && a.length > 16 ? a.slice(0, 8) + '…' + a.slice(-6) : (a || '');
// micro-USDT as "12.5", LUNC per 1 USDT at a price in micro-USDT per 1M LUNC
// an amount on screen, from its base units, every digit kept, in the separators of
// the wallet's language (#123 review); what is signed is the base units themselves
const amt = (raw, dec) => formatRaw(raw, dec, currentLang());
const usdtTxt = raw => amt(raw, 6);
const luncPerUsdt = price => amt(String(Math.round(1e12 / Number(price))), 0);

const card = $('#xc-gram');
const live = $('#xc-tron-live'), soon = $('#xc-tron-soon');

function start(){
  if (soon) soon.hidden = true;
  if (live) live.hidden = false;
  const badge = card && card.querySelector('.xch-b[data-chain="tron"] .xch-soon');
  if (badge) badge.remove();
  if (NET.name !== 'testnet') document.querySelectorAll('#st-tron .gx-testnet, #xc-tron .gx-testnet').forEach(el => el.remove());
  { const c = $('#tr-chain'); if (c) c.textContent = NET.chain; }
  paintPair($('#xc-tron-live-ico'));
  paintPair($('#tr-next-ico'));
  [['#tr-tok-lunc', 'LUNC'], ['#tr-tok-usdt', 'USDT']].forEach(([id, sym]) => {
    const el = $(id); if (el && !el.dataset.done) { el.dataset.done = '1'; el.innerHTML = iconHTML({ sym: sym }) + sym; paintIcons(el); }
  });
  wire();
  homeMarket();
  // every 30 s: the card painted again from what it holds (expired offers and
  // closed answer windows leave it, #100 review 3); a read every 2 minutes
  setInterval(() => { if (onHome() && !document.hidden) homeMarket(); }, 30000);
  setInterval(watchTakes, 15000);
  setInterval(bookTick, 30000);
  setTimeout(watchTakes, 4000);
}
function paintPair(el){
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  el.innerHTML = iconHTML({ sym: 'USDT' }) + iconHTML({ sym: 'LUNC' });
  paintIcons(el);
}
function onHome(){ const st = card && card.closest('.step'); return !!(st && st.classList.contains('on')); }

/* ---------------- the rules ---------------- */
// Every answer that carries them (the offers, the policy) is checked whole against
// this wallet's own settings, the burn tax within the network's bounds, and taken in
// the order it was asked for (askBook): one asked for before the rules in use never
// puts back what they replaced (#146 review 6). Rules that do not pass: TP null.
let TP = null, TP_ERR = '', TP_PAUSED = '', RULES_AT = 0;
function pinRules(w){
  const p = pinTronPolicy(TRON, { htlc: NET.htlc, policy: NET.policy }, w), tax = w.tax_bps;
  if (!Number.isInteger(tax) || tax < NET.policy.min_tax_bps || tax > NET.policy.max_tax_bps) throw new Error('the offers service has another burn tax than this wallet trusts');
  return Object.assign(p, { tax_bps: tax, at: now() });
}
const limitsOf = p => [p.min_deal, p.max_deal].map(x => (x == null ? '' : String(x))).join('/');
let HEARD = null;
function takeRules(ask, w, paused){
  if (HEARD) HEARD.push([w, paused]);
  if (ask < RULES_AT) return;
  RULES_AT = ask;
  try {
    TP = pinRules(w); TP_ERR = ''; TP_PAUSED = paused ? String(paused) : ''; TAX_BPS = TP.tax_bps;
  } catch (e) { TP = null; TP_ERR = String(e.message || e); TP_PAUSED = paused ? String(paused) : ''; }
}
/* The last look at the rules, between the PIN and the signature (#146 reviews 5 to 8).
   No order says which of two answers is the newer truth: the list of offers may be
   10 s old on the service, and an answer asked for earlier may have been worked out
   later. So none is chosen. The rules in use when it starts, the answer to this very
   question, every other answer that comes in meanwhile, and the rules in use at the
   end all have to allow the offer: one pause, one answer that does not pass or one
   other limit stops it, and the highest burn tax counts. A stop too many costs one
   more try. This answer never replaces rules that came in while it was awaited.
   Returns the judgement as a function, to be called with no wait before the signature. */
async function lastRules(limits){
  const inUse = () => ({ p: TP, paused: TP_PAUSED, err: TP_ERR }), before = inUse(), at = RULES_AT, ask = askBook(), heard = HEARD = [];
  let own;
  try { own = await api('/tron/policy'); }
  catch (e) { HEARD = null; throw new Error('The swap rules could not be read, so this offer was not published. Try again in a moment.'); }
  return () => {
    HEARD = null;
    if (RULES_AT === at) takeRules(ask, own, own && own.paused);
    const all = [[own, own && own.paused]].concat(heard).map(([w, paused]) => {
      try { return { p: pinRules(w), paused }; } catch (e) { return { p: null, paused, err: String(e.message || e) }; }
    }).concat([before, inUse()]);
    const bad = all.find(x => !x.p), stop = all.find(x => x.paused);
    if (stop) throw new Error(pausedMsg(String(stop.paused), 'USDT').replace(' Nothing was paid.', ''));
    if (bad) throw new Error('Not published: ' + bad.err + '.');
    if (all.some(x => limitsOf(x.p) !== limits)) throw new Error('The smallest or largest deal changed, so this offer was not published. Check the form and publish again.');
    return Math.max(...all.map(x => x.p.tax_bps));
  };
}
async function tronPolicy(){
  if (TP && now() - TP.at < 600) return TP;
  const ask = askBook(), w = await api('/tron/policy');
  takeRules(ask, w, w && w.paused);
  if (!TP) throw new Error(TP_ERR);
  return TP;
}
async function loadPolicy(){
  try { await tronPolicy(); TP_ERR = ''; }
  catch (e) { TP = null; TP_ERR = String(e.message || e); }
  return TP;
}

/* ---------------- records on this device ----------------
   Per network and address, apart from the GRAM ones:
     signed  offers this device signed (the check reads these, never the Worker's)
     locks   this device's Terra locks, by Tron lock id
     final   deals that are over (claimed / refunded / lost)
     addr    the Tron address last used for offers */
// Every record is kept under a wallet: the one open now, or - for work a
// wallet started that ends after another was opened (a signature, a Terra
// lookup) - the wallet that started it, passed as `who` (#95 review).
const tk = (kind, who) => 'fw:tron:' + kind + ':' + NET.name + ':' + (who || addrOf());
const readJ = k => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { return {}; } };
const writeJ = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
function signedAll(who){ return readJ(tk('signed', who)); }
function signedOffer(id){ const s = signedAll()[id]; try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
function keepSigned(id, payload, who){
  const all = signedAll(who), t = now();
  all[id] = payload;
  for (const k in all) { try { if (JSON.parse(all[k]).expires < t - 2 * 86400) delete all[k]; } catch (e) { delete all[k]; } }
  writeJ(tk('signed', who), all);
}
function mineAll(who){ return readJ(tk('locks', who)); }
function mineFor(id, who){ return mineAll(who)[id] || {}; }
function remember(id, v, who){ const m = mineAll(who); m[id] = Object.assign(m[id] || {}, v); writeJ(tk('locks', who), m); }
// The Tron contract a sale's lock is in (#101 review). A sale answered from
// here keeps it (htlc). One without it (answered before that, or from another
// device) is read on the contract in use, and if that contract has never seen
// the lock, on the one before it (net.tron.htlc_before): a lock id names one
// set of terms, so only the contract it was made in knows it.
// An end (claimed, refunded) counts once a solidified block says the same:
// 'closing' until then, as a sale closed on the latest block alone stayed
// closed even when that block was replaced (E08-04).
async function saleLockState(id, who){
  const rec = mineFor(id, who);
  const at = h => (h === TRON.htlc ? TRON : Object.assign({}, TRON, { htlc: h }));
  const sure = async (net, st) => {
    if (st !== 'claimed' && st !== 'refunded') return st;
    let solid = null;
    try { solid = await solidLockState(net, id); } catch (e) {}
    return solid === st ? st : 'closing-' + st;
  };
  if (rec.htlc) return sure(at(rec.htlc), await lockState(at(rec.htlc), id));
  const st = await lockState(TRON, id);
  if (st !== 'none' || !TRON.htlc_before) return sure(TRON, st);
  const old = await lockState(at(TRON.htlc_before), id);
  if (old !== 'none' && rec.id) remember(id, { htlc: TRON.htlc_before }, who);
  return sure(at(TRON.htlc_before), old);
}
// When the buyer took the LUNC, per deal: the time of the claim's block once a
// Terra node gives it, the first time it was seen here until then. Kept on this
// device with the Tron lock's end, so a reload or the offers service being away
// does not start the wait again (#144 review).
const claimsOf = who => readJ(tk('claims', who));
const CLAIM_ASKED = {};
const tronEndOf = (d, who) => Number((d.terms && d.terms.timeout) || mineFor(d.lock_id, who).tron_end || (claimsOf(who)[d.lock_id] || {}).end) || 0;
async function claimedAt(d, terraEnd, who){
  const id = d.lock_id, was = claimsOf(who)[id] || {}, t = now();
  // a claim is only taken before the Terra lock's end: a late first visit
  const c = { at: was.at || Math.min(t, Number(terraEnd) || t), sure: !!was.sure, end: tronEndOf(d, who) };
  if (!c.sure && t - (CLAIM_ASKED[id] || 0) >= 60) {
    CLAIM_ASKED[id] = t;
    try {
      const q = "wasm._contract_address='" + NET.htlc + "' AND wasm.action='claim' AND wasm.id='" + Number(d.terra_lock_id) + "'";
      const r = await getJSON(NET.lcd + '/cosmos/tx/v1beta1/txs?query=' + encodeURIComponent(q) + '&pagination.limit=5', 8000, 1);
      const x = ((r && r.tx_responses) || []).find(y => y && !Number(y.code)), s = Math.floor(Date.parse(x && x.timestamp) / 1000);
      if (s > 0) { c.at = Math.min(s, t); c.sure = true; }
    } catch (e) {}
  }
  if (c.at !== was.at || c.sure !== !!was.sure || c.end !== was.end) { const all = claimsOf(who); all[id] = c; writeJ(tk('claims', who), all); }
  return c.at;
}
function finals(who){ return readJ(tk('final', who)); }
function setFinal(id, v, who){ const f = finals(who); f[id] = v; writeJ(tk('final', who), f);
  const c = claimsOf(who); if (c[id]) { delete c[id]; writeJ(tk('claims', who), c); } }

/* ---------------- tabs and navigation ---------------- */
function tab(name){
  document.querySelectorAll('.tr-tab').forEach(b => b.classList.toggle('on', b.dataset.ttab === name));
  $('#tr-pane-buy').hidden = name !== 'buy';
  $('#tr-pane-sell').hidden = name !== 'sell';
  try { localStorage.setItem('fw:tron:tab', name); } catch (e) {}
}
function openTron(name){ if (name) tab(name); go('tron'); load(); }

function wire(){
  document.querySelectorAll('.tr-tab').forEach(b => b.addEventListener('click', () => tab(b.dataset.ttab)));
  try { tab(localStorage.getItem('fw:tron:tab') || 'sell'); } catch (e) { tab('sell'); }
  if (live) live.addEventListener('click', e => {
    const b = e.target.closest('[data-ttab]');
    if (e.target.closest('#xc-tron-deal')) { openTron('sell'); return; }
    if (b || e.target.closest('#xc-tron-open')) openTron(b ? b.dataset.ttab : (waitingNow() || sentNow() ? 'sell' : ''));
  });
  $('#tr-refresh').addEventListener('click', load);
  $('#tr-sell').addEventListener('input', follow);
  $('#tr-get').addEventListener('input', () => { MODE = null; AUTO = false; follow(); });
  $('#tr-min').addEventListener('input', summary);
  $('#tr-max-btn').addEventListener('click', () => {
    const av = available();
    if (av === null) return;
    $('#tr-sell').value = formatRaw(String(av), 6, currentLang(), { group: false });
    follow();
  });
  document.querySelectorAll('.gx-chip[data-tpct]').forEach(b => b.addEventListener('click', () => { MODE = Number(b.dataset.tpct); follow(); }));
  document.querySelectorAll('.gx-chip[data-th]').forEach(b => b.addEventListener('click', () => {
    HOURS = Number(b.dataset.th);
    document.querySelectorAll('.gx-chip[data-th]').forEach(x => x.classList.toggle('on', x === b));
    summary();
  }));
  $('#tr-addr-change').addEventListener('click', () => { $('#tr-addr-line').hidden = true; $('#tr-addr-edit').hidden = false; $('#tr-addr').focus(); });
  $('#tr-addr').addEventListener('input', checkAddr);
  $('#tr-addr').addEventListener('change', checkAddr);
  $('#tr-post').addEventListener('click', post);
  $('#tr-offers').addEventListener('click', cancel);
  $('#tr-takes').addEventListener('click', onTakes);
  setInterval(() => { const st = $('#st-tron'); if (st && st.classList.contains('on') && !document.hidden) loadMarket(); }, 60000);
}

/* ---------------- home card ----------------
   The market (offers live, the best price, the deal size), read at most every
   2 minutes and only while home is shown. Buyers waiting for this wallet's
   answer light the card up and open the Sell tab. */
const HOME_KEY = 'fw:tron:home:' + NET.name;
let HOME_AT = 0;
// The last /tron/offers read, by Home or by the Sell screen, and a compact copy
// per network in localStorage for the next visit. It is classified for the
// wallet open now each time it is painted (its own offers to its line, the
// others to the market figures), so a wallet change repaints it at once and a
// failed read leaves it in place. An offer past its expiry is dropped whenever
// the book is painted, a kept copy included (an older copy without expiries
// counts for nothing), and a read answered after a newer one was taken is
// dropped (#100 review).
let BOOK_HOME = null, BOOK_ASKED = 0, BOOK_TAKEN = 0;
const askBook = () => ++BOOK_ASKED;
const compact = (offers, at) => ({ at: Number(at) || 0,
  offers: (Array.isArray(offers) ? offers : []).filter(o => o && typeof o === 'object' && o.live !== false).slice(0, 200)
    .map(o => ({ maker: String(o.maker || ''), price: String(o.price || '0'), min_lunc: String(o.min_lunc || '0'), max_lunc: String(o.max_lunc || '0'),
      remaining_lunc: String(o.remaining_lunc || '0'), expires: Number(o.expires) || 0 })) });
function takeBook(seq, book){
  if (seq < BOOK_TAKEN || !book) return false;
  BOOK_TAKEN = seq;
  BOOK_HOME = compact(book.offers, now());
  try { localStorage.setItem(HOME_KEY, JSON.stringify(BOOK_HOME)); } catch (e) {}
  paintBook();
  return true;
}
function keptBook(){
  try {
    const k = JSON.parse(localStorage.getItem(HOME_KEY) || 'null');
    // a copy without an offers array (kept before #100) counts as no copy
    if (!k || typeof k !== 'object' || !Array.isArray(k.offers) || !(now() - Number(k.at) < 86400)) return null;
    return compact(k.offers, k.at);
  } catch (e) { return null; }
}
function paintMarket(m){
  $('#xc-tron-live-n').textContent = m ? String(m.n) : '—';
  $('#xc-tron-price').textContent = m && m.best ? luncPerUsdt(m.best) + ' / USDT' : '—';
  $('#xc-tron-size').textContent = m && m.min && m.max ? usdtTxt(m.min) + '–' + usdtTxt(m.max) + ' USDT' : '—';
}
function paintBook(){
  const me = addrOf();
  let m = null;
  MINE_LIVE = [];
  try {
    const book = BOOK_HOME || keptBook();
    if (book) {
      const t = now(), all = book.offers.filter(o => Number(o.expires) > t);
      // this wallet's own offers get their line (homeMine); the market figures are
      // the other sellers' offers, the ones this wallet can buy (as on the GRAM card)
      MINE_LIVE = all.filter(o => o.maker === me);
      const list = all.filter(o => o.maker !== me);
      m = { n: list.length, best: null, min: null, max: null };
      for (const o of list) {
        if (m.best === null || BigInt(o.price) < BigInt(m.best)) m.best = o.price;
        const lo = usdtFor(o.min_lunc, o.price), hi = usdtFor(o.max_lunc, o.price);
        if (m.min === null || lo < BigInt(m.min)) m.min = String(lo);
        if (m.max === null || hi > BigInt(m.max)) m.max = String(hi);
      }
    }
  } catch (e) { m = null; MINE_LIVE = []; }
  paintWaiting();
  paintMarket(m);
}
async function homeMarket(force){
  if (!card || card.hidden) return;
  // painted again on every refresh, read or not: offers past their expiry and
  // answer windows that have closed leave the card while the app stays open,
  // a failed read included (#100 review 3)
  paintBook();
  if (!force && now() - HOME_AT < 120) return;
  HOME_AT = now();
  const seq = askBook();
  let book;
  try { book = await api('/tron/offers'); } catch (e) { HOME_AT = 0; paintBook(); return; }
  takeBook(seq, book);
}
// Buyers waiting for an answer, per wallet: the count read for one wallet is
// never shown for another (#100 review). Each wallet keeps the deadlines of
// its waiting buyers' answer windows ({ id, until }), not a count, so the count is worked out
// again at each paint and a window that closed while reads fail drops out
// of the badge and the prompt (#100 review 3).
// Counted only as the deal's window has it: the payment confirmed on Tron, and
// time left to press Confirm (#136 review 3).
const WAITING = new Map();
// a Terra lock sent from here whose id is not known yet: looked up with Check,
// never confirmed a second time, so it is no buyer waiting (#136 review 4)
const sentOnly = id => !!mineFor(id).tx && !mineFor(id).id;
const waitingNow = () => (WAITING.get(addrOf()) || []).filter(d => d.until >= now() && !sentOnly(d.id) && SEEN_ON_TRON[d.id] === 'open').length;
const sentNow = () => (WAITING.get(addrOf()) || []).filter(d => sentOnly(d.id)).length;
function setWaiting(deadlines, who){
  WAITING.set(who, deadlines);
  paintWaiting();
}
function paintWaiting(){
  const n = waitingNow();
  const el = $('#xc-tron-n');
  if (el) { el.textContent = n > 9 ? '9+' : String(n); el.hidden = !n; }
  homeMine();
}
/* The card's own line, most urgent first: a buyer waiting for my answer, a
   deal of mine running, my offers live. Without one of them it is hidden and
   the card shows the market only. */
let MINE_LIVE = [];
function homeMine(){
  const box = $('#xc-tron-deal');
  if (!box) return;
  let d = null;
  const WAITING_N = waitingNow();
  if (WAITING_N) d = { t: WAITING_N > 1 ? WAITING_N + ' buyers are waiting for your answer' : 'A buyer is waiting for your answer',
    s: 'They locked USDT on Tron · lock their LUNC within the answer window', go: 'Answer', hot: true };
  if (!d && sentNow()) d = { t: 'Your LUNC is on its way', s: 'The lock was sent, but its confirmation was not seen here yet.', go: 'Open' };
  if (!d) {
    const run = ownDeals()[0];
    if (run) d = { t: 'Selling ' + amt(run.lunc, 6) + ' LUNC for ' + usdtTxt(run.usdt || (run.terms && run.terms.amount) || 0) + ' USDT',
      s: (STATUS[run.lock_id] || {}).terra === 'claimed' ? usdtSaid(STATUS[run.lock_id]) || 'The buyer claimed · your USDT is on its way' : 'Your LUNC is locked · waiting for the buyer to claim', go: 'Open' };
  }
  if (!d && MINE_LIVE.length) {
    const left = MINE_LIVE.reduce((a, o) => a + BigInt(o.remaining_lunc), 0n);
    const best = MINE_LIVE.slice().sort((a, b) => (BigInt(a.price) < BigInt(b.price) ? -1 : 1))[0];
    d = { t: MINE_LIVE.length > 1 ? 'Your ' + MINE_LIVE.length + ' offers are live' : 'Your offer is live',
      s: amt(left, 6) + ' LUNC at 1 USDT = ' + luncPerUsdt(best.price) + ' LUNC · waiting for a buyer', go: 'Open' };
  }
  box.hidden = !d;
  box.classList.toggle('hot', !!(d && d.hot));
  if (!d) return;
  $('#xc-tron-deal-t').textContent = d.t;
  $('#xc-tron-deal-s').textContent = d.s;
  $('#xc-tron-deal-go').textContent = d.go;
}

/* ---------------- loading the screen ---------------- */
// BAL_DOWN: the last read of the LUNC balance failed (the Terra node did not
// answer): the book, the form and the takes still show, nothing is offered
// against a balance not known (rebel-2 LCD down, 17 Dec 2026)
let BAL_DOWN = false;
let BAL = null, BOOK = [], MY_OFFERS = [], COMMIT = null, TAKES = [], TAKES_FOR = '', STATS = {}, TAX_BPS = null;
// BAL_FOR: the wallet BAL was read for. LOAD_AGAIN: a load was asked for
// while one ran (another wallet opened, a refresh); it runs once that one
// ends, so the wallet open now always gets its own read (#104 review)
let LOADING = false, LOAD_GEN = 0, LOAD_AGAIN = false, BAL_FOR = '';
// The amount available depends on the balance, live offers and pending takes.
// While refreshing the same wallet its offers can stay visible. A switch or
// a failed load clears them too.
function clearOfferRead(loading = false){
  BAL = null; BAL_FOR = ''; BAL_DOWN = false; COMMIT = null;
  $('#tr-bal').textContent = loading ? '…' : 'not available right now';
  $('#tr-post').disabled = true;
  $('#tr-max-btn').disabled = true;
  if (loading) return;
  BOOK = []; MY_OFFERS = [];
  repaint($('#tr-offers'), '');
  repaint($('#tr-book'), '');
  $('#tr-book-n').textContent = '';
}
async function load(){
  const me = addrOf();
  if (LOADING) { LOAD_AGAIN = true; return; }
  LOADING = true;
  LOAD_AGAIN = false;
  const gen = ++LOAD_GEN;
  const fresh = () => gen === LOAD_GEN && addrOf() === me;
  fillAddr(me);
  clearOfferRead(true);
  checkAddr();
  say('#tr-status', 'Loading');
  loadMarket();
  try {
    const bookAsk = askBook();
    const takesRead = me ? api('/tron/takes?maker=' + encodeURIComponent(me)) : Promise.resolve({ takes: [], stats: {} });
    const [book, takes, room] = await Promise.all([
      // the rules at once: the takes or the balance may come much later
      api('/tron/offers').then(b => { takeBook(bookAsk, b); if (b.policy) takeRules(bookAsk, b.policy, b.paused); return b; }),
      takesRead,
      me ? readRoom(me, api, () => balanceOf(me, 2)).catch(e => { report_('tron', e); return null; }) : Promise.resolve({ me, balance: 0n, lunc: 0n })
    ]);
    if (!fresh()) return;
    await loadPolicy();
    if (TAX_BPS === null) { try { TAX_BPS = Number((await terraPolicy()).tax_bps); } catch (e) {} }
    // another wallet opened during the policy reads: these results are the
    // previous wallet's and are dropped; the load below reads the new one (#104 review)
    if (!fresh()) return;
    BAL_DOWN = room === null;
    BAL = room && room.balance;
    BAL_FOR = me;
    COMMIT = room && room.lunc;
    if (room && room.n) ROOM_N = room.n;
    $('#tr-bal').textContent = BAL_DOWN ? 'not available right now' : amt(BAL, 6) + ' LUNC';
    const offers = book.offers || [];
    MY_OFFERS = offers.filter(o => o.maker === me);
    BOOK = offers;
    // Home follows this read at once (a publish or a cancel shows there now)
    HOME_AT = now();
    TAKES = (takes && takes.takes) || []; TAKES_FOR = me;
    STATS = (takes && takes.stats) || {};
    drawOffers();
    drawBook();
    drawTakes();
    pairNotice('#tr-notice', TP_ERR && TP_ERR + ' Not trading under these rules.', book.paused, 'USDT');
    say('#tr-status', BAL_DOWN ? 'Your LUNC balance could not be read from ' + NET.chain + ' (its node does not answer). The offers and your deals still show; a new offer waits until the balance is read. Press refresh to try again.' : '',
      BAL_DOWN);
    summary();
  } catch (e) {
    report_('tron', e);
    if (fresh()) {
      // Either Worker request can fail before the balance read finishes.
      clearOfferRead();
      say('#tr-status', 'Could not load: ' + (e && e.message || e), true);
      // the offers service is down: what this device sent itself still shows,
      // so a lock sent from here can be looked up on Terra (#95 review)
      if (TAKES_FOR !== me) { TAKES = []; TAKES_FOR = me; }
      drawTakes();
    }
  } finally {
    if (gen === LOAD_GEN) LOADING = false;
    if (!LOADING && (LOAD_AGAIN || addrOf() !== me)) { LOAD_AGAIN = false; load(); }
  }
}

/* The offers are read again every half minute while the screen is open and in
   view (as in gram.js): a new one shows up, a sold one goes, and My offers says
   what is left. A failed read leaves the last ones, without those past their
   end; Pay and Publish read the offer and the rules again in any case. What can
   still be offered moves only when both of its figures were read (commit.js),
   and a screen whose first load failed is loaded again (#146 review). */
const balanceOf = (me, tries) => getJSON(NET.lcd + '/cosmos/bank/v1beta1/balances/' + me + '/by_denom?denom=uluna', 10000, tries);
// both or neither: one with an older other would offer LUNC that are taken. Taken
// as soon as they are read, the list of offers may fail or come much later
let ROOM_N = 0;
function takeRoom(r){
  if (r.lunc === null || r.n < ROOM_N) return;
  ROOM_N = r.n; BAL = r.balance; COMMIT = r.lunc;
  $('#tr-bal').textContent = amt(BAL, 6) + ' LUNC';
  if (BAL_DOWN) { BAL_DOWN = false; say('#tr-status', ''); }
}
async function bookTick(){
  const st = $('#st-tron'), me = addrOf();
  if (!me || LOADING || document.hidden || !st || !st.classList.contains('on')) return;
  if (BAL_FOR !== me) return load();
  const gen = LOAD_GEN, bookAsk = askBook();
  // a full load since, or another wallet: its reads count, not these
  const still = () => gen === LOAD_GEN && !LOADING && addrOf() === me && BAL_FOR === me;
  // the rules at once, not after the balance: they are nobody's own
  const rules = b => { if (b && Array.isArray(b.offers) && b.policy) { takeRules(bookAsk, b.policy, b.paused); if (still()) summary(); } return b; };
  const [book] = await Promise.all([api('/tron/offers').then(rules).catch(() => null), readRoom(me, api, () => balanceOf(me, 1)).then(r => { if (still()) takeRoom(r); }).catch(() => {})]);
  if (TAX_BPS === null) { try { TAX_BPS = Number((await terraPolicy()).tax_bps); } catch (e) {} }
  if (!still()) return;
  if (book && Array.isArray(book.offers) && takeBook(bookAsk, book)) {
    HOME_AT = now();
    BOOK = book.offers; MY_OFFERS = book.offers.filter(o => o.maker === me);
    pairNotice('#tr-notice', TP_ERR && TP_ERR + ' Not trading under these rules.', book.paused, 'USDT');
  }
  const on = o => !(Number(o.expires) <= now());
  BOOK = BOOK.filter(on); MY_OFFERS = MY_OFFERS.filter(on);
  drawOffers();
  drawBook();
  summary();
}

// what is left of an offer, for its bar
const leftPct = o => { const t = Number(o.total_lunc), r = Number(o.remaining_lunc); return t > 0 && r > 0 ? Math.max(2, Math.min(100, Math.round(r / t * 100))) : 0; };
function drawOffers(){
  const box = $('#tr-offers');
  if (!MY_OFFERS.length) { repaint(box, '<div class="gx-none">No live offers.</div>'); return; }
  repaint(box, MY_OFFERS.map(o =>
    '<div class="gx-item tr-offer" data-offer="' + esc(o.id) + '">' +
      '<div class="gx-l"><b class="sx-price" data-no-i18n>' + luncPerUsdt(o.price) + '</b><em>LUNC per 1 USDT</em>' +
        '<i class="sx-bar"><i style="width:' + leftPct(o) + '%"></i></i>' +
        '<span>' + amt(o.remaining_lunc, 6) + ' of ' + amt(o.total_lunc, 6) + ' LUNC left · ' +
        amt(o.min_lunc, 6) + ' to ' + amt(o.max_lunc, 6) + ' per take · ends in ' + left(o.expires - now()) +
        ' · paid to ' + esc(short(o.maker_tron)) + '</span></div>' +
      '<button class="dust tr-cancel" type="button" data-id="' + esc(o.id) + '">cancel</button>' +
    '</div>').join(''));
}
// the size of an offer in USDT, to the cent: the form has every digit
const usdtAbout = raw => usdtTxt(String(Math.round(Number(raw) / 1e4) * 1e4));
function drawBook(){
  const box = $('#tr-book');
  // an offer whose rest is outside the size a deal can have has nothing to buy:
  // not listed, except to its own seller (#138 review)
  const list = BOOK.filter(o => o.maker === addrOf() || dealRange(o, TP)).sort((a, b) => (BigInt(a.price) < BigInt(b.price) ? -1 : 1));
  $('#tr-book-n').textContent = list.length ? list.length + ' live' : '';
  if (!list.length) { repaint(box, '<div class="gx-none sx-empty"><b>No offers yet</b><span>Want to sell LUNC? Publish an offer, and Frontier tells you when a buyer comes.</span><button class="btn solid sx-make" type="button">Create an offer</button></div>'); return; }
  repaint(box, list.map((o, k) => {
    const s = o.maker_stats || {}, ans = Number(s.answered) || 0, all = ans + (Number(s.unanswered) || 0);
    const mine = o.maker === addrOf(), r = dealRange(o, TP), { lo, hi } = r || { lo: 0n, hi: 0n };
    return '<div class="gx-item sx-offer' + (mine ? ' tr-own' : '') + '">' +
      '<div class="gx-l">' + (k === 0 && list.length > 1 ? '<u class="sx-best">Best price</u>' : '') +
        '<b class="sx-price" data-no-i18n>' + luncPerUsdt(o.price) + '</b><em>LUNC per 1 USDT</em>' +
        '<div class="sx-meta"><strong data-no-i18n>' + (!r ? '0 USDT' : (lo === hi ? '' : usdtAbout(usdtFor(lo, o.price)) + ' - ') + usdtAbout(usdtFor(hi, o.price)) + ' USDT') + '</strong>' +
        '<span>ends in ' + left(o.expires - now()) + '</span><span>' + (all ? ans + ' of ' + all + ' answered' : 'new seller') + '</span></div></div>' +
      (mine ? '<span class="gx-tag tr-yours">your offer</span>' :
        '<button class="btn solid gx-answer tr-buy-btn" type="button" data-id="' + esc(o.id) + '">Buy</button>') +
    '</div>';
  }).join(''));
}

/* ---------------- active deals ----------------
   A buyer waiting for my answer, my LUNC locked and the buyer yet to claim,
   the USDT on its way to me, or my lock to take back after its timeout. A
   deal is over when Tron says the USDT was claimed (paid to my address), or
   my LUNC came back. My record stays as one line. */
// time to answer a take, and to press Confirm: under a minute the answer is
// refused (answerTake), so nothing invites to it any more (#136 review). At
// sixty seconds sharp both still hold: one rule for the button, the review and
// the check (counter-audit E04-05, E05-03)
const LAST_MINUTE = 60;
const confirmLeft = t => windowLeftOf(t) - LAST_MINUTE;
// said in words: at the limit itself there is still that second to press it, and
// "expired" beside a button that works said the opposite (#138 review)
const timeToConfirm = t => left(Math.max(1, confirmLeft(t)));
const windowLeftOf = t => Number(t.created) + (TP ? TP.answer_window_sec : NET.policy.answer_window_sec) - now();
// why a waiting take cannot be answered now, in the words of its window; ''
// when it can. Home, the list and the window say the same (#136 review 3)
function whyNot(t){
  const on = SEEN_ON_TRON[t.lock_id];
  return on === 'refunded' ? 'The payment went back to the buyer' : on === 'claimed' ? 'This payment is already closed on Tron'
    : confirmLeft(t) < 0 ? 'Too late to confirm' : on === 'open' ? '' : on === 'unconfirmed' ? 'The payment is being confirmed'
    : on === 'none' ? 'The payment is not on Tron yet' : on === 'unread' ? 'The payment could not be checked yet' : 'Frontier is checking the payment on Tron.';
}
const STATUS = {};                       // lock id -> { terra, tron, terraId, timeout } from the chains
function ownDeals(who){
  who = who || addrOf();
  const fin = finals(who), mine = mineAll(who), by = {};
  const takes = TAKES_FOR === who ? TAKES : [];
  takes.forEach(t => { by[t.lock_id] = t; });
  const out = [];
  for (const [id, m] of Object.entries(mine)) {
    if (!m.id || fin[id]) continue;
    out.push(Object.assign({ lock_id: id, lunc: m.lunc || '0', usdt: m.usdt || '0' }, by[id] || {}, { terra_lock_id: m.id, own: true }));
  }
  // answered from another device: followed from the Worker's word (as on TON)
  for (const t of takes) {
    if (t.status === 'locked' && t.terra_lock_id && !fin[t.lock_id] && !(mine[t.lock_id] && mine[t.lock_id].id)) out.push(t);
  }
  return out;
}
function stepper(done){
  const names = ['Buyer locked USDT', 'You lock LUNC', 'Buyer claims', 'USDT to you'];
  return '<div class="gx-steps">' + names.map((n, k) => '<span class="' + (k < done ? 'ok' : k === done ? 'now' : '') + '">' + n + '</span>').join('') + '</div>';
}
// A Terra lock this device sent for a take the Worker no longer lists (after a
// restart, with only the transaction hash saved): a row from the local record,
// so the lock can still be looked up from its tx and refunded (#95 review).
function localTakes(){
  const fin = finals(), out = [];
  for (const [id, m] of Object.entries(mineAll())) {
    if (!m || !m.tx || m.id || fin[id] || TAKES.some(t => t.lock_id === id)) continue;
    out.push({ lock_id: id, status: 'local', lunc: m.lunc || '0', usdt: m.usdt || '0', created: m.at || 0,
               offer_id: m.offer_id, terms: { amount: m.usdt || '0' }, local: true });
  }
  return out;
}
const takeOf = id => TAKES.find(x => x.lock_id === id) || localTakes().find(x => x.lock_id === id);
function drawTakes(){
  const fin = finals();
  const box = $('#tr-takes');
  const rec = $('#tr-record');
  if (rec) rec.textContent = (STATS.answered || STATS.unanswered) ? 'Record: ' + (STATS.answered || 0) + ' answered · ' + (STATS.unanswered || 0) + ' missed' : '';
  // a take waiting for my answer, or one whose Terra lock this device sent
  // and has no id for yet: kept whatever the Worker now says of it
  // (unanswered after a restart), so its lock can still be looked up and,
  // once expired, refunded (#95 review)
  const pending = TAKES.filter(t => !fin[t.lock_id] && !mineFor(t.lock_id).id &&
    (mineFor(t.lock_id).tx || (t.status === 'pending' && windowLeftOf(t) > 0))).concat(localTakes());
  // (a claim seen on Terra goes before a row of the service from before the
  // answer: the buyer has the LUNC, there is nothing left to report. #144 review 2)
  const answering = TAKES.filter(t => !fin[t.lock_id] && t.status !== 'locked' && mineFor(t.lock_id).id && (STATUS[t.lock_id] || {}).terra !== 'claimed');
  const deals = ownDeals().filter(o => !answering.some(t => t.lock_id === o.lock_id));
  const rows = [];
  const pair = '<span class="xc-ico gx-deal-ico">' + iconHTML({ sym: 'USDT' }) + iconHTML({ sym: 'LUNC' }) + '</span>';
  const head = t => '<b>' + amt(t.lunc, 6) + ' LUNC</b> for ' + usdtTxt(t.usdt || (t.terms && t.terms.amount) || 0) + ' USDT';
  for (const t of pending) {
    const sent = !!mineFor(t.lock_id).tx, why = sent ? '' : whyNot(t), over = why && (OVER.includes(SEEN_ON_TRON[t.lock_id]) || confirmLeft(t) < 0);
    rows.push('<div class="gx-item gx-deal" data-lock="' + esc(t.lock_id) + '">' + pair +
      '<div class="gx-l">' + head(t) + '<span>' + (sent ? 'Your LUNC lock was sent from here (tx ' + esc(String(mineFor(t.lock_id).tx).slice(0, 10)) + '…) · check it to find its lock' : why || 'Waiting for your answer · ' + timeToConfirm(t) + ' left') + '</span>' + stepper(why ? 0 : 1) + '</div>' +
      (over ? '' : '<button class="btn solid gx-answer tr-answer" type="button" data-lock="' + esc(t.lock_id) + '">' + (sent ? 'Check' : why ? 'Open' : 'Answer') + '</button>') + '</div>');
  }
  for (const t of answering) {
    const id = mineFor(t.lock_id).id, s = STATUS[t.lock_id] || {};
    // the chain says the lock is open and past its timeout: the LUNC can come
    // back, whether or not the answer ever reached the Worker (#95 review)
    const expired = s.terra === 'open' && s.timeout && lockOver(s.timeout);
    rows.push('<div class="gx-item gx-deal" data-lock="' + esc(t.lock_id) + '">' + pair +
      '<div class="gx-l">' + head(t) + '<span>' + (expired
        ? unclaimedLine(id, s)
        : 'LUNC locked (#' + id + '), the answer still has to be reported') + '</span>' + stepper(1) + '</div>' +
      (expired
        ? '<button class="btn solid gx-answer tr-refund" type="button" data-id="' + esc(String(id)) + '" data-lock="' + esc(t.lock_id) + '">Refund</button>'
        : '<button class="btn solid gx-answer tr-answer" type="button" data-lock="' + esc(t.lock_id) + '">Report</button>') + '</div>');
  }
  for (const d of deals) {
    const s = STATUS[d.lock_id] || {};
    let line = 'Your LUNC is locked · waiting for the buyer to claim', step = 2, btn = '<span class="gx-tag pending">live</span>';
    if (s.terra === 'open' && s.timeout && lockOver(s.timeout)) {
      line = unclaimedLine(d.terra_lock_id, s);
      btn = '<button class="btn solid gx-answer tr-refund" type="button" data-id="' + d.terra_lock_id + '" data-lock="' + esc(d.lock_id) + '">Refund</button>';
    } else if (s.terra === 'claimed') {
      step = 3;
      const end = tronEndOf(d);
      line = usdtSaid(s) || 'The buyer claimed the LUNC · the relayer is releasing your USDT to your Tron address';
      if (!usdtSaid(s) && s.since && now() - s.since > 1800) line += '. It is taking longer than usual' + (end > now() ? ': the Tron lock gives it until ' +
        new Date(end * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ';' : ':') + ' tell the Delfos team if it does not arrive';
      // ten minutes after the buyer's claim, the way without the relayer
      // (claim-usdt.html), as long as that page would still claim
      if (!usdtSaid(s) && s.since && now() - s.since > SELF_CLAIM_USDT && !(end && end - now() < SELF_CLAIM_ROOM) && Number(d.terra_lock_id) > 0)
        btn = '<a class="btn solid gx-answer" target="_blank" rel="noopener" href="claim-usdt.html?net=' + NET.name + '&lock=' + Number(d.terra_lock_id) + '">Claim it yourself</a>';
    }
    rows.push('<div class="gx-item gx-deal" data-lock="' + esc(d.lock_id) + '">' + pair +
      '<div class="gx-l">' + head(d) + '<span>' + line + '</span>' + stepper(step) + '</div>' + btn + '</div>');
  }
  feedDeals();
  box.innerHTML = rows.length ? rows.join('') : '<div class="gx-none">No active deals. When a buyer takes your offer it shows up here, with a chime.</div>';
  paintIcons(box);
  followDeals();
}

// the answered deals, read from both chains: Terra tells whether the buyer
// took the LUNC, Tron whether the USDT reached me
const SELF_CLAIM_USDT = 600, SELF_CLAIM_ROOM = 180;      // the room is ROOM in usdt-claim.js
let FOLLOWING = false;
const WATCHED_AT = {};
// who the contract pays a refund to, read from the lock itself: it may be
// another address than this wallet's (#95 and #136 reviews)
const refundToOf = l => (l && typeof l.refund_to === 'string' && /^terra1[0-9a-z]{38,58}$/.test(l.refund_to) ? l.refund_to : null);
const wentTo = (to, me) => (to === me ? 'It is on your Frontier address.' : to ? 'It is on the address named in the lock: ' + short(to) + '.' : 'It is on the refund address named in the lock.');
// a lock not claimed, and where its LUNC goes: the address read from the lock,
// by name when it is not this wallet's (counter-audit E04-08)
const unclaimedLine = (id, s) => 'Your LUNC lock #' + id + ' was not claimed in time. ' +
  (s.to === addrOf() ? 'The LUNC can come back to you now, ' : s.to ? 'The LUNC can go back to ' + short(s.to) + ' now, ' : 'The LUNC can go back now to the address named in the lock, ') + backNote();
// the same in the window and on the card: "you" only when the lock pays this wallet
// the USDT's own end, seen in the latest block and not final yet
const CLOSES = ['closing-claimed', 'closing-refunded'];
const usdtSaid = s => (s.tron === 'closing-claimed' ? 'Your USDT was released. Tron is confirming it, about a minute.'
  : s.tron === 'closing-refunded' ? 'The USDT is going back to the buyer. Tron is confirming it, about a minute.' : '');
const takeBackText = s => (!s.to ? 'It can go back now to the address named in the lock.' : s.to === addrOf() ? 'You can take it back now.' : 'It can go back to ' + short(s.to) + ' now.');
async function followDeals(){
  if (FOLLOWING) return;
  FOLLOWING = true;
  // the seller these deals belong to: their final records and cards stay
  // with that wallet, also when another is opened while the chains answer
  // (#95 review)
  const me = addrOf();
  let changed = false;
  try {
    for (const d of ownDeals(me)) {
      if (!mineFor(d.lock_id, me).watched && now() - (WATCHED_AT[d.lock_id] || 0) > 300) {
        WATCHED_AT[d.lock_id] = now();
        if (await relayerWatch(d.lock_id, d.terra_lock_id)) remember(d.lock_id, { watched: true }, me);
      }
      let tl;
      try { tl = await terraLockRead(d.terra_lock_id); } catch (e) { continue; }
      const st = tl && tl.status;
      const was = STATUS[d.lock_id] || {};
      const s = STATUS[d.lock_id] = Object.assign({}, was, { terra: st, timeout: Number(tl && tl.timeout) || was.timeout, to: refundToOf(tl) || was.to || null, tron: was.tron || mineFor(d.lock_id, me).seen || null });
      if (was.terra !== st) changed = true;
      if (st === 'refunded') {
        setFinal(d.lock_id, 'refunded', me); changed = true;
        const to = refundToOf(tl);
        ended(me, d, 'refunded', to);
        if (was.terra === 'open') notify({ key: 'tron:back:' + d.lock_id, wallet: me, kind: 'info', icon: 'LUNC', label: 'Deal ended · USDT',
          title: 'Your LUNC came back', text: 'The buyer did not claim in time, so the LUNC locked for them went back: about ' + amt(d.lunc, 6) + ' LUNC, ' + backNote() + '. ' + wentTo(to, me) });
        continue;
      }
      if (st === 'open' && s.timeout && lockOver(s.timeout)) notify({ key: 'tron:unclaimed:' + d.lock_id, wallet: me, kind: 'warn', icon: 'LUNC', label: 'Deal · USDT',
        title: 'The buyer did not take the LUNC', text: takeBackText(STATUS[d.lock_id]),
        live: true, valid: () => (STATUS[d.lock_id] || {}).terra === 'open', actions: [{ label: 'Open', primary: true, run: () => openWin(d.lock_id) }] });
      if (st !== 'claimed') continue;
      const since = await claimedAt(d, s.timeout, me);
      if (s.since !== since) { s.since = since; changed = true; }
      let ts;
      try { ts = await saleLockState(d.lock_id, me); } catch (e) { continue; }
      // a node that does not know the lock does not undo the end that was seen
      if (ts === 'none' && CLOSES.includes(s.tron)) continue;
      if (s.tron !== ts) {
        s.tron = ts; changed = true;
        // an end being confirmed is kept on this device: after a restart with
        // Tron unreadable the deal still says so (#139 review)
        if (mineFor(d.lock_id, me).id) remember(d.lock_id, { seen: CLOSES.includes(ts) ? ts : null }, me);
      }
      if (ts === 'claimed') {
        setFinal(d.lock_id, 'claimed', me); changed = true;
        ended(me, d, 'claimed');
        notify({ key: 'tron:done:' + d.lock_id, wallet: me, kind: 'success', icon: 'USDT', label: 'Deal done · USDT',
          title: 'Sold ' + amt(d.lunc, 6) + ' LUNC',
          text: 'The buyer claimed the LUNC and ' + usdtTxt(d.usdt || (d.terms && d.terms.amount) || 0) + ' USDT was paid to your Tron address.' });
      } else if (ts === 'refunded') {
        setFinal(d.lock_id, 'lost', me); changed = true;
        ended(me, d, 'lost');
        notify({ key: 'tron:lost:' + d.lock_id, wallet: me, kind: 'warn', icon: 'USDT', label: 'Deal · USDT', title: 'The USDT was not released in time',
          text: 'The buyer claimed ' + amt(d.lunc, 6) + ' LUNC, but the Tron lock was refunded before the USDT was claimed for you. Contact the Delfos team with this deal.' });
      }
    }
  } finally { FOLLOWING = false; feedDeals(); }
  if (changed && addrOf() === me) { paintWaiting(); if ($('#st-tron').classList.contains('on')) drawTakes(); }
}

async function terraLockRead(id){
  const q = btoa(JSON.stringify({ lock: { id: Number(id) } }));
  const d = await getJSON(NET.lcd + '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q, 8000, 1);
  return d.data || null;
}
// the relayer releases the USDT only for deals it knows of (as /watch on TON)
async function relayerWatch(lockId, terraLockId){
  const url = relayerUrl();
  if (!url) return false;
  try {
    const r = await fetch(url + '/tron/watch', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terraLockId: Number(terraLockId), lock: lockId }) });
    return r.ok;
  } catch (e) { return false; }
}

/* ---------------- the form ----------------
   "I sell X LUNC for Y USDT": the per-million price the Worker stores is
   derived from them, rounded up so selling everything brings at least what
   was asked. A market hint (CoinGecko's LUNC in USD, USDT taken at $1) fills
   Y at market or a little above. */
let MARKET = null, MARKET_AT = null, MODE = 0, HOURS = 24;
let ADDR_OK = false, ADDR_SEEN = '';
const GAS_RESERVE = 100000000n;        // 100 LUNC kept for the gas of answering (as on TON)
const val = id => $('#tr-' + id).value.trim();
const PARSE_ERR = {};
const rawOf = (id, d) => { try { delete PARSE_ERR[id]; return BigInt(toRaw(val(id), d)); } catch (e) { if (e.code && e.code !== 'empty') PARSE_ERR[id] = e.message; return 0n; } };
const numOf = (id, d) => Number(rawOf(id, d)) / Math.pow(10, d);
const dec = (n, d) => formatRaw(rawFromNumber(n, d), d, currentLang(), { group: false });

async function loadMarket(){
  const r = await swapRates();
  MARKET = r ? r.lunc : null;
  MARKET_AT = r ? new Date(r.at) : null;
  paintRates();
  follow();
}
function paintRates(){
  const box = $('#tr-rates');
  if (!MARKET) box.innerHTML = '<span>The market price is not available right now. It is asked for again every minute.</span>';
  else box.innerHTML = '<b>1 USDT ≈ ' + amt(String(Math.round(1 / MARKET)), 0) + ' LUNC</b><span>LUNC $' +
    MARKET.toPrecision(3) + ' · ' + MARKET_AT.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</span>';
}
// taxBps: a higher burn tax than the one in use, as the last read before a signature had it
function available(taxBps = 0){
  // the burn tax not read: not known, as on the GRAM screen (#146 review 4)
  if (BAL === null || COMMIT === null || TAX_BPS === null) return null;
  const tax = BigInt(Math.max(TAX_BPS, taxBps));
  // less its live offers and the buyers waiting, on both pairs (commit.js)
  const a = (BAL - GAS_RESERVE) * (10000n - tax) / 10000n - COMMIT;
  return a > 0n ? a : 0n;
}
let AUTO = false;            // the amount asked was worked out from the market price
function follow(){
  if (MARKET && !rateOk(MARKET_AT)) { MARKET = null; paintRates(); }
  const sell = numOf('sell', 6) || 0;
  $('#tr-mkt').textContent = MARKET && sell ? 'Market ≈ ' + dec(sell * MARKET, 2) + ' USDT' : (MARKET ? 'Market price loaded' : 'No market price right now');
  document.querySelectorAll('.gx-chip[data-tpct]').forEach(b => { b.disabled = !MARKET; b.classList.toggle('on', MODE !== null && Number(b.dataset.tpct) === MODE); });
  if (MODE !== null && MARKET && sell) { $('#tr-get').value = dec(sell * MARKET * (1 + MODE / 100), 6); AUTO = true; }
  // no price any more: an amount worked out from the last one says nothing
  // about the LUNC in the form now. One typed by hand stays (#137 review)
  else if (MODE !== null && !MARKET && AUTO) { $('#tr-get').value = ''; AUTO = false; }
  summary();
}
/* The Tron payout address belongs to the wallet it was entered for. The form
   is filled from the open wallet's own saved address whenever another wallet
   is opened, and an address is saved only for the wallet it was filled for
   and still open when it was checked (#95 review: B's offer had paid A). */
let ADDR_FOR = null;
function fillAddr(me){
  if (ADDR_FOR === me) return;
  ADDR_FOR = me;
  // The new wallet may have to wait for an earlier load to finish.
  clearOfferRead();
  $('#tr-me').textContent = me ? short(me) : '';
  if (TAKES_FOR !== me) {
    TAKES = []; TAKES_FOR = me; STATS = {};
    $('#tr-takes').innerHTML = '';
    $('#tr-record').textContent = '';
  }
  ADDR_OK = false; ADDR_SEEN = '';
  const a = $('#tr-addr');
  if (a) { let v = ''; try { v = (me && localStorage.getItem(tk('addr'))) || ''; } catch (e) {} a.value = v; }
  $('#tr-addr-line').hidden = true;
  $('#tr-addr-edit').hidden = false;
}
async function checkAddr(){
  const who = addrOf();
  if (ADDR_FOR !== who) fillAddr(who);
  const a = val('addr');
  ADDR_SEEN = a;
  const ok = a ? await isTron(a) : false;
  if (ADDR_SEEN !== a || addrOf() !== who || ADDR_FOR !== who) return;
  ADDR_OK = ok;
  if (ok) { try { localStorage.setItem(tk('addr'), a); } catch (e) {} }
  $('#tr-addr-line').hidden = !ok;
  $('#tr-addr-edit').hidden = ok;
  if (ok) $('#tr-addr-short').textContent = short(a);
  summary();
}
function readForm(){
  const out = { errs: [] };
  out.addr = val('addr');
  if (!out.addr) out.errs.push('Add the Tron address that receives the USDT.');
  else if (!ADDR_OK) out.errs.push('That Tron address does not look right (it starts with T and has 34 characters).');
  out.total = rawOf('sell', 6);
  out.usdt = rawOf('get', 6);
  if (PARSE_ERR.sell) out.errs.push(PARSE_ERR.sell);
  else if (!(out.total > 0n)) out.errs.push('Enter how much LUNC you sell.');
  if (PARSE_ERR.get) out.errs.push(PARSE_ERR.get);
  else if (!(out.usdt > 0n)) out.errs.push('Enter how much USDT you want for it.');
  out.price = out.total > 0n ? ceilDiv(out.usdt * 1000000000000n, out.total) : 0n;
  const minTxt = val('min');
  out.min = minTxt ? rawOf('min', 6) : out.total / 20n;
  if (minTxt && PARSE_ERR.min) out.errs.push(PARSE_ERR.min);
  if (out.min < 1000000n) out.min = out.total < 1000000n ? out.total : 1000000n;
  out.max = out.total;
  // USDT per deal: the smallest part is raised to the minimum deal, a take
  // never asks more than the maximum (the Worker refuses an offer that cannot)
  const lim = { min: TP && TP.min_deal ? BigInt(TP.min_deal) : 0n, max: TP && TP.max_deal ? BigInt(TP.max_deal) : 0n };
  if (out.price > 0n) {
    // both bounds inclusive, a take's USDT rounded up, as the Worker (audit C026):
    // floor is the least LUNC worth the minimum deal, ceil the most within the maximum
    const bounds = luncBoundsFor(out.price, lim.min, lim.max);
    if (lim.min) {
      const floor = bounds.lo;
      if (!minTxt && out.min < floor) out.min = floor;
      if (out.total < floor) out.errs.push('An offer must be worth at least ' + usdtTxt(lim.min) + ' USDT here.');
      else if (out.min < floor) out.errs.push('The smallest part must be worth at least ' + usdtTxt(lim.min) + ' USDT (' + amt(floor, 6) + ' LUNC at your price).');
    }
    if (lim.max) {
      const ceil = bounds.hi;
      if (out.max > ceil) out.max = ceil;
      if (out.min > ceil) out.errs.push('The smallest part can be worth at most ' + usdtTxt(lim.max) + ' USDT.');
    }
  }
  if (out.min > out.total) out.errs.push('The smallest part cannot be more than the total.');
  out.hours = HOURS;
  const av = available();
  if (BAL_DOWN && out.total > 0n) out.errs.push('Your LUNC balance on ' + NET.chain + ' could not be read, so no offer can be made against it yet. Press refresh to try again.');
  if (!BAL_DOWN && BAL !== null && (COMMIT === null || TAX_BPS === null) && out.total > 0n) out.errs.push(ROOM_TEXT);
  if (av !== null && out.total > av) out.errs.push('You can offer up to ' + amt(av, 6) + ' LUNC (balance after the burn tax, minus your other live offers and takes waiting for you, and ' + amt(GAS_RESERVE, 6) + ' LUNC kept for gas).');
  return out;
}
function summary(){
  const f = readForm();
  const box = $('#tr-sum');
  if (f.total > 0n && f.usdt > 0n) {
    const sell = Number(f.total) / 1e6, get = Number(f.usdt) / 1e6;
    let vs = '';
    if (MARKET) { const d = (get / (sell * MARKET) - 1) * 100; vs = Math.abs(d) < 0.5 ? ' (at market)' : ' (' + (d > 0 ? '+' : '') + d.toFixed(1) + '% vs market)'; }
    const minUsdt = usdtFor(f.min, f.price);
    box.innerHTML =
      '<div><span>You receive</span><b>' + usdtTxt(usdtFor(f.total, f.price)) + ' USDT on Tron</b></div>' +
      '<div><span>Your rate</span><b>1 USDT = ' + luncPerUsdt(f.price) + ' LUNC' + esc(vs) + '</b></div>' +
      '<div><span>Buyers take</span><b>any part from ' + amt(f.min, 6) + ' LUNC (' + usdtTxt(minUsdt) + ' USDT)</b></div>' +
      '<div><span>Buyers pay</span><b>the Delfos fee (' + (TRON.fee_bps / 100) + '%, at least ' + usdtTxt(TRON.min_fee) + ' USDT) and the Tron network fee on top: you get the full amount</b></div>' +
      '<div><span>Live for</span><b>' + f.hours + ' h</b></div>';
    box.hidden = false;
  } else box.hidden = true;
  const warn = f.errs.find(e => !/^Enter /.test(e) && !/^Add the Tron/.test(e));
  say('#tr-msg', warn || '', !!warn);
  const ready = BAL !== null && COMMIT !== null && TAX_BPS !== null && BAL_FOR === addrOf();
  $('#tr-max-btn').disabled = !ready;
  $('#tr-post').disabled = !ready || !canSign() || f.errs.length > 0 || !TP;
}

/* ---------------- publish and cancel ---------------- */
// The balance an offer is published against, checked again right before
// signing: a refresh still reading it, a read that failed, a read made for
// another wallet or an amount the balance no longer covers stops the offer
// (#104 review)
function balanceProblem(who, total, taxBps){
  if (LOADING) return 'Your LUNC balance is being read again, so this offer was not published. Publish once the balance shows.';
  if (BAL_DOWN || BAL === null || COMMIT === null || TAX_BPS === null || BAL_FOR !== who) return 'The balance, offers and deals for this wallet could not all be read, so this offer was not published. Press refresh to try again.';
  const av = available(taxBps);
  if (av === null || total > av) return 'Your LUNC balance changed: you can offer up to ' + amt(av || 0n, 6) + ' LUNC now, so this offer was not published.';
  return '';
}
// What the seller pressed Publish on, against the form as it stands after a wait
// (the terms, the rules): the price the amount follows may have run out or moved
// meanwhile, and the review must show the form's own amount (#137 review 2)
const FORM_MOVED = 'The offer changed while it was being prepared. Check the amounts and publish again.';
function formNow(f){
  follow();
  const g = readForm();
  if (g.errs.length) return g.errs[0];
  return ['total', 'price', 'min', 'max', 'hours', 'addr'].some(k => String(g[k]) !== String(f[k])) ? FORM_MOVED : '';
}
async function post(){
  // the form must be the open wallet's: never publish one wallet's offer with
  // another wallet's payout address
  if (ADDR_FOR !== addrOf()) { fillAddr(addrOf()); await checkAddr(); say('#tr-msg', 'Another wallet is open now: check the Tron address before publishing.', true); return; }
  // the seller and the payout address are taken together, from the form of
  // the wallet open now; if another wallet is opened before signing, nothing
  // is offered for signing (#95 review)
  // the price the amount follows may have run out since it was worked out
  follow();
  const who = addrOf(), f = readForm();
  const moved = () => addrOf() !== who || ADDR_FOR !== who;
  const MOVED = 'Another wallet was opened, so this offer was not published. Check the form and publish again.';
  if (f.errs.length) { say('#tr-msg', f.errs[0], true); buzz('error'); return; }
  { const bp = balanceProblem(who, f.total); if (bp) { say('#tr-msg', bp, true); buzz('error'); return; } }
  if (!TP) { say('#tr-msg', (TP_ERR || 'The Tron swap rules could not be loaded.') + ' Not publishing.', true); return; }
  if (!(await needTerms())) { say('#tr-msg', 'Accept the Terms of Use to publish an offer.', true); return; }
  if (moved()) { say('#tr-msg', MOVED, true); return; }
  // this pair's own rules, read now; unread, the offers service still refuses
  try { const p = await api('/tron/policy'); if (p.paused) { say('#tr-msg', pausedMsg(p.paused, 'USDT').replace(' Nothing was paid.', ''), true); return; } } catch (e) {}
  if (moved()) { say('#tr-msg', MOVED, true); return; }
  { const fm = formNow(f); if (fm) { say('#tr-msg', fm, true); buzz('error'); return; } }
  if (!TP) { say('#tr-msg', TP_ERR + ' Not publishing.', true); return; }
  const limits = limitsOf(TP);
  const expires = now() + f.hours * 3600 - 120;
  const payload = JSON.stringify({
    type: 'htlc-offer-tron', v: 1, network: NET.name, maker: who, maker_tron: f.addr,
    min_lunc: String(f.min), max_lunc: String(f.max), total_lunc: String(f.total),
    price: String(f.price), expires: expires, nonce: hex(16)
  });
  const lines = [
    ['You sell', amt(f.total, 6) + ' LUNC'],
    // each deal is rounded up on its own, so many small ones add up to a hair more (E04-04)
    ['You receive', usdtTxt(usdtFor(f.total, f.price)) + ' USDT if all of it sells'],
    ['Rounding', 'each deal is rounded up to the next 0.000001 USDT'],
    ['Buyers take', 'from ' + amt(f.min, 6) + ' LUNC'],
    ['USDT goes to', f.addr + ' (Tron)'],
    ['Ends', new Date(expires * 1000).toLocaleString()],
    ['Network', NET.chain + ' + Tron ' + (NET.name === 'testnet' ? 'Nile' : 'mainnet')]
  ];
  say('#tr-msg', '');
  let posted = null;
  try {
    posted = await consent('Publish this offer', lines, payload, async function (m, step) {
      step(0);
      // the rules as they are now, as on the GRAM screen (lastRules)
      const judge = await lastRules(limits);
      const taxBps = judge();
      if (moved()) throw new Error(MOVED);
      // no await between this check and the signature request
      const bp = balanceProblem(who, f.total, taxBps);
      if (bp) throw new Error(bp);
      const signed = await signArbitrary(m, who, payload);
      // kept and read back before posting: no live offer this device cannot answer (audit D7)
      const oid = await sha256hex(new TextEncoder().encode(payload));
      keepSigned(oid, payload, who);
      if (signedAll(who)[oid] !== payload) throw new Error('Frontier could not save the signed offer on this device. The offer was not published. Try again. A private browser window does not keep data.');
      step(1);
      const r = await api('/tron/offers', signed);
      if (r && r.id && r.id !== oid) keepSigned(r.id, payload, who);
      return (r && r.id) || oid;
    }, null, {
      steps: ['Signing the offer', 'Publishing it to buyers'],
      done: () => ({ title: 'Offer published',
        text: 'Buyers see it now: ' + amt(f.total, 6) + ' LUNC for ' + usdtTxt(usdtFor(f.total, f.price)) + ' USDT, paid to ' + short(f.addr) + '. When one locks USDT you hear a chime here.' })
    });
    $('#tr-sell').value = ''; $('#tr-get').value = ''; $('#tr-min').value = ''; MODE = 0;
    await load();
    showOffer(posted);
  } catch (e) { /* cancelled, or explained in the sheet */ }
}
// the offer just published: scrolled to under My offers and marked
function showOffer(id){
  const row = id && document.querySelector('#tr-offers [data-offer="' + CSS.escape(id) + '"]');
  if (!row) return;
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
}

async function cancel(e){
  const b = e.target.closest('.tr-cancel');
  if (!b) return;
  const id = b.dataset.id;
  const o = MY_OFFERS.find(x => x.id === id);
  const payload = JSON.stringify({ type: 'htlc-offer-tron-cancel', v: 1, id: id });
  const lines = o ? [['Offer', amt(o.remaining_lunc, 6) + ' LUNC left of ' + amt(o.total_lunc, 6)], ['Price', '1 USDT = ' + luncPerUsdt(o.price) + ' LUNC']]
                  : [['Offer', id.slice(0, 16) + '…']];
  try {
    await consent('Cancel this offer', lines, payload, async function (m, step) {
      step(0);
      const signed = await signArbitrary(m, addrOf(), payload);
      step(1);
      await api('/tron/offers/' + encodeURIComponent(id) + '/cancel', signed);
    }, null, {
      steps: ['Signing the cancellation', 'Taking it off the market'],
      done: () => ({ title: 'Offer cancelled', text: 'Buyers no longer see it. Deals a buyer already started still need your answer under Active deals.' })
    });
    load();
  } catch (err) { /* cancelled, or explained in the sheet */ }
}

/* ---------------- answering a take ----------------
   One PIN: lock the LUNC on Terra for the buyer, sign the answer, report it,
   and tell the relayer. A Terra lock is kept per Tron lock on this device, so
   a lock is never made twice for one take and never reused for another
   (audit #34, A2). The checks run before the PIN and the timeout and the
   answer window again after it. */
function lockIdOfTx(res){ return lockIdOf(res); }
// The seller locks LUNC only on a buyer's lock that is in a solidified block
// (#86, item 2). Open in the latest block but not solidified yet: unconfirmed,
// and the answer waits.
async function tronStateForAnswer(id){
  const solid = await solidLockState(TRON, id);
  if (solid === 'open') return 'open';
  if (solid === 'none' && (await lockState(TRON, id)) === 'open') return 'unconfirmed';
  return solid;
}
// what the check at the click finds goes to the row, the window and the cards
// too: a payment that is over does not keep its button (E08-06)
const stateAtClick = id => lookAtTron(id, addrOf());
async function check(t){
  const p = await tronPolicy();
  const terra = await terraPolicy();
  const c = await checkTronTake({
    policy: p, offer: signedOffer(t.offer_id), me: addrOf(), mine: mineAll(), now: now,
    // a Tron buy's registration lives longer than a TON one, and is promoted
    // up to 1800 s after its time (widgets, #101 review): believed that long
    intentTtl: p.intent_ttl_sec ? p.intent_ttl_sec + 1800 : terra.intent_ttl_sec, state: stateAtClick, clockProblem: () => clockProblem(true)
  }, t);
  let taxBps = Number(terra.tax_bps);
  try { taxBps = await taxBpsFor(terra); } catch (e) { c.problems.push(e.message); }
  c.gross = ceilDiv(BigInt(t.lunc) * 10000n, 10000n - BigInt(taxBps));
  return c;
}
async function report(t, id, mnemonic, who){
  who = who || addrOf();
  const payload = JSON.stringify({ type: 'htlc-take-locked', v: 2, network: NET.name, chain: 'tron', lock: t.lock_id, terra_lock_id: id });
  const signed = await signArbitrary(mnemonic, who, payload);
  await api('/tron/takes/' + encodeURIComponent(t.lock_id) + '/locked', signed);
  remember(t.lock_id, { reported: true }, who);
  if (await relayerWatch(t.lock_id, id)) remember(t.lock_id, { watched: true }, who);
}

async function onTakes(e){
  const r = e.target.closest('.tr-refund');
  if (r) return refund(r);
  const b = e.target.closest('.tr-answer');
  if (!b) {
    // the row itself opens the deal's window
    const row = e.target.closest('.gx-deal');
    if (row && row.dataset && row.dataset.lock) openWin(row.dataset.lock);
    return;
  }
  if (b.disabled) return;
  const t = takeOf(b.dataset.lock);
  if (!t) return;
  // a new buyer: the deal's window first, with everything to look at, and its
  // Confirm button asks for the PIN
  if (t.status === 'pending' && !mineFor(t.lock_id).tx && !mineFor(t.lock_id).id && openWin(t.lock_id)) return;
  answerTake(t, b);
}

async function answerTake(t, b){
  // the wallet this take belongs to: every record of it is kept under that
  // wallet, also when another one is opened while the chain is asked
  const who = addrOf();
  const had = mineFor(t.lock_id, who);
  if (b) b.disabled = true;
  try {
    if (had.id) {
      const payload = JSON.stringify({ type: 'htlc-take-locked', v: 2, network: NET.name, chain: 'tron', lock: t.lock_id, terra_lock_id: had.id });
      await consent('Send your answer', [['Terra lock', '#' + had.id], ['For', amt(t.lunc, 6) + ' LUNC to ' + short(t.taker_terra)]],
        payload, async function (m, st) { st(0); await report(t, had.id, m, who); }, null, {
          steps: ['Signing and sending your answer'],
          done: () => ({ title: 'Answer sent', text: 'The buyer can claim the LUNC now. The USDT is released to your Tron address when they do.' })
        });
      load(); return;
    }
    if (had.tx) {
      // the lock was sent but its id never came back: look the tx up; only a
      // real "not found" counts as not landed (audit D3)
      let res = null, notFound = false;
      try {
        const r = await fetch(NET.lcd + '/cosmos/tx/v1beta1/txs/' + had.tx);
        if (r.ok) res = (await r.json()).tx_response;
        else if (r.status === 404 || r.status === 400) notFound = true;
      } catch (e) {}
      if (res && Number(res.code) === 0 && lockIdOfTx(res)) {
        remember(t.lock_id, { id: lockIdOfTx(res) }, who);
        // a take the Worker no longer lists: no answer to send, the lock is
        // followed on chain from here and refunded once it expires
        if (t.local) { say('#tr-status', 'Found your LUNC lock #' + lockIdOfTx(res) + ' for this deal. It is followed on chain; if the buyer never claims it, Refund appears here once it expires.'); load(); drawTakes(); return; }
        if (b) b.disabled = false; return answerTake(t, b);
      }
      // Failed on chain: nothing was locked, the hash goes. Not found, or
      // no answer: the hash stays, so Check can ask again later - one 404
      // from one node does not prove the lock never landed (#95 review).
      if (res && Number(res.code) !== 0) remember(t.lock_id, { tx: null }, who);
      else {
        say('#tr-status', (notFound ? 'The node does not know the lock transaction yet (tx ' : 'Your lock for this take is still on its way (tx ') +
          had.tx.slice(0, 10) + '…). Press Check again in a minute.', true);
        return;
      }
    }
    say('#tr-status', 'Checking the buyer’s USDT lock on Tron…');
    const c = await check(t);
    // on Tron, but its block is not final yet: nothing is wrong, it takes a minute
    if (c.problems.length === 1 && /on Tron but not confirmed yet/.test(c.problems[0])) {
      say('#tr-status', CONFIRMING + ' Then you can confirm the deal.');
      paintSeen(); return;
    }
    if (c.problems.length) {
      say('#tr-status', 'Not answering: ' + c.problems.join('; ') + '.', true); buzz('error');
      paintSeen();
      return;
    }
    // the balance of now, not the one of the last visit to the swap screen: the
    // window opens anywhere (#136 review). Not readable: the node decides
    let bal = null;
    try { const r = await getJSON(NET.lcd + '/cosmos/bank/v1beta1/balances/' + who + '/by_denom?denom=uluna', 10000, 2); if (r && r.balance) bal = BigInt(r.balance.amount || '0'); } catch (e) {}
    if (addrOf() !== who) { say('#tr-status', 'Another wallet was opened, so nothing was locked.', true); return; }
    if (bal !== null && bal < c.gross) { say('#tr-status', 'You need ' + amt(c.gross, 6) + ' LUNC on ' + NET.chain + ' for this lock.', true); return; }
    say('#tr-status', '');
    const p = TP, TOO_LATE = 'the answer window for this take is closing. Nothing was locked.';
    const tooLate = () => t.status === 'pending' && windowLeftOf(t) < LAST_MINUTE;
    const step = { contract: NET.htlc, msg: { lock: { hash: t.hash, recipient: t.taker_terra, refund_to: null, timeout: c.timeout } },
                   funds: [{ denom: 'uluna', amount: String(c.gross) }] };
    const fee = await feeFor([step]);
    // the fee can take a while to work out: no review for a deal whose time has
    // run out meanwhile (E05-09)
    if (tooLate()) { say('#tr-status', TOO_LATE, true); paintSeen(); return; }
    const lines = [
      ['Buyer locked', usdtTxt(t.terms.amount) + ' USDT ✓ checked on Tron'],
      ['You lock', amt(c.gross, 6) + ' LUNC (incl. burn tax)'],
      ['Buyer receives', amt(t.lunc, 6) + ' LUNC'],
      ['Buyer', t.taker_terra],
      ['USDT goes to', t.terms.recipient + ' (Tron)'],
      ['Claim until', 'about ' + new Date(c.timeout * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' (set when you sign)'],
      ['If unclaimed', 'it comes back to you after that, ' + backNote()],
      ['Network', NET.chain + ' + Tron ' + (NET.name === 'testnet' ? 'Nile' : 'mainnet')],
      feeLine(fee)
    ];
    await consent('Confirm the deal', lines, JSON.stringify(step.msg, null, 1) + '\n\nthen signed: htlc-take-locked v2 (tron) for ' + t.lock_id, async function (m, st) {
      st(0);
      const clk = await clockProblem(true);
      if (clk) throw new Error(clk + '. Nothing was locked.');
      step.msg.lock.timeout = terraTimeoutFor(p, t.terms.timeout, now());
      if (step.msg.lock.timeout < answerFloorFor(p, now())) throw new Error('too late to answer this take safely now. Nothing was locked.');
      if (tooLate()) throw new Error(TOO_LATE);
      const rec = h => remember(t.lock_id, { tx: h, at: now(), timeout: step.msg.lock.timeout, lunc: t.lunc, usdt: t.terms.amount, offer_id: t.offer_id, htlc: TRON.htlc, tron_end: Number(t.terms.timeout) || 0 }, who);
      // once more after the fee is worked out, right before signing (E05-05)
      const lastCheck = () => {
        if (addrOf() !== who) throw new Error('Another wallet was opened, so nothing was locked.');
        if (tooLate()) throw new Error(TOO_LATE);
        if (step.msg.lock.timeout < answerFloorFor(p, now())) throw new Error('too late to answer this take safely now. Nothing was locked.');
      };
      let sent;
      try { sent = await sendSwap(who, [step], m, NET, '', fee, rec, lastCheck); }
      catch (e) { if (/^(rejected \(code|broadcast -> 4)/.test(String(e && e.message))) remember(t.lock_id, { tx: null }, who); throw e; }
      rec(sent.hash);
      // confirmed: the reminders to confirm it are over, the ones on screen too
      dismiss(['tron:take:' + t.lock_id, 'tron:soon:' + t.lock_id], who); paintWaiting();
      st(1);
      const res = await sent.wait();
      if (!res) throw new Error('the lock was sent but is not confirmed yet (tx ' + sent.hash.slice(0, 10) + '…). Refresh in a minute, then press Report.');
      const id = lockIdOfTx(res);
      if (!id) throw new Error('the lock went through but its id was not found (tx ' + sent.hash.slice(0, 10) + '…). Refresh in a minute, then press Report.');
      remember(t.lock_id, { id: id }, who);
      st(2);
      await report(t, id, m, who);
      return { id: id, timeout: step.msg.lock.timeout };
    }, 'A transaction: it locks your LUNC on ' + NET.chain + ' for this buyer, then signs your answer. If the buyer never claims, the LUNC comes back to you, ' + backNote() + '.', {
      after: () => { drawTakes(); return !!WIN_SHOWN(t.lock_id); },
      steps: ['Locking ' + amt(c.gross, 6) + ' LUNC on ' + NET.chain, 'Waiting for the block', 'Sending your answer to the buyer'],
      done: r => ({ title: 'Answered',
        text: amt(t.lunc, 6) + ' LUNC is locked for the buyer (lock #' + r.id + '). When they claim it, ' + usdtTxt(t.terms.amount) +
          ' USDT is released to your Tron address. If they never do, the LUNC comes back to you after ' +
          new Date(r.timeout * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ', ' + backNote() + '.' })
    });
    load();
  } catch (err) {
    if (err && !err.shown && err.message !== 'cancelled') { report_('tron', err); say('#tr-status', String(err && err.message || err), true); }
    if (err && err.shown) load();
  } finally { if (b) b.disabled = false; }
}

async function refund(r){
  // The seller who pressed Refund: the one asked to sign, the one whose
  // records it ends in. If another wallet is opened before signing, nothing
  // is sent; the confirmation names who the contract pays back, read from the
  // lock itself: its refund_to, which may be another address than the signer
  // (#95 review). A lock that cannot be read is not refunded from here.
  const who = addrOf(), id = r.dataset.id, lock = r.dataset.lock;
  const MOVED = 'Another wallet was opened, so the refund was not sent. Open the wallet that made this lock and press Refund again.';
  r.disabled = true;
  const ownWas = ownDeals(who).find(d => d.lock_id === lock);
  const step = { contract: NET.htlc, msg: { refund: { id: Number(id) } }, funds: [] };
  try {
    let back = null;
    try { const l = await terraLockRead(id); back = refundToOf(l); } catch (e) {}
    if (!back) throw new Error('Lock #' + id + ' could not be read, so where its LUNC goes back to is not known. Nothing was sent; try again in a minute.');
    const fee = await feeFor([step]);
    if (addrOf() !== who) throw new Error(MOVED);
    await consent('Refund your LUNC lock', [['Terra lock', '#' + id], ['Goes back to', back], ['Signed by', who], feeLine(fee)],
      JSON.stringify(step.msg), async function (m, st) {
        if (addrOf() !== who) throw new Error(MOVED);
        st(0);
        const s2 = await sendSwap(who, [step], m, NET, '', fee);
        st(1);
        const res = await s2.wait();
        if (!res) throw new Error('the refund was sent but is not confirmed yet (tx ' + s2.hash.slice(0, 10) + '…). Refresh in a minute.');
        setFinal(lock, 'refunded', who);
        ended(who, takeOf(lock) || ownWas || { lock_id: lock, lunc: '0' }, 'refunded', back);
        document.dispatchEvent(new CustomEvent('frontier:tx', { detail: { hash: s2.hash, addr: who } }));
      }, 'A transaction: it returns your locked LUNC from the swap contract, now that the lock has expired, ' + backNote() + '.', {
        after: () => { feedDeals(); return WIN_SHOWN(lock); },
        steps: ['Sending the refund', 'Waiting for the block'],
        done: () => ({ title: 'LUNC returned', text: 'The LUNC from lock #' + id + ' went back to ' + back + (back === who ? ' (this wallet)' : '') + ', ' + backNote() + '.' })
      });
    setFinal(lock, 'refunded', who);
    if (addrOf() === who) load();
  } catch (err) { if (err && !err.shown && err.message !== 'cancelled') say('#tr-status', String(err.message || err), true); r.disabled = false; }
}

/* ---------------- the deal window (dealwin.js) ----------------
   Each deal of this wallet, told to the window as plain words and one button.
   It decides nothing: the rows of drawTakes and these views read the same
   records, and the buttons run the same functions. */
const winKey = id => 'sell:' + id;
// true when the window took it (no window on the page: the list does it all)
function openWin(id){
  feedDeals();
  return document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: winKey(id) }, cancelable: true })) === false;
}
// this very deal is the one on screen, not only one the window knows (#136 review)
const WIN_SHOWN = id => { const w = $('#dw'); return !!w && !w.hidden && w.dataset.key === winKey(id); };
// deals that ended while the app was open: the window shows how
const ENDED = {};
function ended(who, d, how, to){
  ENDED[d.lock_id] = { who, d, how, to };
  // the cards of the way there are over: the outcome's comes up at once
  dismiss(['tron:take:', 'tron:soon:', 'tron:unclaimed:'].map(k => k + d.lock_id), who);
}
// what Tron says of a waiting buyer's lock: 'open' once its block is final,
// 'unconfirmed' until then, 'none', 'refunded' or 'claimed' when there is
// nothing to answer, 'unread' when Tron did not say. Only 'open' turns the
// button on (#136 review). Only for the words and the button: the answer
// checks it all again.
const SEEN_ON_TRON = {};
const CONFIRMING = 'Tron is confirming the payment. It takes about a minute.';
// the last thing that stopped an answer, shown in the window too
const STOPPED = {};
const usdtOf = t => usdtTxt((t.terms && t.terms.amount) || t.usdt || 0);
const OVER = ['refunded', 'claimed'];
// the card of a new buyer says what the list and the window say (E08-11)
const SAID = { unconfirmed: CONFIRMING, none: 'The payment is not on Tron yet. Frontier looks again by itself.', unread: 'The payment could not be checked yet. Frontier tries again by itself.' };
let SEEING = false;
// One place writes it, for the watcher and for a click. A payment that is over is
// final (tronStateForAnswer reads the solidified block): nothing brings it back.
// An answer to an older read is dropped when a newer one was used (#139 review).
let TRON_ASKED = 0;
const TRON_USED = {};
async function lookAtTron(id, me){
  const n = ++TRON_ASKED;
  let st = 'unread', err = null;
  try { st = await tronStateForAnswer(id); } catch (e) { err = e; }
  if (OVER.includes(st) || (!OVER.includes(SEEN_ON_TRON[id]) && !(TRON_USED[id] > n))) { SEEN_ON_TRON[id] = st; TRON_USED[id] = n; }
  if (OVER.includes(SEEN_ON_TRON[id])) dismiss(['tron:take:' + id, 'tron:soon:' + id], me);
  if (err) throw err;
  return st;
}
// Home, the list and the window are painted from it together, the list also
// while its tab is closed
function paintSeen(){
  paintWaiting();
  drawTakes();
}
async function seeOnTron(list, me){
  const ask = list.filter(t => SEEN_ON_TRON[t.lock_id] !== 'open' && !OVER.includes(SEEN_ON_TRON[t.lock_id]));
  if (!ask.length || SEEING) return;
  SEEING = true;
  try {
    if (TAX_BPS === null) { try { TAX_BPS = Number((await terraPolicy()).tax_bps); } catch (e) {} }
    for (const t of ask) await lookAtTron(t.lock_id, me).catch(() => {});
  } finally { SEEING = false; }
  if (addrOf() === me) paintSeen();
}
const BUSY = new Set();
// a button of the window: the same action as the row's, with its messages
// brought back to the window
async function fromWin(id, act){
  if (BUSY.size) return;                 // one at a time: they share the status line and the PIN sheet
  BUSY.add(id); delete STOPPED[id];
  say('#tr-status', '');
  feedDeals();
  try { await act(); }
  finally {
    BUSY.delete(id);
    const el = $('#tr-status');
    if (el && el.classList.contains('bad') && el.textContent) STOPPED[id] = el.textContent;
    feedDeals();
  }
}
const SELL_STEPS = ['Payment', 'Your answer', 'LUNC', 'USDT'];
function viewOf(t){
  const id = t.lock_id, rec = mineFor(id), s = STATUS[id] || {}, lunc = amt(t.lunc, 6);
  const to = t.terms && t.terms.recipient, busy = BUSY.size > 0;
  const v = { key: winKey(id), tone: 'n', head: 'Selling LUNC', live: true, steps: SELL_STEPS, step: 1, note: STOPPED[id] || '',
    give: { label: 'You give', amount: lunc, sym: 'LUNC' }, get: { label: 'You receive', amount: usdtOf(t), sym: 'USDT' },
    cards: ['tron:take:' + id, 'tron:soon:' + id] };
  const rows = to ? [['USDT goes to', short(to)]] : [];
  const terra = rec.id || t.terra_lock_id;
  if (terra && s.terra === 'open' && s.timeout && lockOver(s.timeout))
    return Object.assign(v, { ask: true, tone: 'warn', back: { amount: lunc, sym: 'LUNC' }, steps: null, title: 'The buyer did not take the LUNC', text: takeBackText(s),
      rows: [['Comes back', backNote()]], cards: v.cards.concat('tron:unclaimed:' + id),
      action: { label: busy ? 'One moment…' : s.to === addrOf() ? 'Take the LUNC back' : 'Send the LUNC back', off: busy, run: () => fromWin(id, () => refund({ dataset: { id: String(terra), lock: id }, disabled: false })) } });
  if (s.terra === 'claimed')
    return Object.assign(v, { step: 3, title: 'The buyer has the LUNC', tone: s.tron === 'closing-refunded' ? 'warn' : 'n', text: usdtSaid(s) || 'Your USDT is on its way to your Tron address.', rows,
      note: !usdtSaid(s) && s.since && now() - s.since > 1800 ? 'It is taking longer than usual. Tell the Delfos team if the USDT does not arrive.' : v.note });
  // locked, and the answer known to the service
  if (terra && (t.status === 'locked' || rec.reported || !takeKnown(id)))
    return Object.assign(v, { step: 2, title: 'Waiting for the buyer', text: 'Your LUNC is locked for them. When they take it, the USDT comes to you.', rows,
      timer: s.timeout ? { label: 'Time left', until: s.timeout } : null, next: s.timeout || 0, safe: 'If they do not take the LUNC, you can take it back.' });
  if (terra)
    return Object.assign(v, { ask: true, title: 'One step left', text: 'The LUNC is locked. Send your answer, so the buyer can take it.', rows,
      action: { label: busy ? 'One moment…' : 'Send the answer', off: busy, run: () => fromWin(id, () => answerTake(t)) } });
  if (rec.tx)
    return Object.assign(v, { title: 'Your LUNC is on its way', text: 'The lock was sent, but its confirmation was not seen here yet.', rows,
      action: { label: busy ? 'One moment…' : 'Check', off: busy, run: () => fromWin(id, () => answerTake(t)) } });
  const on = SEEN_ON_TRON[id], again = { label: busy ? 'One moment…' : 'Check again', off: busy, run: () => fromWin(id, () => seeOnTron([t], addrOf())) };
  if (on === 'refunded') return Object.assign(v, { tone: 'warn', live: false, step: 0, rows: [], note: '', title: 'The payment went back to the buyer', text: 'There is nothing to confirm. Your LUNC was not touched.' });
  if (on === 'claimed') return Object.assign(v, { tone: 'warn', live: false, step: 0, rows, title: 'This payment is already closed on Tron', text: 'There is nothing to confirm. If you did not answer this deal, tell the Delfos team.' });
  if (confirmLeft(t) < 0) return Object.assign(v, { tone: 'warn', live: false, rows: [], title: 'Too late to confirm', text: 'Less than a minute was left, too little to lock the LUNC safely. The buyer gets the USDT back.' });
  if (TAX_BPS !== null) rows.unshift(['You spend, with the network tax', amt(ceilDiv(BigInt(t.lunc) * 10000n, 10000n - BigInt(TAX_BPS)), 6) + ' LUNC']);
  Object.assign(v, { ask: true, rows, timer: { label: 'Time left', until: now() + confirmLeft(t) }, next: now() + confirmLeft(t) + 1,
    safe: 'If the buyer does not take the LUNC, you can take it back.' });
  const off = { label: 'Confirm', off: true, run: () => {} };
  if (on === 'open') return Object.assign(v, { title: 'The buyer has locked the USDT for you', text: 'Confirm the deal, and the LUNC goes to the buyer. When they take it, the USDT comes to you.',
    action: { label: busy ? 'Checking the payment…' : 'Confirm', off: busy, run: () => fromWin(id, () => answerTake(t)) } });
  if (on === 'unconfirmed') return Object.assign(v, { step: 0, title: 'The payment is being confirmed', text: CONFIRMING, action: off });
  if (on === 'none') return Object.assign(v, { tone: 'warn', step: 0, title: 'The payment is not on Tron yet', text: 'There is nothing to confirm until it is there. Frontier looks again by itself.', action: again });
  if (on === 'unread') return Object.assign(v, { tone: 'warn', step: 0, title: 'The payment could not be checked yet', text: 'Tron did not answer. Frontier tries again by itself.', action: again });
  return Object.assign(v, { step: 0, title: 'A new buyer', text: 'Frontier is checking the payment on Tron.', action: off });
}
// listed by the service without my answer yet (the Report row of drawTakes)
const takeKnown = id => TAKES.some(t => t.lock_id === id && t.status !== 'locked');
function endView(id, e){
  const d = e.d, usdt = usdtTxt(d.usdt || (d.terms && d.terms.amount) || 0), lunc = amt(d.lunc, 6);
  const v = { key: winKey(id), wallet: e.who, head: 'Selling LUNC', live: false, steps: SELL_STEPS, step: 4 };
  if (e.how === 'claimed') return Object.assign(v, { tone: 'ok', give: { label: 'You gave', amount: lunc, sym: 'LUNC' }, get: { label: 'You received', amount: usdt, sym: 'USDT' },
    title: 'The USDT is yours', text: 'It was paid to your Tron address.', cards: ['tron:done:' + id] });
  if (e.how === 'refunded') return Object.assign(v, { tone: 'ok', steps: null, back: { amount: lunc, sym: 'LUNC' }, title: 'Your LUNC is back',
    text: wentTo(e.to, e.who), rows: [['Comes back', backNote()]], cards: ['tron:back:' + id, 'tron:unclaimed:' + id] });
  return Object.assign(v, { tone: 'warn', step: 3, give: { label: 'You gave', amount: lunc, sym: 'LUNC' }, get: { label: 'You receive', amount: usdt, sym: 'USDT' },
    title: 'The USDT was not released in time', text: 'Contact the Delfos team with this deal.', cards: ['tron:lost:' + id] });
}
function feedDeals(){
  const me = addrOf();
  if (!me || !TRON) return;
  const fin = finals(me), by = new Map();
  const mine = TAKES_FOR === me ? TAKES : [];
  try {
    for (const t of mine) if (!fin[t.lock_id] && (mineFor(t.lock_id).id || mineFor(t.lock_id).tx || (t.status === 'pending' && windowLeftOf(t) > 0))) by.set(t.lock_id, viewOf(t));
    for (const t of localTakes().concat(ownDeals(me))) if (!by.has(t.lock_id)) by.set(t.lock_id, viewOf(t));
    for (const id in ENDED) if (ENDED[id].who === me) by.set(id, endView(id, ENDED[id]));
  } catch (e) { report_('tron-window', e); }
  document.dispatchEvent(new CustomEvent('frontier:deals', { detail: { side: 'sell', wallet: me, list: [...by.values()] } }));
}

document.addEventListener('frontier:deals-ask', () => {
  paintWaiting();
  if ($('#st-tron').classList.contains('on')) drawTakes(); else feedDeals();
});

/* ---------------- a new buyer: tell the seller ----------------
   While the wallet is open, the seller's Tron takes are read every 15 s; a
   new one waiting for an answer raises the wallet-wide card (a chime, a
   vibration, Answer). With the wallet closed, the wallet bot messages the
   seller (the offers Worker; Telegram alerts are turned on in the GRAM
   screen, the same link serves both). */
const SEEN = new Set(), ALERTED = new Map();
let WATCHING = false;
async function watchTakes(){
  const me = addrOf();
  if (!me || !LABS || WATCHING || document.hidden) return;
  WATCHING = true;
  try {
    let d;
    try { d = await api('/tron/takes?maker=' + encodeURIComponent(me)); }
    catch (e) {
      // the deals already known here go on from the chains (#144 review)
      if (addrOf() === me && ownDeals(me).length) { if ($('#st-tron').classList.contains('on')) drawTakes(); else followDeals(); }
      return;
    }
    if (addrOf() !== me || !d || !Array.isArray(d.takes)) return;
    // the time their limits are measured by (clock.js), when there is one to answer
    if (d.takes.some(t => t.status === 'pending')) { try { await chainSkew(); } catch (e) {} if (addrOf() !== me) return; }
    TAKES = d.takes; TAKES_FOR = me; STATS = d.stats || STATS;
    const waiting = TAKES.filter(t => t.status === 'pending' && windowLeftOf(t) > 0 && !mineFor(t.lock_id).id);
    setWaiting(waiting.map(t => ({ id: t.lock_id, until: now() + confirmLeft(t) })), me);
    const gone = [...ALERTED.keys()].filter(id => !waiting.some(t => t.lock_id === id));
    if (gone.length) { dismiss(gone.flatMap(id => ['tron:take:' + id, 'tron:soon:' + id]), me); gone.forEach(id => ALERTED.delete(id)); }
    for (const t of waiting) {
      if (SEEN.has(t.lock_id) || sentOnly(t.lock_id)) continue;
      SEEN.add(t.lock_id);
      ALERTED.set(t.lock_id, me);
      notify({
        key: 'tron:take:' + t.lock_id, kind: 'info', theme: 'gram', live: true, icon: 'USDT', wallet: me,
        label: 'New buyer · USDT',
        // locked for the seller, not paid yet; and only once Tron said so
        title: () => (SEEN_ON_TRON[t.lock_id] === 'open' ? 'A buyer has locked ' + usdtOf(t) + ' USDT for you' : 'A new buyer: ' + usdtOf(t) + ' USDT'),
        text: () => (SEEN_ON_TRON[t.lock_id] === 'open' ? 'Confirm the deal within ' + timeToConfirm(t) + '.' : SAID[SEEN_ON_TRON[t.lock_id]] || 'Frontier is checking the payment on Tron.'),
        valid: () => confirmLeft(t) >= 0 && !mineFor(t.lock_id).id && !sentOnly(t.lock_id) && !OVER.includes(SEEN_ON_TRON[t.lock_id]),
        actions: [{ label: 'Open', primary: true, run: () => openDeal(t.lock_id, true) }]
      });
    }
    // five minutes before the end, once: a deal still waiting for my answer,
    // that can be answered
    for (const t of waiting) {
      if (windowLeftOf(t) > 300 || confirmLeft(t) < 20 || SEEN_ON_TRON[t.lock_id] !== 'open' || sentOnly(t.lock_id)) continue;
      ALERTED.set(t.lock_id, me);
      notify({ key: 'tron:soon:' + t.lock_id, kind: 'warn', live: true, icon: 'USDT', wallet: me, label: 'Deal · USDT',
        title: () => 'Only ' + timeToConfirm(t) + ' left', text: 'Confirm the deal, or it falls through.',
        valid: () => confirmLeft(t) >= 0 && !mineFor(t.lock_id).id && !sentOnly(t.lock_id),
        actions: [{ label: 'Open', primary: true, run: () => openDeal(t.lock_id, true) }] });
    }
    feedDeals();
    await seeOnTron(waiting, me);
    paintWaiting();
    if ($('#st-tron').classList.contains('on')) drawTakes();
    else if (ownDeals().length) followDeals();
  } finally { WATCHING = false; }
}

async function openDeal(lockId, answer){
  // the deal's window opens over the screen the seller is on
  feedDeals();
  if (openWin(lockId)) return;
  if (!$('#st-tron').classList.contains('on')) go('tron');
  tab('sell');
  await load();
  let row = null;
  for (let k = 0; k < 20 && !row; k++) {
    row = document.querySelector('#tr-takes .gx-deal[data-lock="' + CSS.escape(lockId) + '"]');
    if (!row) await new Promise(r => setTimeout(r, 250));
  }
  if (!row) { say('#tr-status', 'That deal is no longer waiting for you: it was answered, or its time ran out.'); return; }
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
  if (openWin(lockId)) return;
  const t = TAKES.find(x => x.lock_id === lockId);
  if (answer && t && t.status === 'pending' && windowLeftOf(t) > 0) answerTake(t, row.querySelector('.tr-answer'));
}

/* Opened from the bot's message: the button carries ?tron_take=<lock id>
   (the Worker's tron-notify.js). Once the wallet is unlocked, go straight to
   that deal. */
// another wallet: its own Tron address in the form at once, and its own lists
document.addEventListener('frontier:wallet', function () {
  if (!TRON) return;
  // Home: the same book, painted again for this wallet at once (#100 review)
  if (card && !card.hidden) paintBook();
  fillAddr(addrOf());
  checkAddr();
  feedDeals();
  const st = $('#st-tron');
  if (st && st.classList.contains('on')) load();
});

const DEEP = (function () { try { return new URLSearchParams(location.search).get('tron_take'); } catch (e) { return null; } })();
let DEEP_DONE = false;
document.addEventListener('frontier:wallet', function () {
  if (!TRON || !DEEP || DEEP_DONE || !LABS) return;
  DEEP_DONE = true;
  SEEN.add(String(DEEP).toLowerCase());
  setTimeout(() => openDeal(String(DEEP).toLowerCase(), false), 300);
});

/* ---------------- no Tron on this network: the preview stays ----------------
   Last, so every binding above is initialised before the first call. */
if (!TRON) {
  if (live) live.hidden = true;
} else {
  start();
}
