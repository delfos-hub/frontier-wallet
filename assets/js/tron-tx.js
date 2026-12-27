/* Tron transactions for the buyer of the USDT <-> LUNC swap, without TronWeb.

   The buyer's Tron wallet (TronLink, or any wallet over WalletConnect:
   tron-wallet.js) only signs. The calls are built here through TronGrid's
   own HTTP API (/wallet/triggersmartcontract), the signed transaction is
   broadcast from here, and its receipt is read back until it succeeded or
   failed. Every argument is ABI-encoded here, from the terms this device
   made: the wallet is never trusted to build the call.

   No DOM, no wallet state: tests/tronbuy.mjs runs this file as shipped,
   with fetch replaced. */
import { tronHex, lockIdOf, usdtFor, tronFeeFor, takeRefOf } from './tron-htlc.js';

const word = h => String(h).padStart(64, '0');
const uintWord = v => { const n = BigInt(v); if (n < 0n || n >= 1n << 256n) throw new Error('uint out of range'); return word(n.toString(16)); };
const hex32 = (v, what) => { const h = String(v).toLowerCase().replace(/^0x/, ''); if (!/^[0-9a-f]{64}$/.test(h)) throw new Error(what + ' must be 32 bytes in hex'); return h; };
async function addrWord(a, what){
  const h = await tronHex(a);
  if (!h) throw new Error(what + ' is not a Tron address');
  return word(h);
}

/* ---------- the calls ----------
   lock(Terms) and refund(Terms) take the static Terms struct inline, ten
   words in HtlcTron.Terms order: the same bytes as the lock id's preimage. */
export const SIG = {
  lock: 'lock((bytes32,uint256,uint256,uint256,uint64,bytes32,address,address,address,address))',
  refund: 'refund((bytes32,uint256,uint256,uint256,uint64,bytes32,address,address,address,address))',
  approve: 'approve(address,uint256)',
  allowance: 'allowance(address,address)',
  balanceOf: 'balanceOf(address)'
};
export async function encodeTerms(t){
  return hex32(t.hash, 'hash') + uintWord(t.amount) + uintWord(t.fee) + uintWord(t.network_fee) + uintWord(t.timeout) +
    hex32(t.taker_ref, 'taker_ref') + await addrWord(t.recipient, 'recipient') + await addrWord(t.refund_to, 'refund_to') +
    await addrWord(t.fee_to, 'fee_to') + await addrWord(t.relayer, 'relayer');
}
export async function encodeApprove(spender, amount){ return (await addrWord(spender, 'spender')) + uintWord(amount); }

/* ---------- an approve the wallet changed ----------
   TronLink lets the person set the spending cap, and builds the approve
   again: another transaction than the one made here. It is accepted only
   if it is still an approve of the pinned USDT, from the paying address,
   to the pinned swap contract; the cap it carries is returned, and the
   caller reads the allowance on Tron before locking anything. */
export const APPROVE_SELECTOR = '095ea7b3';
export async function approveOf(tx){
  const c = tx && tx.raw_data && tx.raw_data.contract && tx.raw_data.contract[0];
  const v = c && c.type === 'TriggerSmartContract' && c.parameter && c.parameter.value;
  if (!v || !tx.raw_data || tx.raw_data.contract.length !== 1) return null;
  const hexOf = async a => (/^41[0-9a-f]{40}$/i.test(a || '') ? String(a).slice(2).toLowerCase() : await tronHex(a));
  const data = String(v.data || '').toLowerCase();
  if (data.length !== 8 + 128 || data.slice(0, 8) !== APPROVE_SELECTOR || Number(v.call_value || 0) !== 0) return null;
  return { owner: await hexOf(v.owner_address), token: await hexOf(v.contract_address),
    spender: data.slice(8 + 24, 8 + 64), cap: BigInt('0x' + data.slice(8 + 64)) };
}

/* ---------- the buyer's terms ----------
   The Tron lock must outlast everything after it: the seller's answer
   window, a full Terra lock, the gap the seller needs to claim the USDT
   after the buyer's claim shows the secret on Terra, and some slack. Never
   less than the Worker's min_tron_left plus room to announce. All of it
   counted from the moment the lock lands, not from Pay: the terms are fixed
   before the two signatures (approve, lock), each with its own signing
   window, and the broadcast (#101 review). */
