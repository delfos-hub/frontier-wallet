/* The buyer's purchases on the USDT on Tron swap (assets/js/tron-buy.js), run
   as shipped with its imports replaced: once the Tron lock has ended, getting
   the USDT back is offered from the saved terms and the chain, whatever the
   offers service answers, and a refund that failed or never landed is offered
   again, also after a restart.

       node tests/tronbuywatch.mjs
*/
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve('assets/js');
const src = fs.readFileSync(path.join(SRC, 'tron-buy.js'), 'utf8');
const REAL_TX = await import(pathToFileURL(path.join(SRC, 'tron-tx.js')).href);
const A = 'terra1' + 'a'.repeat(38);
const BUYER_TRON = 'TLJpMBDgaXN7XufujoNFEwB4kjfKQgoM4N', MY_TRON = 'TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWD';
const FEE_TO = 'TKsU8iuie9RWvysdNEmPbXH4c5L9ozzJLp', RELAYER = 'TG8HLGQcipX7tYXf5hDFf2oCazjFahTrBp', HTLC = 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1';
const ID = 'f8e4f2127e39875b9d8b96151dbdee8742c065a67d7a7afbaa512bfc5b19ff84';
const t0 = () => Math.floor(Date.now() / 1000);
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const KEY = 'fw:tron:buys:testnet:' + A;

const terms = timeout => ({ hash: 'ab'.repeat(32), amount: '381', fee: '1000000', network_fee: '13960000', timeout,
  taker_ref: 'cd'.repeat(32), recipient: MY_TRON, refund_to: BUYER_TRON, fee_to: FEE_TO, relayer: RELAYER });
const record = (stage, timeout, extra = {}) => ({ [ID]: Object.assign({ created: t0() - 5000, stage, lunc: '10000000', usdt: '381',
  fee: '1000000', secret: 'ee'.repeat(32), terms: terms(timeout) }, extra) });

function load(env){
  const store = new Map([[KEY, JSON.stringify(env.buys)]]);
  const localStorage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)) };
  const els = new Map();
  const el = id => {
    if (!els.has(id)) els.set(id, { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, dataset: {}, addEventListener(){} });
    return els.get(id);
  };
  const calls = [];
  const TX = Object.assign({}, REAL_TX, {
    buildCall: async (net, spec) => { calls.push(['build', spec.sig]); return { txID: 'aa'.repeat(32), raw_data: { expiration: Date.now() + 60000 } }; },
    broadcast: env.broadcast || (async (net, s) => { calls.push(['broadcast']); return s.txID; }),
    waitReceipt: env.waitReceipt || (async () => ({ ok: true, result: 'SUCCESS' })),
    receipt: env.receipt || (async () => null),
  });
  const wallet = { kind: 'walletconnect', name: 'TronLink', address: BUYER_TRON,
    sign: async tx => Object.assign({}, tx, { signature: ['s'] }) };
  const deps = {
    getJSON: async () => ({ data: {} }), iconHTML: () => '', paintIcons: () => {},
    GRAM_NET: { name: 'testnet', chain: 'rebel-2', lcd: 'L', htlc: 'terra1htlc', policy: { answer_window_sec: 900 },
      tron: { api: 'https://nile.test', htlc: HTLC, usdt: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf' } },
    $: s => el(s.replace('#', '')), buzz: () => {}, report_: () => {},
    S: { ADDR: A, SAVED: { blob: 'x', addr: A } },
    sendSwap: async () => ({}), signArbitrary: async () => ({}), toRaw: () => '0', notify: () => {},
    currentLang: () => 'en', formatRaw: r => String(r),
    api: env.api, consent: async () => null, say: () => {}, human: r => String(r), left: s => s + 's', esc: x => String(x),
    needTerms: async () => true, relayerUrl: () => 'https://relayer.test', terraPolicy: async () => ({}), taxBpsFor: async () => 0,
    PAUSED_MSG: '', LABS: false, clockProblem: async () => '', feeFor: async () => null, feeLine: () => [],
    pinTronPolicy: () => ({}), lockState: env.lockState, usdtFor: () => 0n, tronFeeFor: () => 0n, tronHexOf: async () => null,
    TX, TW: { current: () => wallet, onChange(){}, restoreWalletConnect: async () => null },
    localStorage, document: { addEventListener(){}, dispatchEvent(){} }, setInterval: () => 0, setTimeout: () => 0,
    navigator: {}, crypto: globalThis.crypto, CustomEvent: class { constructor(t, d){ this.type = t; this.detail = d && d.detail; } }
  };
  const body = src.replace(/^import [\s\S]*?;\s*$/mg, '')
    + '\nreturn { watchBuys, drawBuys, refund, buysOf, onBuys };';
  const M = new Function(...Object.keys(deps), body)(...Object.values(deps));
  const buy = () => M.buysOf(A)[ID];
  const html = () => { M.drawBuys(); return el('tr-buys').innerHTML; };
  const press = async () => { await M.refund(A, ID, { disabled: false }); await flush(); };
  return { M, buy, html, press, calls, store };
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

group('refundOutcome');
const RO = REAL_TX.refundOutcome, n = t0();
ok('refunded', RO({ state: 'refunded', now: n }).next === 'refunded');
ok('claimed', RO({ state: 'claimed', now: n }).next === 'claimed');
ok('failed receipt: retry', RO({ state: 'open', receipt: { ok: false, result: 'REVERT' }, now: n }).next === 'retry');
ok('good receipt, state behind: wait', RO({ state: 'open', receipt: { ok: true }, now: n }).next === 'wait');
ok('no receipt, before expiration and grace: wait', RO({ state: 'open', receipt: null, expiration: n * 1000 - 30000, now: n }).next === 'wait');
ok('no receipt, past expiration and grace: retry', RO({ state: 'open', receipt: null, expiration: n * 1000 - 61000, now: n }).next === 'retry');

report();
