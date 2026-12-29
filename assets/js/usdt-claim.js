/* The seller's way to the USDT without the relayer and without the offers
   service (claim-usdt.html, widgets#89). Once the buyer has claimed the LUNC,
   the secret is public on Terra, and HtlcTron.claim(terms, secret) may be
   called by anyone: it pays the seller's address fixed in the lock, whoever
   calls. This page needs a Terra node, TronGrid and TronLink, nothing else.

   Everything comes from the two chains: the secret from the Terra lock; the
   exact terms from the call that made the Tron lock, found by the secret's
   hash and checked against the lock id the contract holds open.

   The first part has no DOM: tests/usdtclaim.mjs runs it with fetch replaced. */
import { NETS } from './gram-net.js';
import { keccak256, tronB58, lockIdOf, lockState, solidLockState } from './tron-htlc.js';
import { encodeTerms, buildCall, withExpiration, broadcast, trxBalance } from './tron-tx.js';
import * as TW from './tron-wallet.js';

const enc = new TextEncoder();
const toHex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const fromHex = h => Uint8Array.from(h.match(/../g).map(x => parseInt(x, 16)));
const hex64 = h => /^[0-9a-f]{64}$/.test(h);
const TUPLE = '((bytes32,uint256,uint256,uint256,uint64,bytes32,address,address,address,address)';
export const CLAIM = 'claim' + TUPLE + ',bytes32)';
const LOCK_SELECTOR = toHex(keccak256(enc.encode('lock' + TUPLE + ')'))).slice(0, 8);
// the least left before the Tron lock ends for a claim to be worth starting
export const ROOM = 180;
// TRX kept for the claim's bandwidth, on top of the energy limit
const BANDWIDTH = 1000000n;
// seconds of final blocks past a claim's end before it counts as never taken
const GRACE = 60;