export const SLACK = 1200;
export const BROADCAST_SEC = 120;
export const SIGN_BUDGET_SEC = 2 * (10 * 60) + BROADCAST_SEC;  // two SIGN_WINDOW_MS, and the broadcast
export const ANNOUNCE_ROOM_SEC = 600;
export function tronTimeoutFor(p, now){
  const need = p.answer_window_sec + p.t_terra_sec + p.terra_gap_sec + SLACK;
  return now + SIGN_BUDGET_SEC + Math.max(need, p.min_tron_left_sec + ANNOUNCE_ROOM_SEC);
}
// the lock may still be signed only if, once it lands, the Worker will take
// the announcement: min_tron_left, one signing window and the broadcast left
// the buy's registration (intent) must still be open when the lock lands: the
// Worker then reads that lock in a run, even past the intent's time, and makes
// the take and tells the seller if the buyer has closed the page (#101 review)
// ends: when it ends by the service's own answer; the time since it was asked
// here, only for a record from before that was kept (counter-audit E05-01)
export function intentCoversLock(ttl, at, now, ends){
  const end = Number(ends) > 0 ? Number(ends) : ttl && at ? at + Number(ttl) : 0;
  return !end || end - now >= SIGN_WINDOW_MS / 1000 + BROADCAST_SEC;
}
export function lockTimeLeftOk(p, timeout, now){
  return Number(timeout) - now >= p.min_tron_left_sec + SIGN_WINDOW_MS / 1000 + BROADCAST_SEC;
}
export async function buyerTerms({ policy, offer, me, lunc, refundTo, networkFee, hash, now }){
  const amount = usdtFor(lunc, offer.price);
  const fee = tronFeeFor(policy, amount);
  const t = {
    hash: hash, amount: String(amount), fee: String(fee), network_fee: String(networkFee),
    timeout: tronTimeoutFor(policy, now), taker_ref: await takeRefOf(me, offer.id, lunc),
    recipient: offer.maker_tron, refund_to: refundTo, fee_to: policy.fee_to, relayer: policy.relayer
  };
  return { terms: t, id: await lockIdOf(t), amount: amount, fee: fee };
}

/* ---------- the seller's Terra lock, before the secret leaves ----------
   The same rules as the GRAM side (gram.js sellerLockOk): open, my hash,
   paying me, LUNC, enough after the burn tax, time left to claim, and ending
   early enough that the seller can still claim the USDT once my claim makes
   the secret public. reads: the lock as each node returned it. */
// Audit C011/C027: the relayer takes a first claim only while the Terra lock
// has more than its margin left (core.mjs: timeout <= now + margin refused),
// so the wallet hands the secret over only with more than the margin plus
// what the request needs to get there and be checked (HANDOFF_ALLOWANCE): an
// offered handoff is never refused for time, and equality is refused on both
// sides. Below it the buyer claims the LUNC themselves (selfClaimProblems).
export const HANDOFF_ALLOWANCE = 60;
export const handoffLeft = (timeout, now, claimMargin, allowance = HANDOFF_ALLOWANCE) => Number(timeout) - now > claimMargin + allowance;
export function sellerLockProblems({ reads, b, me, taxBps, terraGap, claimMargin, now }){
  if (!reads.length || reads.some(r => !r)) return ['the seller’s lock could not be read' + (reads.length > 1 ? ' from both nodes' : '') + ' right now'];
  if (reads.length > 1 && JSON.stringify(reads[0]) !== JSON.stringify(reads[1])) return ['two nodes disagree about the seller’s lock'];
  const l = reads[0], p = [];
  const keep = 10000n - BigInt(taxBps);
  if (l.status !== 'open') p.push('the seller’s lock is ' + l.status);
  if (String(l.hash).toLowerCase() !== String(b.hash).toLowerCase()) p.push('another hash');
  if (l.recipient !== me) p.push('it does not pay you');
  if (JSON.stringify(l.asset) !== JSON.stringify({ native: { denom: 'uluna' } })) p.push('it is not LUNC');
  if (BigInt(l.amount || 0) * keep / 10000n < BigInt(b.lunc)) p.push('too little LUNC after the burn tax');
  // time for the buyer's own claim is enough: whether the relayer still has
  // time for it is decided apart (handToRelayer). A lock first seen with less
  // than the relayer needs used to leave the buyer without the button (E05-06)
  if (!selfClaimLeft(l.timeout, now, claimMargin)) p.push('it ends too soon to claim safely');
  if (Number(l.timeout) + terraGap > Number(b.terms.timeout)) p.push('it ends too late for the seller to be paid');
  return p;
}

