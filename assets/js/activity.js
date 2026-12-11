// activity.js - история адреса с того же LCD, которым пользуется txCandidates.
//
// Индексатор здесь не нужен: LCD принимает ?query= по событиям. Но событие
// решает, что попадёт в выборку. message.sender находит всё, что адрес
// подписывал - переводы, свапы, стейкинг. Полученное он не видит вовсе, его
// приходится спрашивать отдельно по получателю, а потом склеивать по хешу.
import { amt, clean, esc, fmt, getJSON, iconHTML, LCD, paintIcons, usd } from './chain.js';
import { DEC, knownAsset as marketAsset } from './market.js';
import { $, go } from './shell.js';
import { fiatOf, heldTokens } from './tokens.js';
import { S } from './state.js';
import { NETS } from './gram-net.js';

// terra.money's classic finder is gone; the community one is what answers
const FINDER = 'https://finder.terraclassic.community/columbus-5/tx/';
let LOADED = '';

const short = s => !s ? '' : s.slice(0, 9) + '\u2026' + s.slice(-4);

/* Two clocks, and they disagreed with each other.
   Rounding seconds into hours and then into days put "24h ago" directly above
   "1d ago" for two things that happened minutes apart. Inside a day the time of
   day is the useful fact; beyond it, the day is, and the day now has a heading
   of its own - so the row only has to say where in the day it sits. */
