/* GRAM <-> LUNC swap, maker side (stage 2): publish and cancel offers.

   The maker sells LUNC for GRAM. An offer is not a transaction: it is a
   JSON text signed with the wallet key (ADR-36) and posted to the offers
   Worker, which checks the signature and that the LUNC is on the address.
   Takers then lock GRAM on TON first; the maker answers a take by checking
   that TON lock here, on the chain, then locking the LUNC on Terra and
   reporting it in a message signed with the same key (stage 3).

   Network: everything goes through gram-net.js (rebel-2 + TON testnet for
   now). Nothing here touches columbus-5.

   Consent: as in p2p.js, nothing is signed without the PIN typed for that
   one request, and the confirmation shows exactly the text being signed. */
import { readRoom, ROOM_TEXT } from './commit.js';
import { fmt, getJSON, iconHTML, paintIcons } from './chain.js';
import { rateOk, swapRates } from './swaprate.js';
import { deviceNow, now, setSkew, noSkew, doubt, unsure, UNSURE_TEXT, alone, ALONE_TEXT, heldText, sawBlock, passed, newRef, setRef, REF_WAIT, REF_TEXT, pageTimer, refless, refLate } from './clock.js';
import { GRAM_NET, TERMS } from './gram-net.js';
import { digitsOnly, dots, focusPin, PIN_LEN } from './onboarding.js';
import { $, ask, buzz, go, libs, report as report_ } from './shell.js';
import { S } from './state.js';
import { decryptSeed } from './storage.js';
import { dryRunSwap, sendSwap, signArbitrary, toRaw } from './tx.js';
import { rawOf as tonRaw, readLock, takeRefOf } from './gram-ton.js';
import { buildLock, claimMessage, refundMessage } from './gram-tonlock.js';
import { chime, dismiss, notify } from './notify.js';
import { currentLang, formatRaw, rawFromNumber } from './amount.js';

const NET = GRAM_NET;
const MAX_PIN_TRIES = 5;
const addrOf = () => S.ADDR || (S.SAVED && S.SAVED.addr) || '';
const canSign = () => !!(S.SAVED && S.SAVED.blob);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);

// raw integer string -> "1,234.5" (BigInt, so nothing is lost on the way)
function human(raw, dec){
  const s = BigInt(raw).toString().padStart(dec + 1, '0');
  const i = s.slice(0, -dec), f = s.slice(-dec).replace(/0+$/, '');
  return BigInt(i).toLocaleString('en-US') + (f ? '.' + f : '');
}
const ceilDiv = (a, b) => (a + b - 1n) / b;
// nanoGRAM a taker locks for `lunc` uluna at `price` nanoGRAM per 1M LUNC (the Worker's gramFor)
const gramFor = (lunc, price) => ceilDiv(lunc * price, 1000000000000n);
function left(sec){
  if (sec <= 0) return 'expired';
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
  // the last minute in seconds: "0 min" with a button still on said nothing (E05-12)
  return h ? h + ' h ' + m + ' min' : m ? m + ' min' : Math.ceil(sec) + ' s';
}
// a TON address as typed: user-friendly (48 base64url chars) or raw 0:<hex>
const tonOk = a => /^[A-Za-z0-9_-]{48}$/.test(a) || /^0:[0-9a-fA-F]{64}$/.test(a);
const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');

