/* P2P market: the widget in a frame, and the wallet side of its bridge.

   The widget (delfos-hub/widgets, frontierBridge.ts) never holds a key. It
   asks this page for the address and for each contract call, over
   postMessage. This file is the half that holds the keys, so it carries the
   rules from the widget's EMBEDDING.md, all four of them:

   1. Origin. Only messages from WIDGET_ORIGIN and from our own iframe are
      read, and replies go to that exact origin, never '*'.
   2. Consent. Nothing is signed without the PIN typed for that one request.
      The seed already unlocked in memory is used to estimate the fee only;
      the signature uses a copy decrypted from the PIN just typed.
   3. Plain words. The confirmation is built here, from the contract, msg and
      funds that will actually be signed - never from text the widget sends.
   4. One contract. Calls go to P2P_CONTRACT, or are a CW20 send to it from a
      token the contract itself lists. Both addresses come from this file and
      from the chain, never from the widget.

   Wire protocol (frontierBridge.ts):
     in   { channel, type:'get-address', id }
     out  { channel, type:'address', id, address } | { ..., type:'error', id, message }
     in   { channel, type:'execute', id, contract, msg, funds }
     out  { channel, type:'execute-result', id, txHash } | { ..., type:'error', id, message }
     in   { channel, type:'execute-batch', id, msgs:[{ contract, msg, funds }, ...] }
     out  same replies as execute; all messages in one transaction (widgets#7)

   Newer widgets (EMBEDDING.md, frontierBridge.ts) add chainId to every
   request and expectedAddress to execute and execute-batch: the network the
   widget was built for and the account it showed. When given, both must be
   this wallet's, or the request is refused before anything is shown, and the
   account is checked again just before signing. The address reply carries
   chainId, and these refusals carry status:'rejected' (nothing was sent).
   Older widgets send neither field and are served as before.
*/
import { KNOWN_IBC, amt, fmt, smart } from './chain.js';
import { PIN_LEN, digitsOnly, dots, focusPin } from './onboarding.js';
import { $, buzz, go, libs, report } from './shell.js';
import { S } from './state.js';
import { decryptSeed } from './storage.js';
import { currentLang, formatRaw } from './amount.js';
import { dryRunSwap, sendSwap } from './tx.js';

/* ---------------- configuration ----------------
   Both values are ours. The widget cannot change either of them. */

// Where the widget is served. Its own origin, never a path under ours: a
// frame on our origin could read the wallet's storage directly and would not
// need a bridge at all. For now the mainnet build on the preview Worker
// (widgets 0fb4a5f); it moves to its own Delfos domain later.
const WIDGET_ORIGIN = 'https://p2p.delfos-hub.net';

// The otc-p2p contract on columbus-5: code 11745, no wasm admin, admin = the
// Admin multisig terra1l74mn5dh8lsun003ukzzm60crgdgav9fff6kx7, treasury and
// fees = the Treasury multisig terra1freuz0wwhjjxjns0mj2aw3s8va0vwmefhc3zce
// (widgets#49, config read back from the chain 2026-10-28). Every execute the
// widget asks for must go to this address (rule 4 above).
const P2P_CONTRACT = 'terra1k65g4hy99sy6h7f2khrt5rz97ydlemtn4459gj9qhrt79tp83hcsdsq5uj';

const CHANNEL = 'delfos-p2p-wallet';

// The only network this wallet signs on (tx.js signs columbus-5).
const CHAIN_ID = 'columbus-5';

// The widget gives up on an execute after 120 s. Approval has to fit inside
// that together with the broadcast and the wait for a block, or a trade the
// user approved late would land after the widget already reported a failure -
// and a retry from there is a second fill. 45 s to approve, up to 60 s for
// the block, the rest is margin.
const APPROVE_MS = 45000;
const MAX_PIN_TRIES = 5;

const addrOf = () => S.ADDR || (S.SAVED && S.SAVED.addr) || '';

/* ---------------- the frame ---------------- */
let FRAME = null;

