/* The Tron side of the USDT <-> LUNC swap, without the page: what a Tron lock
   is and how the seller checks one before locking any LUNC.

   HtlcTron (delfos-hub/widgets contracts/htlc-tron) stores no terms, only
   state[id], where id = keccak256(abi.encode(terms)). A take therefore
   carries its full terms. The seller works the id out here from those terms
   and reads state(id) on Tron itself: 1 (open) proves a funded lock with
   exactly these terms, since lock() pulls the USDT and forwards the TRX
   network fee in one call. The terms are then checked against the offer this
   device signed, never against the offers Worker's copy of it (as on TON,
   audit round 3, B1).

   No DOM and no wallet state here: tron-swap.js passes in what it needs, and
   tests/tronhtlc.mjs runs this file as shipped. */

/* ---------- keccak256 ----------
   The Ethereum hash (Keccak, padding 0x01, not SHA3's 0x06), 64-bit lanes
   as BigInt: a few hundred hashes a session at most. */
const MASK = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const rotl = (x, n) => n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK;
function keccakF(s){
  for (let r = 0; r < 24; r++) {
    const c = [0, 1, 2, 3, 4].map(x => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) s[y + x] ^= d;
    }
    const b = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x + 5 * y]);
    for (let y = 0; y < 25; y += 5) for (let x = 0; x < 5; x++) s[y + x] = b[y + x] ^ ((~b[y + (x + 1) % 5] & MASK) & b[y + (x + 2) % 5]);
    s[0] ^= RC[r];
  }
}
export function keccak256(bytes){
  const rate = 136;
  const msg = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate);
  msg.set(bytes);
  msg[bytes.length] ^= 0x01;
  msg[msg.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let k = 7; k >= 0; k--) lane = (lane << 8n) | BigInt(msg[off + i * 8 + k]);
      s[i] ^= lane;
    }
    keccakF(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) for (let k = 0; k < 8; k++) out[i * 8 + k] = Number((s[i] >> BigInt(8 * k)) & 0xffn);
  return out;
}

const toHex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
const fromHex = h => new Uint8Array((h.match(/../g) || []).map(x => parseInt(x, 16)));
const sha256 = async u => new Uint8Array(await crypto.subtle.digest('SHA-256', u));

