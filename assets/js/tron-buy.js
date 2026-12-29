/* USDT on Tron <-> LUNC, the buyer's side (docs/HTLC-TRON.md in delfos-hub/widgets).

   Buy LUNC with USDT from an offer in the book:
   1. the wallet makes a 32-byte secret and keeps it on this device first;
   2. it works out the Tron lock's terms itself (tron-tx.js buyerTerms):
      the seller's Tron address from the offer, the USDT for the LUNC, the
      Delfos fee and the TRX network fee by the pinned rules, a timeout long
      enough for the whole swap, a taker_ref binding the lock to this buy;
   3. it registers the buy with the offers Worker (an intent), so the seller
      is told even if this page closes once the lock is on Tron;
   4. the buyer's Tron wallet (TronLink or WalletConnect, tron-wallet.js)
      signs two calls this wallet built: approve the USDT, then lock it, with
      the TRX network fee attached for the relayer;
   5. the take is announced; when the seller answers, the wallet checks the
      seller's Terra lock on two nodes (open, my hash, pays me, LUNC, enough
      after tax, time left, ending in time for the seller to be paid) and
      only then hands the secret to the relayer, which claims my LUNC (no gas
      of mine) and the seller's USDT;
   6. if the seller never answers, after the Tron lock's timeout "Get my USDT
      back" refunds the USDT and the Delfos fee to the paying address. The TRX
      network fee stays with the relayer: it paid for the refund's path, and
      the buy box says so before anything is paid.
   Records are kept per network and Terra address (fw:tron:buys:*). */
import { getJSON, iconHTML, paintIcons } from './chain.js';
import { GRAM_NET } from './gram-net.js';
import { $, buzz, go, report as report_ } from './shell.js';
import { S } from './state.js';
import { sendSwap, signArbitrary, toRaw } from './tx.js';
import { notify, dismiss } from './notify.js';
import { currentLang, formatRaw } from './amount.js';
import { api, consent, say, left, esc, needTerms, relayerUrl, terraPolicy, taxBpsFor, pausedMsg, pairNotice, LABS,
  clockProblem, clockHeld, readRef, heldBy, chainSkew, lockOver, provenOver, NOT_OVER } from './gram.js';
import { now, doubt, passed } from './clock.js';
import { pinTronPolicy, lockState, solidLockState, dealRange, usdtFor, tronFeeFor, tronHex as tronHexOf, lockIdOf as tronLockIdOf, takeRefOf as tronTakeRefOf } from './tron-htlc.js';
import * as TX from './tron-tx.js';
import * as TW from './tron-wallet.js';

const NET = GRAM_NET;
const TRON = NET.tron || null;
// The Tron contract a purchase locked in. Each purchase keeps it (htlc) from
// the moment it is made, so a redeploy never sends an old purchase's checks or
// refund to the new contract. Purchases saved before that field existed were
// all made with the contract net.tron.htlc_before names (#101 review).
const htlcOf = b => (b && b.htlc) || (TRON && (TRON.htlc_before || TRON.htlc));
const netOf = b => { const h = htlcOf(b); return !TRON || h === TRON.htlc ? TRON : Object.assign({}, TRON, { htlc: h }); };
const addrOf = () => S.ADDR || (S.SAVED && S.SAVED.addr) || '';
const canSign = () => !!(S.SAVED && S.SAVED.blob);
// Counted at every lock and wallet change. What was being prepared for the Tron
// wallet belongs to the session it was asked in: once Frontier is locked, the
// Tron wallet is not asked, and the refund is reviewed again (E08-03)
let LOCKS = 0;
const LOCKED = 'Frontier was locked meanwhile, so the Tron wallet was not asked. Open it and try again.';
document.addEventListener('frontier:locked', () => { LOCKS++; if (REVIEW) { REVIEW = null; drawBuys(); } });
const toHex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
const sha256hex = async u => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', u)));
const short = a => a && a.length > 16 ? a.slice(0, 8) + '…' + a.slice(-6) : (a || '');
// an amount on screen, from its base units, every digit kept, in the separators of
// the wallet's language (#123 review); what is signed is the base units themselves
const amt = (raw, dec) => formatRaw(raw, dec, currentLang());
const usdtTxt = raw => amt(raw, 6);
const trxTxt = sun => amt(sun, 6);
const luncPerUsdt = price => amt(String(Math.round(1e12 / Number(price))), 0);

// TRX the paying address needs besides the network fee: the energy of the
// approve (~23k) and the lock (~87k, up to ~112k for a new account) burnt at
// about 100 sun each, with room
const APPROVE_LIMIT = 30000000, LOCK_LIMIT = 150000000, REFUND_LIMIT = 80000000;    // fee_limit, sun
const CLAIM_MARGIN = NET.name === 'testnet' ? 300 : 3600;     // what the relayer needs left on the Terra lock

/* ---------------- records ---------------- */
const bk = a => 'fw:tron:buys:' + NET.name + ':' + a;
function buysOf(a){ try { return JSON.parse(localStorage.getItem(bk(a)) || '{}'); } catch (e) { return {}; } }
const OVER = ['refunded', 'done'];
const endsOf = b => Number(b && b.ends) || 0;
function saveBuyOf(a, id, v){
  const all = buysOf(a);
  if (!all[id] && !v.created) return null;
  // a buy that is over stays over: no answer that comes late opens it again.
  // One closed on Tron without a proof of the LUNC can only get that proof
  if (all[id] && OVER.includes(all[id].stage) && v.stage && !OVER.includes(v.stage)) return all[id];
  if (all[id] && all[id].stage === 'settled' && v.stage && v.stage !== 'done') return all[id];
  // and one whose Tron lock has a final end never offers its refund again
  if (all[id] && all[id].final && OPEN.includes(v.stage)) return all[id];
  // each end seen, and each one taken back, is counted in the record, which every
  // tab reads: see endOf (#139 review 2)
  if (v.ending || ('ending' in v && all[id] && all[id].ending)) v = Object.assign({}, v, { ends: endsOf(all[id]) + 1 });
  all[id] = Object.assign(all[id] || {}, v);
  try { localStorage.setItem(bk(a), JSON.stringify(all)); } catch (e) {}
  return all[id];
}

/* ---------------- the rules ---------------- */
let TP = null;
async function rules(){
  if (TP && now() - TP.at < 300) return TP;
  const w = await api('/tron/policy');
  TP = Object.assign(pinTronPolicy(TRON, { htlc: NET.htlc, policy: NET.policy }, w), { at: now() });
  return TP;
}

/* ---------------- the Tron wallet ---------------- */
function showWallet(w){
  // a wallet on a phone over WalletConnect says so: its name alone (often
  // "TronLink") reads like the browser extension, whose prompts then never come
  $('#tr-tw-name').textContent = w ? w.name + (w.kind === 'walletconnect' ? ' via WalletConnect (on your phone)' : ' connected') : 'Tron wallet';
  $('#tr-tw-addr').textContent = w ? short(w.address) + ' · pays the USDT' : 'Pays the USDT. Not connected.';
  $('#tr-tw-btns').hidden = !!w;
  $('#tr-tw-off').hidden = !w;
  // a refund review belongs to the session it was opened in: another wallet,
  // none, or the same one connected again closes it
  if (REVIEW && REVIEW.wallet !== w) { REVIEW = null; drawBuys(); }
  if (!BUYING) return;
  if (w && !SIGNING) ALLOW = null;
  quote();
  // connected after the offer was opened: what this wallet has approved already
  // is not known yet, and the form would go on asking for an approve and its TRX
  // read again also for the same address: it may have been revoked meanwhile (#137 review)
  if (w && !SIGNING) loadQuote(BUYING.id);
}
async function connectTL(){
  const b = $('#tr-tw-tl');
  b.disabled = true;
  try { await TW.connectTronLink(NET.name, t => say('#tr-status', t)); say('#tr-status', ''); }
  catch (e) { say('#tr-status', String(e.message || e), true); }
  finally { b.disabled = false; }
}
let WC_URI = '';
async function connectWC(){
  const box = $('#tr-wc');
  try {
    say('#tr-status', 'Opening WalletConnect…');
    await TW.connectWalletConnect(TRON.walletconnect, NET.name, async uri => {
      WC_URI = uri;
      box.hidden = false;
      say('#tr-status', '');
      const qr = $('#tr-wc-qr');
      try {
        const QR = (await import('../../vendor/qrcode.mjs')).default;
        const q = QR(0, 'M'); q.addData(uri); q.make();
        qr.innerHTML = q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
      } catch (e) { qr.textContent = 'Could not draw the code: copy the link instead.'; }
    });
    box.hidden = true;
  } catch (e) {
    box.hidden = true;
    say('#tr-status', 'WalletConnect: ' + String(e && e.message || e), true);
  }
}

/* ---------------- the buy box ---------------- */
let BUYING = null;
// the last offer the buyer picked wins: an answer for an earlier pick that
// arrives later changes neither the form nor the quote (#102 review 2)
let OPEN_SEQ = 0;
// The buy being paid, from its registration until the wallet has answered and
// the payment has ended: its offer, amount and fee stay on screen through the
// wallet's prompts, and no other offer can be opened or this one closed
// meanwhile (#102 review 5)
let SIGNING = null;
const SIGNING_MSG = 'A buy is being paid: confirm or reject it in your Tron wallet first.';
function holdForSigning(){
  if (!SIGNING) return false;
  say('#tr-status', SIGNING_MSG, true);
  $('#tr-buybox').hidden = false;
  $('#tr-buybox').scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}
