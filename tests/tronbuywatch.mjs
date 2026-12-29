/* The buyer's purchases on the USDT on Tron swap (assets/js/tron-buy.js), run
   as shipped with its imports replaced: once the Tron lock has ended, getting
   the USDT back is offered from the saved terms and the chain, whatever the
   offers service answers, and a refund that failed or never landed is offered
   again, also after a restart (and from a record of the previous version);
   a purchase that never reached the offers service still gets its refund;
   the seller's USDT is reported only once Tron confirms it.

       node tests/tronbuywatch.mjs
*/
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';
import { pauseWords } from './pausewords.mjs';
import { parse, translator } from './minidom.mjs';

const SRC = path.resolve('assets/js');
const src = fs.readFileSync(path.join(SRC, 'tron-buy.js'), 'utf8');
const REAL_TX = await import(pathToFileURL(path.join(SRC, 'tron-tx.js')).href);
const { formatRaw: REAL_FORMAT } = await import(pathToFileURL(path.join(SRC, 'amount.js')).href);
const REAL_HTLC = await import(pathToFileURL(path.join(SRC, 'tron-htlc.js')).href);
const A = 'terra1' + 'a'.repeat(38);
const BUYER_TRON = 'TLJpMBDgaXN7XufujoNFEwB4kjfKQgoM4N', MY_TRON = 'TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWD';
const FEE_TO = 'TKsU8iuie9RWvysdNEmPbXH4c5L9ozzJLp', RELAYER = 'TG8HLGQcipX7tYXf5hDFf2oCazjFahTrBp', HTLC = 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1', HTLC_NEW = 'TKeWhoPXSVtkcbYNGVevhk2zuQ72qj7j1j';
const ID = 'f8e4f2127e39875b9d8b96151dbdee8742c065a67d7a7afbaa512bfc5b19ff84';
// one time for the whole suite, moved only by the tests: the limits checked here
// are one second wide, and a real clock can pass a second inside a test
let clockMs = Math.floor(Date.now() / 1000) * 1000;
Date.now = () => clockMs;
const t0 = () => Math.floor(Date.now() / 1000);
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const KEY = 'fw:tron:buys:testnet:' + A;

const terms = timeout => ({ hash: 'ab'.repeat(32), amount: '381', fee: '1000000', network_fee: '13960000', timeout,
  taker_ref: 'cd'.repeat(32), recipient: MY_TRON, refund_to: BUYER_TRON, fee_to: FEE_TO, relayer: RELAYER });
const record = (stage, timeout, extra = {}) => ({ [ID]: Object.assign({ created: t0() - 5000, stage, lunc: '10000000', usdt: '381',
  fee: '1000000', secret: 'ee'.repeat(32), terms: terms(timeout) }, extra) });

