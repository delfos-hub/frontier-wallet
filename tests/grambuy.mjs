/* The buyer's side after paying (audit round 3, D).

   D1: the TON wallet's answer is not trusted. A buy whose answer was lost
   stays "paying" and is settled from the chain: the lock found open means
   paid, and only once the payment can no longer land (validUntil + 5 min) is
   it called off. D2: a take the offers service refuses is not swallowed: the
   buy says so, with the date the GRAM can come back. watchBuys() is lifted
   from the shipped gram.js and run against stubs for the chain and the Worker. */
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const src = fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8');
function lift(s, header){
  const i = s.indexOf(header);
  let d = 0;
  for (let k = s.indexOf('{', i); k < s.length; k++) {
    if (s[k] === '{') d += 1;
    else if (s[k] === '}') { d -= 1; if (!d) return s.slice(i, k + 1); }
  }
  throw new Error('not found: ' + header);
}
const NOW = 1_800_000_000, ID = '0:' + 'cc'.repeat(32), ME = 'terra1me';
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

async function run(buy, { lock, takes, takeRecord, clock = NOW, switchTo, lcd, relay, receipt, watchOnly }){
  const store = { [ID]: Object.assign({ offerId: 'o1', lunc: '100000000', gram: '1', timeout: NOW + 30 * 3600, created: NOW - 60 }, buy) };
  const notes = [], savedBy = []; let addrCalls = 0;
  const env = {
    WATCHING_BUYS: false, document: { hidden: false }, REFUSAL_FINAL_SEC: 120,
    buys: () => store, saveBuy: (id, v) => { store[id] = Object.assign({}, store[id], v); },
    readLock: async () => { if (lock instanceof Error) throw lock; return lock; }, now: () => clock, addrOf: () => (switchTo && addrCalls++ ? switchTo : ME),
    buysOf: a => (a === ME ? store : {}), saveBuyOf: (a, id, v) => { savedBy.push(a); if (a === ME) store[id] = Object.assign({}, store[id], v); },
    api: async (p) => {
      if (p === '/takes') { if (takes instanceof Error) throw takes; return {}; }   // takes undefined = accepted
      if (takeRecord instanceof Error) throw takeRecord;
      return takeRecord;
    },
    notify: n => notes.push(n), drawBuys: () => {}, sellerLockOk: async () => [], chime: () => {}, buzz: () => {}, load: () => {},
    // the claim's transaction (audit C015): given by the case, else not found
    getJSON: async u => (/\/cosmos\/tx\/v1beta1\/txs\?/.test(u) ? (receipt instanceof Error ? (() => { throw receipt; })() : { tx_responses: receipt ? [receipt] : [] }) : lcd ? { data: lcd } : {}),
    relayerUrl: () => '', human: x => String(x), CLAIM_MARGIN: 600, HANDOFF_ALLOWANCE: 60, CHAIN_SKEW: 0, canSign: () => !watchOnly, RECEIPT_EVERY: 300, RECEIPT_TRIES: 24, encodeURIComponent,
    NET: { tonApi: '', tonCodeHash: '', lcd: '', htlc: '' }, btoa: x => x, fetch: relay || (async () => ({ ok: true }))
  };
  const names = Object.keys(env);
  const helpers = ['function handoffLeft(', 'function selfClaimOpen(', 'function lateClaimText(', 'function relayerDownText(', 'function receiptOf(t){', 'async function claimReceipt(b){', 'function receiptFields(rc, me){', 'function needsReceipt(b){', 'async function readReceipt(me, id, b){'].map(h => lift(src, h)).join('\n');
  const consts = src.slice(src.indexOf('const watchClaimText = '), src.indexOf('function lateClaimText('));
  const f = new Function(...names, consts + helpers + '\n' + lift(src, 'async function watchBuys(){') + '\nreturn watchBuys;')(...names.map(k => env[k]));
  await f();
  return { b: store[ID], notes, savedBy };
}
const OPEN = { state: 'active', status: 'open' }, NONE = { state: 'uninit' };

group('a payment whose answer was lost is settled from the chain (D1)');
let r = await run({ stage: 'paying', validUntil: NOW + 300 }, { lock: OPEN });
ok('the lock found open means paid: the take is announced', r.b.stage === 'announced', r.b.stage);
r = await run({ stage: 'paying', validUntil: NOW - 60 }, { lock: NONE });
ok('no lock yet, payment could still land: the buy stays open', r.b.stage === 'paying', r.b.stage);
r = await run({ stage: 'paying', validUntil: NOW - 400 }, { lock: NONE });
ok('no lock once the payment can no longer land: called off', r.b.stage === 'cancelled', r.b.stage);
r = await run({ stage: 'sent', validUntil: NOW + 300 }, { lock: NONE });
ok('"sent" with the lock not visible yet is not called off early', r.b.stage === 'sent', r.b.stage);

