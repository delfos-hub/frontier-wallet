import { amt, fmt, getJSON, iconHTML, LCD, paintIcons } from './chain.js';
import { $, ask, buzz, go, sha, tap } from './shell.js';
import { S } from './state.js';
import { heldTokens, refreshBalances, sortHeld } from './tokens.js';
import { notify } from './notify.js';
import { currentLang, formatRaw, parseAmount, rawFromNumber } from './amount.js';
import { b64 } from './b64.js';

/* ---------------- protobuf ----------------
   Written out by hand because cosmjs is several hundred kilobytes and this is
   a mini app. The wire format is two ideas: varints, and length prefixed
   fields tagged with (field number << 3 | wire type). Every encoder here was
   compared byte for byte with cosmjs before it was allowed near a key.
*/
const enc = new TextEncoder();

function varint(n){
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return Uint8Array.from(out);
}

function cat(parts){
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

const tag = (num, type) => varint((num << 3) | type);
const fBytes = (num, b) => (b && b.length) ? cat([tag(num, 2), varint(b.length), b]) : new Uint8Array(0);
const fStr = (num, s) => (!s) ? new Uint8Array(0) : fBytes(num, enc.encode(s));
const fUint = (num, n) => (!n || n === '0') ? new Uint8Array(0) : cat([tag(num, 0), varint(n)]);

const coin = c => cat([fStr(1, c.denom), fStr(2, String(c.amount))]);
const msgSend = (from, to, coins) =>
  cat([fStr(1, from), fStr(2, to), ...coins.map(c => fBytes(3, coin(c)))]);
const any = (url, value) => cat([fStr(1, url), fBytes(2, value)]);
const txBody = (msgs, memo) => cat([...msgs.map(m => fBytes(1, m)), fStr(2, memo)]);
const pubKeyAny = key => any('/cosmos.crypto.secp256k1.PubKey', fBytes(1, key));
// ModeInfo.Single { mode: SIGN_MODE_DIRECT }
const signerInfo = (key, seq) => cat([
  fBytes(1, pubKeyAny(key)),
  fBytes(2, fBytes(1, cat([tag(1, 0), varint(1)]))),
  fUint(3, seq)
]);
const feeMsg = (coins, gas) => cat([...coins.map(c => fBytes(1, coin(c))), fUint(2, gas)]);
const authInfo = (key, seq, coins, gas) =>
  cat([fBytes(1, signerInfo(key, seq)), fBytes(2, feeMsg(coins, gas))]);
const signDoc = (body, auth, chain, accNum) =>
  cat([fBytes(1, body), fBytes(2, auth), fStr(3, chain), fUint(4, accNum)]);
const txRaw = (body, auth, sigs) =>
  cat([fBytes(1, body), fBytes(2, auth), ...sigs.map(s => fBytes(3, s))]);
// base64 for simulation and broadcast alike: b64.js, in bounded chunks

/* ---------------- chain facts ---------------- */
const CHAIN = 'columbus-5';
// The chain every call talks to unless told otherwise. A caller that works
// on another network (the GRAM swap on rebel-2) passes its own { chain, lcd };
// nothing else in the wallet ever does.
const MAINNET = { chain: CHAIN, lcd: LCD };
const GAS_PRICE = 28.325;        // uluna per gas unit
// You pay for gas you declare, not gas you burn, so this is money not
// insurance. Station's own ratio on the same transfer is 1.276.
const GAS_SAFETY = 1.3;

// The rate can change by governance, so it is kept one minute at most and a
// new review always reads it again (fresh = true).
const TAX_TTL_MS = 60000;
let TAX = null, TAX_RAW = null, TAX_AT = 0;
async function burnTaxRate(fresh){
  if (!fresh && TAX !== null && Date.now() - TAX_AT < TAX_TTL_MS) return TAX;
  try {
    const r = await getJSON(LCD + '/terra/tax/v1beta1/burn_tax_rate', 8000);
    const n = Number(r.tax_rate);
    if (!(n >= 0 && n < 1)) throw new Error('bad rate');
    TAX = n;
    TAX_RAW = String(r.tax_rate);
    TAX_AT = Date.now();
  } catch (e) {
    // the old treasury endpoint reads zero on this chain, so there is no safe
    // fallback - refuse rather than under-pay and have the send bounce
    TAX = null; TAX_RAW = null; TAX_AT = 0;
    throw new Error('could not read the burn tax rate');
  }
  return TAX;
}

/* The burn tax on a LUNC or USTC bank send, in base units. The chain takes it
   out of what the recipient gets (reverse charge, logged as tax_payment) and
   truncates: 57637494133 uluna at 0.015 paid 864562411 on chain, not ...412.
   The rate is a decimal string with up to 18 places, so this stays in BigInt. */
const TAXED = { uluna: 1, uusd: 1 };
function burnTaxOn(raw, rate){
  const m = /^(\d+)(?:\.(\d{0,18}))?/.exec(String(rate == null ? '' : rate));
  if (!m) return 0n;
  return BigInt(raw) * BigInt(m[1] + (m[2] || '').padEnd(18, '0')) / (10n ** 18n);
}

async function account(addr, net = MAINNET){
  let r;
  try { r = await getJSON(net.lcd + '/cosmos/auth/v1beta1/accounts/' + addr, 10000); }
  catch (e) {
    // the chain only knows an account once something has been sent to it
    if (e && e.status === 404) throw new Error('This wallet has no funds yet: receive some LUNC first to pay the network fee.');
    throw e;
  }
  const a = r.account || {};
  return { num: a.account_number || '0', seq: a.sequence || '0' };
}

/* ---------------- keys ---------------- */
let CRYPTO = null;
async function crypto_(){
  if (!CRYPTO) CRYPTO = await import('../../vendor/crypto.js');
  return CRYPTO;
}

async function keyOf(mnemonic){
  const m = await crypto_();
  const seed = await m.bip39.mnemonicToSeed(mnemonic);
  const node = m.bip32.HDKey.fromMasterSeed(seed).derive("m/44'/330'/0'/0/0");
  return { node: node, pub: node.publicKey, sha256: m.sha256 };
}

/* ---------------- amounts ----------------
   Base units from a typed amount, read in the interface language by
   amount.js (#85): one parse, an integer from then on. A review hands on
   { raw } so the send and the signed message use the value that was shown,
   never the text read again. */
function toRaw(human, dec){
  return parseAmount(human, dec, currentLang());
}

/* ---------------- building ---------------- */
function nativeSendTx(from, to, denom, raw, memo, key, seq, feeCoins, gas){
  const body = txBody([any('/cosmos.bank.v1beta1.MsgSend',
    msgSend(from, to, [{ denom: denom, amount: String(raw) }]))], memo || '');
  const auth = authInfo(key, seq, feeCoins, gas);
  return { body: body, auth: auth };
}

// The simulator wants a complete transaction, so it gets one with a blank
// signature. It never checks the signature - it only runs the messages.
async function simulateGas(body, auth, net = MAINNET){
  const raw = txRaw(body, auth, [new Uint8Array(64)]);
  const r = await fetch(net.lcd + '/cosmos/tx/v1beta1/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tx_bytes: b64(raw) })
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.message || ('simulate -> ' + r.status));
  const used = Number((d.gas_info || {}).gas_used);
  if (!Number.isSafeInteger(used) || used <= 0) throw new Error('the node gave no usable gas figure');
  // An absolute ceiling on top of the review: the fee is gas x a fixed price,
  // and the gas comes from the node. A send uses about 330k, a two-pool swap
  // about 1M; a node reporting more than MAX_GAS is not believed, whatever the
  // review would have said (MAX_GAS is about 113 LUNC).
  if (used > MAX_GAS) throw new Error('the node reports ' + used.toLocaleString() + ' gas for this, far more than any normal transaction. Nothing was signed; try again later.');
  return used;
}
const MAX_GAS = 4000000;

/* The fee shown in a review is what the user agreed to. Signing simulates
   again (the sequence may have moved), and that second answer used to be
   signed whatever it was: a node answering 100x the gas got 100x the fee
   signed. Two simulations of the same transaction differ a little, which
   GAS_SAFETY already pads, so a rise of up to FEE_SLACK passes; more than
   that stops before signing and sends the user back to review. */
const FEE_SLACK = 1.25;
/* A caller that forgets the reviewed fee must not skip the check silently, so
   a missing one refuses. NO_FEE_REVIEW is the explicit way out; nothing uses
   it now (the GRAM swap shows and passes its fee too, audit round 4, D1), and
   any new use has to say so on purpose. */
const NO_FEE_REVIEW = 'no fee review';
function checkFee(gasFee, maxFee){
  if (maxFee === NO_FEE_REVIEW) return;
  if (!(Number(maxFee) > 0)) throw new Error('no reviewed network fee to compare with. Nothing was signed; review it again.');
  const cap = Math.ceil(Number(maxFee) * FEE_SLACK);
  if (!(gasFee <= cap)) throw new Error('the network fee is now ' + fmt(gasFee / 1e6) + ' LUNC, more than the ' +
    fmt(Number(maxFee) / 1e6) + ' LUNC shown in the review. Nothing was signed; review it again.');
}

/* ---------------- the dry run ----------------
   Everything a real send would do, stopping one step short of broadcasting.
*/
async function dryRunNative(from, to, denom, human, memo, mnemonic){
  // kept for display only; a send must not fail because this endpoint moved
  const rate = await burnTaxRate(true).then(() => TAX_RAW).catch(() => null);
  const [acc, key] = await Promise.all([account(from), keyOf(mnemonic)]);
  const raw = toRaw(human, 6);
  if (!(Number(raw) > 0)) throw new Error('amount must be greater than zero');

  // first pass with a placeholder fee, only to learn the gas
  const first = nativeSendTx(from, to, denom, raw, memo, key.pub, acc.seq,
    [{ denom: 'uluna', amount: '1000000' }], 400000);
  const used = await simulateGas(first.body, first.auth);
  const gas = Math.ceil(used * GAS_SAFETY);
  const gasFee = Math.ceil(gas * GAS_PRICE);
  // The burn tax is not part of the fee. The chain takes it out of the amount
  // sent, so the recipient gets less than was typed and the wallet spends
  // exactly the amount plus the fee. Unknown (null) when the rate could not be read.
  const tax = !TAXED[denom] ? '0' : rate === null ? null : burnTaxOn(raw, rate).toString();
  const received = tax === null ? null : (BigInt(raw) - BigInt(tax)).toString();

  // and the transaction as it would actually be signed
  const real = nativeSendTx(from, to, denom, raw, memo, key.pub, acc.seq,
    [{ denom: 'uluna', amount: String(gasFee) }], gas);
  const doc = signDoc(real.body, real.auth, CHAIN, acc.num);
  const sig = key.node.sign(key.sha256(doc));

  return {
    rate: rate === null ? null : Number(rate), amount: raw, tax: tax, received: received,
    gas: gas, gasUsed: used, gasFee: gasFee,
    total: Number(raw) + gasFee,
    seq: acc.seq, num: acc.num,
    bytes: txRaw(real.body, real.auth, [sig]).length,
    signed: sig.length === 64
  };
}

// The node answers sync: accepted into the mempool, or refused with a reason.
// Acceptance is not inclusion, so the hash is polled afterwards.
//
// The hash is the sha256 of the signed bytes, so it is known before anything
// is sent (and always 64 hex characters, whatever the node answers). When no
// answer comes back (the connection drops, the gateway times out, the reply
// is not JSON) the node may still have taken the transaction: that is not a
// refusal, and it is thrown as `uncertain` with the hash, so the caller
// watches the chain for it instead of offering to send it again (#90
// review). A plain refusal (a 4xx, a non-zero code) is certain: nothing left.
const mine = hash => {
  // remembered so incoming.js does not announce what this wallet sent itself;
  // its own screen does that
  try {
    const l = JSON.parse(localStorage.getItem('fw:mine') || '[]');
    l.push(hash);
    localStorage.setItem('fw:mine', JSON.stringify(l.slice(-100)));
  } catch (e) {}
};
async function broadcast(raw, net = MAINNET){
  const hash = Array.from(sha.sha256(raw), x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  const unsure = why => { mine(hash); const e = new Error(why); e.uncertain = true; e.hash = hash; return e; };
  let r, d;
  try {
    r = await fetch(net.lcd + '/cosmos/tx/v1beta1/txs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_bytes: b64(raw), mode: 'BROADCAST_MODE_SYNC' })
    });
  } catch (e) { throw unsure('The node did not respond. It may already have accepted the transfer.'); }
  // 408 is a timeout, not a refusal: whoever timed out may have passed it on
  const timedOut = st => st >= 500 || st === 408;
  try { d = await r.json(); }
  catch (e) {
    if (r.status >= 400 && r.status < 500 && !timedOut(r.status)) throw new Error('broadcast -> ' + r.status);
    throw unsure('The node\u2019s response was lost. It may already have accepted the transfer.');
  }
  const res = (d && d.tx_response) || {};
  // sdk code 19: this very transaction is already in the node's mempool (an
  // earlier send of it got through): not a refusal, it is on its way. Checked
  // before the HTTP status, as a gateway can wrap it in a 408 or a 502 (#90
  // review): sending again would pay twice.
  if (Number(res.code) === 19 && (!res.codespace || res.codespace === 'sdk')) throw unsure('The node already has this transfer and is waiting for a block.');
  if (!r.ok) {
    // a gateway that timed out may have passed it on; any other 4xx is a refusal
    if (timedOut(r.status) && !res.code) throw unsure('The node did not confirm this transfer (' + r.status + '), so it may have taken it.');
    if (res.code) throw new Error('rejected (code ' + res.code + '): ' + (res.raw_log || ''));
    throw new Error((d && d.message) || ('broadcast -> ' + r.status));
  }
  if (res.code) throw new Error('rejected (code ' + res.code + '): ' + (res.raw_log || ''));
  mine(hash);
  return hash;
}

async function waitFor(hash, tries = 30, net = MAINNET){
  for (let i = 0; i < tries; i++) {
    await new Promise(z => setTimeout(z, 2000));
    try {
      const d = await getJSON(net.lcd + '/cosmos/tx/v1beta1/txs/' + hash, 8000, 1);
      const res = d.tx_response || {};
      if (res.height && res.height !== '0') {
        if (res.code) throw new Error('failed on chain (code ' + res.code + '): ' + (res.raw_log || ''));
        return res;
      }
    } catch (e) {
      // not indexed yet is the normal case for the first few polls
      if (String(e.message || e).indexOf('failed on chain') === 0) throw e;
    }
  }
  return null;
}

// Rebuilt from scratch rather than reusing the reviewed bytes: the sequence
// moves whenever anything else touches this account, and a stale one is
// rejected outright.
async function sendNative(from, to, denom, human, memo, mnemonic, maxFee){
  const [acc, key] = await Promise.all([account(from), keyOf(mnemonic)]);
  const raw = toRaw(human, 6);
  const probe = nativeSendTx(from, to, denom, raw, memo, key.pub, acc.seq,
    [{ denom: 'uluna', amount: '1000000' }], 400000);
  const gas = Math.ceil((await simulateGas(probe.body, probe.auth)) * GAS_SAFETY);
  const gasFee = Math.ceil(gas * GAS_PRICE);
  checkFee(gasFee, maxFee);
  const real = nativeSendTx(from, to, denom, raw, memo, key.pub, acc.seq,
    [{ denom: 'uluna', amount: String(gasFee) }], gas);
  const sig = key.node.sign(key.sha256(signDoc(real.body, real.auth, CHAIN, acc.num)));
  return broadcast(txRaw(real.body, real.auth, [sig]));
}

/* ---------------- the screen ---------------- */
let LAST_GAS = 0;      // gas the most recent review measured
let REV = 0;           // the review on screen; an answer for an older one is dropped
// A token's decimals, where 0 is a real answer (a token with no fractions):
// "|| 6" turned 0 into 6 and sent a million times what was typed.
function decOf(t){
  const d = t ? t.dec : undefined;
  return d !== null && d !== undefined && d !== '' && Number.isInteger(Number(d)) && Number(d) >= 0 && Number(d) <= 18 ? Number(d) : 6;
}
let ARMED = null;      // the reviewed transfer, waiting for a second press

const luncOf = () => {
  const el = $('#send-avail');
  return Number(el && el.dataset.raw || 0);
};

// the fee comes out of LUNC no matter what is being moved
function luncBalance(){
  const r = heldTokens().filter(function (x) { return x.denom === 'uluna'; })[0];
  return (r && r.v) || 0;
}
/* Which asset is being sent.

   The screen said "Native LUNC only for now" while the wallet held forty other
   things and could already trade them. A CW20 leaves an address the same way it
   arrives - a transfer message to the token's own contract - and the transport
   for that has been here since two step swaps needed it. */
let SEND_TOK = { sym: 'LUNC', denom: 'uluna', dec: 6, v: 0 };
// a token chosen in another wallet means nothing in this one
document.addEventListener('frontier:wallet', () => { SEND_TOK = { sym: 'LUNC', denom: 'uluna', dec: 6, v: 0 }; });

const isCw20 = t => !!(t && t.contract);
const sendKey = t => !t ? '' : (t.contract ? 'cw20:' + t.contract : 'native:' + t.denom);

function sendable(){
  // what is here to send, worth most first, nothing at zero
  const rows = sortHeld(heldTokens());
  return rows.some(r => r.denom === 'uluna') ? rows : [SEND_TOK].concat(rows);
}

function balanceOf(t){
  if (!t) return 0;
  const row = heldTokens().filter(function (r) { return sendKey(r) === sendKey(t); })[0];
  return (row && row.v) || 0;
}

function paintSendTok(){
  const t = SEND_TOK;
  if (!$('#sd-sym')) return;
  REV++;                                   // a review still on its way is for the old token
  $('#sd-sym').textContent = t.sym;
  $('#sd-ico').innerHTML = iconHTML(t);
  paintIcons($('#sd-token'));
  $('#send-title').textContent = t.sym;
  $('#send-lede').textContent = isCw20(t)
    ? 'A token transfer. The fee is still paid in LUNC.'
    : 'Sent as a coin on Terra Classic. The fee comes out of the same balance.';
  const bal = balanceOf(t);
  const el = $('#send-avail');
  el.dataset.raw = String(Math.round(bal * Math.pow(10, decOf(t))));
  el.textContent = bal ? '\u00b7 ' + fmt(bal) + ' available' : '';
  $('#send-out').innerHTML = '';
  ARMED = null;
  reviewBtn(true);
}

function drawSendList(){
  if (!$('#sd-q')) return;
  const q = ($('#sd-q').value || '').trim().toUpperCase();
  const rows = sendable().filter(function (t) {
    return !q || String(t.sym).toUpperCase().indexOf(q) >= 0 ||
      (q.length > 8 && String(t.contract || t.denom || '').toUpperCase().indexOf(q) >= 0);
  });
  $('#sd-list').innerHTML = rows.length ? rows.map(function (t) {
    return '<button class="sw-item" type="button" data-k="' + esc(sendKey(t)) + '">' +
      iconHTML(t) + '<span class="sw-item-s">' + esc(t.sym) + '</span>' +
      '<span class="sw-item-r"><span class="sw-item-v">' + fmt(t.v || 0) + '</span></span>' +
      '</button>';
  }).join('') : '<div class="sw-none">Nothing here matches ' + esc(q) + '.</div>';
  paintIcons($('#sd-list'));
}

/* Wired only if the markup is there.
   A module that throws while loading takes every listener after it with it, and
   an index.html one build behind is the ordinary way that happens. */
const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };

on('#sd-token', 'click', function () {
  tap();
  $('#sd-q').value = '';
  drawSendList();
  $('#sd-list').scrollTop = 0;
  $('#sd-sheet').hidden = false;
});
on('#sd-x', 'click', function () { $('#sd-sheet').hidden = true; });
on('#sd-q', 'input', drawSendList);
on('#sd-list', 'click', function (e) {
  const b = e.target.closest('.sw-item');
  if (!b) return;
  const pick = sendable().filter(function (t) { return sendKey(t) === b.dataset.k; })[0];
  if (pick) { SEND_TOK = pick; paintSendTok(); }
  $('#sd-sheet').hidden = true;
  $('#send-amt').value = '';
  tap();
});


function line(label, value, strong){
  return '<div class="sline' + (strong ? ' strong' : '') + '"><span>' + label +
         '</span><b>' + value + '</b></div>';
}

// the message a cw20 transfer is: no funds, no memo inside, the token's own
// contract asked to move its own bookkeeping
function cw20Step(t, to, human){
  return { contract: t.contract, funds: [],
           msg: { transfer: { recipient: to, amount: toRaw(human, decOf(t)) } } };
}

/* A bech32 address (BIP-173) ends in a 6-character checksum over its prefix
   and data. A changed or swapped character fails it, so an address that only
   looks right is caught before anything is signed. */