function openMarket(){
  go('p2p');
  if (FRAME) return;
  const box = $('#p2p-frame');
  if (!box) return;
  const src = WIDGET_ORIGIN + '/embed.html?palette=frontier&typography=frontier' +
    '&walletBridgeOrigin=' + encodeURIComponent(location.origin);
  const f = document.createElement('iframe');
  f.src = src;
  f.title = 'P2P market';
  // No allow-top-navigation: the widget cannot take the wallet page away.
  f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.setAttribute('allow', 'clipboard-write');
  box.innerHTML = '';
  box.appendChild(f);
  FRAME = f;
}

const act = $('#act-p2p');
if (act) act.addEventListener('click', openMarket);

/* ---------------- replies ---------------- */
function reply(msg){
  if (!FRAME || !FRAME.contentWindow) return;
  FRAME.contentWindow.postMessage(Object.assign({ channel: CHANNEL }, msg), WIDGET_ORIGIN);
}
const refuse = (id, message, status) => reply(Object.assign({ type: 'error', id: id, message: String(message) }, status ? { status: status } : {}));

// A request made for another network or another account than this wallet's
// (the widget was built for a test network, or still shows an address from
// before the wallet changed). Fields an older widget does not send are not
// checked. Returns the refusal, or null.
function contextRefusal(d, address){
  if (d.chainId !== undefined && d.chainId !== CHAIN_ID)
    return 'wrong network: this wallet signs on ' + CHAIN_ID + ', the widget asked for ' + String(d.chainId).slice(0, 40);
  if (d.type !== 'get-address' && d.expectedAddress !== undefined && (typeof d.expectedAddress !== 'string' || d.expectedAddress !== address))
    return 'wrong account: the widget expects ' + short(String(d.expectedAddress).slice(0, 70)) + ', this wallet is ' + short(address || 'locked');
  return null;
}

/* ---------------- reading the chain ----------------
   Token names and the whitelist come from the chain, not from the widget. */
const META = {};
const NATIVE_SYM = { uluna: 'LUNC', uusd: 'USTC' };

function assetKind(a){
  if (!a || typeof a !== 'object') return null;
  if (a.native && typeof a.native.denom === 'string' && a.native.denom) return { native: a.native.denom };
  if (a.cw20 && typeof a.cw20.address === 'string' && /^terra1[0-9a-z]{38,58}$/.test(a.cw20.address)) return { cw20: a.cw20.address };
  return null;
}

const short = s => s.length > 16 ? s.slice(0, 10) + '...' + s.slice(-5) : s;

async function metaOf(a){
  const k = assetKind(a);
  if (!k) throw new Error('unknown asset');
  if (k.native) {
    const d = k.native;
    // Full denoms only (KNOWN_IBC in chain.js): USDC.n, USDC.inj.
    // The burn tax falls on LUNC and USTC bank transfers only. IBC denoms are
    // native too but untaxed (USDC checked on mainnet), so "native" alone
    // does not decide whether a payout loses the tax on the way out.
    const taxed = d === 'uluna' || d === 'uusd';
    if (KNOWN_IBC[d]) return { sym: KNOWN_IBC[d].sym, dec: KNOWN_IBC[d].dec, native: true, taxed: false };
    return { sym: NATIVE_SYM[d] || (d.indexOf('ibc/') === 0 ? 'IBC ' + d.slice(4, 10) : d), dec: 6, native: true, taxed: taxed };
  }
  if (META[k.cw20]) return META[k.cw20];
  const r = await smart(k.cw20, { token_info: {} }, 2);
  const t = r && r.data;
  if (!t || typeof t.decimals !== 'number') throw new Error('not a CW20 token: ' + k.cw20);
  // The address goes next to the symbol: any token may call itself USDC.
  const m = { sym: String(t.symbol || '?').slice(0, 12) + ' (' + short(k.cw20) + ')', dec: t.decimals, native: false, taxed: false };
  META[k.cw20] = m;
  return m;
}

let WL = null, WL_AT = 0;
async function whitelistedCw20(){
  if (WL && Date.now() - WL_AT < 5 * 60000) return WL;
  const r = await smart(P2P_CONTRACT, { assets: {} }, 2);
  const list = (r && r.data && r.data.assets) || [];
  WL = new Set(list.map(x => x.asset && x.asset.cw20 && x.asset.cw20.address).filter(Boolean));
  WL_AT = Date.now();
  return WL;
}

async function orderOf(id){
  const r = await smart(P2P_CONTRACT, { order: { order_id: id } }, 2);
  if (!r || !r.data) throw new Error('order ' + id + ' not found');
  return r.data;
}