function clock(ts){
  const t = new Date(ts);
  const s = Math.max(0, (Date.now() - t.getTime()) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  // the wallet speaks English; the phone's own locale (a Russian month name
  // under an English heading) is not asked
  return t.toLocaleTimeString((document.documentElement.lang && document.documentElement.lang !== 'en' ? document.documentElement.lang : 'en-GB'), { hour: '2-digit', minute: '2-digit' });
}

// midnight to midnight, in the reader's own timezone rather than the chain's
const dayKey = ts => {
  const d = new Date(ts);
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
};

function dayName(ts){
  const d = new Date(ts), now = new Date();
  const same = dayKey(ts) === dayKey(now);
  const y = new Date(now.getTime() - 86400000);
  if (same) return 'Today';
  if (dayKey(ts) === dayKey(y)) return 'Yesterday';
  const within = (now - d) / 86400000 < 300;
  // in the interface language (the translator sets the page's lang)
  return d.toLocaleDateString((document.documentElement.lang && document.documentElement.lang !== 'en' ? document.documentElement.lang : 'en-GB'), within
    ? { day: 'numeric', month: 'long' }
    : { day: 'numeric', month: 'long', year: 'numeric' });
}

// Only native coins can be read straight off the message. A cw20 amount is a
// number inside a contract call with no denom attached, so it is left alone
// rather than guessed at.
function coins(list){
  if (!Array.isArray(list) || !list.length) return '';
  const c = list[0];
  if (c.denom === 'uluna') return fmt(amt(c.amount, 6)) + ' LUNC';
  if (c.denom === 'uusd') return fmt(amt(c.amount, 6)) + ' USTC';
  return fmt(amt(c.amount, 6)) + ' ' + c.denom.replace(/^u/, '').toUpperCase();
}

/* What the person did, taken from the message they signed.

   The old reading walked every wasm event and kept the last `action` attribute
   it found - which is whatever the final contract in the chain of calls chose
   to log about itself. That is how "receive cw20 fee" and "record entry" ended
   up as the names of somebody's swaps: true statements about a contract's
   internals, and not descriptions of anything the owner did.

   The execute message names the intent directly: {"send":...} was a send,
   {"swap":...} was a swap. Where the chain of calls matters - a cw20 send whose
   hook is a swap - the hook is opened and it says so. */
/* What a swap actually moved.

   A row that says "Swapped" and nothing else is half a sentence: the amounts
   are in the transaction, in the wasm events the pools emit, and reading them
   is the difference between a list you can scan and a list you have to open.

   For a trade that crossed two pools the first offer and the last return are
   the two ends of what the owner did; everything between them is the middle
   token appearing and disappearing inside the same transaction. */
/* A token the market map does not name is still one the wallet may hold, and
   the wallet knows what it is called: TERRA came out as "TERRA1EX" here while
   the home list a tab away said TERRA. */
function knownAsset(k){
  const m = marketAsset(k);
  if (m) return m;
  const r = heldTokens().filter(x => (x.contract ? 'cw20:' + x.contract : 'native:' + x.denom) === k)[0];
  return r ? { sym: r.sym, dec: r.dec === undefined ? 6 : r.dec } : null;
}

const keyFor = a => !a ? '' :
  (String(a).slice(0, 6) === 'terra1' ? 'cw20:' + a : 'native:' + a);

function nameOf(a){
  const k = keyFor(a);
  const known = k && knownAsset(k);
  if (known) return { sym: known.sym, dec: known.dec === undefined ? 6 : known.dec };
  if (a === 'uluna') return { sym: 'LUNC', dec: 6 };
  if (a === 'uusd') return { sym: 'USTC', dec: 6 };
  const d = DEC[k];
  return { sym: String(a || '').replace(/^u/, '').slice(0, 8).toUpperCase(),
           dec: d === undefined ? 6 : d };
}

/* One wasm event, several contracts.

   The chain concatenates every contract's attributes into a single event of
   type "wasm", in the order they ran, separated only by a fresh
   _contract_address. Folding that into one object and reading `action` off it
   gives the FIRST action in the chain - for a swap paid in a CW20 that is the
   token's own `send`, never the pool's `swap`. The condition below could not
   match, which is why every swap row came back empty.

   Split at the boundaries and each contract speaks for itself. */
function wasmCalls(t){
  const out = [];
  for (const lg of (t.logs || [])) {
    for (const e of (lg.events || [])) {
      if (e.type !== 'wasm') continue;
      let cur = null;
      for (const at of (e.attributes || [])) {
        if (at.key === '_contract_address') { cur = { at: at.value }; out.push(cur); continue; }
        if (!cur) { cur = {}; out.push(cur); }
        if (!(at.key in cur)) cur[at.key] = at.value;
      }
    }
  }
  return out;
}

function swapMoves(t){
  let gave = null, got = null;
  for (const a of wasmCalls(t)) {
    if (a.action !== 'swap' || !a.return_amount) continue;
    // the first offer and the last return: the two ends of the trade
    if (!gave && a.offer_asset && a.offer_amount) gave = { asset: a.offer_asset, raw: a.offer_amount };
    if (a.ask_asset) got = { asset: a.ask_asset, raw: a.return_amount };
  }
  if (!got) return null;
  const g = nameOf(got.asset);
  const out = { got: fmt(amt(got.raw, g.dec)) + ' ' + g.sym };
  if (gave) {
    const p = nameOf(gave.asset);
    out.gave = fmt(amt(gave.raw, p.dec)) + ' ' + p.sym;
    out.pair = p.sym + ' \u2192 ' + g.sym;
  }
  return out;
}

const VERB = {
  swap: 'Swapped', send: 'Sent', transfer: 'Sent', burn: 'Burned', mint: 'Minted',
  provide_liquidity: 'Added liquidity', withdraw_liquidity: 'Removed liquidity',
  increase_allowance: 'Approved spending', buy: 'Bought', sell: 'Sold',
  claim: 'Claimed', claim_rewards: 'Claimed rewards', withdraw_rewards: 'Claimed rewards',
  claim_reward: 'Claimed rewards', harvest: 'Claimed rewards',
  stake: 'Staked', unstake: 'Unstaked', unbond: 'Unstaked', bond: 'Staked',
  deposit: 'Deposited', withdraw: 'Withdrew', vote: 'Voted', enter: 'Entered',
  register: 'Registered', mint_nft: 'Minted an NFT', approve: 'Approved',
  predict: 'Prediction placed', settle: 'Settled', resolve: 'Resolved'
};
// Oracle Prophecy's own calls, in its words
const PROPHECY = { predict: 'Prediction placed', create: 'Market created', create_market: 'Market created',
  settle: 'Market settled', resolve: 'Market settled', claim: 'Winnings claimed', refund: 'Refunded' };

/* Which face a contract call wears.
   Only swaps had one, so staking, unstaking and claiming all came out wearing
   the brackets that mean "some code ran" - true, and useless next to five other
   rows saying the same. */
const FACE = {
  swap: 'swap', execute_swap_operations: 'swap', swap_operations: 'swap',
  stake: 'stake', bond: 'stake', unstake: 'stake', unbond: 'stake',
  provide_liquidity: 'stake', withdraw_liquidity: 'stake', deposit: 'stake',
  claim: 'gift', claim_rewards: 'gift', claim_reward: 'gift',
  withdraw_rewards: 'gift', harvest: 'gift', mint: 'gift',
  send: 'out', transfer: 'out', burn: 'out', withdraw: 'in'
};

// "record entry" reads as a leak; "Record entry" reads as a decision
const sentence = s => !s ? '' : s.charAt(0).toUpperCase() + s.slice(1);

function hookOf(msg){
  // a cw20 send carries the real intent base64-encoded inside it
  try {
    const inner = msg && msg.send && msg.send.msg;
    if (!inner) return null;
    return Object.keys(JSON.parse(atob(inner)))[0] || null;
  } catch (e) { return null; }
}

/* The message that says what happened. A pool deposit comes as two token
   approvals and then the deposit; the row read "Approved spending \u00d72"
   because it named the first message. An approval is skipped only when it is
   for the contract the rest of the transaction calls (or sends to): that is
   the deposit. One for anyone else is what a history should show. */
const PREP = /^(increase_allowance|decrease_allowance|approve|approve_all)$/;
function spenderOf(m){
  const msg = (m && m.msg) || {};
  const a = msg[Object.keys(msg)[0]] || {};
  return a.spender || a.operator || '';
}
// An approval in a transaction that is about something else, for a spender
// that thing does not involve: kept in sight, with its direction (an
// allowance raised or lowered reads differently).
function alsoOf(msgs, m){
  return msgs.filter(x => x !== m && PREP.test(intentOf(x)) && !isPrep(x, msgs))
    .map(x => ({ sp: spenderOf(x), down: intentOf(x) === 'decrease_allowance' }))
    .filter(a => a.sp);
}
function alsoTitle(also){
  if (!also.length) return '';
  const up = also.filter(a => !a.down).length, down = also.length - up;
  if (!down) return ' +' + (up === 1 ? 'approval' : up + ' approvals');
  if (!up) return ' +' + (down === 1 ? 'allowance lowered' : down + ' allowances lowered');
  return ' +' + also.length + ' allowance changes';
}
function alsoRow(a){
  return a.down ? ['Also lowered', 'allowance of ' + short(a.sp)] : ['Also approved', 'spending by ' + short(a.sp)];
}
function isPrep(x, msgs){
  if (!PREP.test(intentOf(x))) return false;
  const sp = spenderOf(x);
  return !!sp && msgs.some(o => o !== x && !PREP.test(intentOf(o)) &&
    (o.contract === sp || (o.msg && o.msg.send && o.msg.send.contract === sp)));
}
function primaryMsg(msgs){
  return msgs.find(x => !isPrep(x, msgs) && !PREP.test(intentOf(x))) ||
    msgs.find(x => !isPrep(x, msgs)) || msgs[0] || {};
}
function intentOf(m){
  const msg = m && m.msg;
  if (!msg || typeof msg !== 'object') return '';
  const top = Object.keys(msg)[0] || '';
  return (top === 'send' && hookOf(msg)) || top;
}

const ICON = {
  // an arrow falling into a bowl, and one rising out of it
  in:   '<path d="M12 3.5v9.5"/><path d="m7.8 8.8 4.2 4.2 4.2-4.2"/>' +
        '<path d="M4.5 15.5a7.5 7.5 0 0 0 15 0"/>',
  out:  '<path d="M12 13V3.5"/><path d="m7.8 7.7 4.2-4.2 4.2 4.2"/>' +
        '<path d="M4.5 15.5a7.5 7.5 0 0 0 15 0"/>',
  // two lanes passing each other
  swap: '<path d="M5 9h11"/><path d="m12.8 5.4 3.6 3.6-3.6 3.6"/>' +
        '<path d="M19 15H8"/><path d="m11.2 11.4-3.6 3.6 3.6 3.6"/>',
  stake:'<path d="m12 3 8.5 4.7-8.5 4.7-8.5-4.7Z"/><path d="m3.5 12 8.5 4.7 8.5-4.7"/>' +
        '<path d="m3.5 16.4 8.5 4.7 8.5-4.7"/>',
  gift: '<circle cx="9.2" cy="12" r="4.6"/><path d="M14 7.8a4.6 4.6 0 0 1 0 8.4"/>' +
        '<path d="M9.2 9.9v4.2"/>',
  // brackets: something ran, and it was code
  code: '<path d="M9.2 7.5 5.4 12l3.8 4.5"/><path d="M14.8 7.5 18.6 12l-3.8 4.5"/>' +
        '<path d="M12.8 6.5 11.2 17.5"/>'
};

// what the transaction was, and which face it wears
function describe(t, me){
  const msgs = ((t.tx || {}).body || {}).messages || [];
  const m = primaryMsg(msgs);
  const type = String(m['@type'] || '');
  const rest = msgs.filter(x => x !== m && !isPrep(x, msgs)).length;
  const extra = rest ? ' +' + rest : '';

  if (type.indexOf('MsgSend') >= 0) {
    const mine = m.from_address === me;
    return { kind: mine ? 'out' : 'in',
             title: (mine ? 'Sent' : 'Received') + extra,
             sub: mine ? 'to ' + short(m.to_address) : 'from ' + short(m.from_address),
             value: (mine ? '-' : '+') + coins(m.amount) };
  }
  if (type.indexOf('MsgExecuteContract') >= 0) {
    const intent = intentOf(m);
    /* A token transfer is a send like any other, and was drawn as one only by
       name: no amount, no ticker, and the token's own contract where the
       recipient should be. The message has all three. */
    const tr = m.msg && m.msg.transfer;
    if (intent === 'transfer' && tr && tr.amount) {
      const tk = nameOf(m.contract);
      const mine = m.sender === me;
      return { kind: mine ? 'out' : 'in',
               title: (mine ? 'Sent' : 'Received') + extra,
               sub: mine ? 'to ' + short(tr.recipient) : 'from ' + short(m.sender),
               value: (mine ? '-' : '+') + fmt(amt(tr.amount, tk.dec)) + ' ' + tk.sym };
    }
    const swap = intent === 'swap' || intent === 'execute_swap_operations' ||
                 intent === 'swap_operations';
    const verb = VERB[intent];
    // a truncated contract address tells nobody anything; the pair does
    const mv = swap ? swapMoves(t) : null;
    // A cw20 leaves the wallet inside the send that carries it, so the amount
    // is in the message even when no event mentions it - which is every
    // staking row, all of which had an empty column.
    let paid = '';
    if (!mv && m.msg && m.msg.send && m.msg.send.amount) {
      const p = nameOf(m.contract);
      paid = '-' + fmt(amt(m.msg.send.amount, p.dec)) + ' ' + p.sym;
    }
    return { kind: FACE[intent] || (swap ? 'swap' : 'code'),
             // an unknown action is named as it came rather than dressed up
             title: (verb || sentence((intent || '').replace(/_/g, ' ')) ||
                     'Contract call') + extra,
             sub: (mv && mv.pair) || short(m.contract || ''),
             value: mv ? '+' + mv.got : (paid || coins(m.funds)),
             gain: !!mv };
  }
  if (type.indexOf('MsgDelegate') >= 0)
    return { kind: 'stake', title: 'Delegated' + extra, sub: short(m.validator_address),
             value: coins([m.amount]) };
  if (type.indexOf('MsgUndelegate') >= 0)
    return { kind: 'stake', title: 'Undelegated' + extra, sub: short(m.validator_address),
             value: coins([m.amount]) };
  if (type.indexOf('WithdrawDelegatorReward') >= 0)
    return { kind: 'gift', title: 'Claimed rewards' + extra, sub: short(m.validator_address), value: '' };

  return { kind: 'code', title: type.split('.').pop() || 'Transaction', sub: '', value: '' };
}

/* Everything the chain said about one transaction.

   It was a link out of the app: tap a row, leave for a block explorer, come
   back. Almost everything worth knowing is already here - the response carries
   the messages, the events, the fee and the log - so the common questions get
   answered without going anywhere.

   The explorer stays, for the questions this does not answer. */
const TXS = {};
// cosmos fee_collector module account: sha256("fee_collector")[:20], checked
const FEE_COLLECTOR = 'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa';

function transfersIn(t, me){
  const out = [];
  for (const e of txEvents(t)) {
    if (e.type !== 'transfer') continue;
    let to = '', from = '', what = '';
    for (const a of (e.attributes || [])) {
      if (a.key === 'recipient') to = a.value;
      if (a.key === 'sender') from = a.value;
      if (a.key === 'amount') what = a.value;
    }
    if (!what || (to !== me && from !== me)) continue;
    // the fee is paid as a transfer to the fee collector; it has its own
    // line below and is not something the transaction sent anywhere
    if (to === FEE_COLLECTOR) continue;
    // several coins arrive comma separated, and each is digits then a denom
    for (const part of what.split(',')) {
      const mm = /^(\d+)(.+)$/.exec(part.trim());
      if (!mm) continue;
      out.push({ mine: to === me, other: to === me ? from : to,
                 text: coins([{ amount: mm[1], denom: mm[2] }]) });
    }
  }
  return out;
}

/* Transfers and the tax are read from the same events (eventsOf), so a node
   that returns only top-level events still shows both sides of a send.

   The burn tax this address paid. Since the reverse charge the chain takes it
   out of a LUNC or USTC send, moves it from the sender to the fee collector and
   logs a tax_payment event. A move to the fee collector is otherwise skipped as
   the fee, so the tax went missing: a 180 LUNC send read "Paid -177.3", and
   with the 10.7 fee that is 188, not the 190.7 the wallet spent. Each tax is
   matched to the sender's own move of the same amount, so a send this address
   only received is not charged to it. */
function eventsOf(t){
  const fromLogs = [];
  for (const lg of (t.logs || [])) for (const e of (lg.events || [])) fromLogs.push(e);
  return fromLogs.length ? fromLogs : (t.events || []);
}
// Who pays the fee: a granter or a named payer, else the first message's signer
function feePayer(t){
  const f = ((t.tx || {}).auth_info || {}).fee || {};
  if (f.granter) return f.granter;
  if (f.payer) return f.payer;
  const m = ((((t.tx || {}).body || {}).messages) || [])[0] || {};
  return m.from_address || m.sender || m.delegator_address || m.voter || m.depositor || m.proposer || m.granter || '';
}
/* The transaction's events once, from both lists (#68 review).
   The message logs hold each message's events under its index; the top level
   holds the fee's own events and, depending on the node, copies of the
   messages' events, with msg_index or without. Each top-level event is dropped
   only when an equal event (same type and attributes, msg_index aside, and the
   same message when it names one) is in the logs, one copy for one; anything
   found only at the top level is kept.
   The fee asked for, from its payer, at the top level (and on a node that
   indexes message events, any top-level move without an index) is the fee:
   it is taken as the copy of a log move only when that log move is not a
   burn tax already claimed by its own message's marker, so a 5 LUNC fee and a
   5 LUNC tax stay two moves. */
const MOVES = new WeakMap(), RECON = new WeakMap();
function reconcile(t){
  if (RECON.has(t)) return RECON.get(t);
  const attr = (e, k) => { for (const a of (e.attributes || [])) if (a.key === k) return a.value; return ''; };
  const keyOf = e => e.type + '|' + (e.attributes || []).filter(a => a.key !== 'msg_index').map(a => a.key + '=' + a.value).sort().join('&');
  // the older SDK log puts a message's transfers into one event, their
  // recipient / sender / amount repeated in order: one movement each, the
  // other attributes (msg_index) kept with every one (#68 review)
  const MOVE_KEYS = ['recipient', 'sender', 'amount'];
  const expand = e => {
    if (e.type !== 'transfer') return [e];
    const rest = (e.attributes || []).filter(a => !MOVE_KEYS.includes(a.key)), groups = [];
    let cur = null;
    for (const a of (e.attributes || [])) {
      if (!MOVE_KEYS.includes(a.key)) continue;
      if (!cur || cur.some(x => x.key === a.key)) groups.push(cur = []);
      cur.push(a);
    }
    return groups.length < 2 ? [e] : groups.map(g => ({ type: e.type, attributes: g.concat(rest) }));
  };
  const top = [];
  (t.events || []).forEach(e0 => expand(e0).forEach(e => top.push({ e: e, msg: attr(e, 'msg_index') || null, top: true, ante: false })));
  const logs = [];
  (t.logs || []).forEach((lg, i) => (lg.events || []).forEach(e0 => expand(e0).forEach(e => logs.push({ e: e, msg: String(lg.msg_index != null ? lg.msg_index : i), top: false, ante: false }))));
  const isMove = x => x.e.type === 'transfer' && attr(x.e, 'recipient') === FEE_COLLECTOR;
  // log moves claimed by a marker of their own message (same amount, payer)
  const claimed = new Set();
  for (const k of logs.filter(x => x.e.type === 'tax_payment')) {
    const payer = attr(k.e, 'payer') || attr(k.e, 'sender');
    const m = logs.find(x => isMove(x) && !claimed.has(x) && x.msg === k.msg && attr(x.e, 'amount') === attr(k.e, 'tax_amount') && (!payer || attr(x.e, 'sender') === payer));
    if (m) claimed.add(m);
  }
  // the fee's own moves at the top level
  const indexed = top.some(x => x.msg !== null);
  const payer = feePayer(t);
  for (const c of ((((t.tx || {}).auth_info || {}).fee || {}).amount || [])) {
    const m = top.find(x => isMove(x) && !x.ante && attr(x.e, 'sender') === payer && attr(x.e, 'amount') === String(c.amount) + c.denom);
    if (m) m.ante = true;
  }
  if (indexed) top.forEach(x => { if (isMove(x) && x.msg === null) x.ante = true; });
  // one log copy for one top-level event: the fee first, then the rest
  const used = new Set();
  const copyOf = x => logs.find(l => !used.has(l) && keyOf(l.e) === keyOf(x.e) && (x.msg === null || x.msg === l.msg) && !(x.ante && claimed.has(l)));
  const keep = [];
  for (const x of top.filter(x => x.ante).concat(top.filter(x => !x.ante))) {
    const l = copyOf(x);
    if (l) { used.add(l); continue; }
    keep.push(x);
  }
  // in their own order: the top level as it came, then the logs
  const out = top.filter(x => keep.includes(x)).concat(logs);
  RECON.set(t, out);
  return out;
}
// the events alone, for the moves between addresses
function txEvents(t){ return reconcile(t).map(x => x.e); }
/* Every move to the fee collector, once, each marked as the fee or as a burn
   tax, with the address that made it. Each tax_payment marker (the logs'
   first) takes one move: of the same coin, from its own message, sent by the
   payer it names; the move's sender is who paid that tax. What is left is fee. */
function collectorMoves(t){
  if (MOVES.has(t)) return MOVES.get(t);
  const attr = (e, k) => { for (const a of (e.attributes || [])) if (a.key === k) return a.value; return ''; };
  const split = what => String(what || '').split(',').map(p => /^(\d+)(.+)$/.exec(p.trim())).filter(Boolean).map(mm => ({ amount: mm[1], denom: mm[2] }));
  const evs = reconcile(t);
  const indexed = (t.events || []).some(e => attr(e, 'msg_index'));
  const moves = [], marks = [];
  for (const x of evs) {
    if (x.e.type === 'transfer' && attr(x.e, 'recipient') === FEE_COLLECTOR)
      for (const c of split(attr(x.e, 'amount'))) moves.push({ from: attr(x.e, 'sender'), c: c, msg: x.msg, ante: x.ante, tax: false });
    if (x.e.type === 'tax_payment')
      for (const c of split(attr(x.e, 'tax_amount'))) marks.push({ payer: attr(x.e, 'payer') || attr(x.e, 'sender'), c: c, msg: x.msg, top: x.top });
  }
  const same = (a, b) => a.c.denom === b.c.denom && a.c.amount === b.c.amount;
  for (const k of marks.filter(k => !k.top).concat(marks.filter(k => k.top))) {
    const fits = m => !m.tax && !m.ante && same(m, k) && (!k.payer || m.from === k.payer);
    const hit = (k.msg !== null && moves.find(m => fits(m) && m.msg === k.msg)) ||
      // where the marker or its move cannot be placed (no index): by coin
      ((k.msg === null || !indexed) && moves.find(m => fits(m) && (k.msg === null || m.msg === null))) || null;
    if (hit) hit.tax = true;
  }
  MOVES.set(t, moves);
  return moves;
}
// The burn tax this address paid, as coins
function taxPaid(t, me){
  return collectorMoves(t).filter(m => m.tax && m.from === me).map(m => ({ amount: m.c.amount, denom: m.c.denom }));
}

// Token moves are not transfer events; each token contract logs its own
// from / to / amount, and that is where a CW20 send shows up.
function tokenMoves(t, me){
  const out = [];
  for (const c of wasmCalls(t)) {
    if (!c.amount || !c.at || (c.action !== 'transfer' && c.action !== 'send')) continue;
    if (c.to !== me && c.from !== me) continue;
    const tk = nameOf(c.at);
    out.push({ mine: c.to === me, other: c.to === me ? c.from : c.to,
               text: fmt(amt(c.amount, tk.dec)) + ' ' + tk.sym });
  }
  return out;
}

function memoOf(t){
  const m = ((t.tx || {}).body || {}).memo || '';
  return m.trim();
}

function feeOf(t){
  const f = (((t.tx || {}).auth_info || {}).fee || {}).amount || [];
  return f.length ? coins(f) : '';
}

// every value here is text from the chain - a memo, a symbol, a log - and is
// escaped; a memo is whatever the sender typed, markup included
// verbatim: a value someone typed (a memo), never translated (#93 review)
function row(k, v, cls, verbatim){
  return '<div class="tx-line' + (cls ? ' ' + cls : '') + '">' +
         '<span>' + esc(k) + '</span><b' + (verbatim ? ' data-no-i18n' : '') + '>' + esc(v) + '</b></div>';
}
const kindClass = k => String(k || '').replace(/[^a-z]/g, '');

function openTx(hash){
  const t = TXS[hash];
  if (!t) return;
  const me = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
  const d = describe(t, me);
  const failed = Number(t.code) > 0;
  const moves = transfersIn(t, me).concat(tokenMoves(t, me));
  const l = look(t, me);
  const memo = memoOf(t);

  let html =
    '<div class="tx-head">' + face(l, failed) +
      '<div><b>' + esc(l.title) + '</b><i>' + new Date(t.timestamp).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '</i></div></div>';

  if (failed) {
    html += '<div class="tx-fail">The chain rejected this one. Nothing moved.' +
            (t.raw_log ? '<p>' + esc(String(t.raw_log).slice(0, 200)) + '</p>' : '') + '</div>';
  }

  if (l.flows.length && !failed) {
    html += '<div class="tx-flows">' + l.flows.slice(0, 8).map(function (f) {
      const w = worthOf(f);
      return '<div class="tx-flow ' + (f.raw > 0 ? 'in' : 'out') + '">' + iconHTML(rowOfKey(f.key)) +
        '<span>' + (f.raw > 0 ? 'Received' : 'Paid') + '</span><b>' + esc(amountText(f)) + '<i>' + (w ? usd(Math.abs(w)) : '') + '</i></b></div>';
    }).join('') + '</div>';
  }
  if (l.place) html += row('Where', l.place);
  if (l.bridge && !failed) {
    const b = l.bridge;
    html += row('Sent to ' + b.name, fmt(b.amount / 1e6) + ' ' + b.sym, 'out') + '<p class="tx-who">' + esc(b.rcpt) + '</p>';
    if (b.fee > 0) html += row('Bridge fee', fmt(b.fee / 1e6) + ' LUNC');
  }
  // spending approved for someone other than the contract above
  for (const a of l.also) { const r = alsoRow(a); html += row(r[0], r[1], 'warn') + '<p class="tx-who">' + esc(a.sp) + '</p>'; }
  // what actually arrived, when the tax came out of it
  if (!failed && taxPaid(t, me).length) {
    for (const mv of transfersIn(t, me)) if (!mv.mine) html += row('Recipient got', mv.text) +
      '<p class="tx-who">' + esc(short(mv.other)) + '</p>';
  }
  if (moves.length && !l.flows.length) {
    html += '<div class="tx-moves">' + moves.slice(0, 8).map(function (mv) {
      return row(mv.mine ? 'Received' : 'Sent',
                 (mv.mine ? '+' : '-') + mv.text, mv.mine ? 'in' : 'out') +
             '<p class="tx-who">' + (mv.mine ? 'from ' : 'to ') + esc(short(mv.other)) + '</p>';
    }).join('') + '</div>';
  }

  html += row('Status', failed ? 'Failed' : 'Confirmed', failed ? 'out' : 'in');
  html += row('Block', String(t.height || ''));
  // a fee paid by someone else (a granter) is named as theirs, not this wallet's
  const payer = feePayer(t);
  if (feeOf(t)) html += row('Network fee', feeOf(t) + (payer && payer !== me ? ' \u00b7 paid by ' + short(payer) : ''));
  if (!failed) for (const c of taxPaid(t, me)) html += row('Burn tax', coins([c]));
  if (t.gas_used) html += row('Gas', t.gas_used + ' of ' + (t.gas_wanted || '?'));
  if (memo) html += row('Memo', memo, '', true);
  html += '<div class="tx-hash" id="tx-hash">' + esc(hash) + '</div>';

  $('#tx-body').innerHTML = html;
  paintIcons($('#tx-body'));
  $('#tx-sheet').hidden = false;
  CURRENT = hash;
}

let CURRENT = '';

/* ================= how a transaction looks =================
   What the list used to show was the transaction's own terms: the contract
   it called, the name of the function, a "+2" for extra messages. What a
   person wants to see is what happened to their money, where, and in which
   token. Everything below reads that from the transaction itself:

     flows    every coin and token that came in or went out of this address,
              netted per token (the network fee is not a flow; it has its
              own line in the details)
     place    which product the contract belongs to - Garuda farm, Terraport
              staking - from the same code ids the DeFi screen uses
     group    which filter it falls under: transfers, swaps, DeFi, staking

   describe() above still names the action; this only dresses it. */
const tokKeyOf = r => r.contract ? 'cw20:' + r.contract : 'native:' + r.denom;
function permGet(k){ try { const v = localStorage.getItem('fw:perm:' + k); return v === null ? undefined : JSON.parse(v); } catch (e) { return undefined; } }
function permSet(k, v){ try { localStorage.setItem('fw:perm:' + k, JSON.stringify(v)); } catch (e) {} }

function flows(t, me){
  const net = {};
  const add = (k, n) => { if (k && n) net[k] = (net[k] || 0) + n; };
  for (const e of txEvents(t)) {
    if (e.type !== 'transfer') continue;
    let to = '', from = '', what = '';
    for (const a of (e.attributes || [])) {
      if (a.key === 'recipient') to = a.value;
      if (a.key === 'sender') from = a.value;
      if (a.key === 'amount') what = a.value;
    }
    if (!what || to === FEE_COLLECTOR) continue;
    for (const part of what.split(',')) {
      const mm = /^(\d+)(.+)$/.exec(part.trim());
      if (!mm) continue;
      if (to === me) add('native:' + mm[2], Number(mm[1]));
      if (from === me) add('native:' + mm[2], -Number(mm[1]));
    }
  }
  for (const c of wasmCalls(t)) {
    if (!c.at || !c.amount || !/^\d+$/.test(c.amount)) continue;
    const k = 'cw20:' + c.at, n = Number(c.amount);
    if (c.action === 'transfer' || c.action === 'send' || c.action === 'transfer_from' || c.action === 'send_from') {
      if (c.to === me) add(k, n);
      if ((c.from || c.owner) === me) add(k, -n);
    } else if (c.action === 'mint' && c.to === me) add(k, n);
    else if (c.action === 'burn' && c.from === me) add(k, -n);
  }
  // the tax left this wallet too, it only went to the fee collector
  for (const c of taxPaid(t, me)) add('native:' + c.denom, -Number(c.amount));
  return Object.keys(net).filter(k => net[k]).map(k => ({ key: k, raw: net[k] }))
    .sort((a, b) => Math.abs(worthOf(b)) - Math.abs(worthOf(a)) || Math.abs(b.raw) - Math.abs(a.raw));
}

// a token's row from the wallet when it holds it, otherwise what the market knows
function rowOfKey(k){
  const held = heldTokens().filter(r => tokKeyOf(r) === k)[0];
  if (held) return held;
  const n = nameOf(k.slice(k.indexOf(':') + 1));
  const r = { sym: n.sym, dec: n.dec };
  const a = marketAsset(k);
  if (a && a.logo) r.logo = a.logo;
  if (k.slice(0, 5) === 'cw20:') r.contract = k.slice(5); else r.denom = k.slice(7);
  return r;
}
function human(f){ return Math.abs(f.raw) / Math.pow(10, rowOfKey(f.key).dec === undefined ? 6 : rowOfKey(f.key).dec); }
function worthOf(f){
  const r = rowOfKey(f.key);
  const u = fiatOf(Object.assign({}, r, { v: 1 }));
  return u === null ? 0 : u * human(f) * Math.sign(f.raw);
}
const symOfKey = k => rowOfKey(k).sym;
const amountText = f => (f.raw > 0 ? '+' : '-') + fmt(human(f)) + ' ' + symOfKey(f.key);
// flows summed per asset (denom or token), in the order first seen; formatted
// only when shown
function byAsset(fs){
  const at = {}, out = [];
  for (const f of fs) {
    if (!f || !f.raw) continue;
    if (!(f.key in at)) { at[f.key] = out.length; out.push({ key: f.key, raw: 0 }); }
    out[at[f.key]].raw += f.raw;
  }
  return out;
}
const rewardText = rs => rs.length ? rs.map(amountText).join(' \u00b7 ') + ' rewards' : '';

/* Where it happened. Same code ids as the DeFi screen; a contract seen for
   the first time is looked up once in the background and the list redrawn. */
const PLACE_FIXED = {
  terra1x44ptyv7zp9e289jxqu6x5asxazhjc8gvuj9ltfs6mzvjfuzn8lqluk4u7: 'Terraport staking',
  terra1rta0rnaxz9ww6hnrj9347vdn66gkgxcmcwgpm2jj6qulv8adc52s95qa5y: 'Juris staking',
  terra15gk54rgdzd4xltxxzfe52y0jlhf7eh0wjvkkr877uvketw8ut90sr7ej8m: 'Garuda order book',
  terra1dttut659lxn35m7elu794rglzjzmph3a7v8cs6866qn0csa05u7sk0jg3s: 'GRDX staking'
};
const PLACE_CODE = { '10913': 'Garuda farm', '10899': 'Garuda farm', '10907': 'Garuda pool',
  '10920': 'Garuda staking', '10715': 'Terraport staking', '11230': 'Juris staking', '11408': 'Garuda order book' };
const UNKNOWN = {};
function placeOf(c, me){
  if (!c) return '';
  if (PLACE_FIXED[c]) return PLACE_FIXED[c];
  const code = permGet('code:' + c);
  let place = code && PLACE_CODE[code];
  if (!place) {
    const lab = permGet('label:' + c);
    if (lab) place = prettyLabel(lab);
    else if (code === undefined) UNKNOWN[c] = 1;
  }
  // a farm or pool the DeFi screen knows is named by its pair
  const pair = pairOf(c, me);
  return place ? place + (pair ? ' \u00b7 ' + pair : '') : '';
}
function prettyLabel(l){
  // a contract's label is whatever its deployer typed
  l = clean(l, 60).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  // an all-lowercase label ("oracle prophecy") reads as a name with capitals
  if (l === l.toLowerCase()) l = l.replace(/(^|\s)([a-z])/g, (x, a, b) => a + b.toUpperCase());
  if (/router/i.test(l)) return 'Swap router' + (/terraport/i.test(l) ? ' \u00b7 Terraport' : /garuda/i.test(l) ? ' \u00b7 Garuda' : '');
  return l.length > 28 ? l.slice(0, 27) + '\u2026' : l;
}
function pairOf(c, me){
  try {
    const pos = JSON.parse(localStorage.getItem('fw:earn:pos:' + me) || 'null');
    const p = pos && pos[c];
    if (!p || !p.holds || p.holds.length !== 2) return '';
    return p.holds.map(h => symOfKey(h.key)).join(' / ');
  } catch (e) { return ''; }
}
async function learnPlaces(){
  const list = Object.keys(UNKNOWN).slice(0, 24);
  if (!list.length) return;
  list.forEach(c => { delete UNKNOWN[c]; });
  let got = 0;
  for (const c of list) {
    try {
      const r = await getJSON(LCD + '/cosmwasm/wasm/v1/contract/' + c, 10000, 1);
      const ci = (r && r.contract_info) || {};
      permSet('code:' + c, String(ci.code_id || ''));
      if (ci.label) permSet('label:' + c, ci.label);
      got++;
    } catch (e) { /* asked again next time */ }
  }
  if (got) render();
}

const STAKING_MSG = /MsgDelegate|MsgUndelegate|MsgBeginRedelegate|WithdrawDelegatorReward/;
const DEFI_INTENT = /stake|bond|claim|reward|harvest|liquidity|withdraw|deposit|order|redeem|release/;
/* The GRAM \u21c4 LUNC swap's Terra lock. Its rows read "Claim" or "Lock" on a
   contract label; they now say what happened, with the GRAM side that only
   this device knows (gram.js keeps it per network and address): a buy the
   relayer claimed for this address, a sale and whether it was paid, a refund. */
const HTLC = {};
for (const k of Object.keys(NETS || {})) if (NETS[k] && NETS[k].htlc) HTLC[NETS[k].htlc] = k;
function swapStore(kind, net, me){
  try { return JSON.parse(localStorage.getItem('fw:gram:' + kind + ':' + net + ':' + me) || '{}') || {}; } catch (e) { return {}; }
}
function gramText(nano){
  const s = String(nano || '0').replace(/\D/g, '').padStart(10, '0');
  const f = s.slice(-9).replace(/0+$/, '');
  return Number(s.slice(0, -9)).toLocaleString('en-US') + (f ? '.' + f : '');
}
function gramSwapRow(t, m, intent, ins, me){
  const net = m && HTLC[m.contract];
  if (!net) return null;
  const body = (m.msg && m.msg[intent]) || {};
  const out = { group: 'swaps', sub: 'GRAM \u21c4 LUNC swap', title: '', kind: 'code', below: '' };
  if (intent === 'claim' && ins.length) {
    out.title = 'Bought LUNC'; out.kind = 'in';
    const buys = swapStore('buys', net, me);
    const b = Object.keys(buys).map(k => buys[k]).filter(x => x && Number(x.terraLockId) === Number(body.id))[0];
    if (b && b.gram) out.below = 'for ' + gramText(b.gram) + ' GRAM';
  } else if (intent === 'lock') {
    const locks = swapStore('locks', net, me);
    const ton = Object.keys(locks).filter(k => locks[k] && locks[k].tx === t.txhash)[0];
    const sold = ton && swapStore('final', net, me)[ton] === 'claimed';
    out.title = sold ? 'Sold LUNC' : 'Locked for a GRAM sale'; out.kind = 'out';
    if (ton && locks[ton].gram) out.below = (sold ? '+' : 'for ') + gramText(locks[ton].gram) + ' GRAM';
  } else if (intent === 'refund') { out.title = 'LUNC returned'; out.kind = 'in'; }
  else return null;
  return out;
}

/* A transfer through the Hyperlane bridge (bridge.js): named for where it
   went, with the amount that crossed and the bridge's fee apart. The warp
   route's contract name ("Cw Hpl: Hpl Warp Native") told nobody anything. */
const WARPS = {
  terra1m7jcqxfn4hd7q4sywhw508nxshaf078c4vh83y0ts43y9tlp9dcs50cggy: { sym: 'LUNC', denom: 'uluna' },
  terra1qu3x6vhk4y6w6erhmedzfp2ug53qm5nwpyarxveqa7tvwg0telxqvd3ccf: { sym: 'USTC', denom: 'uusd' },
};
const BRIDGE_TO = {
  56: { key: 'bsc', name: 'BNB Smart Chain', evm: true },
  1: { key: 'ethereum', name: 'Ethereum', evm: true },
  1399811149: { key: 'solana', name: 'Solana', evm: false },
};
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function hexB58(h){
  let n = BigInt('0x' + (h || '0')), out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (let i = 0; i + 1 < h.length && h.slice(i, i + 2) === '00'; i += 2) out = '1' + out;
  return out;
}
function bridgeRow(m, intent){
  const w = intent === 'transfer_remote' && m && WARPS[m.contract];
  const b = w && m.msg && m.msg.transfer_remote;
  const to = b && BRIDGE_TO[b.dest_domain];
  if (!to) return null;
  const hex = String(b.recipient || '').replace(/^0x/, '').toLowerCase();
  const rcpt = to.evm ? '0x' + hex.slice(-40) : hexB58(hex);
  const amount = Number(b.amount || 0);
  // the fee is what rode along in LUNC beyond the amount itself
  const lunc = ((m.funds || []).find(c => c.denom === 'uluna') || {}).amount || 0;
  const fee = Number(lunc) - (w.denom === 'uluna' ? amount : 0);
  return { sym: w.sym, denom: w.denom, amount, fee, chain: to.key, name: to.name, rcpt };
}

function look(t, me){
  const msgs = ((t.tx || {}).body || {}).messages || [];
  const m = primaryMsg(msgs);
  const type = String(m['@type'] || '');
  const d = describe(t, me);
  const intent = type.indexOf('MsgExecuteContract') >= 0 ? intentOf(m) : '';
  const f = flows(t, me);
  const ins = f.filter(x => x.raw > 0), outs = f.filter(x => x.raw < 0);
  const swap = d.kind === 'swap' || /swap/.test(intent);
  let title = d.title.replace(/ \+\d+$/, ''), kind = d.kind, group = 'other';
  // an approval for someone other than the contract this transaction deals
  // with stays in sight: in the title of the row and named in the detail
  const also = alsoOf(msgs, m);
  if (swap) { title = 'Swapped'; kind = 'swap'; group = 'swaps'; }
  else if (type.indexOf('MsgSend') >= 0 || intent === 'transfer') group = 'transfers';
  else if (STAKING_MSG.test(type)) group = 'staking';
  else if (intent && (DEFI_INTENT.test(intent) || PLACE_FIXED[m.contract] || PLACE_CODE[permGet('code:' + m.contract)])) group = 'defi';
  if (intent === 'cancel_order') {
    const id = m.msg.cancel_order && m.msg.cancel_order.order_id;
    title = 'Cancelled order' + (id !== undefined ? ' #' + id : ''); kind = 'cancel';
  }
  if (intent === 'withdraw_unlocked' || intent === 'withdraw_released') { title = 'Withdrew'; kind = 'in'; }
  if (intent === 'withdraw' && ins.length && PLACE_CODE[permGet('code:' + m.contract)] === 'Garuda staking') { title = 'Claimed rewards'; kind = 'gift'; }
  // the same action repeated in one transaction (approvals before it do not count)
  const same = msgs.filter(x => x['@type'] === m['@type'] && intentOf(x) === intent).length;
  if (same > 1 && !swap) title += ' \u00d7' + same;
  // where: the product for a contract call, the other person for a transfer
  let sub = d.sub;
  // a token sent into a contract (a farm, a pool) happened at that contract,
  // not at the token's own: the hook's target names the place
  const target = m.msg && m.msg.send && m.msg.send.contract;
  let place = (target && placeOf(target, me)) || (m.contract ? placeOf(m.contract, me) : '');
  if (swap) {
    const a = outs[0], b = ins[0];
    sub = a && b ? symOfKey(a.key) + ' \u2192 ' + symOfKey(b.key) : d.sub;
    if (place && !/router/i.test(place)) sub += ' \u00b7 ' + place.replace(/ \u00b7 .*/, '');
  } else if (place) sub = place;
  // what happened to the money
  let top = '', below = '', topIn = false, msgKey = '';
  if (swap) {
    if (ins[0]) { top = amountText(ins[0]); topIn = true; }
    if (outs[0]) below = amountText(outs[0]);
  } else if (ins.length) {
    top = amountText(ins[0]); topIn = true;
    if (ins.length > 1) top += ' +' + (ins.length - 1);
    if (outs.length) below = amountText(outs[0]);
  } else if (outs.length) {
    top = amountText(outs[0]);
    if (outs.length > 1) top += ' +' + (outs.length - 1);
  } else if (d.value) {
    top = d.value;
  } else {
    // an unstake moves nothing yet; the amount is in the message
    const body = m.msg && intent && m.msg[intent];
    if (body && body.amount && body.asset && body.asset.address) {
      const k = (body.asset.asset_type === 'cw20' ? 'cw20:' : 'native:') + body.asset.address;
      top = fmt(human({ key: k, raw: Number(body.amount) })) + ' ' + symOfKey(k);
      msgKey = k;
    }
  }
  if (/prophecy/i.test(place) && PROPHECY[intent]) {
    title = PROPHECY[intent] + (same > 1 ? ' \u00d7' + same : '');
    group = 'defi';
    kind = ins.length && !outs.length ? 'in' : outs.length && !ins.length ? 'out' : kind;
  }
  const gs = gramSwapRow(t, m, intent, ins, me);
  if (gs) { title = gs.title; kind = gs.kind; group = gs.group; sub = gs.sub; if (gs.below) below = gs.below; }
  const br = bridgeRow(m, intent);
  if (br) {
    title = 'Bridged to ' + br.name; kind = 'bridge'; group = 'transfers';
    place = 'Hyperlane bridge'; sub = 'to ' + short(br.rcpt);
    top = '-' + fmt(br.amount / 1e6) + ' ' + br.sym; topIn = false;
    below = br.fee > 0 ? 'fee ' + fmt(br.fee / 1e6) + ' LUNC' : '';
  }
  title += alsoTitle(also);
  // a request with no flow yet (an unstake): its amount rides along as req,
  // so a folded run can add it up. A contract's is in its message, a native
  // (un)delegation's is the one coin it names.
  let req = msgKey ? Number(m.msg[intent].amount) : 0;
  // native unstakes: this wallet's own messages, from which the count, the
  // amount and the validator all come (another delegator's in the same
  // transaction are not this wallet's request) (#68 review)
  const unMsgs = /MsgUndelegate/.test(type) ? msgs.filter(x => x['@type'] === m['@type'] && x.amount && x.amount.denom &&
    (!x.delegator_address || x.delegator_address === me)) : [];
  const um = unMsgs[0] || m;
  const coin = um.amount && !Array.isArray(um.amount) && um.amount.denom ? um.amount : null;
  if (!msgKey && coin && STAKING_MSG.test(type)) { msgKey = 'native:' + coin.denom; req = Number(coin.amount); }
  // a native unstake asks for the amount in its message; the rewards the chain
  // pays out with it are income, kept apart under it (#68 review)
  const undel = !swap && !!coin && unMsgs.length > 0 && req > 0;
  if (undel) {
    // several unstakes in one transaction: all this wallet asked for in the
    // coin, counted and placed from the same messages
    const ours = unMsgs.filter(x => x.amount.denom === coin.denom);
    req = ours.reduce((a, x) => a + Number(x.amount.amount || 0), 0);
    const vals = ours.map(x => x.validator_address).filter((v, i, a) => v && a.indexOf(v) === i);
    title = 'Undelegated' + (ours.length > 1 ? ' \u00d7' + ours.length : '') + alsoTitle(also);
    sub = vals.length === 1 ? short(vals[0]) : vals.length + ' validators';
  }
  let rewards = [];
  if (undel) {
    top = fmt(human({ key: msgKey, raw: req })) + ' ' + symOfKey(msgKey); topIn = false;
    // every reward kept by its asset, each summed apart (1 LUNC and 4 USTC)
    rewards = byAsset(ins);
    below = rewardText(rewards);
  }
  const main = br ? { key: 'native:' + br.denom, raw: -br.amount }
    : undel ? { key: msgKey, raw: 0, req: req }
    : swap ? (outs[0] || ins[0]) : (ins[0] || outs[0] || (msgKey ? { key: msgKey, raw: 0, req: req } : null));
  const second = swap ? ins[0] : null;
  const usdMain = main ? worthOf(main) : 0;
  return { title: title, kind: kind, group: group, sub: sub, top: top, topIn: topIn, below: below,
           main: main, second: second, usd: usdMain, flows: f, place: place, also: also, rewards: rewards, undel: undel, bridge: br };
}

const BADGE = {
  in: '<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>',
  out: '<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>',
  gift: '<path d="M4 11h16v9H4z"/><path d="M12 11v9"/><path d="M4 7h16v4H4z"/><path d="M12 7c-2-4-6-3-5 0M12 7c2-4 6-3 5 0"/>',
  stake: '<path d="m12 4 8 4.5-8 4.5-8-4.5Z"/><path d="m4 15 8 4.5 8-4.5"/>',
  cancel: '<path d="M6 6l12 12M18 6 6 18"/>',
  code: '<path d="M9 7 4.5 12 9 17"/><path d="M15 7l4.5 5-4.5 5"/>',
  wait: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  fail: '<path d="M12 7v6"/><path d="M12 17h.01"/>'
};
function face(l, failed, pending){
  // a bridge transfer: the token, and the network it went to as its badge
  if (l.kind === 'bridge' && l.bridge && !failed && !pending) {
    return '<span class="ac-face">' + iconHTML(rowOfKey(l.main.key)) + '<i class="ac-badge bridge"><img src="assets/chains/' + l.bridge.chain + '.svg" alt=""></i></span>';
  }
  if (l.kind === 'swap' && l.main && l.second) {
    return '<span class="ac-face pair">' + iconHTML(rowOfKey(l.main.key)) + iconHTML(rowOfKey(l.second.key)) + '</span>';
  }
  const b = pending ? 'wait' : failed ? 'fail' : (BADGE[l.kind] ? l.kind : 'code');
  const logo = l.main ? iconHTML(rowOfKey(l.main.key))
    : '<span class="ac-plain"><svg viewBox="0 0 24 24">' + (ICON[l.kind] || ICON.code) + '</svg></span>';
  return '<span class="ac-face">' + logo + '<i class="ac-badge ' + b + '"><svg viewBox="0 0 24 24">' + BADGE[b] + '</svg></i></span>';
}

// One row of the list. The token screen draws the same rows for one token.
// The product a contract belongs to is a chip beside the title ("Garuda farm"),
// and the line under it says the rest (the pair, the other side of a swap).
function rowHTML(t, me, dated, fold){
  TXS[t.txhash] = t;
  const l = look(t, me);
  const failed = Number(t.code) > 0;
  const when = dated && dayName(t.timestamp) !== 'Today' ? dayName(t.timestamp) : clock(t.timestamp);
  const dollars = l.usd ? usd(Math.abs(l.usd)) : '';
  const app = l.place ? l.place.split(' \u00b7 ')[0] : '';
  const sub = l.place && l.sub === l.place ? l.place.split(' \u00b7 ').slice(1).join(' \u00b7 ') : (l.sub || (app ? '' : short(t.txhash)));
  let usd2 = l.usd ? usd(Math.abs(l.usd)) : dollars;
  if (fold) {
    // several of the same in a row, folded into one line (render): the run's
    // own totals, or only the count - never the first row's amounts
    l.title = l.title.replace(/ \u00d7\d+$/, '') + ' \u00d7' + fold.n;
    l.top = fold.top || '';
    l.below = fold.below || '';
    l.topIn = !!fold.topIn;
    usd2 = fold.usd ? usd(Math.abs(fold.usd)) : '';
  }
  return '<div class="ac-row' + (fold ? ' ac-fold-head' : '') + '" data-hash="' + esc(t.txhash) + '" data-g="' + esc(failed ? 'fail' : l.group) + '">' + face(l, failed) +
    '<div class="ac-mid"><div class="ac-t"><span>' + esc(l.title) + '</span>' + (app ? '<em class="ac-app">' + esc(app) + '</em>' : '') +
      (fold ? '<i class="ac-chev" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></i>' : '') + '</div>' +
      ((failed || sub) ? '<div class="ac-s">' + (failed ? '<span class="ac-bad">failed</span>' + (sub ? ' \u00b7 ' : '') : '') + esc(sub) + '</div>' : '') + '</div>' +
    '<div class="ac-r"><div class="ac-v' + (l.topIn && !failed ? ' in' : '') + '">' + (failed ? '' : esc(l.top)) + '</div>' +
      '<div class="ac-w">' + esc(l.below && !failed ? l.below : (usd2 && !failed ? usd2 + ' \u00b7 ' : '') + when) + '</div></div>' +
    '</div>';
}

/* ================= the list ================= */
let ALL = [], FILTER = 'all', SHOWN = 40, PAGE_OFF = 0, PENDING = [], MORE = true;

/* What this wallet just sent, read by its hash. The node's search by event
   lists a new transaction a minute or two after its block, so a swap made a
   moment ago was missing from the list it had just been confirmed in. These
   are laid into the list until the search has them too (or for an hour). */
const OWN = {};
const ownFor = me => (OWN[me] || []).filter(x => Date.now() - x.at < 3600000);
function mergeOwn(me){
  if (LOADED_FOR !== me) return false;
  const seen = new Set(ALL.map(t => t.txhash));
  let added = false;
  for (const x of ownFor(me)) if (!seen.has(x.t.txhash)) { ALL.push(x.t); seen.add(x.t.txhash); added = true; }
  if (added) ALL.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return added;
}
function addOwn(me, t){
  if (!me || !t || !t.txhash || !t.timestamp) return;
  OWN[me] = ownFor(me).filter(x => x.t.txhash !== t.txhash).concat([{ t: t, at: Date.now() }]);
  TXS[t.txhash] = t;
  if (mergeOwn(me)) render();
}
const GROUPS = [['all', 'All'], ['transfers', 'Transfers'], ['swaps', 'Swaps'], ['defi', 'DeFi'], ['staking', 'Staking']];

async function page(query, offset){
  try {
    const r = await getJSON(LCD + '/cosmos/tx/v1beta1/txs?query=' + encodeURIComponent(query) +
      '&pagination.limit=25' + (offset ? '&pagination.offset=' + offset : '') + '&order_by=ORDER_BY_DESC', 20000);
    return r.tx_responses || [];
  } catch (e) { return []; }
}

// The three searches are slow on the public node, and the slowest one used to
// hold the list back for all three: now each draws as soon as it arrives.
// one page read at a time: a second ask for the same wallet joins the running
// one; a read for another wallet waits for it to end (it then counts for nothing,
// take() drops what does not belong to the wallet shown)
let FETCH_P = null, FETCH_FOR = '';
async function fetchMore(me, drawn){
  // one waiter at a time: after each wait, look again (another waiter may have
  // started), and give up if this wallet is no longer the one shown
  while (FETCH_P) {
    if (FETCH_FOR === me) return FETCH_P;
    await FETCH_P.catch(() => {});
    if (LOADED_FOR !== me) return;
  }
  FETCH_FOR = me;
  const mine = pageIn(me, drawn);
  FETCH_P = mine;
  try { return await mine; }
  finally { if (FETCH_P === mine) { FETCH_P = null; FETCH_FOR = ''; } }
}
async function pageIn(me, drawn){
  const off = PAGE_OFF;
  PAGE_OFF += 25;
  // no "Load more" while a page is still coming in: a tap then would ask for
  // the next page before this one is complete
  MORE = false;
  const take = list => {
    if (LOADED_FOR !== me) return list;
    const seen = {};
    ALL.forEach(t => { seen[t.txhash] = 1; });
    for (const t of list) {
      if (!t || seen[t.txhash]) continue;
      seen[t.txhash] = 1;
      ALL.push(t);
    }
    ALL.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    if (drawn && list.length) drawn();
    return list;
  };
  try {
    const lists = await Promise.all([
      page("message.sender='" + me + "'", off).then(take),
      page("transfer.recipient='" + me + "'", off).then(take),
      page("wasm.to='" + me + "'", off).then(take)
    ]);
    // a read for an address no longer shown must not set the paging of the new one
    if (LOADED_FOR === me) MORE = lists.some(l => l.length === 25);
  } catch (e) { if (LOADED_FOR === me) MORE = true; }
}

// the wallet whose rows the list shows now (a read or a kept list)
let ON_SCREEN = '';
function render(){
  const me = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
  ON_SCREEN = me;
  const list = $('#ac-list');
  const chips = $('#ac-chips');
  if (chips) chips.innerHTML = GROUPS.map(g =>
    '<button type="button" class="ac-chip' + (FILTER === g[0] ? ' on' : '') + '" data-f="' + g[0] + '">' + g[1] + '</button>').join('');
  const rows = ALL.map(t => ({ t: t, l: look(t, me) }))
    .filter(x => FILTER === 'all' || x.l.group === FILTER).slice(0, SHOWN);
  // sends still waiting for their block go on top, as the first thing today
  // only this wallet's: a send from another wallet never shows here (#68)
  const pend = FILTER === 'all' || FILTER === 'transfers' ? PENDING.filter(j => j.from && j.from === me) : [];
  if (!rows.length && !pend.length) {
    list.innerHTML = '<div class="empty">' + (ALL.length ? 'Nothing of this kind in the history read so far.' : 'Nothing on chain for this address yet.') + '</div>';
  } else {
    // day headings, each with what that day did to the wallet in dollars
    const days = {};
    rows.forEach(x => { const k = dayKey(x.t.timestamp); (days[k] = days[k] || []).push(x); });
    let html = '';
    if (pend.length) {
      html += '<div class="ac-day"><span>On the way</span></div>' + pend.map(pendingRow).join('');
    }
    for (const k of Object.keys(days)) {
      const xs = days[k];
      let inn = 0, out = 0;
      xs.forEach(x => { if (Number(x.t.code) > 0) return; x.l.flows.forEach(f => { const w = worthOf(f); if (w > 0) inn += w; else out -= w; }); });
      const tag = inn >= 0.01 && out < 0.01 ? '+' + usd(inn) + ' in'
        : out >= 0.01 && inn < 0.01 ? '-' + usd(out) + ' out'
        : inn + out >= 0.01 ? (inn - out >= 0 ? '+' : '-') + usd(Math.abs(inn - out)) + ' net' : '';
      html += '<div class="ac-day" id="ac-d-' + k + '"><span>' + dayName(xs[0].t.timestamp) + '</span><em>' + tag + '</em></div>';
      html += foldDay(xs, me);
    }
    if (MORE || ALL.length > SHOWN) html += '<button type="button" class="ac-more" id="ac-more">Load more</button>';
    list.innerHTML = html;
    paintIcons(list);
  }
  $('#ac-note').textContent = ALL.length ? ALL.length + ' transactions read so far.' : '';
  summary(me);
  learnPlaces();
}

/* The same thing several times in a row on one day (two markets settled at
   02:15) is one line, "\u00d72", with the total when it is all one token;
   tapped, it opens to show each. */
const FOLD_OPEN = {};
function foldDay(xs, me){
  const keyOf = x => {
    const f = x.l.main;
    return Number(x.t.code) > 0 ? '' : x.l.title.replace(/ \u00d7\d+$/, '') + '|' + (x.l.place || x.l.sub || '') + '|' + (f ? f.key + (f.raw > 0 ? '+' : '-') : '');
  };
  let out = '';
  for (let i = 0; i < xs.length;) {
    let j = i + 1;
    const k = keyOf(xs[i]);
    while (k && j < xs.length && keyOf(xs[j]) === k) j++;
    const run = xs.slice(i, j);
    if (run.length < 2) out += rowHTML(run[0].t, me);
    else {
      const id = run[0].t.txhash;
      const main = run.map(x => x.l.main);
      const sameKey = main.every(f => f && f.key === main[0].key);
      let fold = { n: run.length };
      if (run.every(x => x.l.kind === 'swap')) {
        // swaps: what came in above, what went out below, each side once. A
        // row's known flows (main and second can be the same one) split by
        // sign; a side is added up only when every swap has one of it and
        // they are all the same token, else it is left out (#68 review)
        const sides = run.map(x => [x.l.main, x.l.second].filter((f, i, a) => f && a.indexOf(f) === i));
        const side = pos => {
          const fs = sides.map(ss => ss.filter(f => pos ? f.raw > 0 : f.raw < 0));
          if (!fs.every(ss => ss.length === 1) || !fs.every(ss => ss[0].key === fs[0][0].key)) return null;
          return { key: fs[0][0].key, raw: fs.reduce((a, ss) => a + ss[0].raw, 0) };
        };
        const got = side(true), paid = side(false);
        if (got) { fold.top = amountText(got); fold.topIn = true; }
        if (paid) fold.below = amountText(paid);
        if (got || paid) fold.usd = run.reduce((a, x) => a + (x.l.usd || 0), 0);
      } else if (sameKey && main.every(f => f.req > 0)) {
        // requests (unstakes) move nothing yet: add up what was asked for
        const asked = main.reduce((a, f) => a + f.req, 0);
        fold.top = fmt(human({ key: main[0].key, raw: asked })) + ' ' + symOfKey(main[0].key);
        // and the rewards paid out with them, still as income: every asset
        // summed apart across the run (+3 LUNC and +4 USTC), none dropped
        const rw = byAsset([].concat(...run.map(x => x.l.rewards || [])));
        if (rw.length) fold.below = rewardText(rw);
      } else if (sameKey && main.every(f => f.raw !== 0)) {
        const tot = { key: main[0].key, raw: main.reduce((a, f) => a + f.raw, 0) };
        fold.top = amountText(tot);
        fold.topIn = tot.raw > 0;
        fold.usd = run.reduce((a, x) => a + (x.l.usd || 0), 0);
      }
      // otherwise only the count: no total that could be wrong
      out += '<div class="ac-fold' + (FOLD_OPEN[id] ? ' open' : '') + '" data-fold="' + esc(id) + '">' + rowHTML(run[0].t, me, false, fold) +
        '<div class="ac-fold-in">' + run.map(x => rowHTML(x.t, me)).join('') + '</div></div>';
    }
    i = j;
  }
  return out;
}

/* ---------------- the period at a glance (wide screen) ----------------
   What came in, what went out and the network fees over 7 days, 30 days or
   everything read so far, at today's prices, and a bar per day: in above the
   line, out below. A bar jumps to its day in the list. Built from the history
   already read, so it grows as older pages are read. */
let PERIOD = 30;
const isDesk = () => document.documentElement.classList.contains('dk');
// the network fee this address paid: its moves to the fee collector that are
// not the burn tax (the tax has its own line)
// the network fee this address paid: its moves to the fee collector that
// are not a burn tax (collectorMoves)
function feePaid(t, me){
  return collectorMoves(t).filter(m => !m.tax && m.from === me && m.c.denom === 'uluna').reduce((a, m) => a + Number(m.c.amount), 0);
}
// local midnight i calendar days before now's day
function calDay(now, i){
  const t = new Date(now);
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() - i);
}
function sumClick(e){
  const p = e.target.closest('[data-p]');
  if (p) { PERIOD = Number(p.getAttribute('data-p')); summary(S.ADDR || (S.SAVED && S.SAVED.addr) || ''); return; }
  const d = e.target.closest('[data-day]');
  if (d) revealDay(d.getAttribute('data-day'));
}
// A bar's day, reached even when its rows are past the ones drawn (a day
// below the first 40): the list grows to it, then scrolls to its heading.
// Under a filter that hides the day, the filter goes back to All.
function revealDay(k){
  let el = document.getElementById('ac-d-' + k);
  if (!el) {
    const me = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
    const at = () => ALL.filter(t => FILTER === 'all' || look(t, me).group === FILTER).findIndex(t => dayKey(t.timestamp) === k);
    let i = at();
    if (i < 0 && FILTER !== 'all') { FILTER = 'all'; i = at(); }
    if (i < 0) return;
    SHOWN = Math.max(SHOWN, Math.ceil((i + 1) / 40) * 40);
    render();
    el = document.getElementById('ac-d-' + k);
  }
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// the summary belongs to one wallet: emptied the moment another one opens
function clearSummary(){
  const box = document.getElementById('ac-sum');
  if (box) { box.hidden = true; box.innerHTML = ''; box.dataset.for = ''; }
}
function summary(me){
  let box = document.getElementById('ac-sum');
  // drawn only for the wallet that is open and whose history is in ALL
  const active = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
  if (!isDesk() || !ALL.length || me !== active || LOADED_FOR !== me) { clearSummary(); return; }
  if (!box) {
    box = document.createElement('div');
    box.id = 'ac-sum'; box.className = 'ac-sum';
    const chips = $('#ac-chips');
    chips.parentNode.insertBefore(box, chips);
    box.addEventListener('click', sumClick);
  }
  box.hidden = false;
  box.dataset.for = me;
  // the period is whole local days, the same days the bars show: today and
  // the 6 (or 29) before it, counted on the calendar so a clock change does
  // not shift or double a day
  const now = Date.now(), dayAt = i => calDay(now, i);
  const from = PERIOD ? dayAt(PERIOD - 1).getTime() : -Infinity;
  const within = ALL.filter(t => new Date(t.timestamp).getTime() >= from);
  const xs = within.filter(t => Number(t.code) === 0);
  let inn = 0, out = 0, fee = 0, nIn = 0, nOut = 0;
  // a failed transaction moved nothing but still paid its fee
  within.forEach(t => { if (Number(t.code) !== 0) fee += feePaid(t, me); });
  const perDay = {};
  xs.forEach(t => {
    const f = flows(t, me);
    let a = 0, b = 0;
    f.forEach(x => { const w = worthOf(x); if (w > 0) a += w; else b -= w; });
    inn += a; out += b;
    // counted by what moved, priced or not
    if (f.some(x => x.raw > 0)) nIn++;
    if (f.some(x => x.raw < 0)) nOut++;
    fee += feePaid(t, me);
    const k = dayKey(t.timestamp);
    const d = perDay[k] = perDay[k] || { a: 0, b: 0, ca: 0, cb: 0 };
    d.a += a; d.b += b;
    if (f.some(x => x.raw > 0)) d.ca++;
    if (f.some(x => x.raw < 0)) d.cb++;
  });
  // the bars: the last 30 days (7 when the period is 7)
  const nBars = PERIOD === 7 ? 7 : 30;
  const bars = [];
  for (let i = nBars - 1; i >= 0; i--) {
    const d = dayAt(i), k = dayKey(d);
    bars.push({ k: k, v: perDay[k] || { a: 0, b: 0, ca: 0, cb: 0 }, label: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) });
  }
  // priced in dollars; with no prices yet, by how many transactions
  if (!bars.some(b => b.v.a || b.v.b)) bars.forEach(b => { b.v = { a: b.v.ca, b: b.v.cb, ca: b.v.ca, cb: b.v.cb, n: true }; });
  const top = Math.max(0.01, ...bars.map(b => Math.max(b.v.a, b.v.b)));
  const h = v => v > 0 ? Math.max(2, Math.round(v / top * 42)) : 0;
  const net = inn - out;
  const lunc = fee / 1e6;
  box.innerHTML =
    '<div class="ac-sum-top"><div class="ac-per" role="tablist" aria-label="Period">' + [[7, '7D'], [30, '30D'], [0, 'All']].map(([v, l]) =>
      '<button type="button" role="tab" data-p="' + v + '" aria-selected="' + (PERIOD === v) + '" class="' + (PERIOD === v ? 'on' : '') + '">' + l + '</button>').join('') + '</div>' +
      '<span>' + (PERIOD ? 'Last ' + PERIOD + ' days' : 'Everything read so far') + ' \u00b7 at today\u2019s prices</span></div>' +
    '<div class="ac-sum-b"><div class="ac-tiles">' +
      '<div><span>Came in</span><b class="in">+' + usd(inn) + '</b><small>' + nIn + ' transaction' + (nIn === 1 ? '' : 's') + '</small></div>' +
      '<div><span>Went out</span><b>-' + usd(out) + '</b><small>' + nOut + ' transaction' + (nOut === 1 ? '' : 's') + '</small></div>' +
      '<div><span>Network fees</span><b>' + fmt(lunc) + ' LUNC</b><small>paid by this address</small></div>' +
      '<div><span>Net</span><b class="' + (net >= 0 ? 'in' : 'out') + '">' + (net >= 0 ? '+' : '-') + usd(Math.abs(net)) + '</b><small>' + xs.length + ' in total</small></div>' +
    '</div><div class="ac-bars" aria-label="In and out by day">' + bars.map(b =>
      '<button type="button" data-day="' + b.k + '" title="' + esc(b.label + (b.v.a || b.v.b ? (b.v.n ? ': ' + b.v.ca + ' in / ' + b.v.cb + ' out' : ': +' + usd(b.v.a) + ' / -' + usd(b.v.b)) : '')) + '"' + (b.v.a || b.v.b ? '' : ' disabled') + '>' +
        '<i class="a" style="height:' + h(b.v.a) + 'px"></i><i class="b" style="height:' + h(b.v.b) + 'px"></i></button>').join('') + '</div></div>';
}