/* ---------- Tron addresses ----------
   Base58check of 21 bytes: 0x41 and the 20-byte account. */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s){
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch !== '1') break; bytes.unshift(0); }
  return new Uint8Array(bytes);
}
function b58encode(u){
  let n = 0n;
  for (const b of u) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of u) { if (b !== 0) break; s = '1' + s; }
  return s;
}
// the 20-byte hex body of a base58 Tron address, or null if it is not one
export async function tronHex(a){
  if (typeof a !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return null;
  const b = b58decode(a);
  if (!b || b.length !== 25 || b[0] !== 0x41) return null;
  const sum = await sha256(await sha256(b.slice(0, 21)));
  for (let i = 0; i < 4; i++) if (sum[i] !== b[21 + i]) return null;
  return toHex(b.slice(1, 21));
}
export async function tronB58(hex20){
  const body = fromHex('41' + String(hex20).toLowerCase().replace(/^0x/, '').replace(/^41(?=[0-9a-f]{40}$)/, ''));
  if (body.length !== 21) throw new Error('not a Tron address');
  const sum = await sha256(await sha256(body));
  const all = new Uint8Array(25); all.set(body); all.set(sum.slice(0, 4), 21);
  return b58encode(all);
}
export const isTron = async a => (await tronHex(a)) !== null;

/* ---------- the lock id ----------
   keccak256(abi.encode(Terms)): a static struct encodes as its ten fields,
   one 32-byte word each, in HtlcTron.Terms order (the Worker's tron.mjs). */
export const TERMS = ['hash', 'amount', 'fee', 'network_fee', 'timeout', 'taker_ref', 'recipient', 'refund_to', 'fee_to', 'relayer'];
const word = h => h.padStart(64, '0');
const uintWord = v => { const n = BigInt(v); if (n < 0n || n >= 1n << 256n) throw new Error('uint out of range'); return word(n.toString(16)); };
const hex32 = (v, what) => { const h = String(v).toLowerCase().replace(/^0x/, ''); if (!/^[0-9a-f]{64}$/.test(h)) throw new Error(what + ' must be 32 bytes in hex'); return h; };
export async function lockIdOf(t){
  const addr = async (a, what) => {
    if (!a) return word('');
    const h = await tronHex(a);
    if (!h) throw new Error(what + ' is not a Tron address');
    return word(h);
  };
  const enc = hex32(t.hash, 'hash') + uintWord(t.amount) + uintWord(t.fee) + uintWord(t.network_fee) + uintWord(t.timeout) +
    hex32(t.taker_ref, 'taker_ref') + await addr(t.recipient, 'recipient') + await addr(t.refund_to, 'refund_to') +
    await addr(t.fee_to, 'fee_to') + await addr(t.relayer, 'relayer');
  return toHex(keccak256(fromHex(enc)));
}

/* ---------- amounts ---------- */
const ceilDiv = (a, b) => (a + b - 1n) / b;
// micro-USDT a buyer locks for `lunc` uluna at `price` micro-USDT per 1M LUNC (the Worker's usdtFor)
export const usdtFor = (lunc, price) => ceilDiv(BigInt(lunc) * BigInt(price), 1000000000000n);
// The LUNC range a deal's USDT bounds allow at a price (audit C026, agreed by
// Nans on 17 Dec and Pablo on 18 Dec 2026): both bounds inclusive, a take's
// USDT is usdtFor() (rounded up). lo is the least LUNC whose USDT reaches
// minDeal, hi the most whose USDT stays within maxDeal; the Worker admits
// exactly lo..hi. 0n for a bound not set.
export function luncBoundsFor(price, minDeal, maxDeal){
  const p = BigInt(price), U = 1000000000000n;
  const lo = minDeal && BigInt(minDeal) > 0n ? (BigInt(minDeal) - 1n) * U / p + 1n : 0n;
  const hi = maxDeal && BigInt(maxDeal) > 0n ? BigInt(maxDeal) * U / p : 0n;
  return { lo, hi };
}
// What one deal on this offer can be now, both ends included: the seller's own
// range, what is left of the offer, and the deal size the service admits
// (counter-audit E04-03: a form open to the seller's range alone had the buyer
// sign a registration the service could only refuse). null: no deal fits.
export function dealRange(o, policy){
  const b = luncBoundsFor(o.price, policy && policy.min_deal, policy && policy.max_deal);
  let lo = BigInt(o.min_lunc), hi = BigInt(o.max_lunc);
  if (o.remaining_lunc !== undefined && o.remaining_lunc !== null && BigInt(o.remaining_lunc) < hi) hi = BigInt(o.remaining_lunc);
  if (b.lo > lo) lo = b.lo;
  if (b.hi && b.hi < hi) hi = b.hi;
  return lo <= hi ? { lo, hi } : null;
}
// the Delfos fee on that much USDT: fee_bps, at least min_fee (the Worker's tronFeeFor)
export const tronFeeFor = (p, usdt) => { const f = BigInt(usdt) * BigInt(p.fee_bps) / 10000n; return f > BigInt(p.min_fee) ? f : BigInt(p.min_fee); };
// taker_ref = sha256("<taker Terra>|<offer id>|<uluna>"), as on TON
export async function takeRefOf(taker, offerId, lunc){
  return toHex(await sha256(new TextEncoder().encode(taker + '|' + offerId + '|' + String(lunc))));
}

/* ---------- reading the chain ---------- */
export const STATE = ['none', 'open', 'claimed', 'refunded'];
// state(id) of the pinned HtlcTron, read from TronGrid by this device: the
// latest block (lockState), or the latest solidified one (solidLockState,
// about a minute behind, never undone). A decision that cannot be taken back
// (the seller locking LUNC) is taken on the solidified state (#86, item 2).
export const lockState = (net, id, fetchImpl = fetch) => readState(net, id, '/wallet/triggerconstantcontract', fetchImpl);
export const solidLockState = (net, id, fetchImpl = fetch) => readState(net, id, '/walletsolidity/triggerconstantcontract', fetchImpl);
async function readState(net, id, path, fetchImpl){
  const r = await fetchImpl(net.api + path, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    body: JSON.stringify({ owner_address: net.htlc, contract_address: net.htlc, function_selector: 'state(bytes32)',
      parameter: hex32(id, 'lock id'), visible: true })
  });
  if (!r.ok) throw new Error('Tron could not be read (' + r.status + ')');
  const j = await r.json();
  const out = j && j.constant_result && j.constant_result[0];
  if (!out || !/^[0-9a-f]{64}$/i.test(out) || (j.result && j.result.result === false)) throw new Error('Tron gave no answer for this lock');
  const n = Number(BigInt('0x' + out));
  if (!(n >= 0 && n < STATE.length)) throw new Error('Tron gave an unknown lock state');
  return STATE[n];
}