const isUint = v => typeof v === 'string' && /^\d{1,39}$/.test(v);
const isId = v => Number.isSafeInteger(v) && v >= 0;
const onlyKey = o => (o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === 1) ? Object.keys(o)[0] : null;
// every digit of the base units, in the language's notation (audit C009):
// a minimum shown rounded (2,460.04 for 2,460.0375 LUNC, 5 for 4.995) is not
// the minimum signed
const show = (raw, m) => formatRaw(raw, m.dec, currentLang()) + ' ' + m.sym;
// what the contract sends back of a payment: everything past what the fill
// uses (audit C010: 49.999999 and 50 against a 50 cap give back nothing,
// 50.000001 gives back 0.000001, and the line says so)
const backLine = (used, sent, m) => used < sent
  ? ' (' + show((sent - used).toString(), m) + ' of the ' + show(sent.toString(), m) + ' sent comes back)' : '';

function coinsOk(funds){
  return Array.isArray(funds) && funds.length <= 1 && funds.every(c =>
    c && typeof c.denom === 'string' && c.denom && isUint(c.amount) && c.amount !== '0');
}

/* ---------------- rule 4, and rule 3 from what passed it ----------------
   Returns { steps, lines } or throws with the reason the call is refused.
   `steps` is exactly what gets signed; `lines` describe exactly that. */
// Rule 4 alone: is this one message allowed at all, and what does it spend.
// Shared by a single execute and by every message of a batch.
async function gate(req){
  if (!P2P_CONTRACT) throw new Error('P2P contract is not deployed yet');
  const contract = req.contract, msg = req.msg, funds = req.funds || [];
  if (typeof contract !== 'string' || !msg || typeof msg !== 'object') throw new Error('malformed request');
  if (!coinsOk(funds)) throw new Error('funds must be at most one positive coin');

  let action, body, pay = null;   // pay: { asset, amount } that leaves the wallet

  if (contract === P2P_CONTRACT) {
    action = onlyKey(msg);
    body = action && msg[action];
    if (['create_order', 'fill_order', 'cancel_order', 'reclaim_expired'].indexOf(action) < 0) {
      throw new Error('this call is not allowed from the P2P widget: ' + (action || 'unknown'));
    }
    if (action === 'create_order' || action === 'fill_order') {
      if (funds.length !== 1) throw new Error(action + ' needs exactly one coin attached');
      pay = { asset: { native: { denom: funds[0].denom } }, amount: funds[0].amount };
    } else if (funds.length) {
      throw new Error(action + ' must not carry funds');
    }
  } else {
    // A CW20 leg: the call goes to the token, and its Send hook to the contract.
    if (onlyKey(msg) !== 'send') throw new Error('only a CW20 send to the P2P contract is allowed');
    const s = msg.send;
    if (!s || s.contract !== P2P_CONTRACT) throw new Error('a CW20 send must go to the P2P contract');
    if (!isUint(s.amount) || s.amount === '0') throw new Error('bad CW20 amount');
    if (funds.length) throw new Error('a CW20 send must not carry native funds');
    const wl = await whitelistedCw20();
    if (!wl.has(contract)) throw new Error('this token is not listed by the P2P contract');
    let inner;
    try { inner = JSON.parse(atob(String(s.msg || ''))); } catch (e) { throw new Error('unreadable CW20 hook message'); }
    action = onlyKey(inner);
    body = action && inner[action];
    if (action !== 'create_order' && action !== 'fill_order') throw new Error('this CW20 hook is not allowed: ' + (action || 'unknown'));
    pay = { asset: { cw20: { address: contract } }, amount: s.amount };
  }
  return { contract: contract, msg: msg, funds: funds, action: action, body: body, pay: pay };
}

// What the contract does with one fill: payment buys proportionally, capped at
// what is left, the fee comes out of what the buyer receives, the rest is
// refunded. Same ceil/floor as fill_order.
function fillMath(o, payAmount){
  const P = BigInt(payAmount), OT = BigInt(o.offer_total), AT = BigInt(o.ask_total), R = BigInt(o.offer_remaining);
  let gross = AT > 0n ? P * OT / AT : 0n;
  let used = P;
  if (gross > R) { gross = R; used = (R * AT + OT - 1n) / OT; }
  const fee = gross * BigInt(o.fee_bps || 0) / 10000n;
  return { sent: P, used: used, gross: gross, net: gross - fee };
}