function pendingRow(j){
  const l = { kind: 'out', main: { key: j.key, raw: -1 } };
  return '<div class="ac-row pending" data-hash="' + esc(j.hash) + '">' + face(l, false, true) +
    '<div class="ac-mid"><div class="ac-t">Sending</div><div class="ac-s">to ' + esc(short(j.to)) + '</div></div>' +
    '<div class="ac-r"><div class="ac-v">-' + esc(j.amount + ' ' + j.sym) + '</div>' +
    '<div class="ac-w pend">' + (j.state === 'slow' ? 'not in a block yet' : 'waiting for the block') + '</div></div></div>';
}

// The last list read for this address, kept on the device: the tab opens on
// it at once and the fresh read replaces it as it comes in. History is
// public on chain anyway; only the latest few are kept, and never a big one.
const CACHE_KEY = me => 'fw:act:' + me;
function cached(me){
  try { const v = JSON.parse(localStorage.getItem(CACHE_KEY(me)) || 'null'); return Array.isArray(v) ? v : null; }
  catch (e) { return null; }
}
function keep(me){
  try {
    const s = JSON.stringify(ALL.slice(0, 30));
    if (s.length < 600000) localStorage.setItem(CACHE_KEY(me), s);
  } catch (e) { /* full or refused: the next open just reads the chain */ }
}