// a lock is over once its time has come and is known (clock.js, tests/clock.mjs)
const past = env => t => (env.now ? env.now() : Math.floor(Date.now() / 1000)) >= Number(t) && !(env.doubt && env.doubt(t));
function load(env){
  const store = env.store || new Map([[KEY.replace('testnet', env.net || 'testnet'), JSON.stringify(env.buys)]]);
  const localStorage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)) };
  const els = new Map();
  const el = id => {
    if (!els.has(id)) els.set(id, { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, dataset: {}, addEventListener(n, f){ if (id === 'tr-bb-lunc' && n === 'input') env.input = f; if (n === 'click') this.click = f; }, classList: { add(){}, remove(){}, toggle(){}, contains: () => false }, scrollIntoView(){} });
    return els.get(id);
  };
  const calls = [], notes = [];
  const TX = Object.assign({}, REAL_TX, {
    // a node-built transaction (TronWeb-encoded raw data); the screen moves its expiration
    buildCall: async (net, spec) => { if (env.built) env.built(spec); calls.push(['build', spec.sig, spec.contract]); return { txID: 'fd657a0cdb3ed40eb6310f099cf74b5d26afa3745623f678d179a470f0fd2722', raw_data: { expiration: 1796914000000 }, raw_data_hex: '0a021a2b22080123456789abcdef4080e1ae83a6345aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a1541aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa121541bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2244a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000123470a08cab83a634900180a3c347' }; },
    broadcast: env.broadcast || (async (net, s) => { calls.push(['broadcast']); return s.txID; }),
    waitReceipt: env.waitReceipt || (async () => ({ ok: true, result: 'SUCCESS' })),
    receipt: env.receipt || (async () => null),
    usdtBalance: async () => 10n ** 12n, trxBalance: env.trxBalance || (async () => 10n ** 12n), usdtAllowance: env.allowance || (async () => 0n),
  });
  const wallet = { kind: 'walletconnect', name: 'TronLink', address: BUYER_TRON,
    sign: async tx => { if (env.sign) await env.sign(tx); return Object.assign({}, tx, { signature: ['s'] }); } };
  const deps = {
    now: env.now || (() => Math.floor(Date.now() / 1000)), doubt: env.doubt || (() => false), unsure: env.unsure || (() => false), UNSURE_TEXT: 'not certain', alone: env.alone || (() => false), ALONE_TEXT: 'one chain only', heldText: w => w, newRef: () => {}, readRef: async () => {}, heldBy: l => ((env.unsure || (() => false))(l) ? 'not certain' : (env.alone || (() => false))(l) ? 'one chain only' : ''), clockHeld: c => c + '. Nothing was signed.', passed: env.passed || past(env), lockOver: env.lockOver || env.passed || past(env), provenOver: env.provenOver || (async t => (env.passed || past(env))(t)), NOT_OVER: 'not over yet', chainSkew: env.chainSkew || (async () => 0), dealRange: REAL_HTLC.dealRange,
    getJSON: env.getJSON || (async () => ({ data: {} })), iconHTML: () => '', paintIcons: () => {},
    GRAM_NET: { name: env.net || 'testnet', chain: 'rebel-2', lcd: 'L', htlc: 'terra1htlc', policy: { answer_window_sec: 900 },
      tron: Object.assign({ api: 'https://nile.test', htlc: HTLC_NEW, htlc_before: HTLC, usdt: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf' }, env.tron) },
    $: s => el(s.replace('#', '')), buzz: () => {}, report_: () => {},
    S: env.S || { ADDR: A, SAVED: { blob: 'x', addr: A } },
    sendSwap: env.sendSwap || (async () => ({})), signArbitrary: async () => ({}), toRaw: env.toRaw || (() => (env.form ? '10' : '0')), notify: n => { notes.push(n); if (env.notify) env.notify(n); }, dismiss: k => (env.gone || []).push(...[].concat(k)),
    currentLang: () => env.lang || 'en', formatRaw: env.formatRaw || (r => String(r)),
    // the buyer's own buys from the service (audit C020/C036): none unless the case gives some
    api: async (p, b) => { if (/^\/tron\/takes\?taker=/.test(p)) { if (env.buysList) return env.buysList(p); return { buys: [] }; } if (!env.api) throw new Error('no api in this test'); return env.api(p, b); }, consent: env.consent || (async () => null), say: (sel, text) => { el(sel.replace('#', '')).textContent = text; }, human: env.human || (r => String(r)), left: s => s + 's', esc: x => String(x),
    needTerms: async () => true, relayerUrl: () => 'https://relayer.test', terraPolicy: async () => env.terra || {}, taxBpsFor: async () => { if (env.tax === 'down') throw new Error('tax not read'); return env.tax || 0; },
    pausedMsg: pauseWords().pausedMsg, pairNotice: pauseWords((id, t) => { el(id.replace('#', '')).textContent = t || ''; }).pairNotice, LABS: false, clockProblem: env.clockProblem || (async () => ''), feeFor: async () => null, feeLine: () => [],
    pinTronPolicy: env.pin || (() => ({})), lockState: env.lockState, solidLockState: env.solidLockState || env.lockState, tronLockIdOf: env.lockIdOf || REAL_HTLC.lockIdOf, tronTakeRefOf: REAL_HTLC.takeRefOf, usdtFor: env.usdtFor || (() => 0n), tronFeeFor: env.tronFeeFor || (() => 0n), tronHexOf: async () => null,
    TX, TW: { current: () => wallet, onChange(){}, restoreWalletConnect: async () => null },
    localStorage, document: { addEventListener(n, f){ (env.heard = env.heard || {})[n] = f; }, dispatchEvent(){} }, setInterval: env.setInterval || (() => 0), clearInterval: () => {}, setTimeout: f => { (env.later = env.later || []).push(f); return 0; },
    navigator: env.navigator || {}, fetch: env.fetch || (async () => { throw new Error('no fetch in this test'); }), crypto: globalThis.crypto, CustomEvent: class { constructor(t, d){ this.type = t; this.detail = d && d.detail; } }
  };
  // no Tron wallet connected (audit C025)
  if (env.noWallet) deps.TW = Object.assign({}, deps.TW, { current: () => null });
  if (env.tw) deps.TW = Object.assign({}, deps.TW, { current: env.tw });        // a wallet that changes (#109 review 2)
  const body = src.replace(/^import [\s\S]*?;\s*$/mg, '')
    + '\nreturn { start, showWallet, handToRelayer, selfClaim, watchBuys, drawBuys, refund, openRefundReview, onBuys, buysOf, onBuys, waitForRoom, htlcOf, showRoom, pay, quote, loadQuote, openBuy, getBuying: () => BUYING, setBuying: o => { BUYING = o; }, setQuote: q => { QUOTE = q; }, getQuote: () => QUOTE, viewOf, saveBuyOf };';
  const M = new Function(...Object.keys(deps), body)(...Object.values(deps));
  const buy = () => M.buysOf(A)[ID];
  // a form that can be paid: an offer, its quote and a valid amount
  if (env.form) { M.setBuying({ id: 'o1', price: '1', min_lunc: '1', max_lunc: '50' }); M.setQuote({ offer: 'o1', network_fee: '1', energy_price: 1 }); }
  const html = () => { M.drawBuys(); return el('tr-buys').innerHTML; };
  const press = async () => { await M.refund(A, ID, { disabled: false }, BUYER_TRON); await flush(); };   // signed by the wallet its review showed
  const views = () => Object.entries(M.buysOf(A)).filter(([, b]) => !b.closed).map(([id, b]) => M.viewOf(id, b));
  return { M, buy, views, html, press, calls, store, notes, el, heard: () => env.heard };
}
const down = status => async () => { throw Object.assign(new Error('offers service: ' + status), { status }); };
const hasRefund = h => /tr-refund-buy/.test(h);

group('#97 review 1: the refund comes from the terms and the chain, not the offers service');
for (const status of [503, 404]) {
  // reopened after the Tron timeout, still marked announced, the service down
  const E = load({ buys: record('announced', t0() - 60), api: down(status), lockState: async () => 'open' });
  ok('announced, service ' + status + ', no button before the chain is read', !hasRefund(E.html()));
  await E.M.watchBuys(); await flush();
  ok('Tron says open and expired: Get my USDT back (service ' + status + ')', E.buy().stage === 'unanswered' && E.buy().refundable && hasRefund(E.html()), JSON.stringify(E.buy()));
}
{
  const E = load({ buys: record('unanswered', t0() - 60), api: down(503), lockState: async () => 'open' });
  ok('unanswered without the chain’s word yet: no button', !hasRefund(E.html()));
  await E.M.watchBuys(); await flush();
  ok('after the chain read: the button', hasRefund(E.html()));
}
{
  let asked = 0;
  const E = load({ buys: record('announced', t0() + 600), api: async () => { asked++; throw Object.assign(new Error('503'), { status: 503 }); }, lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok('not expired yet, service down: still waiting, no refund', E.buy().stage === 'announced' && !hasRefund(E.html()) && asked === 1);
}
{
  const E = load({ buys: record('announced', t0() - 60), api: down(503), lockState: async () => 'refunded' });
  await E.M.watchBuys(); await flush();
  ok('expired and already refunded on Tron: shown as USDT back', E.buy().stage === 'refunded' && !hasRefund(E.html()));
}
{
  const E = load({ buys: record('announced', t0() - 60), api: down(503), lockState: async () => { throw new Error('TronGrid down'); } });
  await E.M.watchBuys(); await flush();
  ok('Tron cannot be read either: no button on a guess', !hasRefund(E.html()) && E.buy().stage === 'announced');
}

group('#97 review 2: a refund that failed is offered again');
{
  const E = load({ buys: record('unanswered', t0() - 60, { refundable: true }), api: down(503), lockState: async () => 'open',
    waitReceipt: async () => ({ ok: false, result: 'OUT_OF_ENERGY' }) });
  await E.press();
  const b = E.buy();
  ok('OUT_OF_ENERGY in the receipt: back to Get my USDT back', b.stage === 'unanswered' && b.refundable && !b.refundTx && hasRefund(E.html()), JSON.stringify(b));
  ok('and the card says why', /OUT_OF_ENERGY/.test(b.problem || ''), b.problem);
  ok('not "Refund sent"', !/Refund sent/.test(E.html()));
}
{
  const E = load({ buys: record('unanswered', t0() - 60, { refundable: true }), api: down(503), lockState: async () => 'open',
    broadcast: async () => { throw Object.assign(new Error('Tron refused the transaction: CONTRACT_VALIDATE_ERROR'), { refused: true }); } });
  await E.press();
  ok('the node refused the broadcast: the button is back', E.buy().stage === 'unanswered' && hasRefund(E.html()) && /CONTRACT_VALIDATE_ERROR/.test(E.buy().problem || ''));
}
{
  const E = load({ buys: record('unanswered', t0() - 60, { refundable: true }), api: down(503), lockState: async () => 'open',
    broadcast: async () => { throw new Error('Failed to fetch'); } });
  await E.press();
  ok('no answer from the node (outcome unknown): Refund sent, no second button yet', E.buy().stage === 'refunding' && !hasRefund(E.html()) && E.buy().refundTx);
}
{
  const E = load({ buys: record('unanswered', t0() - 60, { refundable: true }), api: down(503), lockState: async () => 'open', waitReceipt: async () => null });
  await E.press();
  ok('not in a block yet: kept as sent, no second button', E.buy().stage === 'refunding' && !hasRefund(E.html()));
  ok('the refund was signed with the ten-minute window, and its expiration is what the watcher waits for',
    E.buy().refundExp > Date.now() + 9 * 60000 && E.buy().refundExp <= Date.now() + 10 * 60000, String(E.buy().refundExp - Date.now()));
}

group('#97 review 2: after a restart, the saved refund is reconciled with the chain');
{
  const E = load({ buys: record('refunding', t0() - 600, { refundTx: 'bb'.repeat(32), refundAt: t0() - 300, refundExp: Date.now() - 240000 }),
    api: down(503), lockState: async () => 'open', receipt: async () => ({ ok: false, result: 'OUT_OF_ENERGY' }) });
  ok('restart with a refund marked sent: Refund sent', /Refund sent/.test(E.html()) && !hasRefund(E.html()));
  await E.M.watchBuys(); await flush();
  ok('its receipt says OUT_OF_ENERGY and the lock is open: the button is back', E.buy().stage === 'unanswered' && hasRefund(E.html()) && /OUT_OF_ENERGY/.test(E.buy().problem));
}
{
  const E = load({ buys: record('refunding', t0() - 600, { refundTx: 'bb'.repeat(32), refundAt: t0() - 300, refundExp: Date.now() - 240000 }),
    api: down(503), lockState: async () => 'open', receipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('no receipt and past its expiration: it can never land, the button is back', E.buy().stage === 'unanswered' && hasRefund(E.html()) && /expired/.test(E.buy().problem));
}
{
  const E = load({ buys: record('refunding', t0() - 600, { refundTx: 'bb'.repeat(32), refundAt: t0() - 10, refundExp: Date.now() + 50000 }),
    api: down(503), lockState: async () => 'open', receipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('no receipt, not expired yet: still sent, no second refund', E.buy().stage === 'refunding' && !hasRefund(E.html()));
}
{
  const E = load({ buys: record('refunding', t0() - 600, { refundTx: 'bb'.repeat(32), refundAt: t0() - 300 }),
    api: down(503), lockState: async () => 'refunded', receipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('the lock is refunded on Tron: USDT back', E.buy().stage === 'refunded' && !hasRefund(E.html()));
}
{
  // an older record without the expiration: the time it was sent stands in
  const E = load({ buys: record('refunding', t0() - 600, { refundTx: 'bb'.repeat(32), refundAt: t0() - 400 }),
    api: down(503), lockState: async () => 'open', receipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('no expiration saved, sent long ago, no receipt: offered again', E.buy().stage === 'unanswered' && hasRefund(E.html()));
}

group('#97 review 3, case 1: an expired lock that was never announced');
for (const stage of ['sent', 'paying']) {
  let asked = 0;
  const E = load({ buys: record(stage, t0() - 60), api: async () => { asked++; throw Object.assign(new Error('503'), { status: 503 }); }, lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok(stage + ', open and expired on Tron, service down: Get my USDT back', E.buy().stage === 'unanswered' && E.buy().refundable && hasRefund(E.html()), JSON.stringify(E.buy()));
  ok(stage + ': no more announcing a lock that has ended', asked === 0, 'asked ' + asked);
  await E.M.watchBuys(); await flush();
  ok(stage + ': and it stays offered on the next poll', hasRefund(E.html()));
}
{
  let asked = 0;
  const E = load({ buys: record('sent', t0() + 600), api: async () => { asked++; throw Object.assign(new Error('503'), { status: 503 }); }, lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok('sent, open, not expired: still announcing, no refund', E.buy().stage === 'sent' && !hasRefund(E.html()) && asked === 1, 'asked ' + asked);
}

group('#97 review 3, case 2: a refund saved by the previous version (hash only)');
{
  // exactly what 66204fe wrote: stage and refundTx, nothing else
  const E = load({ buys: record('refunding', t0() - 86400, { refundTx: 'bb'.repeat(32) }), api: down(503),
    lockState: async () => 'open', receipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('first look after the update: still Refund sent, the moment is noted', E.buy().stage === 'refunding' && Number(E.buy().refundSeen) > 0 && !hasRefund(E.html()));
  const real = Date.now;
  Date.now = () => real() + 200000;               // past the moment noted + 120 s + the grace
  try { await E.M.watchBuys(); await flush(); } finally { Date.now = real; }
  ok('a few minutes on, no receipt, lock open: Get my USDT back again', E.buy().stage === 'unanswered' && hasRefund(E.html()) && /expired/.test(E.buy().problem), JSON.stringify(E.buy()));
}
{
  const E = load({ buys: record('refunding', t0() - 86400, { refundTx: 'bb'.repeat(32) }), api: down(503),
    lockState: async () => 'open', receipt: async () => ({ ok: false, result: 'OUT_OF_ENERGY' }) });
  await E.M.watchBuys(); await flush();
  ok('hash only with a failed receipt: offered again at once', E.buy().stage === 'unanswered' && hasRefund(E.html()));
}
{
  const E = load({ buys: record('refunding', t0() - 86400, { refundTx: 'bb'.repeat(32) }), api: down(503),
    lockState: async () => 'refunded', receipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('hash only, the lock refunded: USDT back', E.buy().stage === 'refunded');
}

group('#97 review 3, case 3: the seller’s USDT is reported only once Tron confirms it');
{
  let tron = 'open';
  const E = load({ buys: record('claiming', t0() + 3000, { terraLockId: 33, since: t0() }), api: down(503),
    lockState: async () => tron, getJSON: async () => ({ data: { status: 'claimed' } }) });
  await E.M.watchBuys(); await flush();
  const h = E.html();
  ok('Terra says claimed, Tron still open: the LUNC is reported received', E.buy().stage === 'received' && /Received 10000000 LUNC/.test(h), JSON.stringify(E.buy()));
  ok('but not that the seller got the USDT', !/seller got the USDT/.test(h) && !E.notes.some(n => /seller got/.test(n.text || '')));
  ok('the notification is about the LUNC', E.notes.length === 1 && /Received/.test(E.notes[0].title));
  ok('no refund offered to a buyer who has the LUNC', !hasRefund(h));
  tron = 'claimed';
  await E.M.watchBuys(); await flush();
  ok('Tron says claimed: done, and now the seller got the USDT', E.buy().stage === 'done' && E.buy().sellerPaid === true && /seller got the USDT/.test(E.html()));
  ok('and no second notification', E.notes.length === 1);
}
{
  const E = load({ buys: record('received', t0() - 60), api: down(503), lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok('received, the Tron lock past its timeout and open: still no refund', E.buy().stage === 'received' && !hasRefund(E.html()));
}

group('#97 review 4: the receipt and refund cards belong to the wallet that made the purchase');
// the real notification queue (notify.js), on a small stand-in page
const notifySrc = fs.readFileSync(path.join(SRC, 'notify.js'), 'utf8');
function cardsPage(){
  const els = {}, L = {};
  const el = id => (els[id] = els[id] || { id, innerHTML: '', textContent: '', hidden: true, className: '', appendChild(){},
    classList: { add(){}, remove(){}, toggle(){}, contains: () => false }, querySelectorAll: () => [] });
  const doc = { getElementById: el, addEventListener: (t, f) => { (L[t] = L[t] || []).push(f); }, querySelector: () => null,
    createElement: () => ({ addEventListener(){}, set textContent(v){}, set className(v){}, set type(v){} }),
    documentElement: { classList: { contains: () => false } }, hidden: false };
  const NT = new Function('document', '$', 'iconHTML', 'paintIcons', 'buzz', 'setInterval', 'clearInterval', 'window',
    notifySrc.replace(/^import .*$/mg, '').replace(/^export .*$/mg, '') + '\nreturn { notify };')(
    doc, q => el(q.replace('#', '')), () => '', () => {}, () => {}, () => 0, () => {}, {});
  const fire = (t, detail) => (L[t] || []).forEach(f => f({ detail }));
  return { NT, fire, shown: () => !el('nt-card').hidden ? el('nt-title').textContent : null };
}
const B_ = 'terra1' + 'b'.repeat(38);
for (const what of ['the LUNC receipt', 'the USDT refund']) {
  const P = cardsPage();
  P.fire('frontier:wallet', { addr: A });
  const S = { ADDR: A, SAVED: { blob: 'x', addr: A } };
  // the node's answer is held until B is open
  let answer;
  const held = v => new Promise(r => { answer = () => r(v); });
  const E = what === 'the LUNC receipt'
    ? load({ buys: record('claiming', t0() + 3000, { terraLockId: 33, since: t0() }), api: down(503), S, notify: P.NT.notify,
        lockState: async () => 'open', getJSON: () => held({ data: { status: 'claimed' } }) })
    : load({ buys: record('refunding', t0() - 600, { refundTx: 'bb'.repeat(32), refundAt: t0() - 30 }), api: down(503), S, notify: P.NT.notify,
        lockState: () => held('refunded'), solidLockState: async () => 'refunded' });
  const run = E.M.watchBuys(); await flush();
  S.ADDR = B_; P.fire('frontier:wallet', { addr: B_ });      // B opens before the node replies
  answer(); await run; await flush();
  const rec = JSON.parse(E.store.get(KEY))[ID];
  ok(what + ': the purchase is saved under A', /received|done|refunded/.test(rec.stage), rec.stage);
  ok(what + ': the card carries A', E.notes.length === 1 && E.notes[0].wallet === A, JSON.stringify(E.notes.map(n => n.wallet)));
  ok(what + ': hidden while B is open', P.shown() === null, P.shown());
  P.fire('frontier:wallet', { addr: A });
  ok(what + ': shown when A reopens', (what === 'the LUNC receipt' ? /Received/ : /USDT is back/).test(P.shown() || ''), P.shown());
}

group('messages');
ok('a node refusing a transaction (expired, …) is not reported as cancelled in the wallet',
  /const rejected = !\(e && e\.refused\) && \/reject\|declin\|cancel\|denied\|refus\/i\.test\(m\);/.test(src));
ok('a WalletConnect wallet says it is on the phone', /' via WalletConnect \(on your phone\)'/.test(src));
group('the count of started buys is full: a countdown to the first one that ends');
{
  const t = t0();
  const buys = { a1: { intent: true, stage: 'cancelled', created: t - 900 }, a2: { intent: true, stage: 'cancelled', created: t - 600 },
    a3: { intent: true, stage: 'paying', created: t - 60 }, paid: { intent: true, stage: 'announced', lockTx: 'x' } };
  const asked = [];
  let tick = null;
  const E = load({ form: true, buys, setInterval: f => { tick = f; return 1; },
    api: async p => { asked.push(p); const k = p.split('/').pop(); return { state: 'open', expires: { a1: t + 299, a2: t + 600, a3: t + 1140 }[k] }; },
    lockState: async () => 'none' });
  E.store.set(KEY, JSON.stringify(buys));
  await E.M.waitForRoom(A, 'at most 3 takes per buyer can wait, counting the ones registered and not paid yet');
  const msg = () => E.el('tr-bb-msg').textContent;
  ok('the unpaid intents of this wallet are read, not the paid one', asked.length === 3 && !asked.some(p => p.endsWith('/paid')), asked.join(','));
  ok('the message counts down to the first that ends', /3 buys started and not finished/.test(msg()) && /Pay again in 4:5\d/.test(msg()), msg());
  ok('Pay is off meanwhile', E.el('tr-bb-pay').disabled === true);
  const real = Date.now;
  Date.now = () => real() + 300000;
  try { tick(); } finally { Date.now = real; }
  ok('at zero: Pay is back, and the screen says so', E.el('tr-bb-pay').disabled === false && /You can press Pay again now/.test(msg()), msg());
}
{
  const E = load({ form: true, buys: {}, api: async () => { throw new Error('404'); }, lockState: async () => 'none' });
  await E.M.waitForRoom(A, 'at most 3 takes per buyer can wait');
  ok('no unpaid intent found here (another device): no countdown, a plain explanation', /Finish the ones under Your buys/.test(E.el('tr-bb-msg').textContent) && !E.el('tr-bb-pay').disabled);
}

ok('the approve asks for whole USDT, rounded up (the extension shows and signs 1.000386 as 1)',
  /const cap = \(need \+ 999999n\) \/ 1000000n \* 1000000n;/.test(src) && /TX\.encodeApprove\(TRON\.htlc, cap\)/.test(src) && !/encodeApprove\(TRON\.htlc, need\)/.test(src));
ok('a full count of started buys goes to the countdown', /if \(\/takes per buyer can wait\/\.test\(m\)\) await waitForRoom\(me, m\);/.test(src));
ok('a buy is not given up as unpaid inside the two signing windows', /> 2 \* TX\.SIGN_WINDOW_MS \/ 1000 \+ 300\) saveBuyOf\(me, id, \{ stage: 'cancelled'/.test(src));

group('#101 review 2: a purchase keeps the contract it locked in');
{
  // the old purchase was saved by main (no htlc field); its lock is open on the
  // first deploy only. The new one is open on the redeployed contract only.
  const NEW_ID = '11'.repeat(32);
  const seen = [];
  const chain = { [HTLC + ':' + ID]: 'open', [HTLC_NEW + ':' + NEW_ID]: 'open' };
  const lockState = async (net, id) => { seen.push(net.htlc + ':' + id); return chain[net.htlc + ':' + id] || 'none'; };
  const old = record('sent', t0() + 3000, { sentAt: t0() - 3000 });
  const fresh = Object.assign({}, record('sent', t0() + 3000, { sentAt: t0() - 3000, htlc: HTLC_NEW })[ID], { terms: Object.assign(terms(t0() + 3000), { hash: 'cd'.repeat(32) }) });
  let announced = 0;
  const E = load({ buys: Object.assign(old, { [NEW_ID]: fresh }), api: async p => { if (p === '/tron/takes') { announced++; return {}; } throw Object.assign(new Error('404'), { status: 404 }); }, lockState });
  ok('a record without the field belongs to the first deploy', E.M.htlcOf(E.buy()) === HTLC);
  ok('a new record keeps the contract it was made with', E.M.htlcOf(E.M.buysOf(A)[NEW_ID]) === HTLC_NEW);
  await E.M.watchBuys(); await flush();
  ok('the old purchase is read on its own contract, not the new one', seen.includes(HTLC + ':' + ID) && !seen.includes(HTLC_NEW + ':' + ID), seen.join(' '));
  ok('so a sent purchase is announced, not cancelled', E.buy().stage === 'announced', JSON.stringify(E.buy()));
  ok('and the new purchase is read on the new contract', seen.includes(HTLC_NEW + ':' + NEW_ID) && E.M.buysOf(A)[NEW_ID].stage === 'announced' && announced === 2);
}
{
  // both announced, both expired: each refund goes to its own contract
  const NEW_ID = '11'.repeat(32);
  const chain = { [HTLC + ':' + ID]: 'open', [HTLC_NEW + ':' + NEW_ID]: 'open' };
  const lockState = async (net, id) => chain[net.htlc + ':' + id] || 'none';
  const buys = Object.assign(record('announced', t0() - 60), { [NEW_ID]: Object.assign({}, record('announced', t0() - 60, { htlc: HTLC_NEW })[ID]) });
  const E = load({ buys, api: down(503), lockState, waitReceipt: async () => null });
  await E.M.watchBuys(); await flush();
  ok('the old purchase offers its refund at expiry', E.buy().stage === 'unanswered' && E.buy().refundable, JSON.stringify(E.buy()));
  ok('and so does the new one', E.M.buysOf(A)[NEW_ID].stage === 'unanswered' && E.M.buysOf(A)[NEW_ID].refundable);
  await E.press();
  await E.M.refund(A, NEW_ID, { disabled: false }, BUYER_TRON); await flush();
  const refunds = E.calls.filter(c => c[0] === 'build' && /^refund/.test(c[1])).map(c => c[2]);
  ok('the old refund is sent to the first deploy, the new one to the new contract', refunds.length === 2 && refunds[0] === HTLC && refunds[1] === HTLC_NEW, refunds.join(','));
  ok('a refund on its way is reconciled on its own contract too', /lockState\(netOf\(b\), id\)/.test(src) && !/lockState\(TRON, /.test(src));
}
ok('a purchase is saved with the contract it locks in', /payer: w\.address, htlc: TRON\.htlc, stage: 'paying'/.test(src));
ok('the lock is not signed when the approve left too little time for the announcement', /const inTime = \(\) => TX\.lockTimeLeftOk\(p, bt\.terms\.timeout, now\(\)\) && TX\.intentCoversLock\(.*kept2\.intentEnds\);\s*if \(!inTime\(\)\) \{ saveBuyOf\(me, id, \{ stage: 'cancelled' \}\)[\s\S]{0,500}sig: TX\.SIG\.lock[\s\S]{0,200}ready: \(\) => \{ still\(\); if \(!inTime\(\)\) throw/.test(src));

group('#101 review 3: the countdown belongs to its wallet');
{
  const B = 'terra1' + 'b'.repeat(38);
  const t = t0();
  const buys = { a1: { intent: true, stage: 'cancelled', created: t - 900 } };
  let tick = null;
  const S = { ADDR: A, SAVED: { blob: 'x', addr: A } };
  const E = load({ form: true, buys, S, setInterval: f => { tick = f; return 1; },
    api: async p => ({ state: 'open', expires: t + 10 }), lockState: async () => 'none' });
  E.store.set(KEY, JSON.stringify(buys));
  await E.M.waitForRoom(A, 'at most 3 takes per buyer can wait');
  const msg = () => E.el('tr-bb-msg').textContent, pay = () => E.el('tr-bb-pay').disabled;
  ok('A at its limit, ten seconds left: counting down, Pay off', /Pay again in 0:1\d/.test(msg()) && pay() === true, msg());
  // switch to B (the wallet handler)
  S.ADDR = B; S.SAVED.addr = B;
  E.M.showRoom(B);
  ok('B: Pay on, and A’s countdown is not on B’s screen', pay() === false && !/Pay again in/.test(msg()), msg());
  const real = Date.now;
  try {
    Date.now = () => real() + 20000;
    if (tick) tick();
    ok('A’s old timer ticking while B is open changes nothing on B', pay() === false && !/Pay again in/.test(msg()));
    S.ADDR = A; S.SAVED.addr = A;
    E.M.showRoom(A);
    ok('back to A after its countdown ended: Pay on, no ten seconds left', pay() === false && !/Pay again in/.test(msg()), msg());
  } finally { Date.now = real; }
}
{
  const B = 'terra1' + 'b'.repeat(38);
  const t = t0();
  const buys = { a1: { intent: true, stage: 'cancelled', created: t - 900 } };
  const S = { ADDR: A, SAVED: { blob: 'x', addr: A } };
  const E = load({ form: true, buys, S, setInterval: () => 1, api: async () => ({ state: 'open', expires: t + 60 }), lockState: async () => 'none' });
  E.store.set(KEY, JSON.stringify(buys));
  await E.M.waitForRoom(A, 'at most 3 takes per buyer can wait');
  S.ADDR = B; S.SAVED.addr = B; E.M.showRoom(B);
  const real = Date.now;
  try {
    Date.now = () => real() + 20000;
    S.ADDR = A; S.SAVED.addr = A; E.M.showRoom(A);
    ok('back to A while its countdown runs: resumed at the time left (about 40 s)', /Pay again in 0:[34]\d/.test(E.el('tr-bb-msg').textContent) && E.el('tr-bb-pay').disabled === true, E.el('tr-bb-msg').textContent);
  } finally { Date.now = real; }
}
for (const [name, found] of [['an open reservation', true], ['no open reservation', false]]) {
  // A's limit lookup is still out when the wallet is switched to B
  const B = 'terra1' + 'b'.repeat(38);
  const t = t0();
  const buys = { a1: { intent: true, stage: 'cancelled', created: t - 900 } };
  const S = { ADDR: A, SAVED: { blob: 'x', addr: A } };
  let answer;
  const held = new Promise(r => { answer = r; });
  const E = load({ form: true, buys, S, setInterval: () => 1, api: () => held, lockState: async () => 'none' });
  E.store.set(KEY, JSON.stringify(buys));
  E.el('tr-bb-msg').textContent = 'B’s own message';
  const lookup = E.M.waitForRoom(A, 'at most 3 takes per buyer can wait');
  S.ADDR = B; S.SAVED.addr = B; E.M.showRoom(B);
  answer(found ? { state: 'open', expires: t + 60 } : { state: 'expired', expires: t - 1 });
  await lookup; await flush();
  ok('switched to B before A’s lookup answered (' + name + '): Pay stays on for B', E.el('tr-bb-pay').disabled === false);
  ok('and B does not get A’s limit message (' + name + ')', !/buys started and not finished/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
  if (found) {
    S.ADDR = A; S.SAVED.addr = A; E.M.showRoom(A);
    ok('the answer is kept with A: back to A, its countdown', /Pay again in (0:[45]\d|1:00)/.test(E.el('tr-bb-msg').textContent) && E.el('tr-bb-pay').disabled === true, E.el('tr-bb-msg').textContent);
  }
}
ok('Pay’s state after a buy is the open wallet’s, not the paying one’s', /\} finally \{\s*if \(signing\) unhold\(\);\s*PAYING\.delete\(me\); paintPay\(\); drawBuys\(\);\s*\}/.test(src)
  && /function paintPay\(\)\{ const a = addrOf\(\), b = \$\('#tr-bb-pay'\); if \(b\) b\.disabled = !payReady\(\) \|\| PAYING\.has\(a\) \|\| !!roomLeft\(a\) \|\| !!SIGNING; \}/.test(src));
ok('every wallet change shows that wallet’s countdown, or none', /document\.addEventListener\('frontier:wallet', \(\) => \{ showRoom\(addrOf\(\)\);/.test(src));

group('audit C021: a revised quote names the part that moved, and whether an approve is needed');
{
  const HT = await import(pathToFileURL(path.join(SRC, 'tron-htlc.js')).href);
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const world = ({ allowance = 10n ** 12n, shown = { fee: 10360000, energy: 100 }, atPay = { fee: 10360000, energy: 100 }, extra = {} } = {}) => {
    const c = { intents: 0, quote: shown };
    // the real usdtFor and tronFeeFor: the need on screen is the need signed
    const E = load({ ...extra, usdtFor: HT.usdtFor, tronFeeFor: HT.tronFeeFor, tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO }, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, pin: () => POLICY,
      // once an approve was signed the cap it set is what Tron holds
      lockState: async () => 'none', toRaw: () => '10000000', allowance: async () => (c.E && c.builds().some(b => /approve/.test(b[1])) ? 10n ** 12n : allowance),
      api: async p => {
        if (p === '/tron/policy') return {};
        if (p.startsWith('/tron/offers/')) return offer('o1');
        if (p.startsWith('/tron/holds/')) return {};
        if (p.startsWith('/tron/quote')) return { network_fee: String(c.quote.fee), energy_price: c.quote.energy, trx_usd: 0.271 };
        if (p === '/tron/intents') { c.intents++; return {}; }
        return {};
      } });
    c.E = E;
    c.load = async () => { E.M.setBuying(offer('o1')); E.el('tr-bb-lunc').value = '10'; await E.M.loadQuote('o1'); c.quote = atPay; };
    c.pay = async () => { await E.M.pay(); await flush(); };
    c.builds = () => E.calls.filter(x => x[0] === 'build');
    c.msg = () => E.el('tr-bb-msg').textContent;
    return c;
  };
  // 0. the offer opened first, the Tron wallet connected after (seen on testnet, 27 Dec 2026)
  {
    const cur = { w: null }, tl = a => ({ kind: 'tronlink', name: 'TronLink', address: a });
    const c = world({ extra: { tw: () => cur.w } });
    await c.load(); await flush();
    ok('no wallet yet: the approve is counted', /approve and lock/.test(c.E.el('tr-bb-sum').innerHTML));
    cur.w = tl(BUYER_TRON); c.E.M.showWallet(cur.w); await flush(); await flush();
    ok('connected, with enough approved already: the form says so at once', /lock only: enough is approved already/.test(c.E.el('tr-bb-sum').innerHTML), c.E.el('tr-bb-sum').innerHTML.match(/Approval and lock.*?<\/b>/)[0]);
  }
  // the USDT this buy needs (to the seller and the Delfos fee), micro-USDT, as the review states it
  let NEED;
  {
    const c = world({ atPay: { fee: 10360000, energy: 101 } });
    await c.load(); await c.pay();
    NEED = BigInt((c.msg().match(/This purchase needs (\d+)\./) || [])[1] || 0);
    ok('the review states the USDT needed', NEED > 0n, c.msg());
  }
  // 1. F10-48/49: energy 100 -> 101 sun per unit, enough approved
  {
    const c = world({ atPay: { fee: 10360000, energy: 101 } });
    await c.load(); await c.pay();
    ok('energy rose: the review names it', /the Tron energy price rose from 100 to 101 sun per unit/.test(c.msg()), c.msg());
    ok('and predicts no new approve (one prompt)', new RegExp('You have already approved .* USDT\\. This purchase needs ' + NEED + '\\. .* only ask you to confirm the lock').test(c.msg()) && !/approved for the swap is no longer enough/.test(c.msg()), c.msg());
    ok('nothing registered and no wallet prompt before the new agreement', c.intents === 0 && c.builds().length === 0);
    await c.pay();
    ok('agreed again: registered, one prompt, the lock only', c.intents === 1 && c.builds().length === 1 && !/approve/.test(c.builds()[0][1]), JSON.stringify(c.builds().map(b => b[1])));
  }
  // 2. the flat fee higher, energy unchanged, enough approved
  {
    const c = world({ atPay: { fee: 13960000, energy: 100 } });
    await c.load(); await c.pay();
    ok('the flat fee rose: named in sun, old and new', /the relayer’s network fee is now 13960000 TRX \(it was 10360000\)/.test(c.msg()) && !/energy price/.test(c.msg()), c.msg());
    ok('and no approve predicted', /only ask you to confirm the lock/.test(c.msg()));
    ok('the buyer does not agree: no prompt, nothing registered', c.intents === 0 && c.builds().length === 0);
  }
  // 3. an allowance exactly the need, then one micro-USDT below
  for (const [label, allowance, prompts, approve] of [['exactly the need', NEED, 1, false], ['one micro-USDT below', NEED - 1n, 2, true]]) {
    const c = world({ allowance, atPay: { fee: 10360000, energy: 101 } });
    await c.load(); await c.pay();
    ok(label + ': ' + (approve ? 'a fresh approve required' : 'no approve'), approve ? new RegExp('The approved amount is ' + (NEED - 1n) + ' USDT\\. This purchase needs ' + NEED + '\\. .* approve spending, then').test(c.msg()) : new RegExp('You have already approved ' + NEED + ' USDT\\. .* only ask you to confirm the lock').test(c.msg()), c.msg());
    await c.pay();
    const b = c.builds();
    ok(label + ': the prompts predicted are the prompts after consent (' + prompts + ')', b.length === prompts && /approve/.test(b[0][1]) === approve, JSON.stringify(b.map(x => x[1])));
  }
}

group('audit C025: the refund is reviewed on its card before the Tron wallet is asked');
{
  const click = (E, sel, id = ID) => E.M.onBuys({ target: { closest: x => (x === sel ? { dataset: { id }, disabled: false } : null) } });
  const expired = (extra = {}) => record('unanswered', t0() - 60, Object.assign({ refundable: true, offerId: 'o1', htlc: HTLC_NEW }, extra));
  const quoteApi = async p => (p.startsWith('/tron/quote') ? { network_fee: '13960000', energy_price: 100 } : {});
  // 1. F10-37: an expired buy, its owner opens the refund
  {
    const E = load({ buys: expired(), api: quoteApi });
    await click(E, '.tr-refund-buy'); await flush();
    const h = E.html();
    ok('the review is on the card, before any prompt', /tr-review/.test(h) && E.calls.length === 0, JSON.stringify(E.calls));
    ok('it names the signer, the contract and who gets the USDT back, with the amount', h.includes(BUYER_TRON.slice(0, 6)) && /Contract/.test(h) && /USDT back to/.test(h) && /1000381 USDT/.test(h), h);
    ok('the relayer’s fee paid with the lock, not returned', /13960000 TRX, paid with the lock and not returned/.test(h));
    ok('the extra TRX of this refund, an estimate, apart from the cap', /about 4500000 TRX of energy and bandwidth \(an estimate\)/.test(h) && /Refund fees are capped at 80000000 TRX\. The actual cost may be lower/.test(h), h);
    await click(E, '.tr-refund-go'); await flush();
    const builds = E.calls.filter(c => c[0] === 'build');
    ok('confirmed: exactly one prompt, the refund, on the buy’s contract', builds.length === 1 && /^refund/.test(builds[0][1]) && builds[0][2] === HTLC_NEW, JSON.stringify(E.calls));
    ok('in that order: review, then the build, then the broadcast', E.calls.map(c => c[0]).join(',') === 'build,broadcast');
  }
  // #109 review 2: the review is bound to the signer it shows
  {
    const B_TRON = 'TQmTTRt3yszMzTUW1D9WTPEbHT8oTJeK6S';
    let cur = { kind: 'tronlink', name: 'TronLink', address: BUYER_TRON };
    const E = load({ buys: expired(), api: quoteApi, tw: () => cur });
    await click(E, '.tr-refund-buy'); await flush();
    ok('the review names A as the signer', /Signed by<\/span><b>[^<]*/.test(E.html()) && E.html().includes(BUYER_TRON.slice(0, 4)));
    // A disconnects, B connects through the wallet change listener, before any refresh
    cur = null; E.M.showWallet(null);                       // what TW.onChange calls
    cur = { kind: 'tronlink', name: 'TronLink', address: B_TRON };
    ok('A disconnecting closes the review', !/tr-review/.test(E.html()));
    E.M.showWallet(cur);
    await click(E, '.tr-refund-go'); await flush();
    ok('Send right after the switch: B gets no signing request', !E.calls.some(c => c[0] === 'build' || c[0] === 'broadcast'), JSON.stringify(E.calls));
    ok('and the review is gone, to be opened again', !/tr-review/.test(E.html()));
    await click(E, '.tr-refund-buy'); await flush();
    ok('a fresh review names B', E.html().includes(B_TRON.slice(0, 4)));
    await click(E, '.tr-refund-go'); await flush();
    ok('accepted: now B is asked to sign', E.calls.some(c => c[0] === 'build'), JSON.stringify(E.calls));
  }
  // #109 review: the amount is the lock's, not the service row's
  {
    const E = load({ buys: expired({ usdt: '999999999', fee: '5', stage: 'unanswered' }), api: quoteApi });
    await click(E, '.tr-refund-buy'); await flush();
    const h = (E.html().match(/<div class="tr-review[\s\S]*$/) || [''])[0];
    ok('a row saying another amount: the review shows what the lock returns (terms.amount + terms.fee)', /USDT back to<\/span><b>[^<]*: 1000381 USDT/.test(h) && !/1000000004|999999999/.test(h), h);
  }
  // 2. F10-36: an older buy, locked on the contract before the redeploy
  {
    const E = load({ buys: expired({ htlc: HTLC }), api: quoteApi });
    await click(E, '.tr-refund-buy'); await flush();
    ok('the review shows the contract it was locked on', /the one this buy was locked on/.test(E.html()));
    await click(E, '.tr-refund-go'); await flush();
    const b = E.calls.filter(c => c[0] === 'build');
    ok('the request goes to the recorded contract', b.length === 1 && b[0][2] === HTLC, JSON.stringify(b));
  }
  // 3. F10-38: no wallet connected, or the review cancelled
  {
    const E = load({ buys: expired(), api: quoteApi, noWallet: true });
    await click(E, '.tr-refund-buy'); await flush();
    const h = E.html();
    ok('no wallet: the review says so, Send is off', /no Tron wallet connected/.test(h) && /tr-refund-go[^>]*disabled/.test(h), h);
    await E.M.refund(A, ID, { disabled: false }); await flush();
    ok('and no prompt is issued', !E.calls.some(c => c[0] === 'build'));
  }
  {
    const E = load({ buys: expired(), api: quoteApi });
    const before = E.html();
    await click(E, '.tr-refund-buy'); await flush();
    await click(E, '.tr-refund-cancel'); await flush();
    ok('cancelled: no prompt, the card as it was, the refund still offered', !E.calls.length && E.html() === before && /Get my USDT back/.test(before));
    ok('and the buy unchanged', E.buy().stage === 'unanswered' && E.buy().refundable === true);
  }
  // the relayer sends it back in the same minute the button appears (trial of 27 Dec)
  {
    let st = 'refunded';
    const E = load({ buys: expired(), api: quoteApi, lockState: async () => st });
    await click(E, '.tr-refund-buy'); await flush();
    ok('already back when the refund is opened: no review, no prompt, the buy is over', !/tr-review/.test(E.html()) && !E.calls.length && E.buy().stage === 'refunded', E.html());
  }
  {
    let st = 'open';
    const E = load({ buys: expired(), api: quoteApi, lockState: async () => st });
    await click(E, '.tr-refund-buy'); await flush();
    ok('still open: the review', /tr-review/.test(E.html()));
    st = 'refunded';
    await click(E, '.tr-refund-go'); await flush();
    ok('back while the review was open: nothing to sign', !E.calls.length && E.buy().stage === 'refunded', JSON.stringify(E.calls));
  }
  {
    const E = load({ buys: expired(), api: quoteApi, lockState: async () => { throw new Error('TronGrid down'); } });
    await click(E, '.tr-refund-buy'); await flush(); await click(E, '.tr-refund-go'); await flush();
    ok('Tron not readable: the refund can still be sent', E.calls.some(c => c[0] === 'build'));
  }
  // #137 review: nothing reaches the wallet once the page has said the refund is over
  {
    for (const solid of ['refunded', 'open']) {
    const reads = [], E = load({ buys: expired(), api: quoteApi, lockState: () => new Promise(r => reads.push(r)), solidLockState: async () => solid, sign: () => { E.signed = (E.signed || 0) + 1; } });
    click(E, '.tr-refund-buy'); await flush();
    ok('Send is off until Tron has answered', /tr-refund-go[^>]*disabled/.test(E.html()) && /Checking Tron/.test(E.html()), E.html());
    click(E, '.tr-refund-go'); await flush();
    const direct = E.M.refund(A, ID, { disabled: false }, BUYER_TRON); await flush();       // pressed all the same
    ok('two reads on their way', reads.length === 2, reads.length);
    reads[0]('refunded'); await flush();
    reads[1]('open'); await direct; await flush();
    ok('the first says refunded (solidified: ' + solid + '), the second still open: the wallet is never asked', !E.signed && !E.calls.length && (solid === 'open' ? E.buy().ending === 'refunded' : E.buy().stage === 'refunded'), JSON.stringify(E.calls));
    }
  }
  for (const what of ['disconnected', 'another wallet connected', 'the same wallet connected again']) {
    let cur = { kind: 'tronlink', name: 'TronLink', address: BUYER_TRON, sign: async t => { E.signed = (E.signed || 0) + 1; return t; } };
    const E = load({ buys: expired(), api: quoteApi, lockState: async () => 'open', tw: () => cur,
      built: () => { cur = what === 'disconnected' ? null : what === 'the same wallet connected again' ? { ...cur } : { ...cur, address: 'TQmTTRt3yszMzTUW1D9WTPEbHT8oTJeK6S' }; } });
    await click(E, '.tr-refund-buy'); await flush();
    await click(E, '.tr-refund-go'); await flush();
    ok(what + ' while the refund was being built: the wallet is never asked, the refund stays offered', !E.signed && E.buy().stage === 'unanswered' && E.buy().refundable, JSON.stringify(E.buy()));
    if (what === 'the same wallet connected again') {
      await click(E, '.tr-refund-buy'); E.M.showWallet(cur = { ...cur }); await flush();
      ok('and connected again while the review is open: the review closes', !/tr-review/.test(E.html()));
    }
  }
  {
    const E = load({ buys: expired({ recovered: true }), api: quoteApi, lockState: async () => 'refunded', solidLockState: async () => 'open' });
    await click(E, '.tr-refund-buy'); await flush();
    ok('closed in the latest block only: said as being confirmed, not as closed', !E.calls.length && /still confirming/.test(E.el('tr-status').textContent), E.el('tr-status').textContent);
  }
  {
    // the quote not readable: only the cap is shown, never a made-up cost
    const E = load({ buys: expired(), api: async () => { throw new Error('down'); } });
    await click(E, '.tr-refund-buy'); await flush();
    ok('no energy price: no estimate given, the cap still shown apart', /some TRX of energy and bandwidth/.test(E.html()) && /Refund fees are capped at/.test(E.html()));
  }
}

group('#86 item 4: no Tron payment without a registered buy, and the pause read first');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (over = {}) => Object.assign({ id: 'o1', price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const quoted = [];
  const run = async ({ mnemonic = 'm', fresh = offer(), intents = async () => ({}) } = {}) => {
    const asked = [];
    const E = load({ buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: mnemonic }, toRaw: () => '10000000', pin: () => POLICY,
      lockState: async () => 'none',
      api: async (p, body) => {
        asked.push(p);
        if (p === '/tron/policy') return {};
        if (p.startsWith('/tron/offers/')) return fresh;
        if (p.startsWith('/tron/holds/')) return {};
        if (p.startsWith('/tron/quote')) { quoted.push(p); return { network_fee: '13960000' }; }
        if (p === '/tron/intents') return intents(body);
        return {};
      } });
    E.M.setBuying(offer());
    E.M.setQuote({ network_fee: '13960000', energy_price: 100, offer: 'o1' });          // the quote on screen
    E.el('tr-bb-lunc').value = '10'; E.M.quote();
    await E.M.pay(); await flush();
    return { E, asked, signed: E.calls.filter(c => c[0] === 'build'), msg: E.el('tr-bb-msg').textContent };
  };
  const refuse = (code, message, status = 503) => async () => { throw Object.assign(new Error(message), { code, status }); };

  let r = await run({ fresh: offer({ paused: 'new USDT deals are paused for now; deals already started finish as usual' }) });
  ok('the Tron pause on the offer: stopped before registering or signing', !r.asked.includes('/tron/intents') && !r.signed.length && r.msg === 'New USDT swaps are paused for now. Swaps already started finish as usual. Nothing was paid.', r.msg);
  ok('and the notice above the form says it too', r.E.el('tr-notice').textContent === 'New USDT swaps are paused for now. Swaps already started finish as usual.', r.E.el('tr-notice').textContent);
  r = await run({ fresh: offer({ paused: 'GRAM maintenance while reviewing burn tax' }) });
  ok('the operator\u2019s own words are kept, a tax they mention is no tax change', r.msg === 'New USDT buys are paused: GRAM maintenance while reviewing burn tax. Nothing was paid.', r.msg);
  r = await run({ fresh: offer({ paused: "the chain's burn tax is now 100 bps but this service is set for 150; new offers and takes are paused until it is updated" }) });
  ok('a real tax change stops USDT, from the Tron side\u2019s own answer', !r.signed.length && /burn tax changed and the service is being updated/.test(r.msg), r.msg);
  r = await run({ terra: { paused: 'GRAM maintenance while reviewing burn tax' } });
  ok('GRAM paused alone, whatever its words: USDT goes on (#128 review)', r.asked.includes('/tron/intents') && r.signed.length >= 1 && r.E.el('tr-notice').textContent === '', r.msg);

  r = await run({ mnemonic: null });
  ok('no recovery phrase open: no buy registered, nothing signed', !r.asked.includes('/tron/intents') && !r.signed.length && /Open the wallet with your PIN first/.test(r.msg), r.msg);

  for (const [code, msg, re] of [['rate_limited', 'too many registrations, try again in a minute', /Too many buys were registered from here/],
      ['intents_full', 'too many open intents on this offer', /Too many buys are waiting on this offer/],
      ['tron_paused', 'new USDT deals are paused for now', /New USDT buys are paused: new USDT deals are paused for now/]]) {
    r = await run({ intents: refuse(code, msg, code === 'rate_limited' ? 429 : 503) });
    const b = Object.values(r.E.M.buysOf(A))[0] || {};
    ok('registration refused (' + code + '): nothing signed, the buy cancelled', !r.signed.length && b.stage === 'cancelled' && re.test(r.msg) && /Nothing was paid/.test(r.msg), r.msg);
  }
  r = await run({ intents: async () => { throw new Error('Failed to fetch'); } });
  ok('the offers service not reached: nothing signed', !r.signed.length && /could not be reached to register this buy/.test(r.msg), r.msg);

  r = await run();
  ok('registered: the approve is the next thing signed', r.asked.includes('/tron/intents') && r.signed.length >= 1 && /approve/.test(r.signed[0][1]), JSON.stringify(r.signed));
  ok('and the buy keeps when it was registered', (Object.values(r.E.M.buysOf(A))[0] || {}).intent === true);
  ok('the quote asked is the one for this offer (its seller’s and the treasury’s USDT)', quoted.length && quoted.every(p => p === '/tron/quote?offer=o1'), quoted.join(','));
}

group('#102 review: the cost the buyer sees is the one they sign');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const Q = fee => ({ network_fee: String(fee), energy_price: 100, trx_usd: 0.271 });
  const mk = (env = {}) => load(Object.assign({ usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, pin: () => POLICY, lockState: async () => 'none',
    toRaw: v => { if (!String(v).trim()) throw Object.assign(new Error('empty'), { code: 'empty' }); return '10000000'; } }, env));

  // 1. A's cheaper quote arriving after B was opened does not land on B
  {
    const answers = {};
    const E = mk({ api: p => new Promise(r => { answers[p] = r; }) });
    E.M.setBuying(offer('A')); const a = E.M.loadQuote('A');
    E.M.setBuying(offer('B')); const b = E.M.loadQuote('B');
    answers['/tron/quote?offer=B'](Q(13960000)); await b;
    answers['/tron/quote?offer=A'](Q(10360000)); await a;
    ok('B shows B’s quote, A’s late answer is dropped', E.M.getQuote().offer === 'B' && E.M.getQuote().network_fee === '13960000');
  }
  // 2. a higher quote at Pay is shown and Pay pressed again; nothing signed meanwhile
  {
    let fee = 13960000;
    const E = mk({ api: async (p, body) => {
      if (p === '/tron/policy') return {};
      if (p.startsWith('/tron/offers/')) return offer('o1');
      if (p.startsWith('/tron/holds/')) return {};
      if (p.startsWith('/tron/quote')) return Q(fee);
      if (p === '/tron/intents') return {};
      return {};
    } });
    E.M.setBuying(offer('o1'));
    E.el('tr-bb-lunc').value = '10';
    E.M.setQuote(Object.assign(Q(10360000), { offer: 'o1' }));
    E.M.quote();
    await E.M.pay(); await flush();
    const signed = E.calls.filter(c => c[0] === 'build');
    ok('the fee went up since it was shown: stopped, the new one on screen, nothing signed', !signed.length
      && /network fee is now 13960000 TRX \(it was 10360000\)/.test(E.el('tr-bb-msg').textContent) && E.M.getQuote().network_fee === '13960000', E.el('tr-bb-msg').textContent);
    await E.M.pay(); await flush();
    ok('pressed again on the cost now shown: it goes on to the approve', E.calls.filter(c => c[0] === 'build').length >= 1);
  }
  // 3. the same TRX threshold on screen and at Pay, with the allowance counted
  for (const [label, allowance, needSun] of [['no allowance', 0n, 10360000n + 12000000n * 12n / 10n], ['enough approved', 10n ** 12n, 10360000n + 9700000n * 12n / 10n]]) {
    let trx = needSun - 1n;
    const E = mk({ allowance: async () => allowance, trxBalance: async () => trx, api: async p => {
      if (p === '/tron/policy') return {};
      if (p.startsWith('/tron/offers/')) return offer('o1');
      if (p.startsWith('/tron/holds/')) return {};
      if (p.startsWith('/tron/quote')) return Q(10360000);
      return {};
    } });
    E.M.setBuying(offer('o1'));
    E.el('tr-bb-lunc').value = '10';
    await E.M.loadQuote('o1');
    const want = String(needSun);                                     // in sun: the harness prints raw amounts
    ok(label + ': the screen asks to keep at least ' + want + ' sun', E.el('tr-bb-sum').innerHTML.includes('at least ' + want + ' TRX'), E.el('tr-bb-sum').innerHTML.match(/at least [^<]*/));
    await E.M.pay(); await flush();
    ok(label + ': Pay refuses one sun below the same number', /keep at least/.test(E.el('tr-bb-msg').textContent) && !E.calls.some(c => c[0] === 'build'), E.el('tr-bb-msg').textContent);
    trx = needSun;
    await E.M.pay(); await flush();
    ok(label + ': and goes on at exactly it', !/keep at least/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
  }
  // 4. clearing the amount with a USD price loaded
  {
    const E = mk({ api: async () => ({}) });
    E.M.setBuying(offer('o1'));
    E.M.setQuote(Object.assign(Q(10360000), { offer: 'o1' }));
    E.el('tr-bb-lunc').value = '10';
    E.M.quote();
    ok('an amount: the share is shown', /% of the deal/.test(E.el('tr-bb-sum').innerHTML));
    E.el('tr-bb-lunc').value = '';
    let threw = null;
    try { E.M.quote(); } catch (e) { threw = e; }
    ok('the amount cleared: no error, no total, Pay off', !threw && !/% of the deal/.test(E.el('tr-bb-sum').innerHTML) && E.el('tr-bb-pay').disabled === true, threw && threw.message);
  }
}

group('#102 review 2: the last offer picked, and the whole TRX need confirmed');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const Q = fee => ({ network_fee: String(fee), energy_price: 100, trx_usd: 0.271 });
  const mk = (env = {}) => load(Object.assign({ usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' },
    pin: () => POLICY, lockState: async () => 'none', toRaw: v => { if (!String(v).trim()) throw Object.assign(new Error('empty'), { code: 'empty' }); return '10000000'; } }, env));

  // 1. pick A, then B; B's details answer first, A's later
  {
    const wait = {}, asked = [];
    const E = mk({ api: p => { if (p === '/tron/policy') return Promise.resolve({}); asked.push(p); return new Promise(r => { wait[p] = r; }); } });
    const a = E.M.openBuy('A'), b = E.M.openBuy('B');
    wait['/tron/offers/B'](offer('B')); await flush();
    wait['/tron/offers/A'](offer('A')); await a; await b; await flush();
    ok('A’s late details do not take the form back: it shows B', E.M.getBuying() && E.M.getBuying().id === 'B');
    ok('and only B’s quote is asked', asked.includes('/tron/quote?offer=B') && !asked.includes('/tron/quote?offer=A'), asked.join(' '));
  }
  // 2. the screen was drawn with enough approved; the allowance is lowered before Pay
  {
    let allowance = 10n ** 12n, intents = 0;
    const E = mk({ allowance: async () => allowance, api: async p => {
      if (p === '/tron/policy') return {};
      if (p.startsWith('/tron/offers/')) return offer('o1');
      if (p.startsWith('/tron/holds/')) return {};
      if (p.startsWith('/tron/quote')) return Q(10360000);
      if (p === '/tron/intents') { intents++; return {}; }
      return {};
    } });
    E.M.setBuying(offer('o1'));
    E.el('tr-bb-lunc').value = '10';
    await E.M.loadQuote('o1');
    ok('on screen: lock only, at least 22000000', E.el('tr-bb-sum').innerHTML.includes('at least 22000000 TRX'));
    allowance = 0n;                                       // lowered in the wallet meanwhile
    await E.M.pay(); await flush();
    ok('first Pay: the higher need is shown, nothing registered or signed', intents === 0 && !E.calls.some(c => c[0] === 'build')
      && /now needs at least 24760000 TRX \(it was 22000000\)/.test(E.el('tr-bb-msg').textContent) && E.el('tr-bb-sum').innerHTML.includes('at least 24760000 TRX'), E.el('tr-bb-msg').textContent);
    await E.M.pay(); await flush();
    ok('second Pay, on the total now shown: registered, then the approve', intents === 1 && E.calls.some(c => c[0] === 'build' && /approve/.test(c[1])));
  }
}

group('#102 review 3: Pay off while another offer loads, and stale allowance reads dropped');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const Q = fee => ({ network_fee: String(fee), energy_price: 100, trx_usd: 0.271 });
  const mk = (env = {}) => load(Object.assign({ usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' },
    pin: () => POLICY, lockState: async () => 'none', toRaw: v => { if (!String(v).trim()) throw Object.assign(new Error('empty'), { code: 'empty' }); return '10000000'; } }, env));

  // 1. A on screen and ready; B picked, its details held; Pay pressed meanwhile
  {
    const held = {}, intents = [];
    const E = mk({ allowance: async () => 10n ** 12n, api: (p, body) => {
      if (p === '/tron/offers/B') return new Promise(r => { held.B = r; });
      if (p.startsWith('/tron/offers/')) return Promise.resolve(offer(p.split('/').pop()));
      if (p.startsWith('/tron/quote')) return Promise.resolve(Q(10360000));
      if (p === '/tron/intents') { intents.push(body); return Promise.resolve({}); }
      return Promise.resolve({});
    } });
    await E.M.openBuy('A'); await flush();
    ok('A on screen, Pay on', E.M.getBuying().id === 'A' && E.el('tr-bb-pay').disabled === false);
    const b = E.M.openBuy('B');
    ok('B picked: Pay off at once, A no longer the target', E.el('tr-bb-pay').disabled === true && E.M.getBuying() === null);
    await E.M.pay(); await flush();
    ok('Pay pressed while B loads: nothing registered, for A or anyone', intents.length === 0 && !E.calls.some(c => c[0] === 'build'));
    held.B(offer('B')); await b; await flush();
    ok('B’s details and quote in: Pay on again, for B', E.M.getBuying().id === 'B' && E.el('tr-bb-pay').disabled === false);
    // an offer that is gone says so, and only until another one is opened
    const said = () => E.el('tr-status').textContent, c = E.M.openBuy('B'); held.B(Object.assign(offer('B'), { live: false })); await c; await flush();
    const gone = said(); await E.M.openBuy('A'); await flush();
    ok('an offer that is gone: said, and no longer once another one is open', /no longer available/.test(gone) && !said() && E.M.getBuying().id === 'A', gone + ' | ' + said());
  }
  // 2. A's allowance read is still out when B is shown with enough approved; A's read then fails
  {
    let intents = 0;
    const reads = [];
    let readAllowance = () => new Promise((ok_, no) => reads.push({ ok_, no }));
    const E = mk({ allowance: (...a) => readAllowance(...a), api: async p => {
      if (p === '/tron/policy') return {};
      if (p.startsWith('/tron/offers/')) return offer(p.split('/').pop());
      if (p.startsWith('/tron/holds/')) return {};
      if (p.startsWith('/tron/quote')) return Q(10360000);
      if (p === '/tron/intents') { intents++; return {}; }
      return {};
    } });
    E.el('tr-bb-lunc').value = '10';
    E.M.setBuying(offer('A'));
    const a = E.M.loadQuote('A'); await flush();            // A's allowance read is out
    E.M.setBuying(offer('B'));
    const b = E.M.loadQuote('B'); await flush();
    reads[1].ok_(10n ** 12n); await b; await flush();        // B: enough approved
    ok('B shows lock only: at least 22000000', E.el('tr-bb-sum').innerHTML.includes('at least 22000000 TRX'));
    reads[0].no(new Error('TronGrid 503')); await a; await flush();   // A's stale read fails
    ok('A’s stale failed read changes nothing on B', E.el('tr-bb-sum').innerHTML.includes('at least 22000000 TRX'));
    // the real allowance drops before Pay
    readAllowance = async () => 0n;
    await E.M.pay(); await flush();
    ok('first Pay: 24760000 shown against the 22000000 the buyer saw, nothing registered or signed', intents === 0 && !E.calls.some(c => c[0] === 'build')
      && /now needs at least 24760000 TRX \(it was 22000000\)/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
    await E.M.pay(); await flush();
    ok('second Pay: registered, then the approve', intents === 1 && E.calls.some(c => c[0] === 'build' && /approve/.test(c[1])));
  }
}

group('#102 review 4: the total seen at the click, and a pending check kept off the next offer');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const Q = fee => ({ network_fee: String(fee), energy_price: 100, trx_usd: 0.271 });
  const mk = (env = {}) => load(Object.assign({ usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' },
    pin: () => POLICY, lockState: async () => 'none', toRaw: v => { if (!String(v).trim()) throw Object.assign(new Error('empty'), { code: 'empty' }); return '10000000'; } }, env));

  // 1. B shown at 22 (A's allowance still on screen), Pay pressed; B's own allowance read comes back short during the checks
  {
    let intents = 0, bRead = null;
    let readAllowance = async () => 10n ** 12n;
    const E = mk({ allowance: (...a) => readAllowance(...a), api: async p => {
      if (p === '/tron/policy') return {};
      if (p.startsWith('/tron/offers/')) return offer(p.split('/').pop());
      if (p.startsWith('/tron/holds/')) { if (bRead) { const r = bRead; bRead = null; r(0n); await flush(); } return {}; }   // B's read lands mid-checks
      if (p.startsWith('/tron/quote')) return Q(10360000);
      if (p === '/tron/intents') { intents++; return {}; }
      return {};
    } });
    E.el('tr-bb-lunc').value = '10';
    await E.M.openBuy('A'); await flush();                                     // A: enough approved
    readAllowance = () => new Promise(r => { bRead = r; });                   // B's read will be held
    const b = E.M.openBuy('B'); await flush();
    E.M.quote();                                                               // the amount entered after B's quote
    ok('B on screen at 22000000, Pay on', E.el('tr-bb-sum').innerHTML.includes('at least 22000000 TRX') && E.el('tr-bb-pay').disabled === false, E.el('tr-bb-sum').innerHTML.match(/at least [^<]*/));
    readAllowance = async () => 0n;                                           // what Pay's own read sees
    await E.M.pay(); await b; await flush();
    ok('first click: nothing registered, nothing to sign, the higher total shown', intents === 0 && !E.calls.some(c => c[0] === 'build')
      && /now needs at least 24760000 TRX \(it was 22000000\)/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
    await E.M.pay(); await flush();
    ok('second click on the total now shown: registered, then the approve', intents === 1 && E.calls.some(c => c[0] === 'build' && /approve/.test(c[1])));
  }
  // 2. Pay for A, its check held; B opened and shown at 13.96; then A's check finishes
  {
    let intents = 0, releaseA = null;
    const E = mk({ allowance: async () => 10n ** 12n, api: (p, body) => {
      if (p === '/tron/policy') return Promise.resolve({});
      if (p === '/tron/offers/A' && releaseA === undefined) return new Promise(r => { releaseA = () => r(offer('A')); });
      if (p.startsWith('/tron/offers/')) return Promise.resolve(offer(p.split('/').pop()));
      if (p.startsWith('/tron/holds/')) return Promise.resolve({});
      if (p === '/tron/quote?offer=A') return Promise.resolve(Q(10360000));
      if (p === '/tron/quote?offer=B') return Promise.resolve(Q(13960000));
      if (p === '/tron/intents') { intents++; return Promise.resolve({}); }
      return Promise.resolve({});
    } });
    E.el('tr-bb-lunc').value = '10';
    await E.M.openBuy('A'); await flush();
    releaseA = undefined;                                                      // Pay's fresh read of A will be held
    const pa = E.M.pay(); await flush();
    await E.M.openBuy('B'); await flush();
    ok('B shows its own 13960000', E.el('tr-bb-sum').innerHTML.includes('13960000 TRX to the relayer'));
    const msgB = E.el('tr-bb-msg').textContent;
    releaseA(); await pa; await flush();
    ok('A’s check finishing changes nothing on B: its fee stays', E.el('tr-bb-sum').innerHTML.includes('13960000 TRX to the relayer') && E.M.getQuote().offer === 'B' && E.M.getQuote().network_fee === '13960000');
    ok('no message of A’s on B, and nothing registered', E.el('tr-bb-msg').textContent === msgB && !/10360000/.test(E.el('tr-bb-msg').textContent) && intents === 0, E.el('tr-bb-msg').textContent);
  }
}

group('#102 review 5: the offer being paid stays on screen through the wallet prompt');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000',
    remaining_lunc: '50000000', expires: t0() + 86400 }, over);
  const Q = fee => ({ network_fee: String(fee), energy_price: 100, trx_usd: 0.271 });
  const mk = (env = {}) => load(Object.assign({ usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' },
    pin: () => POLICY, lockState: async () => 'none', allowance: async () => 10n ** 12n,
    toRaw: v => { if (!String(v).trim()) throw Object.assign(new Error('empty'), { code: 'empty' }); return '10000000'; } }, env));
  // the registration comes after a hash (crypto.subtle answers off the event loop): wait for it, up to 3 s
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 10)); await flush(); };
  const api = (hold, intents) => (p, body) => {
    if (p === '/tron/policy') return Promise.resolve({});
    if (p.startsWith('/tron/offers/')) return Promise.resolve(offer(p.split('/').pop()));
    if (p.startsWith('/tron/holds/')) return Promise.resolve({});
    if (p === '/tron/quote?offer=A') return Promise.resolve(Q(13960000));
    if (p === '/tron/quote?offer=B') return Promise.resolve(Q(10360000));
    if (p === '/tron/intents') { intents.push(body); return new Promise(r => { hold.release = () => r({}); }); }
    return Promise.resolve({});
  };

  // 1. Pay for A (13.96 TRX), its registration held; B opened and Pay pressed; then A's registration answers
  {
    const hold = {}, intents = [], seen = [];
    let E;
    E = mk({ api: api(hold, intents), sign: async () => {
      // what the buyer sees while the wallet asks for the signature
      seen.push({ offer: E.M.getBuying() && E.M.getBuying().id, sum: E.el('tr-bb-sum').innerHTML, msg: E.el('tr-bb-msg').textContent,
        open: !E.el('tr-buybox').hidden, pay: E.el('tr-bb-pay').disabled, ro: E.el('tr-bb-lunc').readOnly });
    } });
    E.el('tr-bb-lunc').value = '10';
    await E.M.openBuy('A'); await flush();
    ok('A on screen at 13960000, Pay on', E.el('tr-bb-sum').innerHTML.includes('13960000 TRX to the relayer') && E.el('tr-bb-pay').disabled === false);
    const pa = E.M.pay(); await until(() => hold.release);
    ok('A’s registration is out, held', intents.length === 1 && typeof hold.release === 'function');
    await E.M.openBuy('B'); await flush();
    ok('B cannot be opened meanwhile: A stays on screen with its fee', E.M.getBuying().id === 'A' && E.el('tr-bb-sum').innerHTML.includes('13960000 TRX to the relayer')
      && !E.el('tr-bb-sum').innerHTML.includes('10360000') && !E.el('tr-buybox').hidden);
    ok('the buyer is told why', /being paid: confirm or reject it in your Tron wallet/.test(E.el('tr-status').textContent), E.el('tr-status').textContent);
    ok('Pay stays off and the amount cannot be changed', E.el('tr-bb-pay').disabled === true && E.el('tr-bb-lunc').readOnly === true);
    E.M.quote();                                             // an amount typed, or a late quote, redraws nothing
    ok('the form is not redrawn while A is paid', E.el('tr-bb-pay').disabled === true && E.el('tr-bb-sum').innerHTML.includes('13960000 TRX to the relayer'));
    await E.M.pay(); await flush();
    ok('Pay pressed again: nothing more registered', intents.length === 1);
    hold.release(); await pa; await flush();
    ok('one signature asked, for A', seen.length === 1 && seen[0].offer === 'A', JSON.stringify(seen));
    ok('at the prompt: A’s form open with its 13960000 fee, B’s fee nowhere', seen[0].open && seen[0].sum.includes('13960000 TRX to the relayer') && !seen[0].sum.includes('10360000'));
    ok('at the prompt: the message names the lock and its 13960000 TRX', /Sign in TronLink: lock .* USDT and 13960000 TRX/.test(seen[0].msg), seen[0].msg);
    ok('at the prompt: Pay off, amount fixed', seen[0].pay === true && seen[0].ro === true);
    ok('A done: its own form closed, the hold lifted', E.el('tr-buybox').hidden === true && E.M.getBuying() === null && E.el('tr-bb-lunc').readOnly === false && E.el('tr-status').textContent === '');
    await E.M.openBuy('B'); await flush();
    ok('then B opens, with its own 10360000', E.M.getBuying().id === 'B' && E.el('tr-bb-sum').innerHTML.includes('10360000 TRX to the relayer') && E.el('tr-bb-pay').disabled === false);
  }
  // 2. the lock rejected in the wallet: A's form stays with the reason, and B can be opened after
  {
    const hold = {}, intents = [];
    const E = mk({ api: api(hold, intents), sign: async () => { throw new Error('User rejected the request'); } });
    E.el('tr-bb-lunc').value = '10';
    await E.M.openBuy('A'); await flush();
    const pa = E.M.pay(); await until(() => hold.release);
    hold.release(); await pa; await flush();
    ok('rejected: A still on screen, told nothing was locked', E.M.getBuying().id === 'A' && !E.el('tr-buybox').hidden && /Cancelled in the Tron wallet/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
    ok('the hold is lifted', E.el('tr-bb-lunc').readOnly === false);
    await E.M.openBuy('B'); await flush();
    ok('B opens', E.M.getBuying().id === 'B' && E.el('tr-bb-sum').innerHTML.includes('10360000 TRX to the relayer'));
  }
}

group('#102 review 6: the amount signed is the one shown, and one prompt across Terra accounts');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = (id, over = {}) => Object.assign({ id, price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000000000',
    remaining_lunc: '50000000000000', expires: t0() + 86400 }, over);
  const Q = fee => ({ network_fee: String(fee), energy_price: 100, trx_usd: 0.271 });
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 10)); await flush(); };
  // the USDT follows the amount as tron-htlc.js works it out: 5 000 000 LUNC -> 190 USDT, 3 000 000 -> 114
  const mk = (env = {}) => load(Object.assign({ usdtFor: (l, price) => (BigInt(l) * BigInt(price) + 10n ** 12n - 1n) / 10n ** 12n, tronFeeFor: () => 1000000n, buys: {},
    S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, pin: () => POLICY, lockState: async () => 'none', allowance: async () => 10n ** 12n,
    toRaw: v => { if (!String(v).trim()) throw Object.assign(new Error('empty'), { code: 'empty' }); return String(BigInt(String(v).trim()) * 1000000n); } }, env));

  // 1. Pay for 5 000 000 LUNC, the fresh offer read held; the amount changed to 3 000 000 meanwhile
  {
    const intents = [], seen = [];
    let holdOffer = false, releaseOffer = null, E;
    E = mk({ sign: async () => { seen.push({ sum: E.el('tr-bb-sum').innerHTML, msg: E.el('tr-bb-msg').textContent, lunc: E.el('tr-bb-lunc').value }); },
      api: (p, body) => {
        if (p === '/tron/policy') return Promise.resolve({});
        if (p.startsWith('/tron/offers/')) return holdOffer ? new Promise(r => { releaseOffer = () => r(offer('A')); }) : Promise.resolve(offer('A'));
        if (p.startsWith('/tron/holds/')) return Promise.resolve({});
        if (p.startsWith('/tron/quote')) return Promise.resolve(Q(10360000));
        if (p === '/tron/intents') { intents.push(body); return Promise.resolve({}); }
        return Promise.resolve({});
      } });
    await E.M.openBuy('A'); await flush();
    E.el('tr-bb-lunc').value = '5000000'; E.M.quote();
    ok('5 000 000 LUNC on screen: 191000000 USDT to pay', E.el('tr-bb-sum').innerHTML.includes('191000000 USDT'));
    holdOffer = true;
    const pa = E.M.pay(); await until(() => releaseOffer);
    E.el('tr-bb-lunc').value = '3000000'; E.M.quote();       // changed while Pay's checks run
    holdOffer = false; releaseOffer(); await pa; await flush();
    ok('the amount changed after the click: nothing registered, nothing signed', intents.length === 0 && seen.length === 0 && !E.calls.some(c => c[0] === 'build'));
    ok('the buyer is told, and the form shows the new total', /amount changed after Pay was pressed/.test(E.el('tr-bb-msg').textContent)
      && E.el('tr-bb-sum').innerHTML.includes('115000000 USDT') && !E.el('tr-bb-sum').innerHTML.includes('191000000'), E.el('tr-bb-msg').textContent);
    await E.M.pay(); await until(() => seen.length);
    ok('Pay again: one buy registered, for 3 000 000 LUNC', intents.length === 1 && intents[0].terms.amount === '114000000', JSON.stringify(intents[0]));
    ok('at the prompt the form and the lock agree: 115000000 USDT', seen.length === 1 && seen[0].sum.includes('115000000 USDT') && /lock 115000000 USDT/.test(seen[0].msg) && !/191000000/.test(seen[0].sum + seen[0].msg), JSON.stringify(seen));
  }
  // 2. Pay from Terra account A, its registration held; account B opened on the same Tron wallet, Pay pressed
  {
    const B = 'terra1' + 'b'.repeat(38);
    const S = { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' };
    const intents = [], hold = {};
    let signs = 0;
    const E = mk({ S, sign: async () => { signs++; }, api: (p, body) => {
      if (p === '/tron/policy') return Promise.resolve({});
      if (p.startsWith('/tron/offers/')) return Promise.resolve(offer('A'));
      if (p.startsWith('/tron/holds/')) return Promise.resolve({});
      if (p.startsWith('/tron/quote')) return Promise.resolve(Q(10360000));
      if (p === '/tron/intents') { intents.push(body); return new Promise(r => { hold.release = () => r({}); }); }
      return Promise.resolve({});
    } });
    await E.M.openBuy('A'); await flush();
    E.el('tr-bb-lunc').value = '5000000'; E.M.quote();
    const pa = E.M.pay(); await until(() => hold.release);
    S.ADDR = B; S.SAVED.addr = B; E.M.showRoom(B);         // what the Terra account change does
    ok('account B open while A’s buy is being signed: Pay off', E.el('tr-bb-pay').disabled === true);
    await E.M.pay(); await flush();
    ok('Pay pressed from B: no second registration, told why', intents.length === 1 && /being paid/.test(E.el('tr-status').textContent), E.el('tr-status').textContent);
    hold.release(); await pa; await flush();
    ok('one wallet prompt, for A’s buy', signs === 1);
    ok('A done: its form is closed, with nothing to pay on it', E.el('tr-buybox').hidden === true && E.el('tr-bb-pay').disabled === true);
    await E.M.openBuy('A'); await flush();
    ok('and B opens an offer: Pay on', E.el('tr-bb-pay').disabled === false);
  }
  // 3. both started before either registered: B's checks reach the registration after A's has begun
  {
    const B = 'terra1' + 'b'.repeat(38);
    const S = { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' };
    const intents = [], hold = {}, offers = [];
    let signs = 0, holdOffers = false;
    const E = mk({ S, sign: async () => { signs++; }, api: (p, body) => {
      if (p === '/tron/policy') return Promise.resolve({});
      if (p.startsWith('/tron/offers/')) return holdOffers ? new Promise(r => offers.push(() => r(offer('A')))) : Promise.resolve(offer('A'));
      if (p.startsWith('/tron/holds/')) return Promise.resolve({});
      if (p.startsWith('/tron/quote')) return Promise.resolve(Q(10360000));
      if (p === '/tron/intents') { intents.push(body); return new Promise(r => { hold.release = () => r({}); }); }
      return Promise.resolve({});
    } });
    await E.M.openBuy('A'); await flush();
    E.el('tr-bb-lunc').value = '5000000'; E.M.quote();
    holdOffers = true;
    const pa = E.M.pay(); await until(() => offers.length === 1);
    S.ADDR = B; S.SAVED.addr = B; E.M.showRoom(B);
    const pb = E.M.pay(); await until(() => offers.length === 2);
    offers[0](); await until(() => hold.release);             // A registers first
    offers[1](); await pb; await flush();                      // B reaches the registration after
    ok('B stops before registering: one intent', intents.length === 1 && /being paid/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
    hold.release(); await pa; await flush();
    ok('and one wallet prompt', signs === 1);
  }
}

group('#102, Pablo: the cost line as the buyer reads it, with the real amount formatter');
{
  // the shipped formatter of amount.js, not a stub
  const POLICY = { answer_window_sec: 900, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = { id: 'o1', price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000', remaining_lunc: '50000000', expires: t0() + 86400 };
  // Nans' example: 100 USDT, the 1 USDT minimum fee, a 10.36 TRX quote, 100 sun energy, TRX at $0.271
  const view = async allowance => {
    const E = load({ formatRaw: REAL_FORMAT, tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO }, usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, pin: () => POLICY, lockState: async () => 'none',
      allowance: async () => allowance, toRaw: () => '2631578947',
      api: async p => p.startsWith('/tron/quote') ? { network_fee: '10360000', energy_price: 100, trx_usd: 0.271 } : offer });
    E.el('tr-bb-lunc').value = '2631.578947';
    E.M.setBuying(offer);
    await E.M.loadQuote('o1');
    return E.el('tr-bb-sum').innerHTML;
  };
  const h = await view(0n);
  ok('All fees: about $7.06, 7.06% of the deal (1 USDT + 22.36 TRX at $0.271)', h.includes('about $7.06, 7.06% of the deal (1 USDT + 22.36 TRX at $0.271)'), (h.match(/All fees<\/span><b>([^<]*)/) || [])[1]);
  ok('no six-decimal dollars, no truncated share', !/\$7\.05956|7\.0%|7\.05%/.test(h));
  ok('keep at least 24.76 TRX; approve and lock', h.includes('at least 24.76 TRX') && h.includes('about 12 TRX of energy (approve and lock)'));
  const l = await view(10n ** 12n);
  ok('enough approved: 20.06 TRX, $6.44, 6.44%, lock only', l.includes('about $6.44, 6.44% of the deal (1 USDT + 20.06 TRX at $0.271)') && l.includes('(lock only: enough is approved already)'), (l.match(/All fees<\/span><b>([^<]*)/) || [])[1]);
}

group('audit C022: the relayer’s answer is read, a hold is shown as a hold');
{
  const claiming = (extra = {}) => record('claiming', t0() + 5000, Object.assign({ hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: t0() + 1200, since: t0() }, extra));
  const relayer = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('no body'); return body; } });
  const TRON = { chain: 'tron', terraLockId: 7, lock: ID, terra: {}, tron: {}, done: false, stuck: false, log: [] };
  // audit C027: no first handoff the relayer would refuse for time; the buyer claims at once
  {
    let posted = 0;
    const late = claiming({ terraTimeout: t0() + 300 + 60 });       // exactly the margin + the allowance: refused, as the relayer would
    const E = load({ buys: late, fetch: async () => { posted++; return relayer(200, TRON)(); }, api: async () => ({}) });
    await E.M.handToRelayer(A, ID, E.buy());
    ok('too close to the end for the relayer: the secret is not sent', posted === 0 && E.buy().relay === 'late' && /claim the LUNC yourself now/.test(E.buy().problem || ''), JSON.stringify(E.buy()));
    const T2 = await import(pathToFileURL(path.resolve('assets/js/tron-tx.js')).href);
    const sc = T2.selfClaimProblems({ l: { status: 'open', hash: 'ab'.repeat(32), recipient: A, timeout: t0() + 360 }, b: E.buy(), me: A, now: t0(), claimMargin: 300, canSign: true });
    ok('and the buyer may claim it themselves right away, with time left', sc.length === 0, sc.join('; '));
    posted = 0;
    const ok1 = claiming({ terraTimeout: t0() + 300 + 61 });
    const F = load({ buys: ok1, fetch: async () => { posted++; return relayer(200, TRON)(); }, api: async () => ({}) });
    await F.M.handToRelayer(A, ID, F.buy());
    ok('one second more: handed over, and accepted', posted === 1 && F.buy().relay === 'accepted', JSON.stringify(F.buy()));
    // C027-02: the last handoff taken, then the relayer silent: the buyer's own claim opens at the margin, not 180 s later
    const at = left => T2.selfClaimProblems({ l: { status: 'open', hash: 'ab'.repeat(32), recipient: A, timeout: t0() + left }, b: F.buy(), me: A, now: t0(), claimMargin: 300, canSign: true });
    ok('handed over at 361 s left: the relayer gets its turn above the margin', at(301).some(x => /still claiming/.test(x)));
    ok('from the margin down to half of it the buyer can claim, a 150 s window', at(300).length === 0 && at(151).length === 0 && at(150).some(x => /too close/.test(x)));
    // C027-03: a handoff already taken is re-sent (answered from the relayer's store) whatever the time left
    posted = 0;
    const G = load({ buys: claiming({ terraTimeout: t0() + 200, relay: 'accepted' }), fetch: async () => { posted++; return relayer(200, TRON)(); }, api: async () => ({}) });
    await G.M.handToRelayer(A, ID, G.buy());
    ok('a pair the relayer already holds: still re-sent near the end, never marked late', posted === 1 && G.buy().relay === 'accepted');
    // DEC13, #119 review: the same recovery instructions as on GRAM. "Claim it yourself" only while the button is there (margin 300: more than 150 s)
    for (const [left, self] of [[360, true], [151, true], [150, false], [60, false]]) {
      const H = load({ buys: claiming({ terraTimeout: t0() + left }), fetch: async () => { posted++; return relayer(200, TRON)(); }, api: async () => ({}) });
      const back = new Date(Number(H.buy().terms.timeout) * 1000).toLocaleString();
      await H.M.handToRelayer(A, ID, H.buy());
      const p = H.buy().problem || '';
      ok(`DEC13: ${left} s left, not handed over: ${self ? 'claim yourself' : 'no "claim yourself", when the USDT comes back'}`,
        self ? /claim the LUNC yourself now/.test(p) : !/yourself/.test(p) && p.includes(back) && /Get my USDT back/.test(p), p);
      const button = !T2.selfClaimProblems({ l: { status: 'open', hash: 'ab'.repeat(32), recipient: A, timeout: t0() + left }, b: H.buy(), me: A, now: t0(), claimMargin: 300, canSign: true }).length;
      ok(`DEC13: ${left} s left: the button and the message agree`, button === self);
    }
    // #119 review: the saved message follows the clock: "claim yourself" at 160 s goes once the button does
    {
      const realNow = Date.now, end = t0() + 160;
      const K = load({ buys: claiming({ terraTimeout: end }), fetch: async () => { throw new Error('not to be called'); }, api: async () => ({}),
        getJSON: async () => ({ data: { status: 'open', timeout: end, hash: 'ab'.repeat(32), recipient: A } }) });
      await K.M.watchBuys();
      const first = K.buy().problem || '';
      Date.now = () => realNow() + 20000;
      try { await K.M.watchBuys(); } finally { Date.now = realNow; }
      const then = K.buy().problem || '';
      ok('a saved "claim yourself" is replaced on the round after the button goes', /claim the LUNC yourself now/.test(first) && !/yourself/.test(then) && /Get my USDT back/.test(then), first + ' | ' + then);
    }
    // #119 review 2: three rounds on the card itself, the middle one with the lock unreadable
    for (const down of [false, true]) {
      const realNow = Date.now, end = t0() + 160;
      let read = async () => ({ data: { status: 'open', timeout: end, hash: 'ab'.repeat(32), recipient: A } });
      const good = read;
      const K = load({ buys: claiming({ terraTimeout: end, relay: down ? 'accepted' : null }), fetch: async () => { throw new Error('down'); }, api: async () => ({}), getJSON: async u => read(u) });
      const card = async () => { await K.M.watchBuys(); const h = K.html(); return { h, asks: /claim the LUNC yourself (now|when)/.test(h), button: /tr-selfclaim/.test(h), unsure: /still needs confirmation/.test(h) }; };
      const a = await card();
      let b, c;
      Date.now = () => realNow() + 20000;
      try { read = async () => { throw new Error('lcd'); }; b = await card(); read = good; c = await card(); } finally { Date.now = realNow; }
      const what = down ? 'the relayer unreachable' : 'not handed over';
      ok(what + ', time left: instruction and button on the card', a.asks && a.button && !a.unsure, a.h);
      ok(what + ', past the cut and the lock cannot be read: neither, and it says so', !b.asks && !b.button && b.unsure && /USDT comes back/.test(b.h), b.h);
      ok(what + ', read again: neither, nothing left to confirm', !c.asks && !c.button && !c.unsure && /USDT comes back/.test(c.h), c.h);
    }
    // a watch-only wallet has no button at any time
    for (const down of [false, true]) {
      const W = load({ S: { ADDR: A, SAVED: { addr: A } }, buys: claiming({ terraTimeout: t0() + 250, relay: down ? 'accepted' : null }), fetch: async () => { throw new Error('down'); }, api: async () => ({}) });
      await W.M.handToRelayer(A, ID, W.buy());
      const p = W.buy().problem || '';
      ok('watch-only, ' + (down ? 'the relayer unreachable' : 'not handed over') + ': no "claim yourself", how to claim, and when the USDT comes back',
        !/yourself/.test(p) && /watch-only here/.test(p) && p.includes(new Date(Number(W.buy().terms.timeout) * 1000).toLocaleString()), p);
    }
    for (const [left, self] of [[200, true], [100, false]]) {
      const J = load({ buys: claiming({ terraTimeout: t0() + left, relay: 'accepted' }), fetch: async () => { throw new Error('down'); }, api: async () => ({}) });
      await J.M.handToRelayer(A, ID, J.buy());
      const p = J.buy().problem || '';
      ok(`DEC13: the relayer unreachable with ${left} s left: ${self ? 'claim when the button appears' : 'too late to claim, when the USDT comes back'}`,
        self ? /when the button appears/.test(p) : !/button appears/.test(p) && /too late to claim/.test(p) && /USDT comes back/.test(p), p);
    }
  }
  // 1. HTTP 200 with the secret held back
  {
    const held = claiming();   // one t0(): the deadline compared below is this one (Pablo, #109)
    const E = load({ buys: held, fetch: relayer(200, Object.assign({}, TRON, { withheld: true })), api: async () => ({}) });
    await E.M.handToRelayer(A, ID, E.buy());
    const h = E.html();
    ok('a 200 hold is recorded as held', E.buy().relay === 'held', E.buy().relay);
    ok('the buyer reads that the relayer will not claim, with the lock’s end', /holds back and will not claim it/.test(h) && /The seller’s lock ends at/.test(h) && !/accepted the claim|is sending it|is claiming/.test(h), h);
    ok('their own claim is offered at once, not after 180 s', /tr-selfclaim/.test(h));
    ok('reopened: still held, the same deadline', /holds back/.test(E.html()) && E.buy().terraTimeout === held[ID].terraTimeout);
  }
  // 2. accepted, no hold: accepted first, paid only once Terra says claimed
  {
    let claimed = false;
    const E = load({ buys: claiming(), fetch: relayer(200, TRON), api: async () => ({}),
      getJSON: async u => /\/smart\//.test(u) ? { data: { status: claimed ? 'claimed' : 'open', timeout: t0() + 1200 } } : { data: {} } });
    await E.M.handToRelayer(A, ID, E.buy());
    ok('accepted: shown as accepted, not as received', /accepted the claim and is sending it/.test(E.html()) && E.buy().stage === 'claiming');
    await E.M.watchBuys(); await flush();
    ok('Terra still open: no receipt claimed', E.buy().stage === 'claiming');
    claimed = true;
    await E.M.watchBuys(); await flush();
    ok('Terra says claimed: only now received', E.buy().stage === 'received');
  }
  // 3. a 429, and an older relayer's 200 with no usable body
  for (const [name, f] of [['429', relayer(429, { error: 'too many requests' })], ['an empty 200', relayer(200, {})], ['a 200 with no body', relayer(200, undefined)]]) {
    const E = load({ buys: claiming({ since: t0() - 200 }), fetch: f, api: async () => ({}) });
    await E.M.handToRelayer(A, ID, E.buy());
    const h = E.html();
    ok(name + ': not confirmed, never claiming', /not confirmed by it yet/.test(h) && !/accepted the claim|holds back/.test(h), h);
    ok(name + ': the buyer’s own claim stays there after 180 s', /tr-selfclaim/.test(h));
    if (name === '429') ok('429: the retry warning stays', /busy \(429\), trying again/.test(E.buy().problem || ''), E.buy().problem);
  }
}

group('audit C023 and C024: the buyer’s own claim, reviewed before any estimate, checked again before signing');
{
  const ME = A;
  const base = extra => record('claiming', t0() + 5000, Object.assign({ hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: t0() + 1200, since: t0() - 200, relay: 'accepted' }, extra));
  const lockOk = () => ({ status: 'open', hash: 'ab'.repeat(32), recipient: ME, timeout: t0() + 1200 });
  const run = async ({ buys, agree = true, lock = lockOk, during, S, sendErr } = {}) => {
    const ev = [], errs = [];
    let E;
    const env = { buys: buys || base(), api: async () => ({}), S,
      getJSON: async u => { if (/\/smart\//.test(u)) { ev.push('lock-read'); const l = lock(); if (l instanceof Error) throw l; return { data: l }; } ev.push('other:' + u); return { data: {} }; },
      sendSwap: async (from, steps, m, net, memo, fee) => { ev.push('send:' + fee); if (sendErr) throw new Error(sendErr); return { hash: 'AB'.repeat(32), wait: async () => ({}) }; },
      consent: async (title, lines, payload, go) => {
        ev.push('consent'); E.lines = lines; E.payload = payload;
        if (during) during(E);
        if (agree) { try { await go('m', () => {}); } catch (e) { errs.push(e.message); } }
      } };
    E = load(env);
    await E.M.selfClaim(ME, ID, { disabled: false }); await flush();
    return { E, ev, errs, sends: ev.filter(x => x.startsWith('send')).length };
  };
  // C023
  {
    const r = await run({ agree: false });
    ok('C023: nothing estimated or read with the secret before the review', r.ev[0] === 'consent' && !r.ev.some(x => x.startsWith('send')), JSON.stringify(r.ev));
    ok('C023: the review shows the ceiling and who is paid', r.E.lines.some(l => l[0] === 'Network fee' && /^at most /.test(l[1])) && r.E.lines.some(l => l[0] === 'Paid to' && /this account/.test(l[1])) && r.E.lines.some(l => l[0] === 'Contract'), JSON.stringify(r.E.lines));
    ok('C023: the secret is not in the reviewed payload', !/ee{10}/.test(r.E.payload));
    ok('C023: dismissed: no estimate, nothing handed to the wallet', r.sends === 0);
    const hi = await run({ sendErr: 'the network fee is now 9 LUNC, more than the 1 LUNC shown in the review. Nothing was signed; review it again.' });
    ok('C023: agreed, then above the ceiling: stopped, worded against the ceiling shown', hi.sends === 1 && /above the .* LUNC ceiling shown. Nothing was signed/.test(hi.errs[0] || ''), JSON.stringify(hi.errs));
    ok('C023: the agreement comes before the estimate', hi.ev.indexOf('consent') < hi.ev.findIndex(x => x.startsWith('send')));
  }
  // C024
  {
    const r = await run({ buys: base({ since: t0() - 181, terraTimeout: t0() + 151 }), lock: () => Object.assign(lockOk(), { timeout: t0() + 151 }) });
    ok('C024: eligible at 181 s and 151 s left: a fresh lock read after the review, then one handoff', r.sends === 1 && r.ev.indexOf('consent') < r.ev.indexOf('lock-read') && r.ev.indexOf('lock-read') < r.ev.findIndex(x => x.startsWith('send')), JSON.stringify(r.ev));
    const cases = [
      ['180 s elapsed', { buys: base({ since: t0() - 180 }) }, /still claiming/],
      ['150 s left on a fresh read', { lock: () => Object.assign(lockOk(), { timeout: t0() + 150 }) }, /too close/],
      ['151 to 150 s during the review', { buys: base({ terraTimeout: t0() + 151 }), lock: () => Object.assign(lockOk(), { timeout: t0() + 150 }) }, /too close/],
      ['the account changed during the review', { during: () => { /* set below */ } }, /account changed/],
      ['another beneficiary', { lock: () => Object.assign(lockOk(), { recipient: 'terra1' + 'z'.repeat(38) }) }, /does not pay this account/],
      ['the lock already claimed', { lock: () => Object.assign(lockOk(), { status: 'claimed' }) }, /is claimed/],
      ['the read failing', { lock: () => new Error('502') }, /could not be read/],
      ['a watch-only account', { S: { ADDR: A, SAVED: { addr: A } } }, /watch-only/],
    ];
    for (const [name, o, why] of cases) {
      if (name === 'the account changed during the review') {
        const S = { ADDR: A, SAVED: { blob: 'x', addr: A } };
        o.S = S; o.during = () => { S.ADDR = 'terra1' + 'y'.repeat(38); };
      }
      const x = await run(o);
      ok('C024: ' + name + ': nothing handed off, told why', x.sends === 0 && why.test(x.errs[0] || '') && /Nothing was signed/.test(x.errs[0] || ''), JSON.stringify(x.errs));
    }
    const clk = await (async () => { const ev = []; let E; E = load({ buys: base(), api: async () => ({}), clockProblem: async () => 'this device’s clock is 4 min off',
      getJSON: async u => ({ data: lockOk() }), sendSwap: async () => { ev.push('send'); return { hash: 'AB'.repeat(32), wait: async () => ({}) }; },
      consent: async (t, l, p, go) => { try { await go('m', () => {}); } catch (e) { ev.push(e.message); } } });
      await E.M.selfClaim(ME, ID, { disabled: false }); return ev; })();
    ok('C024: clock drift: nothing handed off', !clk.includes('send') && /clock/.test(clk[0] || ''), JSON.stringify(clk));
  }
}

group('#105 review: the claim is checked again after the last wait, and goes out from the reviewed account');
{
  const ME = A, OTHER = 'terra1' + 'y'.repeat(38);
  const sleep = async ms => { clockMs += ms; await flush(); };
  const attempt = async ({ left = 151, during = null, wait = 0 } = {}) => {
    const S = { ADDR: ME, SAVED: { blob: 'x', addr: ME }, MNEMONIC: 'm' };
    const sends = [], errs = [];
    const timeout = t0() + left;
    const E = load({ S, api: async () => ({}),
      buys: record('claiming', t0() + 5000, { hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: timeout, since: t0() - 200, relay: 'accepted' }),
      getJSON: async u => /\/smart\//.test(u) ? { data: { status: 'open', hash: 'ab'.repeat(32), recipient: ME, timeout } } : { data: {} },
      // the last network wait before the handoff: the clock lookup
      clockProblem: async () => { if (wait) await sleep(wait); if (during) during(S); return ''; },
      sendSwap: async from => { sends.push(from); return { hash: 'AB'.repeat(32), wait: async () => ({}) }; },
      consent: async (t, l, p, go) => { try { await go('m', () => {}); } catch (e) { errs.push(e.message); } } });
    await E.M.selfClaim(ME, ID, { disabled: false }); await flush();
    return { sends, errs };
  };
  const ctl = await attempt();
  ok('control: 151 s left, the account unchanged: one handoff, from the reviewed account', ctl.sends.length === 1 && ctl.sends[0] === ME, JSON.stringify(ctl));
  const slow = await attempt({ left: 151, wait: 2100 });
  ok('a 2 s clock lookup takes it from 151 to 149 s left: no handoff', slow.sends.length === 0 && /too close/.test(slow.errs[0] || ''), JSON.stringify(slow));
  const acct = await attempt({ during: S => { S.ADDR = OTHER; S.SAVED.addr = OTHER; } });
  ok('the account switched during the lookup: no handoff', acct.sends.length === 0 && /account changed/.test(acct.errs[0] || ''), JSON.stringify(acct));
  const watch = await attempt({ during: S => { delete S.SAVED.blob; delete S.MNEMONIC; } });
  ok('switched to watch-only during the lookup: no handoff', watch.sends.length === 0 && /watch-only/.test(watch.errs[0] || ''), JSON.stringify(watch));
}

group('refundOutcome');
const RO = REAL_TX.refundOutcome, n = t0();
ok('refunded', RO({ state: 'refunded', now: n }).next === 'refunded');
ok('claimed', RO({ state: 'claimed', now: n }).next === 'claimed');
ok('failed receipt: retry', RO({ state: 'open', receipt: { ok: false, result: 'REVERT' }, now: n }).next === 'retry');
ok('good receipt, state behind: wait', RO({ state: 'open', receipt: { ok: true }, now: n }).next === 'wait');
ok('no receipt, before expiration and grace: wait', RO({ state: 'open', receipt: null, expiration: n * 1000 - 30000, now: n }).next === 'wait');
ok('no receipt, past expiration and grace: retry', RO({ state: 'open', receipt: null, expiration: n * 1000 - 61000, now: n }).next === 'retry');


group('audit C020/C036: a buy this device does not hold is found on the offers service, refund only');
{
  const T = Object.assign(terms(t0() + 3600), { taker_ref: await REAL_HTLC.takeRefOf(A, 'o1', '10000000') });
  const RID = await REAL_HTLC.lockIdOf(T);
  const listed = (over = {}) => async () => ({ buys: [Object.assign({ lock_id: RID, status: 'locked', created: t0() - 600, tron_timeout: T.timeout,
    lunc: '10000000', usdt: '381', fee: '1000000', terra_lock_id: 5, offer_id: 'o1', terms: T }, over)] });
  const relayed = [];
  const fetchSpy = async u => { relayed.push(String(u)); throw new Error('no relayer here'); };
  let E = load({ buys: {}, buysList: listed(), lockState: async () => 'open', fetch: fetchSpy });
  await E.M.watchBuys(); await flush();
  let b = E.M.buysOf(A)[RID];
  ok('found: kept as recovered, with the terms the lock id matches', b && b.stage === 'recovered' && b.recovered && b.terms.refund_to === BUYER_TRON && b.htlc === HTLC_NEW, JSON.stringify(b));
  ok('no secret, nothing handed to the relayer, no claim offered', !b.secret && !relayed.length && !/tr-selfclaim/.test(E.html()));
  ok('before the Tron lock ends: no refund button, the card says why', !/tr-refund-buy/.test(E.html()) && /cannot be claimed from here/.test(E.html()));
  // the lock has ended: the refund, as for any buy
  b.terms.timeout = t0() - 60; b.lookedAt = 0;
  E.store.set(KEY, JSON.stringify({ [RID]: b }));
  await E.M.watchBuys(); await flush();
  b = E.M.buysOf(A)[RID];
  ok('the lock ended and Tron says open: Get my USDT back', b.stage === 'unanswered' && b.refundable && /tr-refund-buy/.test(E.html()), JSON.stringify(b));
  ok('and the card says it was found on the service', /Found on the offers service/.test(b.problem || ''));
  await E.M.refund(A, RID, { disabled: false }, BUYER_TRON); await flush();
  ok('the refund goes to the current contract', E.calls.some(c => c[0] === 'build' && c[2] === HTLC_NEW), JSON.stringify(E.calls));
}
{
  const T = Object.assign(terms(t0() - 60), { taker_ref: await REAL_HTLC.takeRefOf(A, 'o1', '1') });
  const RID = await REAL_HTLC.lockIdOf(T);
  const one = o => async () => ({ buys: [Object.assign({ lock_id: RID, status: 'unanswered', created: t0() - 9000, lunc: '1', usdt: '381', fee: '1000000', offer_id: 'o1', terms: T }, o)] });
  let E = load({ buys: {}, buysList: one({ lock_id: 'ab'.repeat(32) }), lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok('a lock id that does not match its terms: ignored', !Object.keys(E.M.buysOf(A)).length);
  E = load({ buys: {}, buysList: one({ lock_end: 'refunded' }), lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok('a lock the service read closed: ignored', !Object.keys(E.M.buysOf(A)).length);
  E = load({ buys: { [RID]: { created: t0() - 9000, stage: 'refunded', closed: true, terms: T, usdt: '381', fee: '1000000', lunc: '1' } }, buysList: one({}), lockState: async () => 'open' });
  await E.M.watchBuys(); await flush();
  ok('a buy known here is left as it is', E.M.buysOf(A)[RID].stage === 'refunded' && !E.M.buysOf(A)[RID].recovered);
  E = load({ buys: {}, buysList: one({}), lockState: async () => 'refunded' });
  await E.M.watchBuys(); await flush(); await E.M.watchBuys(); await flush();
  ok('already refunded on Tron: closed, not shown', E.M.buysOf(A)[RID].stage === 'refunded' && E.M.buysOf(A)[RID].closed && !/data-buy/.test(E.html()));
  // a buy on the contract before the redeploy
  E = load({ buys: {}, buysList: one({}), lockState: async net => (net.htlc === HTLC ? 'open' : 'none') });
  await E.M.watchBuys(); await flush(); await E.M.watchBuys(); await flush();
  const b = E.M.buysOf(A)[RID];
  ok('found on the contract it replaced: kept there, the refund offered', b.htlc === HTLC && b.stage === 'unanswered' && b.refundable, JSON.stringify(b));
  await E.M.refund(A, RID, { disabled: false }, BUYER_TRON); await flush();
  ok('and the refund goes there', E.calls.some(c => c[0] === 'build' && c[2] === HTLC), JSON.stringify(E.calls));
}
{
  let asked = 0;
  const E = load({ buys: {}, buysList: async () => { asked++; throw Object.assign(new Error('503'), { status: 503 }); }, lockState: async () => 'open' });
  for (let k = 0; k < 4; k++) { await E.M.watchBuys(); await flush(); }
  ok('the service down: asked once, again a minute later, not every round', asked === 1, String(asked));
}


group('#108 review: a recovered buy is closed only on a confirmed end, and only this address\'s buys are taken');
{
  const T = Object.assign(terms(t0() - 60), { taker_ref: await REAL_HTLC.takeRefOf(A, 'o1', '1') });
  const RID = await REAL_HTLC.lockIdOf(T);
  const one = o => async () => ({ taker: A, buys: [Object.assign({ lock_id: RID, status: 'unanswered', created: t0() - 9000, lunc: '1', usdt: '381', fee: '1000000', offer_id: 'o1', terms: T }, o)] });
  // nothing on either contract at first, the lock visible 20 s later
  {
    let visible = false;
    const E = load({ buys: {}, buysList: one({}), lockState: async () => (visible ? 'open' : 'none') });
    await E.M.watchBuys(); await flush();
    let b = E.M.buysOf(A)[RID];
    ok('nothing on Tron yet: still watched, not closed', b.stage === 'recovered' && !b.closed && b.unseen, JSON.stringify(b));
    ok('and the card says so, with where the USDT goes back', /not visible on Tron yet/.test(E.html()) && E.html().includes(BUYER_TRON.slice(0, 8)));
    visible = true; b.lookedAt = 0; E.store.set(KEY, JSON.stringify({ [RID]: b }));
    await E.M.watchBuys(); await flush();
    b = E.M.buysOf(A)[RID];
    ok('seen 20 s later, past its timeout: the refund is offered', b.stage === 'unanswered' && b.refundable && /tr-refund-buy/.test(E.html()), JSON.stringify(b));
  }
  // the latest block says refunded, the solidified one still open
  {
    const E = load({ buys: {}, buysList: one({}), lockState: async () => 'refunded', solidLockState: async () => 'open' });
    await E.M.watchBuys(); await flush();
    const b = E.M.buysOf(A)[RID];
    ok('an end not yet solidified is not taken: the buy stays, nothing to sign meanwhile', !b.closed && b.stage === 'recovered' && b.ending === 'refunded' && !/tr-refund-buy/.test(E.html()) && /is confirming it/.test(E.html()), JSON.stringify(b));
  }
  // #108 review 2: after the stage changed, a provisional end still does not close it
  {
    let head = 'open', solid = 'open';
    const E = load({ buys: {}, buysList: one({}), lockState: async () => head, solidLockState: async () => solid });
    await E.M.watchBuys(); await flush();
    let b = E.M.buysOf(A)[RID];
    ok('recovered, expired, open: the refund is offered', b.stage === 'unanswered' && b.refundable, JSON.stringify(b));
    for (const flicker of ['claimed', 'refunded']) {
      head = flicker; b.lookedAt = 0; E.store.set(KEY, JSON.stringify({ [RID]: b }));
      await E.M.watchBuys(); await flush();
      b = E.M.buysOf(A)[RID];
      ok(`then the latest block says ${flicker}, the solidified one open: still unanswered, no button while Tron confirms`, b.stage === 'unanswered' && b.refundable && !b.closed && !/tr-refund-buy/.test(E.html()), JSON.stringify(b));
      head = 'open'; await E.M.watchBuys(); await flush(); b = E.M.buysOf(A)[RID];
      ok('open again: the button is back', !b.ending && /tr-refund-buy/.test(E.html()), JSON.stringify(b));
    }
    head = 'open'; b.lookedAt = 0; E.store.set(KEY, JSON.stringify({ [RID]: b }));
    await E.M.watchBuys(); await flush();
    ok('and a day later, the lock still open: the refund is still offered', E.M.buysOf(A)[RID].refundable && /tr-refund-buy/.test(E.html()));
  }
  // #108 review 2: a refund sent from a recovered buy, its receipt not available
  {
    let head = 'refunded', solid = 'open';
    const rec = { [RID]: { stage: 'refunding', recovered: true, created: t0() - 9000, terms: T, lunc: '1', usdt: '381', fee: '1000000', offerId: 'o1', htlc: HTLC_NEW,
      refundTx: 'ab'.repeat(32), refundAt: t0() - 30, refundExp: (t0() + 90) * 1000 } };
    const E = load({ buys: rec, buysList: async () => ({ taker: A, buys: [] }), lockState: async () => head, solidLockState: async () => solid, receipt: async () => null });
    await E.M.watchBuys(); await flush();
    ok('refunded on the latest block only: no "Your USDT is back" yet, still refunding', E.M.buysOf(A)[RID].stage === 'refunding' && !E.notes.some(n => /USDT is back/.test(n.title)), JSON.stringify(E.notes));
    solid = 'refunded';
    await E.M.watchBuys(); await flush();
    ok('once solidified: refunded, and told once', E.M.buysOf(A)[RID].stage === 'refunded' && E.notes.filter(n => /USDT is back/.test(n.title)).length === 1, JSON.stringify(E.notes));
  }
  // Pablo's #109 note: a service row with other amounts than its terms
  {
    let st = 'open';
    const E = load({ buys: {}, buysList: one({ usdt: '999999999', fee: '5' }), lockState: async () => st, solidLockState: async () => st, receipt: async () => null });
    await E.M.watchBuys(); await flush();
    let b = E.M.buysOf(A)[RID];
    ok('a recovered buy keeps the lock\'s amounts, not the row\'s', b.usdt === String(T.amount) && b.fee === String(T.fee), JSON.stringify(b));
    ok('and its card title shows them', !/999999999/.test(E.html()) && E.html().includes('LUNC for '), E.html().slice(0, 400));
    // its refund on the way, then refunded: the notice and the card's last line say what the lock returned
    E.store.set(KEY, JSON.stringify({ [RID]: Object.assign({}, b, { stage: 'refunding', refundTx: 'cd'.repeat(32), refundAt: t0() - 30, refundExp: (t0() + 90) * 1000 }) }));
    st = 'refunded';
    await E.M.watchBuys(); await flush();
    b = E.M.buysOf(A)[RID];
    const note = E.notes.find(n => /USDT is back/.test(n.title));
    ok('refunded: the notice names the lock\'s amount', b.stage === 'refunded' && note && /1000381 USDT/.test(note.text) && !/1000000004|999999999/.test(note.text), JSON.stringify(E.notes));
    ok('and so does the card\'s last line', /1000381 USDT went back to/.test(E.html()) && !/999999999/.test(E.html()));
  }
  // an answer for another address, and a buy whose taker_ref is another address's
  {
    const E = load({ buys: {}, buysList: async () => ({ taker: 'terra1someoneelse', buys: (await one({})()).buys }), lockState: async () => 'open' });
    await E.M.watchBuys(); await flush();
    ok('an answer naming another address: nothing taken', !Object.keys(E.M.buysOf(A)).length);
    const T2 = Object.assign(terms(t0() - 60), { taker_ref: await REAL_HTLC.takeRefOf('terra1someoneelsexxxxxxxxxxxxxxxxxxxxxxx', 'o1', '1') });
    const R2 = await REAL_HTLC.lockIdOf(T2);
    const F = load({ buys: {}, buysList: async () => ({ taker: A, buys: [{ lock_id: R2, status: 'unanswered', created: t0() - 9000, lunc: '1', usdt: '381', fee: '1000000', offer_id: 'o1', terms: T2 }] }), lockState: async () => 'open' });
    await F.M.watchBuys(); await flush();
    ok('a buy made for another address: its taker_ref does not match, nothing taken', !Object.keys(F.M.buysOf(A)).length);
  }
  // the owed buy on the second page
  {
    const pages = [];
    const E = load({ buys: {}, lockState: async () => 'open', buysList: async p => { pages.push(p); return /cursor=/.test(p) ? (await one({})()) : { taker: A, buys: [], next: '1.100.' + 'ab'.repeat(32) }; } });
    await E.M.watchBuys(); await flush();
    ok('the pages are followed: the owed buy on page two is found', !!E.M.buysOf(A)[RID] && pages.length === 2 && /cursor=1\.100\./.test(pages[1]), JSON.stringify(pages));
  }
}
group('#123 review: the whole Tron buy in the five languages, amounts in the language\u2019s separators');
{
  const tr = await translator(SRC);
  const LANGS = ['ru', 'fr', 'it', 'es', 'tr'];
  const escH = x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // what the page shows for these texts: the one i18n.js writes over the shipped text
  const shown = (text, lang) => tr(parse('<div>' + escH(text) + '</div>'), lang).texts.map(t => t.nodeValue).join('');
  // a word of the English originals left on a translated screen
  const EN = /\b(the|your|you|this|seller|buys?|lock(ed|s)?|nothing|was|sign|now|needs?|enter|press|claims?|relayer accepted|about|received|if it)\b/i;
  const clean = (texts, lang) => texts.filter(t => EN.test(t.replace(/Frontier|Terra Classic/g, '')));
  const P = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = { id: 'A', price: '122456000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000000000', remaining_lunc: '50000000000000', expires: t0() + 86400 };
  const base = lang => ({ lang, formatRaw: REAL_FORMAT, usdtFor: () => 122456000n, tronFeeFor: () => 1000000n, buys: {},
    S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, pin: () => P, lockState: async () => 'none', toRaw: () => '1000000000000',
    tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO } });
  const api = over => async p => over && over(p) || (p.startsWith('/tron/offers/') ? offer : p.startsWith('/tron/quote') ? { network_fee: '13960000', energy_price: 100, trx_usd: 0.271 } : {});
  const words = h => h.match(/.{64}/g).map(w => String(BigInt('0x' + w)));
  const NUM = { en: ['123.456', '13.96'], ru: ['123,456', '13,96'], fr: ['123,456', '13,96'], it: ['123,456', '13,96'], es: ['123,456', '13,96'], tr: ['123,456', '13,96'] };
  const signed = {};
  for (const lang of ['en', ...LANGS]) for (const path2 of ['approve and lock', 'lock only']) {
    const seen = [], specs = [];
    let allowance = path2 === 'lock only' ? 10n ** 12n : 0n, E;
    E = load(Object.assign(base(lang), { api: api(), allowance: async () => allowance, built: s => specs.push(s),
      sign: async () => { seen.push(E.el('tr-bb-msg').textContent); if (specs[specs.length - 1].sig === REAL_TX.SIG.approve) throw new Error('declined'); } }));
    // the approve is another transaction in a real wallet: this one stops after its prompt
    E.el('tr-bb-lunc').value = '1000000';
    await E.M.openBuy('A'); await flush();
    const sum = E.el('tr-bb-sum').innerHTML;
    E.M.pay(); for (let i = 0; i < 100 && !seen.length; i++) await new Promise(r => setTimeout(r, 10)); await flush();
    const who = lang + ', ' + path2 + ': ', prompt = shown(seen[0] || '', lang);
    ok(who + 'the prompt shows ' + NUM[lang][0] + ' USDT', prompt.includes(NUM[lang][0]) && (path2 !== 'lock only' || prompt.includes(NUM[lang][1])), prompt);
    if (lang !== 'en') {
      ok(who + 'the prompt is translated', prompt !== seen[0] && !clean([prompt]).length, prompt);
      const page = tr(parse(sum), lang);
      ok(who + 'and the cost lines under the amount', !clean(page.all()).length, JSON.stringify(clean(page.all())));
      ok(who + 'with their amounts', page.texts.some(t => t.nodeValue.includes(NUM[lang][0])), sum);
    }
    // the transaction holds base units, the same in every language
    const w = words(specs[0].param), key = path2 === 'lock only' ? [w[1], w[2], w[3], String(specs[0].callValue)].join() : w[1];
    signed[path2] = signed[path2] || key;
    ok(who + 'the transaction asks for the same base units', key === signed[path2] && key === (path2 === 'lock only' ? '122456000,1000000,13960000,13960000' : '124000000'), key);
  }
  for (const lang of LANGS) {
    // the second prompt, after an approve
    const two = 'Sign 2 of 2: lock ' + REAL_FORMAT('123456000', 6, lang) + ' USDT and ' + REAL_FORMAT('13960000', 6, lang) + ' TRX\u2026';
    ok(lang + ': "Sign 2 of 2" is translated', shown(two, lang) !== two && !clean([shown(two, lang)]).length, shown(two, lang));
    // every state of a buy, as its card draws it
    const far = t0() + 90000, mk = (stage, extra = {}, timeout = far) => ({ [ID]: Object.assign(record(stage, timeout)[ID], { hash: 'ab'.repeat(32), usdt: '123456000', lunc: '12345678000' }, extra) });
    const claiming = (relay, end, extra = {}) => mk('claiming', Object.assign({ relay, terraLockId: 7, terraTimeout: t0() + end }, extra));
    const CASES = [['paying', mk('paying')], ['sent', mk('sent')], ['announced', mk('announced')], ['handing over', claiming(null, 5000)], ['accepted', claiming('accepted', 5000)],
      ['retrying', claiming('retrying', 5000)], ['held, claim it yourself', claiming('held', 250, { claimWhy: 'withheld' })], ['held, too late', claiming('held', 100, { claimWhy: 'withheld' })],
      ['late', claiming('late', 250, { claimWhy: 'late' })], ['late, over', claiming('late', 100, { claimWhy: 'late' })], ['relayer down', claiming(null, 250, { claimWhy: 'down' })], ['relayer down, over', claiming(null, 100, { claimWhy: 'down' })],
      ['recovered', mk('recovered')], ['recovered, unseen', mk('recovered', { unseen: true })], ['unanswered', mk('unanswered')], ['unanswered, refund', mk('unanswered', { refundable: true }, t0() - 60)],
      ['refunding', mk('refunding')], ['received', mk('received')], ['done', mk('done', { sellerPaid: true })], ['refunded', mk('refunded')],
      ['handed over, relayer down', claiming('accepted', 250, { handed: true, unsure: true, claimWhy: 'down' })], ['handed over, down past the end', claiming('accepted', 100, { handed: true, unsure: true, claimWhy: 'down' })],
      ['refused check', mk('announced', { problem: 'The seller\u2019s lock did not pass the check: it ends too soon to claim safely; the seller\u2019s lock is claimed. The secret stays on this device; your USDT comes back after the timeout.' })]];
    const left = [];
    for (const [name, buys] of CASES) {
      const E = load(Object.assign(base(lang), { buys })), page = tr(parse(E.html()), lang);
      if (!page.texts.length) left.push(name + ': nothing drawn');
      for (const t of clean(page.all())) left.push(name + ': ' + t);
      if (!page.texts.some(t => t.nodeValue.includes(REAL_FORMAT('123456000', 6, lang)))) left.push(name + ': amount');
    }
    ok(lang + ': every state of a buy is translated, the held claim and the refund time included', !left.length, left.join('\n'));
    // the started-buys limit, whole, both endings
    for (const [name, m, open] of [['with a countdown', 'at most 3 takes per buyer can wait', true], ['without one', 'at most 3 takes per buyer can wait', false], ['no number given', 'takes per buyer can wait', false]]) {
      const E = load(Object.assign(base(lang), { buys: mk('cancelled', { intent: true }), api: api(p => p.startsWith('/tron/intents/') && (open ? { state: 'open', expires: t0() + 290 } : { state: 'ended' })) }));
      await E.M.waitForRoom(A, m); await flush();
      const said = E.el('tr-bb-msg').textContent, t = shown(said, lang);
      ok(lang + ': too many started buys, ' + name, /started and not finished/.test(said) && t !== said && !clean([t]).length, t);
    }
  }
}
group('DEC05: the energy of USDT on mainnet, from the quote');
{
  const P = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = { id: 'o1', price: '38000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000000000', remaining_lunc: '50000000000000', expires: t0() + 86400 };
  const Q = { network_fee: '23416000', energy_price: 100, trx_usd: 0.271, approve_energy: '101200', lock_energy: '209400', refund_energy: '158400' };
  let trx = 0n;
  const mk = over => load(Object.assign({ formatRaw: REAL_FORMAT, tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO }, usdtFor: () => 100000000n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' },
    pin: () => P, lockState: async () => 'none', toRaw: () => '2631578947', trxBalance: async () => trx,
    api: async p => p.startsWith('/tron/quote') ? Q : p.startsWith('/tron/offers/') ? offer : {} }, over));
  const E = mk({});
  E.el('tr-bb-lunc').value = '2631.578947';
  await E.M.openBuy('o1'); await flush();
  const h = E.el('tr-bb-sum').innerHTML;
  ok('approve and lock: about 32.06 TRX, not the 12 of Nile', h.includes('about 32.06 TRX of energy (approve and lock)'), h);
  ok('all fees: 55.476 TRX, 16.03% of 100 USDT', h.includes('about $16.03, 16.03% of the deal (1 USDT + 55.476 TRX at $0.271)'), (h.match(/All fees<\/span><b>([^<]*)/) || [])[1]);
  ok('to keep: 20% more of the own part, 61.888', h.includes('at least 61.888 TRX'), h);
  trx = 61887999n; await E.M.pay(); await flush();
  ok('one sun short: nothing signed', !E.calls.some(c => c[0] === 'build') && /holds 61\.887999 TRX; keep at least 61\.888 TRX/.test(E.el('tr-bb-msg').textContent), E.el('tr-bb-msg').textContent);
  trx = 61888000n; await E.M.pay(); await flush();
  ok('exactly that: it goes on', E.calls.some(c => c[0] === 'build'), E.el('tr-bb-msg').textContent);
  // #126 review: 250 USDT, the factor from 27,500 to 34,000 while the recipient
  // now holds USDT: the total falls, 55.895 to 55.476, the TRX to keep rises
  {
    let q = { network_fee: '27670000', energy_price: 100, trx_usd: 0.271, approve_energy: '87150', lock_energy: '185100' };
    const sent = [];
    const V = mk({ usdtFor: () => 250000000n, trxBalance: async () => 10n ** 9n, api: async (p, o) => {
      if (o && /intent/.test(p)) sent.push(p);
      return p.startsWith('/tron/quote') ? q : p.startsWith('/tron/offers/') ? offer : {}; } });
    const sum = () => V.el('tr-bb-sum').innerHTML, msg = () => V.el('tr-bb-msg').textContent;
    V.el('tr-bb-lunc').value = '2631.578947';
    await V.M.openBuy('o1'); await flush();
    ok('shown: 55.895 in all, 61.54 to keep', sum().includes('+ 55.895 TRX at') && sum().includes('at least 61.54 TRX'), sum());
    q = Q;
    await V.M.pay(); await flush();
    ok('Pay: redrawn with 55.476 and 61.888, and the rise is said', sum().includes('+ 55.476 TRX at') && sum().includes('at least 61.888 TRX')
      && /it now needs at least 61\.888 TRX \(it was 61\.54\)/.test(msg()) && /press Pay again\. Nothing was paid\.$/.test(msg()), msg());
    ok('nothing registered or signed before the confirmation', sent.length === 0 && !V.calls.some(c => c[0] === 'build'), JSON.stringify(sent));
    await V.M.pay(); await flush();
    ok('Pay again on what is shown: registered, then the approve', sent.length === 1 && V.calls.some(c => c[0] === 'build' && /approve/.test(c[1])), JSON.stringify(sent) + msg());
    // both down: no question
    const D = mk({ usdtFor: () => 250000000n, trxBalance: async () => 10n ** 9n, api: async p => p.startsWith('/tron/quote') ? q : p.startsWith('/tron/offers/') ? offer : {} });
    q = { ...Q, network_fee: '30000000' };
    D.el('tr-bb-lunc').value = '2631.578947'; await D.M.openBuy('o1'); await flush();
    q = Q; await D.M.pay(); await flush();
    ok('a buy that got cheaper in both goes on at the first Pay', D.calls.some(c => c[0] === 'build'), D.el('tr-bb-msg').textContent);
  }
  // the refund's own estimate
  const R = mk({ buys: record('unanswered', t0() - 60, { refundable: true }), lockState: async () => 'open' });
  await R.M.openRefundReview(A, ID); await flush();
  ok('a refund: about 16.84 TRX', R.html().includes('about 16.84 TRX of energy and bandwidth (an estimate)'), R.html());
  // why no new deal starts, whole, in each language
  const tr = await translator(SRC);
  for (const why of ['Tron network fees are too high right now', 'the relayer is waiting for more TRX']) {
    const F = mk({ api: async p => p.startsWith('/tron/quote') ? Q : p.startsWith('/tron/offers/') ? Object.assign({ paused: why }, offer) : {} });
    F.el('tr-bb-lunc').value = '2631.578947'; F.M.setBuying(offer);
    await F.M.loadQuote('o1'); await F.M.pay(); await flush();
    const said = F.el('tr-bb-msg').textContent;
    ok('nothing paid: ' + why, said === 'New USDT buys are paused: ' + why + '. Nothing was paid.' && !F.calls.some(c => c[0] === 'build'), said);
    for (const l of ['ru', 'fr', 'it', 'es', 'tr']) {
      const t = tr(parse('<p>' + said + '</p>'), l).all()[0];
      ok(l + ': the reason too', t !== said && !/\b(right now|fees are|waiting for|Nothing|paused)\b/.test(t), t);
    }
  }
}

group('#119 review 3: a confirmed handoff outlives an outage of the relayer');
{
  const real = Date.now, BASE = 1_800_000_000;
  const TRON = { chain: 'tron', terraLockId: 7, lock: ID, terra: {}, tron: {}, done: false, stuck: false, log: [] };
  // [network, seconds left at: confirmed, outage, back, past the last safe moment]
  for (const [net, confirmed, outage, back, over] of [['mainnet', 3670, 3660, 3650, 1740], ['testnet', 370, 360, 350, 140]]) {
    const END = BASE + 10000;
    let up = true, posted = 0, answer = TRON;
    const env = buys => ({ net, buys, api: async () => ({}), fetch: async () => { posted++; if (!up) throw new TypeError('Failed to fetch'); return { ok: true, status: 200, json: async () => answer }; } });
    const at = left => { Date.now = () => (END - left) * 1000; };
    const NOTHANDED = /It was not handed to the relayer|The secret stays here|the secret stays here/;
    try {
      at(confirmed);
      let E = load(env(record('claiming', END + 90000, { hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: END, since: END - confirmed })));
      const poll = async () => { await E.M.handToRelayer(A, ID, E.buy()); await flush(); };
      await poll();
      ok(net + ': confirmed', E.buy().relay === 'accepted' && E.buy().handed === true && /accepted the claim and is sending it/.test(E.html()));
      at(outage); up = false; await poll();
      ok(net + ', one failed request: the confirmation stays, its outcome is said to be open', E.buy().relay === 'accepted' && E.buy().handed === true && E.buy().unsure === true
        && /confirmed earlier that it has the claim/.test(E.html()) && /what became of it is not known yet/.test(E.html()) && !/is sending it/.test(E.html()) && !NOTHANDED.test(E.html()), E.html());
      // the page closed and opened again before the relayer is back
      const kept = JSON.parse(E.store.get(KEY.replace('testnet', net)));
      E = load(env(kept));
      ok(net + ', after a restart: the same card', /confirmed earlier that it has the claim/.test(E.html()) && !NOTHANDED.test(E.html()));
      // still down past the last safe moment: open, not "never handed over", and no promise
      at(over); await poll();
      ok(net + ', still down past the last safe moment: asked again, no button, the USDT only "if it is not claimed"', posted === 3 && E.buy().relay === 'accepted' && !/tr-selfclaim/.test(E.html())
        && /too late to claim the LUNC yourself safely. If it is not claimed, your USDT comes back/.test(E.html()) && !NOTHANDED.test(E.html()), E.html());
      // the service is back
      E = load(env(kept)); at(back); up = true; await poll();
      ok(net + ', back with too little time for a first handoff: asked a third time all the same', posted === 4 && E.buy().relay === 'accepted' && E.buy().unsure === false && !E.buy().problem && /is sending it/.test(E.html()), posted + E.html());
      answer = Object.assign({}, TRON, { withheld: true }); await poll();
      ok(net + ': and its answer is followed: held', E.buy().relay === 'held' && /holds back/.test(E.html()));
      up = false; await poll();
      ok(net + ', held, then down: still held for the buyer\u2019s own claim', E.buy().relay === 'held' && E.buy().unsure === true && /tr-selfclaim/.test(E.html()), E.html());
      // the same outage with nothing ever confirmed: the deadline for a first handoff is unchanged
      answer = TRON; up = false; at(confirmed); posted = 0;
      const N = load(env(record('claiming', END + 90000, { hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: END, since: END - confirmed })));
      await N.M.handToRelayer(A, ID, N.buy());
      ok(net + ', never confirmed: unavailable, nothing marked as handed', N.buy().relay === 'unavailable' && !N.buy().handed && !N.buy().unsure);
      at(outage); up = true; await N.M.handToRelayer(A, ID, N.buy());
      ok(net + ', never confirmed: no first handoff at the margin', posted === 1 && N.buy().relay === 'late');
      // a record of the version before, whose last answer was a confirmation
      at(outage); up = false;
      const O = load(env(record('claiming', END + 90000, { hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: END, since: END - confirmed, relay: 'retrying' })));
      await O.M.handToRelayer(A, ID, O.buy());
      ok(net + ', a record from before: its confirmation is kept too', O.buy().handed === true && O.buy().relay === 'retrying' && O.buy().unsure === true);
    } finally { Date.now = real; }
  }
}
group('#123 review 2: another language on an open offer keeps the amount and what Pay needs');
{
  const { parseAmount } = await import(pathToFileURL(path.join(SRC, 'amount.js')).href);
  const P = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  // 1e12 / 122459000 = 8,166 LUNC per USDT
  const offer = { id: 'A', price: '122459000', maker_tron: MY_TRON, live: true, min_lunc: '123456000', max_lunc: '50000000000', remaining_lunc: '50000000000', expires: t0() + 86400 };
  const sp = x => x.replace(/[\u00a0\u202f]/g, ' ');
  const mk = async over => {
    const env = Object.assign({ lang: 'en', formatRaw: REAL_FORMAT, usdtFor: l => l * 122459000n / 10n ** 12n + 1n, tronFeeFor: () => 1000000n, buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' },
      pin: () => P, lockState: async () => 'none', tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO }, allowance: async () => 10n ** 12n, quoteUp: true,
      api: async p => p.startsWith('/tron/quote') ? (env.quoteUp ? { network_fee: '10360000', energy_price: 100, trx_usd: 0.271 } : Promise.reject(new Error('502'))) : p.startsWith('/tron/offers/') ? offer : {} }, over);
    env.toRaw = v => parseAmount(v, 6, env.lang);
    const E = load(env);
    // start() wires the page; its handlers are the shipped ones
    E.M.start(); await E.M.openBuy('A'); await flush();
    const f = E.el('tr-bb-lunc'), pay = () => !E.el('tr-bb-pay').disabled;
    return { env, E, f, pay, msg: () => E.el('tr-bb-msg').textContent, type: v => { f.value = v; E.M.quote(); }, to: l => { env.lang = l; env.heard['frontier:lang'](); } };
  };
  const LS = ['fr', 'ru', 'it', 'es', 'tr', 'en'];
  // 1. all in place: the number is the same number, everything in the new separators
  {
    const w = await mk({});
    ok('English: 8,166 LUNC, from 123.456, Pay on', w.E.el('tr-bb-rate').textContent === '1 USDT = 8,166 LUNC' && w.E.el('tr-bb-range').textContent === 'From 123.456 to 50,000 LUNC' && w.f.value === '123.456' && w.pay(), w.E.el('tr-bb-rate').textContent + w.f.value);
    const sum = w.E.el('tr-bb-sum').innerHTML;
    for (const l of LS) {
      w.to(l);
      const n = (r, d) => REAL_FORMAT(r, d, l);
      ok(l + ': rate, limits and amount in its separators, the same 123456000 base units, Pay on', w.E.el('tr-bb-rate').textContent === '1 USDT = ' + n('8166', 0) + ' LUNC'
        && w.E.el('tr-bb-range').textContent === 'From ' + n('123456000', 6) + ' to ' + n('50000000000', 6) + ' LUNC' && parseAmount(w.f.value, 6, l) === '123456000' && w.pay() && !w.msg(), w.f.value + ' ' + w.msg());
    }
    ok('French reads 8 166', sp(REAL_FORMAT('8166', 0, 'fr')) === '8 166');
    ok('back in English: the form as it was', w.f.value === '123.456' && w.E.el('tr-bb-sum').innerHTML === sum);
    w.type('1000.5'); w.to('it'); ok('an amount typed: 1000,5 in Italian', w.f.value === '1000,5' && w.pay(), w.f.value);
  }
  // 2. what stops Pay goes on stopping it
  for (const [name, over, back] of [['Tron wallet disconnected', { tw: () => null }], ['no quote', { quoteUp: false }], ['no Terra wallet', { S: { ADDR: '', SAVED: null } }]]) {
    const w = await mk(over);
    const before = w.msg();
    ok(name + ': Pay off', !w.pay());
    const bad = [];
    for (const l of LS) { w.to(l); if (w.pay() || w.msg() !== before) bad.push(l + ' after the change'); w.E.M.quote(); if (w.pay()) bad.push(l + ' after a new quote'); }
    ok(name + ': off in every language, before and after a new quote', !bad.length, bad.join());
  }
  // 3. an amount that could be two numbers
  {
    const w = await mk({});
    w.type('12,345');
    ok('12,345 in English: a question, Pay off', !w.pay() && /This could mean 12345 or 12\.345\. Enter 12345/.test(w.msg()), w.msg());
    for (const l of ['fr', 'ru', 'it']) {
      w.to(l);
      ok(l + ': still a question, the text untouched, Pay off', w.f.value === '12,345' && !w.pay() && w.msg() === 'This could mean 12345 or 12,345. Enter 12345 for the whole number or 12,345 for the decimal amount.', w.msg());
      w.E.M.quote(); ok(l + ': after a new quote too', !w.pay());
      await w.E.M.pay(); await flush();
      ok(l + ': nor by calling Pay', !w.E.calls.some(c => c[0] === 'build'));
    }
    // an edit is the answer
    w.f.value = '1234,5'; w.env.input(); ok('edited: Pay on', w.pay(), w.msg());
    w.f.value = '1234'; w.env.input(); w.f.value = '1234,567'; w.env.input();
    ok('and an Italian decimal typed there is one', w.pay() && w.E.el('tr-bb-sum').innerHTML.includes('1.234,567 LUNC'), w.msg());
  }
  // 3a. the offer's limits are translated, here and on the GRAM screen, which writes the same line
  {
    const w = await mk({}), tr = await translator(SRC), en = w.E.el('tr-bb-range').textContent;
    const line = l => { const d = parse('<p>x</p>'); d.texts[0].nodeValue = en; return tr(d, l).all()[0]; };
    ok('the limits, in English', /^From [\d.,]+ to [\d.,]+ LUNC$/.test(en) && /'From ' \+ amt\(o\.min_lunc, 6\) \+ ' to ' \+ amt\(o\.max_lunc, 6\) \+ ' LUNC'/.test(fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8')), en);
    const nums = en.match(/[\d][\d.,]*/g);
    ok('and in the five others, with both numbers', ['ru', 'fr', 'it', 'es', 'tr'].every(l => line(l) !== en && nums.every(n => line(l).includes(n))) && line('fr') === 'De ' + nums[0] + ' \u00e0 ' + nums[1] + ' LUNC', line('fr'));
  }
  // 3b. Max is an answer too, also when it writes the very text that was unclear
  {
    const { min_lunc, max_lunc } = offer;
    Object.assign(offer, { min_lunc: '1000000', max_lunc: '12345000' });
    try {
      const w = await mk({ tronFeeFor: () => 1n });
      w.type('12,345'); w.to('it');
      ok('unclear after the change: Pay off', w.f.value === '12,345' && !w.pay());
      w.E.el('tr-bb-max').click();
      ok('Max writes 12,345, the decimal it is: Pay on', w.f.value === '12,345' && w.pay(), w.msg());
    } finally { Object.assign(offer, { min_lunc, max_lunc }); }
  }
  // 4. another wallet's or this one's countdown, and a payment's message, stay
  {
    const w = await mk({ sign: async () => { throw new Error('User rejected the request'); } });
    await w.E.M.pay(); await flush();
    const said = w.msg(), tr = await translator(SRC);
    // what the page then shows: the text i18n.js puts in its place, language after language
    const shown = l => { const d = parse('<p>x</p>'); d.texts[0].nodeValue = w.msg(); tr(d, l); return w.E.el('tr-bb-msg').textContent = d.texts[0].nodeValue; };
    ok('the message of a payment', /^Cancelled in the Tron wallet/.test(said), said);
    const seenIn = {};
    for (const l of ['fr', 'it', 'ru', 'es', 'tr', 'en']) { w.to(l); ok(l + ': it stays, written from English', w.msg() === said && w.pay(), w.msg()); seenIn[l] = shown(l); }
    ok('and is shown in each language, in English at the end', new Set(Object.values(seenIn)).size === 6 && seenIn.en === said, JSON.stringify(seenIn));
    // while the buy is signed the form is what is being signed: drawn in the new language after it
    let seen = null;
    const v = await mk({ sign: async () => { v.to('fr'); seen = [v.f.value, v.pay()]; throw new Error('User rejected the request'); } });
    v.E.M.pay(); for (let i = 0; i < 100 && !seen; i++) await new Promise(r => setTimeout(r, 10)); await flush();
    ok('the language changed at the prompt: the field is not touched, Pay off', seen && seen[0] === '123.456' && seen[1] === false, JSON.stringify(seen));
    v.env.later.forEach(f => f());
    ok('afterwards the form follows: 123,456, Pay on, the reason kept', v.f.value === '123,456' && v.pay() && /Cancelled in the Tron wallet/.test(v.msg()), v.f.value + ' ' + v.msg());
  }
}
group('the deal window: what the buyer is told');
{
  const at = async (stage, timeout, extra, env = {}) => { const E = load(Object.assign({ buys: record(stage, timeout, extra), api: down(503), lockState: async () => 'open' }, env)); await E.M.watchBuys(); await flush(); return E; };
  let E = await at('announced', t0() + 9000, {}, { api: async () => ({ status: 'unanswered', taker_terra: A, created: t0() - 1000 }) });
  ok('the seller did not answer: one card', E.buy().stage === 'unanswered' && E.notes.length === 1 && E.notes[0].key === 'tron:noanswer:' + ID, JSON.stringify(E.notes));
  E = await at('unanswered', t0() - 60, {}, { lockState: async () => 'refunded' });
  ok('sent back by the relayer: one card says the USDT is back', E.buy().stage === 'refunded' && E.notes.length === 1 && E.notes[0].title === 'Your USDT is back', JSON.stringify(E.notes));
}

group('the deal window: a card of a stage that is over goes (#136 review)');
{
  const gone = [];
  const E = load({ buys: record('unanswered', t0() - 60), api: down(503), lockState: async () => 'refunded', gone });
  await E.M.watchBuys(); await flush();
  ok('back: the cards before it are taken away, its own is not', gone.includes('tron:noanswer:' + ID) && gone.includes('tron:locked:' + ID) && !gone.slice(-3).includes('tron:refunded:' + ID), gone.join());
}

group('counter-audit E04: a buy the service would refuse is never registered, and the cost is the latest one');
{
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000',
    fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800, min_deal: '250000000', max_deal: '500000000' };
  // 20,000 LUNC per USDT: the profile allows 5 to 10 million LUNC, the seller 2 to 11
  const offer = (over = {}) => Object.assign({ id: 'o1', price: '50000000', maker_tron: MY_TRON, live: true, min_lunc: '2000000000000', max_lunc: '11000000000000',
    remaining_lunc: '25000000000000', expires: t0() + 86400 }, over);
  const run = async (lunc, { fresh = offer(), policy = POLICY, first = 20000000, then = 20000000, book = offer() } = {}) => {
    const asked = []; let quotes = 0, seen = null;
    const E = load({ buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, toRaw: v => String(BigInt(v) * 1000000n), pin: () => policy, formatRaw: REAL_FORMAT,
      usdtFor: REAL_HTLC.usdtFor, tronFeeFor: REAL_HTLC.tronFeeFor, tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER }, lockState: async () => 'none', sign: async () => { throw new Error('User rejected the request'); },
      api: async p => {
        asked.push(p);
        if (p.startsWith('/tron/offers/')) return asked.filter(x => x === p).length === 1 ? book : fresh;
        if (p.startsWith('/tron/quote')) return { network_fee: String(quotes++ ? then : first), energy_price: 100, trx_usd: 0.25 };
        if (p === '/tron/intents') { seen = E.el('tr-bb-sum').innerHTML; return {}; }
        return {};
      } });
    await E.M.openBuy('o1'); await flush();
    const range = E.el('tr-bb-range').textContent, start = E.el('tr-bb-lunc').value;
    E.el('tr-bb-lunc').value = lunc; E.M.quote();
    const off = E.el('tr-bb-pay').disabled, before = E.el('tr-bb-sum').innerHTML;
    await E.M.pay(); await flush();
    return { E, off, range, start, before, seen, registered: asked.includes('/tron/intents'), msg: E.el('tr-bb-msg').textContent };
  };
  let r = await run('5000000');
  ok('E04-03: the form shows the range one deal can have, and starts at its least', r.range === 'From 5,000,000 to 10,000,000 LUNC' || /^From 4,999,999\.980001 to 10,000,000 LUNC$/.test(r.range), r.range + ' ' + r.start);
  for (const [n, yes] of [['4999999', false], ['5000000', true], ['10000000', true], ['10000001', false], ['2000000', false]]) {
    r = await run(n);
    ok('E04-03: ' + n + ' LUNC: ' + (yes ? 'registered' : 'Pay is off, nothing registered'), r.off === !yes && r.registered === yes, r.msg);
  }
  r = await run('6000000', { fresh: offer({ remaining_lunc: '25000000000000', max_lunc: '5500000000000' }) });
  ok('E04-03: the range changed since the form was opened: said with both ends, nothing registered', !r.registered && /^One deal on this offer can be from [\d.,]+ to 5,500,000 LUNC\. Nothing was paid\.$/.test(r.msg), r.msg);
  r = await run('6000000', { book: offer(), fresh: offer({ remaining_lunc: '6000000000000', min_lunc: '6000000000000', max_lunc: '6000000000000', price: '50000000' }), policy: POLICY });
  ok('and an amount still inside it goes on', r.registered, r.msg);
  r = await run('5000000', { first: 30000000, then: 20000000 });
  const keep = h => ((h || '').match(/at least ([\d.,]+) TRX/) || [])[1];
  ok('E04-02: the network fee fell at the click: the cost on screen is the new one when the buy is registered', r.registered && Number(keep(r.before)) - Number(keep(r.seen)) === 10, keep(r.before) + ' ' + keep(r.seen));
}

group('counter-audit E05: the buyer\u2019s limits, to the second');
{
  let clock = t0(); const now = () => clock;
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  // E05-01: the registration runs 1800 s; the lock is signed up to 720 s before its end
  const offer = { id: 'o1', price: '50000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000000000', remaining_lunc: '50000000000000', expires: t0() + 86400 };
  const pay = async (approve, prepare, ends) => {
    clock = t0(); const at = clock, signed = [];
    let E; let approved = false;
    E = load({ buys: {}, now, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, toRaw: () => '5000000000000', pin: () => POLICY, usdtFor: REAL_HTLC.usdtFor, tronFeeFor: REAL_HTLC.tronFeeFor, tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER }, lockState: async () => 'none',
      allowance: async () => (approved ? 10n ** 12n : 0n), waitReceipt: async () => { clock = at + approve; approved = true; return { ok: true, result: 'SUCCESS' }; },
      built: spec => { if (/^lock/.test(spec.sig)) clock += prepare; },
      sign: async () => { signed.push(E.calls.filter(c => c[0] === 'build').pop()[1].split('(')[0]); },
      api: async p => (p.startsWith('/tron/offers/') ? offer : p.startsWith('/tron/quote') ? { network_fee: '13960000', energy_price: 100 } : p === '/tron/intents' ? (ends ? { expires: at + ends } : {}) : {}) });
    E.M.setBuying(offer); E.M.setQuote({ network_fee: '13960000', energy_price: 100, offer: 'o1' });
    E.el('tr-bb-lunc').value = '5000000'; E.M.quote();
    await E.M.pay(); await flush();
    return { signed: signed.join(), msg: E.el('tr-bb-msg').textContent, stage: (Object.values(E.M.buysOf(A))[0] || {}).stage };
  };
  for (const [s, yes] of [[1079, true], [1080, true], [1081, false]]) {
    const r = await pay(s, 0);
    ok('E05-01: the approve takes until ' + s + ' s: the lock is ' + (yes ? 'signed' : 'not signed, and the reason is given'), r.signed === (yes ? 'approve,lock' : 'approve') && (yes || (r.stage === 'cancelled' && /Nothing was locked: press Pay again/.test(r.msg))), JSON.stringify(r));
  }
  let r = await pay(1079, 2);
  ok('E05-01: two seconds more to prepare the lock, from 1,079 s: not signed', r.signed === 'approve' && r.stage === 'cancelled' && /^The approval took too long[^.]*\. Nothing was locked: press Pay again\.$/.test(r.msg), JSON.stringify(r));

  // E05-06: the seller's lock first seen late, down to where the buyer can still claim
  for (const [left, seen, own] of [[361, true, false], [360, true, true], [359, true, true], [195, true, true], [151, true, true], [150, false, false], [149, false, false]]) {
    clock = t0(); const end = clock + left, sent = [];
    const E = load({ now, buys: record('announced', clock + 4000, { created: clock - 1000, hash: 'ab'.repeat(32), usdt: '381' }), lockState: async () => 'open', fetch: async (u, o) => { sent.push(u); throw new Error('relayer down'); },
      api: async p => (p.startsWith('/tron/takes/') ? { status: 'locked', terra_lock_id: 41, taker_terra: A, created: clock - 900 } : {}),
      getJSON: async () => ({ data: { id: 41, status: 'open', hash: 'ab'.repeat(32), recipient: A, asset: { native: { denom: 'uluna' } }, amount: '20000000', timeout: end } }) });
    await E.M.watchBuys(); await flush();
    const b = E.buy(), h = E.html();
    ok('E05-06: first seen with ' + left + ' s left: ' + (seen ? 'followed' + (own ? ', the buyer can claim' : '') : 'refused, the USDT comes back'),
      (b.stage === 'claiming') === seen && (!seen || Number(b.terraTimeout) === end) && (!own || /tr-selfclaim/.test(h)) && (seen || (/ends too soon/.test(b.problem) && !/tr-selfclaim/.test(h))), b.stage + ' ' + b.problem + ' ' + h.slice(0, 300));
  }

  // E05-05 and E05-13: the buyer's own claim
  const claim = async (left, prepare, extra = {}) => {
    clock = t0(); const log = [], end = clock + left;
    const E = load(Object.assign({ now, buys: record('claiming', clock + 4000, { hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: end, since: clock - 300, relay: 'accepted' }), api: async () => ({}),
      getJSON: async () => ({ data: { status: 'open', hash: 'ab'.repeat(32), recipient: A, timeout: end } }),
      consent: async (a, b, c, go) => { log.push('review'); try { await go('m', () => {}); } catch (e) { log.push(e.message); } },
      sendSwap: async (from, steps, m, net, memo, fee, rec, last) => { clock += prepare; if (last) await last(); log.push('signed'); return { hash: 'AB'.repeat(32), wait: async () => ({}) }; } }, extra));
    return { E, log, end };
  };
  for (const s of [1, 2, 3]) {
    const c = await claim(152, s);
    await c.E.M.selfClaim(A, ID, { disabled: false }); await flush();
    ok('E05-05: 152 s left, ' + s + ' s to prepare the claim: ' + (s === 1 ? 'signed' : 'nothing signed'), c.log.includes('signed') === (s === 1) && (s === 1 || /too close/.test(c.log[1] || '')), JSON.stringify(c.log));
  }
  {
    const c = await claim(152, 0);
    c.E.el('st-tron').classList.contains = () => true;
    const before = /tr-selfclaim/.test(c.E.html());
    clock += 2;
    c.E.heard()['frontier:deals-ask']();
    ok('E05-13: the button goes from the list when its time is up, without waiting for the next read', before && !/tr-selfclaim/.test(c.E.el('tr-buys').innerHTML));
    await c.E.M.selfClaim(A, ID, { disabled: false }); await flush();
    ok('E05-13: pressed on an old drawing: no review, the reason said', !c.log.length && /ends too soon to claim the LUNC safely/.test(c.E.el('tr-status').textContent), JSON.stringify(c.log) + c.E.el('tr-status').textContent);
  }
  // E04-07: the seller answered, so nobody is told they did not
  for (const [id, re, not] of [[7, /The LUNC was not claimed in time\. Your USDT can come back/, /did not answer/], [undefined, /The seller did not answer\. Your USDT can come back/, /not claimed in time/]]) {
    clock = t0();
    const h = load({ now, buys: record('unanswered', clock + 3000, { terraLockId: id }), api: async () => ({}), lockState: async () => 'open' }).html();
    ok('E04-07: ' + (id ? 'answered, the LUNC not claimed: said as it is' : 'no answer: said as before'), re.test(h) && !not.test(h), h.slice(0, 500));
  }
}

group('counter-audit E08: an end is taken from a final block, and a request ends with the session');
{
  const over = (extra = {}) => record('unanswered', t0() - 20, Object.assign({ refundable: true, payer: BUYER_TRON }, extra));
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const ev = (cls, id) => ({ target: { closest: s => (s === cls ? { dataset: { id }, disabled: false } : null) } });
  const click = async (E, cls) => { await E.M.onBuys(ev(cls, ID)); await flush(); };
  // E08-04: seen back in the latest block, then that block is replaced
  {
    let head = 'refunded', solid = 'open';
    const E = load({ buys: over(), api: quote, lockState: async () => head, solidLockState: async () => { if (solid === 'down') throw new Error('503'); return solid; } });
    const round = async () => { await E.M.watchBuys(); await flush(); };
    for (const s of ['open', 'down', 'none']) {
      solid = s; await round();
      ok('E08-04: back in the latest block, the final one ' + s + ': on its way, no button, no "is back"', E.buy().stage === 'unanswered' && E.buy().ending === 'refunded' && !hasRefund(E.html()) && /on its way back\. Tron is confirming it/.test(E.html()) && !E.notes.length, JSON.stringify(E.buy()));
    }
    head = 'open'; await round();
    ok('E08-04: the block was replaced, the lock is open again: the button is back', !E.buy().ending && hasRefund(E.html()), E.html());
    { const b = E.M.buysOf(A); b[ID].lookedAt = 0; E.store.set(KEY, JSON.stringify(b)); }      // a minute later
    head = solid = 'refunded'; await round();
    ok('E08-04: final: the USDT is back, told once', E.buy().stage === 'refunded' && E.notes.filter(n => n.title === 'Your USDT is back').length === 1);
  }
  {
    let head = 'claimed', solid = 'open';
    const E = load({ buys: record('received', t0() + 900, { terraLockId: 7 }), api: down(503), lockState: async () => head, solidLockState: async () => solid });
    await E.M.watchBuys(); await flush();
    ok('E08-04: the seller is not called paid on the latest block alone', E.buy().stage === 'received' && !/seller got the USDT/.test(E.html()));
    solid = 'claimed'; await E.M.watchBuys(); await flush();
    ok('and is once it is final', E.buy().sellerPaid === true && /seller got the USDT/.test(E.html()));
  }
  // E08-10: the review, the final block not readable
  for (const recovered of [true, false]) {
    let head = 'open';
    const E = load({ buys: over(recovered ? { recovered: true } : {}), api: quote, lockState: async () => head, solidLockState: async () => { throw new Error('503'); } });
    await click(E, '.tr-refund-buy'); head = 'refunded'; await click(E, '.tr-refund-go');
    ok('E08-10: back in the latest block, the final one unreadable' + (recovered ? ', a recovered buy' : '') + ': nothing asked, said as being confirmed', !E.calls.length && /still confirming/.test(E.el('tr-status').textContent), JSON.stringify(E.calls) + E.el('tr-status').textContent);
    await click(E, '.tr-refund-go');
    ok('and pressed again: still nothing', !E.calls.length);
  }
  {
    const E = load({ buys: over(), api: quote, lockState: async () => 'none' });
    await click(E, '.tr-refund-buy');
    ok('E08-10: Tron answers that it does not know the lock: said so, nothing to sign', !E.calls.length && !/tr-review/.test(E.html()) && /not found on Tron/.test(E.el('tr-status').textContent), E.el('tr-status').textContent);
  }
  // E08-03: locked during the read, or while the transaction is built
  for (const when of ['the last read', 'the transaction being built']) {
    let E, reads = 0, asked = 0;
    const lock = () => E.heard()['frontier:locked']();
    E = load({ buys: over(), api: quote, lockState: async () => { if (++reads === 2 && when === 'the last read') lock(); return 'open'; }, built: () => { if (when !== 'the last read') lock(); }, sign: async () => { asked++; } });
    await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go');
    ok('E08-03: locked during ' + when + ': the Tron wallet is not asked, and it is said', !asked && !E.calls.some(c => c[0] === 'broadcast') && /Frontier was locked meanwhile/.test(E.el('tr-status').textContent), E.el('tr-status').textContent);
    await click(E, '.tr-refund-buy');
    ok('and a new review can be opened', /tr-review/.test(E.html()));
  }
  {
    const E = load({ buys: over(), api: quote, lockState: async () => 'open' });
    await click(E, '.tr-refund-buy'); E.heard()['frontier:locked']();
    ok('E08-03: a review left open goes with the lock', !/tr-review/.test(E.html()));
  }
  // E08-12: closed on Tron with no seller's lock known here
  {
    let t = {}, l = { status: 'claimed', hash: 'ab'.repeat(32), recipient: A, asset: { native: { denom: 'uluna' } }, amount: '10000000' };
    const E = load({ buys: over({ hash: 'ab'.repeat(32) }), api: async p => (p.startsWith('/tron/takes/') ? t : {}), lockState: async () => 'claimed', getJSON: async () => ({ data: l }) });
    const round = async () => { const b = E.M.buysOf(A); b[ID].lookedAt = 0; E.store.set(KEY, JSON.stringify(b)); await E.M.watchBuys(); await flush(); };
    await round(); await round();
    ok('E08-12: no LUNC receipt without a proof of it', E.buy().stage === 'settled' && !/Received/.test(E.html()) && /no proof that the LUNC arrived/.test(E.html()), E.html());
    t = { terra_lock_id: 9 };
    for (const wrong of [{ status: 'open' }, { hash: 'cd'.repeat(32) }, { recipient: 'terra1' + 'z'.repeat(38) }, { asset: { native: { denom: 'uusd' } } }, { asset: { cw20: 'terra1x' } }, { amount: '1' }, { amount: '9999999' }, { asset: undefined, amount: undefined }, { asset: undefined }, { amount: undefined }]) {
      const good = l; l = Object.assign({}, good, wrong); await round(); l = good;
      ok('a seller\u2019s lock with ' + JSON.stringify(wrong).slice(0, 60) + ' (' + Object.keys(wrong).join() + ') proves nothing', E.buy().stage === 'settled' && !/Received/.test(E.html()));
    }
    await round();
    ok('the seller\u2019s lock of this buy, claimed for this address: received', E.buy().stage === 'done' && /Received/.test(E.html()), JSON.stringify(E.buy()));
  }
}

{
  // E08-03 for a payment: locked while the lock is being built
  const POLICY = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER, intent_ttl_sec: 1800 };
  const offer = { id: 'o1', price: '50000000', maker_tron: MY_TRON, live: true, min_lunc: '1000000', max_lunc: '50000000000000', remaining_lunc: '50000000000000', expires: t0() + 86400 };
  for (const at of ['approve', 'lock']) {
    let E, approved = false; const signed = [];
    E = load({ buys: {}, S: { ADDR: A, SAVED: { blob: 'x', addr: A }, MNEMONIC: 'm' }, toRaw: () => '5000000000000', pin: () => POLICY, usdtFor: REAL_HTLC.usdtFor, tronFeeFor: REAL_HTLC.tronFeeFor, tron: { fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER }, lockState: async () => 'none',
      allowance: async () => (approved ? 10n ** 12n : 0n), waitReceipt: async () => { approved = true; return { ok: true, result: 'SUCCESS' }; },
      built: spec => { if (spec.sig.startsWith(at)) E.heard()['frontier:locked'](); }, sign: async () => { signed.push(E.calls.filter(c => c[0] === 'build').pop()[1].split('(')[0]); },
      api: async p => (p.startsWith('/tron/offers/') ? offer : p.startsWith('/tron/quote') ? { network_fee: '13960000', energy_price: 100 } : {}) });
    E.M.setBuying(offer); E.M.setQuote({ network_fee: '13960000', energy_price: 100, offer: 'o1' });
    E.el('tr-bb-lunc').value = '5000000'; E.M.quote();
    await E.M.pay(); await flush();
    const b = Object.values(E.M.buysOf(A))[0] || {};
    ok('E08-03: Frontier locked before the ' + at + ': not asked, the buy cancelled, the reason said', signed.join() === (at === 'lock' ? 'approve' : '') && b.stage === 'cancelled' && /^Frontier was locked meanwhile/.test(E.el('tr-bb-msg').textContent), signed.join() + ' ' + b.stage + ' ' + E.el('tr-bb-msg').textContent);
  }
}

group('#137 review 3: an older answer of the watcher never undoes what a newer read said');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const ev = cls => ({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } });
  const over = () => record('unanswered', t0() - 20, { refundable: true, payer: BUYER_TRON });
  // the watcher asks first and is answered last
  for (const [newer, stage] of [['refunded', 'refunded'], ['claimed', 'settled']]) {
    let mode = 'hold', free, asked = 0;
    const E = load({ buys: over(), api: quote, sign: async () => { asked++; }, lockState: () => (mode === 'hold' ? new Promise(r => { mode = newer; free = r; }) : mode === 'down' ? Promise.reject(new Error('503')) : Promise.resolve(mode)), solidLockState: async () => newer });
    const round = E.M.watchBuys(); await flush();
    await E.M.onBuys(ev('.tr-refund-buy')); await flush();
    ok('the click reads ' + newer + ': over, no refund offered', E.buy().stage === stage && !hasRefund(E.html()), E.buy().stage);
    free('open'); await round; await flush();
    ok('the watcher\u2019s older "open" comes last: still over', E.buy().stage === stage && !hasRefund(E.html()), JSON.stringify(E.buy()));
    mode = 'down';
    await E.M.onBuys(ev('.tr-refund-buy')); await flush(); await E.M.onBuys(ev('.tr-refund-go')); await flush();
    ok('Tron unreadable then, opened and pressed again: the wallet is not asked', !asked && !E.calls.length, JSON.stringify(E.calls));
  }
  // a refund sent while the watcher waits
  {
    let first = true, free;
    const E = load({ buys: over(), api: quote, lockState: () => (first ? new Promise(r => { first = false; free = r; }) : Promise.resolve('open')), waitReceipt: async () => null });
    const round = E.M.watchBuys(); await flush();
    await E.M.onBuys(ev('.tr-refund-buy')); await flush(); await E.M.onBuys(ev('.tr-refund-go')); await flush();
    ok('a refund is on its way', E.buy().stage === 'refunding', E.buy().stage);
    free('open'); await round; await flush();
    ok('the older "open" does not offer a second one', E.buy().stage === 'refunding' && !hasRefund(E.html()), E.buy().stage);
  }
  // two buys: the second is read as it is when its turn comes
  {
    const OTHER = 'a'.repeat(64); let free; const buys = over(); buys[OTHER] = JSON.parse(JSON.stringify(buys[ID])); buys[OTHER].created -= 10;
    const read = [];
    const E = load({ buys, api: quote, lockState: (n, id) => { read.push(id); return read.length === 1 ? new Promise(r => { free = r; }) : Promise.resolve('refunded'); }, solidLockState: async () => 'refunded' });
    const round = E.M.watchBuys(); await flush();
    const later = read[0] === ID ? OTHER : ID;
    await E.M.onBuys({ target: { closest: s => (s === '.tr-refund-buy' ? { dataset: { id: later }, disabled: false } : null) } }); await flush();
    free('open'); await round; await flush();
    ok('a buy that ended while the one before it was read is not read again', E.M.buysOf(A)[later].stage === 'refunded' && read.filter(x => x === later).length === 1, read.length);
  }
  // nothing known of an end: offered as before
  {
    const E = load({ buys: record('announced', t0() - 20, {}), api: quote, lockState: async () => 'open' });
    await E.M.watchBuys(); await flush();
    ok('open and no other word: the refund is offered', hasRefund(E.html()));
  }
}

group('#139 review: an end is kept the moment it is seen, while the final block is waited for');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const click = async (E, cls) => { await E.M.onBuys({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } }); await flush(); };
  for (const end of ['refunded', 'claimed']) for (const solid of ['late', 'down']) for (const from of ['unanswered', 'announced']) {
    let head = end, free, asked = 0, polling = true;
    const E = load({ buys: record(from, t0() - 20, { refundable: true, payer: BUYER_TRON }), api: quote, sign: async () => { asked++; },
      lockState: async () => { if (head === 'down') throw new Error('503'); return head; },
      solidLockState: () => { if (polling) return new Promise((r, x) => { free = () => (solid === 'late' ? r('open') : x(new Error('503'))); }); return Promise.reject(new Error('503')); } });
    const round = E.M.watchBuys(); await flush();
    const name = from + ', ' + end + ' in the latest block, the final read ' + (solid === 'late' ? 'late' : 'failing');
    ok(name + ': no refund offered while it is waited for', E.buy().ending === end && !hasRefund(E.html()), JSON.stringify(E.buy()));
    polling = false; head = 'down';
    await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go'); await E.press();
    ok('opened and pressed meanwhile, Tron unreadable: the wallet is not asked', !asked && !E.calls.length, JSON.stringify(E.calls));
    free(); await round; await flush();
    ok('and after it: still being confirmed', E.buy().ending === end && !hasRefund(E.html()), JSON.stringify(E.buy()));
    head = 'open'; await E.M.watchBuys(); await flush();
    ok('a read that starts later and says open: offered again', !E.buy().ending && hasRefund(E.html()), JSON.stringify(E.buy()));
  }
  // the older "open" of a click, answered after the watcher saw the end
  {
    let n = 0, free;
    const E = load({ buys: record('unanswered', t0() - 20, { refundable: true, payer: BUYER_TRON }), api: quote, lockState: () => (++n === 1 ? new Promise(r => { free = r; }) : Promise.resolve('refunded')), solidLockState: async () => 'open' });
    const c = click(E, '.tr-refund-buy'); await flush(); await E.M.watchBuys(); await flush();
    free('open'); await c; await flush();
    ok('a click\u2019s older "open" does not bring the refund back', E.buy().ending === 'refunded' && !/tr-review|tr-refund-buy/.test(E.html()) && /still confirming/.test(E.el('tr-status').textContent), E.html());
  }
  // the receipt needs the burn tax: enough, not enough, not known
  for (const [tax, amount, stage] of [[50, '10050252', 'done'], [50, '10050250', 'settled'], ['down', '99999999', 'settled']]) {
    const E = load({ tax, buys: record('settled', t0() - 20, { hash: 'ab'.repeat(32) }), api: async p => (p.startsWith('/tron/takes/') ? { terra_lock_id: 9 } : {}), lockState: async () => 'claimed',
      getJSON: async () => ({ data: { status: 'claimed', hash: 'ab'.repeat(32), recipient: A, asset: { native: { denom: 'uluna' } }, amount } }) });
    await E.M.watchBuys(); await flush();
    ok('E08-12: tax ' + tax + ', ' + amount + ' locked for 10000000: ' + (stage === 'done' ? 'received' : 'not proven'), E.buy().stage === stage, E.buy().stage);
  }
}

group('#137 review 4: what became of an older refund changes nothing of the one sent after it');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const FAIL = { ok: false, result: 'OUT_OF_ENERGY' };
  const buys = () => record('unanswered', t0() - 60, { refundable: true, payer: BUYER_TRON });
  const click = async (E, cls) => { await E.M.onBuys({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } }); await flush(); };
  const real = Date.now;
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 5)); await flush(); };
  for (const old of ['failed', 'refused', 'succeeded']) {
    const ends = []; let asked = 0;
    const E = load({ buys: buys(), api: quote, lockState: async () => 'open', sign: async () => { asked++; },
      receipt: async (n, tx) => (tx === E.first ? FAIL : null),
      broadcast: async (n, s) => { if (old === 'refused' && asked === 1) return new Promise((r, x) => ends.push(() => x(Object.assign(new Error('Tron refused the transaction'), { refused: true })))); return s.txID; },
      waitReceipt: () => new Promise(r => ends.push(() => r(old === 'failed' ? FAIL : { ok: true, result: 'SUCCESS' }))) });
    try {
      const a = E.press(); await until(() => ends.length === 1);
      E.first = E.buy().refundTx;
      await E.M.watchBuys(); await flush();
      ok(old + ': the watcher sees refund A fail: offered again', E.buy().stage === 'unanswered' && hasRefund(E.html()), JSON.stringify(E.buy()));
      Date.now = () => real() + 5000;                          // another expiration, another transaction
      await click(E, '.tr-refund-buy'); click(E, '.tr-refund-go'); await until(() => ends.length === 2);
      const B = E.buy().refundTx;
      ok(old + ': refund B is on its way', E.buy().stage === 'refunding' && B && B !== E.first && asked === 2, JSON.stringify(E.buy()));
      E.el('tr-status').textContent = 'B';
      ends[0](); await a; await flush();
      ok(old + ': the late answer about A: B stays followed, nothing offered, nothing said', E.buy().stage === 'refunding' && E.buy().refundTx === B && !hasRefund(E.html()) && E.el('tr-status').textContent === 'B', JSON.stringify(E.buy()) + E.el('tr-status').textContent);
      await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go'); await E.press();
      ok(old + ': the wallet was asked twice, not a third time', asked === 2, asked);
    } finally { Date.now = real; }
  }
  // the control: the refund that is followed fails
  {
    const E = load({ buys: buys(), api: quote, lockState: async () => 'open', waitReceipt: async () => FAIL });
    await E.press();
    ok('the refund that is followed fails: offered again, and said', E.buy().stage === 'unanswered' && !E.buy().refundTx && hasRefund(E.html()) && /OUT_OF_ENERGY/.test(E.el('tr-status').textContent));
  }
  // it moved on while the prompt was open: signed, but not sent
  for (const [stage, why] of [['refunding', /sent already/], ['refunded', /already back/]]) {
    const E = load({ buys: buys(), api: quote, lockState: async () => 'open',
      sign: async () => { const b = E.M.buysOf(A); Object.assign(b[ID], { stage, refundTx: 'other' }); E.store.set(KEY, JSON.stringify(b)); } });
    await E.press();
    ok(stage + ' while the prompt was open: nothing is sent, the buy stays as it is, and it is said', !E.calls.some(c => c[0] === 'broadcast') && E.buy().stage === stage && E.buy().refundTx === 'other' && why.test(E.el('tr-status').textContent), E.el('tr-status').textContent);
  }
}

group('#139 review 2: only an "open" asked for after the last end seen, in any tab, takes it back');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const click = async (E, cls) => { await E.M.onBuys({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } }); await flush(); };
  const press = async E => { await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go'); await E.press(); };
  const over = (extra = {}) => record('unanswered', t0() - 20, Object.assign({ refundable: true, payer: BUYER_TRON }, extra));
  for (const end of ['refunded', 'claimed']) {
    // 1. the next answer is "none", to the watcher or to a click
    for (const by of ['the watcher', 'a click']) {
      let head = end, solid = 'open', asked = 0;
      const E = load({ buys: over(), api: quote, sign: async () => { asked++; }, solidLockState: async () => solid,
        lockState: async () => { if (head === 'down') throw new Error('503'); return head; } });
      const round = async () => { clockMs += 61000; await E.M.watchBuys(); await flush(); };
      await round();
      ok(end + ', being confirmed', E.buy().ending === end && !hasRefund(E.html()));
      head = 'none';
      if (by === 'the watcher') { await round(); await round(); } else await click(E, '.tr-refund-buy');
      ok(end + ', then "none" to ' + by + ': still being confirmed, no refund offered', E.buy().ending === end && !hasRefund(E.html()), JSON.stringify(E.buy()));
      head = 'down'; await round(); await press(E);
      ok('then unreadable, and pressed: the wallet is not asked', !asked && !E.calls.length && E.buy().ending === end, JSON.stringify(E.calls));
      head = 'open'; await round();
      ok('open again, really: the refund is back', !E.buy().ending && hasRefund(E.html()), JSON.stringify(E.buy()));
      await press(E); ok('and asks the wallet', asked === 1, asked);
    }
    // 2. another tab saw the end while this one was waiting for an older answer
    for (const by of ['the watcher', 'a click', 'the last read before signing']) for (const known of [false, true]) {
      const store = new Map([[KEY, JSON.stringify(over(known ? { ending: end, ends: 1 } : {}))]]);
      // pressing reads Tron again at its end: a new answer, so none here
      let free, hold = true, headA = by === 'the last read before signing' ? 'down' : 'open', headB = end, solidB = 'open', asked = 0;
      const a = load({ store, api: quote, sign: async () => { asked++; }, solidLockState: async () => 'open',
        lockState: () => (hold ? new Promise(r => { hold = false; free = r; }) : headA === 'down' ? Promise.reject(new Error('503')) : Promise.resolve(headA)) });
      const b = load({ store, api: quote, sign: async () => { asked++; }, lockState: async () => { if (headB === 'down') throw new Error('503'); return headB; }, solidLockState: async () => solidB });
      const name = end + (known ? ', known before' : '') + ', seen by tab B while ' + by + ' of tab A waits';
      const run = by === 'the watcher' ? a.M.watchBuys() : by === 'a click' ? click(a, '.tr-refund-buy') : a.press();
      await flush(); await b.M.watchBuys(); await flush();
      free('open'); await run; await flush();
      ok(name + ': the older "open" changes nothing', a.buy().ending === end && !hasRefund(a.html()) && !hasRefund(b.html()), JSON.stringify(a.buy()));
      headA = headB = 'down'; await press(a); await press(b);
      ok(name + ': Tron unreadable, pressed in both: no wallet is asked', !asked && !a.calls.length && !b.calls.length, JSON.stringify([asked, a.calls]));
      // the controls
      headA = headB = 'open'; clockMs += 61000; await a.M.watchBuys(); await flush();
      ok(name + ': a new "open": offered again in both', !a.buy().ending && hasRefund(a.html()) && hasRefund(b.html()), JSON.stringify(a.buy()));
      headB = solidB = end; clockMs += 61000; await b.M.watchBuys(); await flush();
      const last = b.buy().stage;
      headA = 'open'; clockMs += 61000; await a.M.watchBuys(); await flush(); await press(a);
      ok(name + ': a final end stays, whatever comes after it', last === (end === 'refunded' ? 'refunded' : 'settled') && a.buy().stage === last && !hasRefund(a.html()) && !asked, JSON.stringify(a.buy()));
    }
    // 3. seen while the wallet's prompt is open: signed, but not sent
    {
      const store = new Map([[KEY, JSON.stringify(over())]]);
      const b = load({ store, api: quote, lockState: async () => end, solidLockState: async () => 'open' });
      let up = true;
      const a = load({ store, api: quote, lockState: async () => { if (!up) throw new Error('503'); return 'open'; }, sign: async () => { up = false; await b.M.watchBuys(); await flush(); } });
      await a.press();
      ok(end + ' seen by another tab while the prompt was open: nothing is sent, and it is said', !a.calls.some(c => c[0] === 'broadcast') && a.buy().ending === end && a.buy().stage === 'unanswered' && /still confirming/.test(a.el('tr-status').textContent), JSON.stringify(a.buy()));
    }
    // 4. a buy found on the offers service
    {
      let head = end;
      const E = load({ buys: record('recovered', t0() - 20, { recovered: true }), api: quote, lockState: async () => head, solidLockState: async () => 'open' });
      const round = async () => { clockMs += 301000; await E.M.watchBuys(); await flush(); };
      await round(); head = 'none'; await round();
      ok('a recovered buy, ' + end + ' then "none": still being confirmed', E.buy().ending === end && !hasRefund(E.html()), JSON.stringify(E.buy()));
      head = 'open'; await round();
      ok('and open again: its refund is offered', !E.buy().ending && hasRefund(E.html()), JSON.stringify(E.buy()));
    }
  }
}

group('#139 review 3: at every stage an end is kept before the final block is waited for');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const click = async (E, cls) => { await E.M.onBuys({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } }); await flush(); };
  const press = async E => { await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go'); await E.press(); };
  const over = { refunded: 'refunded', claimed: 'settled' };
  for (const stage of ['recovered', 'sent', 'paying', 'announced', 'unanswered']) for (const end of ['refunded', 'claimed']) for (const last of ['final', 'not final', 'unreadable']) {
    const name = `${stage}, ${end}, the final read ${last}`, store = new Map([[KEY, JSON.stringify(record(stage, t0() - 20, Object.assign({ payer: BUYER_TRON, sentAt: t0() - 100 }, stage === 'recovered' ? { recovered: true } : {}, stage === 'unanswered' ? { refundable: true } : {})))]]);
    let freeA, freeB, hold = true, headA = 'down', headB = end, solidB = null, asked = 0;
    const read = h => (h === 'down' ? Promise.reject(new Error('503')) : Promise.resolve(h));
    const a = load({ store, api: quote, sign: async () => { asked++; }, solidLockState: async () => 'open', lockState: () => (hold ? new Promise(r => { hold = false; freeA = r; }) : read(headA)) });
    const b = load({ store, api: quote, sign: async () => { asked++; }, lockState: () => read(headB), solidLockState: () => (solidB ? read(solidB) : new Promise((r, x) => { freeB = () => (last === 'unreadable' ? x(new Error('503')) : r(last === 'final' ? end : 'open')); })) });
    // A reads first and is held; B sees the end, its final read is held
    const ra = a.M.watchBuys(); await flush();
    const rb = b.M.watchBuys(); await flush();
    ok(name + ': kept at once', b.buy().ending === end && !hasRefund(b.html()), JSON.stringify(b.buy()));
    freeA('open'); await ra; await flush();
    ok(name + ': the older "open" of tab A offers no refund', a.buy().ending === end && !hasRefund(a.html()), JSON.stringify(a.buy()));
    freeB(); await rb; await flush();
    headB = 'down'; await press(a); await press(b);
    ok(name + ': Tron unreadable, pressed in both: no wallet is asked', !asked && !hasRefund(a.html()), JSON.stringify(a.buy()));
    if (last === 'final') ok(name + ': the confirmed end is taken', a.buy().stage === (stage === 'recovered' && end === 'claimed' ? 'done' : over[end]), a.buy().stage);
    else {
      headB = solidB = 'open'; clockMs += 301000; await b.M.watchBuys(); await flush();
      ok(name + ': the control, open again: the refund is offered', !b.buy().ending && hasRefund(b.html()), JSON.stringify(b.buy()));
    }
  }
  // the final end arrives after another tab moved the buy on
  for (const end of ['refunded', 'claimed']) for (const stage of ['recovered', 'sent']) {
    const store = new Map([[KEY, JSON.stringify(record(stage, t0() - 20, { payer: BUYER_TRON, sentAt: t0() - 100, ...(stage === 'recovered' ? { recovered: true } : {}) }))]]);
    let free;
    const b = load({ store, api: quote, lockState: async () => end, solidLockState: () => new Promise(r => { free = r; }) });
    const rb = b.M.watchBuys(); await flush();
    const x = b.M.buysOf(A); Object.assign(x[ID], { stage: 'unanswered', refundable: true, ending: null }); store.set(KEY, JSON.stringify(x));
    free(end); await rb; await flush();
    ok(stage + ', moved on meanwhile: a final "' + end + '" is taken all the same', b.buy().stage === over[end] && !hasRefund(b.html()), b.buy().stage);
  }
}

group('#137 review 5: while the wallet is asked for a refund, nothing older speaks or opens another');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const FAIL = { ok: false, result: 'OUT_OF_ENERGY' };
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 5)); await flush(); };
  const click = async (E, cls) => { await E.M.onBuys({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } }); await flush(); };
  const off = E => /tr-refund-buy[^>]* disabled/.test(E.html());
  for (const answer of ['signed', 'refused', 'never']) {
    let asked = 0, sign, endA, first = null;
    const E = load({ buys: record('unanswered', t0() - 60, { refundable: true, payer: BUYER_TRON }), api: quote, lockState: async () => 'open',
      sign: () => { asked++; return asked === 1 ? null : new Promise((r, x) => { sign = answer === 'signed' ? r : () => x(new Error('User rejected the request')); }); },
      receipt: async (n, tx) => (tx === first ? FAIL : null), waitReceipt: () => (endA ? Promise.resolve(null) : new Promise(r => { endA = () => r(FAIL); })) });
    const a = E.press(); await until(() => endA);
    first = E.buy().refundTx; await E.M.watchBuys(); await flush();
    clockMs += 5000;
    await click(E, '.tr-refund-buy'); click(E, '.tr-refund-go'); await until(() => sign);
    const said = E.el('tr-status').textContent;
    ok(answer + ': B is at its prompt', asked === 2 && /Sign the refund/.test(said) && E.buy().stage === 'unanswered' && off(E), said);
    endA(); await a; await flush();
    ok(answer + ': the late failure of A changes neither the status nor the button', E.el('tr-status').textContent === said && off(E), E.el('tr-status').textContent);
    await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go'); await E.press();
    ok(answer + ': pressed again: no third prompt', asked === 2, asked);
    if (answer === 'never') { clockMs += 600001; ok('a prompt left alone: offered again once its transaction has expired', hasRefund(E.html()) && !off(E)); continue; }
    sign(); await until(() => (answer === 'signed' ? E.buy().stage === 'refunding' : /rejected/.test(E.el('tr-status').textContent)));
    if (answer === 'signed') ok('signed: B is followed', E.buy().stage === 'refunding' && E.buy().refundTx !== first && !hasRefund(E.html()));
    else ok('refused: said, and offered again', hasRefund(E.html()) && !off(E));
  }
}

group('#139 review 4: a final end is taken whatever the buy became while it was read');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const FAIL = { ok: false, result: 'OUT_OF_ENERGY' };
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 5)); await flush(); };
  const click = async (E, cls) => { await E.M.onBuys({ target: { closest: s => (s === cls ? { dataset: { id: ID }, disabled: false } : null) } }); await flush(); };
  const press = async E => { await click(E, '.tr-refund-buy'); await click(E, '.tr-refund-go'); await E.press(); };
  const over = { refunded: 'refunded', claimed: 'settled' };
  const buys = x => record('unanswered', t0() - 60, Object.assign({ refundable: true, payer: BUYER_TRON }, x));
  // the buyer's own refund fails, before or after the final block is read
  for (const end of ['refunded', 'claimed']) for (const first of ['the failure', 'the final block']) for (const by of ['the watcher', 'a click']) {
    let asked = 0, own, head = 'open', solids = [], fin = null; const store = new Map([[KEY, JSON.stringify(buys())]]);
    const env = { store, api: quote, sign: async () => { asked++; }, lockState: async () => { if (head === 'down') throw new Error('503'); return head; }, solidLockState: () => (fin ? Promise.resolve(fin) : new Promise(r => { solids.push(r); })), waitReceipt: () => new Promise(r => { own = r; }) };
    const solid = v => { fin = v; solids.forEach(r => r(v)); };
    const E = load(env), name = `${end}, ${first} first, read by ${by}`;
    let read;
    // the click's own read starts while the buy is still unanswered
    const O = load(Object.assign({}, env, { waitReceipt: undefined, lockState: () => (by === 'a click' && !read.head ? new Promise(r => { read.head = r; }) : env.lockState()) }));
    if (by === 'a click') { read = {}; read.done = click(O, '.tr-refund-buy'); await flush(); }
    const a = E.press(); await until(() => own);
    head = end;
    if (by === 'a click') read.head(end); else read = { done: E.M.watchBuys() };
    await until(() => solids.length);
    if (first === 'the failure') { own(FAIL); await a; await flush(); solid(end); await read.done; }
    else { solid(end); await read.done; await flush(); own(FAIL); await a; }
    await flush();
    ok(name + ': it stays closed', E.buy().stage === over[end] && !hasRefund(E.html()), JSON.stringify(E.buy()));
    head = 'down'; await press(E); await press(O);
    ok(name + ': no second prompt', asked === 1, asked);
  }
  // the USDT claimed on Tron, the LUNC not claimed on Terra in time
  {
    const E = load({ buys: buys({ terraLockId: 7, hash: 'ab'.repeat(32) }), api: async p => (p.startsWith('/tron/takes/') ? {} : quote(p)), lockState: async () => 'claimed', getJSON: async () => ({ data: { status: 'refunded', timeout: t0() - 10 } }) });
    await E.M.watchBuys(); await flush(); const mid = E.buy().stage; await E.M.watchBuys(); await flush();
    ok('claimed on Tron, given back on Terra: closed, no refund offered', mid === 'claiming' && E.buy().stage === 'settled' && !hasRefund(E.html()), mid + ' ' + E.buy().stage);
  }
}

group('#139 review 4: only the attempt under way sends a refund, and says how it went');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 5)); await flush(); };
  const NO = () => new Error('User rejected the request');
  const world = env => {
    const w = { asks: [], sent: [], prep: 0 };
    const mk = n => ({ kind: 'walletconnect', name: n, address: BUYER_TRON, sign: tx => new Promise((r, x) => w.asks.push({ by: n, tx, yes: () => r(Object.assign({}, tx, { signature: ['s'] })), no: () => x(NO()) })) });
    w.A = mk('A'); w.B = mk('B'); w.now = w.A;
    w.E = load(Object.assign({ buys: record('unanswered', t0() - 60, { refundable: true, payer: BUYER_TRON }), api: quote, lockState: async () => 'open', tw: () => w.now,
      broadcast: async (n, s) => { w.sent.push(s.txID); return s.txID; }, waitReceipt: async () => null, built: () => { clockMs += w.prep; } }, env));
    w.press = () => w.E.M.refund(A, ID, { disabled: false }, BUYER_TRON);
    w.said = () => w.E.el('tr-status').textContent;
    return w;
  };
  // the wallet changes, a second attempt opens; the first one is answered before or after it
  for (const old of ['yes', 'no']) for (const order of ['before', 'after']) {
    const w = world(); const a = w.press(); await until(() => w.asks.length === 1);
    w.now = w.B; clockMs += 1000; const b = w.press(); await until(() => w.asks.length === 2);
    const [x, y] = w.asks, name = `the first wallet says ${old}, ${order} the second`;
    const first = async () => { x[old](); await a; await flush(); };
    if (order === 'before') { const said = w.said(); await first(); ok(name + ': nothing sent, nothing said over it', !w.sent.length && w.said() === said && w.E.buy().stage === 'unanswered', w.said()); }
    y.yes(); await b; await flush();
    const after = w.said();
    if (order === 'after') await first();
    ok(name + ': only the second is sent and followed', w.sent.join() === y.tx.txID && w.E.buy().refundTx === y.tx.txID && w.E.buy().stage === 'refunding' && w.said() === after, JSON.stringify([w.sent, w.said()]));
  }
  // the wallet or the session changed, no second attempt: signed late, not sent
  for (const [what, f, why] of [['the Tron wallet changed', w => { w.now = w.B; }, /wallet changed/], ['disconnected', w => { w.now = null; }, /wallet changed/], ['Frontier locked', w => { w.E.heard()['frontier:locked'](); }, /refund was not sent/]]) {
    const w = world(); const a = w.press(); await until(() => w.asks.length); f(w); w.asks[0].yes(); await a; await flush();
    ok(what + ' while the prompt was open: signed, not sent, and said', !w.sent.length && w.E.buy().stage === 'unanswered' && why.test(w.said()), w.said());
  }
  // the time: the transaction's own expiration, however long it took to prepare
  {
    const w = world(); w.prep = 8500; const at = clockMs; const a = w.press(); await until(() => w.asks.length);
    const end = w.asks[0].tx.raw_data.expiration;
    ok('prepared in 8.5 s: it expires 10 min after that', end > at + 607000 && end <= at + 608500, end - at);
    const off = () => / disabled/.test(w.E.html().match(/tr-refund-buy[^>]*/)[0]);
    clockMs = at + 601000; ok('at 601 s it can still be sent: no second attempt', off()); w.press(); await flush(); ok('nor by pressing', w.asks.length === 1);
    clockMs = end - 1000; ok('a second before its end: still none', off());
    clockMs = end; ok('at its end: offered again', !off());
    w.prep = 0; const b = w.press(); await until(() => w.asks.length === 2);
    w.asks[0].yes(); await a; await flush();
    ok('the first one signed after its end: not sent', !w.sent.length && w.E.buy().stage === 'unanswered', w.said());
    w.asks[1].yes(); await b; await flush();
    ok('the second is sent', w.sent.join() === w.asks[1].tx.txID && w.E.buy().refundTx === w.asks[1].tx.txID);
  }
  for (const [late, sent] of [[-1000, 1], [0, 0]]) {
    const w = world(); const a = w.press(); await until(() => w.asks.length);
    clockMs = w.asks[0].tx.raw_data.expiration + late; w.asks[0].yes(); await a; await flush();
    ok(late ? 'the control, signed a second before the end: sent' : 'signed at the end: not sent, and said', w.sent.length === sent && (sent || /time to sign this refund is over/.test(w.said())), w.said());
  }
  // the controls: one attempt, signed or refused
  for (const y of ['yes', 'no']) {
    const w = world(); const a = w.press(); await until(() => w.asks.length); w.asks[0][y](); await a; await flush();
    ok('one attempt, ' + y, y === 'yes' ? w.sent.length === 1 && w.E.buy().stage === 'refunding' : !w.sent.length && /rejected/.test(w.said()) && hasRefund(w.E.html()), w.said());
  }
}