const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Ok(addr, hrp){
  const a = String(addr || '');
  if (a !== a.toLowerCase() || a.length > 90) return false;
  const sep = a.lastIndexOf('1');
  if (sep < 1 || a.slice(0, sep) !== hrp || a.length - sep - 1 < 6) return false;
  const data = [];
  for (const ch of a.slice(sep + 1)) { const v = B32.indexOf(ch); if (v < 0) return false; data.push(v); }
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  const step = v => { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]; };
  for (const c of hrp) step(c.charCodeAt(0) >>> 5);
  step(0);
  for (const c of hrp) step(c.charCodeAt(0) & 31);
  data.forEach(step);
  return chk === 1;
}

async function review(){
  const my = ++REV;
  const out = $('#send-out');
  const to = $('#send-to').value.trim();
  let human = $('#send-amt').value.trim();
  // the field as reviewed: the send checks the form still says this
  const typed = human;
  const memo = $('#send-memo').value.trim();
  const from = S.SAVED && S.SAVED.addr;
  const t = SEND_TOK, dec = decOf(t);

  if (!/^terra1[0-9a-z]{38,58}$/.test(to)) {
    out.innerHTML = '<div class="sbad">That does not look like a Terra Classic address.</div>';
    return;
  }
  // the last six characters are a checksum: a mistyped or altered address fails it
  if (!bech32Ok(to, 'terra')) {
    out.innerHTML = '<div class="sbad">This address has a typo: its checksum does not match. Copy it again from the source.</div>';
    return;
  }
  if (to === from) {
    out.innerHTML = '<div class="sbad">That is this wallet\'s own address.</div>';
    return;
  }
  if (!S.MNEMONIC) {
    out.innerHTML = '<div class="sbad">Unlock the wallet first.</div>';
    return;
  }
  let rawAmt;
  try { rawAmt = toRaw(human, dec); }
  catch (e) { out.innerHTML = '<div class="sbad">' + esc(e.message || e) + '</div>'; return; }
  // from here on the amount is this integer, not the text in the field
  human = { raw: rawAmt };
  const full = r => formatRaw(r, dec, currentLang());
  if (!(Number(rawAmt) > 0)) {
    out.innerHTML = '<div class="sbad">Enter an amount first.</div>';
    return;
  }

  // a 32-byte address is a contract, not a person: allowed, but said
  const toContract = to.length > 44 ? '<div class="swarn">This is a contract address, not a wallet. What is sent to a contract is handled by its code, and most contracts cannot send it back.</div>' : '';
  out.innerHTML = '<div class="tiny">Asking the chain what this would cost...</div>';
  try {
    const sending = Number(rawAmt) / Math.pow(10, dec);   // for comparisons only; shown with full()
    const have = balanceOf(t);
    let gasFee, gas, extra = '';

    if (isCw20(t)) {
      // the fee is paid in LUNC whatever is being moved, so the two balances
      // are checked separately - a token transfer can fail for want of LUNC
      const est = await dryRunSwap(from, [cw20Step(t, to, human)], S.MNEMONIC, MAINNET, memo);
      // the form changed while the node was asked: that answer is for a form
      // that no longer exists, and a Send button for it must not appear
      if (my !== REV) return;
      gas = est.gas; gasFee = est.gasFee;
      const lunc = luncBalance();
      if (gasFee / 1e6 > lunc) {
        extra = '<div class="sbad">The fee is ' + fmt(gasFee / 1e6) +
                ' LUNC. This address has ' + fmt(lunc) + ' LUNC.</div>';
      }
      out.innerHTML =
        line('To', '<code class="saddr">' + esc(to) + '</code>') + toContract +
        line('Amount', full(rawAmt) + ' ' + t.sym) +
        line('Fee \u00b7 ' + gas.toLocaleString() + ' gas', fmt(gasFee / 1e6) + ' LUNC') +
        line('Leaves your wallet', full(rawAmt) + ' ' + t.sym + ' and ' +
             fmt(gasFee / 1e6) + ' LUNC', true) +
        line('Recipient gets', full(rawAmt) + ' ' + t.sym, true) +
        (sending > have ? '<div class="sbad">Insufficient balance. Available amount \u00b7 ' +
           fmt(have) + ' ' + t.sym + '.</div>' : extra) +
        '<div class="tiny" style="margin-top:12px">Nothing has been sent yet.</div>' +
        (sending > have || extra ? '' :
          '<button class="btn solid" id="send-go" style="margin-top:14px">' +
          esc(ask('Send {a} {b}', { a: full(rawAmt), b: t.sym }, 'send')) + '</button>');
      LAST_GAS = gas;
    } else {
      const d = await dryRunNative(from, to, t.denom, human, memo, S.MNEMONIC);
      if (my !== REV) return;
      gasFee = d.gasFee;
      const avail = Math.round(have * 1e6);
      // only when the coin being sent is the coin the fee is paid in does the
      // total mean anything
      const same = t.denom === 'uluna';
      const total = same ? d.total : Number(d.amount);
      const over = same ? d.total > avail : Number(d.amount) > avail;
      out.innerHTML =
        line('To', '<code class="saddr">' + esc(to) + '</code>') + toContract +
        line('Amount', full(d.amount) + ' ' + t.sym) +
        line('Fee \u00b7 ' + d.gas.toLocaleString() + ' gas at ' + GAS_PRICE,
             fmt(amt(d.gasFee, 6)) + ' LUNC') +
        line('Leaves your wallet', same
              ? full(total) + ' LUNC'
              : full(d.amount) + ' ' + t.sym + ' and ' + fmt(amt(d.gasFee, 6)) + ' LUNC',
             true) +
        line('Recipient gets', d.received === null
              ? full(d.amount) + ' ' + t.sym + ', before the burn tax'
              : Number(d.tax) > 0
                ? esc(ask('{a} {b} ({c}% burn tax)', { a: full(d.received), b: t.sym,
                    c: Number((d.rate * 100).toFixed(4)).toLocaleString(currentLang() || 'en') }))
                : full(d.received) + ' ' + t.sym, true) +
        (over ? '<div class="sbad">Insufficient balance. Available amount \u00b7 ' +
                fmt(amt(avail, 6)) + ' ' + t.sym + '.</div>' : '') +
        '<div class="tiny" style="margin-top:12px">Signed at ' + d.bytes +
        ' bytes, sequence ' + d.seq + '. Nothing has been sent yet.</div>' +
        (over ? '' : '<button class="btn solid" id="send-go" style="margin-top:14px">' +
          esc(ask('Send {a} {b}', { a: full(d.amount), b: t.sym }, 'send')) + '</button>');
      LAST_GAS = d.gas;
    }

    ARMED = null;
    const b = $('#send-go');
    if (b) b.addEventListener('click', () => confirmSend(b, to, human, memo, from, gasFee, typed));
    // one button at a time: the reviewed send, or the review
    reviewBtn(!b);
    buzz('success');
  } catch (e) {
    if (my !== REV) return;
    // the message can come from the LCD or a contract: text, never markup
    out.innerHTML = '<div class="sbad">' + esc(e.message || e) + '</div>';
  }
}