let READING = '', AGAIN = false;
async function load(){
  const me = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
  if (!me || LOADED === me) return;
  // asked again while a read runs (a transaction just landed): read once more
  // after it, instead of dropping the request
  if (READING === me) { AGAIN = true; return; }
  READING = me;
  AGAIN = false;
  try { await read(me); } finally { if (READING === me) READING = ''; }
  if (AGAIN) { AGAIN = false; LOADED = ''; load(); }
}
async function read(me){
  // another wallet: the last one's summary goes before anything of this one,
  // even before waiting for a read of the old wallet still in flight
  const sumBox = document.getElementById('ac-sum');
  if (sumBox && sumBox.dataset.for !== me) clearSummary();
  // a "Load more" still running for this wallet: let it end before starting
  // over, so the fresh read gets its own first page instead of joining it
  while (FETCH_P) await FETCH_P.catch(() => {});
  if ((S.ADDR || (S.SAVED && S.SAVED.addr) || '') !== me) return;
  const list = $('#ac-list');
  const old = cached(me);
  ALL = []; PAGE_OFF = 0; SHOWN = 40; MORE = true; LOADED_FOR = me;
  if (old && old.length) { ALL = old.slice(); render(); }
  else list.innerHTML = '<div class="empty">Reading the chain</div>';
  const fresh = [];
  const prev = ALL;
  ALL = fresh;
  // until the first answer, the kept list stays on screen
  let first = true;
  await fetchMore(me, () => {
    if (first && prev.length) {
      // keep what the chain has not answered yet from the kept list, so the
      // screen does not shrink to one search's results for a moment
      const seen = {};
      ALL.forEach(t => { seen[t.txhash] = 1; });
      prev.forEach(t => { if (!seen[t.txhash]) ALL.push(t); });
      ALL.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    }
    first = false;
    mergeOwn(me);
    render();
  });
  if (LOADED_FOR !== me) return;
  finishRead(me, prev);
}
// The end of a read. Nothing came back from the searches (the node is down):
// keep what we had, with this wallet's own new transactions laid in, and save
// that (#96 review). Judged before those are merged: they alone are not an
// answer from the node.
function finishRead(me, prev){
  const own = new Set(ownFor(me).map(x => x.t.txhash));
  if (!ALL.some(t => !own.has(t.txhash)) && prev.length) {
    ALL = prev.slice();
    mergeOwn(me);
    render();
    if (ALL.length > prev.length) keep(me);
    return;
  }
  mergeOwn(me);
  LOADED = me;
  render();
  keep(me);
}
let LOADED_FOR = '';

