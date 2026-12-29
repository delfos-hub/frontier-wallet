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
import { keccak256, tronB58, lockIdOf, lockState } from './tron-htlc.js';
import { encodeTerms, buildCall, withExpiration, broadcast, waitReceipt, trxBalance } from './tron-tx.js';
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
  for (const x of out) x.state = await lockState(T, x.id, fetchImpl);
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
// everything read again, then signed by the wallet and sent. The transaction
// cannot reach a block after the lock's end. The lock and Tron's time are read
// once more right before the wallet opens and right before the broadcast: a
// relayer that paid meanwhile, or a slow confirmation, would leave a claim that
// fails and costs its fee (#144 review). `ready` is the page's own last check.
export async function claim(net, lockNo, x, w, say = () => {}, fetchImpl = fetch, ready = () => {}){
  const T = net.tron, secret = await secretOf(await terraLock(net, lockNo, fetchImpl));
  if (await lockIdOf(x.terms) !== x.id) throw new Error('These terms are not this lock\u2019s.');
  const atRest = async () => {
    const state = await lockState(T, x.id, fetchImpl), time = await tronTime(T, fetchImpl), p = problem({ state, terms: x.terms }, time);
    if (p) throw new Error(p + ' Nothing was sent.');
    return time;
  };
  await atRest();
  const param = await claimParam(x.terms, secret), cost = await tryClaim(T, w.address, param, fetchImpl);
  const most = cost * 3n / 2n, room = most + BANDWIDTH, has = await trxBalance(T, w.address, fetchImpl);
  if (has < room) throw new Error('This Tron wallet needs ' + units(room) + ' TRX (up to ' + units(most) + ' for energy and ' + units(BANDWIDTH) + ' for bandwidth) and has ' + units(has) + '. Nothing was sent.');
  const built = await buildCall(T, { owner: w.address, contract: T.htlc, sig: CLAIM, param, feeLimit: most }, fetchImpl);
  const until = Math.min(await atRest() + 600, Number(x.terms.timeout) - 1), tx = await withExpiration(built, until * 1000);
  ready();
  say('Confirm in TronLink. Estimated energy: ' + units(cost) + ' TRX, limited to ' + units(most) + ' TRX. Bandwidth can take up to ' + units(BANDWIDTH) + ' TRX more.');
  const signed = await w.sign(tx);
  if (!signed || !signed.signature || signed.txID !== tx.txID) throw new Error('TronLink did not sign the claim made here. Nothing was sent.');
  let state, time;
  try { state = await lockState(T, x.id, fetchImpl); time = await tronTime(T, fetchImpl); }
  catch (e) { throw new Error('Tron could not be read after you confirmed. Nothing was sent. Try again in a minute.'); }
  if (state !== 'open') throw new Error(problem({ state, terms: x.terms }, time) + ' Nothing was sent.');
  // the next block, three seconds on, has to come before the transaction's end
  if (time + 3 >= until) throw new Error('It was confirmed too late, and the transaction has expired. Nothing was sent. Look the lock up again.');
  const id = await broadcast(T, signed, fetchImpl);
  say('Sent. Waiting for the block\u2026', id);
  const r = await waitReceipt(T, id, { fetchImpl });
  if (!r) throw Object.assign(new Error('Sent, but not in a block yet. Look the lock up again in a minute before you retry.'), { tx: id });
  if (!r.ok) throw Object.assign(new Error('The claim failed on Tron (' + r.result + '). Look the lock up again.'), { tx: id });
  return id;
}
// USDT and TRX both have six decimals: the exact amount, never rounded
export const units = v => { const s = String(BigInt(v)).padStart(7, '0'); return (s.slice(0, -6) + '.' + s.slice(-6)).replace(/\.?0+$/, ''); };
// a lock number as typed, '' when it is not one
export const lockNumber = v => { const s = String(v).trim().replace(/^#/, ''); return /^\d+$/.test(s) ? String(BigInt(s)) : ''; };

/* ---------------- the page ---------------- */
export function page({ fetchImpl = fetch, connect = TW.connectTronLink } = {}){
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
  const pay = async (no, x, b) => {
    if (claiming) return;
    const same = () => { if (lockNumber($('#lock').value) !== no) throw new Error('The lock number was changed. Nothing was sent. Look it up again.'); };
    lock(true); b.disabled = true;
    try {
      same();
      say('Connecting to TronLink\u2026');
      const w = await connect(name, t => t && say(t));
      const id = await claim(net, no, x, w, say, fetchImpl, same);
      say(units(x.terms.amount) + ' USDT was paid to ' + x.terms.recipient + ' (Terra lock #' + no + ').', id);
      b.remove();
    } catch (e) { say(String((e && e.message) || e), e && e.tx); }
    lock(false); b.disabled = false;
  };
  const show = async (no, current) => {
    if (!no) throw new Error('Type the number of your Terra lock, for example 74.');
    say('Reading both chains\u2026');
    const l = await terraLock(net, no, fetchImpl), secret = await secretOf(l);
    const [all, time] = [await tronLocks(net, l, fetchImpl), await tronTime(T, fetchImpl)];
    if (!current()) return;
    if (!all.length) throw new Error('No Tron lock was found for this Terra lock. Write to the Delfos team with its number.');
    say(all.length > 1 ? 'More than one Tron lock uses this secret. Claim the one that pays your address.' : '');
    for (const x of all) {
      const card = el('section', '', 'card'), dl = el('dl');
      for (const [k, v] of [['Terra lock', '#' + no], ['Pays', units(x.terms.amount) + ' USDT'], ['To the seller', x.terms.recipient], ['Until', new Date(x.terms.timeout * 1000).toLocaleString()],
        ['Contract', T.htlc], ['Lock id', x.id], ['Secret, public on Terra', secret]]) dl.append(el('dt', k), el('dd', v));
      card.append(dl);
      const p = problem(x, time);
      if (p) card.append(el('p', p));
      else {
        const b = el('button', 'Claim with TronLink');
        b.onclick = () => pay(no, x, b);
        card.append(b);
      }
      $('#found').append(card);
    }
  };
  $('#form').addEventListener('submit', e => { e.preventDefault(); find(); });
  $('#lock').addEventListener('input', () => { if (!claiming) clear(); });
}
if (typeof document !== 'undefined' && document.querySelector('#usdt-claim')) page();