group('a take the offers service refuses is shown, not swallowed (D2)');
const REFUSED = { lock: OPEN, takes: httpError(400, 'the offer has expired'), takeRecord: httpError(404, 'not found') };
r = await run({ stage: 'sent' }, REFUSED);
ok('a first refusal is not final: the Worker may not see the lock yet', r.b.stage === 'sent' && r.b.refusedAt === NOW, r.b.stage);
r = await run({ stage: 'sent', refusedAt: NOW - 60 }, REFUSED);
ok('still refused a minute later: still retried', r.b.stage === 'sent', r.b.stage);
r = await run({ stage: 'sent', refusedAt: NOW - 121 }, REFUSED);
ok('refused for 2 minutes: the buy says so, with the reason', r.b.stage === 'unanswered' && /refused this purchase: the offer has expired/.test(r.b.problem || ''), r.b.problem);
ok('and when the GRAM can come back', /Get my GRAM back/.test(r.b.problem || ''));
ok('the buyer is alerted', r.notes.some(n => /not accepted/.test(n.title)));
r = await run({ stage: 'sent', refusedAt: NOW - 30 }, { lock: OPEN, takes: undefined });
ok('the Worker\u2019s TON read catching up: announced, and the refusal forgotten', r.b.stage === 'announced' && r.b.refusedAt === null, r.b.stage);
r = await run({ stage: 'sent' }, { lock: OPEN, takes: httpError(400, 'TON lock is uninit'), takeRecord: httpError(404, 'not found') });
ok('Pablo\u2019s case: "TON lock is uninit" right after paying is retried, not final', r.b.stage === 'sent', r.b.stage);
r = await run({ stage: 'sent' }, { lock: OPEN, takes: httpError(503, 'busy'), takeRecord: httpError(404, 'not found') });
ok('a Worker that is down is retried, not taken as a refusal', r.b.stage === 'sent' && !r.b.refusedAt, r.b.stage);
r = await run({ stage: 'sent' }, { lock: OPEN, takes: httpError(409, 'already announced'), takeRecord: { taker_terra: ME, lunc: '100000000' } });
ok('a take already announced for this buyer counts as announced', r.b.stage === 'announced', r.b.stage);
r = await run({ stage: 'sent', refusedAt: NOW - 200 }, { lock: OPEN, takes: httpError(409, 'already announced'), takeRecord: { taker_terra: 'terra1other', lunc: '100000000' } });
ok('a take recorded for someone else is, in the end, a refusal for this buyer', r.b.stage === 'unanswered', r.b.stage);

group('a buy called off by the phone clock is read once more (review of #21)');
r = await run({ stage: 'cancelled', validUntil: NOW - 600 }, { lock: OPEN });
ok('the payment landed after all (chain time behind the phone): back to "sent"', r.b.stage === 'sent', r.b.stage);
r = await run({ stage: 'cancelled', validUntil: NOW - 600 }, { lock: NONE });
ok('nothing landed: stays cancelled', r.b.stage === 'cancelled', r.b.stage);

group('the secret is read back before any GRAM is asked for');
// the Pay handler itself, lifted from gram.js; storage either keeps writes or
// refuses them like a private window or a full disk does
async function pay(storageWorks, serverTime, holdUntil){
  let saved = {}; const sent = [], msgs = [];
  const LOCK = { raw: ID, address: 'EQlock', value: '1', stateInit: '', payload: '', codeHash: 'AB' };
  const env = {
    buyTerms: () => ({ o: { id: 'o1', price: '1', maker_ton: 'EQmaker' }, lunc: 100000000n, gram: 1n, tip: 1n }),
    addrOf: () => ME, say: (_, m) => msgs.push(m), bbSay: m => msgs.push(m), PAYING: false, relangForm: () => {}, amt: x => String(x), pausedMsg: x => String(x), needTerms: async () => true,
    loadTonConnect: async () => ({ wallet: {}, sendTransaction: async t => { sent.push(t); } }),
    tonAccount: () => ({ chain: '-3', address: 'EQme' }),
    NET: { tonChain: '-3', tonCode: '', tonCodeHash: 'ab', name: 'testnet' },
    POLICY: { answer_window_sec: 60, min_ton_left_sec: 60, tip_address: 'EQtip', min_tip: '7' }, POLICY_ERR: '', setPolicy: x => x,
    api: async (p) => p.startsWith('/holds/') ? { hold_until: holdUntil || 0 }
      : ({ live: true, price: '1', maker_ton: 'EQmaker', remaining_lunc: '1000000000', min_lunc: '1', expires: NOW + 99999, server_time: serverTime }),
    load: () => {}, human: x => String(x), now: () => NOW, sha256hex: async () => 'hash', takeRefOf: async () => 'ref', ANNOUNCE_SEC: 2100,
    tonRaw: x => x, buildLock: async () => LOCK, toHex: u => Buffer.from(u).toString('hex'),
    buys: () => JSON.parse(JSON.stringify(saved)), buysOf: () => JSON.parse(JSON.stringify(saved)),
    saveBuyOf: (a, id, v) => { const b = JSON.parse(JSON.stringify(saved)); b[id] = Object.assign(b[id] || {}, v); if (storageWorks) saved = b; return b[id]; },
    tipOf: (g, p) => (p && p.min_tip ? BigInt(p.min_tip) : 1n),
    saveBuy: (id, v) => { const b = JSON.parse(JSON.stringify(saved)); b[id] = Object.assign(b[id] || {}, v); if (storageWorks) saved = b; return b[id]; },
    drawBuys: () => {}, watchBuys: () => {}, buzz: () => {}, BUYING: null,
    $: () => ({ hidden: false })
  };
  const names = Object.keys(env);
  const head = "$('#gx-bb-pay').addEventListener('click', ";
  const body = lift(src.slice(src.indexOf(head) + head.length), 'async function(){');
  const f = new Function(...names, 'return ' + body + ';')(...names.map(k => env[k]));
  await f.call({ disabled: false });
  return { sent, msgs, saved };
}
let p = await pay(false);
ok('storage refusing the write: nothing is sent to the TON wallet', p.sent.length === 0, p.sent.length);
ok('and the buyer is told why', p.msgs.some(m => /could not save the swap details/.test(m)), p.msgs.join(' | '));
p = await pay(true);
ok('storage working: the payment is asked for as before', p.sent.length === 1, p.msgs.join(' | '));
ok('with the secret kept before it', p.saved[ID] && /^[0-9a-f]{64}$/.test(p.saved[ID].secret) && p.saved[ID].stage === 'sent');