/* ---------------- the Worker ---------------- */
async function api(path, body){
  const r = await fetch(NET.worker + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  let d = {};
  try { d = await r.json(); } catch (e) {}
  if (!r.ok) { const e = new Error(d.error || ('offers service answered ' + r.status)); e.status = r.status; if (d.code) e.code = String(d.code); throw e; }
  return d;
}

/* ---------------- state ---------------- */
let POLICY = null;
let POLICY_ERR = '';

/* The rules come from the offers Worker, but every number that keeps funds
   safe is pinned in gram-net.js (audit round 3, B3): a Worker that disagrees
   is refused, not followed, and the pinned values are the ones used. */
function pinPolicy(p){
  const pin = NET.policy;
  if (!pin || NET.ready === false) throw new Error('the swap is not open on ' + NET.name + ' in this wallet yet');
  if (!p) throw new Error('the swap rules could not be loaded');
  const bad = [];
  let tip = '';
  try { tip = tonRaw(String(p.tip_address || '')); } catch (e) {}
  if (tip !== tonRaw(pin.tip_address)) bad.push('fee address');
  ['min_tip', 'fee_bps', 'answer_window_sec', 't_terra_sec', 'terra_gap_sec', 'min_terra_left_sec', 'min_ton_left_sec', 'report_slack_sec', 'min_deal', 'max_deal', 'max_open_takes_per_taker']
    .forEach(k => { if (String(p[k] ?? null) !== String(pin[k] ?? null)) bad.push(k); });
  if (String(p.ton_code_hash || '').toUpperCase() !== String(NET.tonCodeHash).toUpperCase()) bad.push('lock code');
  const tax = Number(p.tax_bps);
  if (!Number.isInteger(tax) || tax < pin.min_tax_bps || tax > pin.max_tax_bps) bad.push('burn tax');
  if (bad.length) throw new Error('the offers service publishes swap rules that differ from this wallet\u2019s (' + bad.join(', ') + '). Not trading under them; update the wallet or try later.');
  // The Worker pauses new offers and takes while the chain's burn tax differs
  // from its own (audit round 4, E1). Only publishing and paying stop; a take
  // already announced is still answered and checked, at the higher of the two
  // rates (E2), so no buyer's GRAM is left waiting for the TON timeout.
  return Object.assign({}, pin, { tax_bps: tax, ton_code_hash: NET.tonCodeHash, paused: p.paused ? String(p.paused) : '',
    // not a safety number: only tells this wallet the Worker registers takes before payment (R4-B1)
    intent_ttl_sec: Number(p.intent_ttl_sec) > 0 ? Number(p.intent_ttl_sec) : 0 });
}
const PAUSED_MSG = 'Swaps are paused for now: the network\u2019s burn tax changed and the service is being updated. Nothing was paid. Try again later.';
// Why new swaps are paused, in the words for this screen. The Worker decides
// what is paused: each pair asks its own routes (the burn tax stops both,
// GRAM_PAUSED and TRON_PAUSED one each) and stops on any reason. The text only
// picks the message: the Worker's own two sentences are known here, and any
// other is the operator's, shown as written (#128 and #130 reviews).
const PAUSED_STD = {
  GRAM: ['new GRAM deals are paused for now; deals already started finish as usual', 'New GRAM swaps are paused for now.', 'New GRAM swaps are paused: '],
  USDT: ['new USDT deals are paused for now; deals already started finish as usual', 'New USDT swaps are paused for now.', 'New USDT buys are paused: ']
};
function pausedMsg(why, pair){
  const w = PAUSED_STD[pair || 'GRAM'], t = String(why).trim();
  if (/^the chain's burn tax is now \d+ bps but this service is set for \d+; /.test(t)) return PAUSED_MSG;
  if (t === w[0]) return w[1] + ' Swaps already started finish as usual. Nothing was paid.';
  return w[2] + t.replace(/[.\s]+$/, '') + '. Nothing was paid.';
}
// The notice above a pair's status line: rules this wallet refuses, a pause, or
// nothing. Only a read of the rules writes it, so no message about a wallet, a
// balance or a step can wipe it (#130 review).
function pairNotice(sel, err, why, pair){
  const t = err || (why ? pausedMsg(why, pair).replace(' Nothing was paid.', '') : '');
  say(sel, t, !!t);
}
// GRAM per deal, from the pinned rules: { min, max } in nanoGRAM (0n = none)
// The burn tax for a seller's lock and the buyer's check of it: the higher of
// the rate the Worker publishes and the chain's own (audit round 4, E2). A
// governance change the Worker has not caught up with must not leave the
// buyer short. A chain that cannot be read leaves the published rate.
let CHAIN_TAX = { bps: null, at: 0 };
async function chainTaxBps(){
  if (CHAIN_TAX.bps !== null && now() - CHAIN_TAX.at < 300) return CHAIN_TAX.bps;
  try {
    const r = await getJSON(NET.lcd + '/terra/tax/v1beta1/burn_tax_rate', 8000, 2);
    const bps = Math.round(Number(r && r.tax_rate) * 10000);
    if (Number.isInteger(bps) && bps >= 0 && bps <= 10000) CHAIN_TAX = { bps: bps, at: now() };
  } catch (e) {}
  return CHAIN_TAX.bps;
}
// Above max_tax_bps the chain's answer is not used (a broken or lying node
// could ask for 10x the LUNC, or divide by zero at 10000): nothing is
// answered or accepted, as during a pause, until the rates agree again.
async function taxBpsFor(p){
  const chain = await chainTaxBps();
  const max = Number((NET.policy || {}).max_tax_bps);
  if (chain !== null && Number.isFinite(max) && chain > max) {
    throw new Error('the network reports a burn tax of ' + (chain / 100) + '%, above what this wallet accepts. Not answering until it is checked; nothing was locked.');
  }
  return Math.max(Number(p.tax_bps), chain === null ? 0 : chain);
}
function dealLimits(){
  const p = POLICY || NET.policy || {};
  return { min: p.min_deal ? BigInt(p.min_deal) : 0n, max: p.max_deal ? BigInt(p.max_deal) : 0n };
}
// Buys of this wallet still waiting for a seller's answer. The Worker takes
// at most max_open_takes_per_taker of them per address, and it can only say
// so after the GRAM is locked: so the wallet does not pay for one more
// (review of widgets#44).
function waitingBuys(){
  return Object.values(buys()).filter(b => ['paying', 'sent', 'announced'].includes(b.stage)).length;
}
// where the service fee goes: the pinned treasury (tip) address
function feeTo(){ return String((POLICY || NET.policy || {}).tip_address || ''); }
function shortAddr(a){ return a.length > 14 ? a.slice(0, 6) + '\u2026' + a.slice(-6) : a; }
function openErr(){
  const max = Number((POLICY || NET.policy || {}).max_open_takes_per_taker) || 0;
  const n = waitingBuys();
  return max && n >= max ? 'You have ' + n + ' buys waiting for a seller\u2019s answer, the most allowed at once. Pay for the next one when one of them is answered.' : '';
}
function dealErr(gram){
  const lim = dealLimits();
  if (lim.min && gram < lim.min) return 'A deal must be worth at least ' + human(lim.min, 9) + ' GRAM.';
  if (lim.max && gram > lim.max) return 'A deal can be worth at most ' + human(lim.max, 9) + ' GRAM.';
  return '';
}
// ask: the number of the read they came with (askBook). Every read of the rules is
// in that one order: an answer asked for before the rules in use never puts back
// what they replaced, a lower tax or the time before a pause (#146 review 5)
let POLICY_AT = 0;
let HEARD = null;
function setPolicy(p, ask){
  if (HEARD) HEARD.push(p);
  if (ask < POLICY_AT) return POLICY;
  POLICY_AT = ask;
  try { POLICY = pinPolicy(p); POLICY_ERR = ''; }
  catch (e) { POLICY = null; POLICY_ERR = e.message; }
  pairNotice('#gx-notice', POLICY_ERR, POLICY && POLICY.paused);
  return POLICY;
}
/* The last look at the rules, between the PIN and the signature of an offer (#146
   reviews 4 to 8). No order says which of two answers is the newer truth: the list
   of offers may be 10 s old on the service, and an answer asked for earlier may have
   been worked out later. So none is chosen. The rules in use when it starts, the
   answer to this very question, every other answer that comes in meanwhile, and the
   rules in use at the end all have to allow the offer: one pause or one answer that
   does not pass stops it, and the highest burn tax counts. A stop too many costs one
   more try. This answer never replaces rules that came in while it was awaited.
   Returns the judgement as a function, to be called with no wait before the signature. */
async function lastRules(){
  const inUse = () => ({ p: POLICY, err: POLICY_ERR }), before = inUse(), at = POLICY_AT, ask = askBook(), heard = HEARD = [];
  let own;
  try { own = await api('/policy'); }
  catch (e) { HEARD = null; throw new Error('The swap rules could not be read, so this offer was not published. Try again in a moment.'); }
  return () => {
    HEARD = null;
    if (POLICY_AT === at) setPolicy(own, ask);
    const all = [own].concat(heard).map(w => { try { return { p: pinPolicy(w) }; } catch (e) { return { p: null, err: e.message }; } }).concat([before, inUse()]);
    const bad = all.find(x => !x.p), stop = all.find(x => x.p && x.p.paused);
    if (stop) throw new Error(pausedMsg(stop.p.paused));
    if (bad) throw new Error('Not published: ' + bad.err);
    return Math.max(...all.map(x => x.p.tax_bps));
  };
}
async function readRules(){
  const ask = askBook();
  return setPolicy((await api('/offers')).policy, ask);
}

/* Offers this wallet signed, kept on the device (audit round 3, B1). When a
   buyer takes one, the lock is checked against what the seller signed, never
   against the Worker's copy of it. */
// The network is in every key (Pablo, round 4): testnet and mainnet records
// never mix. Records from before it was (all made on testnet) move to the
// testnet keys the first time they are read there.
function gk(kind){ return gkOf(kind, addrOf()); }
function gkOf(kind, addr){
  const k = 'fw:gram:' + kind + ':' + NET.name + ':' + addr;
  if (NET.name === 'testnet') {
    try {
      const old = 'fw:gram:' + kind + ':' + addr, v = localStorage.getItem(old);
      if (v !== null && localStorage.getItem(k) === null) { localStorage.setItem(k, v); localStorage.removeItem(old); }
    } catch (e) {}
  }
  return k;
}
const signedKey = () => gk('signed');
function signedAll(){ try { return JSON.parse(localStorage.getItem(signedKey()) || '{}'); } catch (e) { return {}; } }
function signedOffer(id){ const s = signedAll()[id]; try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
function keepSigned(id, payload){
  const all = signedAll(), t = now();
  all[id] = payload;
  // an offer is no use 2 days after it expired (its takes are long settled)
  for (const k in all) { try { if (JSON.parse(all[k]).expires < t - 2 * 86400) delete all[k]; } catch (e) { delete all[k]; } }
  try { localStorage.setItem(signedKey(), JSON.stringify(all)); } catch (e) {}
}
let BAL = null;            // maker's uluna on NET.chain
let LOADING = false;
// the wallet the running Sell read is for, and its number: a read for
// another wallet never blocks the open one's, and only the newest read for
// the open wallet draws the GRAM screen (#77 review)
let LOAD_FOR = '', LOAD_GEN = 0;
let TAKES = [];            // my takes as last loaded
const tonKey = () => gk('ton');

/* ---------------- home card ---------------- */
function paintPills(){
  [['#gx-tok-lunc', 'LUNC'], ['#gx-tok-gram', 'GRAM']].forEach(function (x) {
    const el = $(x[0]);
    if (el && !el.dataset.done) { el.dataset.done = '1'; el.innerHTML = iconHTML({ sym: x[1] }) + x[1]; paintIcons(el); }
  });
}
paintPills();

function paintCard(){
  const ico = $('#xc-gram-ico');
  if (ico && !ico.dataset.done) {
    ico.dataset.done = '1';
    ico.innerHTML = iconHTML({ sym: 'GRAM' }) + iconHTML({ sym: 'LUNC' });
    paintIcons(ico);
  }
}
// While the swap runs on test networks the card is shown only to testers,
// so nobody mistakes it for a live market: open the wallet once with #labs
// at the end of its address (or set localStorage fw:labs = 1). On mainnet it
// is shown to everyone.
const LABS = (function () {
  try {
    // ?labs=1 too: inside Telegram the mini app's #hash is taken by the launch params
    if (location.hash === '#labs' || new URLSearchParams(location.search).get('labs') === '1') localStorage.setItem('fw:labs', '1');
    if (location.hash === '#nolabs') localStorage.removeItem('fw:labs');
    // mainnet: only on Frontier Web's own addresses (gram-net.js origins)
    if (NET.name !== 'testnet') return !NET.origins || NET.origins.indexOf(location.origin) >= 0;
    return localStorage.getItem('fw:labs') === '1';
  } catch (e) { return false; }
})();
// the "Testnet" badges and the testnet line belong to the test networks only
if (NET.name !== 'testnet') document.querySelectorAll('.gx-testnet').forEach(el => el.remove());
// the network in the balance line comes from the network itself: it read
// "rebel-2" on mainnet too (Pablo, first mainnet buy)
{ const c = document.getElementById('gx-chain'); if (c) c.textContent = NET.chain; }
const card = $('#xc-gram');
if (card && LABS) { card.hidden = false; paintCard(); }
// the card opens the swap; its two buttons open it on their tab
function openSwap(name){ if (name) tab(name); go('gram'); load(); }
if (card) card.addEventListener('click', e => {
  if (e.target.closest('.xch, .xg-tron')) return;   // the chain switcher and the Tron preview open nothing
  const b = e.target.closest('[data-tab]');
  openSwap(b ? b.dataset.tab : (e.target.closest('#xc-gram-deal-go') ? HOME_TAB : ''));
});

/* The chain switcher beside the card: GRAM on TON (live) or USDT on Tron
   (coming, a preview). It only flips what the card shows; the GRAM parts keep
   their own hidden flags, so a deal running on TON is still there on the way
   back. Always opens on TON. */
function paintTron(){
  const ico = $('#xc-tron-ico');
  if (ico && !ico.dataset.done) {
    ico.dataset.done = '1';
    ico.innerHTML = iconHTML({ sym: 'USDT' }) + iconHTML({ sym: 'LUNC' });
    paintIcons(ico);
  }
}
function setChain(c, focus){
  if (!card) return;
  card.dataset.chain = c;
  card.querySelectorAll('.xch-b').forEach(b => {
    const on = b.dataset.chain === c;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  if (c === 'tron') paintTron();
}
{
  const sw = $('#xc-chains');
  if (sw) {
    sw.addEventListener('click', e => {
      const b = e.target.closest('.xch-b');
      if (b && b.dataset.chain !== card.dataset.chain) setChain(b.dataset.chain);
    });
    // arrows move between the two, as in any tab list
    sw.addEventListener('keydown', e => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      setChain(card.dataset.chain === 'ton' ? 'tron' : 'ton', true);
    });
  }
}

/* The home card, as on the agreed design: with no deal running it shows the
   market (offers live, the best price, the deal size) and both directions;
   with one running it shows that deal, its step and its clock. The market is
   read at most every 2 minutes, and only while home is the screen shown
   (onHome: the card's screen has .on) in a visible tab. */
let HOME_AT = 0, HOME_TAB = '', WAITING_N = 0;
const hm = s => { const m = Math.max(0, Math.floor(s / 60)); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
function homeDeal(){
  const box = $('#xc-gram-deal');
  if (!box) return;
  const me = addrOf();
  let d = null;
  if (WAITING_N) d = { t: WAITING_N > 1 ? WAITING_N + ' buyers are waiting for your answer' : 'A buyer is waiting for your answer',
    s: 'Lock their LUNC within the answer window, or the take counts against your offer', step: 1, tab: 'sell', hot: true, go: 'Answer' };
  if (!d && me) {
    const buys = buysOf(me);
    // every stage the Buy tab lists as live (LIVE); a buy moving forward comes
    // before one whose seller did not answer, as it is the one to keep open for
    const RANK = { claiming: 0, announced: 1, sent: 2, paying: 3, unanswered: 4, refunding: 5 };
    const b = Object.keys(buys).map(k => buys[k]).filter(x => x && x.stage in RANK)
      .sort((x, y) => RANK[x.stage] - RANK[y.stage])[0];
    if (b) {
      const late = lockOver(b.timeout);
      // the stages refundBtn offers "Get my GRAM back" for once the TON lock ended
      const back = late && ['unanswered', 'announced', 'sent', 'refunding', 'claiming'].indexOf(b.stage) >= 0;
      d = { t: 'Buying ' + human(b.lunc, 6) + ' LUNC for ' + human(b.gram, 9) + ' GRAM', tab: 'buy',
        s: b.stage === 'claiming' ? 'The seller locked your LUNC \u00b7 finishing' + (b.terraTimeout ? ', ' + hm(b.terraTimeout - now()) + ' left' : '')
          : b.stage === 'announced' ? 'Waiting for the seller to lock your LUNC'
          : b.stage === 'unanswered' ? 'The seller did not answer' + (late ? ' \u00b7 your GRAM can come back now' : Number(b.timeout) > now() ? ' \u00b7 your GRAM can come back in ' + hm(Number(b.timeout) - now()) : '')
          : b.stage === 'refunding' ? 'Refund sent \u00b7 the GRAM comes back to your TON wallet shortly'
          : 'Your GRAM is going into the lock on TON',
        step: b.stage === 'claiming' ? 2 : 1,
        // a refund that can be taken now is something to do, not to wait for
        hot: back, go: back ? 'Get GRAM back' : '' };
      if (back && b.stage !== 'unanswered') d.s = 'The TON lock has ended \u00b7 your GRAM can come back now';
    }
  }
  if (!d) {
    const o = ownDeals([])[0];
    if (o) {
      const to = Number(mineFor(o.ton_lock).timeout) || 0;
      d = { t: 'Selling ' + human(o.lunc, 6) + ' LUNC for ' + human(o.gram, 9) + ' GRAM', tab: 'sell', step: 2,
        s: 'Waiting for the buyer to claim' + (to > now() ? ' \u00b7 your lock ends in ' + hm(to - now()) : '') };
    }
  }
  HOME_TAB = d ? d.tab : '';
  box.hidden = !d;
  homeMine(!d);
  $('#xc-gram-stats').hidden = !!d;
  $('#xc-gram-acts').hidden = !!d;
  card.classList.toggle('busy', !!d);
  card.classList.toggle('hot', !!(d && d.hot));
  if (!d) return;
  $('#xc-gram-deal-t').textContent = d.t;
  $('#xc-gram-deal-s').textContent = d.s;
  $('#xc-gram-deal-go').textContent = d.go || 'Open deal';
  $('#xc-gram-steps').querySelectorAll('i').forEach((el, i) => { el.className = i < d.step ? 'done' : i === d.step ? 'now' : ''; });
}
/* This wallet's own live offers: a line of their own, as on the Tron card. The
   market figures (offers live, best price) stay for other sellers' offers, the
   ones this wallet can buy. Shown only with no deal of this wallet running,
   and only for the wallet the book was read for. */
let MINE_GRAM = { addr: '', list: [] };
const mineNow = () => (MINE_GRAM.addr && MINE_GRAM.addr === addrOf() ? MINE_GRAM.list : []);
function homeMine(free){
  const box = $('#xc-gram-mine');
  if (!box) return;
  const list = mineNow();
  box.hidden = !(free && list.length);
  if (box.hidden) return;
  const left = list.reduce((a, o) => a + BigInt(o.remaining_lunc || o.total_lunc || 0), 0n);
  const best = list.reduce((a, o) => (a === null || BigInt(o.price) < BigInt(a.price) ? o : a), null);
  $('#xc-gram-mine-t').textContent = list.length > 1 ? 'Your ' + list.length + ' offers are live' : 'Your offer is live';
  $('#xc-gram-mine-s').textContent = human(left, 6) + ' LUNC at 1 GRAM = ' + Math.round(1e15 / Number(best.price)).toLocaleString('en-US') + ' LUNC \u00b7 waiting for a buyer';
}
function onHome(){ const st = card && card.closest('.step'); return !!(st && st.classList.contains('on')); }
// The last order book read, by Home or by the Sell screen, and a compact copy
// of it per network in localStorage for the next visit. It is classified for
// the wallet open now each time it is painted: that wallet's own offers to its
// line, the others to the market figures, so a wallet change repaints it at
// once and a failed read leaves it in place. An offer past its expiry is
// dropped whenever the book is painted, a kept copy included, and a read
// answered after a newer one was taken is dropped (#100 review).
const HOME_KEY = 'fw:gram:home:' + NET.name;
let BOOK_HOME = null, BOOK_ASKED = 0, BOOK_TAKEN = 0;
const askBook = () => ++BOOK_ASKED;
const compact = b => ({
  at: Number(b.at) || 0,
  offers: (Array.isArray(b.offers) ? b.offers : []).filter(o => o && typeof o === 'object' && o.live !== false).slice(0, 200)
    .map(o => ({ maker: String(o.maker || ''), price: String(o.price || '0'), remaining_lunc: String(o.remaining_lunc || o.total_lunc || '0'), expires: Number(o.expires) || 0 })),
  policy: { min_deal: String((b.policy && b.policy.min_deal) || ''), max_deal: String((b.policy && b.policy.max_deal) || ''),
    answer_window_sec: Number(b.policy && b.policy.answer_window_sec) || 0 }
});
// a book read: taken unless a newer read was taken already
function takeBook(seq, book){
  if (seq < BOOK_TAKEN || !book) return false;
  BOOK_TAKEN = seq;
  BOOK_HOME = compact(Object.assign({}, book, { at: now() }));
  try { localStorage.setItem(HOME_KEY, JSON.stringify(BOOK_HOME)); } catch (e) {}
  if (card && !card.hidden) paintBook();
  return true;
}
function keptBook(){
  try {
    const m = JSON.parse(localStorage.getItem(HOME_KEY) || 'null');
    // a day old at most, and text only (it is painted with textContent)
    // the copy main kept before #100 ({at, n, price, ...}) has no offers
    // array: it counts as no copy, so the card shows dashes, not "No offers yet"
    if (!m || typeof m !== 'object' || !Array.isArray(m.offers) || !(now() - Number(m.at) < 86400)) return null;
    return compact(m);
  } catch (e) { return null; }
}
function paintMarket(m){
  const live = $('#xc-gram-live');
  if (!m) {
    // nothing read yet: no figures rather than stale ones
    live.hidden = true;
    ['#xc-gram-price', '#xc-gram-size', '#xc-gram-time'].forEach(id => { $(id).textContent = '—'; });
    return;
  }
  live.textContent = m.n ? m.n + (m.n > 1 ? ' offers live' : ' offer live') : (mineNow().length ? 'No other offers' : 'No offers yet');
  live.classList.toggle('none', !m.n);
  live.hidden = false;
  $('#xc-gram-price').textContent = m.price || '—';
  $('#xc-gram-size').textContent = m.size || '—';
  $('#xc-gram-time').textContent = m.time || '—';
}
// the last book (or the kept one), for the wallet open now, without the
// offers that have expired since
function marketNow(){
  const me = addrOf();
  const book = BOOK_HOME || keptBook();
  MINE_GRAM = { addr: me, list: [] };
  if (!book) return null;
  const t = now();
  const all = book.offers.filter(o => Number(o.expires) > t), offers = all.filter(o => o.maker !== me);
  MINE_GRAM = { addr: me, list: all.filter(o => o.maker === me) };
  const best = offers.reduce((a, o) => (a === null || BigInt(o.price) < BigInt(a.price) ? o : a), null);
  const p = book.policy || {}, aw = Number(p.answer_window_sec);
  return {
    n: offers.length,
    price: best ? '1 GRAM = ' + Math.round(1e15 / Number(best.price)).toLocaleString('en-US') + ' LUNC' : '',
    size: p.min_deal && p.max_deal ? human(p.min_deal, 9) + ' – ' + human(p.max_deal, 9) + ' GRAM' : '',
    time: aw > 0 ? 'up to ' + Math.round(aw / 60) + ' min' : ''
  };
}
// paint the market and my own line for the wallet open now
function paintBook(){
  let m = null;
  try { m = marketNow(); } catch (e) { MINE_GRAM = { addr: addrOf(), list: [] }; }
  paintMarket(m);
  homeMine($('#xc-gram-deal').hidden);
}
async function homeMarket(force){
  if (!card || card.hidden || document.hidden || !onHome()) return;
  // the book on screen is painted again on every refresh (every 30 s), read or
  // not, so an offer past its expiry leaves both my line and the market
  // figures while the app stays open, a failed read included (#100 review 3)
  paintBook();
  if (!force && now() - HOME_AT < 120) return;
  HOME_AT = now();
  const seq = askBook();
  let book;
  try { book = await api('/offers'); } catch (e) { HOME_AT = 0; paintBook(); return; }
  takeBook(seq, book);
}
function homeCard(force){ if (!card || card.hidden) return; homeDeal(); homeMarket(force); }
setInterval(() => homeCard(false), 30000);
document.addEventListener('frontier:tx', () => setTimeout(() => homeCard(true), 4000));
document.addEventListener('visibilitychange', () => { if (!document.hidden) homeCard(false); });
// Work a screen starts when it comes on waits for the move onto it to finish
// (0.24 s on a desktop, 0.42 s on a phone): run in the same frame as the
// switch, a repaint of a long list held the first frame of the move back.
const later = fn => setTimeout(fn, document.documentElement.classList.contains('dk') ? 280 : 460);
// coming back to home reads the market if the last read is over 2 minutes old
document.addEventListener('click', e => {
  if (e.target.closest('[data-go="home"], #tabs .tab[data-tab="home"]')) later(() => homeCard(false));
});
// home shown (after unlock, a tab, a back button, a wallet switch): the
// market is read then, not 30 s later on the next tick
{
  const st = card && card.closest('.step');
  // the deal part is local and drawn at once; only the market read waits for the move
  if (st && window.MutationObserver) new MutationObserver(() => { if (onHome() && card && !card.hidden) { homeDeal(); later(() => homeCard(false)); } })
    .observe(st, { attributes: true, attributeFilter: ['class'] });
}
// another wallet: the old one's deal state goes at once, and the card (and
// its Open button's tab) is drawn for the new one before any delay (#77 review)
// The same wallet again (unlocked after a lock) keeps all of it: its count,
// its Answer button. Coming back to a wallet after another one asks its
// waiting buyers again at once; its New buyer alerts waited in the
// notification queue meanwhile and come up then, once each (#77 review).
let CARD_FOR = '';
document.addEventListener('frontier:wallet', e => {
  const a = (e && e.detail && e.detail.addr) || addrOf();
  if (a !== CARD_FOR) {
    WAITING_N = 0; HOME_TAB = '';
    // the old wallet's waiting-buyer count leaves the card with it
    const n = $('#xc-gram-n');
    if (n) { n.textContent = '0'; n.hidden = true; }
  }
  // this wallet's last confirmed buyers, at once: the badge, Answer and its
  // queued notification come back together, whatever its first read says
  if (a !== CARD_FOR && a) badge(waitingIn(knownTakes(a)).length);
  // The old wallet's buyers leave the Sell tab at once, open or not, so it
  // never shows them again before the new wallet's read answers: what the new
  // wallet last confirmed is drawn instead (nothing, if nothing). With the
  // GRAM screen open, the new wallet reads its own right away (#77 review).
  if (a !== CARD_FOR && a) {
    drawKnown(a);
    if ($('#st-gram').classList.contains('on')) load();
  }
  CARD_FOR = a;
  // the same book, painted again for this wallet at once (#100 review)
  if (card && !card.hidden) { homeDeal(); paintBook(); }
  setTimeout(watchTakes, 0);
});
if (card && !card.hidden) paintBook();
setTimeout(() => homeCard(true), 1500);

/* ---------------- loading ---------------- */
function say(id, text, bad){
  const el = $(id);
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('bad', !!bad);
}

// The Sell rows from what this wallet last confirmed, by the Sell screen's
// read or the background poll, whichever was newer: shown the moment Sell
// opens, before its own read answers, so a buyer the poll already removed
// is never shown again meanwhile (#77 review)
const TAKES_STATS = new Map();
function drawKnown(me){
  TAKES = me ? knownTakes(me) : [];
  drawTakes(TAKES, (me && TAKES_STATS.get(me)) || {});
}
async function load(){
  const me = addrOf();
  drawKnown(me);
  if (LOADING && LOAD_FOR === me) return;
  LOADING = true; LOAD_FOR = me;
  const gen = ++LOAD_GEN;
  // still the newest read, for the wallet still open
  const live = () => gen === LOAD_GEN && addrOf() === me;
  $('#gx-me').textContent = me ? me.slice(0, 12) + '\u2026' + me.slice(-6) : '';
  const t = $('#gx-ton');
  if (t && !t.value) { try { t.value = localStorage.getItem(tonKey()) || ''; } catch (e) {} }
  showTon();
  say('#gx-status', 'Loading');
  loadMarket();
  // the Sell screen's takes read counts in the same order as the poll's
  const ask = ++TAKES_ASK;
  // and its book read in the same order as Home's: Home follows it at once
  // (a publish or a cancel shows there without waiting for Home's own read)
  const bookAsk = askBook();
  if (LOADED_FOR !== me) COMMIT = null;
  try {
    const takesRead = me ? api('/takes?maker=' + encodeURIComponent(me)) : Promise.resolve({ takes: [], stats: {} });
    const [book, takes, room] = await Promise.all([
      // the rules at once: the takes or the balance may come much later (#146 review 6)
      api('/offers').then(b => { takeBook(bookAsk, b); setPolicy(b.policy, bookAsk); return b; }),
      takesRead,
      // taken as soon as it is there: the list of offers may fail or come much later
      me ? readRoom(me, api, () => balanceOf(me, 2)).then(r => { if (live()) setRoom(r); return r; }) : Promise.resolve(null)
    ]);
    // another wallet is open now, or a newer read started: what this one
    // learned about its own wallet's buyers is kept for that wallet, and
    // nothing of it is drawn on the screen of the wallet open now
    if (!live()) { if (me) takeTakes(me, ask, takes); return; }
    if (!room) { BAL = 0n; COMMIT = null; }
    const mine = (book.offers || []).filter(o => o.maker === me);
    LOADED_FOR = me;
    drawOffers(mine);
    BOOK = (book.offers || []).filter(o => o.maker !== me);
    drawBook();
    drawBuys();
    // the same confirmed state as the poll: a partial page keeps a confirmed
    // buyer, and a complete empty list here is not undone by a later partial
    // poll. Home and the notifications follow it (#77 review)
    const list = me && addrOf() === me ? takeTakes(me, ask, takes) : null;
    if (list) { if (takes.stats) TAKES_STATS.set(me, takes.stats); showWaiting(me, list).forEach(t => alertTake(t, me)); }
    TAKES = me ? knownTakes(me) : [];
    drawTakes(TAKES, (takes && takes.stats) || {});
    dutyPaint();
    tgStatus();
    say('#gx-status', '');
    preview();
  } catch (e) {
    report_('gram', e);
    if (live()) LOADED_FOR = '';                                // the next tick loads the screen again
    if (live()) say('#gx-status', 'Could not load: ' + (e && e.message || e), true);
  } finally {
    if (gen === LOAD_GEN) LOADING = false;
  }
}
$('#gx-refresh').addEventListener('click', load);

/* The offers are read again every half minute while the screen is open and in
   view. They were read once, on entering it: an offer published since was not
   there, and a sold one stayed with its Buy button. A failed read leaves the
   last ones, without those past their end. What can still be offered moves only
   when both of its figures were read (commit.js); a screen whose first load
   failed is loaded again (#146 review). */
async function bookTick(){
  const st = $('#st-gram'), me = addrOf();
  if (!me || !LABS || LOADING || document.hidden || !st || !st.classList.contains('on')) return;
  if (LOADED_FOR !== me) return load();
  const gen = LOAD_GEN, bookAsk = askBook();
  const still = () => gen === LOAD_GEN && !LOADING && addrOf() === me;
  // the rules at once, not after the balance (#146 review 6): they are nobody's own
  const rules = b => { if (b && Array.isArray(b.offers) && b.policy) { setPolicy(b.policy, bookAsk); if (still()) summary(); } return b; };
  const [book] = await Promise.all([api('/offers').then(rules).catch(() => null), readRoom(me, api, () => balanceOf(me, 1)).then(r => { if (still() && r.lunc !== null) setRoom(r); }).catch(() => {})]);
  if (!still()) return;
  if (book && Array.isArray(book.offers) && takeBook(bookAsk, book)) {
    MY_OFFERS = book.offers.filter(o => o.maker === me);
    BOOK = book.offers.filter(o => o.maker !== me);
  }
  const on = o => !(Number(o.expires) <= now());
  BOOK = BOOK.filter(on);
  drawOffers(MY_OFFERS.filter(on));
  drawBook();
  preview();
}
setInterval(bookTick, 30000);
// The balance and what it already backs, always from the same reads: one with an
// older other would offer LUNC that are taken. COMMIT null: not known, so no Max
// and no Publish.
let COMMIT = null, LOADED_FOR = '', ROOM_N = 0;
const balanceOf = (me, tries) => getJSON(NET.lcd + '/cosmos/bank/v1beta1/balances/' + me + '/by_denom?denom=uluna', 10000, tries);
function setRoom(r){
  if (r.n < ROOM_N) return;
  ROOM_N = r.n;
  BAL = r.balance; COMMIT = r.lunc === null ? null : { me: r.me, lunc: r.lunc };
  $('#gx-bal').textContent = human(BAL, 6) + ' LUNC';
}
// a list painted again only when it says something else, with the button that
// had the focus keeping it
function repaint(box, html){
  if (box._said === html && box.innerHTML) return;
  const f = document.activeElement, id = f && f.dataset && f.dataset.id && box.contains(f) ? f.dataset.id : null;
  box.innerHTML = html; box._said = html;
  const again = id && [...box.querySelectorAll('button[data-id]')].find(b => b.dataset.id === id);
  if (again) again.focus({ preventScroll: true });
}

let MY_OFFERS = [];
function drawOffers(list){
  MY_OFFERS = list;
  const box = $('#gx-offers');
  if (!list.length) { repaint(box, '<div class="gx-none">No live offers.</div>'); return; }
  repaint(box, list.map(o =>
    '<div class="gx-item">' +
      '<div class="gx-l"><b class="sx-price" data-no-i18n>' + Math.round(1e15 / Number(o.price)).toLocaleString('en-US') + '</b><em>LUNC per 1 GRAM</em>' +
        '<i class="sx-bar"><i style="width:' + (Number(o.total_lunc) > 0 ? Math.max(0, Math.min(100, Math.round(Number(o.remaining_lunc) / Number(o.total_lunc) * 100))) : 0) + '%"></i></i>' +
        '<span>' + human(o.remaining_lunc, 6) + ' of ' + human(o.total_lunc, 6) + ' LUNC left \u00b7 ' +
        human(o.min_lunc, 6) + ' to ' + human(o.max_lunc, 6) + ' per take \u00b7 ends in ' + left(o.expires - now()) + '</span></div>' +
      '<button class="dust gx-cancel" type="button" data-id="' + esc(o.id) + '">cancel</button>' +
    '</div>').join(''));
}

/* ---------------- active deals ----------------
   Only what is still in progress: a buyer waiting for my answer, or my
   LUNC locked and the buyer yet to claim it. A finished deal (claimed or
   refunded on Terra, read from the chain) leaves the list for good, with a
   short note when it finishes while the screen is open; a take nobody
   answered in time leaves too. My record stays as one line. */
const finalKey = () => gk('final');
function finals(){ try { return JSON.parse(localStorage.getItem(finalKey()) || '{}'); } catch (e) { return {}; } }
function setFinal(ton, v){ const f = finals(); f[ton] = v; try { localStorage.setItem(finalKey(), JSON.stringify(f)); } catch (e) {} }
const OPEN_SEEN = new Set();          // locked deals seen still open in this session

// The network fee of a GRAM transaction on Terra, estimated before the consent
// and shown in it; signing then refuses one more than 1.25x higher, like every
// other signing in the wallet (audit round 4, D1). The estimate needs the
// open wallet's key for the simulation, as the swap screen's does.
async function feeFor(steps){
  if (!S.MNEMONIC) throw new Error('open the wallet with your PIN first, then try again');
  const est = await dryRunSwap(addrOf(), steps, S.MNEMONIC, NET);
  return est.gasFee;
}
const feeLine = fee => ['Network fee', 'about ' + human(BigInt(Math.ceil(fee)), 6) + ' LUNC'];

/* Who paid the Terra gas of a buy's claim, and how much (audit C015): read
   from the claim's own transaction, never assumed. The relayer's claim is paid
   by the relayer (its tip came from the buyer's GRAM lock); the buyer's own
   claim is paid by the buyer, the amount from its receipt in uluna. Until
   the receipt is read the cost is shown as pending, not as zero. */
function receiptOf(t){
  const tx = (t && t.tx) || {}, fee = (tx.auth_info || {}).fee || {};
  const msg = ((tx.body || {}).messages || [])[0] || {};
  const lunc = (fee.amount || []).find(c => c && c.denom === 'uluna');
  return { tx: String(t.txhash || ''), signer: String(msg.sender || ''), payer: String(fee.payer || msg.sender || ''), fee: lunc ? String(lunc.amount) : '0' };
}
async function claimReceipt(b){
  const q = "wasm._contract_address='" + NET.htlc + "' AND wasm.action='claim' AND wasm.id='" + Number(b.terraLockId) + "'";
  const d = await getJSON(NET.lcd + '/cosmos/tx/v1beta1/txs?query=' + encodeURIComponent(q) + '&pagination.limit=5', 8000, 1);
  const t = ((d && d.tx_responses) || []).find(x => x && !Number(x.code));
  return t ? receiptOf(t) : null;
}
// what the card says of it
function gasLine(b){
  if (b.claimRoute === 'self' && b.claimFee != null) return 'You paid ' + human(BigInt(b.claimFee), 6) + ' LUNC of Terra gas for your own claim' + (b.claimFeeCeiling ? ' (the ceiling shown was ' + human(BigInt(b.claimFeeCeiling), 6) + ' LUNC)' : '') + '.';
  if (b.claimRoute === 'self') return 'Terra gas for your own claim: pending until its receipt is read' + (b.claimFeeCeiling ? ', at most ' + human(BigInt(b.claimFeeCeiling), 6) + ' LUNC' : '') + '.';
  if (b.claimRoute === 'relay' && b.claimPayer) return 'The relayer paid the Terra gas for the claim (' + b.claimPayer.slice(0, 10) + '\u2026' + b.claimPayer.slice(-6) + '); its tip came from your GRAM lock.';
  return 'Terra gas for the claim: pending, Frontier is reading who paid it.';
}
// saved with the buy once read
function receiptFields(rc, me){
  return { claimRoute: rc.signer === me ? 'self' : 'relay', claimPayer: rc.payer, claimFee: rc.fee, claimTx: rc.tx };
}
// a finished buy whose receipt is not read yet, an older one included: tried
// every 5 minutes, up to two hours of tries, then the card stays "pending"
const RECEIPT_EVERY = 300, RECEIPT_TRIES = 24;
function needsReceipt(b){
  return !!b.terraLockId && (b.claimRoute == null || (b.claimRoute === 'self' && b.claimFee == null)) && (b.receiptTries || 0) < RECEIPT_TRIES;
}
async function readReceipt(me, id, b){
  if (!needsReceipt(b) || (b.receiptAt && now() - b.receiptAt < RECEIPT_EVERY)) return;
  let rc = null;
  try { rc = await claimReceipt(b); } catch (e) {}
  const v = rc ? receiptFields(rc, me) : { receiptAt: now(), receiptTries: (b.receiptTries || 0) + 1 };
  saveBuyOf(me, id, v); Object.assign(b, v);
}

async function terraLockRead(id){
  const q = btoa(JSON.stringify({ lock: { id: Number(id) } }));
  const d = await getJSON(NET.lcd + '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q, 8000, 1);
  return d.data || null;
}

/* ---------------- the seller's GRAM (audit round 3, A) ----------------
   The buyer's claim of the LUNC makes the secret public on Terra. From then
   on anyone can release the GRAM to the seller with a free external message,
   but someone has to, before the TON lock's timeout (at least ~24 h later).
   The relayer does it for every swap it knows about; so that it knows, the
   wallet registers each answered deal with it (/watch). If the relayer is
   down, or the buyer claimed the LUNC without it, the seller's own wallet
   sends the claim: by itself whenever the wallet is open, and with a button.
   A claim can only pay the lock's own recipient, so sending it twice, or
   together with the relayer, is harmless: the second one is refused for
   free. */
const RELEASE = {};                    // ton_lock -> { secret, sentAt, error }
async function relayerWatch(tonLock, terraLockId){
  const url = relayerUrl();
  if (!url) return false;
  try {
    const r = await fetch(url + '/watch', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terraLockId: Number(terraLockId), tonLock: tonLock }) });
    return r.ok;
  } catch (e) { return false; }
}
const WATCH_TRIED = {};                // ton_lock -> last attempt, so a down relayer is not asked every 15 s
async function watchDeal(t, terraLockId){
  if (now() - (WATCH_TRIED[t.ton_lock] || 0) < 300) return;
  WATCH_TRIED[t.ton_lock] = now();
  if (await relayerWatch(t.ton_lock, terraLockId)) remember(t.ton_lock, { watched: true });
}
async function sendGramClaim(t, secret){
  const r = await fetch(NET.tonApi + '/sendBoc', { method: 'POST', headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(15000),                       // never hold the claim loop (audit D12)
    body: JSON.stringify({ boc: claimMessage(tonRaw(t.ton_lock), String(secret)) }) });
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!j.ok) throw new Error('TON refused the claim: ' + (j.error || r.status));
}

// A refund leaves the swap contract like a claim does, so the network takes
// the burn tax again on the way back (audit E1): the seller gets back about
// what the buyer would have received, not what was locked.
const backNote = () => 'less the ' + (POLICY ? Number(POLICY.tax_bps) / 100 : 1.5) + '% burn tax the network takes on the way out';

function windowLeftOf(t){ return t.created + (POLICY ? POLICY.answer_window_sec : 900) - now(); }

function stepper(done){
  const names = ['Buyer locked GRAM', 'You lock LUNC', 'Buyer claims', 'GRAM to you'];
  return '<div class="gx-steps">' + names.map((n, k) =>
    '<span class="' + (k < done ? 'ok' : k === done ? 'now' : '') + '">' + n + '</span>').join('') + '</div>';
}

// The deals this device locked LUNC for, with its own Terra lock id, whatever
// the Worker says or lists (audit round 5, D1/D4): a lock claimed on Terra
// means the secret is public, and the GRAM must be claimed with it even when
// the Worker refused the answer, no longer lists the take or cannot be read.
function ownDeals(takes){
  const fin = finals(), mine = mineAll(), by = {};
  (takes || []).forEach(t => { by[t.ton_lock] = t; });
  const out = [];
  for (const [ton, m] of Object.entries(mine)) {
    if (!m.id || fin[ton]) continue;
    out.push(Object.assign({ ton_lock: ton, lunc: m.lunc || '0', gram: m.gram || '0' }, by[ton] || {}, { terra_lock_id: m.id, own: true }));
  }
  for (const t of takes || []) {
    if (t.status === 'locked' && t.terra_lock_id && !fin[t.ton_lock] && !(mine[t.ton_lock] && mine[t.ton_lock].id)) out.push(t);
  }
  return out;
}
// A lock sent for a take whose id never came back: its tx is looked up on
// every sweep, so the lock joins the deals this device follows (review of D).
async function resolveIds(){
  for (const [ton, m] of Object.entries(mineAll())) {
    if (m.id || !m.tx) continue;
    try {
      const r = await fetch(NET.lcd + '/cosmos/tx/v1beta1/txs/' + m.tx, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const res = (await r.json()).tx_response;
      if (res && Number(res.code) === 0 && lockIdOf(res)) remember(ton, { id: lockIdOf(res) });
    } catch (e) {}
  }
}
const REFUND_DUE = {};                 // ton_lock -> own Terra lock id, open past its timeout
const LOST_SEEN = {};                  // ton_lock -> reads of a TON lock open past its timeout

let DRAWN = [];
function drawTakes(list, stats){
  DRAWN = list;
  const fin = finals();
  const box = $('#gx-takes');
  const rec = $('#gx-record');
  if (rec && stats.answered !== null) rec.textContent = (stats.answered || stats.unanswered)
    ? 'Record: ' + (stats.answered || 0) + ' answered \u00b7 ' + (stats.unanswered || 0) + ' missed' : '';
  const active = list.filter(t => !fin[t.ton_lock] && (
    (t.status === 'pending' && windowLeftOf(t) > 0) ||
    t.status === 'locked' ||
    (t.status === 'unanswered' && mineFor(t.ton_lock).id) ||
    (t.status === 'pending' && mineFor(t.ton_lock).id) ||
    // a lock of mine on its way (tx known, id not yet): stays in view
    (mineFor(t.ton_lock).tx && !mineFor(t.ton_lock).id)))
    // and this device's own locks the Worker does not list (audit D1)
    .concat(ownDeals(list).filter(o => !list.some(t => t.ton_lock === o.ton_lock)));
  if (!active.length) {
    box.innerHTML = '<div class="gx-none">No active deals. When a buyer takes your offer it shows up here, with a chime.</div>';
    return;
  }
  box.innerHTML = active.map(function (t) {
    const mine = mineFor(t.ton_lock);
    const head = '<b>' + human(t.lunc, 6) + ' LUNC</b> for ' + human(t.gram, 9) + ' GRAM';
    const pair = '<span class="xc-ico gx-deal-ico">' + iconHTML({ sym: 'GRAM' }) + iconHTML({ sym: 'LUNC' }) + '</span>';
    // a lock of mine open past its timeout, answered or not: it can come back (audit D2)
    const dueId = REFUND_DUE[t.ton_lock] || (mine.id && !t.terra_lock_id && mine.timeout && lockOver(mine.timeout) ? mine.id : null);
    if (dueId) {
      return '<div class="gx-item gx-deal" data-ton="' + esc(t.ton_lock) + '">' + pair +
        '<div class="gx-l">' + head + '<span>Your LUNC lock #' + dueId + ' was not claimed in time: it can come back to you now, ' + backNote() + '</span></div>' +
        '<button class="btn solid gx-answer gx-terra-refund" type="button" data-id="' + dueId + '" data-ton="' + esc(t.ton_lock) + '">Refund</button>' +
      '</div>';
    }
    if (!t.own && (t.status === 'pending' || !t.terra_lock_id)) {
      return '<div class="gx-item gx-deal" data-ton="' + esc(t.ton_lock) + '">' + pair +
        '<div class="gx-l">' + head + '<span>' + (mine.id ? 'LUNC locked, the answer still has to be reported'
          : 'Waiting for your answer \u00b7 ' + left(windowLeftOf(t)) + ' left') + '</span>' + stepper(1) + '</div>' +
        '<button class="btn solid gx-answer" type="button" data-ton="' + esc(t.ton_lock) + '">' + (mine.id ? 'Report' : 'Answer') + '</button>' +
      '</div>';
    }
    const rel = RELEASE[t.ton_lock];
    if (rel) {
      return '<div class="gx-item gx-deal" data-ton="' + esc(t.ton_lock) + '">' + pair +
        '<div class="gx-l">' + head + '<span>' + (rel.error
          ? 'The buyer claimed the LUNC; releasing your GRAM did not go through yet (' + esc(rel.error) + ')'
          : 'The buyer claimed the LUNC \u00b7 releasing your GRAM to your TON address') + '</span>' + stepper(3) + '</div>' +
        '<button class="btn solid gx-answer gx-release" type="button" data-ton="' + esc(t.ton_lock) + '">Release GRAM</button>' +
      '</div>';
    }
    return '<div class="gx-item gx-deal" data-ton="' + esc(t.ton_lock) + '">' + pair +
      '<div class="gx-l">' + head + '<span>Your LUNC is locked \u00b7 waiting for the buyer to claim</span>' + stepper(2) + '</div>' +
      '<span class="gx-tag pending">live</span>' +
    '</div>';
  }).join('');
  paintIcons(box);
  resolveIds().then(() => checkFinished(ownDeals(list)));
}

// Answered deals, read from both chains. The Terra side tells whether the
// buyer took the LUNC; the deal is over only when the TON side is: the GRAM
// paid to me (claimed), or nothing more to do (refunded on Terra).
let CHECKING = false;
async function checkFinished(list){
  if (CHECKING || !list.length) return;
  CHECKING = true;
  let changed = false;
  try {
    for (const t of list) {
      if (!mineFor(t.ton_lock).watched) await watchDeal(t, t.terra_lock_id);
      let tl;
      try { tl = await terraLockRead(t.terra_lock_id); } catch (e) { continue; }
      const st = tl && tl.status;
      if (st === 'open') {
        OPEN_SEEN.add(t.ton_lock);
        // past its timeout and still open: the LUNC can come back (audit D2)
        if (tl.timeout && lockOver(tl.timeout) && REFUND_DUE[t.ton_lock] !== t.terra_lock_id) { REFUND_DUE[t.ton_lock] = t.terra_lock_id; changed = true; }
        continue;
      }
      if (REFUND_DUE[t.ton_lock]) { delete REFUND_DUE[t.ton_lock]; changed = true; }
      if (st === 'refunded') {
        setFinal(t.ton_lock, 'refunded');
        changed = true;
        if (OPEN_SEEN.has(t.ton_lock)) notify({ key: 'gram:back:' + t.ton_lock, kind: 'info', icon: 'LUNC', label: 'Deal ended \u00b7 GRAM',
          title: 'Your LUNC came back',
          text: 'The buyer did not claim in time, so the LUNC locked for them is back on your address: about ' + human(t.lunc, 6) + ' LUNC, ' + backNote() + '.' });
        continue;
      }
      if (st !== 'claimed') continue;
      // the LUNC is the buyer's: now the GRAM must reach me
      let n;
      try { n = await readLock(NET.tonApi, t.ton_lock, NET.tonCodeHash); } catch (e) { continue; }
      const was = RELEASE[t.ton_lock];
      if (n.status === 'claimed') {
        setFinal(t.ton_lock, 'claimed');
        delete RELEASE[t.ton_lock];
        changed = true;
        if (OPEN_SEEN.has(t.ton_lock) || was) notify({ key: 'gram:done:' + t.ton_lock, kind: 'success', icon: 'GRAM', label: 'Deal done \u00b7 GRAM',
          title: 'Sold ' + human(t.lunc, 6) + ' LUNC',
          text: 'The buyer claimed the LUNC and ' + human(t.gram, 9) + ' GRAM was paid to your TON address.' });
        document.dispatchEvent(new CustomEvent('frontier:tx', { detail: {} }));
      } else if (n.status === 'open' && (n.chainTime || now()) < n.timeout) {
        const rel = RELEASE[t.ton_lock] = Object.assign({ sentAt: 0 }, was, { secret: tl.secret || (was && was.secret) });
        if (!was) changed = true;
        if (rel.secret && now() - rel.sentAt > 90) {
          try { await sendGramClaim(t, rel.secret); rel.sentAt = now(); if (rel.error) { rel.error = ''; changed = true; } }
          catch (e) { if (rel.error !== e.message) { rel.error = e.message; changed = true; } }
        }
      } else if (n.status === 'refunded' || (n.status === 'open' && n.chainTime && n.chainTime >= n.timeout &&
          (LOST_SEEN[t.ton_lock] = (LOST_SEEN[t.ton_lock] || 0) + 1) >= 2)) {
        // refunded to the buyer, or open past its timeout on two reads: the GRAM
        // was not claimed in time. Any other answer (uninitialized, foreign
        // code, a node that lies once) is read again, never final (audit D5).
        setFinal(t.ton_lock, 'lost');
        delete RELEASE[t.ton_lock];
        changed = true;
        notify({ key: 'gram:lost:' + t.ton_lock, kind: 'warn', icon: 'GRAM', label: 'Deal \u00b7 GRAM',
          title: 'The GRAM was not released in time',
          text: 'The buyer claimed ' + human(t.lunc, 6) + ' LUNC, but the TON lock ' + (n.status === 'refunded' ? 'was refunded' : 'expired') +
            ' before the GRAM was claimed for you. Contact the Delfos team with this deal.' });
      }
    }
  } finally { CHECKING = false; }
  if (changed) drawTakes(DRAWN, { answered: null });
}

/* ---------------- the form ----------------
   Two numbers, the way people think about a sale: "I sell X LUNC for Y
   GRAM". The per-million price the Worker stores is derived from them. A
   market hint (CoinGecko, as the rest of the wallet) fills Y at market or a
   little above. Everything else has a sensible default under More options. */
let MARKET = null;           // GRAM per 1 LUNC, a JS number, or null
let USD = { lunc: null, gram: null };
let MARKET_AT = null;        // when the prices were read
let MODE = 0;                // % above market the GRAM field follows, or null once typed by hand
let HOURS = 24;

async function loadMarket(){
  const r = await swapRates();
  USD = { lunc: r && r.lunc, gram: r && r.gram };
  MARKET = USD.lunc && USD.gram ? USD.lunc / USD.gram : null;
  MARKET_AT = r ? new Date(r.at) : null;
  rates();
  follow();
}

// The market in the words people use: how many LUNC one GRAM buys, and
// what each is worth in dollars. Small prices keep their significant digits.
const usdP = n => '$' + (n >= 1 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 })
  : n.toPrecision(3).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''));