/* ---------- the relayer's answer and the buyer's own claim (audit C022, C024) ---------- */
// what the relayer's answer to POST /tron/claim says, read from its body:
//   held      - it keeps the secret back (too close to a timeout): it will not claim
//   retrying  - accepted, the first try did not go through (202, pending)
//   accepted  - accepted and sent on
//   unknown   - no usable answer (an older relayer, an empty or odd body)
// HTTP errors are 'unavailable', worded by the caller. Paid is never read
// from here: only Terra saying the lock was claimed moves the buy on.
export function relayState(status, body){
  if (!(status >= 200 && status < 300)) return 'unavailable';
  if (!body || typeof body !== 'object' || body.chain !== 'tron') return 'unknown';
  if (body.withheld === true) return 'held';
  if (status === 202 || body.pending === true) return 'retrying';
  return 'accepted';
}
// whether the buyer may claim the LUNC themselves, from a fresh read of the
// seller's lock: the same test for the button and, after the review, right
// before signing. The relayer gets SELF_CLAIM_AFTER s first, unless it said
// it holds back.
export const SELF_CLAIM_AFTER = 180;
// time left for the buyer's own claim: more than half the margin. The button
// and the messages use this one test (DEC13).
export const selfClaimLeft = (timeout, now, claimMargin) => Number(timeout) - now > claimMargin / 2;
export function selfClaimProblems({ l, b, me, now, claimMargin, canSign }){
  const p = [];
  if (!canSign) p.push('this wallet is watch-only here');
  if (!l) { p.push('the seller’s lock could not be read right now'); return p; }
  if (l.status !== 'open') p.push('the seller’s lock is ' + (l.status || 'not open'));
  if (String(l.hash || '').toLowerCase() !== String(b.hash || '').toLowerCase()) p.push('the lock has another hash');
  if (l.recipient !== me) p.push('the lock does not pay this account');
  // 'late': the wallet did not hand the secret over, too close to the end (C027).
  // With the margin or less left the buyer may claim at once too (C027-02):
  // after the last handoff the relayer takes (margin + allowance + 1 s left),
  // the direct claim stays usable from the margin down to half of it, at least
  // 150 s on testnet and 30 min on mainnet, whatever happened to the relayer.
  // A claim by both is harmless: the lock pays once.
  const waiting = !(now - (b.since || now) > SELF_CLAIM_AFTER) && Number(l.timeout) - now > claimMargin;
  if (b.relay !== 'held' && b.relay !== 'late' && waiting) p.push('the relayer is still claiming');
  if (!selfClaimLeft(l.timeout, now, claimMargin)) p.push('too close to the end of the seller’s lock to claim safely');
  return p;
}

/* ---------- TronGrid ---------- */
const hexMsg = m => { try { return /^[0-9a-f]+$/i.test(m || '') ? decodeURIComponent(m.replace(/(..)/g, '%$1')) : (m || ''); } catch (e) { return m || ''; } };
async function post(net, path, body, fetchImpl){
  const r = await fetchImpl(net.api + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined });
  if (!r.ok) { const e = new Error('Tron could not be reached (' + r.status + ')'); e.status = r.status; throw e; }
  return r.json();
}
// an unsigned call of `contract` from `owner`, built by the node
// Built in hex form (visible: false), as TronWeb builds: the TronLink app
// over WalletConnect refuses a base58 one ("Invalid method parameter(s)").
// The bytes signed (raw_data_hex, txID) are the same either way.
export async function buildCall(net, { owner, contract, sig, param, callValue = 0, feeLimit }, fetchImpl = fetch){
  const [o, c] = await Promise.all([tronHex(owner), tronHex(contract)]);
  if (!o) throw new Error('the Tron wallet address is not a Tron address');
  if (!c) throw new Error('the contract address is not a Tron address');
  const j = await post(net, '/wallet/triggersmartcontract', { owner_address: '41' + o, contract_address: '41' + c, function_selector: sig,
    parameter: param, fee_limit: Number(feeLimit), call_value: Number(callValue), visible: false }, fetchImpl);
  if (!j || !j.result || j.result.result !== true || !j.transaction || !j.transaction.txID) {
    throw new Error('Tron refused to build the call: ' + (hexMsg(j && j.result && j.result.message) || 'no transaction'));
  }
  return j.transaction;
}
/* ---------- the signing window ----------
   A node builds a transaction that expires 60 s after its block reference:
   too short for a phone wallet over WalletConnect, where reading and
   confirming two screens can take a few minutes (the node then answers
   TRANSACTION_EXPIRATION_ERROR). The expiration (raw_data field 8, a varint)
   is moved forward in raw_data_hex and the txID recomputed (sha256 of
   raw_data_hex), as TronWeb's extendExpiration does; nothing else changes.
   A node takes an expiration up to 24 h ahead. */