// ---- R4-B1: the take is registered before paying, with the old flow as fallback ----
const b1At = src.indexOf("$('#gx-bb-pay').addEventListener('click'");
const b1 = src.slice(b1At, src.indexOf('/* ---------- my buys', b1At));
ok('R4-B1: the intent is signed and sent after the secret is kept and before the TON wallet opens',
  b1.indexOf("api('/intents'") > b1.indexOf('kept.secret !== toHex(secret)') && b1.indexOf("api('/intents'") < b1.indexOf('tc.sendTransaction('));
ok('R4-B1: only intents_full and rate_limited fall back to the old flow; any other 429 stops before paying',
  /if \(!\(e && \(e\.code === 'intents_full' \|\| e\.code === 'rate_limited'\)\)\) \{[^]*?saveBuy(?:Of\(me, |\()id, \{ stage: 'cancelled' \}\);[^]*?return;/.test(b1) &&
  !/e\.status === 429/.test(b1));
ok('R4-B1: any other refusal stops before any GRAM moves', /stage: 'cancelled'[^]*?Nothing was paid\.[^]*?return;/.test(b1));
ok('R4-B1: without intents on the Worker or a key to sign, the old flow', /if \(policy\.intent_ttl_sec && S\.MNEMONIC\)/.test(b1));
ok('R4-B1: the error code reaches the wallet', /if \(d\.code\) e\.code = String\(d\.code\)/.test(src));

ok('R4 (5): the self-claim sends nothing to the LCD before the consent (no feeFor with the secret)',
  /const fee = Math\.floor\(CLAIM_FEE_MAX \/ 1\.25\);/.test(src) && !/const fee = await feeFor\(\[step\]\);\n    await consent\('Claim your LUNC'/.test(src));


group('an unanswered buy is still read while its TON lock runs (audit C1)');
r = await run({ stage: 'unanswered' }, { lock: OPEN, takeRecord: { status: 'locked', terra_lock_id: '7', taker_terra: ME, lunc: '100000000' } });
ok('the seller answered late: the buy goes on to claiming', r.b.stage === 'claiming' && r.b.terraLockId === 7, r.b.stage);
r = await run({ stage: 'unanswered', terraLockId: 7 }, { lock: OPEN, takeRecord: { status: 'locked', terra_lock_id: '7', taker_terra: ME } });
ok('the Terra lock that already expired for this buy is not taken again', r.b.stage === 'unanswered', r.b.stage);
r = await run({ stage: 'unanswered', problem: 'refused' }, { lock: OPEN, takeRecord: { status: 'pending', taker_terra: ME } });
ok('a refused announcement promoted later goes back to announced', r.b.stage === 'announced' && !r.b.problem, r.b.stage);
r = await run({ stage: 'unanswered', timeout: NOW - 1 }, { lock: OPEN, takeRecord: { status: 'locked', terra_lock_id: '7', taker_terra: ME } });
ok('past the TON timeout it is not read: the refund is the way out', r.b.stage === 'unanswered', r.b.stage);
r = await run({ stage: 'unanswered', lookedAt: NOW - 30 }, { lock: OPEN, takeRecord: { status: 'locked', terra_lock_id: '7', taker_terra: ME } });
ok('read at most once a minute', r.b.stage === 'unanswered', r.b.stage);


group('a switched wallet, the fee, stage-only records (audit C8, C6)');
r = await run({ stage: 'paying', validUntil: NOW + 300 }, { lock: OPEN, switchTo: 'terra1other' });
ok('a round that sees the wallet switched still writes to the wallet that made the buy', r.savedBy.length && r.savedBy.every(a => a === ME), r.savedBy.join(','));
p = await pay(true);
ok('the fee comes from the rules loaded right before paying', p.saved[ID] && p.saved[ID].tip === '7', p.saved[ID] && p.saved[ID].tip);
{
  const store = {}, key = id => id;
  const saveBuyOf = new Function('localStorage', 'gkOf', lift(src, 'function buysOf(a){') + '\n' + lift(src, 'function saveBuyOf(a, id, v){') + '\nreturn saveBuyOf;')(
    { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } }, (kind, a) => kind + ':' + a);
  ok('a record holding only a stage is never created', saveBuyOf('terra1me', 'x', { stage: 'claiming' }) === null && !store['buys:terra1me']);
}


group('smaller items: odd TON answers, a withheld secret, the clock (audit C5, B10, C4)');
r = await run({ stage: 'paying', validUntil: NOW + 300 }, { lock: { state: 'active', status: 'unfunded' } });
ok('an unfunded answer is shown, not taken as a finished purchase', r.b.stage === 'paying' && /unfunded/.test(r.b.problem || ''), r.b.stage);
r = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab' }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + 3600 },
  relay: async () => ({ ok: true, json: async () => ({ withheld: true }) }) });