const sameAsset = (a, b) => !!assetKind(a) && JSON.stringify(assetKind(a)) === JSON.stringify(assetKind(b));

async function understand(req){
  const g = await gate(req);
  const contract = g.contract, msg = g.msg, funds = g.funds, action = g.action, body = g.body, pay = g.pay;

  const lines = [];
  if (action === 'create_order') {
    if (!body || !assetKind(body.ask) || !isUint(body.ask_total) || body.ask_total === '0') throw new Error('bad order terms');
    if (body.ttl != null && !isId(body.ttl)) throw new Error('bad ttl');
    const [om, am] = await Promise.all([metaOf(pay.asset), metaOf(body.ask)]);
    lines.push(['Action', 'Sell ' + show(pay.amount, om)]);
    lines.push(['For', show(body.ask_total, am)]);
    lines.push(['Price', fmt(amt(body.ask_total, am.dec) / amt(pay.amount, om.dec)) + ' ' + am.sym + ' per ' + om.sym]);
    lines.push(['Expires', body.ttl ? (d => 'in ' + d + (d === 1 ? ' day' : ' days'))(Math.max(1, Math.round(body.ttl / 86400))) : 'contract default (30 days)']);
    lines.push(['Locked', 'Your ' + om.sym + ' stay in the contract until sold, cancelled or expired']);
  } else if (action === 'fill_order') {
    if (!body || !isId(body.order_id)) throw new Error('bad order id');
    if (body.min_offer_out != null && !isUint(body.min_offer_out)) throw new Error('bad minimum');
    const o = await orderOf(body.order_id);
    if (!sameAsset(o.ask, pay.asset)) {
      throw new Error('order ' + body.order_id + ' asks for a different payment asset');
    }
    const [om, am] = await Promise.all([metaOf(o.offer), metaOf(o.ask)]);
    const f = fillMath(o, pay.amount);
    const P = f.sent, used = f.used, net = f.net;
    lines.push(['Action', 'Buy from order #' + body.order_id]);
    lines.push(['You pay', show(used.toString(), am) + backLine(used, P, am)]);
    lines.push(['You get', 'about ' + show(net.toString(), om) + (om.taxed ? ', before the chain burn tax' : '')]);
    if (body.min_offer_out) lines.push(['Minimum', show(body.min_offer_out, om) + ' or the trade is cancelled']);
    lines.push(['Price', fmt(amt(o.ask_total, am.dec) / amt(o.offer_total, om.dec)) + ' ' + am.sym + ' per ' + om.sym]);
    lines.push(['Seller', short(String(o.seller || ''))]);
  } else if (action === 'cancel_order') {
    if (!body || !isId(body.order_id)) throw new Error('bad order id');
    const o = await orderOf(body.order_id);
    if (o.seller !== addrOf()) throw new Error('order ' + body.order_id + ' is not yours');
    const om = await metaOf(o.offer);
    lines.push(['Action', 'Cancel order #' + body.order_id]);
    lines.push(['Returned to you', show(o.offer_remaining, om) + (om.taxed ? ', before the chain burn tax' : '')]);
  } else {
    if (!body || !isId(body.order_id)) throw new Error('bad order id');
    const o = await orderOf(body.order_id);
    const om = await metaOf(o.offer);
    lines.push(['Action', 'Return funds from expired order #' + body.order_id + ' to the seller']);
    lines.push(['Goes to', o.seller === addrOf() ? 'you' : short(String(o.seller || '')) + ' (its seller)']);
    lines.push(['Amount', show(o.offer_remaining, om)]);
  }
  lines.push(['Contract', short(P2P_CONTRACT)]);
  return { steps: [{ contract: contract, msg: msg, funds: funds }], lines: lines };
}

/* ---------------- a market sweep: several fills, one signature ----------------
   Issue delfos-hub/widgets#7. Only fill_order, 2 to 10 of them, all on one
   pair, each with its own min_offer_out, so the contract itself enforces the
   worst price of every leg. One transaction: all of it lands or none of it.
   The sheet shows the sweep as one trade, built from the orders on chain. */