group('#139 review 5: once Tron says the seller was paid, nothing promises the USDT back');
{
  const quote = async p => (p.startsWith('/tron/quote') ? { energy_price: 100 } : {});
  const promises = E => /comes? back|on its way back|Get my USDT back/i.test(E.html()) || E.views().some(v => /comes? back|on its way back/i.test([v.title, v.text, v.note, v.safe].join(' ')));
  // the seller's lock expired, or given back, on Terra, before Tron says "claimed"
  for (const [what, terra] of [['an expired open lock', { status: 'open' }], ['a refunded lock', { status: 'refunded' }]]) for (const then of ['received', 'settled']) {
    let state = 'open', solid = 'open', reads = async () => ({ data: Object.assign({ timeout: t0() - 10 }, terra) });
    const E = load({ buys: record('claiming', t0() - 20, { hash: 'ab'.repeat(32), terraLockId: 7, terraTimeout: t0() - 10 }), api: async p => (p.startsWith('/tron/takes/') ? {} : quote(p)),
      lockState: async () => state, solidLockState: async () => solid, getJSON: u => reads(u) });
    const name = what + ', then ' + then;
    await E.M.watchBuys(); await flush();
    ok(name + ': before Tron answers the refund is announced (the control)', E.buy().stage === 'unanswered' && promises(E), E.buy().stage);
    state = 'claimed'; await E.M.watchBuys(); await flush();
    ok(name + ': seen, not final yet: no promise', E.buy().ending === 'claimed' && !promises(E), E.html());
    solid = 'claimed'; reads = async () => { throw new Error('Terra is down'); };
    for (let i = 0; i < 3; i++) { await E.M.watchBuys(); await flush(); }
    const v = E.views()[0] || {};
    ok(name + ': final, Terra down: the seller has the USDT, the LUNC is not verified, no promise', E.buy().stage === 'claiming' && !promises(E) && /The seller received your USDT/.test(E.html()) && /could not verify yet that the LUNC arrived/.test(E.html()) && v.title === 'The seller received your USDT' && /could not verify/.test(v.text) && !v.note, JSON.stringify([E.buy(), v, E.html()]));
    reads = async () => ({ data: then === 'received' ? { status: 'claimed', timeout: t0() - 10 } : Object.assign({ timeout: t0() - 10 }, terra) });
    await E.M.watchBuys(); await flush();
    ok(name + ': Terra answers again', E.buy().stage === (then === 'received' ? 'done' : 'settled') && !promises(E), E.buy().stage);
  }
  // a record kept by the version before, with its old words
  {
    const E = load({ buys: record('claiming', t0() - 20, { terraLockId: 7, terraTimeout: t0() - 10, final: 'claimed', problem: 'The LUNC was not claimed before the seller’s lock expired. Your USDT comes back after the Tron lock’s timeout.' }), api: quote, lockState: async () => 'claimed', getJSON: async () => { throw new Error('down'); } });
    await E.M.watchBuys(); await flush();
    ok('an older record: its old promise is not shown', !promises(E) && /The seller received your USDT/.test(E.html()), E.html());
  }
  // closing the card of a purchase closed on Tron
  {
    let proof = {};
    const E = load({ buys: record('settled', t0() - 20, { final: 'claimed' }), api: async () => proof, lockState: async () => 'claimed' });
    E.M.drawBuys(); const was = /tr-close-buy/.test(E.html()); E.M.saveBuyOf(A, ID, { closed: true }); E.M.drawBuys();
    ok('closed on Tron: the close button takes its card away', was && !/gx-deal/.test(E.html()), E.html());
  }
  // locked and opened again with the same Tron wallet: no wait for the old prompt
  {
    const asks = [], sent = [], w = { kind: 'walletconnect', name: 'A', address: BUYER_TRON, sign: tx => new Promise(r => asks.push(() => r(Object.assign({}, tx, { signature: ['s'] })))) };
    const E = load({ buys: record('unanswered', t0() - 60, { refundable: true, payer: BUYER_TRON }), api: quote, lockState: async () => 'open', tw: () => w, broadcast: async (n, s) => { sent.push(s.txID); return s.txID; }, waitReceipt: async () => null });
    const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 5)); await flush(); };
    const press = () => E.M.refund(A, ID, { disabled: false }, BUYER_TRON), off = () => / disabled/.test((E.html().match(/tr-refund-buy[^>]*/) || [' disabled'])[0]);
    const a = press(); await until(() => asks.length === 1); E.M.drawBuys(); const during = off();
    E.heard()['frontier:locked'](); E.M.drawBuys();
    ok('locked and opened again: the button is back at once', during && !off(), E.html());
    clockMs += 1000; const b = press(); await until(() => asks.length === 2);
    asks[0](); await a; await flush(); ok('the old prompt signed late: not sent', !sent.length && E.buy().stage === 'unanswered');
    asks[1](); await b; await flush(); ok('the new one is sent', sent.length === 1 && E.buy().stage === 'refunding');
  }
}

