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
// cannot reach a block after the lock's end
export async function claim(net, lockNo, x, w, say = () => {}, fetchImpl = fetch){
  const T = net.tron, secret = await secretOf(await terraLock(net, lockNo, fetchImpl));
  if (await lockIdOf(x.terms) !== x.id) throw new Error('These terms are not this lock\u2019s.');
  const state = await lockState(T, x.id, fetchImpl), time = await tronTime(T, fetchImpl), p = problem({ state, terms: x.terms }, time);
  if (p) throw new Error(p + ' Nothing was sent.');
  const param = await claimParam(x.terms, secret), cost = await tryClaim(T, w.address, param, fetchImpl);
  const most = cost * 3n / 2n, room = most + 1000000n, has = await trxBalance(T, w.address, fetchImpl);
  if (has < room) throw new Error('This Tron wallet needs about ' + trx(room) + ' TRX for the network fee and has ' + trx(has) + '. Nothing was sent.');
  const built = await buildCall(T, { owner: w.address, contract: T.htlc, sig: CLAIM, param, feeLimit: most }, fetchImpl);
  const tx = await withExpiration(built, Math.min(time + 600, Number(x.terms.timeout) - 1) * 1000);
  say('Confirm in TronLink. The network fee is up to about ' + trx(cost + 1000000n) + ' TRX.');
  const signed = await w.sign(tx);
  if (!signed || !signed.signature || signed.txID !== tx.txID) throw new Error('TronLink did not sign the claim made here. Nothing was sent.');
  const id = await broadcast(T, signed, fetchImpl);
  say('Sent. Waiting for the block\u2026', id);
  const r = await waitReceipt(T, id, { fetchImpl });
  if (!r) throw Object.assign(new Error('Sent, but not in a block yet. Look the lock up again in a minute before you retry.'), { tx: id });
  if (!r.ok) throw Object.assign(new Error('The claim failed on Tron (' + r.result + '). Look the lock up again.'), { tx: id });
  return id;
}
export const trx = v => (Number(v) / 1e6).toFixed(2).replace(/\.?0+$/, '');

/* ---------------- the page ---------------- */
function page(){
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
  let busy = false;
  const run = async fn => {
    if (busy) return;
    busy = true; $('#find').disabled = true;
    try { await fn(); } catch (e) { say(String((e && e.message) || e), e && e.tx); }
    busy = false; $('#find').disabled = false;
  };
  const find = async () => {
    const no = $('#lock').value.trim().replace(/^#/, '');
    $('#found').replaceChildren();
    if (!/^\d+$/.test(no)) throw new Error('Type the number of your Terra lock, for example 74.');
    say('Reading both chains\u2026');
    const l = await terraLock(net, no), secret = await secretOf(l);
    const [all, time] = [await tronLocks(net, l), await tronTime(T)];
    if (!all.length) throw new Error('No Tron lock was found for this Terra lock. Write to the Delfos team with its number.');
    say(all.length > 1 ? 'More than one Tron lock uses this secret. Claim the one that pays your address.' : '');
    for (const x of all) {
      const card = el('section', '', 'card'), dl = el('dl');
      for (const [k, v] of [['Pays', trx(x.terms.amount) + ' USDT'], ['To the seller', x.terms.recipient], ['Until', new Date(x.terms.timeout * 1000).toLocaleString()],
        ['Contract', T.htlc], ['Lock id', x.id], ['Secret, public on Terra', secret]]) dl.append(el('dt', k), el('dd', v));
      card.append(dl);
      const p = problem(x, time);
      if (p) card.append(el('p', p));
      else {
        const b = el('button', 'Claim with TronLink');
        b.onclick = () => run(async () => {
          b.disabled = true;
          try {
            say('Connecting to TronLink\u2026');
            const w = await TW.connectTronLink(name, t => t && say(t));
            const id = await claim(net, no, x, w, say);
            say(trx(x.terms.amount) + ' USDT was paid to ' + x.terms.recipient + '.', id);
            b.remove();
          } finally { b.disabled = false; }
        });
        card.append(b);
      }
      $('#found').append(card);
    }
  };
  $('#form').addEventListener('submit', e => { e.preventDefault(); run(find); });
}
if (typeof document !== 'undefined' && document.querySelector('#usdt-claim')) page();