const BATCH_MAX = 10;

async function understandBatch(msgs){
  if (!Array.isArray(msgs) || msgs.length < 2 || msgs.length > BATCH_MAX) {
    throw new Error('a batch holds 2 to ' + BATCH_MAX + ' fills');
  }
  const gs = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') throw new Error('malformed request');
    gs.push(await gate({ contract: m.contract, msg: m.msg, funds: m.funds }));
  }
  const ids = new Set();
  for (const g of gs) {
    if (g.action !== 'fill_order') throw new Error('a batch may only fill orders, not ' + g.action);
    if (!g.body || !isId(g.body.order_id)) throw new Error('bad order id');
    if (ids.has(g.body.order_id)) throw new Error('order ' + g.body.order_id + ' appears twice');
    ids.add(g.body.order_id);
    if (!isUint(g.body.min_offer_out) || g.body.min_offer_out === '0') {
      throw new Error('every fill in a batch needs min_offer_out');
    }
  }
  const orders = await Promise.all(gs.map(g => orderOf(g.body.order_id)));
  const o0 = orders[0];
  orders.forEach(function (o, i) {
    if (!sameAsset(o.offer, o0.offer) || !sameAsset(o.ask, o0.ask)) throw new Error('all fills in a batch must be on one pair');
    if (!sameAsset(o.ask, gs[i].pay.asset)) throw new Error('order ' + gs[i].body.order_id + ' asks for a different payment asset');
  });
  const [om, am] = await Promise.all([metaOf(o0.offer), metaOf(o0.ask)]);

  let sent = 0n, used = 0n, net = 0n, floor = 0n, worst = 0;
  orders.forEach(function (o, i) {
    const f = fillMath(o, gs[i].pay.amount);
    sent += f.sent; used += f.used; net += f.net;
    floor += BigInt(gs[i].body.min_offer_out);
    const px = amt(o.ask_total, am.dec) / amt(o.offer_total, om.dec);
    if (px > worst) worst = px;
  });
  const avg = net > 0n ? amt(used.toString(), am.dec) / amt(net.toString(), om.dec) : 0;
  const list = orders.map(o => '#' + o.id).join(', ');

  const lines = [];
  lines.push(['Action', 'Buy from ' + orders.length + ' orders (' + list + ')']);
  lines.push(['You pay', show(used.toString(), am) + backLine(used, sent, am)]);
  lines.push(['You get', 'about ' + show(net.toString(), om) + (om.taxed ? ', before the chain burn tax' : '')]);
  lines.push(['Minimum', show(floor.toString(), om) + ' in total, or the whole sweep is cancelled']);
  lines.push(['Average price', fmt(avg) + ' ' + am.sym + ' per ' + om.sym + ', fee included']);
  lines.push(['Worst price', fmt(worst) + ' ' + am.sym + ' per ' + om.sym]);
  lines.push(['Contract', short(P2P_CONTRACT)]);
  return { steps: gs.map(g => ({ contract: g.contract, msg: g.msg, funds: g.funds })), lines: lines };
}

/* ---------------- rule 2: the confirmation sheet ---------------- */
let PENDING = null;   // { id, steps, deadline, timer, tries, busy }

function sheet(on){
  const s = $('#p2p-sheet');
  if (s) s.hidden = !on;
}

function paintLines(lines){
  const box = $('#p2p-lines');
  box.innerHTML = '';
  lines.forEach(function (l) {
    const row = document.createElement('div');
    row.className = 'p2p-line';
    const k = document.createElement('span'); k.textContent = l[0];
    const v = document.createElement('b'); v.textContent = l[1];
    row.appendChild(k); row.appendChild(v);
    box.appendChild(row);
  });
}

function say(text, bad){
  const m = $('#p2p-msg');
  m.textContent = text || '';
  m.style.color = bad ? 'var(--red)' : 'var(--muted)';
}

// a lock while a request waits for its PIN refuses it and closes the sheet
if (typeof document !== 'undefined') document.addEventListener('frontier:locked', function () { if (PENDING && !PENDING.busy) finish({ error: 'wallet is locked', rejected: true }); });