function unhold(){
  // a language chosen while the form was held
  if (FORM_LANG && FORM_LANG !== currentLang()) setTimeout(relangForm, 0);
  SIGNING = null;
  $('#tr-bb-lunc').readOnly = false;
  if ($('#tr-status').textContent === SIGNING_MSG) say('#tr-status', '');
}
// the offer's rate and limits, in the separators of the language
function offerHead(o){
  FORM_LANG = currentLang();
  $('#tr-bb-rate').textContent = '1 USDT = ' + luncPerUsdt(o.price) + ' LUNC';
  const r = dealRange(o, TP);
  $('#tr-bb-range').textContent = r ? 'From ' + amt(r.lo, 6) + ' to ' + amt(r.hi, 6) + ' LUNC' : NO_DEAL;
}
const NO_DEAL = 'What is left of this offer is outside the size a deal can have here.';
// The amount as last read from the field, { text, raw } (raw null when it was
// not one amount), in the language the form was drawn in. Another language
// writes the same number in its own separators; a text that could mean two
// numbers stays refused until it is edited, or "12,345" would turn from a
// question into 12.345 by itself (#123 review 2).
let FORM_LANG = '', TYPED = null, UNCLEAR = '';
function relangForm(){
  if (!BUYING || SIGNING || FORM_LANG === currentLang()) return;
  const f = $('#tr-bb-lunc'), t = TYPED && TYPED.text === f.value.trim() ? TYPED : null;
  offerHead(BUYING);
  if (t && t.raw !== null) f.value = formatRaw(t.raw, 6, currentLang(), { group: false });
  else if (t && t.unclear) UNCLEAR = t.text;
  const was = MSG, own = was.text === FORM_MSG;
  quote();
  // a message about a payment stays; the form's own is written again by quote()
  if (was.text && !own && !MSG.text) tell(was.text, was.bad);
}
// FORM_MSG: what the form itself last said (quote()). MSG: the message under Pay
// as it was written here, in English: the page may show its translation, which
// no other language could be made from (#123 follow-up)
let FORM_MSG = '', MSG = { text: '', bad: false };
function tell(text, bad){ MSG = { text: text || '', bad: !!bad }; say('#tr-bb-msg', text, bad); }
// an offer that could not be opened says so above the tabs; it is about that
// offer only, so it goes when another one is opened
let OFFER_NOTE = false;
const offerNote = text => { OFFER_NOTE = !!text; say('#tr-status', text, !!text); };
async function openBuy(id){
  if (holdForSigning()) return;
  if (OFFER_NOTE) offerNote('');
  const seq = ++OPEN_SEQ;
  // the offer on screen stops being a payment target at once: Pay comes back
  // only with the new offer's details and quote (#102 review 3)
  BUYING = null; QUOTE = null; SHOWN = null;
  const pb = $('#tr-bb-pay'); if (pb) pb.disabled = true;
  // the size a deal can have, for the form's range; unread, Pay reads it again
  const sizes = rules().catch(() => null);
  let o;
  try { o = await api('/tron/offers/' + encodeURIComponent(id)); } catch (e) { if (seq === OPEN_SEQ) offerNote('This offer could not be read just now.'); return; }
  if (seq !== OPEN_SEQ) return;
  if (!o || !o.live) { offerNote('This offer is no longer available.'); return; }
  await sizes;
  if (seq !== OPEN_SEQ) return;
  BUYING = o;
  offerHead(o);
  TYPED = null; UNCLEAR = '';
  $('#tr-bb-lunc').value = formatRaw(String((dealRange(o, TP) || { lo: o.min_lunc }).lo), 6, currentLang(), { group: false });
  $('#tr-buybox').hidden = false;
  QUOTE = null;
  quote();
  loadQuote(o.id);
  $('#tr-buybox').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
let QUOTE = null;
// the quote for this offer: the relayer's claim is cheaper when the seller and
// the treasury already hold USDT (#86). Each quote is kept with its offer, and
// an answer for an offer no longer open, or older than the last one asked, is
// dropped (#102 review). With a wallet connected, its USDT allowance is read
// too, so the approve is counted only when it will be needed.
let QUOTE_SEQ = 0, ALLOW = null;
// what the buyer was last shown: the offer, the relayer's fee and the TRX to
// hold. Pay compares the fresh need with this, not with a recomputation (#102 review 3)
let SHOWN = null;
async function loadQuote(offerId){
  const seq = ++QUOTE_SEQ;
  let q = null;
  try { q = await api('/tron/quote?offer=' + encodeURIComponent(offerId)); } catch (e) { q = null; }
  if (seq !== QUOTE_SEQ || !BUYING || BUYING.id !== offerId) return;
  QUOTE = q ? Object.assign({}, q, { offer: offerId }) : null;
  const w = TW.current();
  // the allowance read counts only if its request is still the current one,
  // a failed read included (#102 review 3)
  let allow;
  if (w) { try { allow = { addr: w.address, v: await TX.usdtAllowance(TRON, w.address, TRON.htlc) }; } catch (e) { allow = null; } }
  if (seq !== QUOTE_SEQ || !BUYING || BUYING.id !== offerId) return;
  if (allow !== undefined) ALLOW = allow;
  quote();
}
// the TRX the paying address must hold, the same on screen and at Pay
function costOf(q, qt, allowed){
  const need = q.usdt + q.fee;
  return TX.buyCost({ usdt: q.usdt, fee: q.fee, networkFee: BigInt(qt.network_fee), energyPrice: qt.energy_price, trxUsd: qt.trx_usd,
    lockEnergy: qt.lock_energy, approveEnergy: qt.approve_energy,
    approve: !(allowed !== null && allowed !== undefined && allowed >= need) });
}
// What moved since the review, part by part (audit C021): the relayer's flat
// fee in sun, the energy price in sun per unit, the USDT needed in micro-USDT,
// and whether an approve is now needed, decided by the allowance itself.
function quoteChanges(seen, cur){
  const out = [];
  if (cur.fee > seen.fee) out.push('the relayer\u2019s network fee is now ' + trxTxt(cur.fee) + ' TRX (it was ' + trxTxt(seen.fee) + ')');
  if (seen.energyPrice != null && cur.energyPrice != null && Number(cur.energyPrice) > Number(seen.energyPrice)) out.push('the Tron energy price rose from ' + seen.energyPrice + ' to ' + cur.energyPrice + ' sun per unit');
  if (seen.need != null && cur.need > seen.need) out.push('the USDT needed is now ' + usdtTxt(cur.need) + ' (it was ' + usdtTxt(seen.need) + ')');
  if (cur.approve && seen.approve === false) out.push('the USDT approved for the swap is no longer enough, so it now needs at least ' + trxTxt(cur.holdSun) + ' TRX (it was ' + trxTxt(seen.holdSun) + ')');
  return out;
}
// whether this buy asks for an approve, from the allowance read at Pay
function approveLine(cur){
  return cur.approve
    ? 'The approved amount is ' + usdtTxt(cur.allowed || 0n) + ' USDT. This purchase needs ' + usdtTxt(cur.need) + '. Your Tron wallet will ask you to approve spending, then to confirm the lock.'
    : 'You have already approved ' + usdtTxt(cur.allowed) + ' USDT. This purchase needs ' + usdtTxt(cur.need) + '. Your Tron wallet will only ask you to confirm the lock.';
}
function buyTerms(){
  const o = BUYING;
  if (!o) return null;
  let lunc, bad = '';
  const text = $('#tr-bb-lunc').value.trim();
  if (UNCLEAR && UNCLEAR === text) {
    // the same question as amount.js asks, with this language's decimal
    const whole = text.replace(/[^0-9]/g, ''), dec = formatRaw(whole, 3, currentLang(), { group: false });
    lunc = 0n; bad = 'This could mean ' + whole + ' or ' + dec + '. Enter ' + whole + ' for the whole number or ' + dec + ' for the decimal amount.';
  } else if (TYPED && TYPED.raw !== null && TYPED.text === text && FORM_LANG && FORM_LANG !== currentLang()) {
    // still written in the form's own language (a change held back by a signature)
    lunc = BigInt(TYPED.raw);
  } else {
    UNCLEAR = '';
    try { lunc = BigInt(toRaw(text, 6)); TYPED = { text: text, raw: String(lunc) }; }
    catch (e) { lunc = 0n; TYPED = { text: text, raw: null, unclear: e.code === 'ambiguous' }; if (e.code && e.code !== 'empty') bad = e.message; }
  }
  const usdt = usdtFor(lunc > 0n ? lunc : 0n, o.price);
  const fee = tronFeeFor(TRON, usdt);
  const r = dealRange(o, TP);
  const err = bad ? bad : !r ? NO_DEAL : !(lunc > 0n) ? 'Enter how much LUNC you want.'
    : lunc < r.lo ? 'The least for one deal here is ' + amt(r.lo, 6) + ' LUNC.'
    : lunc > r.hi ? 'The most for one deal here is ' + amt(r.hi, 6) + ' LUNC.' : '';
  return { o: o, lunc: lunc, usdt: usdt, fee: fee, err: err };
}
function quote(){
  if (SIGNING) return;                       // the form shows what is being signed
  const q = buyTerms();
  if (!q) return;
  const live = QUOTE && BUYING && QUOTE.offer === BUYING.id ? QUOTE : null;
  const nf = live ? BigInt(live.network_fee) : null;
  const w0 = TW.current();
  const c = nf !== null ? costOf(q, live, ALLOW && w0 && ALLOW.addr === w0.address ? ALLOW.v : null) : null;
  // nothing to buy (an empty or zero amount): no total, no share (#102 review)
  const some = q.lunc > 0n && q.usdt > 0n;
  const allowShown = ALLOW && w0 && ALLOW.addr === w0.address ? ALLOW.v : null;
  // each part of the cost as shown, so a revision names the part that moved (audit C021)
  SHOWN = c && live ? { offer: live.offer, fee: nf, trxSun: c.trxSun, holdSun: c.holdSun, energyPrice: live.energy_price, need: q.usdt + q.fee, approve: c.approve, allowed: allowShown } : null;
  $('#tr-bb-sum').innerHTML =
    '<div><span>You pay</span><b>' + usdtTxt(q.usdt + q.fee) + ' USDT' + (nf !== null ? ' + ' + trxTxt(nf) + ' TRX' : '') + '</b></div>' +
    '<div><span>Price</span><b>' + usdtTxt(q.usdt) + ' USDT to the seller</b></div>' +
    '<div><span>Delfos fee</span><b>' + usdtTxt(q.fee) + ' USDT (' + (TRON.fee_bps / 100) + '%, at least ' + usdtTxt(TRON.min_fee) + ')</b></div>' +
    '<div><span>Fee goes to</span><b title="' + esc(TRON.fee_to) + '">Delfos Hub treasury ' + esc(short(TRON.fee_to)) + '</b></div>' +
    '<div><span>Network fee</span><b>' + (nf !== null ? trxTxt(nf) + ' TRX to the relayer for the claim' : 'reading…') + '</b></div>' +
    '<div><span>Approval and lock</span><b>' + (c ? 'about ' + trxTxt(c.ownSun) + ' TRX of energy' + (c.approve ? ' (approve and lock)' : ' (lock only: enough is approved already)') : 'reading…') + '</b></div>' +
    '<div><span>All fees</span><b>' + (!c ? 'reading…' : !some ? '—' : c.feesUsd === null || c.pct === null
      ? usdtTxt(q.fee) + ' USDT + about ' + trxTxt(c.trxSun) + ' TRX'
      : 'about ' + TX.usdTxt(c.feesUsd) + ', ' + TX.pctTxt(c.pct) + ' of the deal (' + usdtTxt(q.fee) + ' USDT + ' + trxTxt(c.trxSun) + ' TRX at $' + Number(live.trx_usd).toFixed(3) + ')') + '</b></div>' +
    '<div><span>Keep in the Tron wallet</span><b>' + (c ? 'at least ' + trxTxt(c.holdSun) + ' TRX for the network fee, approving and locking' : 'reading…') + '</b></div>' +
    '<div><span>You receive</span><b>' + (q.lunc > 0n ? amt(q.lunc, 6) : '0') + ' LUNC on this address, no gas needed</b></div>';
  const w = TW.current();
  const msg = q.err || (!addrOf() ? 'Open a wallet first.' : !w ? 'Connect a Tron wallet above to pay.' : '');
  FORM_MSG = msg;
  tell(msg, !!q.err);
  paintPay();
  $('#tr-bb-pay').textContent = w ? 'Pay with ' + w.name + (w.kind === 'walletconnect' ? ' (phone)' : '') : 'Connect a Tron wallet first';
}

/* ---------------- paying ---------------- */
// one call: build it here, have the Tron wallet sign it, send it, wait for its receipt
// spec.another(signed): whether a transaction the wallet rebuilt is still
// acceptable (only an approve with another cap); any other change is refused
async function call(w, spec, onSigned){
  // a window of a few minutes to read and confirm in the wallet (a phone over WalletConnect)
  const built = await TX.buildCall(TRON, Object.assign({ owner: w.address }, spec)), end = now() * 1000 + TX.SIGN_WINDOW_MS;
  const tx = await TX.withExpiration(built, end);
  if (spec.ready) spec.ready(end);                         // when this transaction expires
  // disconnected here, or another wallet connected, while it was being built.
  // The same address connected again is another session too: what was reviewed
  // in the one before is not asked in this one (#137 review 2)
  if (TW.current() !== w) throw new Error('The Tron wallet was disconnected meanwhile. Nothing was signed.');
  const signed = await w.sign(tx);
  if (!signed || !signed.signature) throw new Error('the Tron wallet returned no signature; nothing was sent');
  if (signed.txID !== tx.txID && !(spec.another && await spec.another(signed))) throw new Error('the Tron wallet returned another transaction than the one built here; nothing was sent');
  if (onSigned) onSigned(signed.txID, signed);
  const txid = await TX.broadcast(TRON, signed);
  const r = await TX.waitReceipt(TRON, txid);
  if (!r) throw Object.assign(new Error('the transaction is not in a block yet (' + txid.slice(0, 10) + '…); this wallet keeps checking'), { pending: txid });
  if (!r.ok) throw Object.assign(new Error('the transaction failed on Tron (' + r.result + ', ' + txid.slice(0, 10) + '…)'), { failed: true });
  return txid;
}

/* Each Pay registers the buy (an intent) before paying, and the Worker lets a
   buyer have only a few started and not finished: a Pay that was then not
   paid (cancelled, expired) still counts until its intent ends. With the count
   full, the screen reads when the first of this wallet's unpaid intents ends
   and counts down to it, Pay disabled meanwhile. */
// The started-buys countdown, per wallet (#101 review): each wallet keeps the
// end of its own countdown; a wallet change shows the new wallet's, or none.
const ROOM = { at: new Map(), head: new Map(), timer: 0, shown: false };
const mmss = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const roomLeft = me => Math.max(0, (ROOM.at.get(me) || 0) - now());
// Pay is off for the wallet open now while its own buy is going through or its
// countdown runs, never because of another wallet's countdown (#101 review 3);
// and off for every wallet while a buy is being signed, whichever Terra
// account started it: one Tron wallet, one prompt at a time (#102 review 6)
const PAYING = new Set();
// The one test for Pay, wherever it is painted from: the form can be paid (a
// valid amount, both wallets, this offer's quote, a relayer), and nothing
// holds it (#123 review 2)
function payReady(){
  const q = buyTerms();
  return !!q && !q.err && !!addrOf() && !!TW.current() && !!QUOTE && QUOTE.offer === BUYING.id && !!relayerUrl();
}
function paintPay(){ const a = addrOf(), b = $('#tr-bb-pay'); if (b) b.disabled = !payReady() || PAYING.has(a) || !!roomLeft(a) || !!SIGNING; }
function showRoom(me){
  clearInterval(ROOM.timer); ROOM.timer = 0;
  const btn = $('#tr-bb-pay');
  if (!roomLeft(me)) {
    ROOM.at.delete(me);
    // another wallet's countdown leaves the screen with it; any other message stays
    if (ROOM.shown) { tell(''); ROOM.shown = false; }
    paintPay();
    return;
  }
  const head = ROOM.head.get(me) || '';
  const tick = () => {
    if (addrOf() !== me) { clearInterval(ROOM.timer); return; }
    const left = roomLeft(me);
    if (left <= 0) { clearInterval(ROOM.timer); ROOM.at.delete(me); ROOM.shown = false; paintPay(); tell('You can press Pay again now.'); return; }
    btn.disabled = true; ROOM.shown = true;
    tell(head + ' You can press Pay again in ' + mmss(left) + '. Nothing was paid.', true);
  };
  tick();
  ROOM.timer = setInterval(tick, 1000);
}
async function waitForRoom(me, m){
  const max = (String(m).match(/at most (\d+)/) || [, ''])[1];
  const all = buysOf(me);
  const ids = Object.keys(all).filter(k => all[k] && all[k].intent && !all[k].lockTx && (all[k].stage === 'cancelled' || all[k].stage === 'paying')).slice(-6);
  const ends = [];
  await Promise.all(ids.map(async k => {
    try { const i = await api('/tron/intents/' + k); if (i && i.state === 'open' && Number(i.expires) > now()) ends.push(Number(i.expires)); } catch (e) {}
  }));
  const head = 'You already have ' + (max || 'the most') + ' buys started and not finished: each Pay registers one before paying, and one that was not paid still counts until it ends.';
  const at = ends.length ? Math.min.apply(null, ends) : 0;
  // the answer is kept with the wallet it was asked for; the screen changes
  // only if that wallet is still the one open (#101 review 3)
  if (!at) {
    ROOM.at.delete(me);
    if (addrOf() !== me) return;
    showRoom(me);
    tell(head + ' Finish the ones under Your buys or wait for them to end, then press Pay again. Nothing was paid.', true);
    return;
  }
  ROOM.at.set(me, at); ROOM.head.set(me, head);
  if (addrOf() === me) showRoom(me);
}

// why the offers service did not register a buy, for the buyer
function intentRefusal(e){
  const code = e && e.code, m = e && e.message ? String(e.message) : String(e);
  if (code === 'tron_paused' || /^the chain's burn tax is now /.test(m)) return pausedMsg(m, 'USDT').replace(' Nothing was paid.', '');
  if (code === 'rate_limited') return 'Too many buys were registered from here just now. Try again in a minute.';
  if (code === 'intents_full') return 'Too many buys are waiting on this offer right now. Try again in a few minutes.';
  if (!e || !e.status) return 'The offers service could not be reached to register this buy. Try again in a moment.';
  return m;
}

async function pay(){
  if (holdForSigning()) return;              // another buy is being signed, from this account or another
  const q = buyTerms();
  if (!q || q.err) return;
  // The offer and the total the buyer saw when they pressed Pay. Checks that
  // run on after another offer is picked write nothing on its form; a need
  // above what was seen at the click stops for a second click (#102 review 4).
  const picked = BUYING;
  const saw = SHOWN && picked && SHOWN.offer === picked.id ? Object.assign({}, SHOWN) : null;
  const here = () => BUYING === picked;
  const sayHere = (sel, m, bad) => { if (here()) { if (sel === '#tr-bb-msg') tell(m, bad); else say(sel, m, bad); } };
  const me = addrOf();
  const w = TW.current();
  const btn = $('#tr-bb-pay');
  if (!me) { sayHere('#tr-bb-msg', 'Open a wallet first.', true); return; }
  if (!w) { sayHere('#tr-bb-msg', 'Connect a Tron wallet first.', true); return; }
  if (!(await needTerms())) { sayHere('#tr-bb-msg', 'Accept the Terms of Use to buy.', true); return; }
  if (roomLeft(me) || PAYING.has(me)) return;          // this wallet's countdown is running, or its buy is under way
  PAYING.add(me); paintPay();
  let id = null, signing = false;
  // Frontier locked since the click: neither signature is asked (E08-03)
  const session = LOCKS, still = () => { if (LOCKS !== session) throw Object.assign(new Error(LOCKED), { late: true }); };
  try {
    sayHere('#tr-bb-msg', 'Checking the offer and the rules…');
    const p = await rules();
    await terraPolicy();                     // the Terra rules this wallet accepts, or it stops here
    // the offer as it stands now, not as the book showed it
    let fresh;
    try { fresh = await api('/tron/offers/' + encodeURIComponent(q.o.id)); }
    catch (e) { sayHere('#tr-bb-msg', e.status === 404 ? 'This offer is no longer available.' : 'The offer could not be checked just now. Try again in a moment.', true); return; }
    if (!fresh.live) { sayHere('#tr-bb-msg', 'This offer was cancelled or is no longer shown to buyers.', true); return; }
    // the operator's Tron pause (widgets#90) or the burn-tax pause: new buys stop
    // here; buys already registered go on to payment or refund (#86, item 4)
    // (the Tron routes give both reasons; one of the GRAM pair alone is not among them)
    pairNotice('#tr-notice', '', fresh.paused, 'USDT');
    if (fresh.paused) { sayHere('#tr-bb-msg', pausedMsg(fresh.paused, 'USDT'), true); return; }
    if (fresh.price !== q.o.price || fresh.maker_tron !== q.o.maker_tron) { sayHere('#tr-bb-msg', 'The seller changed this offer. Open it again before paying.', true); return; }
    if (BigInt(fresh.remaining_lunc) < q.lunc || BigInt(fresh.min_lunc) > q.lunc || Number(fresh.expires) < now() + p.answer_window_sec) {
      sayHere('#tr-bb-msg', 'This offer cannot take ' + amt(q.lunc, 6) + ' LUNC any more (taken by someone else, or ending soon).', true); return;
    }
    // the size a deal can have, by the rules read just now: nothing is
    // registered that the service would refuse (E04-03)
    const fits = dealRange(fresh, p);
    if (!fits || q.lunc < fits.lo || q.lunc > fits.hi) {
      if (!here()) return;
      BUYING = Object.assign({}, picked, { min_lunc: fresh.min_lunc, max_lunc: fresh.max_lunc, remaining_lunc: fresh.remaining_lunc });
      offerHead(BUYING); quote();
      tell(fits ? 'One deal on this offer can be from ' + amt(fits.lo, 6) + ' to ' + amt(fits.hi, 6) + ' LUNC. Nothing was paid.' : NO_DEAL + ' Nothing was paid.', true);
      return;
    }
    // the lock's timeout is worked out from this device's clock
    const clk = await clockProblem(true);
    if (clk) { sayHere('#tr-bb-msg', clk + '. Set the time to automatic and try again.', true); return; }
    const hold = await api('/tron/holds/' + encodeURIComponent(me));
    if (Number(hold && hold.hold_until) > now()) {
      sayHere('#tr-bb-msg', 'This address left a seller’s LUNC unclaimed after an answer, so it can buy again from ' +
        new Date(Number(hold.hold_until) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '.', true);
      return;
    }
    // every buy is registered with the offers service before anything is paid
    // (#86, item 4): the registration is signed with the Terra key, so the
    // wallet must be open with its PIN
    if (!S.MNEMONIC) { sayHere('#tr-bb-msg', 'Open the wallet with your PIN first: each buy is registered with the offers service before anything is paid.', true); return; }
    const qt = await api('/tron/quote?offer=' + encodeURIComponent(fresh.id));
    const nf = BigInt(qt.network_fee);
    // the paying address must hold it all before anything is signed
    const [usdt, trx, allowed] = await Promise.all([TX.usdtBalance(TRON, w.address), TX.trxBalance(TRON, w.address), TX.usdtAllowance(TRON, w.address, TRON.htlc)]);
    // the buyer signs only a cost they have seen: a network fee above the one
    // on screen (or one for another offer) is shown first, and Pay pressed again
    // (#102 review). A lower one is simply taken.
    // The whole TRX requirement is compared, not only the relayer's fee: an
    // allowance lowered since the screen was drawn adds the approve (#102 review 2)
    if (!here()) return;                     // another offer is on screen now: nothing registered, its form untouched
    // another buy started meanwhile (from another Terra account on this page)
    // is being signed: this one stops before registering (#102 review 6)
    if (SIGNING) { sayHere('#tr-bb-msg', SIGNING_MSG + ' Nothing was paid for this one.', true); return; }
    // the amount on screen is the amount signed: one changed since the click
    // stops here, and Pay is pressed again on the new total (#102 review 6)
    const nowTerms = buyTerms();
    if (!nowTerms || nowTerms.lunc !== q.lunc) {
      quote();
      sayHere('#tr-bb-msg', 'The amount changed after Pay was pressed. Check the total above and press Pay again. Nothing was paid.', true);
      return;
    }
    const seen = saw && saw.offer === fresh.id ? saw : null;
    const shown = seen ? seen.fee : null;
    const shownCost = seen ? { trxSun: seen.trxSun, holdSun: seen.holdSun } : null;
    const cost = costOf(q, qt, allowed);
    QUOTE = Object.assign({}, qt, { offer: fresh.id });
    ALLOW = { addr: w.address, v: allowed };
    const cur = { fee: nf, energyPrice: qt.energy_price, need: q.usdt + q.fee, approve: cost.approve, allowed: allowed, trxSun: cost.trxSun, holdSun: cost.holdSun };
    const changes = seen ? quoteChanges(seen, cur) : [];
    // the TRX to keep counts on its own: with a lower relayer fee and dearer
    // energy it goes up while the total goes down (#126 review)
    if (!shownCost || changes.length || cost.trxSun > shownCost.trxSun || cost.holdSun > shownCost.holdSun) {
      quote();
      // the part that moved is named, with whether an approve is needed; nothing
      // is registered or signed before Pay is pressed again on the new total
      sayHere('#tr-bb-msg', (!shownCost ? 'The network fee is ' + trxTxt(nf) + ' TRX. '
        : 'This buy changed since you saw it: ' + (changes.length ? changes.join('; ') : 'it now needs at least ' + trxTxt(cost.holdSun) + ' TRX (it was ' + trxTxt(shownCost.holdSun) + ')') + '. ' + approveLine(cur) + ' ')
        + 'Check the new total above and press Pay again. Nothing was paid.', true);
      return;
    }
    if (usdt < q.usdt + q.fee) { sayHere('#tr-bb-msg', w.name + ' holds ' + usdtTxt(usdt) + ' USDT; this buy needs ' + usdtTxt(q.usdt + q.fee) + '.', true); return; }
    if (trx < cost.holdSun) { sayHere('#tr-bb-msg', w.name + ' holds ' + trxTxt(trx) + ' TRX; keep at least ' + trxTxt(cost.holdSun) + ' TRX for the network fee and the energy of ' + (allowed >= q.usdt + q.fee ? 'locking' : 'approving and locking') + '.', true); return; }

    // a cost that went down is on the form before anything is signed, as one
    // that went up is (E04-02)
    quote();
    // from here on this offer's form stays as it is until the payment ends:
    // set with no wait since the check above that it is still on screen
    SIGNING = { offer: fresh.id }; signing = true;
    $('#tr-bb-lunc').readOnly = true;

    const secret = crypto.getRandomValues(new Uint8Array(32));
    const hash = await sha256hex(secret);
    const bt = await TX.buyerTerms({ policy: p, offer: fresh, me: me, lunc: q.lunc, refundTo: w.address, networkFee: nf, hash: hash, now: now() });
    id = bt.id;
    // the secret is kept BEFORE any USDT moves: without it the LUNC could not be claimed
    saveBuyOf(me, id, { offerId: fresh.id, lunc: String(q.lunc), usdt: String(bt.amount), fee: String(bt.fee), terms: bt.terms,
      secret: toHex(secret), hash: hash, payer: w.address, htlc: TRON.htlc, stage: 'paying', created: now() });
    const kept = buysOf(me)[id];
    if (!kept || kept.secret !== toHex(secret)) { sayHere('#tr-bb-msg', 'Frontier could not save the swap details on this device. No payment was made. Try again. A private browser window does not keep data.', true); return; }

    // registered before paying: the seller is told when the lock shows up on
    // Tron, even if this page is never opened again, and the relayer can
    // refund it. A buy the offers service did not register is not paid, for
    // any reason: a full cap, the rate limit, a pause (#86, item 4).
    sayHere('#tr-bb-msg', 'Registering your buy…');
    try {
      const intent = JSON.stringify({ type: 'htlc-take-intent-tron', v: 1, network: NET.name, offer_id: fresh.id,
        lock: id, taker_terra: me, lunc: String(q.lunc), ts: now() });
      const reg = await api('/tron/intents', Object.assign(await signArbitrary(S.MNEMONIC, me, intent), { terms: bt.terms }));
      saveBuyOf(me, id, { intent: true, intentAt: now(), intentEnds: Number(reg && reg.expires) || 0 });
    } catch (e) {
      saveBuyOf(me, id, { stage: 'cancelled' });
      const m = e && e.message ? e.message : String(e);
      // each Pay registers the buy before paying; one that was then not paid
      // still counts until it ends on its own
      if (/takes per buyer can wait/.test(m)) await waitForRoom(me, m);
      else sayHere('#tr-bb-msg', intentRefusal(e) + ' Nothing was paid.', true);
      return;
    }
    const need = bt.amount + bt.fee;
    // the approve asks for whole USDT, rounded up: the TronLink extension shows a
    // cap of 1.000386 as "1" and signs that, which the lock then cannot use.
    // The cap only lets the swap contract take USDT inside a lock this wallet
    // signs, for exactly that lock's amount.
    const cap = (need + 999999n) / 1000000n * 1000000n;
    if (allowed < need) {
      // TronLink may show the cap filled in, or an empty "Custom spending cap" field:
      // the number to type is said first and plainly
      sayHere('#tr-bb-msg', 'Sign 1 of 2 in ' + w.name + '. If it asks for a spending cap, enter ' + usdtTxt(cap) + ' (USDT). ' +
        'It lets the swap contract take up to ' + usdtTxt(cap) + ' USDT; this buy uses ' + usdtTxt(need) + '.');
      const [owner, token, spender] = await Promise.all([tronHexOf(w.address), tronHexOf(TRON.usdt), tronHexOf(TRON.htlc)]);
      await call(w, { contract: TRON.usdt, sig: TX.SIG.approve, param: await TX.encodeApprove(TRON.htlc, cap), feeLimit: APPROVE_LIMIT, ready: still,
        another: async signed => { const a = await TX.approveOf(signed); return !!a && a.owner === owner && a.token === token && a.spender === spender; } });
      // the cap as Tron holds it now, whatever was typed in the wallet
      const now2 = await TX.usdtAllowance(TRON, w.address, TRON.htlc);
      if (now2 < need) {
        saveBuyOf(me, id, { stage: 'cancelled' });
        sayHere('#tr-bb-msg', 'The spending cap set in ' + w.name + ' is ' + usdtTxt(now2) + ' USDT, below the ' + usdtTxt(need) + ' this buy needs. Nothing was locked: press Pay again and keep a cap of ' + usdtTxt(cap) + ' USDT or more.', true);
        return;
      }
    }
    // the approve may have taken its whole window: the lock is signed only if
    // the offers service will still take it once it lands (#101 review)
    const kept2 = buysOf(me)[id] || {}, LATE = 'The approval took too long for this lock to reach the seller in time. Nothing was locked: press Pay again.';
    // asked again when the transaction is ready, right before the wallet is
    // asked to sign: preparing it takes a while too (E05-01)
    const inTime = () => TX.lockTimeLeftOk(p, bt.terms.timeout, now()) && TX.intentCoversLock(p.intent_ttl_sec, kept2.intentAt, now(), kept2.intentEnds);
    if (!inTime()) { saveBuyOf(me, id, { stage: 'cancelled' }); sayHere('#tr-bb-msg', LATE, true); return; }
    sayHere('#tr-bb-msg', 'Sign ' + (allowed < need ? '2 of 2' : 'in ' + w.name) + ': lock ' + usdtTxt(need) + ' USDT and ' + trxTxt(nf) + ' TRX…');
    await call(w, { contract: TRON.htlc, sig: TX.SIG.lock, param: await TX.encodeTerms(bt.terms), callValue: nf, feeLimit: LOCK_LIMIT,
      ready: () => { still(); if (!inTime()) throw Object.assign(new Error(LATE), { late: true }); } },
      txid => saveBuyOf(me, id, { stage: 'sent', lockTx: txid, sentAt: now() }));
    sayHere('#tr-bb-msg', '');
    // the form closed is this buy's own: nothing else could be opened meanwhile
    $('#tr-buybox').hidden = true; BUYING = null;
    unhold(); signing = false;
    buzz('success');
    // from here on the purchase is followed in its own window
    if (addrOf() === me) { drawBuys(); openWin(id); }
    await announce(me, id);
  } catch (e) {
    const m = String(e && e.message || e);
    const b = id && buysOf(me)[id];
    // turned down in the wallet; not a node refusing a transaction (e.refused), as
    // in "Tron refused the transaction: TRANSACTION_EXPIRATION_ERROR"
    const rejected = !(e && e.refused) && /reject|declin|cancel|denied|refus/i.test(m);
    if (b && b.stage === 'paying') saveBuyOf(me, id, { stage: 'cancelled' });
    sayHere('#tr-bb-msg', b && b.stage === 'sent' ? 'Your lock was sent; this wallet follows it on Tron (see Your buys).'
      : rejected ? 'Cancelled in the Tron wallet. Nothing was locked.' : m + (b && b.stage !== 'sent' && !(e && e.late) ? ' Nothing was locked.' : ''), !(b && b.stage === 'sent'));
    if (!e || !(e.pending || e.late)) report_('tron-buy', e);
  } finally {
    if (signing) unhold();
    PAYING.delete(me); paintPay(); drawBuys();
  }
}

// the take, told to the Worker (the intent may have done it already: 200)
async function announce(me, id){
  const b = buysOf(me)[id];
  if (!b) return;
  // what became of the buy while the service was answering stands
  const same = () => (buysOf(me)[id] || {}).stage === b.stage;
  try {
    await api('/tron/takes', { offerId: b.offerId, takerTerra: me, lunc: b.lunc, terms: b.terms });
    if (same()) saveBuyOf(me, id, { stage: 'announced', problem: null });
  } catch (e) {
    if (!same()) return;
    if (e && e.status === 409 && /already announced/.test(e.message || '')) {
      try { const t = await api('/tron/takes/' + id); if (!same()) return; if (t && t.taker_terra === me) { saveBuyOf(me, id, { stage: 'announced', problem: null }); return; } } catch (x) {}
    }
    if (e && (e.status >= 500 || e.status === 429 || !e.status)) saveBuyOf(me, id, { problem: 'The offers service did not take the announcement yet (' + (e.status || 'no answer') + '); trying again.' });
    else saveBuyOf(me, id, { stage: 'unanswered', problem: 'The offers service refused this purchase: ' + (e && e.message || e) + '. Your USDT comes back with "Get my USDT back" after ' + new Date(Number(b.terms.timeout) * 1000).toLocaleString() + '.' });
  }
}

/* ---------------- following a buy ---------------- */
async function sellerLock(b, take){
  const q = btoa(JSON.stringify({ lock: { id: Number(take.terra_lock_id) } }));
  const path = '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q;
  const reads = await Promise.all([NET.lcd].concat(NET.lcd2 ? [NET.lcd2] : [])
    .map(u => getJSON(u + path, 8000, 2).then(r => (r && r.data) || null, () => null)));
  let taxBps;
  try { taxBps = await taxBpsFor(await terraPolicy()); } catch (e) { return [e.message]; }
  // its end, kept with the buy at once: the button for the buyer's own claim
  // depends on it (E05-06)
  if (reads[0] && Number(reads[0].timeout)) take.lockEnds = Number(reads[0].timeout);
  return TX.sellerLockProblems({ reads: reads, b: b, me: addrOf(), taxBps: taxBps, terraGap: NET.policy.terra_gap_sec, claimMargin: CLAIM_MARGIN, now: now() });
}
// a fresh read of the seller's lock, null if it cannot be read
async function terraLockRead(id){
  const q = btoa(JSON.stringify({ lock: { id: Number(id) } }));
  const d = await getJSON(NET.lcd + '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q, 8000, 1);
  return (d && d.data) || null;
}
async function terraLock(id){
  const q = btoa(JSON.stringify({ lock: { id: Number(id) } }));
  return (await getJSON(NET.lcd + '/cosmwasm/wasm/v1/contract/' + NET.htlc + '/smart/' + q, 8000, 1)).data || {};
}
// The relayer's answer is read, not only its HTTP status: a 200 that holds the
// secret back is shown as such, with the deadline and the buyer's own claim,
// never as the relayer claiming (audit C022)
// What the buyer reads when the relayer cannot take the claim: "claim it
// yourself" only while the button is there. The same two conditions as the
// button (selfClaimOk): time left (TX.selfClaimLeft) and a wallet that can
// sign here. Otherwise what to do instead, and when the USDT comes back
// (DEC13, the same rule as on GRAM). Recomputed on each round, so a saved
// "claim yourself" goes when the button does.
const claimLeft = b => TX.selfClaimLeft(b.terraTimeout, now(), CLAIM_MARGIN);
const dateOf = t => new Date(Number(t) * 1000).toLocaleString();
const usdtBackText = b => ' after the Tron lock ends (' + dateOf(b.terms.timeout) + ')';
const watchClaimText = b => 'This wallet is watch-only here and cannot sign the claim. To claim the LUNC, import its recovery phrase on this device before ' + dateOf(Number(b.terraTimeout) - CLAIM_MARGIN / 2) + '.';
// Tron says the seller took the USDT (final, or seen and being confirmed): from
// then on nothing here may promise it back, whatever was true before and
// whatever Terra answers (#139 review 5)
const paidOut = b => b.final === 'claimed' || b.ending === 'claimed';
const lateClaimText = b => paidOut(b) ? line(b) : !claimLeft(b)
  ? 'The seller’s lock ends too soon to claim the LUNC safely, so nothing is claimed and the secret stays here. Your USDT comes back' + usdtBackText(b) + ': Frontier then shows “Get my USDT back”.'
  : canSign() ? 'The seller’s lock ends too soon for the relayer to claim in time. The secret stays here: claim the LUNC yourself now.'
  : watchClaimText(b) + ' Otherwise your USDT comes back' + usdtBackText(b) + '.';
// buys whose seller's lock could not be read on the last round (this session only)
const UNREAD = new Set();
const UNREAD_TEXT = 'The seller\u2019s lock could not be read just now, so this still needs confirmation. Frontier reads it again in a few seconds.';
const relayerDownText = b => 'The relayer is not reachable; Frontier keeps trying.' + (b.terraTimeout && !claimLeft(b) ? ' It is too late to claim the LUNC yourself safely. If it is not claimed, your USDT comes back' + usdtBackText(b) + '.'
  : canSign() ? ' If it stays down, claim the LUNC yourself when the button appears.'
  : b.terraTimeout ? ' ' + watchClaimText(b) + ' If it is not claimed, your USDT comes back' + usdtBackText(b) + '.' : '');
// What a card says about a claim in progress, worked out again at every
// drawing from the reason kept (claimWhy), with the same check as the button:
// a round that cannot read the lock leaves no "claim yourself now" without
// its button (#119 review 2, the same as on GRAM).
function problemOf(id, b){
  if (paidOut(b)) return '';
  if (b.stage !== 'claiming') return b.problem || '';
  if (inDoubt(b)) return '';
  const why = b.claimWhy || (/claim the LUNC yourself (now|when)/.test(b.problem || '') ? 'late' : '');
  let text = why === 'down' ? relayerDownText(b) : why && b.terraTimeout ? lateClaimText(b) : b.problem || '';
  if (why === 'down' && selfClaimOk(b)) text = text.replace(' If it stays down, claim the LUNC yourself when the button appears.', ' You can claim the LUNC yourself now.');      // the button is there
  return UNREAD.has(id) ? (text ? text + ' ' : '') + UNREAD_TEXT : text;
}
// Whether the relayer ever confirmed it holds this claim, kept apart from the
// last try to reach it (`handed`, as on GRAM): a request that fails later does
// not undo it, so the buy is never called "not handed over" again, and the
// relayer is asked again whatever the time left (#119 review 3). A record from
// before `handed` was kept has it only in its last answer.
const CONFIRMED = ['accepted', 'retrying', 'held'];
const handedOver = b => !!b.handed || CONFIRMED.includes(b.relay);
async function handToRelayer(me, id, b){
  // the first handoff only with time for the relayer to take it (audit C027);
  // once the relayer holds the pair, a repeat is answered from its store
  if (!handedOver(b) && b.terraTimeout && !TX.handoffLeft(b.terraTimeout, now(), CLAIM_MARGIN)) {
    const late = lateClaimText(b);
    if (b.relay !== 'late' || b.problem !== late || b.claimWhy !== 'late') saveBuyOf(me, id, { relay: 'late', problem: late, claimWhy: 'late' });
    return;
  }
  let problem = null, why = null, relay = 'unavailable';
  try {
    const r = await fetch(relayerUrl() + '/tron/claim', { method: 'POST', headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(15000), body: JSON.stringify({ terraLockId: b.terraLockId, lock: id, secret: b.secret }) });
    let body = null;
    try { body = await r.json(); } catch (e) {}
    relay = TX.relayState(r.status, body);
    if (!r.ok) problem = r.status >= 500 || r.status === 429 ? 'The relayer is busy (' + r.status + '), trying again.' : 'The relayer refused: ' + ((body && body.error) || r.status);
  } catch (e) { problem = relayerDownText(b); why = 'down'; }
  const patch = {};
  if (problem !== (b.problem || null)) patch.problem = problem;
  if (why !== (b.claimWhy || null)) patch.claimWhy = why;
  // an answer that confirms nothing leaves the last confirmed one in place,
  // marked as not checked: what became of the claim is not known until the
  // relayer answers again, or the seller's lock says it
  const sure = CONFIRMED.includes(relay), handed = sure || handedOver(b);
  if (handed && !b.handed) patch.handed = true;
  if ((sure || !handed) && relay !== b.relay) patch.relay = relay;
  if (handed && !sure !== !!b.unsure) patch.unsure = !sure;
  if (Object.keys(patch).length) saveBuyOf(me, id, patch);
}

const LIVE = ['paying', 'sent', 'announced', 'claiming', 'received', 'unanswered', 'refunding', 'recovered', 'settled'];

/* A buy this device does not hold (made on another device, or the browser's
   storage cleared) is found from the offers service (audit C020/C036): every
   buy paying this Terra address, with its terms. Such a buy has no secret
   here, so the only thing offered is the refund, once the Tron lock has
   ended: read from Tron, never taken from the service. A lock id that does
   not match its terms, a taker_ref that is not this address's for that offer
   and amount, an answer for another address, or a buy already known here, is
   left alone (#108 review). The service's pages are followed, five at most. */
const RECOVER_EVERY = 600, RECOVER_PAGES = 5;
let RECOVERED = { addr: '', at: 0 };
async function recoverBuys(me){
  if (!TRON || !me || (RECOVERED.addr === me && now() - RECOVERED.at < RECOVER_EVERY)) return 0;
  RECOVERED = { addr: me, at: now() };
  const list = [];
  let cursor = '';
  for (let page = 0; page < RECOVER_PAGES; page++) {
    let r;
    // the service down: asked again in a minute, not on every round
    try { r = await api('/tron/takes?taker=' + encodeURIComponent(me) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')); }
    catch (e) { if (!page) { RECOVERED.at = now() - RECOVER_EVERY + 60; return 0; } break; }
    if (!r || (r.taker && r.taker !== me)) break;           // an answer for another address: none of it is used
    list.push(...(r.buys || []));
    if (!r.next) break;
    cursor = String(r.next);
  }
  let found = 0;
  for (const t of list) {
    const id = String(t.lock_id || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id) || buysOf(me)[id] || t.lock_end || !t.terms || !t.offer_id) continue;
    let ok = false;
    try { ok = (await tronLockIdOf(t.terms)) === id && (await tronTakeRefOf(me, t.offer_id, t.lunc)) === String(t.terms.taker_ref).toLowerCase(); } catch (e) {}
    if (!ok) continue;
    saveBuyOf(me, id, { created: Number(t.created) || now(), stage: 'recovered', recovered: true, terms: t.terms,
      // the amounts from the verified terms (the lock id is built from them), not the service's row (Pablo, #109)
      usdt: String(t.terms.amount), fee: String(t.terms.fee), lunc: String(t.lunc || '0'), hash: String(t.terms.hash),
      htlc: TRON.htlc, lookedAt: 0, offerId: String(t.offer_id) });
    found++;
  }
  if (found) drawBuys();
  return found;
}
// the LUNC is here; the seller's USDT is claimed on Tron with the published
// secret. Reported as paid only once Tron says so. Never a refund from here:
// the buyer has the LUNC.
async function sellerPaid(me, id){
  const b = buysOf(me)[id], st = await endOf(me, id, b);
  if ((buysOf(me)[id] || {}).stage !== b.stage) return;
  if (st === 'claimed') saveBuyOf(me, id, { stage: 'done', sellerPaid: true });
  else if (st === 'refunded') saveBuyOf(me, id, { stage: 'done', sellerPaid: false });
}
// The lock's state for a buy. An end is taken only once a solidified block says
// the same: the latest block can still change, and a buy closed on it alone lost
// its refund button for good (#108 review 2, E08-04). Until then, and also when
// the solidified block cannot be read, it is 'closing': the end that was seen is
// kept (`ending`), nothing is signed, and the buy goes on being read. Should the
// lock be open again, the refund is offered again (E08-10).
const CLOSING = { refunded: 'closing-refunded', claimed: 'closing-claimed' };
const closing = st => (st === CLOSING.refunded ? 'refunded' : st === CLOSING.claimed ? 'claimed' : null);
// Two reads can be under way at once, the watcher's and a click's. Each has its
// number: the answer to an older one may bring a final end, but takes nothing
// away that a newer one said ('stale', #139 review). An end is kept the moment
// the latest block shows it, before the final one is waited for: the button is
// gone meanwhile. Only a read that starts after that can say the lock is open
// again: one already on its way may come from a node that is behind. The other
// tabs have their own numbers, so the ends they saw are counted in the record
// (`ends`): an answer asked for before the last one is as old as here. And only
// "open" takes an end back: a node that does not know the lock, or does not
// answer, says nothing about it (#139 review 2).
let READ_NO = 0;
const READS = new Map();         // lock -> answers to reads up to this number are of no use
async function endOf(me, id, b){
  const n = ++READ_NO, seen = () => endsOf(buysOf(me)[id]), before = seen();
  const st = await lockState(netOf(b), id);
  const older = (READS.get(id) || 0) >= n || seen() !== before;
  if (!CLOSING[st]) {
    if (older) return 'stale';
    const kept = (buysOf(me)[id] || {}).ending;
    if (kept && st !== 'open') return CLOSING[kept];
    READS.set(id, n);
    return st;
  }
  if (!older) { READS.set(id, READ_NO); keepEnding(me, id, st); }
  const mark = READS.get(id), after = seen();
  let solid = null;
  try { solid = await solidLockState(netOf(b), id); } catch (e) {}
  if (solid === st) { endBuy(me, id, st); return st; }
  return older || READS.get(id) !== mark || seen() !== after ? 'stale' : CLOSING[st];
}
// a buy whose Tron lock has no end taken yet: at each of these stages an end is
// kept the moment it is seen (#139 review 3)
const OPEN = ['recovered', 'paying', 'sent', 'announced', 'unanswered', 'refunding'];
function keepEnding(me, id, st){
  const x = buysOf(me)[id];
  if (!x || !OPEN.includes(x.stage)) return;
  saveBuyOf(me, id, { ending: st });                       // seen again: counted again
  if (x.ending !== st && addrOf() === me) drawBuys();
}
// read open again after an end was seen: a review opened before that is over
function reopened(me, id){
  saveBuyOf(me, id, { ending: null });
  if (REVIEW && REVIEW.id === id && REVIEW.ready) REVIEW = null;
}
// A buy whose end is final on Tron. Written here and nowhere else, the moment a
// solidified block says it (endOf), whatever the buy has become since the read
// began: a final end is never late, so no caller can lose it (#139 review 4).
function endBuy(me, id, st){
  const b = buysOf(me)[id];
  if (!b || !OPEN.includes(b.stage)) return;
  if (b.stage === 'recovered') { saveBuyOf(me, id, { stage: st === 'refunded' ? 'refunded' : 'done', closed: true, ending: null, final: st }); return; }
  if (st === 'refunded') { saveBuyOf(me, id, { stage: 'refunded', problem: null, ending: null, final: st }); usdtBack(me, id, b); }
  // the USDT went to the seller. With their lock known, Terra says whether the
  // LUNC came; without it, nothing here proves that it did (E08-12)
  else saveBuyOf(me, id, b.terraLockId ? { stage: 'claiming', since: now(), problem: null, claimWhy: null, ending: null, final: st } : { stage: 'settled', problem: null, ending: null, lookedAt: 0, final: st });
}
// The seller's lock of a buy that has none on this device, found through the
// offers service and read from Terra: received only if that lock is this buy's,
// pays this address, and is claimed.
async function proveLunc(me, id, b, same){
  const t = await api('/tron/takes/' + encodeURIComponent(id));
  if (!t.terra_lock_id) return;
  const l = await terraLock(t.terra_lock_id), taxBps = await taxBpsFor(await terraPolicy());
  same();
  // the same tests as before a claim (sellerLockProblems): this buy's hash, paid
  // here, in LUNC, and enough of it after the burn tax. A lock that does not say
  // one of them proves nothing (#139 review)
  let enough = false;
  try { enough = BigInt(l.amount) * (10000n - BigInt(taxBps)) / 10000n >= BigInt(b.lunc) && BigInt(b.lunc) > 0n; } catch (e) {}
  if (l && l.status === 'claimed' && String(l.hash || '').toLowerCase() === String(b.hash || b.terms.hash || '').toLowerCase() && l.recipient === me &&
      JSON.stringify(l.asset) === JSON.stringify({ native: { denom: 'uluna' } }) && enough)
    saveBuyOf(me, id, { stage: 'done', terraLockId: Number(t.terra_lock_id), sellerPaid: true });
}
const usdtBack = (me, id, b) => notify({ key: 'tron:refunded:' + id, wallet: me, kind: 'success', icon: 'USDT', label: 'Buy · USDT', title: 'Your USDT is back',
  text: usdtTxt(backOf(b)) + ' USDT went back to ' + short(b.terms.refund_to) + '.' });
const STALE = new Error('this buy moved on while it was being read');
let WATCHING = false;
async function watchBuys(){
  const me = addrOf();
  if (!TRON || !me || WATCHING) return;
  await recoverBuys(me);
  const all = buysOf(me);
  const ids = Object.keys(all).filter(k => LIVE.includes(all[k].stage));
  if (!ids.length) return;
  WATCHING = true;
  try {
    // the time the limits below are measured by (clock.js); read every five minutes
    try { await chainSkew(); } catch (e) {}
    for (const id of ids) {
      // read now, not before the round: the ones before it took their time
      const b = buysOf(me)[id];
      if (!b || !LIVE.includes(b.stage)) continue;
      // After every wait: the refund opened meanwhile, or sent, says what became
      // of this buy. An answer asked for before that is older, and is dropped
      // (#137 review 3)
      // A final end is recorded by the read itself: there is nothing left to do
      const same = st => {
        const x = buysOf(me)[id];
        if (st === 'stale' || st === 'refunded' || st === 'claimed' || !x || x.stage !== b.stage || x.refundTx !== b.refundTx) throw STALE;
      };
      try {
        if (b.stage === 'recovered') {
          // read from Tron on the current contract, else on the one it replaced
          if (b.lookedAt && now() - b.lookedAt < 300) continue;
          const before = endsOf(b);
          let st = await lockState(netOf(b), id);
          if (st === 'none' && TRON.htlc_before && b.htlc !== TRON.htlc_before) {
            const old = await lockState(Object.assign({}, TRON, { htlc: TRON.htlc_before }), id);
            same();
            if (old !== 'none') { st = old; saveBuyOf(me, id, { htlc: TRON.htlc_before }); }
          }
          // An end is taken only from a solidified block (#108 review): the
          // latest block can still change. Nothing on either contract is not an
          // end either: a lock can show a moment later, so it stays watched.
          const cur = Object.assign({}, TRON, { htlc: buysOf(me)[id].htlc || b.htlc });
          if (st === 'refunded' || st === 'claimed') {
            // kept before the final block is waited for, as in endOf
            if (endsOf(buysOf(me)[id]) === before) { keepEnding(me, id, st); if ((buysOf(me)[id] || {}).stage === 'recovered') saveBuyOf(me, id, { lookedAt: 0, unseen: false }); }
            let solid = null;
            try { solid = await solidLockState(cur, id); } catch (e) {}
            if (solid === st) endBuy(me, id, st);
            continue;
          }
          same();
          // as in endOf: only an "open" asked for after the last end seen takes it back
          const x = buysOf(me)[id];
          if (x.ending && st === 'none') continue;
          if (st === 'open' && endsOf(x) !== before) continue;
          if (x.ending) saveBuyOf(me, id, { ending: null });
          if (st === 'open' && refundOver(b)) saveBuyOf(me, id, { stage: 'unanswered', refundable: true, lookedAt: now(), unseen: false,
            problem: 'Found on the offers service: this device does not hold this buy, so it can only send your USDT back, to ' + short(b.terms.refund_to) + '. Your Tron lock has ended.' });
          else if (st === 'open') saveBuyOf(me, id, { lookedAt: now() >= Number(b.terms.timeout) ? 0 : now(), unseen: false });      // about to end: read again next round
          else saveBuyOf(me, id, { lookedAt: now(), unseen: true });
        } else if (b.stage === 'paying' || b.stage === 'sent') {
          const st = await endOf(me, id, b);
          same(st);
          if (st === 'open' && (buysOf(me)[id] || {}).ending) reopened(me, id);
          if (closing(st)) saveBuyOf(me, id, { stage: 'unanswered', refundable: true, ending: closing(st), lookedAt: 0 });
          else if (st === 'open' && refundOver(b)) {
            // never announced (the offers service down), and now expired: the
            // chain says the USDT can come back; announcing is pointless (#97 review 3)
            saveBuyOf(me, id, { stage: 'unanswered', refundable: true, lookedAt: now(),
              problem: 'Your Tron lock has ended before the seller could be told. Your USDT can come back now.' });
          }
          else if (st === 'open') { if (b.stage === 'paying') saveBuyOf(me, id, { stage: 'sent' }); if (now() < Number(b.terms.timeout)) await announce(me, id); }
          // the lock never landed: nothing moved. Not before the two signing
          // windows (approve, lock) and a margin have passed
          else if (now() - Number(b.sentAt || b.created) > 2 * TX.SIGN_WINDOW_MS / 1000 + 300) saveBuyOf(me, id, { stage: 'cancelled', problem: null });
        } else if (b.stage === 'settled') {
          if (b.lookedAt && now() - b.lookedAt < 60) continue;
          saveBuyOf(me, id, { lookedAt: now() });
          await proveLunc(me, id, b, same);
        } else if ((b.stage === 'unanswered' && b.ending) || ((b.stage === 'announced' || b.stage === 'unanswered') && refundOver(b))) {
          // the Tron lock has ended: whether the USDT can come back is read
          // from Tron with the saved terms, not from the offers service
          // (#97 review: a 503 or 404 there must not hide the refund)
          // every round for the first quarter of an hour: the relayer sends the
          // USDT back in it, and the button must not stay behind (audit E12, B03)
          if (b.stage === 'unanswered' && !b.ending && b.refundable && b.lookedAt && now() - Number(b.terms.timeout) > 900 && now() - b.lookedAt < 60) continue;
          const st = await endOf(me, id, b);
          same(st);
          if ((buysOf(me)[id] || {}).ending && !closing(st) && st !== 'refunded' && st !== 'claimed') reopened(me, id);
          if (closing(st)) { saveBuyOf(me, id, { stage: 'unanswered', refundable: true, ending: closing(st), lookedAt: now() }); continue; }
          if (st === 'open') saveBuyOf(me, id, { stage: 'unanswered', ending: null, refundable: true, lookedAt: now(),
            problem: b.stage === 'announced' ? 'Your Tron lock has ended without the seller’s LUNC reaching you. Your USDT can come back now.' : (b.problem || null) });
        } else if (b.stage === 'announced' || b.stage === 'unanswered') {
          if (b.stage === 'unanswered') { if (b.lookedAt && now() - b.lookedAt < 60) continue; saveBuyOf(me, id, { lookedAt: now() }); }
          const t = await api('/tron/takes/' + encodeURIComponent(id));
          same();
          if (t.taker_terra && t.taker_terra !== me) continue;
          if (Number(t.created)) TOLD_AT.set(id, Number(t.created));
          const fresh = t.terra_lock_id && !(b.stage === 'unanswered' && Number(t.terra_lock_id) === Number(b.terraLockId));
          if (t.status === 'locked' && fresh) {
            const problems = await sellerLock(b, t);
            same();
            if (problems.length) { saveBuyOf(me, id, { problem: 'The seller’s lock did not pass the check: ' + problems.join('; ') + '. The secret stays on this device; your USDT comes back after the timeout.' }); continue; }
            saveBuyOf(me, id, { stage: 'claiming', terraLockId: Number(t.terra_lock_id), terraTimeout: t.lockEnds || null, problem: null, since: now(), relay: null, handed: false, unsure: false });
            buzz('success');
            notify({ key: 'tron:locked:' + id, wallet: me, kind: 'info', icon: 'LUNC', label: 'Buy · USDT',
              title: 'The seller confirmed the deal', text: () => { const x = buysOf(me)[id] || {}; return x.claimWhy === 'late' ? 'Too little time is left for the relayer. Open the deal to claim the LUNC yourself.' : x.claimWhy ? 'The relayer is not answering yet. Open the deal to follow it.' : 'The LUNC arrives in about a minute.'; }, 
              // live: its words follow the relayer while the card is on screen (#137 review)
              live: true, valid: () => (buysOf(me)[id] || {}).stage === 'claiming' });
            drawBuys();
            await handToRelayer(me, id, buysOf(me)[id]);
          } else if (t.status === 'unanswered' && b.stage === 'announced') {
            saveBuyOf(me, id, { stage: 'unanswered' });
            notify({ key: 'tron:noanswer:' + id, wallet: me, kind: 'warn', icon: 'USDT', label: 'Buy · USDT', title: 'The seller did not answer',
              text: usdtTxt(backOf(b)) + ' USDT comes back to you: ' + dayTime(b.terms.timeout) + '.',
              valid: () => (buysOf(me)[id] || {}).stage === 'unanswered', actions: [{ label: 'Open', primary: true, run: () => openWin(id) }] });
          }
          else if (t.status === 'pending' && b.stage === 'unanswered') saveBuyOf(me, id, { stage: 'announced', problem: null });
        } else if (b.stage === 'claiming') {
          let l;
          try { l = await terraLock(b.terraLockId); } catch (e) { UNREAD.add(id); throw e; }
          same();
          if (l && l.status) UNREAD.delete(id); else UNREAD.add(id);
          if (l.status === 'claimed') {
            // the LUNC is here (Terra says so); the seller's USDT is reported
            // only once Tron says the lock was claimed (#97 review 3)
            saveBuyOf(me, id, { stage: 'received', problem: null });
            notify({ key: 'tron:bought:' + id, wallet: me, kind: 'success', icon: 'LUNC', label: 'Buy done · USDT',
              title: 'Received ' + amt(b.lunc, 6) + ' LUNC', text: 'It is on your Frontier address.' });
            document.dispatchEvent(new CustomEvent('frontier:tx', { detail: {} }));
            await sellerPaid(me, id);
          } else if (l.status === 'refunded' || (l.status === 'open' && now() >= Number(l.timeout))) {
            // the USDT went to the seller already: there is no refund to offer
            if (b.final) saveBuyOf(me, id, { stage: 'settled', problem: null, lookedAt: 0 });
            else saveBuyOf(me, id, { stage: 'unanswered', problem: 'The LUNC was not claimed before the seller’s lock expired. Your USDT comes back after the Tron lock’s timeout.' });
          } else if (l.status === 'open') {
            if (Number(l.timeout) !== b.terraTimeout) saveBuyOf(me, id, { terraTimeout: Number(l.timeout) });
            await handToRelayer(me, id, buysOf(me)[id]);
          }
        } else if (b.stage === 'received') {
          await sellerPaid(me, id);
        } else if (b.stage === 'refunding') {
          // the refund sent from here, reconciled with the chain: done, still
          // on its way, or failed / dropped, and then offered again
          const st = await endOf(me, id, b);
          same(st);
          if (closing(st)) { if (b.ending !== closing(st)) saveBuyOf(me, id, { ending: closing(st) }); continue; }
          if ((buysOf(me)[id] || {}).ending) saveBuyOf(me, id, { ending: null });
          const rc = st === 'open' && b.refundTx ? await TX.receipt(netOf(b), b.refundTx) : null;
          same();
          // the refund transaction's expiration; a record from the previous
          // version kept only the hash: it was signed before this wallet first
          // saw the record, so that moment stands in for the time it was sent
          // (#97 review 3)
          let sentAt = Number(b.refundAt) || Number(b.refundSeen) || 0;
          if (!b.refundExp && !sentAt) { sentAt = now(); saveBuyOf(me, id, { refundSeen: sentAt }); }
          const o = TX.refundOutcome({ state: st, receipt: rc, now: now(),
            expiration: b.refundExp || (sentAt + 120) * 1000 });
          if (o.next === 'retry') saveBuyOf(me, id, refundAgain(o.why));
        }
      } catch (e) { /* the next round reads again */ }
    }
  } finally { WATCHING = false; drawBuys(); }
}

/* ---------------- my buys ---------------- */
const STEP = { paying: 0, sent: 0, announced: 1, unanswered: 1, claiming: 2, received: 3, refunding: 1 };
const STEP_NAMES = ['You lock USDT', 'Seller locks LUNC', 'You receive LUNC'];
const FINAL = { done: 'Received', refunded: 'USDT back', cancelled: 'Not paid', settled: 'Closed on Tron' };
const ENDING = { refunded: 'Your USDT is on its way back. Tron is confirming it, about a minute.', claimed: 'Tron is confirming that this payment was closed, about a minute.' };
function line(b){
  const late = refundOver(b), wait = !late && (doubt(b.terms.timeout) || now() >= Number(b.terms.timeout));
  if (b.ending) return ENDING[b.ending];
  if (b.stage === 'settled') return SETTLED;
  if (b.stage === 'paying') return 'Sign in your Tron wallet. If you already did, this wallet finds the lock on Tron by itself.';
  if (b.stage === 'sent') return 'Your USDT is on its way into the lock on Tron. The seller is told as soon as it lands. Keep Frontier open until the LUNC arrives.';
  if (b.stage === 'announced') return 'The seller has been told. Waiting for them to lock your LUNC (up to ' + left(NET.policy.answer_window_sec) + '). Keep Frontier open: it hands the secret to the relayer once it has checked the seller’s lock.';
  if (b.stage === 'claiming' && b.final === 'claimed') return 'The seller received your USDT. This wallet could not verify yet that the LUNC arrived: Frontier keeps checking Terra.' +
    (selfClaimOk(b) ? ' You can also claim the LUNC yourself below.' : '');
  if (b.stage === 'claiming') {
    const ends = b.terraTimeout ? ' The seller’s lock ends at ' + clock(b.terraTimeout) + '.' : '';
    const head = 'The seller locked your LUNC and this wallet checked it ✓.';
    if (inDoubt(b)) return head + ' ' + CHECKING + ends;
    if (b.unsure) return head + ' The relayer confirmed earlier that it has the claim, but it cannot be asked right now: what became of it is not known yet.' + ends;
    if (b.relay === 'held') return head + ' The relayer holds back and will not claim it: too little time is left to do it safely.' + ends +
      (selfClaimOk(b) ? ' Claim it yourself below before then.' : ' If it is not claimed, your USDT comes back after the Tron lock’s timeout (' + clock(Number(b.terms.timeout)) + ').');
    if (b.relay === 'accepted') return head + ' The relayer accepted the claim and is sending it.' + ends;
    if (b.relay === 'retrying') return head + ' The relayer accepted the claim; its first try did not go through and it tries again.' + ends;
    if (b.relay === 'late') return head + ' It was not handed to the relayer: too little time was left.' + ends;
    return head + ' Handing the claim to the relayer: not confirmed by it yet.' + ends;
  }
  if (b.stage === 'recovered') return (b.unseen ? 'Found on the offers service, not visible on Tron yet: Frontier keeps looking. ' : 'Found on the offers service, not on this device. ')
    + 'This device does not hold the secret, so the LUNC cannot be claimed from here; your USDT can come back to ' + short(b.terms.refund_to) + ' after the Tron lock ends (' + clock(Number(b.terms.timeout)) + ').';
  // the seller did answer: it is the LUNC that was not claimed (E04-07)
  if (b.stage === 'unanswered' && b.terraLockId) return 'The LUNC was not claimed in time. ' + (wait ? CHECKING : 'Your USDT can come back ' + (late ? 'now.' : 'in ' + left(Number(b.terms.timeout) - now()) + '.'));
  if (b.stage === 'unanswered') return 'The seller did not answer. ' + (wait ? CHECKING : 'Your USDT can come back ' + (late ? 'now.' : 'in ' + left(Number(b.terms.timeout) - now()) + '.'));
  if (b.stage === 'refunding') return 'Refund sent. The USDT goes back to ' + short(b.terms.refund_to) + ' in a minute.';
  if (b.stage === 'received') return 'Received ' + amt(b.lunc, 6) + ' LUNC. The seller’s USDT is being released on Tron with the published secret.';
  if (b.stage === 'done') return 'Received ' + amt(b.lunc, 6) + ' LUNC.' + (b.sellerPaid === true ? ' The seller got the USDT.' : '');
  if (b.stage === 'refunded') return usdtTxt(backOf(b)) + ' USDT went back to ' + short(b.terms.refund_to) + '.';
  return 'Nothing was locked.';
}
const SETTLED = 'The USDT was released to the seller, but this device has no proof that the LUNC arrived. Check your LUNC balance, and tell the Delfos team if it is not there.';
const clock = t => new Date(Number(t) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// the button, from what this device last read of the lock; the same test runs
// on a fresh read after the review (audit C024)
// Close to its limit nothing is decided before the chain's time is known (audit
// E12, B02): the card and the window say CHECKING, and the time is asked for now
const CHECKING = 'Checking how much time is left…';
const inDoubt = b => b.stage === 'claiming' && !!b.terraTimeout && doubt(Number(b.terraTimeout) - CLAIM_MARGIN / 2) && !paidOut(b);
// a refund goes by what a block has proven, never by the clock (#140 review 6)
const refundOver = b => passed(b.terms.timeout);
const selfClaimOk = b => !!b.terraTimeout && !inDoubt(b) && !TX.selfClaimProblems({ b, me: addrOf(), now: now(), claimMargin: CLAIM_MARGIN, canSign: canSign(),
  l: { status: 'open', hash: b.hash, recipient: addrOf(), timeout: b.terraTimeout } }).length;
/* ---------------- the deal window (dealwin.js) ----------------
   Each purchase told to the window in a few words. It decides nothing: the
   cards below and these views read the same record, and the buttons run the
   same functions. */
const winKey = id => 'buy:' + id;
function openWin(id){
  return document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: winKey(id) }, cancelable: true })) === false;
}
const TOLD_AT = new Map();        // when the offers service recorded each buy: the seller's time runs from then
const dayTime = t => new Date(Number(t) * 1000).toLocaleString(currentLang(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const BUY_STEPS = ['Payment', 'Seller', 'LUNC'];
function viewOf(id, b){
  const back = usdtTxt(backOf(b)), problem = problemOf(id, b), end = Number(b.terms.timeout);
  const v = { key: winKey(id), tone: 'n', head: 'Buying LUNC', live: true, steps: BUY_STEPS, step: 0, note: problem,
    give: { label: 'You paid', amount: back, sym: 'USDT' }, get: { label: 'You receive', amount: amt(b.lunc, 6), sym: 'LUNC' } };
  const keep = 'If the seller does not answer, all {a} USDT comes back. Keep Frontier open until the LUNC arrives.'.replace('{a}', back);
  if (b.stage === 'sent' && !b.ending) return Object.assign(v, { title: 'Your payment is on its way', text: 'The seller is told as soon as it arrives on Tron.', safe: keep });
  if (b.stage === 'announced' && !b.ending) return Object.assign(v, { step: 1, title: 'Waiting for the seller', text: 'They know about the payment. There is nothing to do now.', safe: keep,
    timer: { label: 'Time to answer', until: (TOLD_AT.get(id) || Number(b.sentAt || b.created)) + NET.policy.answer_window_sec } });
  if (b.stage === 'claiming') {
    // the usual minute, in short; anything else in the card's own words. The
    // claim by hand is offered exactly when the card offers it: near the end of
    // the lock every minute counts (#136 review)
    const got = b.final === 'claimed', mine = selfClaimOk(b), slow = got || inDoubt(b) || mine || b.unsure || b.relay === 'held' || b.relay === 'late' || !!problem || (b.since && now() - b.since > 180);
    return Object.assign(v, { step: 2, tone: got ? 'warn' : v.tone, title: got ? 'The seller received your USDT' : 'The seller confirmed the deal', text: slow ? line(b) : 'The LUNC arrives in about a minute.',
      // mine to claim, with a time to do it in: it comes before any other deal
      // (#136 review 3). The limits are the card's own (selfClaimOk)
      ask: mine, timer: mine ? { label: 'Time left', until: Number(b.terraTimeout) - CLAIM_MARGIN / 2 } : null,
      next: b.terraTimeout ? [CLAIM_MARGIN, CLAIM_MARGIN / 2].map(m => Number(b.terraTimeout) - m).find(x => x > now()) || 0 : 0,
      cards: ['tron:locked:' + id], safe: slow ? '' : 'Keep Frontier open until the LUNC arrives.',
      action: mine ? { label: 'Claim the LUNC myself', run: () => selfClaim(addrOf(), id, { disabled: false }) } : null });
  }
  if (b.stage === 'received' || b.stage === 'done') return Object.assign(v, { tone: 'ok', live: false, step: 3, get: { label: 'You received', amount: amt(b.lunc, 6), sym: 'LUNC' },
    title: 'The LUNC is yours', text: b.sellerPaid === true ? 'The seller got the USDT.' : 'It is on your Frontier address.', cards: ['tron:bought:' + id] });
  if (b.stage === 'settled') return Object.assign(v, { tone: 'warn', step: 2, live: false, title: 'This payment is closed on Tron', text: SETTLED });
  if (b.ending === 'claimed') return Object.assign(v, { tone: 'warn', step: 2, title: 'This payment is being closed', text: ENDING.claimed });
  // from here the USDT is what comes back
  const rows = [['To the wallet', short(b.terms.refund_to)], ['Network fee', 'not returned']];
  Object.assign(v, { tone: 'warn', live: false, steps: null, back: { amount: back, sym: 'USDT' }, rows });
  // until the USDT is back the strip stays: closing the window must not lose the refund (#136 review)
  if (b.stage === 'refunding' || b.ending) return Object.assign(v, { live: true, title: 'Your USDT is on its way back', text: b.ending ? 'Tron is confirming it. It takes about a minute.' : line(b), cards: ['tron:noanswer:' + id] });
  if (b.stage === 'refunded') return Object.assign(v, { tone: 'ok', title: 'Your USDT is back', text: 'The purchase was cancelled.', cards: ['tron:refunded:' + id, 'tron:noanswer:' + id] });
  const over = refundOver(b);
  if (!over) rows.unshift(['Comes back', dayTime(end)]);
  return Object.assign(v, { live: true, ask: over && !!b.refundable, next: end > now() ? end : 0, title: b.terraLockId ? 'The LUNC was not claimed in time' : problem ? 'This purchase did not go through' : 'The seller did not answer', cards: ['tron:noanswer:' + id],
    text: over ? 'Your USDT comes back by itself in a few minutes. You can also get it back yourself.' : 'The purchase is cancelled. All your USDT comes back by itself.',
    safe: over ? '' : 'If it is late, a button to get your USDT back appears here.',
    action: over && b.refundable ? { label: 'Get my USDT back', close: true, run: () => showBuy(id, true) } : null });
}
// the purchase's card on its screen, with the refund's review open if asked
function showBuy(id, review){
  const me = addrOf(), st = $('#st-tron');
  if (st && !st.classList.contains('on')) go('tron');
  const tab = document.querySelector('.tr-tab[data-ttab="buy"]');
  if (tab) tab.click();
  if (review) openRefundReview(me, id); else drawBuys();
  const row = document.querySelector('#tr-buys .gx-deal[data-buy="' + CSS.escape(id) + '"]');
  if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
// a card of a stage that is over leaves the queue and the screen, so the
// outcome never waits behind it (#136 review)
const CARD_OF = { claiming: 'locked', unanswered: 'noanswer', refunded: 'refunded', received: 'bought', done: 'bought' };
const clearCards = (me, id, stage) => dismiss(['locked', 'noanswer', 'refunded', 'bought'].filter(k => k !== CARD_OF[stage]).map(k => 'tron:' + k + ':' + id), me);
// a limit was reached: the list goes with the window, so no button stays past
// its time until the next round (E05-13)
document.addEventListener('frontier:deals-ask', () => { const st = $('#st-tron'); if (st && st.classList.contains('on') && !(REVIEW && REVIEW.me === addrOf())) drawBuys(); else feedDeals(); });
function feedDeals(){
  const me = addrOf();
  if (!me || !TRON) return;
  const all = buysOf(me), list = [];
  for (const id in all) {
    const b = all[id];
    if (b.closed || !b.terms || b.stage === 'paying' || b.stage === 'cancelled' || b.recovered) continue;
    clearCards(me, id, b.stage);
    try { list.push(viewOf(id, b)); } catch (e) { report_('tron-window', e); }
  }
  document.dispatchEvent(new CustomEvent('frontier:deals', { detail: { side: 'buy', wallet: me, list } }));
}
function drawBuys(){
  feedDeals();
  const me = addrOf();
  const box = $('#tr-buys');
  if (!box) return;
  const all = buysOf(me);
  if (Object.values(all).some(b => b.terms && (inDoubt(b) || (b.stage === 'unanswered' && doubt(b.terms.timeout))))) chainSkew().catch(() => {});
  // past its end by the clock, not proven by a block yet: asked for
  for (const b of Object.values(all)) if (b.terms && OPEN.includes(b.stage) && b.stage !== 'refunding' && !b.ending) lockOver(b.terms.timeout);
  const ids = Object.keys(all).filter(k => (LIVE.includes(all[k].stage) && !FINAL[all[k].stage]) || (FINAL[all[k].stage] && !all[k].closed && all[k].stage !== 'cancelled'))
    .sort((a, b) => all[b].created - all[a].created);
  $('#tr-buys-head').hidden = !ids.length;
  box.innerHTML = ids.map(id => {
    const b = all[id];
    const step = STEP[b.stage], problem = problemOf(id, b);
    const steps = step === undefined ? '' : '<div class="gx-steps">' + STEP_NAMES.map((n, k) => '<span class="' + (k < step ? 'ok' : k === step ? 'now' : '') + '">' + n + '</span>').join('') + '</div>';
    let btn = '';
    if (b.stage === 'unanswered' && b.refundable && !b.ending && refundOver(b))
      btn = REVIEW && REVIEW.me === me && REVIEW.id === id ? refundReviewHtml(id, b) : '<button class="btn solid gx-answer tr-refund-buy" type="button" data-id="' + esc(id) + '"' + (asking(id) ? ' disabled' : '') + '>Get my USDT back</button>';
    else if (b.stage === 'claiming' && selfClaimOk(b))
      btn = '<button class="btn solid gx-answer tr-selfclaim" type="button" data-id="' + esc(id) + '">Claim the LUNC myself</button>';
    else if (FINAL[b.stage]) btn = '<button class="gx-link tr-close-buy" type="button" data-id="' + esc(id) + '">close</button>';
    return '<div class="gx-item gx-deal" data-buy="' + esc(id) + '">' +
      '<span class="xc-ico gx-deal-ico">' + iconHTML({ sym: 'USDT' }) + iconHTML({ sym: 'LUNC' }) + '</span>' +
      '<div class="gx-l"><b>' + amt(b.lunc, 6) + ' LUNC for ' + usdtTxt(b.usdt) + ' USDT' + (FINAL[b.stage] ? ' · ' + FINAL[b.stage] : '') + '</b>' +
        '<span>' + esc(line(b)) + '</span>' + steps +
        (problem ? '<div class="gx-problem">' + esc(problem) + '</div>' : '') + '</div>' + btn +
    '</div>';
  }).join('');
  paintIcons(box);
}

async function onBuys(e){
  const me = addrOf();
  const c = e.target.closest('.tr-close-buy');
  if (c) { saveBuyOf(me, c.dataset.id, { closed: true }); drawBuys(); return; }
  const r = e.target.closest('.tr-refund-buy');
  if (r) return openRefundReview(me, r.dataset.id);
  const go = e.target.closest('.tr-refund-go');
  if (go && !(REVIEW && REVIEW.id === go.dataset.id && REVIEW.ready)) return;      // Tron has not answered yet
  if (go) { const signer = REVIEW && REVIEW.id === go.dataset.id ? REVIEW.signer : undefined; REVIEW = null; return refund(me, go.dataset.id, go, signer); }
  if (e.target.closest('.tr-refund-cancel')) { REVIEW = null; drawBuys(); return; }
  const s = e.target.closest('.tr-selfclaim');
  if (s) return selfClaim(me, s.dataset.id, s);
  // anywhere else on the card: the purchase's window
  const row = e.target.closest('.gx-deal');
  if (row && row.dataset && row.dataset.buy && !(REVIEW && REVIEW.id === row.dataset.buy)) openWin(row.dataset.buy);
}

/* The refund is reviewed on its card before the Tron wallet is asked (audit
   C025): who signs, the contract the buy was locked on, who gets the USDT
   back and how much, the relayer's fee that was paid with the lock and is not
   returned, and the TRX this refund costs the signing wallet, an estimate,
   with the fee limit shown apart as the cap it is. Cancel leaves the card as
   it was. */
let REVIEW = null;
// What the lock returns on a refund: its own terms (amount + fee), the values
// its id is built from. A recovered buy's usdt and fee come from the service's
// row, which the contract does not read (#109 review, Pablo).
const backOf = b => (b.terms && b.terms.amount != null && b.terms.fee != null)
  ? BigInt(b.terms.amount) + BigInt(b.terms.fee) : BigInt(b.usdt) + BigInt(b.fee);
const REFUND_ENERGY = 35000n;                            // energy of a refund when the quote gives none, an estimate
/* Read from Tron just before the buyer is asked to sign: the relayer sends the
   USDT back at the same minute the button appears, and a second refund can only
   fail and cost its energy. No answer from the node is not a reason to hold the
   refund back. */
const BACK = 'Your USDT is already back. There is nothing to sign.';
async function lockEnded(me, id){
  const b = buysOf(me)[id];
  if (!b) return CLOSED;
  if (b.stage !== 'unanswered') return b.stage === 'refunding' ? 'The refund was sent already.' : BACK_OR(b);
  if (!await provenOver(b.terms.timeout)) return NOT_OVER;
  // null: Tron did not answer at all. The refund is not held back for that,
  // unless an end was seen before (E08-10)
  let st = null;
  try { st = await endOf(me, id, b); } catch (e) {}
  // another read ended this buy meanwhile: that stands, whatever this one says
  const nowIs = buysOf(me)[id];
  if (!nowIs || nowIs.stage !== 'unanswered') return nowIs && nowIs.stage === 'refunding' ? 'The refund was sent already.' : BACK_OR(nowIs);
  // closed in the latest block, not in a final one yet: said as it is. With no
  // answer of its own, or an older one, what the newest read left stands
  if (closing(st) || ((st === null || st === 'stale') && nowIs.ending)) return CONFIRMS;
  if (st === null || st === 'stale') return '';
  if (nowIs.ending) saveBuyOf(me, id, { ending: null });
  // Tron answered, and does not know the lock: nothing to send back
  return st === 'none' ? 'This payment was not found on Tron just now, so there is nothing to sign. Look again in a minute.' : '';
}
const CONFIRMS = 'Tron is still confirming that this payment was closed. There is nothing to sign now: look again in a minute.';
const CLOSED = 'This payment has just been closed on Tron. There is nothing to sign.';
const BACK_OR = b => (b && b.stage === 'refunded' ? BACK : CLOSED);
async function openRefundReview(me, id){
  const b = buysOf(me)[id];
  if (!b) return;
  // bound to the wallet it shows as the signer (#109 review 2): a change of
  // Tron wallet clears it (showWallet), and refund() checks it again
  const w = TW.current();
  // Send stays off until Tron has answered, or did not (`ready`); an answer for
  // a review no longer on screen changes nothing (#137 review)
  const mine = REVIEW = { me: me, id: id, energyPrice: null, signer: w ? w.address : null, wallet: w || null, ready: false };
  drawBuys();
  const ended = await heldElsewhere(id) ? ELSEWHERE : await lockEnded(me, id);
  if (REVIEW !== mine) { drawBuys(); return; }
  if (ended) { REVIEW = null; say('#tr-status', ended); drawBuys(); return; }
  mine.ready = true;
  drawBuys();
  // the energy price, for the estimate; without it only the cap is shown
  try { const q = await api('/tron/quote?offer=' + encodeURIComponent(b.offerId || '')); if (REVIEW && REVIEW.id === id && q && Number(q.energy_price) > 0) { REVIEW.energyPrice = Number(q.energy_price); REVIEW.energy = Number(q.refund_energy) > 0 ? BigInt(q.refund_energy) : REFUND_ENERGY; } } catch (e) {}
  if (REVIEW && REVIEW.id === id) drawBuys();
}
function refundReviewHtml(id, b){
  const w = TW.current();
  const htlc = htlcOf(b);
  const extra = REVIEW.energyPrice ? REVIEW.energy * BigInt(REVIEW.energyPrice) + TX.BANDWIDTH_SUN : null;
  const row = (k, v) => '<div><span>' + k + '</span><b>' + v + '</b></div>';
  return '<div class="tr-review gx-sum" data-review="' + esc(id) + '">' +
    row('Signed by', w ? esc(short(w.address)) + ' (' + esc(w.name) + ')' : 'no Tron wallet connected') +
    row('Contract', esc(short(htlc)) + (htlc !== TRON.htlc ? ' (the one this buy was locked on)' : '')) +
    row('USDT back to', esc(short(b.terms.refund_to)) + ': ' + usdtTxt(backOf(b)) + ' USDT') +
    row('Relayer\u2019s fee', trxTxt(BigInt(b.terms.network_fee || 0)) + ' TRX, paid with the lock and not returned') +
    row('This refund costs', (extra !== null ? 'about ' + trxTxt(extra) + ' TRX of energy and bandwidth (an estimate)' : 'some TRX of energy and bandwidth') + ', paid by the signing wallet') +
    row('Fee limit', 'Refund fees are capped at ' + trxTxt(BigInt(REFUND_LIMIT)) + ' TRX. The actual cost may be lower') +
    '<button class="btn solid gx-answer tr-refund-go" type="button" data-id="' + esc(id) + '"' + (w && REVIEW.ready ? '' : ' disabled') + '>' + (w && !REVIEW.ready ? 'Checking Tron…' : 'Send the refund') + '</button>' +
    '<button class="gx-link tr-refund-cancel" type="button">Cancel</button>' +
    (w ? '' : '<p class="gx-hint">Connect a Tron wallet above to send it (any Tron wallet: the USDT goes back to ' + esc(short(b.terms.refund_to)) + ').</p>') +
  '</div>';
}

// The refund the Tron wallet is asked for, per buy: the last attempt, from the
// press on. While it is open no second one is asked, and an older one neither
// speaks nor sends (#137 review 5). It is open until it is signed or refused, the
// Tron wallet changes, or its transaction, by its own expiration, can no longer
// be sent (#139 review 4). Frontier locked meanwhile ends it too: what it signs
// is refused, so the next one does not wait for it (#139 review 5).
// Once over, it stays over: the time is read from the chains and can move back
// across an end, and by then another tab may have asked (#140 review 2).
const ASKED = new Map();
const expired = a => !!a.until && now() * 1000 >= a.until;
const alive = a => { if (!a.over && !(a.open && a.wallet === TW.current() && a.session === LOCKS && !expired(a))) a.over = true; return !a.over; };
const asking = id => { const a = ASKED.get(id); return !!a && alive(a); };
/* Two tabs of one browser do not see each other's attempt, and each could have
   the buyer sign, and pay for, a refund of the same lock (E12, M32). So an
   attempt holds the browser's own lock on this deal (Web Locks) for as long as
   it counts as open here, and another tab that cannot have it asks for nothing.
   The browser frees it when the tab is closed. Where there is none, the tabs are
   as before: the contract pays a refund once. */
const HELD = new Map();
const holdName = id => 'frontier:refund:' + id;
const ELSEWHERE = 'This refund is already waiting for your signature in another Frontier tab. Nothing was asked here: sign or refuse it there.';
const webLocks = () => (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request ? navigator.locks : null);
// the hold, with its release(); null when another tab has it
async function holdRefund(id, open){
  const locks = webLocks(), own = HELD.get(id);
  if (own) { own.release(); await own.done; }              // this tab's earlier attempt, over by now
  if (!locks) return { release: () => {}, lost: () => false };
  return new Promise(got => {
    const h = { release: () => {}, lost: () => HELD.get(id) !== h };
    h.done = locks.request(holdName(id), { ifAvailable: true }, l => {
      if (!l) { got(null); return; }
      return new Promise(end => {
        // a prompt nobody answers never comes back: looked at each second
        const t = setInterval(() => { if (!open()) h.release(); }, 1000);
        h.release = () => { clearInterval(t); if (HELD.get(id) === h) HELD.delete(id); end(); };
        HELD.set(id, h);
        got(h);
      });
    }).catch(() => got({ release: () => {}, lost: () => false }));
  });
}
async function heldElsewhere(id){
  const locks = webLocks();
  if (!locks || !locks.query || HELD.has(id)) return false;
  try { return (await locks.query()).held.some(l => l.name === holdName(id)); } catch (e) { return false; }
}
// anyone may call refund once the lock has timed out; it pays refund_to
async function refund(me, id, btn, signer){
  const b = buysOf(me)[id];
  const w = TW.current();
  if (!w) { say('#tr-status', 'Connect a Tron wallet to send the refund (any Tron wallet: the USDT goes back to ' + short(b.terms.refund_to) + ').', true); drawBuys(); return; }
  // only the wallet the review showed signs: a wallet connected since gets no
  // prompt until it is reviewed again (#109 review 2)
  if (!signer || w.address !== signer) { say('#tr-status', 'The Tron wallet changed since the review: open the refund again to review it with ' + short(w.address) + '.', true); drawBuys(); return; }
  if (asking(id)) return;
  btn.disabled = true;
  const session = LOCKS, ask = { wallet: w, session, open: true, until: 0, over: false };
  ASKED.set(id, ask);
  // the transaction this call signed: what becomes of it is said, and kept, only
  // while the buy still follows it. The watcher may have seen it fail first, and
  // another refund may be on its way since (#137 review 4)
  let sent = null, held = null;
  const mine = () => { const x = buysOf(me)[id] || {}; return ASKED.get(id) === ask && (!sent || (!OVER.includes(x.stage) && x.stage !== 'settled' && (!x.refundTx || x.refundTx === sent))); };
  // The one test before the wallet is asked, and again before what it signed is
  // saved and sent, as a prompt can stay open for minutes: this is still the
  // attempt under way, in the session and with the wallet reviewed, for a buy
  // that can still be refunded
  const still = signed => {
    const x = buysOf(me)[id] || {};
    if (ASKED.get(id) !== ask) throw new Error('Another refund was opened since. This one was not sent.');
    if (LOCKS !== session) throw new Error(signed ? 'Frontier was locked meanwhile, so the refund was not sent. Open it and try again.' : LOCKED);
    if (addrOf() !== me) throw new Error('Another wallet was opened, so the refund was not sent.');
    if (TW.current() !== w) throw new Error('The Tron wallet changed since the review: open the refund again to review it.');
    if (x.stage !== 'unanswered') throw new Error(x.stage === 'refunding' ? 'The refund was sent already.' : BACK_OR(x));
    if (x.ending) throw new Error(CONFIRMS);
    if (!refundOver(x)) throw new Error(NOT_OVER);
    // its time is over, or was once: the hold went with it, and only the tab that
    // has the hold may go on (#140 review 2)
    if (!alive(ask) || (held && held.lost())) throw new Error('The time to sign this refund is over, so it was not sent. Open it again.');
  };
  try {
    held = await holdRefund(id, () => ASKED.get(id) === ask && alive(ask));
    if (!held) { if (mine()) say('#tr-status', ELSEWHERE, true); return; }
    const ended = await lockEnded(me, id);
    if (ended) { if (mine()) say('#tr-status', ended); return; }
    still();
    say('#tr-status', 'Sign the refund in ' + w.name + '…');
    await call(w, { contract: htlcOf(b), sig: TX.SIG.refund, param: await TX.encodeTerms(b.terms), feeLimit: REFUND_LIMIT,
      ready: end => { ask.until = end; still(); } },
      (txid, signed) => {
        still(true);
        sent = txid; ask.open = false;
        saveBuyOf(me, id, { stage: 'refunding', refundTx: txid, refundAt: now(), problem: null,
          refundExp: Number(signed && signed.raw_data && signed.raw_data.expiration) || 0 });
      });
    if (mine()) say('#tr-status', '');
  } catch (e) {
    // refused by the node or failed in its block: the lock is still open and a
    // new refund is safe. Not in a block yet, or no answer: the watcher
    // reconciles the saved transaction with the chain.
    const x = buysOf(me)[id] || {};
    if (sent && (e && (e.refused || e.failed)) && x.stage === 'refunding' && x.refundTx === sent) saveBuyOf(me, id, refundAgain(String(e.message || e)));
    if (mine()) say('#tr-status', 'Refund: ' + String(e && e.message || e), true);
  }
  finally { ask.open = false; if (held) held.release(); btn.disabled = asking(id); drawBuys(); watchBuys(); }
}
const refundAgain = why => ({ stage: 'unanswered', refundable: true, refundTx: null, refundExp: 0, lookedAt: 0,
  problem: 'The refund did not go through: ' + why + '. Nothing moved: send it again.' });

// the relayer is late: claim the LUNC with this wallet's own Terra key. The
// claim makes the secret public on Terra; the relayer, which watches the
// pair, then claims the seller's USDT with it.
// the ceiling for the buyer's own claim, as in gram.js
const CLAIM_FEE_MAX = Math.ceil((NET.claim_gas_max || 400000) * 28.325);
async function selfClaim(me, id, btn){
  const b = buysOf(me)[id];
  if (!b || !b.terraLockId) return;
  // pressed on a list drawn before the limit: no review for a claim that can
  // only be refused (E05-13)
  if (b.terraTimeout && !claimLeft(b)) { drawBuys(); say('#tr-status', lateClaimText(b), true); return; }
  const step = { contract: NET.htlc, msg: { claim: { id: b.terraLockId, secret: b.secret } }, funds: [] };
  btn.disabled = true;
  try {
    // No estimate before the review: the claim carries the secret, and a
    // simulation would hand it to the node before the buyer agreed (audit
    // C023). The review shows a ceiling and who is paid; sendSwap simulates
    // only when sending, and refuses a fee above it. It lets a fee through up
    // to 1.25x the one given, so the ceiling / 1.25 is given.
    const fee = Math.floor(CLAIM_FEE_MAX / 1.25);
    await consent('Claim your LUNC', [['Terra lock', '#' + b.terraLockId], ['You receive', amt(b.lunc, 6) + ' LUNC'], ['Paid to', short(me) + ' (this account)'],
      ['Contract', short(NET.htlc)], ['Network fee', 'at most ' + amt(BigInt(CLAIM_FEE_MAX), 6) + ' LUNC']],
      JSON.stringify({ claim: { id: b.terraLockId, secret: '(hidden: the secret kept on this device)' } }), async function (m, st) {
        st(0);
        // the review may have stayed open: the lock is read again, and the clock
        // checked; then, after the last wait and with none before the handoff,
        // the account, signing and the time left are checked once more, on that
        // fresh read, and the claim goes out from the reviewed account only
        // (audit C024, #105 review)
        let l = null;
        try { l = await terraLockRead(b.terraLockId); } catch (e) {}
        // Checked now, and once more after the fee is worked out, right before signing
        // (E05-05): the chains' time read again, as the device can sleep and have its
        // clock set in between with nothing to show for it (#142 review).
        // The device slept, or its clock was set, with this sheet open (#140 review 3)
        // or one chain alone gave the time (issue 141)
        // or two that are late alike, for the offers service's own clock (issue 143)
        const timeKnown = () => { const why = heldBy(Number(l.timeout) - CLAIM_MARGIN / 2, 'too close to the end of the seller\u2019s lock to claim safely. Nothing was signed.'); if (why) throw new Error(why); };
        const lastCheck = async () => {
          const clk = await clockProblem(true);
          if (clk) throw new Error(clockHeld(clk, l ? Number(l.timeout) - CLAIM_MARGIN / 2 : 0));
          if (l) await readRef(Number(l.timeout) - CLAIM_MARGIN / 2);
          if (addrOf() !== me) throw new Error('the open Terra account changed during the review. Nothing was signed.');
          const late = TX.selfClaimProblems({ l, b: buysOf(me)[id] || b, me, now: now(), claimMargin: CLAIM_MARGIN, canSign: canSign() });
          if (late.length) throw new Error(late.join('; ') + '. Nothing was signed.');
          timeKnown();
        };
        await lastCheck();
        let s2;
        try { s2 = await sendSwap(me, [step], m, NET, '', fee, undefined, lastCheck); }
        catch (e) {
          if (/shown in the review/.test(String(e && e.message)))
            throw new Error('the network fee is now above the ' + amt(BigInt(CLAIM_FEE_MAX), 6) + ' LUNC ceiling shown. Nothing was signed; try again in a minute.');
          throw e;
        }
        st(1);
        const res = await s2.wait();
        if (!res) throw new Error('the claim was sent but is not confirmed yet (tx ' + s2.hash.slice(0, 10) + '…). Refresh in a minute.');
      }, 'A transaction: it claims the LUNC locked for you, revealing the secret on ' + NET.chain + '. With it the relayer then releases the USDT to the seller.', {
        steps: ['Sending the claim', 'Waiting for the block'],
        done: () => ({ title: 'LUNC claimed', text: amt(b.lunc, 6) + ' LUNC is on your address.' })
      });
    watchBuys();
  } catch (e) { if (e && !e.shown && e.message !== 'cancelled') say('#tr-status', String(e.message || e), true); }
  finally { btn.disabled = false; }
}

/* ---------------- wiring ---------------- */
function start(){
  TW.onChange(showWallet);
  showWallet(null);
  $('#tr-tw-tl').addEventListener('click', connectTL);
  $('#tr-tw-wc').addEventListener('click', connectWC);
  $('#tr-tw-wc').hidden = !TRON.walletconnect;
  $('#tr-tw-off').addEventListener('click', () => TW.disconnect());
  $('#tr-wc-x').addEventListener('click', () => { $('#tr-wc').hidden = true; });
  $('#tr-wc-copy').addEventListener('click', async e => {
    try { await navigator.clipboard.writeText(WC_URI); e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = 'Copy WalletConnect link'; }, 1500); } catch (x) {}
  });
  $('#tr-book').addEventListener('click', e => { const b = e.target.closest('.tr-buy-btn'); if (b) openBuy(b.dataset.id); });
  $('#tr-bb-x').addEventListener('click', () => { if (holdForSigning()) return; $('#tr-buybox').hidden = true; BUYING = null; });
  $('#tr-bb-max').addEventListener('click', () => { if (BUYING && !SIGNING) { UNCLEAR = ''; $('#tr-bb-lunc').value = formatRaw(String(BUYING.max_lunc), 6, currentLang(), { group: false }); quote(); } });
  // any edit, like Max, is the buyer's own answer to an unclear amount
  $('#tr-bb-lunc').addEventListener('input', () => { UNCLEAR = ''; quote(); });
  $('#tr-bb-pay').addEventListener('click', pay);
  $('#tr-buys').addEventListener('click', onBuys);
  document.addEventListener('frontier:wallet', () => { showRoom(addrOf()); drawBuys(); watchBuys(); });
  // the amounts are written in the language's separators: another language draws
  // the open form and the buys again
  document.addEventListener('frontier:lang', () => { relangForm(); drawBuys(); });
  document.addEventListener('frontier:clock', () => { if (!(REVIEW && REVIEW.me === addrOf())) drawBuys(); else feedDeals(); });
  TW.restoreWalletConnect(TRON.walletconnect, NET.name).catch(() => {});
  drawBuys();
  setInterval(watchBuys, 10000);
  setTimeout(watchBuys, 2500);
}
if (TRON && LABS) start();