const lunc0 = n => Math.round(n).toLocaleString('en-US');
function rates(){
  const box = $('#gx-rates');
  if (!MARKET) { box.innerHTML = '<span>The market price is not available right now. It is asked for again every minute.</span>'; return; }
  box.innerHTML =
    '<b>1 GRAM \u2248 ' + lunc0(1 / MARKET) + ' LUNC</b>' +
    '<span>GRAM ' + usdP(USD.gram) + ' \u00b7 LUNC ' + usdP(USD.lunc) + ' \u00b7 ' +
    MARKET_AT.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</span>';
}
// fresh prices once a minute while the screen is open
setInterval(function () {
  const st = $('#st-gram');
  if (st && st.classList.contains('on') && !document.hidden) loadMarket();
}, 60000);

// the fields are read by the one amount parser, in the interface language
// (#85); a refusal other than "empty" is kept and said by readForm
const val = id => $('#gx-' + id).value.trim();
const PARSE_ERR = {};
const rawOf = (id, dec) => {
  try { delete PARSE_ERR[id]; return BigInt(toRaw(val(id), dec)); }
  catch (e) { if (e.code && e.code !== 'empty') PARSE_ERR[id] = e.message; return 0n; }
};
const numOf = (id, d) => Number(rawOf(id, d)) / Math.pow(10, d);
const usdTxt = (n, price) => price ? ' \u2248 $' + (n * price).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '';
// a decimal for an input field: no exponent, at most `d` decimals, trailing zeros off
// written with the interface language's decimal separator, so it reads back
const dec = (n, d) => formatRaw(rawFromNumber(n, d), d, currentLang(), { group: false });

// what can still be offered: the balance after the burn tax, less my other live offers
// LUNC kept out of Max for the gas of answering takes (review of #15):
// a maker who offers everything could not pay for the answer and would get a strike
const GAS_RESERVE = 100000000n;     // 100 LUNC: an answer costs ~8.5 LUNC of gas (review of D10)
// taxBps: a higher burn tax than the one in use, as the last read before a signature had it
function available(taxBps = 0){
  // no swap rules, no burn tax: without it the figure would be too high (#146 review 4)
  if (BAL === null || !POLICY || !COMMIT || COMMIT.me !== addrOf()) return null;
  const tax = BigInt(Math.max(POLICY.tax_bps, taxBps));
  // less its live offers and takes waiting for an answer, on both pairs (commit.js)
  const a = (BAL - GAS_RESERVE) * (10000n - tax) / 10000n - COMMIT.lunc;
  return a > 0n ? a : 0n;
}

// the GRAM field follows the market while a market button is on
let AUTO = false;            // the amount asked was worked out from the market price
function follow(){
  if (MARKET && !rateOk(MARKET_AT)) { MARKET = null; rates(); }
  const sell = numOf('sell', 6) || 0;
  $('#gx-mkt').textContent = MARKET && sell
    ? 'Market \u2248 ' + dec(sell * MARKET, 4) + ' GRAM' : (MARKET ? 'Market price loaded' : 'No market price right now');
  document.querySelectorAll('.gx-chip[data-pct]').forEach(b => {
    b.disabled = !MARKET;
    b.classList.toggle('on', MODE !== null && Number(b.dataset.pct) === MODE);
  });
  if (MODE !== null && MARKET && sell) { $('#gx-get').value = dec(sell * MARKET * (1 + MODE / 100), 6); AUTO = true; }
  // no price any more: an amount worked out from the last one says nothing
  // about the LUNC in the form now. One typed by hand stays (#137 review)
  else if (MODE !== null && !MARKET && AUTO) { $('#gx-get').value = ''; AUTO = false; }
  summary();
}

function readForm(){
  const out = { errs: [] };
  out.ton = TON_ADDR();
  if (!out.ton) out.errs.push('Add the TON address that receives the GRAM.');
  else if (!tonOk(out.ton)) out.errs.push('That TON address does not look right.');
  out.total = rawOf('sell', 6);
  out.gram = rawOf('get', 9);
  if (PARSE_ERR.sell) out.errs.push(PARSE_ERR.sell);
  else if (!(out.total > 0n)) out.errs.push('Enter how much LUNC you sell.');
  if (PARSE_ERR.get) out.errs.push(PARSE_ERR.get);
  else if (!(out.gram > 0n)) out.errs.push('Enter how much GRAM you want for it.');
  // nanoGRAM per 1M LUNC, rounded up: selling everything brings at least what was asked
  out.price = out.total > 0n ? ceilDiv(out.gram * 1000000000000n, out.total) : 0n;
  const minTxt = val('min');
  out.min = minTxt ? rawOf('min', 6) : out.total / 20n;
  if (minTxt && PARSE_ERR.min) out.errs.push(PARSE_ERR.min);
  if (out.min < 1000000n) out.min = out.total < 1000000n ? out.total : 1000000n;   // at least 1 LUNC
  out.max = out.total;
  // GRAM per deal (audit round 3, E): the default smallest part is raised to
  // the minimum deal, and one take never asks more than the maximum deal
  const lim = dealLimits();
  if (out.price > 0n && (lim.min || lim.max)) {
    const luncAt = g => g * 1000000000000n / out.price;              // LUNC a deal of g nanoGRAM buys, rounded down
    if (lim.min) {
      const floor = luncAt(lim.min) + 1n;
      if (!minTxt && out.min < floor) out.min = floor;
      if (out.total < floor) out.errs.push('An offer must be worth at least ' + human(lim.min, 9) + ' GRAM here.');
      else if (out.min < floor) out.errs.push('The smallest part must be worth at least ' + human(lim.min, 9) + ' GRAM (' + human(floor, 6) + ' LUNC at your price).');
    }
    if (lim.max) {
      const ceil = luncAt(lim.max);
      if (out.max > ceil) out.max = ceil;
      if (out.min > ceil) out.errs.push('The smallest part can be worth at most ' + human(lim.max, 9) + ' GRAM (' + human(ceil, 6) + ' LUNC at your price).');
    }
  }
  if (out.min > out.total) out.errs.push('The smallest part cannot be more than the total.');
  out.hours = HOURS;
  const av = available();
  // unknown, for the wallet whose lists were read: said here. While they are read
  // the button waits (summary), and a load that failed says so itself
  if (av === null && out.total > 0n && LOADED_FOR === addrOf()) out.errs.push(ROOM_TEXT);
  if (av !== null && out.total > av) out.errs.push('You can offer up to ' + human(av, 6) + ' LUNC (balance after the burn tax, minus your other live offers and takes waiting for you, and ' + human(GAS_RESERVE, 6) + ' LUNC kept for gas).');
  return out;
}

function summary(){
  const f = readForm();
  const box = $('#gx-sum');
  if (f.total > 0n && f.gram > 0n) {
    // numbers from the base units, not from display text
    const sell = Number(f.total) / 1e6;
    const get = Number(f.gram) / 1e9;
    let vs = '';
    if (MARKET) {
      const d = (get / (sell * MARKET) - 1) * 100;
      vs = Math.abs(d) < 0.5 ? ' (at market)' : ' (' + (d > 0 ? '+' : '') + d.toFixed(1) + '% vs market)';
    }
    box.innerHTML =
      '<div><span>You receive</span><b>' + human(f.gram, 9) + ' GRAM' + esc(usdTxt(get, USD.gram)) + '</b></div>' +
      '<div><span>Your rate</span><b>1 GRAM = ' + lunc0(Math.round(1e15 / Number(f.price))) + ' LUNC' + esc(vs) + '</b></div>' +
      '<div><span>Buyers take</span><b>any part from ' + human(f.min, 6) + ' LUNC</b></div>' +
      '<div><span>Live for</span><b>' + f.hours + ' h</b></div>';
    box.hidden = false;
  } else box.hidden = true;
  const warn = f.errs.find(e => !/^Enter /.test(e) && !/^Add the TON/.test(e));
  say('#gx-msg', warn || '', !!warn);
  const known = available() !== null;
  $('#gx-max-btn').disabled = !known;
  $('#gx-post').disabled = !known || !canSign() || f.errs.length > 0;
}

// TON address: remembered per wallet, shown as one line once known
const TON_ADDR = () => ($('#gx-ton').value || '').trim();
// the field opened with "change" stays open until an address is entered, also
// while the screen reads its lists again (#146 review)
let TON_EDIT = '';
function showTon(){
  if (TON_EDIT && TON_EDIT === addrOf()) return;
  const a = TON_ADDR();
  const known = tonOk(a);
  $('#gx-ton-line').hidden = !known;
  $('#gx-ton-edit').hidden = known;
  if (known) $('#gx-ton-short').textContent = a.slice(0, 6) + '\u2026' + a.slice(-6);
}
$('#gx-ton-change').addEventListener('click', () => { TON_EDIT = addrOf(); $('#gx-ton-line').hidden = true; $('#gx-ton-edit').hidden = false; $('#gx-ton').focus(); });
$('#gx-ton').addEventListener('change', () => { if (tonOk(TON_ADDR())) { TON_EDIT = ''; try { localStorage.setItem(tonKey(), TON_ADDR()); } catch (e) {} showTon(); } summary(); });
$('#gx-ton').addEventListener('input', summary);

$('#gx-sell').addEventListener('input', follow);
$('#gx-get').addEventListener('input', () => { MODE = null; AUTO = false; follow(); });
$('#gx-min').addEventListener('input', summary);
$('#gx-max-btn').addEventListener('click', () => {
  const av = available();
  if (av === null) return;
  // the language's own separator, so the field reads back as written (#86 review)
  $('#gx-sell').value = formatRaw(String(av), 6, currentLang(), { group: false });
  follow();
});
document.querySelectorAll('.gx-chip[data-pct]').forEach(b => b.addEventListener('click', () => { MODE = Number(b.dataset.pct); follow(); }));
document.querySelectorAll('.gx-chip[data-h]').forEach(b => b.addEventListener('click', () => {
  HOURS = Number(b.dataset.h);
  document.querySelectorAll('.gx-chip[data-h]').forEach(x => x.classList.toggle('on', x === b));
  summary();
}));

function preview(){ showTon(); follow(); }