// Read it in the background a few seconds after a wallet opens, when Home has
// done its own reads: the tab then opens on a list instead of a spinner.
document.addEventListener('frontier:wallet', () => {
  // another wallet: the list shown belongs to the old one, and a read still
  // running for it must not land here
  const me = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
  // judged by the rows on screen (drawn from a read or from a kept list), not
  // only by the last read: A -> B (B's kept rows drawn) -> C must repaint too
  if ((LOADED_FOR && LOADED_FOR !== me) || (ON_SCREEN && ON_SCREEN !== me)) {
    LOADED_FOR = ''; LOADED = ''; ALL = []; MORE = true;
    // the old wallet's rows, figures and count go together, now, not when the
    // next read starts (the tab waits for its move before reading, #77
    // review): the new wallet's kept list if there is one, else the reading
    // state; the chain read still waits
    clearSummary();
    const note = document.getElementById('ac-note');
    if (note) note.textContent = '';
    const kept = me ? cached(me) : null;
    if (kept && kept.length) { ALL = kept.slice(); SHOWN = 40; render(); }
    else { const list = document.getElementById('ac-list'); if (list) list.innerHTML = '<div class="empty">Reading the chain</div>'; ON_SCREEN = me; }
  }
  clearTimeout(load._pre);
  load._pre = setTimeout(() => {
    const a = document.getElementById('st-activity');
    if (!document.hidden && !(a && a.classList.contains('on'))) load();
  }, 6000);
});