/* ---------- the pinned rules ----------
   The offers Worker publishes /tron/policy; every number that decides where
   money goes is pinned in gram-net.js (net.tron) and a Worker that disagrees
   is refused, never followed (as pinPolicy on TON, audit round 3, B3). The
   Terra-side numbers are the TON side's own pinned ones: one Terra HTLC. */
export function pinTronPolicy(pin, terra, w){
  if (!w || w.chain !== 'tron') throw new Error('the offers service did not send the Tron swap rules');
  const same = [['tron_htlc', 'htlc'], ['usdt', 'usdt'], ['fee_to', 'fee_to'], ['relayer', 'relayer']];
  for (const [k, pk] of same) if (String(w[k]) !== String(pin[pk])) throw new Error('the offers service names another ' + k.replace('_', ' ') + ' than this wallet trusts');
  if (Number(w.fee_bps) !== Number(pin.fee_bps) || String(w.min_fee) !== String(pin.min_fee)) throw new Error('the offers service asks another Delfos fee than this wallet trusts');
  if (String(w.terra_htlc) !== String(terra.htlc)) throw new Error('the offers service names another Terra contract than this wallet trusts');
  for (const k of ['t_terra_sec', 'terra_gap_sec', 'min_terra_left_sec', 'report_slack_sec', 'answer_window_sec']) {
    if (Number(w[k]) !== Number(terra.policy[k])) throw new Error('the offers service has another ' + k + ' than this wallet trusts');
  }
  return {
    network: w.network, htlc: pin.htlc, usdt: pin.usdt, fee_to: pin.fee_to, relayer: pin.relayer,
    fee_bps: Number(pin.fee_bps), min_fee: String(pin.min_fee),
    min_deal: w.min_deal == null ? null : String(w.min_deal), max_deal: w.max_deal == null ? null : String(w.max_deal),
    min_tron_left_sec: Number(w.min_tron_left_sec),
    // a registered buy's life on the Worker (widgets: 1800 s at least, #101 review); null from an older Worker
    intent_ttl_sec: Number(w.intent_ttl_sec) || null,
    t_terra_sec: terra.policy.t_terra_sec, terra_gap_sec: terra.policy.terra_gap_sec,
    min_terra_left_sec: terra.policy.min_terra_left_sec, report_slack_sec: terra.policy.report_slack_sec,
    answer_window_sec: terra.policy.answer_window_sec
  };
}

/* ---------- the seller's check of a take ----------
   env: { policy (pinTronPolicy), offer (as signed on this device, or null),
          me (Terra address), mine (this device's Terra locks by Tron lock id),
          net (net.tron), now(), state(id) -> 'open' | ..., clockProblem() }
   Returns { problems, timeout, usdt } - timeout is the Terra lock's, at this
   moment; the caller sets it again after the PIN. */