// Nothing proportional is left in the fee, so max is a subtraction. The gas a
// send needs barely moves with the amount, so a fixed allowance is honest
// here, and the review recomputes the real figure anyway.
// First press arms, second sends. Deliberate rather than decorative: one
// stray tap on a phone should not move money.
// human is the reviewed amount ({ raw }), typed the field's text at the review:
// the text is what the form is compared with, the integer what is signed.
// Comparing the field with { raw } never matched, so every second press went
// back to the review instead of sending.
async function confirmSend(btn, to, human, memo, from, maxFee, typed){
  const label = btn.textContent;
  if (typed === undefined) typed = typeof human === 'string' ? human : '';
  // each arming is its own: a timer left from an earlier one (the same amount
  // and recipient, before the memo was edited and reviewed again) must not
  // disarm this one and ask for a third press (#90 review)
  if (!ARMED || ARMED.btn !== btn) {
    const arm = { btn: btn };
    ARMED = arm;
    btn.textContent = 'Press again to send - this cannot be undone';
    btn.classList.add('danger');
    setTimeout(() => {
      if (ARMED === arm) {
        ARMED = null;
        btn.textContent = label;
        btn.classList.remove('danger');
      }
    }, 8000);
    return;
  }
  // only what the review showed, for the form as it is now
  if ($('#send-to').value.trim() !== to || $('#send-amt').value.trim() !== typed || $('#send-memo').value.trim() !== memo) {
    ARMED = null; $('#send-out').innerHTML = ''; reviewBtn(true); return;
  }
  ARMED = null;
  btn.disabled = true;
  btn.textContent = 'Signing and sending...';
  const out = $('#send-out');
  const t = SEND_TOK, dec = decOf(t);
  const before = balanceOf(t);
  let hash;
  try {
    // a cw20 goes through the contract path, a coin through the bank one; both
    // come back with a hash and both are waited on the same way
    hash = isCw20(t)
      ? (await sendSwap(from, [cw20Step(t, to, human)], S.MNEMONIC, MAINNET, memo, maxFee)).hash
      : await sendNative(from, to, t.denom, human, memo, S.MNEMONIC, maxFee);
  } catch (e) {
    // signed and sent, but no clear answer: it may be on its way. No retry is
    // offered (a second press could send it twice); the hash is watched like
    // any other send, and Home says what the chain does with it (#90 review)
    if (e && e.uncertain && /^[0-9A-F]{64}$/.test(String(e.hash))) {
      buzz('warning');
      const job = { hash: e.hash, tok: t, sym: t.sym, to: to, from: from,
                    amount: formatRaw(toRaw(human, dec), dec, currentLang()),
                    state: 'wait', note: 'not confirmed by the node', uncertain: true };
      clearSend();
      go('home');
      track(job, before);
      return;
    }
    // refused before it left (the fee estimate failed, the node said no):
    // nothing moved, the form stays as it was, and the fee check is offered
    // again so the same transfer can be tried once more (#90 review)
    out.innerHTML = '<div class="sbad">' + esc(e.message || e) + '</div>';
    btn.disabled = false;
    btn.textContent = label;
    btn.classList.remove('danger');
    reviewBtn(true);
    buzz('error');
    return;
  }
  buzz('success');
  /* The node has it, so this screen has nothing left to do.
     Watching a hash poll on the send form told nobody anything; the home
     screen keeps a line for it while the block is awaited, and a card comes
     up when it lands - the same card the GRAM swap uses. */
  // the wallet it was sent from: Activity shows it under that wallet only
  const job = { hash: hash, tok: t, sym: t.sym, to: to, from: from,
                amount: formatRaw(toRaw(human, dec), dec, currentLang()),
                state: 'wait', note: '' };
  clearSend();
  go('home');
  track(job, before);
}