function finish(result){
  if (!PENDING) return;
  clearInterval(PENDING.timer);
  const id = PENDING.id;
  PENDING = null;
  $('#p2p-pin').value = '';
  dots('p2p-pinrow', 0);
  sheet(false);
  // the statuses of widgets EMBEDDING.md (audit C008): rejected only when
  // nothing was signed; failed or uncertain with the hash once something was
  if (result.done) reply({ type: 'execute-result', id: id, txHash: result.txHash });
  else if (result.txHash) reply({ type: 'error', id: id, message: String(result.error || 'outcome unknown'), status: result.failed ? 'failed' : 'uncertain', txHash: result.txHash });
  else refuse(id, result.error || 'rejected', result.rejected ? 'rejected' : undefined);
}

function tick(){
  if (!PENDING || PENDING.busy) return;
  const left = Math.ceil((PENDING.deadline - Date.now()) / 1000);
  if (left <= 0) { finish({ error: 'not approved in time', rejected: true }); return; }
  $('#p2p-left').textContent = 'expires in ' + left + ' s';
}

async function ask(id, build, expected){
  PENDING = { id: id, expected: expected, steps: null, deadline: Date.now() + APPROVE_MS, timer: null, tries: 0, busy: false };
  PENDING.timer = setInterval(tick, 1000);
  $('#p2p-lines').innerHTML = '<div class="empty"><span class="spin"></span>Reading the order</div>';
  $('#p2p-fee').textContent = '';
  $('#p2p-pinbox').hidden = true;
  say('');
  tick();
  sheet(true);
  buzz('warning');

  let plan;
  try { plan = await build(); }
  catch (e) {
    // refused before the sheet: nothing signed. A late answer for a request
    // already declined (or timed out) closes nothing else (audit C008)
    if (PENDING && PENDING.id === id) finish({ error: e && e.message || e, rejected: true });
    return;
  }
  if (!PENDING || PENDING.id !== id) return;
  PENDING.steps = plan.steps;
  paintLines(plan.lines);

  // The fee, and the contract's own verdict, before anyone types a PIN. The
  // simulation needs the public key only; nothing is signed here.
  $('#p2p-fee').textContent = 'Checking with the chain...';
  try {
    const est = await dryRunSwap(addrOf(), plan.steps, S.MNEMONIC);
    if (!PENDING || PENDING.id !== id) return;
    $('#p2p-fee').textContent = 'Network fee about ' + fmt(est.gasFee / 1e6) + ' LUNC';
    PENDING.fee = est.gasFee;
  } catch (e) {
    if (!PENDING || PENDING.id !== id) return;
    $('#p2p-fee').textContent = '';
    say('The chain would refuse this: ' + (e && e.message || e), true);
    PENDING.refusal = String(e && e.message || e);
    return;   // only Reject is possible now
  }
  $('#p2p-pinbox').hidden = false;
  dots('p2p-pinrow', 0);
  focusPin('#p2p-pin');
}