export const SIGN_WINDOW_MS = 10 * 60 * 1000;
const fromHex = h => Uint8Array.from((String(h).match(/../g) || []).map(x => parseInt(x, 16)));
const toHex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
function varintAt(b, i){
  let v = 0n, shift = 0n;
  for (;;) {
    if (i >= b.length) throw new Error('raw_data: truncated');
    const x = b[i++];
    v |= BigInt(x & 0x7f) << shift;
    if (!(x & 0x80)) return [v, i];
    shift += 7n;
    if (shift > 63n) throw new Error('raw_data: varint too long');
  }
}
function varint(v){
  const out = [];
  v = BigInt(v);
  do { let x = Number(v & 0x7fn); v >>= 7n; if (v) x |= 0x80; out.push(x); } while (v);
  return out;
}
export async function withExpiration(tx, atMs){
  const b = fromHex(tx.raw_data_hex);
  let i = 0, at = -1, end = -1;
  while (i < b.length) {
    const [tag, j] = varintAt(b, i);
    const field = Number(tag >> 3n), wt = Number(tag & 7n);
    if (wt === 0) { const [, k] = varintAt(b, j); if (field === 8) { at = j; end = k; } i = k; }
    else if (wt === 2) { const [len, k] = varintAt(b, j); i = k + Number(len); }
    else if (wt === 1) i = j + 8;
    else if (wt === 5) i = j + 4;
    else throw new Error('raw_data: unexpected wire type ' + wt);
  }
  if (i !== b.length || at < 0) throw new Error('raw_data: no expiration to move');
  const nb = Uint8Array.from([...b.slice(0, at), ...varint(atMs), ...b.slice(end)]);
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', nb));
  return Object.assign({}, tx, { raw_data: Object.assign({}, tx.raw_data, { expiration: Number(atMs) }), raw_data_hex: toHex(nb), txID: toHex(id) });
}

// a read-only call; the 32-byte words it returned, as hex
export async function constant(net, { owner, contract, sig, param }, fetchImpl = fetch){
  const j = await post(net, '/wallet/triggerconstantcontract', { owner_address: owner || contract, contract_address: contract,
    function_selector: sig, parameter: param, visible: true }, fetchImpl);
  const out = j && j.constant_result && j.constant_result[0];
  if (!out || (j.result && j.result.result === false)) throw new Error('Tron gave no answer (' + hexMsg(j && j.result && j.result.message) + ')');
  return out;
}
export async function usdtBalance(net, a, fetchImpl = fetch){
  return BigInt('0x' + ((await constant(net, { owner: a, contract: net.usdt, sig: SIG.balanceOf, param: await addrWord(a, 'address') }, fetchImpl)).slice(0, 64) || '0'));
}
export async function usdtAllowance(net, owner, spender, fetchImpl = fetch){
  const param = (await addrWord(owner, 'owner')) + (await addrWord(spender, 'spender'));
  return BigInt('0x' + ((await constant(net, { owner: owner, contract: net.usdt, sig: SIG.allowance, param: param }, fetchImpl)).slice(0, 64) || '0'));
}
export async function trxBalance(net, a, fetchImpl = fetch){
  const j = await post(net, '/wallet/getaccount', { address: a, visible: true }, fetchImpl);
  return BigInt((j && j.balance) || 0);
}
// the signed transaction, sent; its id
export async function broadcast(net, signed, fetchImpl = fetch){
  const j = await post(net, '/wallet/broadcasttransaction', signed, fetchImpl);
  if (!j || j.result !== true) {
    // sent twice (a retry after a lost answer): already on its way
    if (j && /DUP_TRANSACTION/.test(j.code || '')) return signed.txID;
    // a node's answer that it will not take it: definitive, nothing moved
    // (a network error, thrown by post, is not: the outcome is unknown)
    throw Object.assign(new Error('Tron refused the transaction: ' + ((j && j.code) || '') + ' ' + hexMsg(j && j.message)), { refused: true });
  }
  return j.txid || signed.txID;
}
// the receipt once the transaction is in a block: { ok, info }. null if not
// in a block yet. A transaction that never lands is not distinguished here:
// the caller reads the chain's state for what matters (the lock).
export async function receipt(net, txid, fetchImpl = fetch){
  const j = await post(net, '/wallet/gettransactioninfobyid', { value: txid }, fetchImpl);
  if (!j || !j.id) return null;
  const res = j.receipt && j.receipt.result;
  return { ok: !j.result && (!res || res === 'SUCCESS'), result: res || j.result || '', info: j };
}
/* ---------- a refund sent earlier, read back from the chain ----------
   Never from the offers service. state: the Tron lock's state; receipt: the
   refund's receipt or null; expiration: the refund transaction's expiration
   (ms, from its raw_data), after which it can no longer reach a block.
     refunded  the USDT is back
     claimed   the lock was claimed: no refund, the swap went through
     retry     the refund failed or can never land: the lock is still open,
               a new refund is safe
     wait      not known yet */