/* ---------------- after the send ----------------
   What happens to a transfer once the node has accepted it: a line on the home
   screen while the block is awaited, a notification when it lands or fails,
   and balances read again until they actually show the change. */
const JOBS = [];
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cut = a => !a ? '' : a.slice(0, 10) + '\u2026' + a.slice(-4);
const nap = ms => new Promise(r => setTimeout(r, ms));

function drawJobs(){
  // Activity shows sends on their way too
  document.dispatchEvent(new CustomEvent('frontier:pending', { detail: { jobs: JOBS.map(j => ({
    hash: j.hash, key: sendKey(j.tok), sym: j.sym, amount: j.amount, to: j.to, from: j.from, state: j.state })) } }));
  const box = $('#txq');
  if (!box) return;
  box.hidden = !JOBS.length;
  box.innerHTML = JOBS.map(function (j) {
    const title = j.state === 'fail' ? 'Not sent \u00b7 ' + esc(j.amount) + ' ' + esc(j.sym)
      : (j.state === 'done' ? 'Sent ' : 'Sending ') + esc(j.amount) + ' ' + esc(j.sym);
    const sub = j.state === 'wait' ? 'to ' + cut(j.to) + ' \u00b7 waiting for the block'
      : j.state === 'slow' ? 'to ' + cut(j.to) + ' \u00b7 not in a block yet'
      : j.state === 'done' ? 'Delivered \u00b7 block ' + esc(j.note)
      : esc(j.note);
    return '<button class="txq-row ' + esc(j.state) + '" type="button" data-hash="' + esc(j.hash) + '">' +
      '<span class="txq-ico">' + iconHTML(j.tok) + '</span>' +
      '<span class="txq-mid"><b>' + title + '</b><span>' + sub + '</span></span>' +
      '<span class="txq-st"></span></button>';
  }).join('');
  paintIcons(box);
}

function dropJob(j){
  const i = JOBS.indexOf(j);
  if (i >= 0) { JOBS.splice(i, 1); drawJobs(); }
}

const showTx = hash => document.dispatchEvent(new CustomEvent('frontier:show-tx', { detail: { hash: hash } }));

on('#txq', 'click', function (e) {
  const r = e.target.closest('.txq-row');
  if (!r) return;
  const j = JOBS.filter(x => x.hash === r.dataset.hash)[0];
  if (!j) return;
  tap();
  if (j.state === 'fail') { dropJob(j); return; }
  showTx(j.hash);
});

function feeOf(res){
  const f = (((res.tx || {}).auth_info || {}).fee || {}).amount || [];
  const c = f.filter(x => x.denom === 'uluna')[0];
  return c ? fmt(amt(c.amount, 6)) : '';
}

// The chain says why in its own words; the part after the colon is the reason.
function reason(e){
  const m = String((e && e.message) || e || '');
  return m.replace(/^failed on chain \(code \d+\):\s*/, '').slice(0, 160) || 'the chain refused it';
}

async function track(j, before){
  JOBS.unshift(j);
  drawJobs();
  let res = null, err = null;
  try { res = await waitFor(j.hash); } catch (e) { err = e; }

  if (err) {
    j.state = 'fail'; j.note = reason(err);
    drawJobs();
    notify({ key: 'send:' + j.hash, kind: 'warn', icon: j.tok, label: 'Send \u00b7 ' + j.sym,
      title: 'Not sent: ' + j.amount + ' ' + j.sym,
      text: 'The chain refused it, so nothing left the wallet except the fee. ' + j.note,
      actions: [{ label: 'Details', run: () => showTx(j.hash) }] });
  } else if (!res) {
    // accepted by the node but not seen within a minute: usually just slow
    j.state = 'slow';
    drawJobs();
    notify({ key: 'send:' + j.hash, kind: 'info', icon: j.tok, label: 'Send \u00b7 ' + j.sym,
      title: j.uncertain ? 'Not confirmed yet' : 'Still on its way',
      text: j.uncertain
        ? 'The node did not confirm receipt of ' + j.amount + ' ' + j.sym + '. The transfer is not in a block yet. ' +
          'Check Details before resending. If included, it will appear in Activity.'
        : j.amount + ' ' + j.sym + ' was accepted by the network but is not in a block yet. ' +
          'Activity will show it once it lands.',
      actions: [{ label: 'Details', run: () => showTx(j.hash) }] });
  } else {
    j.state = 'done'; j.note = String(res.height);
    drawJobs();
    const fee = feeOf(res);
    notify({ key: 'send:' + j.hash, kind: 'success', icon: j.tok, label: 'Sent \u00b7 ' + j.sym,
      title: j.amount + ' ' + j.sym + ' delivered',
      text: 'To ' + cut(j.to) + ' \u00b7 block ' + res.height + (fee ? ' \u00b7 fee ' + fee + ' LUNC' : ''),
      actions: [{ label: 'Details', run: () => showTx(j.hash) }] });
    setTimeout(() => dropJob(j), 10000);
  }
  // the Activity list read before this existed; let it read again
  // with the wallet that sent it: Activity lays it under that wallet only
  document.dispatchEvent(new CustomEvent('frontier:tx', { detail: { hash: j.hash, addr: j.from } }));
  if (!err) await settle(j.tok, before);
  else refreshBalances(true);
}

/* Read the balances until they show the transfer.
   A node can answer from a block older than the one that included it, and
   a fixed second try six seconds later was either too early or wasted. */
async function settle(t, before){
  for (let i = 0; i < 5; i++) {
    await refreshBalances(true);
    if (balanceOf(t) !== before) return;
    await nap(2500);
  }
}

// a sent form is a finished form: nothing in it should be sendable twice
function clearSend(){
  ['#send-to', '#send-amt', '#send-memo'].forEach(function (s) { const el = $(s); if (el) el.value = ''; });
  $('#send-out').innerHTML = '';
  ARMED = null;
  reviewBtn(true);
}

function reviewBtn(show){
  const b = $('#send-review');
  if (b) b.hidden = !show;
}

// Editing after the review drops the review. The send button carried the
// reviewed amount in a closure, so a changed field would have been ignored.
function dropReview(){
  REV++;                                   // a review still on its way is for the old form
  if (!$('#send-out').innerHTML) return;
  $('#send-out').innerHTML = '';
  ARMED = null;
  reviewBtn(true);
}
['#send-to', '#send-amt', '#send-memo'].forEach(s => on(s, 'input', dropReview));
// the amount is read, and the review written, in the interface language
document.addEventListener('frontier:lang', () => { if ($('#send-out')) dropReview(); });