// what the offer is published against, looked at again right before signing, as on
// the USDT screen (#146 review 2): not known, or no longer enough, stops it
function roomProblem(total, taxBps){
  const av = available(taxBps);
  if (av === null) return POLICY_ERR ? 'Not published: ' + POLICY_ERR : ROOM_TEXT;
  return total > av ? 'Your LUNC balance changed: you can offer up to ' + human(av, 6) + ' LUNC now, so this offer was not published.' : '';
}
$('#gx-post').addEventListener('click', async function(){
  // the price the amount follows may have run out since it was worked out
  follow();
  const f = readForm(), who = addrOf();
  if (f.errs.length) { say('#gx-msg', f.errs[0], true); buzz('error'); return; }
  { const rp = roomProblem(f.total); if (rp) { say('#gx-msg', rp, true); buzz('error'); return; } }
  if (!(await needTerms())) { say('#gx-msg', 'Accept the Terms of Use to publish an offer.', true); return; }
  if (addrOf() !== who) { say('#gx-msg', 'Another wallet was opened, so this offer was not published. Check the form and publish again.', true); return; }
  // the form as it stands now, not as it was before the terms were read: the
  // price the amount follows may have run out or moved (#137 review 2)
  follow();
  const g = readForm();
  const fm = g.errs.length ? g.errs[0] : ['total', 'price', 'min', 'max', 'hours', 'ton'].some(k => String(g[k]) !== String(f[k])) ? 'The offer changed while it was being prepared. Check the amounts and publish again.' : '';
  if (fm) { say('#gx-msg', fm, true); buzz('error'); return; }
  // refused on the cached book: read it again, so the next try sees the pause end
  if (POLICY && POLICY.paused) { say('#gx-msg', pausedMsg(POLICY.paused), true); load(); return; }
  try { localStorage.setItem(tonKey(), f.ton); } catch (e) {}
  const expires = now() + f.hours * 3600 - 120;     // 2 min under the limit: a phone clock may run ahead
  const payload = JSON.stringify({
    type: 'htlc-offer', v: 1, network: NET.name, maker: addrOf(), maker_ton: f.ton,
    min_lunc: String(f.min), max_lunc: String(f.max), total_lunc: String(f.total),
    price: String(f.price), expires: expires, nonce: hex(16)
  });
  const lines = [
    ['You sell', human(f.total, 6) + ' LUNC'],
    ['You receive', human(gramFor(f.total, f.price), 9) + ' GRAM if all of it sells'],
    ['Buyers take', 'from ' + human(f.min, 6) + ' LUNC'],
    ['GRAM goes to', f.ton],
    ['Ends', new Date(expires * 1000).toLocaleString()],
    ['Network', NET.chain + ' + TON ' + (NET.tonChain === '-3' ? 'testnet' : 'mainnet')]
  ];
  say('#gx-msg', '');
  try {
    await consent('Publish this offer', lines, payload, async function (m, step) {
      step(0);
      // the rules as they are now, not as they were when the sheet opened (lastRules)
      const judge = await lastRules();
      const taxBps = judge();
      if (addrOf() !== who) throw new Error('Another wallet was opened, so this offer was not published. Check the form and publish again.');
      // no wait between this and the signature
      const rp = roomProblem(f.total, taxBps);
      if (rp) throw new Error(rp);
      const signed = await signArbitrary(m, who, payload);
      // the offer's id is the sha256 of the signed text, as the Worker works it
      // out: its copy is kept and read back BEFORE posting, so no live offer is
      // left that this device cannot answer (audit D7)
      const oid = await sha256hex(new TextEncoder().encode(payload));
      keepSigned(oid, payload);
      if (signedAll()[oid] !== payload) throw new Error('Frontier could not save the signed offer on this device. The offer was not published. Try again. A private browser window does not keep data.');
      step(1);
      const r = await api('/offers', signed);
      if (r && r.id && r.id !== oid) keepSigned(r.id, payload);
    }, null, {
      steps: ['Signing the offer', 'Publishing it to buyers'],
      done: () => ({
        title: 'Offer published',
        text: 'Buyers see it now: ' + human(f.total, 6) + ' LUNC for up to ' + human(gramFor(f.total, f.price), 9) + ' GRAM. ' +
          'When one locks GRAM you hear a chime here' + (TG_LINKED ? ' and get a Telegram message.' : '.'),
        actions: (TG_INIT && !TG_LINKED) ? [{ label: 'Also alert me in Telegram', quiet: true, run: tgTurnOn }] : []
      })
    });
    $('#gx-sell').value = ''; $('#gx-get').value = ''; $('#gx-min').value = ''; MODE = 0;
    load();
  } catch (e) { /* cancelled, or explained in the sheet */ }
});

$('#gx-offers').addEventListener('click', async function(e){
  const b = e.target.closest('.gx-cancel');
  if (!b) return;
  const id = b.dataset.id;
  const o = MY_OFFERS.find(x => x.id === id);
  const payload = JSON.stringify({ type: 'htlc-offer-cancel', v: 1, id: id });
  const lines = o ? [['Offer', human(o.remaining_lunc, 6) + ' LUNC left of ' + human(o.total_lunc, 6)],
                     ['Price', '1 GRAM = ' + Math.round(1e15 / Number(o.price)).toLocaleString('en-US') + ' LUNC']]
                  : [['Offer', id.slice(0, 16) + '\u2026']];
  try {
    await consent('Cancel this offer', lines, payload, async function (m, step) {
      step(0);
      const signed = await signArbitrary(m, addrOf(), payload);
      step(1);
      await api('/offers/' + encodeURIComponent(id) + '/cancel', signed);
    }, null, {
      steps: ['Signing the cancellation', 'Taking it off the market'],
      done: () => ({ title: 'Offer cancelled', text: 'Buyers no longer see it. Deals a buyer already started still need your answer under Active deals.' })
    });
    load();
  } catch (err) { /* cancelled, or explained in the sheet */ }
});


/* ---------------- Telegram alerts ----------------
   The offers Worker messages the seller through the wallet's bot when a buyer
   announces a take, so a deal is not missed while the wallet is closed.
   Turning it on links this address to this Telegram account, once:
   Telegram's initData proves the account (the Worker checks it with the bot
   token), a signed message proves the address. The bot also needs the user's
   permission to write first (requestWriteAccess). Off needs no PIN.
   The switch has three states: off, busy (asking, signing, saving) and on. */
const TGW = window.Telegram && window.Telegram.WebApp;
const TG_INIT = (TGW && TGW.initData) || '';
const TG_USER = TGW && TGW.initDataUnsafe && TGW.initDataUnsafe.user ? TGW.initDataUnsafe.user.id : null;
let TG_LINKED = false;
let TG_BUSY = false;
let TG_WAIT = null;          // web: { code, url, until } while waiting for Start in the bot

function tgPaint(){
  const sw = $('#gx-tg-btn');
  sw.setAttribute('aria-checked', TG_LINKED ? 'true' : 'false');
  sw.classList.toggle('busy', TG_BUSY || !!TG_WAIT);
  sw.disabled = TG_BUSY;
  $('#gx-tg-line').classList.toggle('on', TG_LINKED);
  $('#gx-tg-sub').textContent = TG_LINKED
    ? 'The wallet bot messages you when a buyer locks GRAM, or when your LUNC from a buy waits to be claimed, even with the wallet closed.'
    : 'Get a message from the wallet bot when a buyer locks GRAM, or when your LUNC from a buy waits to be claimed, even with the wallet closed.';
  dutyPaint();
}
// What an offer asks of its seller, said before publishing (R4-C2): every
// take answered within the window, or it counts against the offer.
function dutyPaint(){
  const el = $('#gx-duty'); if (!el) return;
  const mins = Math.round(((POLICY && POLICY.answer_window_sec) || 1800) / 60);
  el.textContent = TG_LINKED
    ? 'Each buyer waits for you to lock their LUNC within ' + mins + ' min. The wallet bot tells you when a buyer takes your offer.'
    // no daily-visit advice here: a visit a day cannot meet a 30-minute window (Pablo)
    : 'Each buyer waits for you to lock their LUNC within ' + mins + ' min, or the take counts against your offer. Turn on Telegram alerts below to hear of a take in time.';
  // said before the seller publishes, not only after a refund (Pablo, E1)
  el.textContent += ' If a buyer never claims, your LUNC comes back ' + backNote() + '.';
  // after the buyer claims the LUNC, the GRAM is the seller's to collect on TON
  // (audit round 4, C2): the relayer does it; if it is down, the seller's own
  // wallet does, within the gap between the two locks
  const el2 = $('#gx-duty2');
  if (el2) {
    const hrs = Math.round(((POLICY && POLICY.terra_gap_sec) || 86400) / 3600);
    el2.textContent = 'After a buyer claims the LUNC, the relayer claims your GRAM on TON for you. If it is down, open Frontier within about ' + hrs +
      ' hours to claim it yourself: Frontier claims it while it is open (on a computer, a background tab is enough).';
  }
}
// Outside Telegram there is no initData: the account is proven by pressing
// Start on a one-time link to the bot (the Worker's web path, widgets #68).
const TG_WEB = !(TG_INIT && TG_USER);
const tgWebKey = () => 'fw:tgweb:' + NET.name + ':' + addrOf();
const tgWebCode = () => { try { const v = localStorage.getItem(tgWebKey()); return v && v !== '1' ? v : ''; } catch (e) { return ''; } };
const tgWebKeep = code => { try { if (code) localStorage.setItem(tgWebKey(), code); else localStorage.removeItem(tgWebKey()); } catch (e) {} };
async function tgStatus(){
  const line = $('#gx-tg-line');
  if (!line || !addrOf()) return;
  if (TG_WEB) {
    try {
      const code = tgWebCode();
      const st = await api('/notify/web/status', code ? { address: addrOf(), code: code } : {});
      line.hidden = !st.enabled;
      if (code && st.enabled && !st.linked) tgWebKeep('');      // turned off in the chat (/stop)
      if (!TG_BUSY && !TG_WAIT) { TG_LINKED = !!(code && st.linked); tgPaint(); }
    } catch (e) { line.hidden = true; }
    return;
  }
  try {
    const st = await api('/notify/status', { initData: TG_INIT, address: addrOf() });
    line.hidden = !st.enabled;
    if (!TG_BUSY) { TG_LINKED = !!st.linked; tgPaint(); }
  } catch (e) { line.hidden = true; }
}
function writeAccess(){
  return new Promise(function (resolve) {
    if (!TGW || typeof TGW.requestWriteAccess !== 'function' || !(TGW.isVersionAtLeast && TGW.isVersionAtLeast('6.9'))) { resolve(true); return; }
    try { TGW.requestWriteAccess(ok => resolve(!!ok)); } catch (e) { resolve(true); }
  });
}
function tgLinkBox(url){
  const box = $('#gx-tg-msg');
  // only a t.me start link is opened (audit D9)
  if (!/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=[A-Za-z0-9_-]{1,64}$/.test(String(url))) {
    box.textContent = 'The alerts link from the offers service did not look right, so it is not shown.'; box.classList.add('err'); return;
  }
  box.textContent = '';
  box.classList.remove('err');
  const a = document.createElement('a');
  a.className = 'btn solid gx-tg-open'; a.href = url; a.target = '_blank'; a.rel = 'noopener';
  a.textContent = 'Open @' + (url.split('t.me/')[1] || '').split('?')[0];
  const p = document.createElement('p');
  p.className = 'gx-tg-hint';
  p.textContent = 'Press Start in the chat that opens. This switch turns on by itself; the link works once, for 10 minutes.';
  box.append(a, p);
}
async function tgWaitForStart(){
  while (TG_WAIT && Date.now() < TG_WAIT.until) {
    await new Promise(r => setTimeout(r, 3000));
    if (!TG_WAIT) return;
    try {
      const st = await api('/notify/web/status', { address: addrOf(), code: TG_WAIT.code });
      if (st.linked) {
        const code = TG_WAIT.code;
        TG_WAIT = null; TG_LINKED = true; tgWebKeep(code); tgPaint();
        say('#gx-tg-msg', 'Telegram alerts are on. The wallet bot will message you when a buyer locks GRAM for your offer, or when your LUNC from a buy waits to be claimed.');
        return;
      }
    } catch (e) { /* a missed check is retried */ }
  }
  if (TG_WAIT) { TG_WAIT = null; tgPaint(); say('#gx-tg-msg', 'The link to the bot expired. Turn the switch on again for a new one.', true); }
}
async function tgWebOn(){
  TG_BUSY = true; tgPaint();
  say('#gx-tg-msg', '');
  try {
    const payload = JSON.stringify({ type: 'frontier-notify-web', v: 1, network: NET.name, address: addrOf(), ts: now() });
    let got = null;
    await consent('Turn on Telegram alerts', [
      ['Address', addrOf().slice(0, 12) + '\u2026' + addrOf().slice(-6)],
      ['Alerts go to', 'the Telegram account that presses Start'],
      ['When', 'a buyer locks GRAM for your offer']
    ], payload, async function (m, step) {
      step(0);
      const signed = await signArbitrary(m, addrOf(), payload);
      step(1);
      got = await api('/notify/web/start', signed);
    }, null, {
      steps: ['Signing the request', 'Getting a link to the wallet bot'],
      done: () => ({ title: 'One more step in Telegram', text: 'Open the wallet bot from the button under the switch and press Start.' })
    });
    if (got && got.url) {
      TG_WAIT = { code: got.code, url: got.url, until: Date.now() + 10 * 60 * 1000 };
      tgLinkBox(got.url);
      tgWaitForStart();
    }
  } catch (e) {
    if (e && !e.shown && e.message !== 'cancelled' && e.message !== 'watch only') say('#gx-tg-msg', e.message || String(e), true);
  } finally {
    TG_BUSY = false; tgPaint();
  }
}
async function tgWebOff(){
  TG_BUSY = true; tgPaint();
  say('#gx-tg-msg', '');
  try {
    const payload = JSON.stringify({ type: 'frontier-notify-unlink', v: 1, network: NET.name, address: addrOf(), ts: now() });
    await consent('Turn off Telegram alerts', [
      ['Address', addrOf().slice(0, 12) + '\u2026' + addrOf().slice(-6)],
      ['Stops', 'every Telegram account linked to this address']
    ], payload, async function (m, step) {
      step(0);
      await api('/notify/web/unlink', await signArbitrary(m, addrOf(), payload));
      TG_LINKED = false; tgWebKeep('');
    }, null, { steps: ['Signing the request'], done: () => ({ title: 'Telegram alerts are off', text: 'Turn them on again whenever you like.' }) });
  } catch (e) {
    if (e && !e.shown && e.message !== 'cancelled' && e.message !== 'watch only') say('#gx-tg-msg', 'Could not turn alerts off: ' + (e.message || e), true);
  } finally {
    TG_BUSY = false; tgPaint();
  }
}
async function tgTurnOn(){
  if (TG_BUSY || TG_LINKED) return;
  if (TG_WEB) { if (!TG_WAIT) return tgWebOn(); return; }
  TG_BUSY = true; tgPaint();
  say('#gx-tg-msg', '');
  try {
    if (!(await writeAccess())) { say('#gx-tg-msg', 'Telegram did not allow the bot to message you. Turn it on again and choose Allow.', true); return; }
    const payload = JSON.stringify({ type: 'frontier-notify-link', v: 1, network: NET.name, address: addrOf(), tg_id: String(TG_USER), ts: now() });
    await consent('Turn on Telegram alerts', [
      ['Address', addrOf().slice(0, 12) + '\u2026' + addrOf().slice(-6)],
      ['Alerts go to', 'this Telegram account'],
      ['When', 'a buyer locks GRAM for your offer']
    ], payload, async function (m, step) {
      step(0);
      const signed = await signArbitrary(m, addrOf(), payload);
      step(1);
      await api('/notify/link', Object.assign({ initData: TG_INIT }, signed));
      TG_LINKED = true;
    }, null, {
      steps: ['Signing the link', 'Connecting the wallet bot'],
      done: () => ({ title: 'Telegram alerts are on', text: 'When a buyer locks GRAM for your offer, the wallet bot sends you a message with a button that opens this deal.' })
    });
  } catch (e) {
    if (e && !e.shown && e.message !== 'cancelled' && e.message !== 'watch only') say('#gx-tg-msg', e.message || String(e), true);
  } finally {
    TG_BUSY = false; tgPaint();
  }
}
async function tgTurnOff(){
  if (TG_WEB && TG_WAIT && !TG_LINKED) { TG_WAIT = null; say('#gx-tg-msg', ''); tgPaint(); return; }
  if (TG_BUSY || !TG_LINKED) return;
  if (TG_WEB) return tgWebOff();
  TG_BUSY = true; tgPaint();
  say('#gx-tg-msg', '');
  try {
    await api('/notify/unlink', { initData: TG_INIT, address: addrOf() });
    TG_LINKED = false;
  } catch (e) {
    say('#gx-tg-msg', 'Could not turn alerts off: ' + (e.message || e), true);
  } finally {
    TG_BUSY = false; tgPaint();
  }
}
$('#gx-tg-btn').addEventListener('click', () => (TG_LINKED || TG_WAIT ? tgTurnOff() : tgTurnOn()));

/* ---------------- answering a take (stage 3) ----------------
   1. Read the buyer's TON lock on the chain (not the Worker's word): the
      audited code, open, under the take's hash, paying my TON address,
      committed to this very take (taker, offer, amount), enough GRAM, and
      lasting long enough for a Terra lock that leaves the buyer time.
   2. One PIN: lock the LUNC on Terra for the buyer, then sign the answer
      (htlc-take-locked) and report it. A Terra lock is kept per TON lock on
      this device, so a lock is never made twice for one take and never
      reused for another (audit #34, A2). */
const MARGIN = 600;                      // spec: the Terra lock ends this much before the gap
const lockKey = () => gk('locks');
function mineAll(){ try { return JSON.parse(localStorage.getItem(lockKey()) || '{}'); } catch (e) { return {}; } }
function mineFor(ton){ return mineAll()[ton] || {}; }
function remember(ton, v){
  const m = mineAll(); m[ton] = Object.assign(m[ton] || {}, v);
  try { localStorage.setItem(lockKey(), JSON.stringify(m)); } catch (e) {}
}

// the lock id from a confirmed tx: the htlc contract's wasm event, key "id"
function lockIdOf(res){
  const plain = s => { if (!s) return ''; if (/^[A-Za-z0-9+/=]+$/.test(s) && s.length % 4 === 0) { try { const d = atob(s); if (/^[\x20-\x7e]*$/.test(d)) return d; } catch (e) {} } return s; };
  const evs = (res.events || []).concat(...(res.logs || []).map(l => l.events || []));
  for (const e of evs) {
    if (e.type !== 'wasm') continue;
    const at = (e.attributes || []).map(a => [plain(a.key), plain(a.value)]);
    if (!at.some(([k, v]) => k === '_contract_address' && v === NET.htlc)) continue;
    const id = at.find(([k]) => k === 'id');
    if (id) return Number(id[1]);
  }
  return null;
}

/* The chain's own clock (latest Terra block) for the checks a wrong device
   clock would turn against the user (audit E3, E8). Blocks come every few
   seconds, so the block time trails real time by seconds; 2 min is allowed. */
let CHAIN_SKEW = null, CHAIN_SKEW_AT = 0, CHAIN_SKEW_FOR = 300;
const CLOCK_TOL = 120;
// this device against the latest Tron block, a clock that does not depend on
// Terra: it tells a device that is off from a Terra node that is late (clock.js)
// The offers service's own clock, for the last check of a claim (clock.js, REF). The answer carries back the word sent with the question, so that
// one kept somewhere on the way, for another question, is not taken for it.
async function readRef(){
  setRef(null);
  const word = Array.from(crypto.getRandomValues(new Uint8Array(12)), x => x.toString(16).padStart(2, '0')).join('');
  const c = new AbortController(), t = setTimeout(() => c.abort(), REF_WAIT * 1000), from = pageTimer(), at = Date.now();
  try {
    const r = await fetch(NET.worker + '/time?n=' + word, { cache: 'no-store', signal: c.signal }), d = r.ok ? await r.json() : null;
    // the device's clock beside the timer: the longer one, as the timer stands still in a sleep
    if (d && d.n === word) setRef(Number(d.time_ms) / 1000, Math.max(pageTimer() - from, (Date.now() - at) / 1000));
  } catch (e) {} finally { clearTimeout(t); }
}
// what holds a claim at this moment, right after readRef: '' when nothing does.
// `over`: what is said when the limit is behind
function heldBy(limit, over){
  if (unsure(limit)) return heldText(UNSURE_TEXT, limit);
  if (refLate(limit)) return over;
  if (alone(limit)) return heldText(ALONE_TEXT, limit);      // (issue 141)
  return refless(limit) ? heldText(REF_TEXT, limit) : '';      // (issue 143)
}
export { newRef, readRef, heldBy };
async function tronSkew(){
  if (!NET.tron) return null;
  try {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 4000);
    try {
      const d = await (await fetch(NET.tron.api + '/wallet/getnowblock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: c.signal })).json();
      const ms = Number(d.block_header.raw_data.timestamp);
      if (ms > 0) sawBlock(ms / 1000);
      return ms > 0 ? deviceNow() - Math.floor(ms / 1000) : null;
    } finally { clearTimeout(t); }
  } catch (e) { return null; }
}
// the same against TON, for a claim in a GRAM deal where there is no Tron to ask
// (issue 141). toncenter takes one request a second without a key
async function tonSkew(lock){
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(NET.tonApi + '/getAddressInformation?address=' + encodeURIComponent(lock), { signal: AbortSignal.timeout(6000) });
      if (r.status !== 429) {
        const s = Number((await r.json()).result.sync_utime);
        if (!(s > 0)) return null;
        sawBlock(s);
        return deviceNow() - s;
      }
    } catch (e) { return null; }
    await new Promise(z => setTimeout(z, 1200));
  }
  return null;
}
let CHAIN_READ = null;
// tonLock: a GRAM lock, to read TON with it when Tron gives no time
function chainSkew(fresh, tonLock){
  if (!fresh && CHAIN_SKEW !== null && deviceNow() >= CHAIN_SKEW_AT && deviceNow() - CHAIN_SKEW_AT < CHAIN_SKEW_FOR) return Promise.resolve(CHAIN_SKEW);
  // one read at a time for the screens; a check before signing makes its own
  if (!fresh && CHAIN_READ) return CHAIN_READ;
  const p = readSkew(tonLock);
  if (!fresh) { CHAIN_READ = p; const free = () => { if (CHAIN_READ === p) CHAIN_READ = null; }; p.then(free, free); }
  return p;
}
async function readSkew(tonLock){
  const was = now() - deviceNow(), unsure = doubt(now());
  // the screens are drawn again when the time they go by has changed
  const told = () => { if (unsure !== doubt(now()) || was !== now() - deviceNow()) document.dispatchEvent(new CustomEvent('frontier:clock')); };
  try { return await blockSkew(tonLock); } catch (e) { if (CHAIN_SKEW === null) noSkew(); throw e; } finally { told(); }
}
async function blockSkew(tonLock){
  const tron = tronSkew().then(s => (s === null && tonLock ? tonSkew(tonLock) : s));               // asked together: it adds no wait of its own
  let d;
  try { d = await getJSON(NET.lcd + '/cosmos/base/tendermint/v1beta1/blocks/latest', 8000, 2); }
  catch (e) { await tron; throw e; }     // Tron's block still proves what has passed
  const t = Date.parse((((d || {}).block || {}).header || {}).time) / 1000;
  if (!Number.isFinite(t)) throw new Error('no block time');
  sawBlock(t);
  CHAIN_SKEW_AT = deviceNow();
  CHAIN_SKEW = CHAIN_SKEW_AT - Math.floor(t);
  // the time every limit is measured by (clock.js); a clock that looks fast is
  // read once more soon, before it is believed
  const at = CHAIN_SKEW_AT, skew = CHAIN_SKEW;
  CHAIN_SKEW_FOR = setSkew(skew, at, await tron) ? 20 : 300;
  return skew;
}
// Whether a lock is past its end, for a refund: only once a block says so (passed
// in clock.js; #140 review 6). When it should be and nothing proves it yet, the
// chains are asked, every ten seconds at most, and the screens drawn again.
// tonLock: the GRAM lock itself, whose chain also tells the time, for when Terra
// does not answer. One lock is read at a time, in turn: one that cannot be read
// never keeps another from telling the time (#140 review 7), and any of them
// tells it for all.
let PAST_ASKED = null;
const PENDING = new Map();             // tonLock -> { limit, seen, asked }: over by the clock, not proven yet
function lockOver(limit, tonLock){
  if (passed(limit)) { if (tonLock) PENDING.delete(tonLock); return true; }
  if (now() < Number(limit)) return false;
  const t = performance.now();
  if (tonLock) PENDING.set(tonLock, Object.assign({ asked: -1 }, PENDING.get(tonLock), { limit, seen: t }));
  if (PAST_ASKED === null || t - PAST_ASKED > 9000) {
    PAST_ASKED = t;
    askTime([limit]).catch(() => {});
  }
  return false;
}
async function askTime(limits){
  try { await chainSkew(true); } catch (e) {}
  // the whole list is drawn by now. A lock no screen asked for in a minute is gone
  // from them: refunded, or another wallet's
  const t = performance.now();
  for (const [id, x] of PENDING) if (t - x.seen > 60000) PENDING.delete(id);
  limits = limits.concat([...PENDING.values()].map(x => x.limit));
  const next = [...PENDING].filter(([, x]) => !passed(x.limit)).sort((a, b) => a[1].asked - b[1].asked)[0];
  if (next) { next[1].asked = t; await tonTime(next[0]); }
  if (limits.some(passed)) document.dispatchEvent(new CustomEvent('frontier:clock'));
}
async function tonTime(id){
  try { sawBlock((await readLock(NET.tonApi, id, NET.tonCodeHash)).chainTime || NaN); } catch (e) {}
}
// the same, asked now: before anything is signed or sent
async function provenOver(limit, tonLock){
  if (passed(limit)) return true;
  try { await chainSkew(true); } catch (e) {}
  if (!passed(limit) && tonLock) await tonTime(tonLock);
  return passed(limit);
}
const NOT_OVER = 'The lock has not ended yet by the chain\u2019s time, so nothing was sent. Try again in a minute.';
const TIME_UNREAD = 'the chain\u2019s time could not be read';
// the same said on a claim, up to its limit: a minute can be more than is left (#142 review 2)
const clockHeld = (clk, limit) => (clk.startsWith(TIME_UNREAD) ? heldText(TIME_UNREAD + '.', limit) : clk + '. Nothing was signed.');
async function clockProblem(fresh, tonLock){
  let s;
  try { s = await chainSkew(fresh, tonLock); } catch (e) { return TIME_UNREAD + ', try again in a minute'; }
  return Math.abs(s) > CLOCK_TOL ? 'this device\u2019s clock is ' + Math.max(1, Math.round(Math.abs(s) / 60)) + ' min off the chain\u2019s time; set it to automatic and try again' : '';
}
/* The least a new Terra lock may have left. The Worker takes the report while
   the lock has min_terra_left - report_slack left (audit E3): a third of that
   slack is kept for the PIN, the block and the report, so a slow block or a
   report sent a minute later is not refused after the LUNC is locked. */