ok('a pair the relayer kept back is said on the buy', /kept the secret back/.test(r.b.problem || ''), r.b.problem);
ok('the relayer answered: the pair is marked handed', r.b.handed === true);
// audit C011: no first handoff the relayer would refuse for time (the harness margin is 600, the allowance 60)
{
  let posts = 0;
  const count = async () => { posts++; return { ok: true, json: async () => ({}) }; };
  r = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab' }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + 660 }, relay: count });
  ok('660 s left (margin + allowance): the secret is not sent, the buyer is told to claim', posts === 0 && /claim the LUNC yourself now/.test(r.b.problem || '') && !r.b.handed, r.b.problem);
  r = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab' }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + 661 }, relay: count });
  ok('661 s left: handed over', posts === 1 && r.b.handed === true);
  // C011-03: published before, the wallet restarts at the threshold: re-sent, the relayer answers from its store
  r = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab', handed: true }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + 300 }, relay: count });
  ok('a pair already handed over: re-sent near the end, same lock, no new problem', posts === 2 && r.b.terraLockId === 7 && !/claim the LUNC yourself now/.test(r.b.problem || ''));
  // DEC13 (21 Dec 2026): "claim yourself" only while the button is offered, half the margin (300 s here)
  const TON_END = NOW + 20 * 3600;
  for (const [left, self] of [[400, true], [301, true], [300, false], [299, false], [120, false]]) {
    r = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab', timeout: TON_END }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + left }, relay: count });
    const p = r.b.problem || '';
    ok(`DEC13: ${left} s left on the Terra lock: ${self ? 'claim yourself' : 'no "claim yourself", the GRAM comes back after the TON lock'}`,
      self ? /claim the LUNC yourself now/.test(p) : (!/yourself/.test(p) && /can no longer|too soon to claim the LUNC safely/.test(p) && /Your GRAM comes back after the TON lock ends \(/.test(p) && /Get my GRAM back/.test(p) && p.includes(new Date(TON_END * 1000).toLocaleString())), p);
  }
  ok('DEC13: no secret sent in any of these', posts === 2);
  r = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab', handed: true, timeout: TON_END }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + 200 },
    relay: async () => ({ ok: true, json: async () => ({ withheld: true }) }) });
  for (const [left, self] of [[400, true], [200, false]]) {
    const u = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab', handed: true, timeout: TON_END }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + left }, relay: async () => { throw new Error('down'); } });
    const p = u.b.problem || '';
    ok(`DEC13: the relayer unreachable with ${left} s left: ${self ? 'claim when the button appears' : 'too late to claim, when the GRAM comes back'}`,
      self ? /when the button appears/.test(p) : !/button appears/.test(p) && /too late to claim/.test(p) && /GRAM comes back/.test(p), p);
  }
  // #119 review: a watch-only wallet has no button at any time, so it is never told to press it
  for (const [what, relay, extra] of [['not handed over', count, {}], ['the relayer unreachable', async () => { throw new Error('down'); }, { handed: true }]]) {
    const u = await run({ stage: 'claiming', terraLockId: 7, secret: 'ab', timeout: TON_END, ...extra }, { lock: OPEN, lcd: { status: 'open', timeout: NOW + 400 }, relay, watchOnly: true });
    const p = u.b.problem || '';
    ok(`DEC13: watch-only with 400 s left, ${what}: no "claim yourself", how to claim, by when, and when the GRAM comes back`,
      !/yourself/.test(p) && /watch-only here/.test(p) && p.includes(new Date((NOW + 100) * 1000).toLocaleString()) && p.includes(new Date(TON_END * 1000).toLocaleString()), p);
  }
  // #119 review 2: the instruction and the button come from the same check at every drawing, a round that cannot read the lock included (mainnet margin)
  {
    const NOW0 = 1797000000, END = NOW0 + 31 * 60, TON = NOW0 + 20 * 3600;
    const steps = async (buy, canSign, downRelay) => {
      let clock = NOW0, lcd = null;
      const st = { [ID]: Object.assign({ stage: 'claiming', terraLockId: 7, secret: 'ab', timeout: TON, since: NOW0 - 600, lunc: '10', gram: '5' }, buy) };
      const env = { WATCHING_BUYS: false, document: { hidden: false }, REFUSAL_FINAL_SEC: 120, now: () => clock, addrOf: () => ME, buysOf: () => st,
        saveBuyOf: (a, id, v) => { st[id] = Object.assign({}, st[id], v); }, saveBuy: () => {}, readLock: async () => OPEN, api: async () => ({}), notify: () => {}, drawBuys: () => {},
        sellerLockOk: async () => [], chime: () => {}, buzz: () => {}, load: () => {}, getJSON: async () => { if (lcd instanceof Error) throw lcd; return lcd; },
        relayerUrl: () => 'https://relayer.test', human: x => String(x), CLAIM_MARGIN: 3600, HANDOFF_ALLOWANCE: 60, CHAIN_SKEW: 0, canSign: () => canSign, CLAIM_FEE_MAX: 1, BAL: null, inDoubt: () => false, TIME_TEXT: '', chainSkew: async () => 0,
        NET: { name: 'mainnet', chain: 'columbus-5', tonApi: '', tonCodeHash: '', lcd: '', htlc: '' }, btoa: x => x, esc: x => String(x), fetch: async () => { if (downRelay) throw new Error('down'); throw new Error('not to be called'); } };
      const code = src.slice(src.indexOf('const watchClaimText = '), src.indexOf('function lateClaimText(')) +
        ['function handoffLeft(', 'function selfClaimOpen(', 'function lateClaimText(', 'function relayerDownText(', 'function problemOf(', 'function problemHtml(', 'function selfClaimBtn(', 'async function watchBuys(){'].map(h => lift(src, h)).join('\n');
      const M = new Function(...Object.keys(env), code + '\nreturn { watchBuys, card: b => problemHtml(ID_, b) + selfClaimBtn(ID_, b) };'.replace(/ID_/g, JSON.stringify(ID)))(...Object.values(env));
      const at = async (min, answer) => { clock = END - min * 60; lcd = answer; await M.watchBuys(); const h = M.card(st[ID]); return { text: h, asks: /claim the LUNC yourself (now|when)/.test(h), button: /gx-selfclaim/.test(h), unsure: /still needs confirmation/.test(h) }; };
      const good = { data: { status: 'open', timeout: END } };
      return [await at(31, good), await at(29, new Error('lcd')), await at(29, good), await at(29, {})];
    };
    for (const [what, buy, down] of [['not handed over', {}, false], ['the relayer unreachable', { handed: true }, true]]) {
      const [a, b, c, d] = await steps(buy, true, down);
      ok('mainnet, ' + what + ', 31 min: instruction and button', a.asks && a.button && !a.unsure, a.text);
      ok('29 min and the lock cannot be read: neither, and it says so', !b.asks && !b.button && b.unsure && /GRAM comes back/.test(b.text), b.text);
      ok('29 min, read again: neither, nothing left to confirm', !c.asks && !c.button && !c.unsure && /GRAM comes back/.test(c.text), c.text);
      ok('an answer with no lock in it counts as not read', !d.asks && !d.button && d.unsure, d.text);
    }
    const old = await steps({ problem: 'The seller\u2019s lock ends too soon for the relayer to claim in time. The secret stays here: claim the LUNC yourself now.', terraTimeout: END }, true, false);
    ok('a buy saved by the version before follows too', !old[1].asks && !old[1].button, old[1].text);
    const watch = await steps({}, false, false);
    ok('watch-only: no instruction to press a button at any step', watch.every(x => !/yourself/.test(x.text) && !x.button), watch.map(x => x.text).join(' | '));
  }
  // Nans's two cases on mainnet timings (margin 3600)
  {
    const mk = (watch, left) => new Function('now', 'CLAIM_MARGIN', 'CHAIN_SKEW', 'canSign', lift(src, 'function selfClaimOpen(') + '\n' + src.slice(src.indexOf('const watchClaimText = '), src.indexOf('function lateClaimText(')) + lift(src, 'function lateClaimText(') +
      '\nreturn lateClaimText;')(() => NOW, 3600, 0, () => !watch)({ timeout: TON_END }, NOW + left, false);
    ok('mainnet, 40 min left: a wallet with its key claims, a watch-only one is not told to', /claim the LUNC yourself now/.test(mk(false, 2400)) && !/yourself/.test(mk(true, 2400)));
    ok('mainnet, 20 min left: nobody is told to', !/yourself/.test(mk(false, 1200)) && !/yourself|import/.test(mk(true, 1200)));
  }
  ok('DEC13: a secret the relayer kept back with 200 s left: no "claim yourself" either', !/yourself/.test(r.b.problem || '') && /Get my GRAM back/.test(r.b.problem || ''), r.b.problem);
}
{
  const g = (margin, allowance) => new Function('now', 'CLAIM_MARGIN', 'HANDOFF_ALLOWANCE', lift(src, 'function handoffLeft(') + '\nreturn handoffLeft;')(() => NOW, margin, allowance);
  const rows = [];
  for (const margin of [300, 3600]) for (const left of [margin - 1, margin, margin + 1]) rows.push([margin, left, g(margin, 0)(NOW + left), !(NOW + left <= NOW + margin)]);
  ok('the six boundary points (no allowance): the wallet decides as the relayer (core.mjs: timeout <= now + margin refused)', rows.every(x => x[2] === x[3]) && rows.map(x => x[2]).join() === 'false,false,true,false,false,true', JSON.stringify(rows));
}
p = await pay(true, NOW - 3600);
ok('a device clock an hour off stops the buy before paying', p.sent.length === 0 && p.msgs.some(m => /clock is 60 min off/.test(m)), p.msgs.join(' | '));
p = await pay(true, NOW - 30);
ok('a clock within 5 min pays as before', p.sent.length === 1, p.msgs.join(' | '));
p = await pay(true, NOW, NOW + 86400);
ok('a held buyer is stopped before paying, in any flow', p.sent.length === 0 && p.msgs.some(m => /can buy again from/.test(m)), p.msgs.join(' | '));
p = await pay(true, NOW, NOW - 60);
ok('a hold that has passed does not stop the buy', p.sent.length === 1, p.msgs.join(' | '));
p = await pay(true, NOW - 420);
ok('a clock 7 min off stops the buy: the TON wallet would refuse it anyway (validUntil 6 min)', p.sent.length === 0 && p.msgs.some(m => /clock is 7 min off/.test(m)), p.msgs.join(' | '));