function fillMax(){
  const t = SEND_TOK, dec = decOf(t);
  const bal = balanceOf(t);
  // Only LUNC pays for its own departure. Everything else leaves the fee to a
  // balance it does not touch, so all of it can go.
  if (t.denom !== 'uluna') {
    $('#send-amt').value = bal > 0 ? formatRaw(rawFromNumber(bal, dec), dec, currentLang(), { group: false }) : '0';
    tap();
    return;
  }
  // what the last review actually needed, or a deliberately high guess. Too
  // little here makes an unsendable transaction; too much costs a fraction.
  const gasFee = Math.ceil((LAST_GAS || 345000) * GAS_PRICE);
  const raw = Math.floor(bal * 1e6 - gasFee);
  $('#send-amt').value = raw > 0 ? formatRaw(String(raw), 6, currentLang(), { group: false }) : '0';
  tap();
}

const btn = $('#send-review');
if (btn) {
  btn.addEventListener('click', review);
  const mx = $('#send-max');
  if (mx) mx.addEventListener('click', fillMax);
}

export { paintSendTok, bech32Ok };

// the token page's Send: that token already chosen, a clean form
document.addEventListener('frontier:send-token', function (e) {
  const key = e.detail && e.detail.key;
  const pick = heldTokens().filter(function (r) { return sendKey(r) === key; })[0];
  if (pick) SEND_TOK = pick;
  ['#send-to', '#send-amt', '#send-memo'].forEach(function (s) { const el = $(s); if (el) el.value = ''; });
  paintSendTok();
  go('send');
});

export { dryRunNative, sendNative, burnTaxRate, b64, toRaw, checkFee, NO_FEE_REVIEW };

/* ---------------- contract calls ----------------
   MsgExecuteContract in both dialects this chain has carried. The field
   numbers are the same in each - sender 1, contract 2, msg 3, funds 5 - and
   only the type URL differs. Which one the node accepts is decided by the
   node: the first is simulated, and a refusal falls through to the second.
   That simulation is also what proves the encoding, because a wrong field
   number is rejected there rather than discovered after a signature.
*/
const EXEC_URLS = ['/cosmwasm.wasm.v1.MsgExecuteContract',
                   '/terra.wasm.v1beta1.MsgExecuteContract'];
const msgExec = (sender, contract, msgJson, funds) => cat([
  fStr(1, sender), fStr(2, contract), fBytes(3, enc.encode(msgJson)),
  ...(funds || []).map(c => fBytes(5, coin(c)))
]);
/* One signature, one or more messages.
   Cosmos runs the messages of a transaction in order and commits them together
   or not at all, which is exactly what a two step swap needs: the intermediate
   token exists only between the first message and the second, and if anything
   goes wrong neither ever happened. The array was always there in txBody; only
   the callers assumed there would be one entry. */
// The memo used to be dropped here, so a token sent to an exchange left
// without the one thing the exchange needed to credit it.
function execTx(url, sender, steps, key, seq, feeCoins, gas, memo){
  const body = txBody(steps.map(function (s) {
    return any(url, msgExec(sender, s.contract, JSON.stringify(s.msg), s.funds));
  }), memo || '');
  return { body: body, auth: authInfo(key, seq, feeCoins, gas) };
}

// Everything a real swap would do, stopping one step short of signing.
/* A node that has never heard of a message type says so, and that answer is
   about the node rather than about the trade. Every list of type urls ends with
   one the chain has moved on from, so the last error is always the least
   useful one there is - and it was the one being shown. */
const noHandler = m => /no message handler|unknown request|unknown message type/i
  .test(String(m || ''));

/* What a contract says when it refuses, in words.
   These are the two refusals a swap actually produces, and both are things
   someone can do something about - which the raw text does not make obvious. */
function plainRefusal(msg){
  const s = String(msg || '');
  if (/max.?spread|exceeds.*spread|slippage/i.test(s)) {
    return 'the price would move further than your slippage tolerance allows. ' +
           'Raise it, or trade a smaller amount.';
  }
  if (/minimum.?receive|min_receive|assertion.*minimum/i.test(s)) {
    return 'the pool would return less than the minimum this trade guarantees. ' +
           'Raise the tolerance, or trade a smaller amount.';
  }
  if (/insufficient funds|insufficient balance/i.test(s)) {
    return 'there is not enough here to cover the trade and its fee.';
  }
  return s || 'unknown reason';
}

/* Of everything the node said, the part that is about the trade.
   Kept out of the loop so it can be checked: which refusal gets shown is the
   whole of this fix, and a choice made inside a catch block is a choice nobody
   can test. */
function refusalOf(errors){
  for (const e of errors) {
    const m = e && e.message;
    if (!noHandler(m)) return m;
  }
  const lastOne = errors[errors.length - 1];
  return lastOne && lastOne.message;
}

async function execPlan(from, steps, mnemonic, net = MAINNET, memo = ''){
  const [acc, key] = await Promise.all([account(from, net), keyOf(mnemonic)]);
  let used = 0, url = null;
  const refused = [];
  for (const u of EXEC_URLS) {
    // the ceiling has to cover every message, not one of them
    const probe = execTx(u, from, steps, key.pub, acc.seq,
      [{ denom: 'uluna', amount: '1000000' }], 900000 * steps.length, memo);
    try { used = await simulateGas(probe.body, probe.auth, net); url = u; break; }
    catch (e) { refused.push(e); }
  }
  if (!url) throw new Error(plainRefusal(refusalOf(refused)));
  const gas = Math.ceil(used * GAS_SAFETY);
  return { acc: acc, key: key, url: url, used: used,
           gas: gas, gasFee: Math.ceil(gas * GAS_PRICE) };
}

async function dryRunSwap(from, steps, mnemonic, net = MAINNET, memo = ''){
  const p = await execPlan(from, steps, mnemonic, net, memo);
  return { gas: p.gas, gasUsed: p.used, gasFee: p.gasFee, url: p.url };
}

// Rebuilt from scratch rather than reusing the reviewed bytes: the sequence
// moves whenever anything else touches this account.
// lastCheck: called once the fee is known and right before the signature, with
// nothing after it; it throws when the time for this has run out meanwhile
// (counter-audit E05-05). One that reads the chains again first is waited for
// (#142 review): what it decides, it decides after that read
async function sendSwap(from, steps, mnemonic, net = MAINNET, memo = '', maxFee, onSigned, lastCheck){
  const p = await execPlan(from, steps, mnemonic, net, memo);
  checkFee(p.gasFee, maxFee);
  if (lastCheck) await lastCheck();
  const real = execTx(p.url, from, steps, p.key.pub, p.acc.seq,
    [{ denom: 'uluna', amount: String(p.gasFee) }], p.gas, memo);
  const doc = signDoc(real.body, real.auth, net.chain, p.acc.num);
  const sig = p.key.node.sign(p.key.sha256(doc));
  const raw = txRaw(real.body, real.auth, [sig]);
  // The tx hash is the sha256 of the signed bytes: known before broadcasting,
  // so a caller can record it first, and a reply lost after the node took the
  // tx cannot hide a tx that lands (audit round 5, D3).
  if (onSigned) await onSigned(Array.from(p.key.sha256(raw), x => x.toString(16).padStart(2, '0')).join('').toUpperCase());
  const hash = await broadcast(raw, net);
  return { hash: hash, gas: p.gas, gasFee: p.gasFee, wait: function(){ return waitFor(hash, 30, net); } };
}
export { dryRunSwap, sendSwap };

/* ---------------- signing a message (ADR-36) ----------------
   Signs text, not a transaction: an amino StdSignDoc with one MsgSignData,
   empty chain id, zero fee and account numbers, as sorted compact JSON,
   signed over its sha256 - what Keplr's signArbitrary and cosmjs produce,
   and what the GRAM offers Worker verifies (offers-worker/src/adr36.mjs).
   Nothing here can move funds: no chain id, no account number, no fee. */