function answerFloor(p){
  const s = Number(p.report_slack_sec) || 0;
  return now() + p.min_terra_left_sec - s + Math.max(60, Math.floor(s / 3));
}

// the Terra lock's timeout, computed from the TON lock's at the moment it is used
function terraTimeout(n){
  const p = POLICY;
  return Math.min(now() + p.t_terra_sec, (n.timeout || 0) - p.terra_gap_sec - MARGIN);
}
// When the take was paid: the buyer gives the TON lock a timeout of the pay
// time + min_ton_left + ANNOUNCE_SEC, so it is read back from the lock on
// chain. A take without an intent is then held to the offer as it was when
// it was paid, not when it is answered (audit E4).
const ANNOUNCE_SEC = 35 * 60;
function heldAt(t, n){
  const h = Number(t.held_since), c = Number(t.created);
  const life = Number((POLICY && POLICY.intent_ttl_sec) || 1200) + 60;
  if (h > 0 && c > 0 && h <= c && h >= c - life) return h;
  const paid = n && Number(n.timeout) > 0 && POLICY ? Number(n.timeout) - POLICY.min_ton_left_sec - ANNOUNCE_SEC : 0;
  return paid > 0 ? Math.min(now(), paid) : now();
}
async function checkTake(t){
  if (!POLICY) await readRules();
  if (!POLICY) throw new Error((POLICY_ERR || 'the swap rules could not be loaded') + ' Not answering without them.');
  // what I signed, not the Worker's copy of it (audit round 3, B1)
  const offer = signedOffer(t.offer_id);
  const n = await readLock(NET.tonApi, t.ton_lock, NET.tonCodeHash);
  const p = POLICY;
  const problems = [];
  if (!offer || offer.maker !== addrOf() || offer.network !== NET.name)
    problems.push('this offer was not signed on this device; answer it from the device that published it');
  else if (BigInt(t.lunc) < BigInt(offer.min_lunc) || BigInt(t.lunc) > BigInt(offer.max_lunc))
    problems.push('the take is outside the amounts you offered');
  // the offer as signed: not past its end, not past its total counting the
  // locks this device already made for it (audit D11)
  // a take from an intent is held to the offer as it was when the intent was
  // registered (held_since); believed only within the intent's life before
  // the take, so a Worker cannot revive an offer that ended long ago
  else if (Number(offer.expires) <= heldAt(t, n)) problems.push('your offer has ended');
  else if (offer.total_lunc && Object.entries(mineAll()).filter(([k, x]) => k !== t.ton_lock && x.id && x.offer_id === t.offer_id)
      .reduce((s, [, x]) => s + BigInt(x.lunc || 0), 0n) + BigInt(t.lunc) > BigInt(offer.total_lunc))
    problems.push('this take would sell more than your offer\u2019s total');
  else if (n.state !== 'active') problems.push('the buyer\u2019s TON lock does not exist (yet)');
  else if (n.foreignCode) problems.push('the TON lock does not run the audited contract');
  else {
    if (n.status !== 'open') problems.push('the TON lock is ' + n.status);
    if (n.hash !== t.hash) problems.push('the TON lock is under another hash');
    if (n.recipient !== tonRaw(offer.maker_ton)) problems.push('the TON lock does not pay your TON address');
    if (n.takerRef !== await takeRefOf(t.taker_terra, t.offer_id, t.lunc)) problems.push('the TON lock is committed to another take');
    if (n.amount < gramFor(BigInt(t.lunc), BigInt(offer.price))) problems.push('the TON lock holds too little GRAM');
    // The status sits in the lock's initial data: the audited code can be
    // deployed "already open" with no GRAM, never going through Lock. Only a
    // lock at the address its own terms give (status 0) is the real one, and
    // it must hold what it promises (review of #16).
    const real = await buildLock(NET.tonCode, { hash: n.hash, amount: n.amount, tip: n.tip, timeout: n.timeout,
      takerRef: n.takerRef, recipient: n.recipient, refundTo: n.refundTo, relayer: n.relayer });
    if (real.raw !== tonRaw(t.ton_lock)) problems.push('the TON lock was not made through Lock (not a genuine lock)');
    else if (n.balance < n.amount + n.tip) problems.push('the TON lock does not hold the GRAM it claims');
  }
  const timeout = terraTimeout(n);
  if (!problems.length) { const clk = await clockProblem(true); if (clk) problems.push(clk); }
  if (!problems.length && timeout < answerFloor(p)) problems.push('the TON lock ends too soon to answer safely');
  let taxBps = Number(p.tax_bps);
  try { taxBps = await taxBpsFor(p); } catch (e) { problems.push(e.message); }
  const tax = BigInt(taxBps);
  const gross = ceilDiv(BigInt(t.lunc) * 10000n, 10000n - tax);
  return { offer: offer, n: n, problems: problems, timeout: timeout, gross: gross };
}

async function report(t, id, mnemonic){
  const payload = JSON.stringify({ type: 'htlc-take-locked', v: 1, network: NET.name, ton_lock: t.ton_lock, terra_lock_id: id });
  const signed = await signArbitrary(mnemonic, addrOf(), payload);
  await api('/takes/' + encodeURIComponent(t.ton_lock) + '/locked', signed);
  remember(t.ton_lock, { reported: true });
  // the relayer finishes the swap only if it knows about it (audit round 3, A)
  if (await relayerWatch(t.ton_lock, id)) remember(t.ton_lock, { watched: true });
}

$('#gx-takes').addEventListener('click', async function(e){
  const r = e.target.closest('.gx-terra-refund');
  if (r) {
    r.disabled = true;
    const step = { contract: NET.htlc, msg: { refund: { id: Number(r.dataset.id) } }, funds: [] };
    try {
      const fee = await feeFor([step]);
      await consent('Refund your LUNC lock', [['Terra lock', '#' + r.dataset.id], ['Goes back to', addrOf()], feeLine(fee)],
        JSON.stringify(step.msg), async function (m, st) {
          st(0);
          const s2 = await sendSwap(addrOf(), [step], m, NET, '', fee);
          st(1);
          const res = await s2.wait();
          if (!res) throw new Error('the refund was sent but is not confirmed yet (tx ' + s2.hash.slice(0, 10) + '\u2026). Refresh in a minute.');
          document.dispatchEvent(new CustomEvent('frontier:tx', { detail: { hash: s2.hash } }));
        },
        'A transaction: it returns your locked LUNC from the swap contract, now that the lock has expired, ' + backNote() + '.', {
          steps: ['Sending the refund', 'Waiting for the block'],
          done: () => ({ title: 'LUNC returned', text: 'The LUNC from lock #' + r.dataset.id + ' is back on your address, ' + backNote() + '.' })
        });
      setFinal(r.dataset.ton, 'refunded');
      load();
    } catch (err) { if (err && !err.shown && err.message !== 'cancelled') say('#gx-status', String(err.message || err), true); r.disabled = false; }
    return;
  }
  const rl = e.target.closest('.gx-release');
  if (rl) {
    const t = TAKES.find(x => x.ton_lock === rl.dataset.ton);
    if (!t) return;
    rl.disabled = true;
    say('#gx-status', 'Releasing your GRAM');
    try {
      const tl = await terraLockRead(t.terra_lock_id);
      if (!tl || tl.status !== 'claimed' || !tl.secret) throw new Error('the buyer has not claimed the LUNC on ' + NET.chain + ' yet');
      await sendGramClaim(t, tl.secret);
      RELEASE[t.ton_lock] = Object.assign(RELEASE[t.ton_lock] || {}, { secret: tl.secret, sentAt: now(), error: '' });
      say('#gx-status', 'Claim sent. The GRAM reaches your TON address in a minute.');
    } catch (err) { say('#gx-status', String(err.message || err), true); }
    rl.disabled = false;
    return;
  }
  const b = e.target.closest('.gx-answer');
  if (!b || b.disabled) return;
  const t = TAKES.find(x => x.ton_lock === b.dataset.ton);
  if (t) answerTake(t, b);
});