group('audit C014: the seller is reported paid only from TON');
{
  const LCD_CLAIMED = { status: 'claimed', timeout: NOW + 3600 };
  // F09-28: Terra says claimed, nothing read on TON yet
  let r = await run({ stage: 'claiming', terraLockId: 5, gram: '1000' }, { lcd: LCD_CLAIMED, lock: OPEN });
  ok('Terra claimed: the buy is done, the seller not reported paid', r.b.stage === 'done' && r.b.sellerPaid == null, JSON.stringify(r.b));
  ok('the note says the LUNC arrived, and the GRAM is still to be confirmed', r.notes.length === 1 && /confirms it from TON/.test(r.notes[0].text) && !/seller got/.test(r.notes[0].text), JSON.stringify(r.notes));
  // the TON lock still open: keeps watching
  r = await run({ stage: 'done', gram: '1000' }, { lock: { state: 'active', status: 'open', amount: 1000n } });
  ok('TON still open: still pending, no confirmation', r.b.sellerPaid == null && r.notes.length === 0);
  // claimed on TON with the deal's GRAM, read twice
  const done = { stage: 'done', gram: '1000' };
  r = await run(done, { lock: { state: 'active', status: 'claimed', amount: 1000n } });
  ok('claimed on TON with the deal\u2019s GRAM: seller paid, one confirmation', r.b.sellerPaid === true && r.notes.length === 1 && /seller got the GRAM/.test(r.notes[0].title), JSON.stringify(r.notes));
  r = await run(Object.assign({}, done, { sellerPaid: true }), { lock: { state: 'active', status: 'claimed', amount: 1000n } });
  ok('the same receipt again: no second confirmation', r.notes.length === 0);
  // a TON return, a short claim, a foreign lock
  r = await run(done, { lock: { state: 'active', status: 'refunded', amount: 1000n } });
  ok('TON refunded: no seller credit, a visible follow-up and one warning', r.b.sellerPaid === false && /not paid/.test(r.b.problem || '') && r.notes.length === 1 && !/seller got/.test(r.notes[0].title), r.b.problem);
  r = await run(done, { lock: { state: 'active', status: 'claimed', amount: 999n } });
  ok('claimed with less GRAM: no seller credit, one warning', r.b.sellerPaid === false && r.notes.length === 1 && !/seller got/.test(r.notes[0].title));
  r = await run(done, { lock: { state: 'active', foreignCode: true } });
  ok('a lock with other code: nothing claimed for the seller, still pending', r.b.sellerPaid == null && r.notes.length === 0);
  // a day past the TON timeout, and the read still gives no claim or refund
  for (const [what, lock] of [['the lock still open', { state: 'active', status: 'open', amount: 1000n }], ['the lock unreadable', new Error('toncenter 502')], ['a lock with other code', { state: 'active', foreignCode: true }]]) {
    r = await run(Object.assign({}, done, { timeout: NOW - 90000 }), { lock });
    ok('a day past the TON timeout, ' + what + ': watching stops, marked unconfirmed, not paid', r.b.sellerPaid === 'unconfirmed' && r.notes.length === 0, JSON.stringify(r.b));
  }
  // #106 review 3: the lock is read before anything is marked
  r = await run(Object.assign({}, done, { timeout: NOW - 2 * 86400 }), { lock: { state: 'active', status: 'claimed', amount: 1000n } });
  ok('#106 review 3: first round two days late, the lock claimed: seller paid, one confirmation', r.b.sellerPaid === true && r.notes.length === 1 && /seller got the GRAM/.test(r.notes[0].title), JSON.stringify(r.b));
  r = await run(Object.assign({}, done, { timeout: NOW - 2 * 86400 }), { lock: { state: 'active', status: 'refunded', amount: 1000n } });
  ok('#106 review 3: first round two days late, the lock refunded: not paid, one warning', r.b.sellerPaid === false && r.notes.length === 1 && /not paid/.test(r.notes[0].title), JSON.stringify(r.b));
  r = await run(Object.assign({}, done, { timeout: NOW - 30 * 86400 }), { lock: { state: 'active', status: 'claimed', amount: 1000n } });
  ok('#106 review 3: a buy done before this version, a month past its timeout: read, seller paid', r.b.sellerPaid === true && r.notes.length === 1, JSON.stringify(r.b));
  r = await run(Object.assign({}, done, { timeout: NOW - 90000, sellerPaid: 'unconfirmed' }), { lock: { state: 'active', status: 'claimed', amount: 1000n } });
  ok('unconfirmed: not watched again', r.b.sellerPaid === 'unconfirmed' && r.notes.length === 0);
}