export const MARGIN = 600;              // the Terra lock ends this much before the gap (as on TON)
export function terraTimeoutFor(p, tronTimeout, now){
  return Math.min(now + p.t_terra_sec, Number(tronTimeout) - p.terra_gap_sec - MARGIN);
}
// the least a new Terra lock may have left: the Worker takes the report while
// the lock has min_terra_left - report_slack left (gram.js answerFloor)
export function answerFloorFor(p, now){
  const s = Number(p.report_slack_sec) || 0;
  return now + p.min_terra_left_sec - s + Math.max(60, Math.floor(s / 3));
}
export async function checkTronTake(env, t){
  const p = env.policy, o = env.offer, now = env.now();
  const problems = [];
  const terms = t.terms || {};
  // the offer as signed, held as it was when its intent was registered
  // (held_since), believed only within an intent's life before the take
  const h = Number(t.held_since), c = Number(t.created);
  const life = Number(env.intentTtl || 1200) + 60;
  const at = h > 0 && c > 0 && h <= c && h >= c - life ? h : now;
  if (!o || o.type !== 'htlc-offer-tron' || o.maker !== env.me || o.network !== p.network)
    problems.push('this offer was not signed on this device; answer it from the device that published it');
  else if (BigInt(t.lunc) < BigInt(o.min_lunc) || BigInt(t.lunc) > BigInt(o.max_lunc)) problems.push('the take is outside the amounts you offered');
  else if (Number(o.expires) <= at) problems.push('your offer has ended');
  else if (Object.entries(env.mine || {}).filter(([k, x]) => k !== t.lock_id && x.id && x.offer_id === t.offer_id)
      .reduce((s, [, x]) => s + BigInt(x.lunc || 0), 0n) + BigInt(t.lunc) > BigInt(o.total_lunc))
    problems.push('this take would sell more than your offer’s total');
  let usdt = 0n;
  if (!problems.length) {
    usdt = usdtFor(t.lunc, o.price);
    let id = '';
    try { id = await lockIdOf(terms); } catch (e) { problems.push('the Tron lock’s terms are malformed (' + e.message + ')'); }
    if (id && id !== String(t.lock_id).toLowerCase()) problems.push('the take’s terms are not the ones of this Tron lock');
    if (String(terms.hash).toLowerCase() !== String(t.hash).toLowerCase()) problems.push('the Tron lock is under another hash');
    if (terms.recipient !== o.maker_tron) problems.push('the Tron lock does not pay your Tron address');
    if (terms.taker_ref !== await takeRefOf(t.taker_terra, t.offer_id, t.lunc)) problems.push('the Tron lock is committed to another take');
    if (BigInt(terms.amount || 0) < usdt) problems.push('the Tron lock holds too little USDT');
    if (terms.fee_to !== p.fee_to) problems.push('the Tron lock pays its fee to another address than the Delfos treasury');
    if (terms.relayer !== p.relayer) problems.push('the Tron lock names another relayer');
  }
  if (!problems.length) {
    let st;
    try { st = await env.state(t.lock_id); } catch (e) { problems.push(String(e.message || e)); }
    if (st && st !== 'open') problems.push(st === 'none' ? 'the buyer’s USDT lock is not on Tron (yet)'
      : st === 'unconfirmed' ? 'the buyer’s USDT lock is on Tron but not confirmed yet: try again in a minute' : 'the Tron lock is ' + st);
  }
  const timeout = terraTimeoutFor(p, terms.timeout || 0, now);
  if (!problems.length) { const clk = await env.clockProblem(); if (clk) problems.push(clk); }
  if (!problems.length && timeout < answerFloorFor(p, now)) problems.push('the Tron lock ends too soon to answer safely');
  return { problems: problems, timeout: timeout, usdt: usdt };
}