export const LANDING_GRACE_MS = 60000;
export function refundOutcome({ state, receipt, expiration, now }){
  if (state === 'refunded') return { next: 'refunded' };
  if (state === 'claimed') return { next: 'claimed' };
  if (state !== 'open') return { next: 'wait' };
  if (receipt && !receipt.ok) return { next: 'retry', why: 'it failed on Tron (' + (receipt.result || 'failed') + ')' };
  if (receipt) return { next: 'wait' };                 // in a block and fine: the state read is behind
  if (expiration && now * 1000 > Number(expiration) + LANDING_GRACE_MS) return { next: 'retry', why: 'it never reached a block and has expired' };
  return { next: 'wait' };
}

export async function waitReceipt(net, txid, { tries = 30, pause = 3000, sleep = ms => new Promise(r => setTimeout(r, ms)), fetchImpl = fetch } = {}){
  for (let i = 0; i < tries; i++) {
    let r = null;
    try { r = await receipt(net, txid, fetchImpl); } catch (e) {}
    if (r) return r;
    await sleep(pause);
  }
  return null;
}

/* ---------- what a buy costs, before anything is signed (#86, Nans) ----------
   The relayer's network fee (the quote for this offer), the buyer's own approve
   and lock (the energy the quote gives for them, which counts what USDT on Tron
   costs at the moment; without it, the energy measured on Nile, 10 Dec 2026),
   at the quote's energy price, plus bandwidth, and, when the TRX price is known, all of it in USD with the
   Delfos fee and as a share of the deal. Amounts in sun / micro-USDT. */
export const LOCK_ENERGY = 87000n, APPROVE_ENERGY = 23000n, BANDWIDTH_SUN = 1000000n;
// trxSun is what the buy is expected to cost; holdSun is what the wallet must
// hold to start it: 20% more for the buyer's own calls, whose energy is only
// known once they run (DEC05). The 20% is not a fee: what is not used stays.
export const HOLD_BPS = 2000n;
export function buyCost({ usdt, fee, networkFee, energyPrice, trxUsd, approve = true, lockEnergy, approveEnergy }){
  const units = (v, def) => { try { const n = BigInt(v); return n > 0n ? n : def; } catch (e) { return def; } };
  const own = (units(lockEnergy, LOCK_ENERGY) + (approve ? units(approveEnergy, APPROVE_ENERGY) : 0n)) * BigInt(energyPrice || 0) + BANDWIDTH_SUN;
  const trx = BigInt(networkFee) + own;
  const hold = trx + (own * HOLD_BPS + 9999n) / 10000n;
  const px = Number(trxUsd);
  if (!(px > 0)) return { ownSun: own, trxSun: trx, holdSun: hold, approve: !!approve, trxUsd: null, feesUsd: null, pct: null };
  const trxUsdMicro = BigInt(Math.round(Number(trx) * px));
  const feesUsd = BigInt(fee) + trxUsdMicro;
  // the share, rounded once to a hundredth of a percent (half up), as shown
  return { ownSun: own, trxSun: trx, holdSun: hold, approve: !!approve, trxUsd: trxUsdMicro, feesUsd: feesUsd,
    pct: BigInt(usdt) > 0n ? Number((feesUsd * 20000n / BigInt(usdt) + 1n) / 2n) / 100 : null };
}
// micro-USD as shown to the buyer: rounded once to cents, half up ("$7.06") (#102, Pablo)
export function usdTxt(micro){
  const c = (BigInt(micro) + 5000n) / 10000n;
  return '$' + (c / 100n).toLocaleString('en-US') + '.' + String(c % 100n).padStart(2, '0');
}
// the share as shown: two decimals of the already rounded pct ("7.06%")
export const pctTxt = pct => pct.toFixed(2) + '%';