function openLink(url){
  if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openLink)
    Telegram.WebApp.openLink(url);
  else window.open(url, '_blank', 'noopener');
}

$('#ac-list').addEventListener('click', async e => {
  if (e.target.closest('#ac-more')) {
    const b = e.target.closest('#ac-more');
    b.disabled = true; b.textContent = 'Reading\u2026';
    SHOWN += 40;
    const me = S.ADDR || (S.SAVED && S.SAVED.addr) || '';
    if (ALL.length < SHOWN && MORE) await fetchMore(me, render);
    render();
    return;
  }
  const head = e.target.closest('.ac-fold-head');
  if (head) {
    const f = head.parentNode, id = f.getAttribute('data-fold');
    FOLD_OPEN[id] = !FOLD_OPEN[id];
    f.classList.toggle('open', FOLD_OPEN[id]);
    return;
  }
  const row = e.target.closest('.ac-row');
  if (row && !row.classList.contains('pending')) openTx(row.dataset.hash);
});
const chipsEl = document.getElementById('ac-chips');
if (chipsEl) chipsEl.addEventListener('click', e => {
  const c = e.target.closest('[data-f]');
  if (!c) return;
  FILTER = c.dataset.f;
  render();
});
// sends on their way, from tx.js
document.addEventListener('frontier:pending', e => {
  PENDING = ((e.detail && e.detail.jobs) || []).filter(j => j.state === 'wait' || j.state === 'slow');
  const a = document.getElementById('st-activity');
  if (a && a.classList.contains('on') && ALL.length) render();
});