group('#139 review 6: while Tron confirms the end, the deal window says what the card says');
for (const stage of ['sent', 'announced']) for (const end of ['claimed', 'refunded']) {
  const E = load({ buys: record(stage, t0() + 3600, { ending: end }), api: async () => ({}), lockState: async () => end });
  E.M.drawBuys(); const v = E.views()[0], words = [v.title, v.text, v.safe].join(' ');
  ok(stage + ', closing as ' + end + ': no waiting for the seller', !/Waiting for the seller|on its way\b(?! back)|does not answer/.test(words) && !v.timer && (end === 'claimed' ? /being closed/ : /on its way back/).test(words), words);
}
for (const stage of ['sent', 'announced']) {
  const E = load({ buys: record(stage, t0() + 3600), api: async () => ({}), lockState: async () => 'open' });
  const v = E.views()[0];
  ok(stage + ', still open: as before (the control)', /If the seller does not answer/.test(v.safe), v.title);
}

group('audit E12, B02 and B03: the time first, and no button left behind');
{
  const near = over => record('claiming', t0() + 7200, Object.assign({ terraLockId: 9, terraTimeout: t0() + 200, since: t0() - 600, relay: 'held' }, over));
  let asked = 0, unsure = true;
  const E = load({ buys: near(), doubt: () => unsure, chainSkew: async () => { asked++; } });
  let h = E.html(), v = E.views()[0];
  ok('the time not known yet: said, asked for, no button and no "too late"', /Checking how much time is left/.test(h) && !/tr-selfclaim/.test(h) && !/too late|comes back/.test(h) && asked > 0, h.slice(0, 400));
  ok('the window says the same', /Checking how much time is left/.test(v.text) && !v.action && !v.ask, JSON.stringify(v).slice(0, 300));
  unsure = false; h = E.html(); v = E.views()[0];
  ok('known: the button, in both', /tr-selfclaim/.test(h) && !/Checking how/.test(h) && !!v.action);

  // the refund offered, then sent by the relayer: the next round takes the button away
  for (const [ago, reads] of [[30, true], [1200, false]]) {
    let st = 'open', n = 0;
    const R = load({ buys: record('unanswered', t0() - ago, { refundable: true, lookedAt: t0() - 12 }), lockState: async () => { n++; return st; }, solidLockState: async () => 'open', api: async () => ({}) });
    ok('the lock ended ' + ago + ' s ago: the button is there', hasRefund(R.html()));
    st = 'refunded'; await R.M.watchBuys();
    ok(reads ? 'twelve seconds after the last look, Tron is read again and the button goes' : 'long after, once a minute as before', (n > 0) === reads && hasRefund(R.html()) === !reads, n + ' reads');
  }
}