group('#106 review: an adverse TON result after the buyer closed the card');
{
  const done = { stage: 'done', gram: '1000', seen: true };                   // the card was dismissed
  for (const [name, lock] of [['a TON refund', { state: 'active', status: 'refunded', amount: 1000n }], ['a claim for less', { state: 'active', status: 'claimed', amount: 999n }]]) {
    let r = await run(done, { lock });
    ok(name + ': the card comes back', r.b.seen === false && r.b.sellerPaid === false, JSON.stringify(r.b));
    ok(name + ': the buyer is told once', r.notes.length === 1 && /seller was not paid/.test(r.notes[0].title) && /^gram:sellernotpaid:/.test(r.notes[0].key), JSON.stringify(r.notes));
    r = await run(Object.assign({}, done, { sellerPaid: false, seen: false }), { lock });
    ok(name + ': read again, no second warning', r.notes.length === 0);
  }
  const ok1 = await run(done, { lock: { state: 'active', status: 'claimed', amount: 1000n } });
  ok('a good TON claim after the card was closed: the confirmation, the card stays closed', ok1.b.sellerPaid === true && ok1.b.seen === true && ok1.notes.length === 1);
}
group('#106 review: a TON result read for wallet A, with wallet B opened meanwhile');
{
  // the shipped notify.js queue, with a stub page: a card is "shown" when it
  // is put on screen, and only the wallet that is open can see one
  const nsrc = fs.readFileSync(path.join(SRC, 'notify.js'), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export \{[^}]*\};?\s*$/m, 'return { notify, done };');
  function notifier(){
    const on = {}, els = {}, shown = [];
    const el = id => els[id] || (els[id] = { hidden: true, textContent: '', innerHTML: '', className: '', appendChild(){}, addEventListener(){} });
    const document = { addEventListener: (t, f) => { on[t] = f; }, querySelector: () => null, createElement: () => el('x' + Math.random()) };
    const $ = sel => el(sel);
    const buzz = () => { shown.push({ title: el('#nt-title').textContent, wallet: OPEN }); };
    let OPEN = '';
    const m = new Function('document', 'window', '$', 'buzz', 'iconHTML', 'paintIcons', 'setInterval', 'clearInterval', nsrc)(
      document, {}, $, buzz, () => '', () => {}, () => 1, () => {});
    const open = addr => { OPEN = addr; on['frontier:wallet']({ detail: { addr } }); };
    // the user closes the card on screen (its OK button)
    const close = () => m.done();
    return { notify: m.notify, open, shown, close, card: el('#nt-card') };
  }
  async function delayed(lock){
    const N = notifier();
    N.open(ME);
    const store = { [ID]: { offerId: 'o1', lunc: '100000000', gram: '1000', timeout: NOW + 30 * 3600, created: NOW - 60, stage: 'done', seen: true } };
    let open = ME, release;
    const gate = new Promise(r => { release = r; });
    const env = {
      WATCHING_BUYS: false, document: { hidden: false }, REFUSAL_FINAL_SEC: 120,
      buys: () => store, saveBuy: () => {}, now: () => NOW, addrOf: () => open,
      readLock: async () => { await gate; return lock; },
      buysOf: a => (a === ME ? store : {}), saveBuyOf: (a, id, v) => { if (a === ME) store[id] = Object.assign({}, store[id], v); },
      api: async () => ({}), notify: N.notify, drawBuys: () => {}, sellerLockOk: async () => [], chime: () => {}, buzz: () => {}, load: () => {},
      getJSON: async () => ({}), relayerUrl: () => '', human: x => String(x), CLAIM_MARGIN: 600,
      NET: { tonApi: '', tonCodeHash: '', lcd: '', htlc: '' }, btoa: x => x, fetch: async () => ({ ok: true })
    };
    const names = Object.keys(env);
    const helpers = ['function receiptOf(t){', 'async function claimReceipt(b){', 'function receiptFields(rc, me){', 'function needsReceipt(b){', 'async function readReceipt(me, id, b){'].map(h => lift(src, h)).join('\n');
  const f = new Function(...names, helpers + '\n' + lift(src, 'async function watchBuys(){') + '\nreturn watchBuys;')(...names.map(k => env[k]));
    const round = f();
    open = 'terra1bee'; N.open('terra1bee');                                  // B opened before TON answers
    release(); await round;
    const onB = N.shown.slice();
    N.open(ME);                                                               // back to A
    const onA = N.shown.length - onB.length;
    N.close(); N.open('terra1bee'); N.open(ME);                               // B and A once more
    return { onB, onA, total: N.shown.length, b: store[ID] };
  }
  for (const [name, lock, title] of [
    ['a good TON claim', { state: 'active', status: 'claimed', amount: 1000n }, /seller got the GRAM/],
    ['a TON refund', { state: 'active', status: 'refunded', amount: 1000n }, /seller was not paid/],
    ['a claim for less', { state: 'active', status: 'claimed', amount: 999n }, /seller was not paid/]]) {
    const r = await delayed(lock);
    ok(name + ': saved on A\u2019s buy', name === 'a good TON claim' ? r.b.sellerPaid === true : r.b.sellerPaid === false, JSON.stringify(r.b));
    ok(name + ': B sees no notification', r.onB.length === 0, JSON.stringify(r.onB));
    ok(name + ': A gets it once when reopened', r.onA === 1 && r.total === 1, r.onA + ' / ' + r.total);
  }
}