$('#tx-x').addEventListener('click', () => { $('#tx-sheet').hidden = true; });
$('#tx-close').addEventListener('click', () => { $('#tx-sheet').hidden = true; });
$('#tx-open').addEventListener('click', () => { if (CURRENT) openLink(FINDER + CURRENT); });
$('#tx-copy').addEventListener('click', async function () {
  const back = this.textContent;
  try {
    if (!navigator.clipboard || !window.isSecureContext) throw new Error('no clipboard');
    await navigator.clipboard.writeText(CURRENT);
    this.textContent = 'Copied';
  } catch (e) { this.textContent = 'Copying was refused'; }
  setTimeout(() => { this.textContent = back; }, 1500);
});

// Work a screen starts when it comes on waits for the move onto it to finish
// (0.24 s on a desktop, 0.42 s on a phone): run in the same frame as the
// switch, a repaint of a long list held the first frame of the move back.
const later = fn => setTimeout(fn, document.documentElement.classList.contains('dk') ? 280 : 460);
// loaded when the tab is opened, not on boot: the home screen has enough to do
document.querySelectorAll('[data-tab="activity"]').forEach(b =>
  b.addEventListener('click', () => { later(load); }));

/* A transaction from somewhere else in the wallet: a send that just landed,
   a notification's Details button. Read by hash if the list has not got it. */