const sortJson = v => Array.isArray(v) ? v.map(sortJson)
  : (v && typeof v === 'object')
    ? Object.keys(v).sort().reduce(function (o, k) { o[k] = sortJson(v[k]); return o; }, {})
    : v;
// the same escaping cosmjs applies before signing
const aminoEscape = s => s.replace(/&/g, '\\u0026').replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
function adr36Doc(signer, text){
  const doc = {
    chain_id: '', account_number: '0', sequence: '0', memo: '',
    fee: { gas: '0', amount: [] },
    msgs: [{ type: 'sign/MsgSignData', value: { signer: signer, data: b64(enc.encode(text)) } }]
  };
  return enc.encode(aminoEscape(JSON.stringify(sortJson(doc))));
}
async function signArbitrary(mnemonic, signer, text){
  const key = await keyOf(mnemonic);
  const sig = key.node.sign(key.sha256(adr36Doc(signer, text)));
  return { payload: text, pubkey: b64(key.pub), signature: b64(sig) };
}
export { signArbitrary, adr36Doc };

/* ---------------- staking ----------------
   Four messages, all plain Cosmos SDK, all built by hand like MsgSend above.
   Field numbers from cosmos-sdk proto (staking/v1beta1/tx.proto,
   distribution/v1beta1/tx.proto), and each encoder is checked byte for byte
   against cosmjs-types in tests/stake.mjs:
     MsgDelegate / MsgUndelegate   delegator 1, validator 2, amount 3
     MsgBeginRedelegate            delegator 1, src 2, dst 3, amount 4
     MsgWithdrawDelegatorReward    delegator 1, validator 2
   The fee is measured by simulation, the same way a send is: on this chain the
   node counts any tax as gas, so the simulator already includes it. */
const STAKE_URLS = {
  delegate:   '/cosmos.staking.v1beta1.MsgDelegate',
  undelegate: '/cosmos.staking.v1beta1.MsgUndelegate',
  redelegate: '/cosmos.staking.v1beta1.MsgBeginRedelegate',
  claim:      '/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward'
};
const lunc = raw => ({ denom: 'uluna', amount: String(raw) });

function stakeAny(from, m){
  const url = STAKE_URLS[m.kind];
  if (!url) throw new Error('unknown staking action ' + m.kind);
  if (m.kind === 'claim') return any(url, cat([fStr(1, from), fStr(2, m.validator)]));
  if (!/^\d+$/.test(String(m.amount)) || String(m.amount) === '0') throw new Error('amount must be greater than zero');
  if (m.kind === 'redelegate') {
    return any(url, cat([fStr(1, from), fStr(2, m.from), fStr(3, m.to), fBytes(4, coin(lunc(m.amount)))]));
  }
  return any(url, cat([fStr(1, from), fStr(2, m.validator), fBytes(3, coin(lunc(m.amount)))]));
}

function stakeTx(from, msgs, key, seq, feeCoins, gas){
  const body = txBody(msgs.map(m => stakeAny(from, m)), '');
  return { body: body, auth: authInfo(key, seq, feeCoins, gas) };
}

async function stakePlan(from, msgs, mnemonic){
  if (!msgs.length) throw new Error('nothing to do');
  const [acc, key] = await Promise.all([account(from), keyOf(mnemonic)]);
  const probe = stakeTx(from, msgs, key.pub, acc.seq,
    [{ denom: 'uluna', amount: '1000000' }], 400000 * msgs.length);
  const used = await simulateGas(probe.body, probe.auth);
  const gas = Math.ceil(used * GAS_SAFETY);
  return { acc: acc, key: key, used: used, gas: gas, gasFee: Math.ceil(gas * GAS_PRICE) };
}

// Everything a real staking transaction would do, stopping short of signing.
async function dryRunStake(from, msgs, mnemonic){
  const p = await stakePlan(from, msgs, mnemonic);
  return { gas: p.gas, gasUsed: p.used, gasFee: p.gasFee };
}

// Rebuilt from scratch at send time: the sequence may have moved since review.
async function sendStake(from, msgs, mnemonic, maxFee){
  const p = await stakePlan(from, msgs, mnemonic);
  checkFee(p.gasFee, maxFee);
  const real = stakeTx(from, msgs, p.key.pub, p.acc.seq,
    [{ denom: 'uluna', amount: String(p.gasFee) }], p.gas);
  const sig = p.key.node.sign(p.key.sha256(signDoc(real.body, real.auth, CHAIN, p.acc.num)));
  const hash = await broadcast(txRaw(real.body, real.auth, [sig]));
  return { hash: hash, gasFee: p.gasFee, wait: function(){ return waitFor(hash); } };
}
export { STAKE_URLS, dryRunStake, sendStake, stakeAny };

/* ---------------- governance ----------------
   One message: cosmos.gov.v1 MsgVote - proposal_id 1 (uint64), voter 2,
   option 3 (enum), metadata 4 (left empty). Checked byte for byte against
   cosmjs-types in tests/gov.mjs. The fee is measured by simulation, as for
   every other transaction here. */
const VOTE_URL = '/cosmos.gov.v1.MsgVote';
const VOTE_OPTIONS = { yes: 1, abstain: 2, no: 3, veto: 4 };

function voteAny(from, proposalId, option){
  const o = VOTE_OPTIONS[option];
  if (!o) throw new Error('unknown vote option ' + option);
  if (!/^\d+$/.test(String(proposalId)) || String(proposalId) === '0') throw new Error('bad proposal id');
  return any(VOTE_URL, cat([fUint(1, String(proposalId)), fStr(2, from), fUint(3, String(o))]));
}

// The comment goes in the memo, not in the vote's metadata field: the memo is
// where Terra Classic voters and validators already write their reasons, and
// where explorers show them.
const MEMO_MAX = 256;
function memoOk(memo){
  const m = String(memo || '').trim();
  if (new TextEncoder().encode(m).length > MEMO_MAX) throw new Error('comment is longer than ' + MEMO_MAX + ' bytes');
  return m;
}

async function votePlan(from, proposalId, option, mnemonic, memo){
  const [acc, key] = await Promise.all([account(from), keyOf(mnemonic)]);
  const msg = voteAny(from, proposalId, option);
  const probe = { body: txBody([msg], memoOk(memo)), auth: authInfo(key.pub, acc.seq, [{ denom: 'uluna', amount: '1000000' }], 300000) };
  const used = await simulateGas(probe.body, probe.auth);
  const gas = Math.ceil(used * GAS_SAFETY);
  return { acc: acc, key: key, msg: msg, memo: memoOk(memo), used: used, gas: gas, gasFee: Math.ceil(gas * GAS_PRICE) };
}

async function dryRunVote(from, proposalId, option, mnemonic, memo){
  const p = await votePlan(from, proposalId, option, mnemonic, memo);
  return { gas: p.gas, gasUsed: p.used, gasFee: p.gasFee };
}

async function sendVote(from, proposalId, option, mnemonic, memo, maxFee){
  const p = await votePlan(from, proposalId, option, mnemonic, memo);
  checkFee(p.gasFee, maxFee);
  const body = txBody([p.msg], p.memo);
  const auth = authInfo(p.key.pub, p.acc.seq, [{ denom: 'uluna', amount: String(p.gasFee) }], p.gas);
  const sig = p.key.node.sign(p.key.sha256(signDoc(body, auth, CHAIN, p.acc.num)));
  const hash = await broadcast(txRaw(body, auth, [sig]));
  return { hash: hash, gasFee: p.gasFee, wait: function(){ return waitFor(hash); } };
}
export { MEMO_MAX, VOTE_OPTIONS, dryRunVote, sendVote, voteAny };