async function answerTake(t, b){
  const had = mineFor(t.ton_lock);
  if (b) b.disabled = true;
  try {
    // a lock already made on this device for this take: only the report is left
    if (had.id) {
      const payload = JSON.stringify({ type: 'htlc-take-locked', v: 1, network: NET.name, ton_lock: t.ton_lock, terra_lock_id: had.id });
      await consent('Send your answer', [['Terra lock', '#' + had.id], ['For', human(t.lunc, 6) + ' LUNC to ' + t.taker_terra.slice(0, 12) + '\u2026']],
        payload, async function (m, st) { st(0); await report(t, had.id, m); }, null, {
          steps: ['Signing and sending your answer'],
          done: () => ({ title: 'Answer sent', text: 'The buyer can claim the LUNC now. The GRAM is released to your TON address when they do.' })
        });
      load(); return;
    }
    if (had.tx) {
      // the lock was sent but its id never came back: look the tx up
      // only a real "not found" counts as not landed; a network error proves nothing
      let res = null, notFound = false;
      try {
        const r = await fetch(NET.lcd + '/cosmos/tx/v1beta1/txs/' + had.tx);
        if (r.ok) res = (await r.json()).tx_response;
        else if (r.status === 404 || r.status === 400) notFound = true;
      } catch (e) {}
      if (res && Number(res.code) === 0 && lockIdOf(res)) {
        remember(t.ton_lock, { id: lockIdOf(res) });
        if (b) b.disabled = false;
        return answerTake(t, b);                        // goes straight to Report
      }
      if (res && Number(res.code) !== 0) remember(t.ton_lock, { tx: null });   // it failed on chain: a new lock is fine
      else if (notFound && now() - (had.at || 0) > 600) remember(t.ton_lock, { tx: null });   // never landed (10 min, audit D3)
      else { say('#gx-status', 'Your lock for this take is still on its way (tx ' + had.tx.slice(0, 10) + '\u2026). Try again in a minute.', true); return; }
    }
    say('#gx-status', 'Checking the buyer\u2019s GRAM lock on TON\u2026');
    const c = await checkTake(t);
    if (c.problems.length) { say('#gx-status', 'Not answering: ' + c.problems.join('; ') + '.', true); buzz('error'); return; }
    if (BAL !== null && BAL < c.gross) { say('#gx-status', 'You need ' + human(c.gross, 6) + ' LUNC on ' + NET.chain + ' for this lock.', true); return; }
    say('#gx-status', '');
    const step = { contract: NET.htlc, msg: { lock: { hash: t.hash, recipient: t.taker_terra, refund_to: null, timeout: c.timeout } },
                   funds: [{ denom: 'uluna', amount: String(c.gross) }] };
    const lines = [
      ['Buyer locked', human(c.n.amount, 9) + ' GRAM \u2713 checked on TON'],
      ['You lock', human(c.gross, 6) + ' LUNC (incl. burn tax)'],
      ['Buyer receives', human(t.lunc, 6) + ' LUNC'],
      ['Buyer', t.taker_terra],
      ['Claim until', 'about ' + new Date(c.timeout * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' (set when you sign)'],
      ['If unclaimed', 'it comes back to you after that, ' + backNote()],
      ['Network', NET.chain + ' + TON ' + (NET.tonChain === '-3' ? 'testnet' : 'mainnet')]
    ];
    const fee = await feeFor([step]);
    lines.push(feeLine(fee));
    const NOTE_ANSWER = 'A transaction: it locks your LUNC on ' + NET.chain + ' for this buyer, then signs your answer. If the buyer never claims, the LUNC comes back to you, ' + backNote() + '.';
    await consent('Answer this take', lines, JSON.stringify(step.msg, null, 1) + '\n\nthen signed: htlc-take-locked for ' + t.ton_lock, async function(m, st){
      // the PIN may have taken a while: the timeout is set again now and checked
      st(0);
      const clk = await clockProblem(true);
      if (clk) throw new Error(clk + '. Nothing was locked.');
      step.msg.lock.timeout = terraTimeout(c.n);
      if (step.msg.lock.timeout < answerFloor(POLICY)) throw new Error('too late to answer this take safely now. Nothing was locked.');
      // the answer window, again after the PIN: a lock past it the Worker may refuse (audit D8)
      if (t.status === 'pending' && windowLeftOf(t) < 60) throw new Error('the answer window for this take is closing. Nothing was locked.');
      // recorded before the broadcast, with what the deal is (audit D1, D3)
      const rec = h => remember(t.ton_lock, { tx: h, at: now(), timeout: step.msg.lock.timeout, lunc: t.lunc, gram: t.gram, offer_id: t.offer_id });
      let sent;
      try { sent = await sendSwap(addrOf(), [step], m, NET, '', fee, rec); }
      catch (e) {
        // refused by the node: it never entered the mempool, a new lock is fine
        if (/^(rejected \(code|broadcast -> 4)/.test(String(e && e.message))) remember(t.ton_lock, { tx: null });
        throw e;
      }
      rec(sent.hash);
      st(1);
      const res = await sent.wait();
      if (!res) throw new Error('the lock was sent but is not confirmed yet (tx ' + sent.hash.slice(0, 10) + '\u2026). Refresh in a minute, then press Report.');
      const id = lockIdOf(res);
      if (!id) throw new Error('the lock went through but its id was not found (tx ' + sent.hash.slice(0, 10) + '\u2026). Refresh in a minute, then press Report.');
      remember(t.ton_lock, { id: id });
      st(2);
      await report(t, id, m);
      return { id: id, timeout: step.msg.lock.timeout };
    }, NOTE_ANSWER, {
      steps: ['Locking ' + human(c.gross, 6) + ' LUNC on ' + NET.chain, 'Waiting for the block', 'Sending your answer to the buyer'],
      done: r => ({
        title: 'Answered',
        text: human(t.lunc, 6) + ' LUNC is locked for the buyer (lock #' + r.id + '). When they claim it, ' + human(t.gram, 9) +
          ' GRAM is released to your TON address. If they never do, the LUNC comes back to you after ' +
          new Date(r.timeout * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ', ' + backNote() + '.'
      })
    });
    load();
  } catch (err) {
    if (err && !err.shown && err.message !== 'cancelled') { report_('gram', err); say('#gx-status', String(err && err.message || err), true); }
    if (err && err.shown) load();
  } finally {
    if (b) b.disabled = false;
  }
}

/* ---------------- a new buyer: tell the maker ----------------
   While the wallet is open (any screen), the maker's takes are read every
   15 s. A take not seen before that is waiting for an answer raises the
   wallet-wide card (notify.js): a chime, a vibration, Answer. The card waits
   for the PIN screen and any open sheet, and is dropped if the take was
   answered or its window closed meanwhile. The home card keeps a count.
   With the wallet closed, the Telegram bot tells the maker (offers Worker). */
const SEEN = new Set();
// the takes a card was raised for, and the wallet each belongs to
const ALERTED = new Map();
// takes reads in the order they were asked, per wallet: an answer to an
// older read for a wallet that lands after a newer one for the same wallet
// was taken changes nothing. Another wallet's reads do not count (#77 review).
let TAKES_ASK = 0;
const TAKES_TAKEN = new Map();
// per wallet, each buyer's last confirmed state: what a partial page leaves
// out, or a take listed without a status, keeps it (#77 review)
const TAKES_KNOWN = new Map();
// An answer to a takes read (the Sell screen's or the poll's), asked as
// `ask`, for wallet me. Returns the list it confirms, merged with what was
// confirmed before, or null when it changes nothing: an older read than one
// already taken for this wallet, or an answer without a list. A take without
// a readable status keeps its last confirmed state, and a partial list (a
// next page) keeps every take it leaves out; only a complete list can say a
// buyer is gone. Home's badge and Answer button, the Sell tab and the
// notification queue all read this one list (#77 review).
function takeTakes(me, ask, d){
  if (!d || !Array.isArray(d.takes)) return null;
  if (ask < (TAKES_TAKEN.get(me) || 0)) return null;
  TAKES_TAKEN.set(me, ask);
  const prev = TAKES_KNOWN.get(me) || new Map();
  const partial = !!(d.next || d.more || d.cursor || d.truncated);
  const list = [];
  for (const t of d.takes) {
    if (!t || typeof t.ton_lock !== 'string') continue;
    if (typeof t.status === 'string') list.push(t);
    else if (prev.has(t.ton_lock)) list.push(prev.get(t.ton_lock));
  }
  if (partial) for (const [ton, t] of prev) if (!list.some(x => x.ton_lock === ton)) list.push(t);
  TAKES_KNOWN.set(me, new Map(list.map(t => [t.ton_lock, t])));
  return list;
}
// the confirmed list a wallet has now (its last accepted answer)
const knownTakes = me => Array.from((TAKES_KNOWN.get(me) || new Map()).values());
const waitingIn = list => list.filter(t => t.status === 'pending' && stillWaiting(t));
// Home's badge and Answer button and the notification queue, from one list.
// The server says a buyer no longer waits (listed with another status, its
// window closed, or left out of a complete list): those cards all go at
// once, from the screen and the queue, together with the badge and the
// button. Another wallet's cards are kept. Returns the buyers to announce.
function showWaiting(me, list){
  const waiting = waitingIn(list);
  badge(waiting.length);
  const fresh = waiting.filter(t => !SEEN.has(t.ton_lock));
  waiting.forEach(t => SEEN.add(t.ton_lock));
  const gone = [];
  for (const [ton, who] of ALERTED) {
    if (who !== me || waiting.some(t => t.ton_lock === ton)) continue;
    ALERTED.delete(ton);
    gone.push('gram:take:' + ton);
  }
  dismiss(gone, me);
  return fresh;
}
function badge(n){
  const el = $('#xc-gram-n');
  if (!el) return;
  el.textContent = n > 9 ? '9+' : String(n);
  el.hidden = !n;
  if (WAITING_N !== n) { WAITING_N = n; homeDeal(); }
}
function windowLeft(t){ return t.created + (POLICY ? POLICY.answer_window_sec : 900) - now(); }
const stillWaiting = t => windowLeft(t) > 0 && !mineFor(t.ton_lock).id;

// the card is the maker's: dropped once another wallet is open
function alertTake(t, me){
  ALERTED.set(t.ton_lock, me);
  notify({
    key: 'gram:take:' + t.ton_lock, kind: 'info', theme: 'gram', live: true, icon: 'GRAM',
    label: 'New buyer \u00b7 GRAM',
    title: human(t.lunc, 6) + ' LUNC for ' + human(t.gram, 9) + ' GRAM',
    text: () => 'Answer within ' + left(windowLeft(t)) + ', or the buyer\u2019s GRAM goes back and it counts as a miss.',
    // the maker's card: queued while another wallet is open, shown once
    // when the maker's wallet is back, if the buyer still waits (#77 review)
    wallet: me,
    valid: () => stillWaiting(t),
    actions: [{ label: 'Answer', primary: true, run: () => openDeal(t.ton_lock, true) }]
  });
}

// the Sell tab with this deal in view and marked; answer: open its sheet too
async function openDeal(ton, answer){
  if (!$('#st-gram').classList.contains('on')) go('gram');
  tab('sell');
  await load();
  let row = null;
  for (let k = 0; k < 20 && !row; k++) {
    row = document.querySelector('.gx-deal[data-ton="' + CSS.escape(ton) + '"]');
    if (!row) await new Promise(r => setTimeout(r, 250));
  }
  if (!row) { say('#gx-status', 'That deal is no longer waiting for you: it was answered, or its time ran out.'); return; }
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
  const t = TAKES.find(x => x.ton_lock === ton);
  if (answer && t && t.status === 'pending' && stillWaiting(t)) answerTake(t, row.querySelector('.gx-answer'));
}

async function watchTakes(){
  const me = addrOf();
  if (!me || !LABS || LOADING) return;
  // a hidden tab still follows a deal this device locked LUNC for, so the GRAM
  // is claimed with the relayer down (audit E2); without one it stays quiet
  if (document.hidden && !ownDeals([]).length) return;
  let d;
  const ask = ++TAKES_ASK;
  try { d = await api('/takes?maker=' + encodeURIComponent(me)); }
  catch (e) {
    // the Worker unreachable: this device's own locks are still followed (audit D1)
    if (addrOf() !== me) return;
    if (now() - LAST_SWEEP >= 60) { LAST_SWEEP = now(); resolveIds().then(() => checkFinished(ownDeals([]))); }
    return;
  }
  // an answer for a wallet that is no longer open is not drawn anywhere: not
  // on the card, the badge, the Sell tab or as a notification (#77 review)
  if (addrOf() !== me) return;
  // an answer without a list says nothing about the buyers: all kept
  if (!d || !Array.isArray(d.takes)) return;
  if (!POLICY) { try { await readRules(); } catch (e) {} }
  if (addrOf() !== me) return;
  const list = takeTakes(me, ask, d);
  if (!list) return;
  if (d.stats) TAKES_STATS.set(me, d.stats);
  const fresh = showWaiting(me, list);
  if ($('#st-gram').classList.contains('on')) { TAKES = list; drawTakes(TAKES, d.stats || {}); }
  else {
    // off the GRAM screen, answered deals are still seen through: a GRAM
    // left to release is claimed from here (audit round 3, A)
    const fin = finals();
    if (now() - LAST_SWEEP >= 60) {
      LAST_SWEEP = now();
      const takes = d.takes || [];
      resolveIds().then(() => { const own = ownDeals(takes); if (own.length) checkFinished(own); });
    }
  }
  fresh.forEach(t => alertTake(t, me));
}
let LAST_SWEEP = 0;

/* Opened from the bot's message: the button carries ?take=<TON lock>. Once
   the wallet is unlocked, go straight to that deal. */
const DEEP_TAKE = (function () { try { return new URLSearchParams(location.search).get('take'); } catch (e) { return null; } })();
let DEEP_DONE = false;
document.addEventListener('frontier:wallet', function () {
  if (!DEEP_TAKE || DEEP_DONE || !LABS) return;
  DEEP_DONE = true;
  SEEN.add(DEEP_TAKE);                  // the card would only repeat what the bot said
  setTimeout(() => openDeal(DEEP_TAKE, false), 300);
});
setInterval(watchTakes, 15000);
setTimeout(watchTakes, 3000);

/* ================= the buyer's side (stage 4) =================
   Buy LUNC with GRAM from an offer in the book:
   1. the wallet makes a 32-byte secret and keeps it on the device first;
   2. it builds the TON lock (gram-tonlock.js) and the buyer pays it from
      their own TON wallet through TON Connect;
   3. once the lock is open on TON, the take is announced to the Worker;
   4. when the seller answers, the wallet checks the seller's Terra lock on
      the chain (open, same hash, pays me, LUNC, enough after tax, time left)
      and only then hands the secret to the relayer, which claims the LUNC
      for me (no gas of my own) and the GRAM for the seller;
   5. if the seller never answers, after the TON lock's timeout "Get my GRAM
      back" sends the lock's free refund message.
   Nothing here needs the Terra key: a watch-only wallet can buy too. */
let BOOK = [];
let TC = null, TC_LOADING = null;
const CLAIM_MARGIN = NET.name === 'testnet' ? 300 : 3600;     // what the relayer needs left on the Terra lock
// Audit C011: the relayer refuses a first claim when the Terra lock has the
// margin or less left (core.mjs: timeout <= now + margin), so the secret is
// handed over only with more than the margin plus what the request needs to
// reach it and be checked: equality is refused here too, and no handoff is
// made that the relayer would refuse for time. Below it the buyer claims the
// LUNC themselves; a pair the relayer already holds is re-sent as before.
const HANDOFF_ALLOWANCE = 60;
function handoffLeft(timeout, allowance = HANDOFF_ALLOWANCE){ return Number(timeout) - now() > CLAIM_MARGIN + allowance; }
// A wallet's buys, by its address (audit C8): an answer that comes after the
// wallet was switched is written to the buys of the wallet that made the buy,
// and a record that would hold only a stage is never created.
function buysOf(a){ try { return JSON.parse(localStorage.getItem(gkOf('buys', a)) || '{}'); } catch (e) { return {}; } }
function saveBuyOf(a, id, v){
  const b = buysOf(a);
  if (!b[id] && !v.created) return null;
  b[id] = Object.assign(b[id] || {}, v);
  try { localStorage.setItem(gkOf('buys', a), JSON.stringify(b)); } catch (e) {}
  return b[id];
}
function buys(){ return buysOf(addrOf()); }
function saveBuy(id, v){ return saveBuyOf(addrOf(), id, v); }
// The relayer receives the buyer's secret. Only on testnet may a URL saved on
// this device replace the one pinned in gram-net.js; anywhere else the pinned
// one is used even if an old value is still in storage.
// The saved address is kept per network (fw:gram:relayer:<network>): the old
// key had none, so an address saved for one network was used on the other.
// The old key is no longer read.
const RELAYER_KEY = () => 'fw:gram:relayer:' + NET.name;
const relayerUrl = () => {
  const pinned = (NET.relayer || '').replace(/\/+$/, '');
  if (NET.name !== 'testnet') return pinned;
  try { return (localStorage.getItem(RELAYER_KEY()) || pinned).replace(/\/+$/, ''); } catch (e) { return pinned; }
};
// the rules as loaded, else the network's pinned ones, never zero (audit C6)
const tipOf = (gram, p = POLICY || NET.policy || {}) => { const fee = gram * BigInt(p.fee_bps || 0) / 10000n; const min = BigInt(p.min_tip || 5000000); return fee > min ? fee : min; };
const RESERVE_NANO = 50000000n;

/* ---------- tabs ---------- */
function tab(name){
  document.querySelectorAll('.gx-tab').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $('#gx-pane-buy').hidden = name !== 'buy';
  $('#gx-pane-sell').hidden = name !== 'sell';
  try { localStorage.setItem('fw:gram:tab', name); } catch (e) {}
}
document.querySelectorAll('.gx-tab').forEach(b => b.addEventListener('click', () => tab(b.dataset.tab)));
try { tab(localStorage.getItem('fw:gram:tab') || 'buy'); } catch (e) { tab('buy'); }

/* ---------- TON Connect ---------- */
function loadTonConnect(){
  if (TC) return Promise.resolve(TC);
  if (TC_LOADING) return TC_LOADING;
  TC_LOADING = new Promise(function (resolve, reject) {
    const sc = document.createElement('script');
    sc.src = NET.tonConnectScript;
    sc.onload = function () {
      try {
        const base = location.origin + location.pathname.replace(/[^/]*$/, '');
        const opts = { manifestUrl: base + 'tonconnect-manifest.json' };
        if (NET.twaReturnUrl) opts.actionsConfiguration = { twaReturnUrl: NET.twaReturnUrl };
        TC = new window.TON_CONNECT_UI.TonConnectUI(opts);
        TC.onStatusChange(showWallet);
        TC.connectionRestored.then(() => showWallet(TC.wallet));
        resolve(TC);
      } catch (e) { reject(e); }
    };
    sc.onerror = () => reject(new Error('TON Connect could not be loaded'));
    document.head.appendChild(sc);
  });
  return TC_LOADING;
}
function tonAccount(){ return TC && TC.wallet && TC.wallet.account || null; }
function showWallet(w){
  const a = w && w.account;
  $('#gx-tc-name').textContent = a ? ((w.device && w.device.appName) || 'TON wallet') + ' connected' : 'TON wallet';
  $('#gx-tc-addr').textContent = a ? (a.address.slice(0, 8) + '\u2026' + a.address.slice(-6) +
    (a.chain !== NET.tonChain ? ' \u00b7 switch it to ' + (NET.tonChain === '-3' ? 'testnet' : 'mainnet') : '')) : 'Pays the GRAM. Not connected.';
  $('#gx-tc-btn').textContent = a ? 'Disconnect' : 'Connect';
}
$('#gx-tc-btn').addEventListener('click', async function(){
  try {
    const tc = await loadTonConnect();
    if (tc.wallet) await tc.disconnect(); else await tc.openModal();
  } catch (e) { say('#gx-status', String(e.message || e), true); }
});
// restore a connection made earlier, without loading the library for nobody
try { if (localStorage.getItem('ton-connect-storage_bridge-connection')) loadTonConnect().catch(() => {}); } catch (e) {}

/* ---------- the book ---------- */
function drawBook(){
  const box = $('#gx-book');
  const list = BOOK.slice().sort((a, b) => (BigInt(a.price) < BigInt(b.price) ? -1 : 1));
  $('#gx-book-n').textContent = list.length ? list.length + ' live' : '';
  if (!list.length) { repaint(box, '<div class="gx-none sx-empty"><b>No offers yet</b><span>Want to sell LUNC? Publish an offer, and Frontier tells you when a buyer comes.</span><button class="btn solid sx-make" type="button">Create an offer</button></div>'); return; }
  repaint(box, list.map(function (o, k) {
    // numbers only: the Worker's data never reaches the page as markup (audit round 3, B2)
    const st = o.maker_stats || {};
    const ans = Math.max(0, Math.floor(Number(st.answered) || 0)), miss = Math.max(0, Math.floor(Number(st.unanswered) || 0));
    const rec = (ans || miss) ? ans + ' of ' + (ans + miss) + ' answered' : 'new seller';
    return '<div class="gx-item gx-offer sx-offer">' +
      '<div class="gx-l">' + (k === 0 && list.length > 1 ? '<u class="sx-best">Best price</u>' : '') +
        '<b class="sx-price" data-no-i18n>' + Math.round(1e15 / Number(o.price)).toLocaleString('en-US') + '</b><em>LUNC per 1 GRAM</em>' +
        '<div class="sx-meta"><strong data-no-i18n>' + human(o.min_lunc, 6) + ' - ' + human(o.max_lunc, 6) + ' LUNC</strong>' +
        '<span>' + rec + '</span></div></div>' +
      '<button class="btn solid gx-answer gx-buy-btn" type="button" data-id="' + esc(o.id) + '">Buy</button>' +
    '</div>';
  }).join(''));
  paintIcons(box);
}
$('#gx-book').addEventListener('click', function(e){
  const b = e.target.closest('.gx-buy-btn');
  if (!b) return;
  const o = BOOK.find(x => x.id === b.dataset.id);
  if (o) openBuy(o);
});

/* ---------- the buy box ---------- */
// Its figures are in the separators of the language, like the amount typed in
// it; another language writes them again from base units (#125 follow-up, as
// the USDT form does since #123).
let BUYING = null, PAYING = false;
const amt = (raw, d) => formatRaw(String(raw), d, currentLang());
let FORM_LANG = '', TYPED = null, UNCLEAR = '';
// BB_MSG: the message under Pay as written here, in English (the page may show
// its translation); FORM_MSG: the one the form itself last gave (quote())
let BB_MSG = { text: '', bad: false }, FORM_MSG = '';
function bbSay(text, bad){ BB_MSG = { text: text || '', bad: !!bad }; say('#gx-bb-msg', text, bad); }
function offerHead(o){
  FORM_LANG = currentLang();
  $('#gx-bb-rate').textContent = '1 GRAM = ' + amt(Math.round(1e15 / Number(o.price)), 0) + ' LUNC';
  $('#gx-bb-range').textContent = 'From ' + amt(o.min_lunc, 6) + ' to ' + amt(o.max_lunc, 6) + ' LUNC';
}
function relangForm(){
  // during a payment the form shows what is being paid; it follows afterwards
  if (!BUYING || PAYING || FORM_LANG === currentLang()) return;
  redrawForm();
}
// The limits, the amount, the total, Pay and the message, all from the amount
// in the field now: after another language, and after every payment that ended
// without paying (#128 review: Pay came back on over an older total)
function redrawForm(){
  const f = $('#gx-bb-lunc'), t = TYPED && TYPED.text === f.value.trim() ? TYPED : null;
  offerHead(BUYING);
  if (t && t.raw !== null) f.value = formatRaw(t.raw, 6, currentLang(), { group: false });
  // a text that could mean two numbers stays a question until it is edited
  else if (t && t.unclear) UNCLEAR = t.text;
  const was = BB_MSG, own = was.text === FORM_MSG;
  quote();
  // a message about a payment stays
  if (was.text && !own && !BB_MSG.text) bbSay(was.text, was.bad);
}
document.addEventListener('frontier:lang', relangForm);
function openBuy(o){
  if (PAYING) return;
  BUYING = o;
  TYPED = null; UNCLEAR = '';
  offerHead(o);
  $('#gx-bb-lunc').value = formatRaw(String(o.min_lunc), 6, currentLang(), { group: false });
  $('#gx-buybox').hidden = false;
  quote();
  $('#gx-buybox').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('#gx-bb-x').addEventListener('click', () => { $('#gx-buybox').hidden = true; BUYING = null; });
$('#gx-bb-max').addEventListener('click', () => { if (BUYING && !PAYING) { UNCLEAR = ''; $('#gx-bb-lunc').value = formatRaw(String(BUYING.max_lunc), 6, currentLang(), { group: false }); quote(); } });
$('#gx-bb-lunc').addEventListener('input', () => { UNCLEAR = ''; quote(); });
function buyTerms(){
  const o = BUYING;
  if (!o) return null;
  let lunc, bad = '';
  const text = $('#gx-bb-lunc').value.trim();
  if (UNCLEAR && UNCLEAR === text) {
    // the same question as amount.js asks, with this language's decimal
    const whole = text.replace(/[^0-9]/g, ''), part = formatRaw(whole, 3, currentLang(), { group: false });
    lunc = 0n; bad = 'This could mean ' + whole + ' or ' + part + '. Enter ' + whole + ' for the whole number or ' + part + ' for the decimal amount.';
  } else if (TYPED && TYPED.raw !== null && TYPED.text === text && FORM_LANG && FORM_LANG !== currentLang()) {
    lunc = BigInt(TYPED.raw);                // still written in the form's own language
  } else {
    UNCLEAR = '';
    try { lunc = BigInt(toRaw(text, 6)); TYPED = { text: text, raw: String(lunc) }; }
    catch (e) { lunc = 0n; TYPED = { text: text, raw: null, unclear: e.code === 'ambiguous' }; if (e.code && e.code !== 'empty') bad = e.message; }
  }
  const gram = gramFor(lunc, BigInt(o.price));
  const tip = tipOf(gram);
  const err = bad ? bad : !(lunc > 0n) ? 'Enter how much LUNC you want.'
    : lunc < BigInt(o.min_lunc) ? 'This seller sells from ' + amt(o.min_lunc, 6) + ' LUNC.'
    : lunc > BigInt(o.max_lunc) ? 'This seller has ' + amt(o.max_lunc, 6) + ' LUNC available.'
    : dealErr(gram) || openErr();
  return { o: o, lunc: lunc, gram: gram, tip: tip, err: err };
}
function quote(){
  if (PAYING) return;
  const q = buyTerms();
  if (!q) return;
  $('#gx-bb-sum').innerHTML =
    '<div><span>You pay</span><b>' + amt(q.gram + q.tip + RESERVE_NANO, 9) + ' GRAM</b></div>' +
    '<div><span>Price</span><b>' + amt(q.gram, 9) + ' GRAM</b></div>' +
    // the Terms (section 5) call it the service fee and promise its
    // recipient is shown: the treasury address pinned in gram-net.js
    '<div><span>Service fee</span><b>' + amt(q.tip, 9) + ' GRAM</b></div>' +
    '<div><span>Fee goes to</span><b title="' + esc(feeTo()) + '">Delfos Hub treasury ' + esc(shortAddr(feeTo())) + '</b></div>' +
    '<div><span>TON network reserve</span><b>' + amt(RESERVE_NANO, 9) + ' GRAM</b></div>' +
    '<div><span>You receive</span><b>' + (q.lunc > 0n ? amt(q.lunc, 6) : '0') + ' LUNC, no gas needed when the relayer claims</b></div>';
  FORM_MSG = q.err || (relayerUrl() ? '' : 'No relayer address is set (bottom of the Buy tab).');
  bbSay(FORM_MSG, !!q.err);
  $('#gx-bb-pay').disabled = !!q.err || !relayerUrl();
}

const toHex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
async function sha256hex(u){ return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', u))); }

$('#gx-bb-pay').addEventListener('click', async function(){
  const q = buyTerms();
  if (!q || q.err) return;
  const me = addrOf();
  if (!me) { bbSay('Open a wallet first.', true); return; }
  if (PAYING) return;
  // the amount in the field is the one being paid until this ends
  const btn = this, field = $('#gx-bb-lunc'); btn.disabled = true; PAYING = true; field.readOnly = true;
  let id = null;
  try {
    if (!(await needTerms())) { bbSay('Accept the Terms of Use to buy.', true); return; }
    const tc = await loadTonConnect();
    if (!tc.wallet) { await tc.openModal(); bbSay('Connect your TON wallet, then press Pay again.'); return; }
    const acc = tonAccount();
    if (acc.chain !== NET.tonChain) { bbSay('Your TON wallet is on the wrong network: switch it to ' + (NET.tonChain === '-3' ? 'testnet' : 'mainnet') + '.', true); return; }
    const policy = POLICY || await readRules();
    if (!policy) { bbSay(POLICY_ERR || 'The swap rules could not be loaded. Try again in a minute.', true); return; }
    if (policy.paused) { bbSay(pausedMsg(policy.paused), true); load(); return; }
    // the fee from the rules just loaded, not from the quote drawn before them (audit C6)
    const tip = tipOf(q.gram, policy);
    // the offer as it stands now, not as the book showed it (audit round 3, D2)
    let fresh;
    try { fresh = await api('/offers/' + encodeURIComponent(q.o.id)); }
    catch (e) {
      if (e.status === 404) { bbSay('This offer is no longer available. Pick another one.', true); load(); }
      else bbSay('The offer could not be checked just now. Try again in a moment.', true);
      return;
    }
    if (fresh.paused) { bbSay(pausedMsg(fresh.paused), true); load(); return; }
    // the lock's timeout is worked out from this device's clock: one far off
    // would pay a lock the offers service refuses (audit C4)
    // 5 min: the TON wallet takes the payment for 6 min (validUntil), so a
    // clock further off could never pay (audit E, info)
    if (fresh.server_time && Math.abs(now() - Number(fresh.server_time)) > 300) {
      bbSay('This device\u2019s clock is ' + Math.round(Math.abs(now() - Number(fresh.server_time)) / 60) + ' min off. Set the time to automatic and try again.', true);
      return;
    }
    // held after an unclaimed answer (E1): told here, before anything is paid,
    // also in the flow without an intent, which would meet it only at the
    // announcement with the GRAM already locked (Pablo, #73)
    let hold;
    try { hold = await api('/holds/' + encodeURIComponent(me)); }
    catch (e) { bbSay('The offers service could not be reached just now. Try again in a moment.', true); return; }
    if (Number(hold && hold.hold_until) > now()) {
      bbSay('This address left a seller\u2019s LUNC unclaimed after an answer, so it can buy again from ' +
        new Date(Number(hold.hold_until) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) +
        '. If that was outside your control, contact support (Terms, section 11).', true);
      return;
    }
    if (!fresh.live) { bbSay('This offer was cancelled or is no longer shown to buyers. Pick another one.', true); load(); return; }
    if (fresh.price !== q.o.price || fresh.maker_ton !== q.o.maker_ton) { bbSay('The seller changed this offer. Check it again before paying.', true); load(); return; }
    if (BigInt(fresh.remaining_lunc) < q.lunc || BigInt(fresh.min_lunc) > q.lunc || Number(fresh.expires) < now() + policy.answer_window_sec) {
      bbSay('This offer cannot take ' + amt(q.lunc, 6) + ' LUNC any more (taken by someone else, or ending soon).', true); load(); return;
    }
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const hash = await sha256hex(secret);
    const terms = {
      hash: hash, amount: q.gram, tip: tip,
      timeout: now() + policy.min_ton_left_sec + ANNOUNCE_SEC,
      takerRef: await takeRefOf(me, q.o.id, q.lunc),
      recipient: tonRaw(q.o.maker_ton), refundTo: tonRaw(acc.address), relayer: tonRaw(policy.tip_address)
    };
    const lock = await buildLock(NET.tonCode, terms, { testOnly: NET.tonChain === '-3' });
    if (lock.codeHash !== String(NET.tonCodeHash).toUpperCase()) throw new Error('the lock code in this wallet does not match the audited one');
    id = lock.raw;
    // the secret is kept BEFORE any GRAM moves: without it the LUNC could not be claimed
    saveBuyOf(me, id, { offerId: q.o.id, lunc: String(q.lunc), gram: String(q.gram), tip: String(tip), secret: toHex(secret), hash: hash,
                  timeout: terms.timeout, address: lock.address, stage: 'paying', created: now() });
    // read it back: a browser that refuses to store (private window, storage
    // full or blocked) would otherwise lose the secret when the page closes
    const kept = buysOf(me)[id];
    if (!kept || kept.secret !== toHex(secret) || kept.address !== lock.address) {
      bbSay('Frontier could not save the swap details on this device. No payment was made. Try again. A private browser window does not keep data.', true);
      return;
    }
    // R4-B1: register the take before paying, so the Worker announces it when
    // the lock shows up on TON, even if this page is never opened again. A full
    // cap or the rate limit (intents_full, rate_limited), a Worker
    // without intents, or a session that cannot sign falls back to the old
    // flow: pay, then announce on return. Any other refusal stops here, before
    // any GRAM moves (Pablo, #67).
    if (policy.intent_ttl_sec && S.MNEMONIC) {
      bbSay('Registering your buy');
      try {
        const intent = JSON.stringify({ type: 'htlc-take-intent', v: 1, network: NET.name, offer_id: q.o.id,
          ton_lock: id, taker_terra: me, lunc: String(q.lunc), ts: now() });
        await api('/intents', await signArbitrary(S.MNEMONIC, me, intent));
        saveBuyOf(me, id, { intent: true });
      } catch (e) {
        // only these two: any other refusal, a 429 among them (the buyer's
        // pending-takes limit), would also refuse the take after paying
        if (!(e && (e.code === 'intents_full' || e.code === 'rate_limited'))) {
          saveBuyOf(me, id, { stage: 'cancelled' });
          bbSay(e && (e.code === 'gram_paused' || /^the chain's burn tax is now /.test(e.message)) ? pausedMsg(e.message) : (e && e.message ? e.message : String(e)) + ' Nothing was paid.', true);
          load();
          return;
        }
        // the old flow: nothing to do now, the take is announced on return
      }
    }
    bbSay('Confirm the payment in your TON wallet');
    // after validUntil the payment can no longer land, so the chain gives a
    // sure answer then even if the wallet's answer is lost (audit round 3, D1)
    const validUntil = now() + 360;
    saveBuyOf(me, id, { validUntil: validUntil });
    await tc.sendTransaction({ validUntil: validUntil, network: NET.tonChain,
      messages: [{ address: lock.address, amount: String(lock.value), stateInit: lock.stateInit, payload: lock.payload }] });
    saveBuyOf(me, id, { stage: 'sent' });
    $('#gx-buybox').hidden = true; BUYING = null;
    say('#gx-status', '');
    buzz('success');
    drawBuys();
    watchBuys();
    load();
  } catch (e) {
    const m = String(e && e.message || e);
    const rejected = /reject|declin|cancel/i.test(m) || (e && /UserRejects/.test(e.name || ''));
    if (id && buys()[id] && buys()[id].stage === 'paying') {
      // refused in the TON wallet: nothing was signed. Any other failure (a
      // lost answer, the app closed meanwhile) is settled by reading the
      // chain: the buy stays 'paying' and watchBuys looks the lock up.
      if (rejected) saveBuyOf(me, id, { stage: 'cancelled' });
      else { drawBuys(); watchBuys(); }
    }
    bbSay(rejected ? 'Payment cancelled in the TON wallet. Nothing was sent.'
      : 'No clear answer from the TON wallet. This wallet is checking on TON whether the payment went through.', !rejected);
  } finally {
    btn.disabled = false; PAYING = false; field.readOnly = false;
    if (BUYING) redrawForm();                // also in a language chosen meanwhile
  }
});

/* ---------- my buys ----------
   The newest buy in progress gets a large card at the top of the Buy tab:
   big steps with the current one animated, what is happening now in plain
   words, and any problem (the relayer not reachable, the seller's lock not
   passing the check) with what to do. A finished buy shows a final card
   until it is closed. Other buys in progress are listed below it. */
const BUY_STEP = { paying: 0, sent: 0, announced: 1, unanswered: 1, claiming: 2, refunding: 1 };
const STEP_NAMES = ['You lock GRAM', 'Seller locks LUNC', 'You receive LUNC'];
// A phone (and Telegram minimized) may freeze a page in the background; a
// desktop browser keeps a background tab running about once a minute (Pablo, E2)
const KEEP_OPEN = ' (on a phone, keep it on screen; on a computer, a background tab is fine)';
// the last moment the take can still be announced: the Worker wants the TON
// lock to have min_ton_left left, and this device's clock may be 2 min off
function announceBy(b){
  if (!POLICY || !b.timeout) return '';
  const t = Number(b.timeout) - POLICY.min_ton_left_sec - 120;
  return t > now() ? ', or come back before ' + new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}
const LIVE = ['paying', 'sent', 'announced', 'claiming', 'refunding', 'unanswered'];
function buyLine(b){
  const late = b.stage === 'unanswered' && passed(b.timeout);
  if (b.stage === 'paying') return (b.validUntil && now() > b.validUntil) ? 'Checking on TON whether your payment went through.' : 'Confirm the payment in your TON wallet. If you already did, this wallet finds it on TON by itself.';
  if (b.stage === 'sent') return b.intent
    ? 'Your GRAM is on its way into the lock on TON. The seller is told as soon as it lands. Keep Frontier open until the LUNC arrives' + KEEP_OPEN + ': it finishes the swap once the seller has locked.'
    : 'Your GRAM is on its way into the lock on TON. Usually under a minute. Keep this page open' + announceBy(b) + ', so the seller is told, then until the LUNC arrives.';
  if (b.stage === 'announced') return 'The seller has been told. Waiting for them to lock your LUNC (up to ' + left(Math.max(0, (POLICY ? POLICY.answer_window_sec : 900))) + '). Keep Frontier open meanwhile' + KEEP_OPEN + ': it hands the secret to the relayer once it has checked the seller\u2019s lock.';
  // kept back, too close to the end: nobody claims for the buyer, and problemOf says what to do (#148 review)
  if (b.stage === 'claiming') return 'The seller locked your LUNC and this wallet checked it \u2713.' + (b.claimWhy === 'late' && !b.handed ? '' : ' The relayer is claiming it for you now.');
  if (b.stage === 'unanswered') return 'The seller did not answer. ' + (!late && now() >= b.timeout ? TIME_TEXT : 'Your GRAM can come back ' + (late ? 'now.' : 'in ' + left(b.timeout - now()) + '.'));
  if (b.stage === 'refunding') return 'Refund sent. The GRAM comes back to your TON wallet in a minute.';
  return b.stage;
}
function stepsHtml(step, big){
  return '<div class="gx-steps' + (big ? ' big' : '') + '">' + STEP_NAMES.map((n, k) =>
    '<span class="' + (k < step ? 'ok' : k === step ? 'now' : '') + '">' + n + '</span>').join('') + '</div>';
}
function problemHtml(id, b){
  const text = problemOf(id, b);
  if (!text) return '';
  // only on testnet can the relayer address be changed (Pablo, first mainnet buy)
  const fix = NET.name === 'testnet' && text.indexOf('relayer') >= 0 ? ' <button class="gx-link gx-relay-fix" type="button">change relayer</button>' : '';
  return '<div class="gx-problem">' + esc(text) + fix + '</div>';
}
// Whether the buyer's own claim is still offered: a claim too close to the
// end can land late and still publish the secret, so the button goes at half
// the claim margin (30 min on mainnet, 2 min 30 s on testnet), on the
// chain's clock once known (audit E8): now() already goes by it (clock.js), as
// the last check before signing does. The messages use the same cut (DEC13).
// At exactly the limit it is over, as on USDT and as at the signature (#147 review 3).
const TIME_TEXT = 'Checking how much time is left\u2026';
const inDoubt = timeout => doubt(Number(timeout) - CLAIM_MARGIN / 2);
function selfClaimOpen(timeout){
  return Number(timeout) - now() > CLAIM_MARGIN / 2;
}
// What the buyer reads when the relayer cannot take the claim (audit C011,
// team decision DEC13 of 21 Dec 2026): "claim yourself" only while the
// button is there; past it, that the LUNC can no longer be claimed safely and
// when the GRAM comes back, with the next action.
// a wallet that cannot sign here has no button either: it is told how to get one, and by when (#119 review)
const watchClaimText = timeout => 'This wallet is watch-only here and cannot sign the claim. To claim the LUNC, import its recovery phrase on this device before ' +
  new Date((Number(timeout) - CLAIM_MARGIN / 2) * 1000).toLocaleString() + '.';
const gramBackText = b => ' after the TON lock ends' + (b && b.timeout ? ' (' + new Date(Number(b.timeout) * 1000).toLocaleString() + ')' : '');
// buys whose seller's lock could not be read on the last round (this session only)
const UNREAD = new Set();
const UNREAD_TEXT = 'The seller\u2019s lock could not be read just now, so this still needs confirmation. Frontier reads it again in a few seconds.';
function lateClaimText(b, timeout, withheld){
  if (selfClaimOpen(timeout) && !canSign()) return watchClaimText(timeout) + ' Otherwise your GRAM comes back' + gramBackText(b) + '.';
  if (selfClaimOpen(timeout)) return withheld
    ? 'The relayer kept the secret back: a lock is too close to its end to claim safely. Claim the LUNC yourself now.'
    : 'The seller\u2019s lock ends too soon for the relayer to claim in time. The secret stays here: claim the LUNC yourself now.';
  return 'The seller\u2019s lock ends too soon to claim the LUNC safely, so nothing is claimed and the secret stays here. Your GRAM comes back' + gramBackText(b) + ': Frontier then shows \u201cGet my GRAM back\u201d.';
}
function relayerDownText(b, timeout){
  return 'The relayer is not reachable at ' + relayerUrl() + (NET.name === 'testnet' ? '. Check its address (change relayer).' : '. Frontier keeps trying.') +
    (!selfClaimOpen(timeout) ? ' It is too late to claim the LUNC yourself safely. If it is not claimed, your GRAM comes back' + gramBackText(b) + '.'
      : canSign() ? ' If it stays down, claim the LUNC yourself when the button appears.'
      : ' ' + watchClaimText(timeout) + ' If it is not claimed, your GRAM comes back' + gramBackText(b) + '.');
}
// What a card says about a claim in progress is worked out again at every
// drawing, from the reason kept (claimWhy) and the same check as the button.
// The saved text alone outlived the button when a round could not read the
// lock: "claim yourself now" with no button left (#119 review 2). A record
// saved before claimWhy existed is known by its words.
function problemOf(id, b){
  if (b.stage !== 'claiming') return b.problem || '';
  const why = b.claimWhy || (/claim the LUNC yourself (now|when)/.test(b.problem || '') ? 'late' : '');
  if (why && b.terraTimeout && inDoubt(b.terraTimeout)) return '';           // its words depend on the time: TIME_TEXT stands in their place
  let text = why && b.terraTimeout ? (why === 'down' ? relayerDownText(b, b.terraTimeout) : lateClaimText(b, b.terraTimeout, why === 'withheld')) : b.problem || '';
  if (why === 'down' && /<button/.test(selfClaimBtn(id, b))) text = text.replace(' If it stays down, claim the LUNC yourself when the button appears.', ' You can claim the LUNC yourself now.');      // the button is there
  return UNREAD.has(id) ? (text ? text + ' ' : '') + UNREAD_TEXT : text;
}
// the relayer is late: the buyer can claim the LUNC with this wallet's own key
// (it needs a little LUNC for gas), while there is time left
function selfClaimBtn(id, b){
  if (b.stage !== 'claiming' || !b.terraTimeout) return '';
  const leftSec = b.terraTimeout - now();
  const late = now() - (b.since || now()) > 180 || leftSec < 2 * CLAIM_MARGIN;
  // not decided before the chain's time is known (audit E12, B02): asked for now,
  // for a watch-only wallet too, whose guidance waits for it (#140 review)
  if (inDoubt(b.terraTimeout)) { chainSkew().catch(() => {}); return late ? '<p class="gx-hint">' + TIME_TEXT + '</p>' : ''; }
  if (!canSign() || !late || !selfClaimOpen(b.terraTimeout)) return '';
  return '<button class="btn solid gx-selfclaim" type="button" data-id="' + esc(id) + '">Claim the LUNC myself</button>' +
    '<p class="gx-hint">The relayer has not claimed yet. Claiming yourself costs up to ' + human(BigInt(CLAIM_FEE_MAX), 6) + ' LUNC for gas' + (BAL !== null && BAL < BigInt(CLAIM_FEE_MAX) ? ' - you have less than that on ' + NET.chain : '') + '.</p>';
}
// the ceiling for the buyer's own claim, per network (gram-net.js): 400k gas
// was below what a mainnet claim costs, so it was refused every time
const CLAIM_FEE_MAX = Math.ceil((NET.claim_gas_max || 400000) * 28.325);
async function selfClaim(id){
  const b = buys()[id], me = addrOf();
  if (!b || !b.terraLockId) return;
  // pressed on a list drawn before the limit: no PIN for a claim that can only be refused, as on USDT
  if (b.terraTimeout && !selfClaimOpen(b.terraTimeout)) { drawBuys(); throw new Error(lateClaimText(b, b.terraTimeout)); }
  const step = { contract: NET.htlc, msg: { claim: { id: b.terraLockId, secret: b.secret } }, funds: [] };
  try {
    // No simulation before the consent: the claim carries the secret, and a
    // simulation would send it to the LCD before the buyer agreed (Pablo,
    // round 4). The consent shows a ceiling; sendSwap simulates when sending,
    // after the lock is read again, and refuses a fee above it.
    // sendSwap lets a fee through up to 1.25x the reviewed one: the reviewed
    // fee is the ceiling / 1.25, so the ceiling shown is the one that holds
    const fee = Math.floor(CLAIM_FEE_MAX / 1.25);
    await consent('Claim your LUNC', [['Terra lock', '#' + b.terraLockId], ['You receive', human(b.lunc, 6) + ' LUNC'],
      ['Network fee', 'at most ' + human(BigInt(CLAIM_FEE_MAX), 6) + ' LUNC']],
      JSON.stringify({ claim: { id: b.terraLockId, secret: '(hidden: the secret kept on this device)' } }),
      async function (m, st) {
        st(0);
        // the sheet may have stayed open a while: the lock is read again now,
        // right before signing (audit round 4, B2)
        const l = await terraLockRead(b.terraLockId);
        if (!l || l.status !== 'open') throw new Error('the seller\u2019s lock is no longer open. Nothing was signed.');
        // a device clock far behind would publish the secret in a claim that fails (audit E8)
        // once now, and once more after the fee is worked out, right before signing:
        // the chains' time read again, as the device can sleep and have its clock
        // set in between with nothing to show for it (#142 review)
        const lastCheck = async () => {
          const end = Number(l.timeout) - CLAIM_MARGIN / 2, clk = await clockProblem(true, id);
          if (clk) throw new Error(clockHeld(clk, end));
          await readRef();
          if (addrOf() !== me) throw new Error('the open Terra account changed during the review. Nothing was signed.');
          const over = 'too close to the end of the seller\u2019s lock to claim safely now. Nothing was signed.';
          if (Number(l.timeout) - now() <= CLAIM_MARGIN / 2) throw new Error(over);
          // the device slept, or its clock was set, with this sheet open (#140 review 3)
          const held = heldBy(end, over);
          if (held) throw new Error(held);
        };
        newRef();
        await lastCheck();
        let r;
        try { r = await sendSwap(me, [step], m, NET, '', fee, undefined, lastCheck); }
        catch (e) {
          // checkFee words it against the reviewed fee (the ceiling / 1.25);
          // this sheet showed the ceiling (Pablo, #61)
          if (/shown in the review/.test(String(e && e.message))) {
            throw new Error('the network fee is now above the ' + human(BigInt(CLAIM_FEE_MAX), 6) + ' LUNC ceiling shown. Nothing was signed; try again in a minute.');
          }
          throw e;
        }
        // the route is this wallet's own claim, whatever the receipt says yet (audit C015)
        saveBuy(id, { claimRoute: 'self', claimTx: r.hash, claimFeeCeiling: String(CLAIM_FEE_MAX) });
        st(1);
        const res = await r.wait();
        if (!res) throw new Error('the claim was sent but is not confirmed yet (tx ' + r.hash.slice(0, 10) + '\u2026). It usually lands within a minute.');
        if (res.tx) saveBuy(id, receiptFields(receiptOf(res), addrOf()));
      },
      'A transaction: it claims the LUNC locked for you, revealing the secret on ' + NET.chain + '. With it the GRAM is then released to the seller.', {
        steps: ['Sending the claim', 'Waiting for the block'],
        done: () => ({ title: 'LUNC claimed', text: human(b.lunc, 6) + ' LUNC is on your address. The GRAM is released to the seller next.' })
      });
    // so that the relayer releases the seller's GRAM too (audit round 3, A)
    relayerWatch(id, b.terraLockId);
  } catch (e) { /* cancelled, or explained in the sheet */ }
  watchBuys();
}

function refundBtn(id, b){
  const late = ['unanswered', 'announced', 'sent', 'refunding', 'claiming'].includes(b.stage) && lockOver(b.timeout, id);
  // refunding and claiming too: a refund that never landed, a claim stuck on an
  // unreadable node, both past the TON timeout (audit C3)
  return (late && ['unanswered', 'announced', 'sent', 'refunding', 'claiming'].includes(b.stage))
    ? '<button class="btn solid gx-refund" type="button" data-id="' + esc(id) + '">Get my GRAM back</button>' : '';
}
function drawBuys(){
  const box = $('#gx-buys'), hero = $('#gx-hero');
  // a record with no amounts is not a buy (audit C8)
  const all = Object.entries(buys()).filter(([, b]) => b && b.lunc && b.gram);
  const live = all.filter(([, b]) => LIVE.includes(b.stage)).sort((a, b) => b[1].created - a[1].created);
  const doneNew = all.filter(([, b]) => b.stage === 'done' && !b.seen).sort((a, b) => b[1].created - a[1].created)[0];
  // the hero: a finished buy not yet closed, else the newest one in progress
  if (doneNew) {
    const [id, b] = doneNew;
    hero.className = 'gx-hero done';
    hero.innerHTML =
      '<div class="gx-hero-top"><span class="xc-ico gx-deal-ico">' + iconHTML({ sym: 'LUNC' }) + '</span><span>Purchase complete</span></div>' +
      '<b class="gx-hero-big">+' + human(b.lunc, 6) + ' LUNC</b>' +
      '<p>Received on your Frontier address for ' + human(b.gram, 9) + ' GRAM.</p>' +
      // who paid the claim's gas, from its receipt (audit C015)
      '<p class="gx-gas">' + esc(gasLine(b)) + '</p>' +
      // the seller's side, as TON says it (audit C014)
      '<p>' + (b.sellerPaid === true ? 'The seller got the GRAM \u2713 (claimed on TON).'
        : b.sellerPaid === false ? 'The seller has not received the GRAM.'
        : b.sellerPaid === 'unconfirmed' ? 'The seller\u2019s GRAM is not confirmed: Frontier stopped checking TON a day after the lock\u2019s timeout without seeing it claimed.'
        : 'The seller\u2019s GRAM: Frontier is checking TON for its claim.') + '</p>' +
      problemHtml(id, b) +
      stepsHtml(3, true) +
      '<div class="gx-hero-links"><a href="' + NET.tonExplorer + esc(b.address) + '" target="_blank" rel="noopener">GRAM lock on TON</a>' +
      '<a href="' + NET.terraExplorer.replace(/tx\/$/, 'address/') + esc(addrOf()) + '" target="_blank" rel="noopener">Your LUNC on ' + NET.chain + '</a></div>' +
      '<button class="dust gx-hero-close" type="button" data-id="' + esc(id) + '">Close</button>';
    hero.hidden = false;
  } else if (live.length) {
    const [id, b] = live[0];
    hero.className = 'gx-hero';
    hero.innerHTML =
      '<div class="gx-hero-top"><span class="xc-ico gx-deal-ico">' + iconHTML({ sym: 'GRAM' }) + iconHTML({ sym: 'LUNC' }) + '</span><span>Buying</span></div>' +
      '<b class="gx-hero-big">' + human(b.lunc, 6) + ' LUNC</b>' +
      '<p class="gx-hero-sub">for ' + human(b.gram, 9) + ' GRAM</p>' +
      stepsHtml(BUY_STEP[b.stage] ?? 1, true) +
      '<p>' + buyLine(b) + '</p>' + problemHtml(id, b) + selfClaimBtn(id, b) + refundBtn(id, b);
    hero.hidden = false;
  } else hero.hidden = true;
  paintIcons(hero);
  // the rest of the buys in progress, small
  const rest = live.slice(doneNew ? 0 : 1);
  $('#gx-buys-head').hidden = !rest.length;
  box.innerHTML = rest.map(([id, b]) =>
    '<div class="gx-item gx-deal">' +
      '<span class="xc-ico gx-deal-ico">' + iconHTML({ sym: 'GRAM' }) + iconHTML({ sym: 'LUNC' }) + '</span>' +
      '<div class="gx-l"><b>' + human(b.lunc, 6) + ' LUNC</b> for ' + human(b.gram, 9) + ' GRAM<span>' + buyLine(b) + '</span>' +
        stepsHtml(BUY_STEP[b.stage] ?? 1) + problemHtml(id, b) + selfClaimBtn(id, b) + '</div>' + refundBtn(id, b) +
    '</div>').join('');
  paintIcons(box);
}
['#gx-buys', '#gx-hero'].forEach(function (sel) {
  $(sel).addEventListener('click', function (e) {
    const sc = e.target.closest('.gx-selfclaim');
    if (sc) { sc.disabled = true; selfClaim(sc.dataset.id).catch(err => { if (err && err.message !== 'cancelled') say('#gx-status', String(err.message || err), true); sc.disabled = false; }); return; }
    const c = e.target.closest('.gx-hero-close');
    if (c) { saveBuy(c.dataset.id, { seen: true }); drawBuys(); return; }
    if (e.target.closest('.gx-relay-fix')) $('#gx-relay-edit').click();
  });
});

async function onRefund(e){
  const b = e.target.closest('.gx-refund');
  if (!b) return;
  b.disabled = true;
  const me = addrOf(), id = b.dataset.id;
  try {
    if (!await provenOver((buys()[id] || {}).timeout, id)) throw new Error(NOT_OVER);
    const r = await fetch(NET.tonApi + '/sendBoc', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ boc: refundMessage(id) }) });
    const j = await r.json();
    if (!j.ok) throw new Error('TON refused the refund: ' + (j.error || r.status));
    saveBuyOf(me, id, { stage: 'refunding' });
    say('#gx-status', 'Refund sent. The GRAM comes back to your TON wallet in a minute.');
    drawBuys();
  } catch (err) { say('#gx-status', String(err.message || err), true); b.disabled = false; }
}
$('#gx-buys').addEventListener('click', onRefund);
$('#gx-hero').addEventListener('click', onRefund);

// check the seller's Terra lock before the secret leaves the device
async function sellerLockOk(b, take){
  const q = btoa(JSON.stringify({ lock: { id: Number(take.terra_lock_id) } }));
  const path = '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q;
  // From two independent nodes where the network has them (audit round 4,
  // B3): one node could show a lock that is not there. Both must answer and
  // agree, or the secret stays on the device.
  const reads = await Promise.all([NET.lcd].concat(NET.lcd2 ? [NET.lcd2] : [])
    .map(u => getJSON(u + path, 8000, 2).then(r => (r && r.data) || null, () => null)));
  if (reads.some(r => !r)) return ['the seller\u2019s lock could not be read' + (reads.length > 1 ? ' from both nodes' : '') + ' right now'];
  if (reads.length > 1 && JSON.stringify(reads[0]) !== JSON.stringify(reads[1])) return ['two nodes disagree about the seller\u2019s lock'];
  const l = reads[0];
  if (!POLICY) await readRules();
  if (!POLICY) return [POLICY_ERR || 'the swap rules could not be loaded'];
  const p = POLICY;
  let taxBps;
  try { taxBps = await taxBpsFor(p); } catch (e) { return [e.message]; }
  const keep = 10000n - BigInt(taxBps);
  const problems = [];
  if (l.status !== 'open') problems.push('the seller\u2019s lock is ' + l.status);
  if (String(l.hash).toLowerCase() !== b.hash) problems.push('another hash');
  if (l.recipient !== addrOf()) problems.push('it does not pay you');
  if (JSON.stringify(l.asset) !== JSON.stringify({ native: { denom: 'uluna' } })) problems.push('it is not LUNC');
  if (BigInt(l.amount || 0) * keep / 10000n < BigInt(b.lunc)) problems.push('too little LUNC after the burn tax');
  if (!handoffLeft(l.timeout)) problems.push('it ends too soon to claim safely');
  if (Number(l.timeout) + p.terra_gap_sec > b.timeout) problems.push('it ends too late');
  return problems;
}

let WATCHING_BUYS = false;
const REFUSAL_FINAL_SEC = 120;          // a take the Worker keeps refusing this long is refused
async function watchBuys(){
  // not stopped by a hidden tab (audit E2): the secret reaches the relayer only
  // from here, and a background tab still runs this about once a minute. It
  // returns at once when no buy is live, so a quiet tab costs nothing.
  if (WATCHING_BUYS) return;
  // the wallet this round is about, taken once (audit C8)
  const me = addrOf();
  if (!me) return;
  const all = buysOf(me);
  // a buy called off by the phone's clock stays watched for an hour: the TON
  // wallet checks validUntil against chain time, which may be behind (review of #21)
  // a finished buy stays watched until TON says whether the seller got the
  // GRAM, up to a day past the TON lock's timeout (audit C014)
  const live = Object.entries(all).filter(([, b]) => ['paying', 'sent', 'announced', 'claiming', 'refunding', 'unanswered'].includes(b.stage)
    || (b.stage === 'cancelled' && b.validUntil && now() < b.validUntil + 3600)
    || (b.stage === 'done' && (b.sellerPaid == null || needsReceipt(b))));
  if (!live.length) return;
  WATCHING_BUYS = true;
  try {
    for (const [id, b] of live) {
      try {
        if (b.stage === 'done') {
          // who paid the claim's gas, until read (audit C015)
          await readReceipt(me, id, b);
          if (b.sellerPaid != null) continue;
          // the LUNC is here (Terra said so); the seller is reported paid only
          // from TON: this lock, with the trusted code, claimed with at least
          // the deal's GRAM (it pays its recipient, the seller, on claim).
          // A refund of it means the seller was not paid (audit C014)
          // The lock is read first, even late: a closed lock keeps its state,
          // so a buy opened again days later, or one done before this
          // version, gets its real answer (#106 review 3)
          let n = null;
          try { n = await readLock(NET.tonApi, id, NET.tonCodeHash); } catch (e) {}
          const answered = n && n.state === 'active' && !n.foreignCode && (n.status === 'claimed' || n.status === 'refunded');
          if (!answered) {
            // a day past the TON lock's timeout and this read still gives no
            // claim or refund: watching stops, and the card says the seller's
            // side is not confirmed (#106 review)
            if (now() >= Number(b.timeout) + 86400) saveBuyOf(me, id, { sellerPaid: 'unconfirmed' });
            continue;
          }
          if (n.status === 'claimed' && BigInt(n.amount || 0) >= BigInt(b.gram)) {
            saveBuyOf(me, id, { sellerPaid: true });
            notify({ key: 'gram:sellerpaid:' + id, wallet: me, kind: 'success', icon: 'GRAM', label: 'Buy done \u00b7 GRAM',
              title: 'The seller got the GRAM', text: human(b.gram, 9) + ' GRAM was claimed on TON for this deal.' });
          } else if (n.status === 'refunded' || n.status === 'claimed') {
            // an adverse result: the card comes back even if the buyer closed
            // it, and the buyer is told once (#106 review)
            const problem = n.status === 'refunded'
              ? 'The GRAM lock on TON went back to your TON wallet instead of to the seller: the seller was not paid for this deal. Contact the seller or Delfos support to settle it.'
              : 'The GRAM lock on TON was claimed with less than this deal\u2019s GRAM. Contact Delfos support.';
            saveBuyOf(me, id, { sellerPaid: false, problem: problem, seen: false });
            notify({ key: 'gram:sellernotpaid:' + id, wallet: me, kind: 'warn', icon: 'GRAM', label: 'Buy \u00b7 GRAM',
              title: 'The seller was not paid', text: problem });
          }
          continue;
        }
        if (b.stage === 'cancelled') {
          const n = await readLock(NET.tonApi, id, NET.tonCodeHash);
          if (n.state === 'active' && n.status === 'open') saveBuyOf(me, id, { stage: 'sent', problem: null });   // it landed after all
          continue;
        }
        if (b.stage === 'paying' || b.stage === 'sent') {
          const n = await readLock(NET.tonApi, id, NET.tonCodeHash);
          if (n.state === 'active' && n.status === 'open') {
            // paid: announce the take, and say so plainly if the Worker refuses it
            let refused = null;
            try {
              await api('/takes', { offerId: b.offerId, tonLock: id, takerTerra: me, lunc: b.lunc });
            } catch (e) {
              // announced already (by us earlier, or by anyone on our behalf): fine if the record is ours
              let t = null;
              try { t = await api('/takes/' + encodeURIComponent(id)); } catch (e2) {}
              if (!t || t.taker_terra !== me || t.lunc !== b.lunc) {
                if (!e.status || e.status >= 500 || e.status === 429) throw e;     // not an answer yet: next round
                refused = e.message;
              }
            }
            // The Worker reads TON on its own and may not see the lock yet
            // ("TON lock is uninit"): a refusal counts only once it has
            // lasted REFUSAL_FINAL_SEC (review of #21).
            if (refused && (!b.refusedAt || now() - b.refusedAt < REFUSAL_FINAL_SEC)) {
              if (!b.refusedAt) saveBuyOf(me, id, { refusedAt: now() });
              refused = null;
              continue;
            }
            if (refused) {
              saveBuyOf(me, id, { stage: 'unanswered', problem: 'The offers service refused this purchase: ' + refused +
                '. Nothing reached the seller. Your GRAM comes back with "Get my GRAM back" from ' + new Date(b.timeout * 1000).toLocaleString() + '.' });
              notify({ key: 'gram:refused:' + id, wallet: me, kind: 'warn', icon: 'GRAM', label: 'Buy \u00b7 GRAM', title: 'Purchase not accepted',
                text: 'Your GRAM is locked until ' + new Date(b.timeout * 1000).toLocaleString() + ', then you can take it back.' });
            } else saveBuyOf(me, id, { stage: 'announced', problem: null, refusedAt: null });
          } else if (n.state === 'active' && (n.status === 'claimed' || n.status === 'refunded')) {
            saveBuyOf(me, id, { stage: n.status === 'refunded' ? 'refunded' : 'done' });
          } else if (n.state === 'active' && n.status !== 'open') {
            // any other answer (unfunded, foreign code) is shown and read again,
            // never taken as a finished purchase (audit C5)
            const why = 'TON reads this lock as ' + (n.foreignCode ? 'running other code' : (n.status || 'unknown')) + '; reading it again.';
            if (b.problem !== why) saveBuyOf(me, id, { problem: why });
          } else if (now() > (b.validUntil || b.created + 360) + 300) {
            saveBuyOf(me, id, { stage: 'cancelled' });   // the payment can no longer land: nothing was locked
          }                                          // else: it may still land, read again next round
        } else if (b.stage === 'announced' || (b.stage === 'unanswered' && now() < b.timeout)) {
          // An unanswered buy is still read, once a minute, while its TON lock
          // runs: the Worker accepts a seller's late answer, and a refused
          // announcement can still be promoted from its intent (audit C1).
          if (b.stage === 'unanswered') {
            if (b.lookedAt && now() - b.lookedAt < 60) continue;
            saveBuyOf(me, id, { lookedAt: now() });
          }
          const t = await api('/takes/' + encodeURIComponent(id));
          if (b.stage === 'unanswered' && t.taker_terra && t.taker_terra !== me) continue;
          // the Terra lock that already expired for this buy is not taken again
          const newLock = t.terra_lock_id && !(b.stage === 'unanswered' && Number(t.terra_lock_id) === Number(b.terraLockId));
          if (t.status === 'locked' && newLock) {
            const problems = await sellerLockOk(b, t);
            if (problems.length) { saveBuyOf(me, id, { problem: 'The seller\u2019s lock did not pass the check: ' + problems.join('; ') + '. The secret stays on this device; your GRAM comes back after the timeout.' }); continue; }
            saveBuyOf(me, id, { stage: 'claiming', terraLockId: Number(t.terra_lock_id), problem: null, since: now() });
            chime(); buzz('success');
            b.stage = 'claiming'; b.terraLockId = Number(t.terra_lock_id);
          } else if (t.status === 'unanswered' && b.stage === 'announced') saveBuyOf(me, id, { stage: 'unanswered' });
          else if (t.status === 'pending' && b.stage === 'unanswered') saveBuyOf(me, id, { stage: 'announced', problem: null, refusedAt: null });
        }
        if (b.stage === 'claiming') {
          const q = btoa(JSON.stringify({ lock: { id: b.terraLockId } }));
          let l;
          try { l = (await getJSON(NET.lcd + '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q, 8000, 1)).data || {}; }
          catch (e) { UNREAD.add(id); throw e; }
          if (l.status) UNREAD.delete(id); else UNREAD.add(id);
          if (l.status === 'refunded' || (l.status === 'open' && now() >= Number(l.timeout))) {
            // the LUNC was not claimed in time: the GRAM comes back after the TON timeout
            saveBuyOf(me, id, { stage: 'unanswered', problem: 'The LUNC was not claimed before the seller\u2019s lock expired. Your GRAM comes back after the TON lock\u2019s timeout.' });
            continue;
          }
          if (l.status === 'open') b.terraTimeout = Number(l.timeout);
          if (l.status === 'claimed') {
            saveBuyOf(me, id, { stage: 'done', problem: null });
            await readReceipt(me, id, b);
            // the LUNC only: the seller's GRAM is reported once TON says so (audit C014)
            notify({ key: 'gram:bought:' + id, wallet: me, kind: 'success', icon: 'LUNC', label: 'Buy done \u00b7 GRAM',
              title: 'Received ' + human(b.lunc, 6) + ' LUNC',
              text: 'It is on your Frontier address. The GRAM is released to the seller next; Frontier confirms it from TON.' });
            // Activity and the balances read again now, not at the next refresh
            document.dispatchEvent(new CustomEvent('frontier:tx', { detail: {} }));
            load();
          } else if (l.status === 'open' && !b.handed && !handoffLeft(l.timeout)) {
            // not handed over yet and too close to the end for the relayer (audit C011): no first handoff
            const late = lateClaimText(b, l.timeout, false);
            if (b.problem !== late || b.claimWhy !== 'late' || b.terraTimeout !== all[id].terraTimeout) saveBuyOf(me, id, { problem: late, claimWhy: 'late', terraTimeout: b.terraTimeout });
          } else if (l.status === 'open') {
            // the relayer finishes it; a repeated /claim with the same pair is answered, not doubled
            let problem = null, why = null;
            try {
              // 15 s at most: a relayer that never answers must not hold the round (audit B13)
              const r = await fetch(relayerUrl() + '/claim', { method: 'POST', headers: { 'content-type': 'application/json' },
                signal: AbortSignal.timeout(15000),
                body: JSON.stringify({ terraLockId: b.terraLockId, tonLock: id, secret: b.secret, offerId: b.offerId, lunc: b.lunc }) });
              if (!r.ok) { let m = ''; try { m = (await r.json()).error || ''; } catch (e) {} if (r.status >= 500 || r.status === 429) problem = 'The relayer is busy (' + r.status + '), trying again.'; else problem = 'The relayer refused: ' + (m || r.status); }
              else {
                // the relayer kept the secret back: say so (audit B10)
                let j = null; try { j = await r.json(); } catch (e) {}
                if (j && j.withheld) { problem = lateClaimText(b, l.timeout, true); why = 'withheld'; }
                // the relayer holds the pair from here: repeats are answered from its store
                if (!b.handed) { saveBuyOf(me, id, { handed: true }); b.handed = true; }
              }
            } catch (e) { problem = relayerDownText(b, l.timeout); why = 'down'; }
            if (problem !== (b.problem || null) || why !== (b.claimWhy || null) || b.terraTimeout !== all[id].terraTimeout) saveBuyOf(me, id, { problem: problem, claimWhy: why, terraTimeout: b.terraTimeout });
          }
        } else if (b.stage === 'refunding') {
          const n = await readLock(NET.tonApi, id, NET.tonCodeHash);
          if (n.status === 'refunded' || n.status === 'claimed') saveBuyOf(me, id, { stage: n.status === 'refunded' ? 'refunded' : 'done' });
        }
      } catch (e) { /* the next round tries again */ }
    }
  } finally { WATCHING_BUYS = false; drawBuys(); }
}
setInterval(watchBuys, 10000);
document.addEventListener('frontier:clock', () => drawBuys());
setTimeout(watchBuys, 2000);

/* ---------- relayer address (testnet tunnels change) ---------- */
function showRelayer(){ $('#gx-relay-url').textContent = relayerUrl() || 'not set'; }
showRelayer();
// on mainnet the relayer is pinned in gram-net.js: the secret goes to it
$('#gx-relay-edit').hidden = NET.name !== 'testnet';
$('#gx-relay-edit').addEventListener('click', function(){
  if (NET.name !== 'testnet') return;
  const v = prompt(ask('Relayer address (https://...)'), relayerUrl());
  if (v === null) return;
  try {
    // an empty answer goes back to the pinned address
    if (v.trim()) localStorage.setItem(RELAYER_KEY(), v.trim()); else localStorage.removeItem(RELAYER_KEY());
  } catch (e) {}
  showRelayer(); quote();
});

/* ---------------- consent: show, PIN, sign, see it through ----------------
   One sheet carries an action from the question to its result, so nothing
   happens out of sight:
     1. what will be signed, line by line (the body scrolls; the PIN does not).
        A secret is never put on screen: where one is part of the message
        (a claim), the sheet shows it masked and says so.
     2. after the PIN, the steps of the action, each ticked as it completes
     3. the outcome in plain words and what happens next, until Done
   A failure stays on the step where it happened, with the reason.

   consent(title, lines, text, action, note, flow)
     action(mnemonic, step)  does the work; step(i) marks flow.steps[i] as the
                             one running. Without an action the text is signed
                             and { payload, pubkey, signature } is returned.
     flow  { steps: ['Locking 40 LUNC', ...],
             done: result => ({ title, text, actions: [{ label, run, quiet }] }),
             after: result => bool   instead of the outcome: true when something
                      else on screen already shows it (the deal window) }
   Resolves with the action's result as soon as it is done (the result stays
   on screen until Done); rejects with Error('cancelled') on Cancel, or with
   the action's error marked .shown, already explained in the sheet. The seed
   used is the one decrypted from the PIN typed here, never the copy already
   unlocked in memory. */
let PEND = null;
const NOTE_MESSAGE = 'A signed message, not a transaction: it moves no funds. This is exactly what will be signed.';
/* ---------------- Terms of Use ----------------
   Accepted once per address and version, before the first offer or buy;
   a new version asks again. Kept on the device. */
const termsKey = () => 'fw:gram:terms:' + addrOf();
function termsAccepted(){
  try { return localStorage.getItem(termsKey()) === TERMS.version; } catch (e) { return false; }
}
function openTerms(){
  const url = new URL(TERMS.url, location.href).href;
  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg && tg.openLink) tg.openLink(url); else window.open(url, '_blank', 'noopener');
}
function needTerms(){
  if (termsAccepted()) return Promise.resolve(true);
  return new Promise(function (resolve) {
    const box = $('#gx-terms');
    $('#gx-terms-v').textContent = TERMS.label;
    function done(ok){
      box.hidden = true;
      $('#gx-terms-ok').onclick = null; $('#gx-terms-x').onclick = null;
      if (ok) { try { localStorage.setItem(termsKey(), TERMS.version); } catch (e) {} }
      resolve(ok);
    }
    $('#gx-terms-ok').onclick = () => done(true);
    $('#gx-terms-x').onclick = () => done(false);
    box.hidden = false;
    $('#gx-terms-ok').focus({ preventScroll: true });
  });
}
['#gx-terms-link', '#gx-terms-full'].forEach(sel => {
  const a = $(sel);
  if (a) a.addEventListener('click', e => { e.preventDefault(); openTerms(); });
});
if ($('#gx-terms-ver')) $('#gx-terms-ver').textContent = TERMS.label;

const SHEET = () => $('#gx-sheet');

function sheetMode(mode){
  // ask: lines + PIN | run: lines + progress | done / fail: the outcome
  SHEET().dataset.mode = mode;
  $('#gx-pinbox').hidden = mode !== 'ask';
  $('#gx-prog').hidden = mode === 'ask';
  $('#gx-done').hidden = !(mode === 'done' || mode === 'fail');
  $('#gx-sheet-x').hidden = mode !== 'ask';          // later on, the outcome has its own button
}

function consent(title, lines, text, action, note, flow){
  if (!canSign()) { say('#gx-msg', 'This wallet has no key on this device (watch only).', true); return Promise.reject(new Error('watch only')); }
  return new Promise(function (resolve, reject) {
    PEND = { text: text, action: action, flow: flow || {}, resolve: resolve, reject: reject, tries: 0, busy: false, settled: false };
    $('#gx-sheet-title').textContent = title;
    $('#gx-sheet-note').textContent = note || NOTE_MESSAGE;
    $('#gx-lines').innerHTML = lines.map(l =>
      '<div class="p2p-line"><span>' + esc(l[0]) + '</span><b>' + esc(l[1]) + '</b></div>').join('');
    $('#gx-signed').textContent = text;
    $('#gx-prog').innerHTML = '';
    say('#gx-sheet-msg', '');
    $('#gx-pin').value = '';
    dots('gx-pinrow', 0);
    sheetMode('ask');
    $('#gx-sheet-body').scrollTop = 0;
    SHEET().hidden = false;
    focusPin('#gx-pin');
  });
}

// the step list: 'PIN accepted' first, then the action's own steps
function progDraw(names, at, failed){
  $('#gx-prog').innerHTML = ['PIN accepted'].concat(names).map(function (n, k) {
    const st = failed && k === at ? 'bad' : k < at ? 'ok' : k === at ? 'now' : '';
    return '<li class="' + st + '"><i aria-hidden="true"></i><span>' + esc(n) + '</span></li>';
  }).join('');
}

function showOutcome(ok, title, text, actions){
  $('#gx-done').classList.toggle('bad', !ok);
  $('#gx-done-title').textContent = title;
  $('#gx-done-text').textContent = text || '';
  const box = $('#gx-done-btns');
  box.innerHTML = '';
  (actions || []).forEach(function (a) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ' + (a.quiet ? 'quiet' : 'solid'); b.textContent = a.label;
    b.addEventListener('click', function () { closeSheet(); try { a.run(); } catch (e) {} });
    box.appendChild(b);
  });
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'btn ' + ((actions && actions.length) ? 'quiet' : 'solid');
  close.textContent = ok ? 'Done' : 'Close';
  close.addEventListener('click', closeSheet);
  box.appendChild(close);
  sheetMode(ok ? 'done' : 'fail');
  close.focus({ preventScroll: true });
}

function closeSheet(){
  SHEET().hidden = true;
  $('#gx-pin').value = '';
  PEND = null;
}
// a lock while the PIN sheet is up cancels what it was asking for
document.addEventListener('frontier:locked', function(){
  if (SHEET().hidden || (PEND && PEND.busy)) return;
  const p = PEND; closeSheet();
  if (p && !p.settled) p.reject(new Error('cancelled'));
});
$('#gx-sheet-x').addEventListener('click', function(){
  if (!PEND) { closeSheet(); return; }
  if (PEND.busy) return;
  const p = PEND; closeSheet();
  if (!p.settled) p.reject(new Error('cancelled'));
});
$('#gx-pinbox').addEventListener('click', () => focusPin('#gx-pin'));
$('#gx-pin').addEventListener('input', async function(){
  if (!PEND || PEND.busy || SHEET().dataset.mode !== 'ask') return;
  const v = digitsOnly($('#gx-pin'));
  dots('gx-pinrow', v.length);
  if (v.length < PIN_LEN) return;
  PEND.busy = true;
  say('#gx-sheet-msg', 'Checking');
  let mnemonic;
  try {
    await libs();
    mnemonic = await decryptSeed(S.SAVED.blob, v);
  } catch (e) {
    PEND.busy = false; PEND.tries++;
    buzz('error');
    dots('gx-pinrow', PIN_LEN, true);
    setTimeout(() => { $('#gx-pin').value = ''; dots('gx-pinrow', 0); }, 550);
    if (PEND.tries >= MAX_PIN_TRIES) { const p = PEND; closeSheet(); p.reject(new Error('wrong PIN')); say('#gx-msg', 'Wrong PIN too many times.', true); return; }
    say('#gx-sheet-msg', 'Wrong PIN', true);
    return;
  }
  const p = PEND;
  const names = p.flow.steps || (p.action ? ['Working'] : ['Signing']);
  let at = 1;
  const step = function (i) { at = Math.min(i + 1, names.length); if (PEND === p) progDraw(names, at); };
  say('#gx-sheet-msg', 'Keep this open until it finishes');
  sheetMode('run');
  progDraw(names, 1);
  try {
    const out = p.action ? await p.action(mnemonic, step) : await signArbitrary(mnemonic, addrOf(), p.text);
    mnemonic = null;
    p.settled = true; p.busy = false;
    if (PEND !== p) { p.resolve(out); return; }
    if (p.flow.done) {
      progDraw(names, names.length + 1);
      say('#gx-sheet-msg', '');
      buzz('success');
      let shown = false;
      if (p.flow.after) { try { shown = p.flow.after(out) === true; } catch (e) {} }
      if (shown) { closeSheet(); p.resolve(out); return; }
      const d = p.flow.done(out) || {};
      showOutcome(true, d.title || 'Done', d.text, d.actions);
      p.resolve(out);
    } else {
      // a plain signature: nothing to see through, the caller goes on
      closeSheet(); p.resolve(out);
    }
  } catch (e) {
    mnemonic = null;
    p.settled = true; p.busy = false;
    // the sheet says it itself; the technical line is for an error nobody sees
    if (PEND !== p) report_('gram', e);
    buzz('error');
    if (PEND === p) {
      progDraw(names, at, true);
      say('#gx-sheet-msg', '');
      // the red step above says where; this says why, and what to do
      showOutcome(false, 'Not completed', String(e && e.message || e).replace(/^./, c => c.toUpperCase()));
    }
    if (e && typeof e === 'object') e.shown = true;
    p.reject(e);
  }
});

/* ---------------- for the Tron side (tron-swap.js) ----------------
   USDT on Tron for LUNC runs on the same Terra HTLC, the same consent sheet
   and the same Terms of Use. Its seller answers a take exactly as here: one
   PIN, a Terra lock, a signed answer. These are lent to it as they are; the
   TON flow above does not change. */
// the pinned TON rules, loaded if need be: the Terra side's numbers and the burn tax
async function terraPolicy(){
  if (!POLICY) await readRules();
  if (!POLICY) throw new Error((POLICY_ERR || 'the swap rules could not be loaded') + ' Not answering without them.');
  return POLICY;
}
export { repaint, api, consent, say, human, left, esc, feeFor, feeLine, lockIdOf, clockProblem, clockHeld, chainSkew, lockOver, provenOver, NOT_OVER, needTerms, backNote,
  relayerUrl, terraPolicy, taxBpsFor, pausedMsg, pairNotice, LABS };