async function showTx(hash){
  if (!hash) return;
  go('activity');
  load();
  if (!TXS[hash]) {
    try {
      const d = await getJSON(LCD + '/cosmos/tx/v1beta1/txs/' + hash, 10000, 2);
      if (d && d.tx_response) TXS[hash] = d.tx_response;
    } catch (e) { /* not indexed yet; the list will have it shortly */ }
  }
  openTx(hash);
}
document.addEventListener('frontier:show-tx', e => showTx(e.detail && e.detail.hash));

document.addEventListener('frontier:refresh', () => { LOADED = ''; });

// Something moved: the list is stale, and if it is on screen, read it again.
// The transaction itself (given, or read by its hash) goes in at once.
document.addEventListener('frontier:tx', e => {
  const d = (e && e.detail) || {};
  // laid in only under the wallet named by the sender: without one, the list
  // just reads again (the wallet open now may not be the one that signed)
  const me = d.addr || '';
  if (!me) {}
  else if (d.tx && d.tx.txhash) addOwn(me, d.tx);
  else if (/^[0-9A-F]{64}$/i.test(String(d.hash || ''))) {
    getJSON(LCD + '/cosmos/tx/v1beta1/txs/' + d.hash, 10000, 3).then(r => addOwn(me, r && r.tx_response)).catch(() => {});
  }
  LOADED = '';
  const a = document.getElementById('st-activity');
  if (a && a.classList.contains('on')) load();
});

export { load, nameOf, rowHTML, short, showTx, wasmCalls };