async function onPin(){
  if (!PENDING || PENDING.busy || !PENDING.steps) return;
  const v = digitsOnly($('#p2p-pin'));
  dots('p2p-pinrow', v.length);
  if (v.length < PIN_LEN) return;
  PENDING.busy = true;
  say('Checking');
  let mnemonic;
  try {
    await libs();
    mnemonic = await decryptSeed(S.SAVED.blob, v);
  } catch (e) {
    PENDING.busy = false;
    PENDING.tries++;
    buzz('error');
    dots('p2p-pinrow', PIN_LEN, true);
    setTimeout(() => { $('#p2p-pin').value = ''; dots('p2p-pinrow', 0); }, 550);
    if (PENDING.tries >= MAX_PIN_TRIES) { finish({ error: 'wrong PIN too many times', rejected: true }); return; }
    say('Wrong PIN', true);
    return;
  }
  // The account the widget showed must still be the one that signs: the
  // wallet may have changed while the sheet was open.
  if (PENDING.expected !== undefined && PENDING.expected !== addrOf()) {
    mnemonic = null;
    finish({ error: contextRefusal({ type: 'execute', expectedAddress: PENDING.expected }, addrOf()), rejected: true });
    return;
  }
  // The PIN is accepted: from here on the deadline no longer applies, only the
  // chain's own time.
  clearInterval(PENDING.timer);
  $('#p2p-left').textContent = '';
  $('#p2p-pinbox').hidden = true;
  say('Signing and sending');
  let signed = '';
  try {
    // recorded before signing: a cancel that confirms late must not read as sold
    // (if it fails, the order is still listed and nothing is announced)
    try {
      const ids = PENDING.steps.map(st => st.msg && (st.msg.cancel_order || st.msg.reclaim_expired)).filter(Boolean).map(m => String(m.order_id) + '@' + Math.floor(Date.now() / 1000));
      if (ids.length) {
        const k = 'fw:p2p:closed', had = JSON.parse(localStorage.getItem(k) || '[]');
        localStorage.setItem(k, JSON.stringify(had.concat(ids).slice(-300)));
      }
    } catch (e) {}
    // the hash is known once signed (audit C008): from then on the widget is
    // told the outcome with it, never a refusal that would invite a repeat
    const res = await sendSwap(addrOf(), PENDING.steps, mnemonic, undefined, '', PENDING.fee, h => { signed = h; });
    mnemonic = null;
    signed = res.hash || signed;
    reply({ type: 'submitted', id: PENDING.id, txHash: signed });
    say('Waiting for a block');
    let done;
    try { done = await res.wait(); }
    catch (e) {
      if (/^failed on chain/.test(String(e && e.message || e))) { finish({ error: e.message, txHash: signed, failed: true }); return; }
      throw e;
    }
    if (!done) { finish({ error: 'sent but not confirmed yet, check Activity: ' + signed, txHash: signed }); return; }
    buzz('success');
    finish({ done: true, txHash: signed });
  } catch (e) {
    mnemonic = null;
    report('p2p', e);
    // signed: it may have reached a node, so its hash goes back as uncertain
    finish(signed ? { error: e && e.message || e, txHash: signed } : { error: e && e.message || e, rejected: true });
  }
}

$('#p2p-pin').addEventListener('input', onPin);
$('#p2p-pinbox').addEventListener('click', () => focusPin('#p2p-pin'));
$('#p2p-reject').addEventListener('click', function () {
  if (!PENDING || PENDING.busy) return;
  finish({ error: PENDING.refusal ? 'refused by the chain: ' + PENDING.refusal : 'rejected by the user', rejected: true });
});

/* ---------------- rule 1: who may talk to us ---------------- */
window.addEventListener('message', function (ev) {
  if (!FRAME || ev.source !== FRAME.contentWindow || ev.origin !== WIDGET_ORIGIN) return;
  const d = ev.data;
  if (!d || typeof d !== 'object' || d.channel !== CHANNEL) return;
  if (typeof d.id !== 'string' || !d.id || d.id.length > 100) return;
  const wrong = contextRefusal(d, addrOf());
  if (wrong) { refuse(d.id, wrong, 'rejected'); return; }

  if (d.type === 'get-address') {
    const a = addrOf();
    if (a && S.MNEMONIC) reply({ type: 'address', id: d.id, address: a, chainId: CHAIN_ID });
    else refuse(d.id, 'wallet is locked', 'rejected');
    return;
  }
  if (d.type === 'execute') {
    if (!S.MNEMONIC || !S.SAVED || !S.SAVED.blob) { refuse(d.id, 'wallet is locked', 'rejected'); return; }
    if (!$('#st-p2p').classList.contains('on')) { refuse(d.id, 'the P2P screen is not open', 'rejected'); return; }
    if (PENDING) { refuse(d.id, 'another request is waiting for approval', 'rejected'); return; }
    ask(d.id, () => understand({ contract: d.contract, msg: d.msg, funds: d.funds }), d.expectedAddress);
    return;
  }
  if (d.type === 'execute-batch') {
    if (!S.MNEMONIC || !S.SAVED || !S.SAVED.blob) { refuse(d.id, 'wallet is locked', 'rejected'); return; }
    if (!$('#st-p2p').classList.contains('on')) { refuse(d.id, 'the P2P screen is not open', 'rejected'); return; }
    if (PENDING) { refuse(d.id, 'another request is waiting for approval', 'rejected'); return; }
    ask(d.id, () => understandBatch(d.msgs), d.expectedAddress);
    return;
  }
});

dots('p2p-pinrow', 0);

export { CHAIN_ID, P2P_CONTRACT, contextRefusal, openMarket, understand, understandBatch };