async function ask(url, body, fetchImpl){
  const r = await fetchImpl(url, Object.assign({ signal: AbortSignal.timeout(20000) }, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  if (!r.ok) throw new Error('no answer (' + r.status + ')');
  return r.json();
}

// the Terra lock, from the first node that answers
export async function terraLock(net, id, fetchImpl = fetch){
  const q = btoa(JSON.stringify({ lock: { id: Number(id) } }));
  for (const lcd of [net.lcd, net.lcd2].filter(Boolean)) {
    try { const l = (await ask(lcd + '/cosmwasm/wasm/v1/contract/' + net.htlc + '/smart/' + encodeURIComponent(q), null, fetchImpl)).data; if (l && l.hash) return l; } catch (e) {}
  }
  throw new Error('This Terra lock could not be read. Check its number, or try again in a minute.');
}
// the public secret, once it opens this lock's hash
export async function secretOf(l){
  if (l.status === 'refunded') throw new Error('This Terra lock was refunded: the LUNC went back to you, and there is no USDT to claim.');
  if (l.status !== 'claimed' || !l.secret) throw new Error('The buyer has not claimed the LUNC yet. The secret is not public, so the USDT cannot be claimed now.');
  const s = String(l.secret).toLowerCase(), h = String(l.hash).toLowerCase();
  if (!hex64(s) || toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', fromHex(s)))) !== h) throw new Error('The secret on Terra does not open this lock.');
  return s;
}
// lock(Terms), decoded: the ten words of the call, as terms
export async function termsOf(data){
  const d = String(data || '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(d) || d.length !== 8 + 640 || d.slice(0, 8) !== LOCK_SELECTOR) return null;
  const w = Array.from({ length: 10 }, (_, i) => d.slice(8 + i * 64, 72 + i * 64));
  if (w.slice(6).some(x => !/^0{24}/.test(x))) return null;
  const num = x => BigInt('0x' + x).toString(), adr = x => tronB58(x.slice(24));
  return { hash: w[0], amount: num(w[1]), fee: num(w[2]), network_fee: num(w[3]), timeout: Number(num(w[4])), taker_ref: w[5],
    recipient: await adr(w[6]), refund_to: await adr(w[7]), fee_to: await adr(w[8]), relayer: await adr(w[9]) };
}
// every lock made for this hash on the swap contract, from the calls it got.
// More than one is possible: anyone can lock again for a hash that is public
export async function tronLocks(net, l, fetchImpl = fetch){
  const T = net.tron, hash = String(l.hash).toLowerCase(), end = Number(l.timeout), out = [];
  let url = T.api + '/v1/accounts/' + T.htlc + '/transactions?only_to=true&limit=200&min_timestamp=' + (end - 4 * 86400) * 1000 + '&max_timestamp=' + end * 1000;
  for (let page = 0; url && page < 20; page++) {
    const j = await ask(url, null, fetchImpl);
    for (const tx of j.data || []) {
      const c = ((tx.raw_data || {}).contract || [])[0], v = ((c || {}).parameter || {}).value || {};
      if (!c || c.type !== 'TriggerSmartContract' || ((tx.ret || [])[0] || {}).contractRet !== 'SUCCESS') continue;
      const t = await termsOf(v.data);
      if (!t || t.hash !== hash) continue;
      const id = await lockIdOf(t);
      if (!out.some(x => x.id === id)) out.push({ id, terms: t, tx: tx.txID });
    }
    const next = ((j.meta || {}).links || {}).next;
    url = next && next.startsWith(T.api + '/') ? next : null;
  }
  for (const x of out) x.state = await stateOf(T, x.id, fetchImpl);
  return out;
}
export const tronTime = async (T, fetchImpl = fetch) => {
  const s = Math.floor(Number((((await ask(T.api + '/wallet/getnowblock', {}, fetchImpl)).block_header || {}).raw_data || {}).timestamp) / 1000);
  if (!(s > 0)) throw new Error('Tron\u2019s time could not be read. Try again in a minute.');
  return s;
};
// what may stand in the way of this claim now, '' when nothing does
export const problem = (x, time) => (x.state === 'claimed' ? 'This USDT was already released to the seller.'
  : x.state === 'refunded' ? 'This Tron lock was refunded to the buyer.'
  : x.state === 'closing-claimed' ? 'This USDT was released. Tron is confirming it, about a minute.'
  : x.state === 'closing-refunded' ? 'This Tron lock is going back to the buyer. Tron is confirming it, about a minute.'
  : x.state !== 'open' ? 'The contract does not hold this lock.'
  : Number(x.terms.timeout) - time < ROOM ? 'This Tron lock has ended, or ends too soon to claim safely.' : '');
export const claimParam = async (t, secret) => (await encodeTerms(t)) + secret;
// the claim run on a node without sending it: its cost, or why it would fail
export async function tryClaim(T, owner, param, fetchImpl = fetch){
  const j = await ask(T.api + '/wallet/triggerconstantcontract', { owner_address: owner, contract_address: T.htlc, function_selector: CLAIM, parameter: param, visible: true }, fetchImpl);
  const failed = !j.result || j.result.result !== true || j.result.message || (((j.transaction || {}).ret || [])[0] || {}).ret === 'FAILED';
  if (failed || !(j.energy_used > 0)) throw new Error('The contract would refuse this claim now. Nothing was sent.');
  const p = (await ask(T.api + '/wallet/getchainparameters', null, fetchImpl)).chainParameter || [];
  const price = Number((p.find(x => x.key === 'getEnergyFee') || {}).value);
  if (!(price > 0)) throw new Error('Tron\u2019s energy price could not be read. Try again in a minute.');
  return BigInt(Math.ceil(j.energy_used * price));
}
/* ---------------- the claim sent from this browser ----------------
   Kept per network and lock from the moment it is sent, with the time after
   which no block can take it, until the chain says what became of it. While it
   is kept no second one is signed: two that both reach a block cost the fee
   twice (#144 review 2). */
const MEM = new Map(), sentKey = (net, id) => 'fw:usdt-claim:' + net.name + ':' + id;
export function sentFor(net, id){
  const k = sentKey(net, id);
  try { const r = JSON.parse(localStorage.getItem(k) || 'null'); if (r && hex64(String(r.tx)) && r.until > 0) return r; } catch (e) {}
  return MEM.get(k) || null;
}
// The record is shared by the tabs of this browser. It is written by one of
// them at a time (Web Locks, where there are any), a new claim only where none
// is kept, and a claim is dropped only by its own transaction id: a late
// answer about an older one leaves the newer one there (#144 review 3).
const alone = (net, id, fn) => {
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  return locks && locks.request ? locks.request('frontier:usdt-claim:' + net.name + ':' + id, async () => fn()) : Promise.resolve().then(fn);
};
// null once it is kept, else the claim that was there first
const keepSent = (net, id, r) => alone(net, id, () => {
  const was = sentFor(net, id), k = sentKey(net, id);
  if (was) return was;
  // in memory only where the browser keeps nothing: that one is this tab's
  // alone, and the seller is told so (TAB_ONLY)
  try { localStorage.setItem(k, JSON.stringify(r)); } catch (e) { MEM.set(k, Object.assign({ tabOnly: true }, r)); }
  return null;
});
const dropSent = (net, id, tx) => alone(net, id, () => {
  const was = sentFor(net, id), k = sentKey(net, id);
  if (!was || was.tx !== tx) return;
  MEM.delete(k);
  try { localStorage.removeItem(k); } catch (e) {}
});

// an end counts once a solidified block says the same; 'closing' until then
async function stateOf(T, id, fetchImpl){
  const st = await lockState(T, id, fetchImpl);
  if (st !== 'claimed' && st !== 'refunded') return st;
  let solid = null;
  try { solid = await solidLockState(T, id, fetchImpl); } catch (e) {}
  return solid === st ? st : 'closing-' + st;
}
// What became of a claim that was sent: 'paid' or 'refunded' from the final
// state of the lock, never from the receipt alone; 'retry' once it can no
// longer be executed; 'wait' until one of these is certain.
export async function outcome(net, x, r, fetchImpl = fetch){
  const T = net.tron, solidUrl = T.api + '/walletsolidity/';
  const receiptOf = async () => { try { const i = await ask(solidUrl + 'gettransactioninfobyid', { value: r.tx }, fetchImpl); return (i && i.id && (i.receipt || {}).result) || ''; } catch (e) { return ''; } };
  const st = await stateOf(T, x.id, fetchImpl);
  if (st === 'claimed') {
    // by which transaction: only as far as the receipt says so, null when it does not
    const res = await receiptOf(); return { next: 'paid', ours: res ? res === 'SUCCESS' : null };
  }
  if (st === 'refunded') return { next: 'refunded' };
  if (st !== 'open') return { next: 'wait' };
  // the final block's time first: whatever could still take the claim is behind it
  const end = Math.floor(Number((((await ask(solidUrl + 'getnowblock', {}, fetchImpl)).block_header || {}).raw_data || {}).timestamp) / 1000);
  // past its end the final state decides, with or without a receipt (#144 review 3)
  const res = await receiptOf(), failed = !!res && res !== 'SUCCESS';
  if (!(failed || end > r.until + GRACE) || await solidLockState(T, x.id, fetchImpl) !== 'open') return { next: 'wait' };
  return { next: 'retry', why: failed ? 'Your claim failed on Tron (' + res + ').' : 'Your claim was not executed on Tron, and it has expired.' };
}
// Asked again until the outcome is certain, the tries are over or nobody looks.
// Another tab may have settled this claim and sent a newer one meanwhile: that
// one is followed from then on. The outcome says which transaction it is about
export async function settle(net, x, r, { fetchImpl = fetch, tries = 40, sleep = ms => new Promise(z => setTimeout(z, ms)), going = () => true, onNewer = () => {} } = {}){
  for (let i = 0; i < tries && going(); i++) {
    let o = null;
    try { o = await outcome(net, x, r, fetchImpl); } catch (e) {}
    if (o && o.next !== 'wait') await dropSent(net, x.id, r.tx);
    const newer = sentFor(net, x.id);
    if (newer && newer.tx !== r.tx) { r = newer; if (going()) onNewer(r); continue; }
    if (o && o.next !== 'wait') return Object.assign({ tx: r.tx }, o);
    await sleep(4000);
  }
  return { next: 'wait', tx: r.tx };
}
export const PENDING = 'A claim was sent for this lock. Waiting for Tron to confirm what became of it. No other one is needed meanwhile.';
const TAB_ONLY = ' This browser could not save it. Keep this tab open, and do not claim from another tab, browser or device until it is settled.';
const waiting = r => PENDING + (r.tabOnly ? TAB_ONLY : '');
const pending = r => Object.assign(new Error(waiting(r)), { tx: r.tx, pending: true });

// everything read again, then signed by the wallet and sent. The transaction
// cannot reach a block after the lock's end. The lock and Tron's time are read
// once more right before the wallet opens and right before the broadcast: a
// relayer that paid meanwhile, or a slow confirmation, would leave a claim that
// fails and costs its fee (#144 review). `ready` is the page's own last check.
// Gives the outcome that is certain; throws, marked `pending`, when none is yet.
export async function claim(net, lockNo, x, w, say = () => {}, fetchImpl = fetch, ready = () => {}, wait = {}){
  // also what another tab of this browser has sent
  const none = () => { const r = sentFor(net, x.id); if (r) throw pending(r); };
  none();
  const T = net.tron, secret = await secretOf(await terraLock(net, lockNo, fetchImpl));
  if (await lockIdOf(x.terms) !== x.id) throw new Error('These terms are not this lock\u2019s.');
  const atRest = async () => {
    const state = await stateOf(T, x.id, fetchImpl), time = await tronTime(T, fetchImpl), p = problem({ state, terms: x.terms }, time);
    if (p) throw new Error(p + ' Nothing was sent.');
    return time;
  };
  await atRest();
  const param = await claimParam(x.terms, secret), cost = await tryClaim(T, w.address, param, fetchImpl);
  const most = cost * 3n / 2n, room = most + BANDWIDTH, has = await trxBalance(T, w.address, fetchImpl);
  if (has < room) throw new Error('This Tron wallet needs ' + units(room) + ' TRX (up to ' + units(most) + ' for energy and ' + units(BANDWIDTH) + ' for bandwidth) and has ' + units(has) + '. Nothing was sent.');
  const built = await buildCall(T, { owner: w.address, contract: T.htlc, sig: CLAIM, param, feeLimit: most }, fetchImpl);
  const until = Math.min(await atRest() + 600, Number(x.terms.timeout) - 1), tx = await withExpiration(built, until * 1000);
  ready(); none();
  say('Confirm in TronLink. Estimated energy: ' + units(cost) + ' TRX, limited to ' + units(most) + ' TRX. Bandwidth can take up to ' + units(BANDWIDTH) + ' TRX more.');
  const signed = await w.sign(tx);
  if (!signed || !signed.signature || signed.txID !== tx.txID) throw new Error('TronLink did not sign the claim made here. Nothing was sent.');
  let state, time;
  try { state = await stateOf(T, x.id, fetchImpl); time = await tronTime(T, fetchImpl); }
  catch (e) { throw new Error('Tron could not be read after you confirmed. Nothing was sent. Try again in a minute.'); }
  if (state !== 'open') throw new Error(problem({ state, terms: x.terms }, time) + ' Nothing was sent.');
  // the next block, three seconds on, has to come before the transaction's end
  if (time + 3 >= until) throw new Error('It was confirmed too late, and the transaction has expired. Nothing was sent. Look the lock up again.');
  let r = { tx: tx.txID, until };
  const first = await keepSent(net, x.id, r);
  if (first) throw pending(first);
  r = sentFor(net, x.id) || r;
  try { await broadcast(T, signed, fetchImpl); }
  catch (e) {
    // the node will not take it: nothing is on its way. A lost answer says nothing
    if (e && e.refused) { await dropSent(net, x.id, r.tx); throw e; }
  }
  say(waiting(r), r.tx);
  const o = await settle(net, x, r, Object.assign({ fetchImpl, onNewer: n => say(waiting(n), n.tx) }, wait));
  if (o.next === 'wait') throw pending(sentFor(net, x.id) || o);
  return o;
}
// USDT and TRX both have six decimals: the exact amount, never rounded
export const units = v => { const s = String(BigInt(v)).padStart(7, '0'); return (s.slice(0, -6) + '.' + s.slice(-6)).replace(/\.?0+$/, ''); };
// a lock number as typed, '' when it is not one
export const lockNumber = v => { const s = String(v).trim().replace(/^#/, ''); return /^\d+$/.test(s) ? String(BigInt(s)) : ''; };

/* ---------------- the page ---------------- */
export function page({ fetchImpl = fetch, connect = TW.connectTronLink, sleep } = {}){
  const $ = s => document.querySelector(s), q = new URLSearchParams(location.search);
  const name = q.get('net') === 'testnet' ? 'testnet' : 'mainnet', net = NETS[name], T = net.tron;
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  const say = (t, tx) => {
    const s = $('#status'); s.replaceChildren(el('span', t));
    if (tx) { const a = el('a', 'See it on Tronscan'); a.href = T.explorer + tx; a.target = '_blank'; a.rel = 'noopener'; s.append(' ', a); }
  };
  $('#net').textContent = name === 'testnet' ? 'Testnet: rebel-2 and Nile' : 'Mainnet: Terra Classic and Tron';
  if (!T || !T.htlc || /REPLACE_/.test(T.htlc)) { $('#find').disabled = true; say('The USDT swap is not open on this network yet.'); return; }
  if (/^\d+$/.test(q.get('lock') || '')) $('#lock').value = q.get('lock');
  // what is on the page belongs to the number in the field: an edit takes the
  // cards away, and an answer to an older lookup is dropped (#144 review)
  let claiming = false, turn = 0;
  const clear = () => { turn++; $('#found').replaceChildren(); say(''); };
  const lock = on => { claiming = on; $('#find').disabled = on; $('#lock').disabled = on; };
  const find = async () => {
    if (claiming) return;
    clear();
    const mine = turn;
    try { await show(lockNumber($('#lock').value), () => mine === turn); }
    catch (e) { if (mine === turn) say(String((e && e.message) || e)); }
  };
  // The end of a claim sent from here: the cards are read again, by one reader,
  // and a new claim is offered only where they offer it, with the same three
  // minutes and no newer claim on its way (#144 review 3)
  const ended = async (no, x, o) => {
    const mine = ++turn, still = () => mine === turn;
    let cards = null;
    try { cards = await show(no, still); } catch (e) {}
    if (!still()) return;
    const now = cards && cards.get(x.id);
    if (o.next === 'paid') say(units(x.terms.amount) + ' USDT was paid to ' + x.terms.recipient + ' (Terra lock #' + no + ')' + (o.ours === false ? ', by another transaction than yours.' : '.'), o.ours ? o.tx : '');
    else if (o.next === 'refunded') say('This Tron lock was refunded to the buyer.');
    // what became of this claim, then what the lock says now: the relayer may
    // have paid since (#144)
    else if (now !== PENDING) say(o.why + ' ' + (now === '' ? 'The USDT is still in the lock. You can claim again.' : now || 'Look the lock up again.'), o.tx);
  };
  // a claim of this lock is on its way: followed for as long as its card is shown
  const follow = async (no, x, r, current) => {
    say(waiting(r), r.tx);
    const o = await settle(net, x, r, { fetchImpl, sleep, tries: Infinity, going: current, onNewer: n => say(waiting(n), n.tx) });
    if (current() && o.next !== 'wait') await ended(no, x, o);
  };
  const pay = async (no, x, b) => {
    if (claiming) return;
    const same = () => { if (lockNumber($('#lock').value) !== no) throw new Error('The lock number was changed. Nothing was sent. Look it up again.'); };
    lock(true); b.disabled = true;
    try {
      same();
      say('Connecting to TronLink\u2026');
      const w = await connect(name, t => t && say(t));
      const o = await claim(net, no, x, w, say, fetchImpl, same, { sleep });
      b.remove();
      await ended(no, x, o);
    } catch (e) {
      say(String((e && e.message) || e), e && e.tx);
      // sent, and not settled yet: the card follows it, without its button
      if (e && e.pending) { lock(false); b.remove(); const mine = turn; follow(no, x, sentFor(net, x.id) || { tx: e.tx, until: 0 }, () => mine === turn).catch(() => {}); return; }
    }
    lock(false); b.disabled = false;
  };
  const show = async (no, current) => {
    if (!no) throw new Error('Type the number of your Terra lock, for example 74.');
    say('Reading both chains\u2026');
    const l = await terraLock(net, no, fetchImpl), secret = await secretOf(l);
    const [all, time] = [await tronLocks(net, l, fetchImpl), await tronTime(T, fetchImpl)];
    if (!current()) return;
    if (!all.length) throw new Error('No Tron lock was found for this Terra lock. Write to the Delfos team with its number.');
    $('#found').replaceChildren();
    const cards = new Map();      // lock id -> '' where it can be claimed, else why not
    say(all.length > 1 ? 'More than one Tron lock uses this secret. Claim the one that pays your address.' : '');
    for (const x of all) {
      const card = el('section', '', 'card'), dl = el('dl');
      for (const [k, v] of [['Terra lock', '#' + no], ['Pays', units(x.terms.amount) + ' USDT'], ['To the seller', x.terms.recipient], ['Until', new Date(x.terms.timeout * 1000).toLocaleString()],
        ['Contract', T.htlc], ['Lock id', x.id], ['Secret, public on Terra', secret]]) dl.append(el('dt', k), el('dd', v));
      card.append(dl);
      const p = problem(x, time), r = sentFor(net, x.id);
      cards.set(x.id, r ? PENDING : p);
      if (r) { card.append(el('p', 'A claim was sent from this browser.')); follow(no, x, r, current).catch(() => {}); }
      else if (p) card.append(el('p', p));
      else {
        const b = el('button', 'Claim with TronLink');
        b.onclick = () => pay(no, x, b);
        card.append(b);
      }
      $('#found').append(card);
    }
    return cards;
  };
  $('#form').addEventListener('submit', e => { e.preventDefault(); find(); });
  $('#lock').addEventListener('input', () => { if (!claiming) clear(); });
}
if (typeof document !== 'undefined' && document.querySelector('#usdt-claim')) page();