group('audit C015: who paid the Terra gas of the claim, from its receipt');
{
  const humanReal = (v, d) => { const x = BigInt(v), u = 10n ** BigInt(d); const f = (x % u).toString().padStart(d, '0').replace(/0+$/, ''); return (x / u).toString() + (f ? '.' + f : ''); };
  const gasLine = new Function('human', 'BigInt', lift(src, 'function gasLine(b){') + '\nreturn gasLine;')(humanReal, BigInt);
  const tx = (signer, fee, payer) => ({ txhash: 'CLAIMTX', code: 0, tx: { body: { messages: [{ sender: signer }] }, auth_info: { fee: Object.assign({ amount: [{ denom: 'uluna', amount: fee }] }, payer ? { payer } : {}) } } });
  const LCD_CLAIMED = { status: 'claimed', timeout: NOW + 3600 };
  // the relayer claimed: its receipt names it as the payer
  let r = await run({ stage: 'claiming', terraLockId: 7 }, { lock: OPEN, lcd: LCD_CLAIMED, receipt: tx('terra1relayerxxxxxxxxxxxxxxxx', '7000000') });
  ok('relay-paid: route and payer from the receipt', r.b.stage === 'done' && r.b.claimRoute === 'relay' && r.b.claimPayer === 'terra1relayerxxxxxxxxxxxxxxxx' && r.b.claimFee === '7000000', JSON.stringify(r.b));
  let line = gasLine(r.b);
  ok('the card gives the relayer the gas, and calls nothing free', /relayer paid the Terra gas/.test(line) && !/free|no gas/i.test(line), line);
  // the buyer's own claim: the cost in LUNC is the receipt's uluna
  r = await run({ stage: 'done', terraLockId: 7, claimRoute: 'self', claimFeeCeiling: '11330000', sellerPaid: true }, { lock: OPEN, receipt: tx(ME, '9876543') });
  ok('direct claim: the fee from the receipt', r.b.claimRoute === 'self' && r.b.claimFee === '9876543', JSON.stringify(r.b));
  line = gasLine(r.b);
  ok('the card: 9.876543 LUNC paid, the ceiling apart, nothing free', /You paid 9\.876543 LUNC of Terra gas/.test(line) && /ceiling shown was 11\.33 LUNC/.test(line) && !/free|no gas/i.test(line), line);
  // an older record: no route, the receipt not readable yet
  const old = { stage: 'done', terraLockId: 7, sellerPaid: true };
  r = await run(old, { lock: OPEN, receipt: new Error('LCD down') });
  ok('an older claim, its receipt unreadable: still pending, a try counted', r.b.claimRoute == null && r.b.receiptTries === 1, JSON.stringify(r.b));
  line = gasLine(r.b);
  ok('and the card claims no zero cost', /pending/.test(line) && !/free|no gas/i.test(line), line);
  r = await run(r.b, { lock: OPEN, receipt: tx('terra1relayerxxxxxxxxxxxxxxxx', '6500000') });
  ok('the next look inside five minutes does not read again', r.b.claimRoute == null && r.b.receiptTries === 1);
  r = await run(r.b, { lock: OPEN, clock: NOW + 301, receipt: tx('terra1relayerxxxxxxxxxxxxxxxx', '6500000') });
  ok('after the wallet restarts and five minutes: read, relay-paid', r.b.claimRoute === 'relay' && r.b.claimFee === '6500000', JSON.stringify(r.b));
  // the buyer's own claim, its receipt not read yet: pending, with the ceiling
  line = gasLine({ claimRoute: 'self', claimFeeCeiling: '11330000' });
  ok('own claim before its receipt: pending, at most the ceiling', /pending until its receipt is read, at most 11\.33 LUNC/.test(line), line);
  ok('the hero no longer says "no gas of your own"', !/with no gas of your own/.test(src));
}
report();