/* ---------------- developer tools (test networks only) ----------------
   What the DEV tab signs (dev.js): a bank send, a contract call, storing a
   wasm code and making a contract from it. Field numbers from wasmd proto
   (cosmwasm/wasm/v1/tx.proto), checked byte for byte against cosmjs-types in
   tests/devtx.mjs:
     MsgStoreCode            sender 1, wasm_byte_code 2
     MsgInstantiateContract  sender 1, admin 2, code_id 3, label 4, msg 5, funds 6
     MsgExecuteContract      sender 1, contract 2, msg 3, funds 5
     MsgMigrateContract      sender 1, contract 2, code_id 3, msg 4
     MsgUpdateAdmin          sender 1, new_admin 2, contract 3
     MsgClearAdmin           sender 1, contract 3
   These run on a test network and nowhere else: a plan for columbus-5 is
   refused before anything is built, so nothing typed into a developer form
   can be signed for mainnet. Storing code costs several million gas, far over
   the MAX_GAS a mainnet transaction may use, so test networks get their own
   ceiling; the fee is still simulated, shown, and checked again at signing. */
const DEV_URLS = {
  send:  '/cosmos.bank.v1beta1.MsgSend',
  exec:  '/cosmwasm.wasm.v1.MsgExecuteContract',
  store: '/cosmwasm.wasm.v1.MsgStoreCode',
  inst:  '/cosmwasm.wasm.v1.MsgInstantiateContract',
  migrate: '/cosmwasm.wasm.v1.MsgMigrateContract',
  admin: '/cosmwasm.wasm.v1.MsgUpdateAdmin',
  clearadmin: '/cosmwasm.wasm.v1.MsgClearAdmin'
};
const ADDR_RE = /^terra1[02-9ac-hj-np-z]{38,58}$/;
const DEV_MAX_GAS = 60000000;
const coinsOk = cs => (cs || []).every(c => /^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/.test(c.denom) && /^\d+$/.test(String(c.amount)) && String(c.amount) !== '0');

function devAny(from, m){
  if (!coinsOk(m.coins) || !coinsOk(m.funds)) throw new Error('an amount or denom is not valid');
  switch (m.kind) {
    case 'send':
      if (!(m.coins && m.coins.length)) throw new Error('nothing to send');
      return any(DEV_URLS.send, msgSend(from, m.to, m.coins));
    case 'exec':
      return any(DEV_URLS.exec, msgExec(from, m.contract, m.msg, m.funds));
    case 'store':
      if (!(m.wasm && m.wasm.length)) throw new Error('no wasm file');
      return any(DEV_URLS.store, cat([fStr(1, from), fBytes(2, m.wasm)]));
    case 'inst':
      if (!/^[1-9]\d*$/.test(String(m.code))) throw new Error('the code id must be a whole number');
      if (!m.label) throw new Error('a contract needs a label');
      return any(DEV_URLS.inst, cat([fStr(1, from), fStr(2, m.admin || ''), fUint(3, String(m.code)),
        fStr(4, m.label), fBytes(5, enc.encode(m.msg)), ...(m.funds || []).map(c => fBytes(6, coin(c)))]));
    case 'migrate':
      if (!ADDR_RE.test(m.contract || '')) throw new Error('the contract is not a terra1 address');
      if (!/^[1-9]\d*$/.test(String(m.code))) throw new Error('the code id must be a whole number');
      return any(DEV_URLS.migrate, cat([fStr(1, from), fStr(2, m.contract), fUint(3, String(m.code)), fBytes(4, enc.encode(m.msg))]));
    case 'admin':
      if (!ADDR_RE.test(m.contract || '')) throw new Error('the contract is not a terra1 address');
      if (!ADDR_RE.test(m.admin || '')) throw new Error('the new admin is not a terra1 address');
      return any(DEV_URLS.admin, cat([fStr(1, from), fStr(2, m.admin), fStr(3, m.contract)]));
    case 'clearadmin':
      if (!ADDR_RE.test(m.contract || '')) throw new Error('the contract is not a terra1 address');
      return any(DEV_URLS.clearadmin, cat([fStr(1, from), fStr(3, m.contract)]));
  }
  throw new Error('unknown developer action ' + m.kind);
}

/* A test network's gas price and adjustment come from the developer's network
   profile (dev.js), inside bounds: a typo cannot sign a fee a hundred times
   too high or a gas limit below what the node measured. */
function devGas(net){
  const price = Number(net && net.gasPrice), adjust = Number(net && net.gasAdjust);
  return {
    price: price > 0 && price <= 1000 ? price : GAS_PRICE,
    adjust: adjust >= 1 && adjust <= 3 ? adjust : GAS_SAFETY
  };
}
async function devSimulate(body, auth, net){
  const raw = txRaw(body, auth, [new Uint8Array(64)]);
  const r = await fetch(net.lcd + '/cosmos/tx/v1beta1/simulate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tx_bytes: b64(raw) })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message || ('simulate -> ' + r.status));
  const used = Number((d.gas_info || {}).gas_used);
  if (!Number.isSafeInteger(used) || used <= 0) throw new Error('the node gave no usable gas figure');
  if (used > DEV_MAX_GAS) throw new Error('the node reports ' + used.toLocaleString() + ' gas, more than a test transaction may use');
  return used;
}

async function devPlan(from, msgs, mnemonic, net, memo){
  if (!net || !net.chain || !net.lcd) throw new Error('no test network');
  if (net.chain === CHAIN) throw new Error('developer tools sign on test networks only');
  if (!msgs.length) throw new Error('nothing to do');
  const anys = msgs.map(m => devAny(from, m));
  const [acc, key] = await Promise.all([account(from, net), keyOf(mnemonic)]);
  const body = txBody(anys, memo || '');
  const probe = authInfo(key.pub, acc.seq, [{ denom: 'uluna', amount: '1000000' }], DEV_MAX_GAS);
  const used = await devSimulate(body, probe, net);
  const g = devGas(net);
  const gas = Math.min(Math.ceil(used * g.adjust), DEV_MAX_GAS);
  return { acc: acc, key: key, body: body, used: used, gas: gas, gasFee: Math.ceil(gas * g.price), price: g.price, adjust: g.adjust };
}

async function dryRunDev(from, msgs, mnemonic, net, memo){
  const p = await devPlan(from, msgs, mnemonic, net, memo);
  // what would be signed, for the developer to read before signing
  return { gas: p.gas, gasUsed: p.used, gasFee: p.gasFee,
           signDoc: { chain_id: net.chain, account_number: p.acc.num, sequence: p.acc.seq, memo: memo || '',
                      fee: { amount: [{ denom: 'uluna', amount: String(p.gasFee) }], gas: String(p.gas) },
                      gas_price: p.price, gas_adjustment: p.adjust } };
}

// Rebuilt at signing, as every other send here: the sequence may have moved.
async function sendDev(from, msgs, mnemonic, net, maxFee, memo){
  const p = await devPlan(from, msgs, mnemonic, net, memo);
  checkFee(p.gasFee, maxFee);
  const auth = authInfo(p.key.pub, p.acc.seq, [{ denom: 'uluna', amount: String(p.gasFee) }], p.gas);
  const sig = p.key.node.sign(p.key.sha256(signDoc(p.body, auth, net.chain, p.acc.num)));
  const hash = await broadcast(txRaw(p.body, auth, [sig]), net);
  return { hash: hash, gasFee: p.gasFee, wait: function(){ return waitFor(hash, 45, net); } };
}
export { DEV_URLS, DEV_MAX_GAS, devAny, devGas, dryRunDev, sendDev };