group('E12 M32: two tabs, one refund to sign');
{
  const click = (E, sel) => E.M.onBuys({ target: { closest: x => (x === sel ? { dataset: { id: ID }, disabled: false } : null) } });
  const quoteApi = async p => (p.startsWith('/tron/quote') ? { network_fee: '13960000', energy_price: 100 } : {});
  // the browser's locks, shared by its tabs
  const browser = () => {
    const held = new Map();
    return { locks: {
      request: async (name, opt, f) => { if (held.has(name)) return f(null); held.set(name, 1); try { return await f({ name }); } finally { held.delete(name); } },
      query: async () => ({ held: [...held.keys()].map(name => ({ name })), pending: [] }) } };
  };
  const pair = (nav = browser(), off = {}) => {
    const store = new Map([[KEY, JSON.stringify(record('unanswered', t0() - 60, { refundable: true, offerId: 'o1', htlc: HTLC_NEW }))]]);
    const tab = name => { const t = { ticks: [] }; t.E = load({ store, now: () => Math.floor(Date.now() / 1000) + (off[name] || 0), api: quoteApi, navigator: nav, setInterval: f => { t.ticks.push(f); return t.ticks.length; }, sign: () => new Promise((yes, no) => { t.sign = yes; t.refuse = () => no(new Error('refused')); }) });
      t.builds = () => t.E.calls.filter(c => c[0] === 'build').length; t.said = () => t.E.el('tr-status').textContent; return t; };
    return [tab('a'), tab('b')];
  };
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 5)); await flush(); } };      // the ids are hashed off this thread
  const SAYS = /already waiting for your signature in another Frontier tab/;
  {
    const [a, b] = pair();
    await click(b.E, '.tr-refund-buy'); await settle();           // its review was open first
    await click(a.E, '.tr-refund-buy'); await settle();
    click(a.E, '.tr-refund-go'); await settle();
    ok('the first tab asks for the signature', a.builds() === 1, a.said());
    await click(b.E, '.tr-refund-go'); await settle();
    ok('Send in the second: nothing is asked, and it says where the refund is', b.builds() === 0 && SAYS.test(b.said()), b.said());
    await click(b.E, '.tr-refund-buy'); await settle();
    ok('its button, pressed again: no review either', b.builds() === 0 && SAYS.test(b.said()) && !/tr-review/.test(b.E.html()), b.said());
    a.sign(); await settle();
    await click(b.E, '.tr-refund-buy'); await settle();
    ok('signed in the first: one refund in all', a.builds() === 1 && b.builds() === 0 && a.E.calls.filter(c => c[0] === 'broadcast').length === 1);
  }
  {
    const [a, b] = pair();
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    a.refuse(); await settle();
    await click(b.E, '.tr-refund-buy'); await settle(); click(b.E, '.tr-refund-go'); await settle();
    ok('refused in the first: the second can ask', b.builds() === 1, b.said());
  }
  {
    const [a, b] = pair(), was = clockMs;
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    clockMs += 3600 * 1000; a.ticks.forEach(f => f()); await settle();
    await click(b.E, '.tr-refund-buy'); await settle(); click(b.E, '.tr-refund-go'); await settle();
    ok('a prompt nobody answered, its time over: the second can ask', b.builds() === 1, b.said());
    a.sign(); await settle();
    ok('and the first, signed too late, sends nothing', !a.E.calls.some(c => c[0] === 'broadcast'));
    clockMs = was;
  }
  {
    const [a] = pair(), was = clockMs;
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    clockMs += 3600 * 1000;
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    ok('the same tab after such a prompt: not stopped by its own first try', a.builds() === 2, a.said());
    clockMs = was;
  }
  // #140 review 2: the clock moves past the end of A's prompt, then back. A is
  // over for good, only the tab with the hold goes on, whoever signs first
  for (const first of ['a', 'b']) {
    const off = {}, [a, b] = pair(browser(), off), was = clockMs;
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    clockMs += 30 * 1000; off.a = 3600; a.ticks.forEach(f => f()); await settle();     // past its end: the hold is let go
    off.a = 0;
    await click(b.E, '.tr-refund-buy'); await settle(); click(b.E, '.tr-refund-go'); await settle();
    ok('the clock back before the end, ' + first + ' signs first: B has the hold and asks', b.builds() === 1, b.said());
    const T = { a, b }; T[first].sign(); await settle(); T[first === 'a' ? 'b' : 'a'].sign(); await settle();
    const cast = t => t.E.calls.filter(c => c[0] === 'broadcast').length;
    ok('...only B\u2019s signature is sent, once', cast(a) === 0 && cast(b) === 1, cast(a) + ' / ' + cast(b) + ' ' + a.said());
    clockMs = was;
  }
  // the same crossing with no hold to lose: still over for good
  {
    const off = {}, [a] = pair({}, off);
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    off.a = 3600; a.E.M.drawBuys(); off.a = 0;
    a.sign(); await settle();
    ok('a prompt seen past its end once is not sent, also in a browser without these locks', !a.E.calls.some(c => c[0] === 'broadcast'), a.said());
  }
  for (const [what, nav] of [['a browser without these locks', {}], ['one that refuses them', { locks: { request: async () => { throw new Error('SecurityError'); }, query: async () => { throw new Error('SecurityError'); } } }]]) {
    const [a] = pair(nav);
    await click(a.E, '.tr-refund-buy'); await settle(); click(a.E, '.tr-refund-go'); await settle();
    ok(what + ': the refund works as before', a.builds() === 1, a.said());
  }
}

report();
