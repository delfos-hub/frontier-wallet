/* The seller's screen of the USDT on Tron swap (assets/js/tron-swap.js), run
   as shipped with its imports replaced: the Tron payout address follows the
   wallet it was entered for, and a Terra lock sent from this device can always
   be looked up and, once expired on chain, refunded.

       node tests/tronseller.mjs
*/
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';
import { pauseWords } from './pausewords.mjs';
import { dealRange, luncBoundsFor, usdtFor as REAL_USDT } from '../assets/js/tron-htlc.js';
// what the balance backs (assets/js/commit.js), as shipped, a copy per screen
const commitSrc = fs.readFileSync(path.resolve('assets/js/commit.js'), 'utf8').replace(/^export /mg, '');
const commitOf = () => new Function(commitSrc + '\nreturn { readRoom, ROOM_TEXT };')();

const src = fs.readFileSync(path.resolve('assets/js/tron-swap.js'), 'utf8');
const { formatRaw: REAL_FORMAT } = await import(pathToFileURL(path.resolve('assets/js/amount.js')).href);
const A = 'terra1' + 'a'.repeat(38), B = 'terra1' + 'b'.repeat(38);
const TA = 'T' + 'A'.repeat(33), TB = 'T' + 'B'.repeat(33);
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };

function screen(){
  const els = new Map(), docH = {};
  const el = id => {
    if (!els.has(id)) {
      const cls = new Set();
      els.set(id, { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, dataset: {},
        classList: { add: x => cls.add(x), remove: x => cls.delete(x), toggle: (x, on) => (on === undefined ? !cls.has(x) : on) ? cls.add(x) : cls.delete(x), contains: x => cls.has(x) },
        addEventListener(){}, focus(){}, querySelector: () => null, closest: () => null, remove(){}, scrollIntoView(){} });
    }
    return els.get(id);
  };
  const document = { getElementById: el, querySelectorAll: () => [], querySelector: () => null, hidden: false,
    addEventListener: (n, f) => { (docH[n] = docH[n] || []).push(f); },
    dispatchEvent: e => { (docH[e.type] || []).forEach(f => f(e)); } };
  return { el, document, fire: (n, detail) => (docH[n] || []).forEach(f => f({ type: n, detail })) };
}

function load(env){
  const store = env.store || new Map();
  const localStorage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)) };
  const S = { ADDR: A, SAVED: { blob: 'x', addr: A } };
  const P = screen();
  const consented = [];
  const CM = commitOf();
  const deps = { ...CM,
    getJSON: env.getJSON || (async () => ({})), iconHTML: () => '', paintIcons: () => {},
    now: env.now || (() => Math.floor(Date.now() / 1000)), chainSkew: async () => 0, lockOver: t => (env.now ? env.now() : Math.floor(Date.now() / 1000)) >= Number(t), dealRange,
    swapRates: env.swapRates || (async () => null), rateOk: env.rateOk || (() => true),
    GRAM_NET: { name: 'testnet', chain: 'rebel-2', lcd: 'L', htlc: 'terra1htlc', tron: { fee_bps: 30, min_fee: '1000000', htlc: 'TKeWhoPXSVtkcbYNGVevhk2zuQ72qj7j1j', htlc_before: 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1' }, policy: { answer_window_sec: 900, min_tax_bps: 0, max_tax_bps: 300 } },
    $: s => P.el(s.replace('#', '')), buzz: () => {}, go: () => {}, report_: () => {},
    S, sendSwap: env.sendSwap || (async () => ({})), signArbitrary: env.signArbitrary || (async () => 'signed'), toRaw: (v, d) => String(Math.round(Number(v) * 10 ** d)),
    notify: env.notify || (() => {}), dismiss: env.dismiss || (() => {}),
    currentLang: () => 'en', formatRaw: REAL_FORMAT, rawFromNumber: (n, d) => String(Math.round(n * 10 ** d)),
    // GET /committed: nothing committed unless the test says otherwise
    api: (f => async (p, ...a) => {
      // the rules carry the burn tax, 0 here, unless the test gives them whole ({ raw })
      if (p === '/tron/policy') { const r = await f(p, ...a); return r && 'raw' in r ? r.raw : Object.assign({ tax_bps: 0 }, r); }
      if (!p.startsWith('/committed?maker=')) return f(p, ...a);
      const maker = decodeURIComponent(p.split('=')[1]);
      return env.committed ? env.committed(maker) : { maker, committed_lunc: '0' };
    })(env.api || (async p => p === '/tron/policy' ? {} : p.startsWith('/tron/takes') ? { takes: [], stats: {} } : { offers: [] })),
    consent: env.consent || (async (title, lines, payload, run) => { consented.push(payload); (env.lines || []).push(lines); return run('m', () => {}); }),
    say: env.say ? (sel, text) => { P.el(sel.replace('#', '')).textContent = text; } : () => {}, human: (r) => String(Number(r) / 1e6), left: s => s + 's', esc: x => String(x), feeFor: env.feeFor || (async () => null), feeLine: () => ['Fee', '-'],
    lockIdOf: env.lockIdOf || (() => null), clockProblem: async () => '', needTerms: env.needTerms || (async () => true), backNote: () => 'minus the burn tax',
    relayerUrl: () => '', terraPolicy: env.terraPolicy || (async () => ({ paused: false, tax_bps: '0', intent_ttl_sec: 600 })), taxBpsFor: async () => 0, pausedMsg: pauseWords().pausedMsg, pairNotice: pauseWords((id, t) => { P.el(id.replace('#', '')).textContent = t || ''; }).pairNotice, LABS: true, repaint: (box, html) => { box.innerHTML = html; },
    checkTronTake: env.checkTronTake || (async () => ({ problems: [] })), isTron: async a => /^T[A-Za-z0-9]{33}$/.test(a),
    pinTronPolicy: env.pinTronPolicy || (() => ({ answer_window_sec: 900, min_deal: null, max_deal: null })), lockState: env.lockState || (async () => 'open'), solidLockState: env.solidLockState || env.lockState || (async () => 'open'), terraTimeoutFor: () => 0, answerFloorFor: () => 0,
    usdtFor: env.usdtFor || ((l, p) => BigInt(l) * BigInt(p) / 1000000000000n), luncBoundsFor,
    localStorage, document: P.document, setInterval: () => 0, setTimeout: (f) => 0, CSS: { escape: x => x },
    fetch: env.fetch || (async () => ({ ok: false, status: 404 })), crypto: globalThis.crypto, TextEncoder, location: { search: '' }
  };
  const body = src.replace(/^import [\s\S]*?;\s*$/mg, '')
    .replace(/\bconst addrOf = /, 'const addrOf = ')
    + `\nreturn { seen: (id, st) => { SEEN_ON_TRON[id] = st; }, summary, loadMarket, setMode: m => { MODE = m; follow(); }, answerTake, tronStateForAnswer, load, drawTakes, followDeals, checkAddr, post, readForm, loadPolicy, remember, mineAll, STATUS, onTakes, refund, homeMarket, watchTakes, bookTick, available, cancel, view: () => ({ BAL, COMMIT, book: BOOK.map(o => o.id).join(), mine: MY_OFFERS.map(o => o.id).join() }),
         setTakes: t => { TAKES = t; }, setBal: b => { BAL = b; } };`;
  const names = Object.keys(deps).map(k => k === 'report_' ? 'report_' : k);
  const M = new Function(...names, body)(...Object.values(deps));
  return { M, P, S, store, consented, deps };
}

group('audit C026: the offer form at the USDT deal bounds, as the Worker admits them');
{
  // 100 and 500 USDT; at 1,000,000 LUNC for 100 USDT the price is 100 micro-USDT per LUNC
  const E = load({ pinTronPolicy: () => ({ answer_window_sec: 900, min_deal: '100000000', max_deal: '500000000' }) });
  await E.M.loadPolicy();
  const form = (sell, get, min) => { E.P.el('tr-sell').value = sell; E.P.el('tr-get').value = get; E.P.el('tr-min').value = min || ''; return E.M.readForm(); };
  const dealErr = f => f.errs.find(e => /worth at (least|most)/.test(e));
  let f = form('1000000', '100');
  ok('an offer worth exactly the minimum deal is accepted (F10-51: was refused, its floor 1,000,000.000001 LUNC)', !dealErr(f), JSON.stringify(f.errs));
  ok('its smallest part is the least LUNC worth 100 USDT, not one uluna above the whole offer', f.min === 999999990001n, String(f.min));
  f = form('999999.99', '99.999999');
  ok('one micro-USDT under the minimum deal: refused', /at least 100 USDT/.test(dealErr(f) || ''), JSON.stringify(f.errs));
  f = form('1000000', '100', '999999.990001');
  ok('a smallest part at the least LUNC worth 100 USDT: accepted', !dealErr(f), JSON.stringify(f.errs));
  f = form('1000000', '100', '999999.99');
  ok('a smallest part one uluna less (99.999999 USDT): refused', /smallest part must be worth at least/.test(dealErr(f) || ''), JSON.stringify(f.errs));
  f = form('6000000', '600');
  ok('the largest take is held to the most LUNC within 500 USDT', f.max === 5000000000000n, String(f.max));
  // the same cases as the Worker's test/tron-intents.test.mjs "audit C026 (as Frontier)" and
  // "(Nans, 21 Dec)": at 99.999999 micro-USDT per LUNC, 100 USDT needs 1,000,000.000001 LUNC
  f = form('1000000', '99.999999');
  ok('Nans, 21 Dec: 1,000,000 LUNC for 99.999999 USDT cannot make one 100 USDT deal: refused, as the Worker refuses it', f.price === 99999999n && /An offer must be worth at least 100 USDT/.test(dealErr(f) || ''), f.price + ' ' + JSON.stringify(f.errs));
  f = form('1000000.000001', '100');
  ok('one uluna more, 1,000,000.000001 LUNC for 100 USDT: an offer', !dealErr(f), JSON.stringify(f.errs));
}

group('the Tron payout address follows the wallet');
{
  const store = new Map([['fw:tron:addr:testnet:' + A, TA], ['fw:tron:addr:testnet:' + B, TB]]);
  const E = load({ store, getJSON: async u => (/\/balances\//.test(u) ? { balance: { amount: '9000000000' } } : {}) });
  E.S.ADDR = A; E.S.SAVED.addr = A;
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  ok('A open: A’s address in the form', E.P.el('tr-addr').value === TA, E.P.el('tr-addr').value);
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  ok('switched to B: B’s address in the form', E.P.el('tr-addr').value === TB, E.P.el('tr-addr').value);
  ok('and A’s address was not written under B', E.store.get('fw:tron:addr:testnet:' + B) === TB && E.store.get('fw:tron:addr:testnet:' + A) === TA);
  // B publishes an offer, against B's balance read (#104 review)
  await E.M.load(); await flush();
  await E.M.loadPolicy();
  E.P.el('tr-sell').value = '1000'; E.P.el('tr-get').value = '1';
  await E.M.post().catch(() => {});
  const p = E.consented.map(x => { try { return JSON.parse(x); } catch (e) { return null; } }).find(x => x && x.type === 'htlc-offer-tron');
  ok('B’s offer is paid to B’s Tron address', p && p.maker === B && p.maker_tron === TB, JSON.stringify(p));
}
{
  // a wallet with no saved address: the form is emptied, not left with A's
  const store = new Map([['fw:tron:addr:testnet:' + A, TA]]);
  const E = load({ store });
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  ok('B has none saved: the form is empty, nothing saved for B', E.P.el('tr-addr').value === '' && !E.store.has('fw:tron:addr:testnet:' + B));
}

group('a Terra lock sent from this device stays reachable');
{
  const E = load({});
  E.M.remember('L1', { tx: 'AB'.repeat(32), at: 1, lunc: '1000000', usdt: '1000000' });
  E.M.setTakes([{ lock_id: 'L1', status: 'unanswered', lunc: '1000000', usdt: '1000000', created: 1 }]);
  E.M.drawTakes();
  const h = E.P.el('tr-takes').innerHTML;
  ok('after a restart with only the tx hash: the unanswered take is listed', /data-lock="L1"/.test(h));
  ok('with Check, which looks the lock up from its tx', /tr-answer[^>]*data-lock="L1">Check</.test(h));
}
{
  const t0 = Math.floor(Date.now() / 1000);
  const E = load({ getJSON: async () => ({ data: { status: 'open', timeout: t0 - 60 } }) });
  E.M.remember('L2', { id: '7', lunc: '1000000', usdt: '1000000' });
  E.M.setTakes([{ lock_id: 'L2', status: 'unanswered', lunc: '1000000', usdt: '1000000', created: 1 }]);
  E.M.drawTakes();
  ok('the id saved, the report never sent: Report while the chain is not read', /tr-answer[^>]*>Report</.test(E.P.el('tr-takes').innerHTML));
  await E.M.followDeals(); await flush(); E.M.drawTakes();
  const h = E.P.el('tr-takes').innerHTML;
  ok('the chain says the lock is open and expired: Refund for lock #7', /tr-refund[^>]*data-id="7"[^>]*data-lock="L2">Refund</.test(h) && !/>Report</.test(h), h.slice(0, 300));
}
{
  const t0 = Math.floor(Date.now() / 1000);
  const E = load({ getJSON: async () => ({ data: { status: 'open', timeout: t0 + 600 } }) });
  E.M.remember('L3', { id: '8', lunc: '1000000', usdt: '1000000' });
  E.M.setTakes([{ lock_id: 'L3', status: 'pending', lunc: '1000000', usdt: '1000000', created: t0 }]);
  await E.M.followDeals(); await flush(); E.M.drawTakes();
  ok('open and not expired yet: still Report, no Refund', /tr-answer[^>]*>Report</.test(E.P.el('tr-takes').innerHTML) && !/tr-refund/.test(E.P.el('tr-takes').innerHTML));
}

group('#95 review 2: the seller and the payout address stay together through signing');
{
  const store = new Map([['fw:tron:addr:testnet:' + A, TA], ['fw:tron:addr:testnet:' + B, TB]]);
  let release; const held = new Promise(r => { release = r; });
  // the Terra policy read is held; B is opened meanwhile
  const E2 = load({ store, terraPolicy: () => held });
  E2.P.fire('frontier:wallet', { addr: A }); await flush();
  await E2.M.loadPolicy();
  E2.P.el('tr-sell').value = '1000'; E2.P.el('tr-get').value = '1';
  const posting = E2.M.post().catch(() => {});
  await flush();
  E2.S.ADDR = B; E2.S.SAVED.addr = B;
  E2.P.fire('frontier:wallet', { addr: B }); await flush();
  release({ paused: false, tax_bps: '0', intent_ttl_sec: 600 });
  await posting; await flush();
  const offers = E2.consented.map(x => { try { return JSON.parse(x); } catch (e) { return null; } }).filter(x => x && x.type === 'htlc-offer-tron');
  ok('A starts publishing, B opens during the policy read: no offer reaches signing', offers.length === 0, JSON.stringify(offers));
  ok('and no mixed offer (B as maker with A’s Tron address) ever does', !offers.some(o => o.maker === B && o.maker_tron === TA));
}

group('#95 review 2: a locally sent lock the Worker omits can still be looked up');
{
  const TX = 'CD'.repeat(32);
  const E = load({ lockIdOf: r => r && r.txhash === TX ? '42' : null,
    fetch: async url => url.endsWith(TX) ? { ok: true, status: 200, json: async () => ({ tx_response: { txhash: TX, code: 0 } }) } : { ok: false, status: 404 } });
  E.M.remember('L9', { tx: TX, at: 1, lunc: '2000000', usdt: '2000000' });
  E.M.setTakes([]);                       // the Worker's list is empty
  E.M.drawTakes();
  const h = E.P.el('tr-takes').innerHTML;
  ok('an empty Worker list: the deal is still listed from the local record, with Check', /data-lock="L9"/.test(h) && /tr-answer[^>]*data-lock="L9">Check</.test(h) && !/No active deals/.test(h), h.slice(0, 200));
  await E.M.onTakes({ target: { closest: sel => sel === '.tr-answer' ? { dataset: { lock: 'L9' }, disabled: false } : null } });
  await flush();
  ok('Check looks the lock id up from the tx', String(E.M.mineAll().L9.id) === '42', JSON.stringify(E.M.mineAll().L9));
  ok('and no answer is offered for signing for a take the Worker does not list', E.consented.length === 0);
}

group('#95 review 3: records stay with the wallet that started the work');
{
  const store = new Map([['fw:tron:addr:testnet:' + A, TA], ['fw:tron:addr:testnet:' + B, TB]]);
  let release; const held = new Promise(r => { release = r; });
  const E = load({ store, signArbitrary: () => held, getJSON: async u => (/\/balances\//.test(u) ? { balance: { amount: '9000000000' } } : {}),
    api: async (p, body) => p === '/tron/offers' && body ? { id: null } : p === '/tron/policy' ? {} : p.startsWith('/tron/takes') ? { takes: [], stats: {} } : { offers: [] } });
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  await E.M.load(); await flush();
  await E.M.loadPolicy();
  E.P.el('tr-sell').value = '1000'; E.P.el('tr-get').value = '1';
  const posting = E.M.post().catch(() => {});
  await flush();                                       // A's signature is pending
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  release('signed'); await posting; await flush();
  const under = w => Object.keys(JSON.parse(E.store.get('fw:tron:signed:testnet:' + w) || '{}')).length;
  ok('A signs, B opens before the signature returns: the signed offer is kept under A', under(A) === 1 && under(B) === 0, under(A) + '/' + under(B));
}
{
  const TX = 'EF'.repeat(32);
  let release; const held = new Promise(r => { release = r; });
  const E = load({ lockIdOf: r => r && r.txhash === TX ? '77' : null, fetch: () => held });
  E.M.remember('L7', { tx: TX, at: 1, lunc: '1000000', usdt: '1000000' });   // under A
  E.M.setTakes([]);
  E.M.drawTakes();
  const checking = E.M.onTakes({ target: { closest: sel => sel === '.tr-answer' ? { dataset: { lock: 'L7' }, disabled: false } : null } });
  await flush();                                       // Terra is being asked
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  release({ ok: true, status: 200, json: async () => ({ tx_response: { txhash: TX, code: 0 } }) });
  await checking; await flush();
  const locks = w => JSON.parse(E.store.get('fw:tron:locks:testnet:' + w) || '{}');
  ok('A presses Check, B opens during the Terra lookup: lock #77 is saved under A', String((locks(A).L7 || {}).id) === '77', JSON.stringify(locks(A)));
  ok('and nothing under B', !locks(B).L7);
}

group('#95 review 3: the offers service down');
{
  const TX = '12'.repeat(32);
  const E = load({ lockIdOf: r => r && r.txhash === TX ? '55' : null,
    fetch: async url => url.endsWith(TX) ? { ok: true, status: 200, json: async () => ({ tx_response: { txhash: TX, code: 0 } }) } : { ok: false, status: 404 },
    api: async p => { if (p.startsWith('/tron/takes')) throw Object.assign(new Error('503'), { status: 503 }); return p === '/tron/policy' ? {} : { offers: [] }; } });
  E.M.remember('L5', { tx: TX, at: 1, lunc: '1000000', usdt: '1000000' });
  await E.M.load(); await flush();
  const h = E.P.el('tr-takes').innerHTML;
  ok('a 503 from /tron/takes: the locally sent lock is still listed with Check', /tr-answer[^>]*data-lock="L5">Check</.test(h), h.slice(0, 160));
  await E.M.onTakes({ target: { closest: sel => sel === '.tr-answer' ? { dataset: { lock: 'L5' }, disabled: false } : null } });
  await flush();
  ok('and its lock id is recovered from Terra while the Worker is down', String(E.M.mineAll().L5.id) === '55');
}

group('#95 review 4: the completed sale stays with the seller');
{
  let release; const held = new Promise(r => { release = r; });
  const cards = [];
  const E = load({ getJSON: async () => ({ data: { status: 'claimed', timeout: 1 } }), lockState: () => held, notify: n => cards.push(n) });
  E.M.remember('L4', { id: '4', lunc: '1600000', usdt: '1400000' });     // A's deal
  const following = E.M.followDeals(); await flush();                     // the Tron confirmation is pending
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  release('claimed'); await following; await flush();
  const fin = w => JSON.parse(E.store.get('fw:tron:final:testnet:' + w) || '{}');
  ok('A sold, B opened before the Tron confirmation: the sale is recorded under A', fin(A).L4 === 'claimed', JSON.stringify(fin(A)));
  ok('and nothing under B', !fin(B).L4);
  ok('the card belongs to A, not B', cards.length === 1 && cards[0].wallet === A && /1\.4 USDT/.test(cards[0].text), JSON.stringify(cards.map(c => c.wallet)));
}

group('#95 review 4: one 404 does not lose the lock transaction');
{
  const TX = '34'.repeat(32), store = new Map();
  const tx404 = async () => ({ ok: false, status: 404 });
  const api503 = async p => { if (p.startsWith('/tron/takes')) throw new Error('503'); return p === '/tron/policy' ? {} : { offers: [] }; };
  const press = E => E.M.onTakes({ target: { closest: sel => sel === '.tr-answer' ? { dataset: { lock: 'L6' }, disabled: false } : null } });
  const E = load({ store, fetch: tx404, api: api503 });
  E.M.remember('L6', { tx: TX, at: 1, lunc: '1000000', usdt: '1000000' });   // sent long ago
  await E.M.load(); await flush();
  await press(E); await flush();
  ok('the first lookup answers 404: the hash is kept', E.M.mineAll().L6.tx === TX);
  const F = load({ store, api: api503, lockIdOf: r => r && r.txhash === TX ? '66' : null,
    fetch: async url => url.endsWith(TX) ? { ok: true, status: 200, json: async () => ({ tx_response: { txhash: TX, code: 0 } }) } : { ok: false, status: 404 } });
  await F.M.load(); await flush();
  ok('reopened: Check is still there', /tr-answer[^>]*data-lock="L6">Check</.test(F.P.el('tr-takes').innerHTML));
  await press(F); await flush();
  ok('and the second lookup finds lock #66', String(F.M.mineAll().L6.id) === '66');
}

group('#95 review 5: a manual LUNC refund stays with the seller who started it');
{
  let release; const held = new Promise(r => { release = r; });
  const signers = [], lines = [];
  const E = load({ feeFor: () => held, lines, getJSON: async () => ({ data: { status: 'open', timeout: 1, refund_to: A } }),
    sendSwap: async (who) => { signers.push(who); return { hash: 'AA'.repeat(32), wait: async () => ({ height: '1' }) }; } });
  const btn = { dataset: { id: '9', lock: 'L9' }, disabled: false };
  const going = E.M.refund(btn); await flush();          // the fee estimate is pending
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  release(null); await going; await flush();
  ok('B opened during the fee estimate: nobody is asked to sign, nothing is sent', lines.length === 0 && signers.length === 0, JSON.stringify(signers));
}
{
  let land; const landing = new Promise(r => { land = r; });
  const signers = [], lines = [];
  const E = load({ lines, getJSON: async () => ({ data: { status: 'open', timeout: 1, refund_to: A } }),
    sendSwap: async (who) => { signers.push(who); return { hash: 'BB'.repeat(32), wait: () => landing }; } });
  const btn = { dataset: { id: '9', lock: 'L9' }, disabled: false };
  const going = E.M.refund(btn); await flush();          // broadcast, waiting for the block
  const shown = Object.fromEntries((lines[0] || []).map(l => [l[0], l[1]]));
  ok('the confirmation names who the lock pays back and who signs: A and A', shown['Goes back to'] === A && shown['Signed by'] === A, JSON.stringify(shown));
  ok('A is asked to sign', signers.join() === A);
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  land({ height: '2' }); await going; await flush();
  const fin = w => JSON.parse(E.store.get('fw:tron:final:testnet:' + w) || '{}');
  ok('B opened after the broadcast: the refund is recorded under A', fin(A).L9 === 'refunded' && !fin(B).L9, JSON.stringify({ a: fin(A), b: fin(B) }));
}

group('#95 review 6: the refund confirmation shows the lock’s refund_to');
{
  const C = 'terra1' + 'c'.repeat(38);
  const signers = [], lines = [], dones = [];
  const E = load({ lines, getJSON: async () => ({ data: { status: 'open', timeout: 1, refund_to: C, sender: A } }),
    sendSwap: async (who) => { signers.push(who); return { hash: 'CC'.repeat(32), wait: async () => ({ height: '3' }) }; } });
  await E.M.refund({ dataset: { id: '11', lock: 'L11' }, disabled: false }); await flush();
  const shown = Object.fromEntries((lines[0] || []).map(l => [l[0], l[1]]));
  ok('A signs a lock whose refund_to is C: Goes back to C, Signed by A', shown['Goes back to'] === C && shown['Signed by'] === A, JSON.stringify(shown));
  ok('A signs', signers.join() === A);
}
{
  const lines = [], signers = [];
  const E = load({ lines, getJSON: async () => { throw new Error('timeout'); }, sendSwap: async w => { signers.push(w); return {}; } });
  await E.M.refund({ dataset: { id: '12', lock: 'L12' }, disabled: false }); await flush();
  ok('the lock cannot be read: no confirmation, nothing sent', lines.length === 0 && signers.length === 0);
}
{
  const lines = [];
  const E = load({ lines, getJSON: async () => ({ data: { status: 'open', timeout: 1 } }) });
  await E.M.refund({ dataset: { id: '13', lock: 'L13' }, disabled: false }); await flush();
  ok('a lock without refund_to: no confirmation either', lines.length === 0);
}
{
  const src2 = fs.readFileSync(path.resolve('assets/js/tron-swap.js'), 'utf8');
  ok('the completion message names refund_to too', /'The LUNC from lock #' \+ id \+ ' went back to ' \+ back/.test(src2));
}

group('#101 review: an old Nile sale is read on the contract it was made in');
{
  const OLD = 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1', NEW = 'TKeWhoPXSVtkcbYNGVevhk2zuQ72qj7j1j';
  const reads = [], cards = [];
  // paid on the first deploy; the browser never recorded it. A new sale, open on the new contract.
  const chain = { [OLD + ':OLDSALE']: 'claimed', [NEW + ':NEWSALE']: 'open' };
  const E = load({ getJSON: async () => ({ data: { status: 'claimed', timeout: 1 } }), notify: n => cards.push(n),
    lockState: async (net, id) => { reads.push(net.htlc + ':' + id); return chain[net.htlc + ':' + id] || 'none'; } });
  E.M.remember('OLDSALE', { id: '40', lunc: '1600000', usdt: '1400000' });                  // saved before sales kept their contract
  E.M.remember('NEWSALE', { id: '41', lunc: '1000000', usdt: '1000000', htlc: NEW });
  await E.M.followDeals(); await flush();
  const fin = JSON.parse(E.store.get('fw:tron:final:testnet:' + A) || '{}');
  ok('reopened: the old sale is found settled on the first deploy', fin.OLDSALE === 'claimed', JSON.stringify(fin) + ' ' + reads.join(' '));
  ok('and its completion card comes up', cards.some(c => c.key === 'tron:done:OLDSALE' && /1\.4 USDT/.test(c.text)));
  ok('the contract is kept with the sale', E.M.mineAll().OLDSALE.htlc === OLD);
  ok('the new sale is read on the new contract only, and is still in progress', reads.includes(NEW + ':NEWSALE') && !reads.includes(OLD + ':NEWSALE') && !fin.NEWSALE);
  reads.length = 0;
  E.M.remember('OLDSALE2', { id: '42', lunc: '1', usdt: '1', htlc: OLD });
  await E.M.followDeals(); await flush();
  ok('a sale that kept its contract is read there directly', reads.includes(OLD + ':OLDSALE2') && !reads.includes(NEW + ':OLDSALE2'), reads.join(' '));
}
ok('a sale answered from here keeps the contract', /offer_id: t\.offer_id, htlc: TRON\.htlc, tron_end: Number\(t\.terms\.timeout\) \|\| 0 \}, who\)/.test(src));

group('#86 item 2: the seller’s answer reads the solidified state');
for (const [solid, head, want] of [['open', 'open', 'open'], ['none', 'open', 'unconfirmed'], ['none', 'none', 'none'], ['claimed', 'claimed', 'claimed']]) {
  const reads = [];
  const E = load({ solidLockState: async () => { reads.push('solid'); return solid; }, lockState: async () => { reads.push('head'); return head; } });
  ok('solidified ' + solid + ', latest ' + head + ': ' + want, (await E.M.tronStateForAnswer('ab'.repeat(32))) === want && reads[0] === 'solid', reads.join(','));
}
ok('the answer check uses it', /state: stateAtClick, clockProblem/.test(src));

group('home card: my own offers apart from the market, for the wallet open now');
const EXP = () => Math.floor(Date.now() / 1000) + 3600;
const off = (maker, price, left, exp) => ({ id: maker + price, maker, price: String(price), live: true, min_lunc: '10000000', max_lunc: String(left), remaining_lunc: String(left), expires: exp === undefined ? EXP() : exp });
const homeOf = E => ({ mine: !E.P.el('xc-tron-deal').hidden, line: E.P.el('xc-tron-deal-t').textContent, n: E.P.el('xc-tron-live-n').textContent, price: E.P.el('xc-tron-price').textContent });
const takesNone = { takes: [], stats: {} };
{
  const book = { offers: [off(A, 38000000, 160000000), off(A, 39000000, 20000000), off(B, 40000000, 50000000)] };
  let down = false;
  const E = load({ api: async p => { if (p === '/tron/offers') { if (down) throw Object.assign(new Error('503'), { status: 503 }); return book; } return p === '/tron/policy' ? {} : takesNone; } });
  await E.M.homeMarket(true); await flush();
  let c = homeOf(E);
  ok('A: its two offers get their own line', c.mine && /Your 2 offers are live/.test(c.line));
  ok('the line sums what is left of them', /^180 LUNC/.test(E.P.el('xc-tron-deal-s').textContent), E.P.el('xc-tron-deal-s').textContent);
  ok('A: the market counts only B’s offer, at B’s price', c.n === '1' && c.price.startsWith('25,000'), JSON.stringify(c));
  E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); await flush();
  c = homeOf(E);
  ok('switch to B, at once: B’s own offer gets the line, not A’s two', c.mine && /Your offer is live/.test(c.line), JSON.stringify(c));
  ok('B: A’s two offers are the market, at A’s best price', c.n === '2' && c.price.startsWith('26,316'), JSON.stringify(c));
  down = true;
  await E.M.homeMarket(true); await flush();
  c = homeOf(E);
  ok('a refresh answered 503 leaves B’s figures in place', c.n === '2' && c.price.startsWith('26,316') && /Your offer is live/.test(c.line), JSON.stringify(c));
  E.S.ADDR = A; E.P.fire('frontier:wallet', { addr: A }); await flush();
  c = homeOf(E);
  ok('back to A: its line and B’s offer as the market again', /Your 2 offers are live/.test(c.line) && c.n === '1');
}
{
  const E2 = load({ api: async p => p === '/tron/offers' ? { offers: [off(A, 38000000, 20000000)] } : p === '/tron/policy' ? {} : takesNone });
  await E2.M.homeMarket(true); await flush();
  ok('only my offer on the market: my line, and no offers live for me to buy', !E2.P.el('xc-tron-deal').hidden && E2.P.el('xc-tron-live-n').textContent === '0' && E2.P.el('xc-tron-price').textContent === '—');
}

group('#100 review 2, case 1: a buyer waiting for A is never shown for B');
{
  const pending = { lock_id: 'ab'.repeat(32), status: 'pending', created: Math.floor(Date.now() / 1000), lunc: '10000000', usdt: '381', terms: { amount: '381' } };
  let downT = false;
  const E = load({ api: async p => {
    if (p === '/tron/offers') return { offers: [off(B, 40000000, 50000000)] };
    if (p.startsWith('/tron/takes?maker=')) { if (downT) throw new Error('503'); return p.includes(encodeURIComponent(A)) ? { takes: [pending], stats: {} } : takesNone; }
    return {};
  } });
  await E.M.homeMarket(true); await E.M.watchTakes(); await flush();
  let c = homeOf(E);
  ok('A: its buyer’s Answer prompt and badge', /A buyer is waiting for your answer/.test(c.line) && E.P.el('xc-tron-n').textContent === '1' && !E.P.el('xc-tron-n').hidden, JSON.stringify(c));
  E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); await flush();
  c = homeOf(E);
  ok('switch to B, at once: no prompt and no badge of A’s; B’s own offer shows', !/waiting for your answer/.test(c.line) && E.P.el('xc-tron-n').hidden && /Your offer is live/.test(c.line), JSON.stringify(c));
  downT = true;
  await E.M.watchTakes(); await flush();
  ok('B’s takes read answered 503: still nothing of A’s', !/waiting for your answer/.test(homeOf(E).line) && E.P.el('xc-tron-n').hidden);
  E.S.ADDR = A; E.P.fire('frontier:wallet', { addr: A }); await flush();
  ok('back to A: its prompt and badge come back with it', /A buyer is waiting for your answer/.test(homeOf(E).line) && !E.P.el('xc-tron-n').hidden);
}

group('#100 review 2, case 3: an older book never replaces a newer one');
{
  let release;
  const old = new Promise(r => { release = r; });
  let first = true;
  const newer = { offers: [off(A, 38000000, 20000000), off(A, 39000000, 20000000), off(B, 40000000, 50000000)] };
  const store = new Map();
  const E = load({ store, getJSON: async () => ({ balance: { amount: '1000000000' } }),
    api: async p => {
      if (p === '/tron/offers') { if (first) { first = false; return old; } return newer; }
      return p === '/tron/policy' ? {} : takesNone;
    } });
  const home = E.M.homeMarket(true);          // Home's read, answered late
  await flush();
  await E.M.load(); await flush();            // the Sell screen's read, answered first
  let c = homeOf(E);
  ok('the Sell read shows on Home at once: my two offers and one to buy', /Your 2 offers are live/.test(c.line) && c.n === '1', JSON.stringify(c));
  release({ offers: [] }); await home; await flush();
  c = homeOf(E);
  ok('the older, empty answer arriving after it changes nothing on Home', /Your 2 offers are live/.test(c.line) && c.n === '1', JSON.stringify(c));
  const kept = JSON.parse(store.get('fw:tron:home:testnet') || '{}');
  ok('nor in the kept copy', Array.isArray(kept.offers) && kept.offers.length === 3, JSON.stringify(kept).slice(0, 120));
}

group('#100 review 2, case 4: a kept offer past its expiry is not shown as live');
{
  const store = new Map();
  const soon = Math.floor(Date.now() / 1000) + 60;
  const E = load({ store, api: async p => p === '/tron/offers' ? { offers: [off(A, 38000000, 20000000, soon), off(B, 40000000, 50000000, soon)] } : p === '/tron/policy' ? {} : takesNone });
  await E.M.homeMarket(true); await flush();
  ok('while it lasts: my line', /Your offer is live/.test(homeOf(E).line));
  // a day later (less a minute, so the copy is still read), the service down
  const real = Date.now;
  Date.now = () => real() + 86340e3;
  try {
    const E2 = load({ store, api: async p => { if (p === '/tron/offers') throw new Error('503'); return p === '/tron/policy' ? {} : takesNone; } });
    await E2.M.homeMarket(true); await flush();
    const c = homeOf(E2);
    ok('reopened after expiry, service down: no "Your offer is live"', c.mine === false || !/offers? (is|are) live/.test(c.line), JSON.stringify(c));
    ok('and the expired offer of the other seller is not counted either', c.n === '0', JSON.stringify(c));
  } finally { Date.now = real; }
  // a copy written by the previous version: figures and offers without expiries
  const store2 = new Map([['fw:tron:home:testnet:' + A, JSON.stringify({ n: 1, best: '40000000', mine: [{ price: '38000000', remaining_lunc: '20000000' }] })],
    ['fw:tron:home:testnet', JSON.stringify({ at: Math.floor(Date.now() / 1000), offers: [{ maker: A, price: '38000000', remaining_lunc: '20000000' }] })]]);
  const E3 = load({ store: store2, api: async p => { if (p === '/tron/offers') throw new Error('503'); return p === '/tron/policy' ? {} : takesNone; } });
  await E3.M.homeMarket(true); await flush();
  ok('an older copy without expiries: nothing shown as live', !/offers? (is|are) live/.test(homeOf(E3).line));
  // the copy main keeps today: figures, no offers array (Pablo, #100)
  const store3 = new Map([['fw:tron:home:testnet', JSON.stringify({ at: Math.floor(Date.now() / 1000), n: 2, best: '40000000', min: '100000000', max: '500000000' })]]);
  const E4 = load({ store: store3, api: async p => { if (p === '/tron/offers') throw new Error('503'); return p === '/tron/policy' ? {} : takesNone; } });
  await E4.M.homeMarket(true); await flush();
  ok('the copy from before #100 counts as no copy: dashes, not 0 offers', homeOf(E4).n === '\u2014', JSON.stringify(homeOf(E4)));
}

group('#100 review 3: expiries and answer windows while the app stays open, reads failing');
{
  // Home open: my offer and one to buy, both ending in a minute; two minutes on, the read fails
  const t0 = Math.floor(Date.now() / 1000);
  let down = false, reads = 0;
  const E = load({ api: async p => {
    if (p === '/tron/offers') { reads++; if (down) throw Object.assign(new Error('503'), { status: 503 }); return { offers: [off(A, 38000000, 20000000, t0 + 60), off(B, 40000000, 50000000, t0 + 60)] }; }
    return p === '/tron/policy' ? {} : takesNone;
  } });
  await E.M.homeMarket(true); await flush();
  const before = reads;
  ok('while they last: my line and one offer to buy', homeOf(E).mine && /Your offer is live/.test(homeOf(E).line) && homeOf(E).n === '1', JSON.stringify(homeOf(E)));
  const real = Date.now;
  try {
    Date.now = () => real() + 130e3; down = true;
    await E.M.homeMarket(false); await flush();
    ok('the read was made, and it failed', reads === before + 1, String(reads - before));
    ok('past the expiry, read failed: no "Your offer is live"', !(homeOf(E).mine && /offers? (is|are) live/.test(homeOf(E).line)), JSON.stringify(homeOf(E)));
    ok('and nothing to buy is counted', homeOf(E).n === '0', JSON.stringify(homeOf(E)));
    Date.now = () => real() + 86400e3;
    await E.M.homeMarket(false); await flush();
    ok('the next day, still down: the same', !(homeOf(E).mine && /offers? (is|are) live/.test(homeOf(E).line)) && homeOf(E).n === '0');
  } finally { Date.now = real; }
}
{
  // a tick with no read due (30 s tick, last read under 2 min ago): the repaint alone drops them
  const t0 = Math.floor(Date.now() / 1000);
  let reads = 0;
  const E = load({ api: async p => { if (p === '/tron/offers') { reads++; return { offers: [off(A, 38000000, 20000000, t0 + 60), off(B, 40000000, 50000000, t0 + 60)] }; } return p === '/tron/policy' ? {} : takesNone; } });
  await E.M.homeMarket(true); await flush();
  const before = reads;
  const real = Date.now;
  try {
    Date.now = () => real() + 90e3;
    await E.M.homeMarket(false); await flush();
    ok('no read due: expired offers leave the card anyway', reads === before && !(homeOf(E).mine && /offers? (is|are) live/.test(homeOf(E).line)) && homeOf(E).n === '0', JSON.stringify(homeOf(E)));
  } finally { Date.now = real; }
}
{
  // A has a buyer waiting; switch away, the answer window closes, back to A with the takes read failing
  const pending = { lock_id: 'cd'.repeat(32), status: 'pending', created: Math.floor(Date.now() / 1000), lunc: '10000000', usdt: '381', terms: { amount: '381' } };
  let downT = false;
  const E = load({ api: async p => {
    if (p === '/tron/offers') return { offers: [] };
    if (p.startsWith('/tron/takes?maker=')) { if (downT) throw new Error('503'); return p.includes(encodeURIComponent(A)) ? { takes: [pending], stats: {} } : takesNone; }
    return {};
  } });
  await E.M.homeMarket(true); await E.M.watchTakes(); await flush();
  ok('A: Answer prompt and badge 1', homeOf(E).mine && /A buyer is waiting for your answer/.test(homeOf(E).line) && E.P.el('xc-tron-n').textContent === '1' && !E.P.el('xc-tron-n').hidden);
  E.S.ADDR = B; E.P.fire('frontier:wallet', { addr: B }); await flush();
  const real = Date.now;
  try {
    Date.now = () => real() + 901e3; downT = true;      // the 900 s answer window has closed
    E.S.ADDR = A; E.P.fire('frontier:wallet', { addr: A }); await flush();
    await E.M.watchTakes(); await flush();
    ok('back to A after the window, takes read 503: no badge', E.P.el('xc-tron-n').hidden, E.P.el('xc-tron-n').textContent);
    ok('and no Answer prompt', !(homeOf(E).mine && /waiting for your answer/.test(homeOf(E).line)), JSON.stringify(homeOf(E)));
  } finally { Date.now = real; }
}
{
  // the window closes while A stays open and reads fail: the 30 s repaint clears it
  const pending = { lock_id: 'ef'.repeat(32), status: 'pending', created: Math.floor(Date.now() / 1000), lunc: '10000000', usdt: '381', terms: { amount: '381' } };
  let downT = false;
  const E = load({ api: async p => {
    if (p === '/tron/offers') { if (downT) throw new Error('503'); return { offers: [] }; }
    if (p.startsWith('/tron/takes?maker=')) { if (downT) throw new Error('503'); return { takes: [pending], stats: {} }; }
    return {};
  } });
  await E.M.homeMarket(true); await E.M.watchTakes(); await flush();
  ok('A open: badge 1', E.P.el('xc-tron-n').textContent === '1');
  const real = Date.now;
  try {
    Date.now = () => real() + 901e3; downT = true;
    await E.M.watchTakes(); await E.M.homeMarket(false); await flush();
    ok('A still open, window closed, reads failing: badge and prompt gone', E.P.el('xc-tron-n').hidden && !(homeOf(E).mine && /waiting for your answer/.test(homeOf(E).line)));
  } finally { Date.now = real; }
}

group('the Terra node down (17 Dec 2026) does not take the Tron screen with it');
{
  let down = true;
  const offer = { id: 'of1', maker: A, maker_tron: 'TQ' + 'a'.repeat(32), price: '1000000', remaining_lunc: '5000000000', total_lunc: '5000000000',
    min_lunc: '1000000', max_lunc: '5000000000', expires: Math.floor(Date.now() / 1000) + 3600, live: true };
  const E = load({ say: true,
    getJSON: async url => { if (/\/balances\//.test(url) && down) throw new TypeError('Failed to fetch'); return /\/balances\//.test(url) ? { balance: { amount: '9000000000' } } : {}; },
    api: async p => p === '/tron/policy' ? {} : p.startsWith('/tron/takes') ? { takes: [], stats: {} } : { offers: [offer] } });
  await E.M.load(); await flush();
  ok('the balance read fails: the screen still loads, no "Could not load"', !/Could not load/.test(E.P.el('tr-status').textContent), E.P.el('tr-status').textContent);
  ok('the seller is told the balance is not read, and how to retry', /balance could not be read from rebel-2/.test(E.P.el('tr-status').textContent) && /refresh/.test(E.P.el('tr-status').textContent));
  ok('the balance line says so, not 0', E.P.el('tr-bal').textContent === 'not available right now', E.P.el('tr-bal').textContent);
  ok('the seller’s own live offer still shows', /data-offer="of1"/.test(E.P.el('tr-offers').innerHTML));
  E.P.el('tr-sell').value = '1000'; E.P.el('tr-get').value = '1';
  const f = E.M.readForm();
  ok('a new offer is refused while the balance is not known', f.errs.some(e => /could not be read, so no offer can be made/.test(e)), JSON.stringify(f.errs));
  await E.M.post().catch(() => {});
  ok('nothing signed for it', !E.consented.some(x => /htlc-offer-tron/.test(x)));
  down = false;
  await E.M.load(); await flush();
  ok('the node back: the balance shows and the notice goes', E.P.el('tr-bal').textContent === '9,000 LUNC' && E.P.el('tr-status').textContent === '', E.P.el('tr-bal').textContent + ' | ' + E.P.el('tr-status').textContent);
  ok('and the form no longer refuses for it', !E.M.readForm().errs.some(e => /could not be read/.test(e)));
}

group('#130 review: the USDT pause is said apart from the balance, and decides the publishing');
{
  let why = 'new USDT deals are paused for now; deals already started finish as usual', down = true, terra = { tax_bps: '0' };
  const E = load({ say: true, store: new Map([['fw:tron:addr:testnet:' + A, TA]]), terraPolicy: async () => terra,
    getJSON: async u => { if (!/\/balances\//.test(u)) return {}; if (down) throw new TypeError('Failed to fetch'); return { balance: { amount: '9000000000' } }; },
    api: async p => p === '/tron/policy' ? (why ? { paused: why } : {}) : p.startsWith('/tron/takes') ? { takes: [], stats: {} } : Object.assign({ offers: [] }, why ? { paused: why } : {}) });
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  const notice = () => E.P.el('tr-notice').textContent, status = () => E.P.el('tr-status').textContent;
  const publish = async () => { E.P.el('tr-sell').value = '1000'; E.P.el('tr-get').value = '1'; await E.M.post().catch(() => {}); return E.P.el('tr-msg').textContent; };
  await E.M.load(); await flush();
  ok('paused with the balance unread: both are said', notice() === 'New USDT swaps are paused for now. Swaps already started finish as usual.' && /balance could not be read/.test(status()), notice() + ' | ' + status());
  down = false; await E.M.load(); await flush();
  ok('the balance back: the pause stays', /^New USDT swaps are paused/.test(notice()) && status() === '', notice() + ' | ' + status());
  ok('publishing stops on it', /^New USDT swaps are paused/.test(await publish()) && !E.consented.length, E.P.el('tr-msg').textContent);
  why = ''; await E.M.load(); await flush();
  ok('trading resumed: the notice goes', notice() === '');
  terra = { tax_bps: '0', paused: 'GRAM maintenance while reviewing burn tax' };
  const m = await publish();
  ok('GRAM paused alone, whatever its words: publishing goes on to the confirmation', !/paused/.test(m), m);
  why = "the chain's burn tax is now 100 bps but this service is set for 150; new offers and takes are paused until it is updated";
  ok('a real tax change stops it', /burn tax changed/.test(await publish()), E.P.el('tr-msg').textContent);
}

group('#104 review: the balance is read again right before signing');
{
  let hold = false, release = null, sheet = null;
  const sigs = [], subs = [];
  const E = load({ say: true, store: new Map([['fw:tron:addr:testnet:' + A, TA]]),
    getJSON: async u => {
      if (!/\/balances\//.test(u)) return {};
      if (hold && !sigs.length) { await new Promise(r => { release = r; }); throw new TypeError('Failed to fetch'); }
      return { balance: { amount: '9000000000' } };
    },
    signArbitrary: async () => { sigs.push(1); return 'signed'; },
    api: async (p, body) => {
      if (p === '/tron/offers' && body) { subs.push(body); return { id: 'x' }; }
      return p === '/tron/policy' ? {} : p.startsWith('/tron/takes') ? { takes: [], stats: {} } : { offers: [] };
    },
    consent: async (t, lines, payload, run) => { await new Promise(r => { sheet = r; }); return run('m', () => {}); } });
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  await E.M.load(); await flush();
  const fill = () => { E.P.el('tr-sell').value = '1000'; E.P.el('tr-get').value = '1'; };
  // 1. the sheet opened on a good balance; a refresh then fails; confirmed after
  fill();
  let posting = E.M.post().catch(() => {}); await flush();
  ok('the confirmation is open on a balance that was read', typeof sheet === 'function', E.P.el('tr-msg').textContent);
  hold = true; const refresh = E.M.load(); await flush();
  if (release) release(); await refresh; await flush();
  ok('the refresh failed: "not available right now"', E.P.el('tr-bal').textContent === 'not available right now');
  if (sheet) sheet(); await posting; await flush();
  ok('confirmed after the failed read: zero signatures, zero submissions', sigs.length === 0 && subs.length === 0, sigs.length + '/' + subs.length);
  // 2. the sheet opened on a good balance; confirmed while a refresh is still reading
  hold = false; await E.M.load(); await flush(); sheet = null;
  fill();
  posting = E.M.post().catch(() => {}); await flush();
  hold = true; const refresh2 = E.M.load(); await flush();
  if (sheet) sheet(); await posting; await flush();
  ok('confirmed while the balance is being read: zero signatures, zero submissions', sigs.length === 0 && subs.length === 0, sigs.length + '/' + subs.length);
  // 3. a new confirmation asked for while the read is still pending
  sheet = null;
  fill();
  await E.M.post().catch(() => {}); await flush();
  ok('publishing during the refresh opens no confirmation', sheet === null && sigs.length === 0, String(sheet));
  if (release) release(); await refresh2; await flush();
  // 4. the node back: refresh, then the retry publishes once
  hold = false; await E.M.load(); await flush();
  fill();
  posting = E.M.post().catch(() => {}); await flush();
  if (sheet) sheet(); await posting; await flush();
  ok('after a good refresh the retry signs once and submits once', sigs.length === 1 && subs.length === 1, sigs.length + '/' + subs.length);
}

group('#104 review: another wallet opened while the policy loads');
{
  let holdPolicy = false, releaseP = null;
  const reads = [];
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const mk = (id, maker) => ({ id, maker, maker_tron: 'TQ' + 'a'.repeat(32), price: '1000000', remaining_lunc: '5000000000', total_lunc: '5000000000', min_lunc: '1000000', max_lunc: '5000000000', expires: exp, live: true });
  const E = load({ say: true,
    getJSON: async u => {
      if (!/\/balances\//.test(u)) return {};
      reads.push(u.includes(A) ? 'A' : 'B');
      if (u.includes(A)) throw new TypeError('Failed to fetch');
      return { balance: { amount: '7000000000' } };
    },
    api: async p => {
      if (p === '/tron/policy') { if (holdPolicy) { holdPolicy = false; await new Promise(r => { releaseP = r; }); } return {}; }
      return p.startsWith('/tron/takes') ? { takes: [], stats: {} } : { offers: [mk('ofA', A), mk('ofB', B)] };
    } });
  E.P.el('st-tron').classList.add('on');
  holdPolicy = true;
  const first = E.M.load(); await flush();                 // A's balance failed, the policy is pending
  E.S.ADDR = B; E.S.SAVED.addr = B;
  E.P.fire('frontier:wallet', { addr: B }); await flush();
  releaseP(); await first; await flush(); await flush();
  ok('B gets its own balance read', reads.join(',') === 'A,B', reads.join(','));
  ok('B\u2019s address replaces A\u2019s', E.P.el('tr-me').textContent === B.slice(0, 8) + '\u2026' + B.slice(-6), E.P.el('tr-me').textContent);
  ok('B\u2019s offers replace A\u2019s', /data-offer="ofB"/.test(E.P.el('tr-offers').innerHTML) && !/data-offer="ofA"/.test(E.P.el('tr-offers').innerHTML), E.P.el('tr-offers').innerHTML.slice(0, 80));
  ok('B\u2019s balance shows', E.P.el('tr-bal').textContent === '7,000 LUNC', E.P.el('tr-bal').textContent);
}

group('#104: an incomplete refresh cannot leave a previous balance available for signing');
{
  let amount = '9000000000', fail = '', hold = null, confirm = null;
  const reads = [], sheets = [], sigs = [], posts = [];
  const store = new Map([['fw:tron:addr:testnet:' + A, TA], ['fw:tron:addr:testnet:' + B, TB]]);
  const E = load({ store, say: true,
    getJSON: async u => {
      if (!u.includes('/balances/')) return {};
      reads.push(u.includes(A) ? 'A' : 'B');
      if (hold) await hold;
      return { balance: { amount } };
    },
    api: async (p, body) => {
      if (p === '/tron/offers' && body) { posts.push(body); return { id: 'posted' }; }
      if (fail && p.startsWith(fail)) throw new Error('503');
      if (p === '/tron/offers') return { offers: [off(A, 38000000, 20000000), off(B, 39000000, 20000000)] };
      return p === '/tron/policy' ? {} : takesNone;
    },
    consent: async (t, lines, payload, run) => {
      sheets.push(payload);
      if (confirm) await confirm;
      return run('m', () => {});
    },
    signArbitrary: async (m, who) => { sigs.push(who); return 'signed'; } });
  const el = E.P.el;
  const fill = () => { el('tr-sell').value = '1000'; el('tr-get').value = '1'; };
  el('st-tron').classList.add('on');
  await E.M.load(); await flush(); fill();
  let release;
  confirm = new Promise(r => { release = r; });
  const posting = E.M.post(); await flush();
  ok('the review opened with 9,000 LUNC and A’s offer', sheets.length === 1 && el('tr-bal').textContent === '9,000 LUNC' && el('tr-offers').innerHTML.includes(A));
  // The balance read succeeds with 1 LUNC. Only the takes endpoint is down.
  amount = '1000000'; fail = '/tron/takes';
  await E.M.load(); await flush();
  const blocked = () => el('tr-post').disabled && el('tr-max-btn').disabled;
  ok('the incomplete read clears the old balance and disables Max and Publish', el('tr-bal').textContent !== '9,000 LUNC' && blocked());
  release(); await posting; confirm = null;
  ok('the open review cannot sign or submit against the old balance', !sigs.length && !posts.length);
  const attempts = () => [sheets.length, sigs.length, posts.length].join('/');
  const beforeRetry = attempts();
  fill(); await E.M.post();
  ok('a new offer cannot reach review either', attempts() === beforeRetry);
  fail = ''; await E.M.load(); await flush();
  ok('the recovered read shows 1 LUNC and still refuses 1000', el('tr-bal').textContent === '1 LUNC' && el('tr-post').disabled);

  // A refresh is still pending when B opens. B’s own read fails.
  amount = '9000000000'; await E.M.load(); await flush();
  hold = new Promise(r => { release = r; });
  const pending = E.M.load(); await flush();
  E.S.ADDR = B; E.S.SAVED.addr = B; E.P.fire('frontier:wallet', { addr: B }); await flush();
  const noA = () => el('tr-bal').textContent !== '9,000 LUNC' && !el('tr-offers').innerHTML.includes(A) && !el('tr-book').innerHTML && blocked();
  ok('B sees nothing of A while A’s balance is still pending', noA());
  fail = '/tron/offers'; hold = null; release(); await pending; await flush();
  ok('B’s failed read cannot bring back A’s offer or balance', reads.slice(-2).join(',') === 'A,B' && noA());
  const beforeB = attempts();
  fill(); await E.M.post();
  ok('B cannot sign against A’s balance', attempts() === beforeB);
  fail = ''; amount = '7000000000'; await E.M.load(); await flush();
  ok('a full refresh gives B its own balance and offers', el('tr-bal').textContent === '7,000 LUNC' && el('tr-offers').innerHTML.includes(B) && !el('tr-post').disabled && !el('tr-max-btn').disabled);
  const nSigned = sigs.length, nPosted = posts.length;
  await E.M.post();
  ok('B can now sign and submit once', sigs.length === nSigned + 1 && sigs[nSigned] === B && posts.length === nPosted + 1);
}

group('the deal window: what the seller is told');
{
  const t0 = () => Math.floor(Date.now() / 1000), cards = [], gone = [];
  let solid = 'none', latest = 'open', view = null, chain = { status: 'open', timeout: t0() + 1200, refund_to: A };
  const take = { lock_id: 'W1', status: 'pending', created: t0() - 60, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: t0() + 9000 } };
  let takes = [take];
  const E = load({ api: async p => (p.startsWith('/tron/takes') ? { takes, stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => { if (!cards.some(c => c.key === n.key)) cards.push(n); }, dismiss: k => gone.push(...[].concat(k)),
    lockState: async () => latest, solidLockState: async () => { if (solid === 'down') throw new Error('503'); return solid; }, getJSON: async () => ({ data: chain }) });
  E.P.document.addEventListener('frontier:deals', e => { view = e.detail.list.find(v => v.key === 'sell:W1'); });
  const round = async () => { await E.M.watchTakes(); await flush(); };
  await E.M.loadPolicy();
  await round();
  ok('the block not final yet: a calm wait, the button off', view && view.title === 'The payment is being confirmed' && view.action.off && !view.note, JSON.stringify(view));
  ok('and the card does not say the money is there', cards.length === 1 && cards[0].title() === 'A new buyer: 2 USDT' && /is confirming the payment/.test(cards[0].text()), cards[0].title());
  // #136 review: each state in its own words, the button never on
  latest = 'none'; await round();
  ok('not on Tron: said so, no Confirm', view.title === 'The payment is not on Tron yet' && view.action.label === 'Check again');
  solid = 'down'; await round();
  ok('Tron does not answer: said so, no Confirm', view.title === 'The payment could not be checked yet' && view.action.label === 'Check again');
  ok('a look again by hand', await (async () => { solid = 'open'; view.action.run(); await flush(); await flush(); return view.action.label === 'Confirm' && !view.action.off; })(), JSON.stringify(view.action));
  ok('final: the button is on, the USDT is called locked, not paid', view.title === 'The buyer has locked the USDT for you' && view.live && view.step === 1);
  ok('the same card says it now', cards[0].title() === 'A buyer has locked 2 USDT for you' && cards.length === 1);
  take.created = t0() - 900 + 200; await round();
  ok('under five minutes: said once more, with the usable time', cards.length === 2 && cards[1].key === 'tron:soon:W1' && /^Only 1[34]\ds left$/.test(cards[1].title()), cards.map(c => c.key).join());
  // #136 review: the last minute, which the answer refuses
  for (const s of [59, 45, 30]) {
    take.created = t0() - 900 + s; await round();
    ok(s + ' s left: no Confirm, no reminder, the cards no longer apply', view.title === 'Too late to confirm' && !view.action && !view.live && cards.every(c => !c.valid()));
  }
  take.created = t0() - 100; await round();
  // answered from here
  E.M.remember('W1', { id: 9, lunc: take.lunc, usdt: '2000000', reported: true }); take.status = 'locked';
  await E.M.followDeals(); await flush();
  ok('answered: waiting for the buyer, no button', view.step === 2 && !view.action && view.timer.until === chain.timeout, JSON.stringify(view));
  chain = { status: 'open', timeout: t0() - 5, refund_to: A };
  await E.M.followDeals(); await flush();
  ok('not taken in time: a card and the button to take it back', view.tone === 'warn' && view.ask && view.action.label === 'Take the LUNC back' && cards.some(c => c.key === 'tron:unclaimed:W1'));
  const C = 'terra1' + 'c'.repeat(38);
  chain = { status: 'refunded', timeout: t0() - 5, refund_to: C };
  await E.M.followDeals(); await flush();
  const back = cards.find(c => c.key === 'tron:back:W1');
  ok('back at another address: the window and the card name it', view.title === 'Your LUNC is back' && !view.live && /named in the lock: terra1cc/.test(view.text) && /named in the lock: terra1cc/.test(back.text) && !/your Frontier/.test(view.text + back.text), view.text);
  ok('and the card before it is taken away', gone.includes('tron:unclaimed:W1'));
}
for (const st of ['refunded', 'claimed']) {
  const t = { lock_id: 'W3', status: 'pending', created: Math.floor(Date.now() / 1000) - 60, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: 0 } };
  let view = null; const cards = [];
  const E = load({ api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n), lockState: async () => st, solidLockState: async () => st });
  E.P.document.addEventListener('frontier:deals', e => { view = e.detail.list[0]; });
  await E.M.loadPolicy(); await E.M.watchTakes(); await flush();
  ok('the payment is ' + st + ': the reason, no button, no strip', view && !view.action && !view.live && (st === 'refunded' ? /went back to the buyer/ : /already closed/).test(view.title) && !cards[0].valid(), JSON.stringify(view));
}
{
  // #136 review: the window opens anywhere, so the balance is read when Confirm is pressed
  for (const [chainBal, last, opens] of [['5000000000', 0n, true], ['1', 5000000000n, false]]) {
    const said = [];
    const t = { lock_id: 'W4', status: 'pending', created: Math.floor(Date.now() / 1000) - 60, lunc: '1000000000', usdt: '2000000', hash: 'h', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: 0 } };
    const E = load({ say: true, getJSON: async u => (/balances/.test(u) ? { balance: { amount: chainBal } } : {}), consent: async () => { said.push('pin'); throw new Error('cancelled'); } });
    await E.M.loadPolicy(); E.M.setBal(last);
    await E.M.answerTake(t);
    ok(opens ? 'an old balance of 0, enough on the chain: the PIN sheet opens' : 'an old balance that is spent now: refused', said.length === (opens ? 1 : 0) && (opens || /You need/.test(E.P.el('tr-status').textContent)), E.P.el('tr-status').textContent);
  }
}

group('Home and the list say what the window says (#136 review 3)');
for (const [st, age, can, words] of [['open', 100, true, /Waiting for your answer/], ['refunded', 100, false, /went back to the buyer/], ['claimed', 100, false, /already closed/],
  ['open', 900 - 59, false, /Too late to confirm/], ['none', 100, false, /not on Tron yet/]]) {
  const t = { lock_id: 'W5', status: 'pending', created: Math.floor(Date.now() / 1000) - age, lunc: '1000000000', usdt: '250000000', offer_id: 'o', taker_terra: B, terms: { amount: '250000000', recipient: TA, timeout: 0 } };
  const E = load({ api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), lockState: async () => st, solidLockState: async () => st });
  E.P.el('st-tron').classList.add('on');
  await E.M.loadPolicy(); await E.M.watchTakes(); await flush();
  const home = E.P.el('xc-tron-deal').hidden ? '' : E.P.el('xc-tron-deal-t').textContent, list = E.P.el('tr-takes').innerHTML, name = st + ', ' + (900 - age) + ' s left';
  ok(name + ': home ' + (can ? 'invites' : 'does not invite') + ' to answer', /waiting for your answer/.test(home) === can && E.P.el('xc-tron-n').hidden === !can, home);
  ok(name + ': the list too, and says why', />Answer</.test(list) === can && words.test(list), list);
}
{
  // sent, its id not known yet: Check stays, whatever Tron says of the buyer's lock
  const t = { lock_id: 'W6', status: 'pending', created: Math.floor(Date.now() / 1000) - 850, lunc: '1000000000', usdt: '250000000', offer_id: 'o', taker_terra: B, terms: { amount: '250000000', recipient: TA, timeout: 0 } };
  const E = load({ api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), lockState: async () => 'refunded', solidLockState: async () => 'refunded' });
  E.P.el('st-tron').classList.add('on'); E.M.remember('W6', { tx: 'ABCDEF0123456789', lunc: t.lunc, usdt: t.usdt });
  await E.M.loadPolicy(); await E.M.watchTakes(); await flush();
  ok('a lock already sent keeps its Check', />Check</.test(E.P.el('tr-takes').innerHTML));
}
for (const other of [false, true]) {
  // the same with the buyer's lock open: nobody waits for that answer any more (#136 review 4)
  const mk = (id, age) => ({ lock_id: id, status: 'pending', created: Math.floor(Date.now() / 1000) - age, lunc: '1000000000', usdt: '250000000', offer_id: 'o', taker_terra: B, terms: { amount: '250000000', recipient: TA, timeout: 0 } });
  const t = mk('W6', 100), takes = other ? [t, mk('W7', 50)] : [t], cards = [], list = [];
  const E = load({ api: async p => (p.startsWith('/tron/takes') ? { takes, stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n), lockState: async () => 'open', solidLockState: async () => 'open' });
  E.P.document.addEventListener('frontier:deals', e => { list.splice(0, 9, ...e.detail.list); });
  const home = () => [E.P.el('xc-tron-n').hidden ? 0 : Number(E.P.el('xc-tron-n').textContent), E.P.el('xc-tron-deal-t').textContent, E.P.el('xc-tron-deal-go').textContent].join('|');
  await E.M.loadPolicy(); await E.M.watchTakes(); await flush();
  t.created = Math.floor(Date.now() / 1000) - 700; await E.M.watchTakes(); await flush();
  const shown = cards.filter(c => /:W6$/.test(c.key));
  ok('before it is sent: both reminders, and Home counts it' + (other ? ', two buyers' : ''), shown.length === 2 && shown.every(c => c.valid()) && home().startsWith(other ? '2|2 buyers' : '1|A buyer'), home());
  E.M.remember('W6', { tx: 'ABCDEF0123456789', lunc: t.lunc, usdt: t.usdt });
  ok('sent: the reminders on screen are over at once', shown.every(c => !c.valid()));
  await E.M.watchTakes(); await flush();
  ok(other ? 'Home counts the one that can still be confirmed' : 'Home asks for no answer: it says the lock is on its way, with Open', home() === (other ? '1|A buyer is waiting for your answer|Answer' : '0|Your LUNC is on its way|Open'), home());
  ok('no new reminder for it, and its window still has Check', cards.filter(c => /:W6$/.test(c.key)).length === 2 && list.find(v => v.key === 'sell:W6').action.label === 'Check');
}

group('counter-audit E04: the seller reads one amount, and where the LUNC goes');
{
  const lines = [], E = load({ say: true, lines, store: new Map([['fw:tron:addr:testnet:' + A, TA]]), usdtFor: REAL_USDT, getJSON: async u => (/\/balances\//.test(u) ? { balance: { amount: '9000000000000' } } : {}) });
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  await E.M.load(); await flush(); await E.M.loadPolicy();
  E.P.el('tr-sell').value = '6000001'; E.P.el('tr-get').value = '250'; E.P.el('tr-min').value = '';
  E.M.summary();
  const sum = E.P.el('tr-sum').innerHTML;
  await E.M.post().catch(() => {});
  const rows = Object.fromEntries(lines[0] || []);
  ok('E04-01: 6,000,001 LUNC for 250 USDT: form and review say the same 250.000002, what the signed rate pays', /250\.000002 USDT/.test(sum) && !/>250 USDT/.test(sum) && rows['You receive'] === '250.000002 USDT if all of it sells', sum + ' ' + JSON.stringify(rows));
  ok('E04-04: it is not called a maximum, and the rounding is said', !/up to/.test(rows['You receive']) && /each deal is rounded up/.test(rows.Rounding || ''), JSON.stringify(rows));
}
{
  const t0 = () => Math.floor(Date.now() / 1000), C = 'terra1' + 'c'.repeat(38);
  for (const [who, to, line, text, label] of [['this wallet', A, /can come back to you now/, /You can take it back now/, 'Take the LUNC back'], ['another address', C, /can go back to terra1cc.* now/, /It can go back to terra1cc.* now/, 'Send the LUNC back'],
    ['an address not read', undefined, /can go back now to the address named in the lock/, /It can go back now to the address named in the lock/, 'Send the LUNC back']]) {
    const t = { lock_id: 'R1', status: 'locked', terra_lock_id: 9, created: t0() - 2000, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: t0() + 4000 } };
    let view = null; const cards = [];
    const E = load({ api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n), getJSON: async () => ({ data: { status: 'open', timeout: t0() - 5, refund_to: to } }) });
    E.P.document.addEventListener('frontier:deals', e => { view = e.detail.list.find(v => v.key === 'sell:R1') || view; });
    await E.M.loadPolicy(); E.M.remember('R1', { id: 9, lunc: t.lunc, usdt: t.usdt, reported: true });
    await E.M.load(); await E.M.followDeals(); await flush(); E.M.drawTakes();
    const list = E.P.el('tr-takes').innerHTML, card = cards.find(c => c.key === 'tron:unclaimed:R1') || {};
    ok('E04-08: the refund pays ' + who + ': the list, the window and the card say so', line.test(list) && view && text.test(view.text) && view.action.label === label && text.test(card.text || ''), list.slice(0, 400) + ' ' + JSON.stringify(view && view.text));
  }
}

group('counter-audit E05: the last minute of the answer, to the second');
{
  let clock = Math.floor(Date.now() / 1000);
  const at = async (left, { fee = 0, review = 0, prepare = 0 } = {}) => {
    clock = Math.floor(Date.now() / 1000);
    const log = [];
    const t = { lock_id: 'M1', status: 'pending', created: clock - 900 + left, lunc: '1000000000', usdt: '2000000', hash: 'h', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: clock + 9000 } };
    const E = load({ say: true, now: () => clock, api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}),
      getJSON: async u => (/balances/.test(u) ? { balance: { amount: '5000000000000' } } : {}),
      feeFor: async () => { clock += fee; return null; },
      consent: async (a, b, c, run) => { log.push('review'); clock += review; return run('m', () => {}); },
      sendSwap: async (from, steps, m, net, memo, f, rec, last) => { clock += prepare; if (last) last(); log.push('signed'); throw new Error('stop'); } });
    await E.M.loadPolicy(); await E.M.watchTakes(); await flush();
    let offered = false; E.M.drawTakes(); offered = />Answer</.test(E.P.el('tr-takes').innerHTML);
    await E.M.answerTake(t).catch(() => {}); await flush();
    return { offered, log: log.join(), said: E.P.el('tr-status').textContent };
  };
  for (const [left, yes] of [[61, true], [60, true], [59, false]]) {
    const r = await at(left);
    ok('E05-03: ' + left + ' s left: the button ' + (yes ? 'is there and the lock is signed' : 'is not there, and nothing is signed'), r.offered === yes && /signed/.test(r.log) === yes, JSON.stringify(r));
  }
  let r = await at(61, { fee: 2 });
  ok('E05-09: the time runs out while the fee is worked out: no review', r.log === '' && /closing\. Nothing was locked/.test(r.said), JSON.stringify(r));
  r = await at(61, { review: 2 });
  ok('the review left open too long: nothing signed', r.log === 'review' && /Nothing was locked/.test(r.said), JSON.stringify(r));
  for (const s of [1, 2, 3]) {
    r = await at(61, { prepare: s });
    ok('E05-05: ' + s + ' s to prepare the transaction, from 61 s: ' + (s === 1 ? 'signed' : 'nothing signed'), r.log === (s === 1 ? 'review,signed' : 'review') , JSON.stringify(r));
  }
}

group('counter-audit E08: the seller\u2019s side');
{
  const t0 = () => Math.floor(Date.now() / 1000);
  // E08-04
  let head = 'claimed', solid = 'open', view = null, skip = 0; const cards = [];
  const t = { lock_id: 'Z1', status: 'locked', terra_lock_id: 9, created: t0() - 300, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: t0() + 4000 } };
  const E = load({ now: () => t0() + skip, api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n), lockState: async () => head,
    solidLockState: async () => { if (solid === 'down') throw new Error('503'); return solid; }, getJSON: async () => ({ data: { status: 'claimed', timeout: t0() + 900, refund_to: A } }) });
  E.P.document.addEventListener('frontier:deals', e => { view = e.detail.list.find(v => v.key === 'sell:Z1') || view; });
  await E.M.loadPolicy(); E.M.remember('Z1', { id: 9, lunc: t.lunc, usdt: t.usdt, reported: true });
  await E.M.load(); await flush();
  for (const s of ['open', 'down']) {
    solid = s; await E.M.followDeals(); await flush();
    ok('E08-04: paid in the latest block, the final one ' + s + ': being confirmed, no receipt', view.live && /was released\. Tron is confirming it/.test(view.text) && !cards.some(c => c.key === 'tron:done:Z1'), JSON.stringify(view));
  }
  head = 'open'; await E.M.followDeals(); await flush();
  ok('E08-04: the block was replaced: on its way, still followed', view.live && /on its way/.test(view.text), view.text);
  // the relayer does not come: the way without it, ten minutes after the buyer's claim
  const card = async s => { skip = s; await E.M.followDeals(); await E.M.load(); await flush(); return E.P.el('tr-takes').innerHTML; };
  ok('nine minutes on: the relayer still has its time, no link', !/claim-usdt/.test(await card(540)));
  ok('eleven minutes on: "Claim it yourself", for this lock and this network', /<a [^>]*href="claim-usdt\.html\?net=testnet&lock=9">Claim it yourself</.test(await card(660)), await card(660));
  head = 'claimed';
  ok('released meanwhile: no link', !/claim-usdt/.test(await card(700)));
  head = solid = 'claimed'; await E.M.followDeals(); await flush();
  ok('E08-04: final: the USDT is yours', view.title === 'The USDT is yours' && cards.some(c => c.key === 'tron:done:Z1'), view.title);
}
{
  // the offers of an open screen are read again by themselves
  const T0 = Math.floor(Date.now() / 1000), of = (id, over) => Object.assign({ id, maker: B, price: '100000000', min_lunc: '1000000', max_lunc: '1000000000', total_lunc: '1000000000', remaining_lunc: '1000000000', expires: T0 + 5000, live: true, maker_tron: TA }, over);
  let offers = [of('o1'), of('m1', { maker: A })], bal = '5000000000', down = false, balDown = false, gate = null, skip = 0, reads = 0, sold = [], owed = '1000000000';
  const E = load({ committed: async maker => ({ maker, committed_lunc: owed }), now: () => T0 + skip, api: async p => { if (p === '/tron/offers') { reads++; const v = offers; if (gate) await gate; if (down) throw new Error('503'); return { offers: v }; } return p.startsWith('/tron/takes') ? { takes: sold, stats: {} } : {}; },
    getJSON: async () => { if (balDown) throw new Error('down'); return { balance: { amount: bal } }; } });
  const on = E.P.el('st-tron').classList, v = () => { const x = E.M.view(); return [x.book, x.mine, x.BAL, x.COMMIT].join('|'); };
  await E.M.loadPolicy(); on.add('on'); await E.M.load(); await flush();
  ok('the list as it was read on entering', v() === 'o1,m1|m1|5000000000|1000000000', v());
  offers = [of('o2'), of('m1', { maker: A, remaining_lunc: '400000000' })]; bal = '4400000000'; owed = '400000000'; sold = [{ lock_id: 'S', offer_id: 'm1', status: 'locked', lunc: '600000000', usdt: '1', created: T0 }]; await E.M.bookTick();
  ok('half a minute later: the new one is there, the sold one is not, mine has what is left', v() === 'o2,m1|m1|4400000000|400000000' && /data-id="o2">Buy</.test(E.P.el('tr-book').innerHTML) && !/o1/.test(E.P.el('tr-book').innerHTML), v());
  offers = [of('o2')]; balDown = true; const was = E.M.available(); await E.M.bookTick();
  ok('mine sold and the balance not read: no LUNC is freed on the old balance', E.M.available() === was && E.M.view().mine === '', String(E.M.available()) + ' ' + was); balDown = false;
  down = true; skip = 4000; await E.M.bookTick(); ok('a failed read keeps the list', E.M.view().book === 'o2');
  skip = 5000; await E.M.bookTick(); ok('...without an offer past its end', E.M.view().book === ''); down = false; skip = 0;
  let free; gate = new Promise(r => { free = r; }); offers = [of('late')]; const slow = E.M.bookTick(); await flush(); gate = null; offers = [of('new')]; await E.M.load(); await flush(); free(); await slow;
  ok('an answer that comes after a newer load is dropped', E.M.view().book === 'new', E.M.view().book);
  gate = new Promise(r => { free = r; }); offers = [of('late')]; const other = E.M.bookTick(); await flush(); E.S.ADDR = B; free(); await other; gate = null;
  ok('...and one for another wallet', E.M.view().book === 'new'); E.S.ADDR = A;
  const n = reads; on.remove('on'); await E.M.bookTick(); on.add('on'); E.P.document.hidden = true; await E.M.bookTick(); E.P.document.hidden = false;
  ok('not read with the screen closed or the page out of view', reads === n);
}
{
  // #146 review: what the seller can still offer, and a first load that failed
  const T0 = Math.floor(Date.now() / 1000), L = n => String(n * 1000000);
  const market = (o = {}) => {
    const w = { offers: [], one: {}, takes: [], owed: '0', bal: L(5400000), fail: {}, gate: {}, asked: [], say: true };
    const hit = async (k, v) => { w.asked.push(k); const g = w.gate[k]; const val = v(); if (g) await g; if (w.fail[k]) throw Object.assign(new Error('503'), { status: 503 }); return val; };
    w.E = load(Object.assign({ say: true, committed: async maker => hit('owed', () => ({ maker, committed_lunc: maker === A ? w.owed : '0' })), api: async p => {
      if (p === '/tron/policy') return w.rules ? w.rules() : o.rules ? o.rules() : {};
      if (p === '/tron/offers') return hit('book', () => ({ offers: w.offers }));
      if (p.startsWith('/tron/takes')) return hit('takes', () => ({ takes: w.takes, stats: {} }));
      if (p.startsWith('/tron/offers/')) { const id = p.split('/')[3]; return hit('one', () => { if (!w.one[id]) throw Object.assign(new Error('no such offer'), { status: 404 }); return w.one[id]; }); }
      return {}; }, getJSON: async u => (/balances/.test(u) ? hit('bal', () => ({ balance: { amount: w.bal } })) : {}) }, o));
    w.on = async () => { await w.E.M.loadPolicy(); w.E.P.el('st-tron').classList.add('on'); await w.E.M.load(); await flush(); };
    w.tick = async () => { await w.E.M.bookTick(); await flush(); return w.max(); };
    w.max = () => { const a = w.E.M.available(); return a === null ? null : Number(a / 1000000n); };
    return w;
  };
  const mine = over => Object.assign({ id: 'm', maker: A, maker_tron: TA, price: '100000000', min_lunc: L(2500000), max_lunc: L(3000000), total_lunc: L(3000000), remaining_lunc: L(3000000), expires: T0 + 9000, live: true, maker_stats: {} }, over);
  const take = st => ({ lock_id: 'K', offer_id: 'm', status: st, lunc: L(2600000), usdt: '1', created: T0, terms: { amount: '1', recipient: TA, timeout: T0 + 9000 } });
  let w = market(), free; w.offers = [mine()]; w.owed = L(3000000); await w.on();
  ok('5,400,000 LUNC, 3,000,000 committed, 100 for gas: 2,399,900 left to offer', w.max() === 2399900, String(w.max()));
  ok('the count is asked for before the balance and after it', w.asked.filter(k => k === 'owed' || k === 'bal').join() === 'owed,bal,owed', w.asked.join());
  // something changes between the two: the larger count holds, so never too much
  for (const [what, from, to, bal] of [['a buyer is answered', 3000000, 400000, 2800000], ['an offer is published elsewhere, LUNC come in', 0, 1000000, 5700000]]) {
    const m = market(); m.owed = L(from); await m.on(); m.gate.bal = new Promise(r => { free = r; }); m.bal = L(bal);
    const t = m.E.M.bookTick(); await flush(); m.owed = L(to); free(); await t; m.gate = {};
    ok(what + ' between the reads: not more than there is', m.max() <= bal - Math.max(from, to) - 100 || m.max() === 0, String(m.max()));
    ok('...exact with the next one', await m.tick() === bal - to - 100, String(m.max()));
  }
  // a buyer takes 2,600,000 and is answered: the row leaves the book, its rest of 400,000 still counts
  w.offers = []; w.takes = [take('locked')]; w.owed = L(400000); w.bal = L(2800000);
  w.gate.owed = new Promise(r => { free = r; }); w.asked = []; const slow = w.E.M.bookTick(); await flush();
  ok('while the count is awaited nothing moves, and the balance is not asked for', w.max() === 2399900 && !w.asked.includes('bal')); free(); await slow; w.gate = {};
  ok('both read: the rest still counts', w.max() === 2399900 && w.E.M.view().mine === '', String(w.max()));
  // #146 review 2, case 1: the same on a device that never saw the offer
  const again = market(); again.takes = [take('locked')]; again.owed = L(400000); again.bal = L(2800000); await again.on();
  ok('#146 review 2: a device that knows nothing of the offer: 2,399,900 as well', again.max() === 2399900, String(again.max()));
  // case 2: 1,000,000 offered elsewhere and the balance up, one of the two unread
  for (const what of ['owed', 'bal']) {
    w = market(); await w.on(); const before = w.max();
    w.owed = L(1000000); w.bal = L(5700000); w.fail[what] = true;
    ok('#146 review 2: ' + (what === 'owed' ? 'the count' : 'the balance') + ' not read: the last two stay together', before === 5399900 && await w.tick() === before && w.E.M.view().BAL === 5400000000000n, String(w.max()));
    w.fail = {}; ok('...and both move together', await w.tick() === 4699900 && w.E.M.view().BAL === 5700000000000n, String(w.max()));
  }
  // #146 review 3: read A has its figures, its list of offers comes late; read B publishes and is done before
  for (const order of ['A last', 'B last']) for (const bList of [true, false]) {
    w = market(); await w.on();
    const lists = [], base = w.E.M.view; let nth = 0;
    w.gate.book = new Promise(r => { lists.push(r); }); const a = w.E.M.bookTick(); await flush();
    const freeA = lists[0]; ok('#146 review 3: A counted, its offers awaited', w.max() === 5399900);
    if (!bList) w.fail.book = true;
    w.gate.book = order === 'B last' ? new Promise(r => { lists.push(r); }) : null; w.offers = [mine()]; w.owed = L(3000000);
    const b = w.E.M.bookTick(); await flush(); const mid = w.max(); w.fail = {};
    if (order === 'A last') { await b; freeA(); await a; } else { freeA(); await a; await flush(); lists[1](); await b; } await flush();
    ok('...' + order + (bList ? '' : ', the list of B failed') + ': Max stays at what B read', mid === 2399900 && w.max() === 2399900, mid + ' ' + w.max());
  }
  // the figures of A come after those of B
  { w = market(); await w.on(); w.gate.bal = new Promise(r => { free = r; }); const a = w.E.M.bookTick(); await flush(); w.gate = {}; w.owed = L(3000000); w.offers = [mine()]; await w.tick();
    w.owed = '0'; free(); await a; await flush(); ok('...the older figures themselves late: not taken', w.max() === 2399900, String(w.max())); }
  // a confirmation left open while this happens: judged by B
  { let goOn, wait; const signed = [];
    w = market({ store: new Map([['fw:tron:addr:testnet:' + A, TA]]), signArbitrary: async () => { signed.push(1); return 'signed'; }, consent: async (t, l, p, run) => { wait = new Promise(r => { goOn = r; }); await wait; return run('m', () => {}); } });
    await w.on(); await w.E.M.checkAddr(); w.E.P.el('tr-sell').value = '2600000'; w.E.P.el('tr-get').value = '104'; w.gate.book = new Promise(r => { free = r; }); const a = w.E.M.bookTick(); await flush(); w.gate = {};
    const p = w.E.M.post(); await flush(); await flush(); const open = !!goOn; w.owed = L(3000000); w.offers = [mine()]; await w.tick(); free(); await a; await flush(); if (goOn) goOn(); await p.catch(() => {}); await flush();
    ok('...an open confirmation for 2,600,000: refused, nothing is signed', open && !signed.length && w.max() === 2399900, JSON.stringify([open, signed.length, w.max(), w.E.P.el('tr-msg').textContent])); }
  // #146 review 4: count and balance there, the burn tax not
  { let down = true; w = market({ terraPolicy: async () => { if (down) throw new Error('503'); return { paused: false, tax_bps: '50' }; } }); w.rules = () => ({ raw: {} }); await w.on();
    w.E.P.el('tr-sell').value = '5390000'; w.E.P.el('tr-get').value = '240'; w.E.M.summary();
    ok('#146 review 4: the burn tax not read: no Max, no Publish', w.max() === null && w.E.P.el('tr-max-btn').disabled && w.E.P.el('tr-post').disabled, String(w.max()));
    await w.E.M.post(); ok('...pressed all the same: nothing to sign', !w.E.consented.length);
    down = false; await w.tick(); w.E.M.summary(); ok('...the next read has it: the limit is after the tax', Math.abs(w.max() - 5372900.5) < 1 && /You can offer up to/.test(w.E.P.el('tr-msg').textContent), w.max() + ' ' + w.E.P.el('tr-msg').textContent); }
  // #146 review 5: the rules change, or cannot be read, while the sheet is open
  for (const [what, then, why, signs] of [['a pause', () => ({ paused: 'closed for a test' }), /closed for a test/, 0], ['a higher tax', () => ({ tax_bps: 100 }), /you can offer up to 5,345,901 LUNC now/, 0],
    ['no answer', () => { throw new Error('503'); }, /could not be read, so this offer was not published/, 0],
    ['an empty answer', () => ({ raw: {} }), /^Not published: .*burn tax/, 0], ['nothing', () => ({ raw: null }), /^Not published: /, 0], ['a tax in words', () => ({ tax_bps: '50' }), /^Not published: .*burn tax/, 0],
    ['a tax out of bounds', () => ({ tax_bps: 301 }), /^Not published: .*burn tax/, 0], ['another fee', () => ({ tax_bps: 50, fee_bps: 9 }), /^Not published: .*another Delfos fee/, 0], ['the same rules', () => ({ tax_bps: 50 }), /^$/, 1]]) {
    let goOn, open = false, said = ''; const signed = [];
    w = market({ rules: () => ({ tax_bps: 50 }), pinTronPolicy: (a, b, r) => { if (r.fee_bps !== undefined && r.fee_bps !== 30) throw new Error('the offers service asks another Delfos fee than this wallet trusts'); return { answer_window_sec: 900, min_deal: null, max_deal: null }; }, store: new Map([['fw:tron:addr:testnet:' + A, TA]]), terraPolicy: async () => ({ paused: false, tax_bps: '50' }), signArbitrary: async () => { signed.push(1); throw new Error('signer'); },
      consent: async (t, l, p, run) => { open = true; await new Promise(r => { goOn = r; }); try { return await run('m', () => {}); } catch (e) { said = e.message; throw e; } } });
    await w.on(); await w.E.M.checkAddr(); w.E.P.el('tr-sell').value = '5370000'; w.E.P.el('tr-get').value = '240';
    const p = w.E.M.post(); await flush(); await flush(); w.rules = then; if (goOn) goOn(); await p.catch(() => {}); await flush();
    ok('#146 review 5: the sheet open, then ' + what + ': ' + (signs ? 'it goes to the signature' : 'nothing is signed'), open && signed.length === signs && (signs ? said === 'signer' : why.test(said)), JSON.stringify([open, signed.length, said, w.E.P.el('tr-msg').textContent]));
  }
  // never read: nothing to go by
  for (const bad of ['503', 'other', 'text']) {
    w = market(bad === '503' ? {} : { committed: async maker => (bad === 'other' ? { maker: B, committed_lunc: '0' } : { maker, committed_lunc: 'x' }) }); if (bad === '503') w.fail.owed = true;
    w.offers = [mine({ id: 'x1', maker: B })]; await w.on(); w.E.P.el('tr-sell').value = '6000000'; w.E.P.el('tr-get').value = '240'; w.E.P.el('tr-addr').value = TA; await w.E.M.checkAddr(); w.E.M.summary();
    ok('the count ' + (bad === '503' ? 'cannot be read' : 'is not an answer for this wallet (' + bad + ')') + ': no Max, no Publish, and it says why', w.max() === null && w.E.P.el('tr-max-btn').disabled && w.E.P.el('tr-post').disabled && /could not be read, so no offer can be published yet/.test(w.E.P.el('tr-msg').textContent) && w.E.M.view().book === 'x1', w.E.P.el('tr-msg').textContent);
    await w.E.M.post(); ok('...pressed all the same: nothing to sign', !w.E.consented.length);
    if (bad === '503') { w.fail = {}; await w.tick(); w.E.M.summary(); ok('...until it is read: the form is judged against it', w.max() === 5399900 && /You can offer up to/.test(w.E.P.el('tr-msg').textContent), w.E.P.el('tr-msg').textContent); }
  }
  // the first load fails
  for (const what of ['book', 'takes']) {
    w = market(); w.offers = [mine({ id: 'x1', maker: B }), mine({ id: 'x2', maker: B })]; w.fail[what] = true; await w.on();
    const st = () => w.E.P.el('tr-status').textContent; const bad = /Could not load/.test(st()) && w.E.M.view().book === '';
    await w.tick(); w.fail = {}; await w.tick();
    ok('the first read of the ' + what + ' fails: the next tick loads the screen', bad && w.E.M.view().book === 'x1,x2' && w.max() === 5399900 && st() === '', st() + ' ' + w.E.M.view().book);
  }
  w = market(); w.fail.book = true; await w.on(); w.fail = {}; w.offers = [mine()]; w.gate.book = new Promise(r => { free = r; }); const rec = w.E.M.bookTick(); await flush();
  w.E.S.ADDR = B; w.gate = {}; w.bal = L(700); free(); await rec; await flush(); await flush();
  ok('another wallet opened while it recovers: that wallet\u2019s own figures', w.E.M.view().mine === '' && w.E.M.view().BAL === 700000000n && w.max() === 600, JSON.stringify([w.max(), String(w.E.M.view().BAL)]));
  // the balance alone was down
  w = market(); w.fail.bal = true; await w.on(); const warned = /balance could not be read/.test(w.E.P.el('tr-status').textContent); w.fail = {}; await w.tick();
  ok('the balance is back: its warning goes', warned && w.max() === 5399900 && w.E.P.el('tr-status').textContent === '', w.E.P.el('tr-status').textContent);
}
{
  // #144 review, point 2: the seller's own way to the USDT stays in reach
  const T0 = Math.floor(Date.now() / 1000), END = T0 + 9000, iso = s => new Date(s * 1000).toISOString();
  const t = { lock_id: 'Z2', status: 'locked', terra_lock_id: 9, created: T0 - 300, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: END } };
  const world = ({ mined = null, store, own = true, terraEnd = T0 + 5000 } = {}) => {
    const w = { at: T0, worker: true, searches: 0, mined };
    w.E = load({ store, now: () => w.at, lockState: async () => 'open', api: async p => { if (!w.worker) throw new Error('503'); return p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}; },
      getJSON: async u => { if (!/\/txs\?query=/.test(u)) return { data: { status: 'claimed', timeout: terraEnd, refund_to: A } };
        w.searches++; if (!w.mined) throw new Error('no index'); return { tx_responses: [{ code: 0, timestamp: iso(w.mined) }] }; } });
    if (own) w.E.M.remember('Z2', { id: 9, lunc: t.lunc, usdt: t.usdt, tron_end: END, reported: true });
    w.E.P.el('st-tron').classList.add('on');
    w.cycle = async s => { w.at = T0 + s; await w.E.M.watchTakes(); await flush(); await w.E.M.watchTakes(); await flush(); return /claim-usdt/.test(w.E.P.el('tr-takes').innerHTML); };
    return w;
  };
  let w = world(), store;
  await w.cycle(0);
  ok('the first observation is kept per network, wallet and deal', JSON.parse(w.E.store.get('fw:tron:claims:testnet:' + A)).Z2.at === T0);
  store = w.E.store; w = world({ store });
  ok('a reload does not start the wait again', !(await w.cycle(590)) && await w.cycle(610));
  w = world(); await w.cycle(0); w.worker = false;
  ok('the offers service away after that: the link still comes, from the chains', !(await w.cycle(590)) && await w.cycle(610));
  w = world({ store }); w.worker = false;
  ok('...also when it is away from the start', await w.cycle(610));
  w = world({ mined: T0 - 700 });
  ok('a late first visit: the claim\u2019s own block time counts, the link is there at once', await w.cycle(0));
  const n = w.searches; await w.cycle(120);
  ok('...and is not searched for again', n === 1 && w.searches === 1, n + ' ' + w.searches);
  w = world({ terraEnd: T0 - 900 });
  ok('no block time: the claim is at least as old as the end of the Terra lock', await w.cycle(0));
  w = world(); await w.cycle(0); w.mined = T0 - 500;
  ok('a block time that comes later replaces the first observation', await w.cycle(120));
  w = world(); await w.cycle(0);
  ok('exactly 180 s before the Tron lock\u2019s end: still there, as on the page', await w.cycle(8820));
  ok('179 s, 100 s, and after the end: gone', !(await w.cycle(8821)) && !(await w.cycle(8900)) && !(await w.cycle(9100)));
  ok('...without a date of 1970 or one gone by', !/gives it until/.test(w.E.P.el('tr-takes').innerHTML) && /tell the Delfos team/.test(w.E.P.el('tr-takes').innerHTML));
  store = w.E.store; w = world({ store }); w.worker = false;
  ok('the cut-off holds without the offers service, from what was kept here', !(await w.cycle(8900)));
  // #144 review 2: the answer went through, and the service is away before its next list
  { const row = Object.assign({}, t, { status: 'pending', terra_lock_id: null });
    const cycles = async (claimed, secs) => {
      const w = world({ own: false }), st = { terra: 'open' };
      w.E = load({ now: () => w.at, lockState: async () => 'open', api: async p => { if (!w.worker) throw new Error('503'); return p.startsWith('/tron/takes') ? { takes: [row], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}; },
        getJSON: async u => { if (/\/txs\?query=/.test(u)) throw new Error('no index'); return { data: { status: st.terra, timeout: T0 + 5000, refund_to: A } }; } });
      w.E.P.el('st-tron').classList.add('on');
      await w.cycle(0);
      w.E.M.remember('Z2', { id: 9, tx: 'AB', lunc: t.lunc, usdt: t.usdt, tron_end: END, reported: true }); w.worker = false;
      await w.cycle(15); st.terra = 'claimed'; let link = false;
      for (let s = claimed; s <= claimed + secs; s += 15) link = await w.cycle(s);
      return { link, html: w.E.P.el('tr-takes').innerHTML, w };
    };
    let r = await cycles(30, 540); ok('a stale row of the service: the claim on Terra goes first, no "Report"', !/>Report</.test(r.html) && /The buyer claimed the LUNC/.test(r.html) && !r.link, r.html.slice(0, 300));
    r = await cycles(30, 630); ok('...and the link comes after ten minutes, without a reload', r.link && !/>Report</.test(r.html));
    ok('...once: the deal has one row', (r.html.match(/data-lock="Z2"/g) || []).length === 1);
    ok('...with the same cut-off', await r.w.cycle(8820) && !(await r.w.cycle(8821))); }
  const { ROOM } = await import(pathToFileURL(path.resolve('assets/js/usdt-claim.js')).href);
  ok('one cut-off for the link and the page', ROOM === 180 && /SELF_CLAIM_ROOM = 180;/.test(src));
}
{
  // E08-06 and E08-11: three buyers, and what the click finds
  const t0 = () => Math.floor(Date.now() / 1000), on = { X1: 'unread', X2: 'unconfirmed', X3: 'none' }, cards = [];
  const mk = id => ({ lock_id: id, status: 'pending', created: t0() - 60, lunc: '1000000000', usdt: '2000000', hash: 'h', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: t0() + 9000 } });
  const list = ['X1', 'X2', 'X3'].map(mk); let views = {};
  const state = async (id, final) => { const s = on[id]; if (s === 'unread') throw new Error('Tron could not be read (503)'); return s === 'unconfirmed' ? (final ? 'none' : 'open') : s; };
  const E = load({ say: true, api: async p => (p.startsWith('/tron/takes') ? { takes: list, stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n), lockState: async (n, id) => state(id), solidLockState: async (n, id) => state(id, true),
    checkTronTake: async (env, t) => { const s = await env.state(t.lock_id).catch(e => e.message); return { problems: s === 'open' ? [] : ['the Tron lock is ' + s], timeout: 0 }; } });
  E.P.document.addEventListener('frontier:deals', e => { views = Object.fromEntries(e.detail.list.map(v => [v.key, v])); });
  await E.M.loadPolicy(); await E.M.watchTakes(); await flush();
  const said = cards.filter(c => /^tron:take:/.test(c.key)).map(c => c.text());
  ok('E08-11: three states, three cards, none says the money is there', new Set(said).size === 3 && /could not be checked/.test(said[0]) && /is confirming/.test(said[1]) && /not on Tron yet/.test(said[2]), said.join(' | '));
  on.X1 = 'open'; await E.M.watchTakes(); await flush();
  ok('open: Confirm', views['sell:X1'].action.label === 'Confirm' && !views['sell:X1'].action.off);
  for (const [s, title] of [['unread', 'The payment could not be checked yet'], ['refunded', 'The payment went back to the buyer'], ['claimed', 'This payment is already closed on Tron']]) {
    on.X1 = 'open'; await E.M.answerTake(list[0]).catch(() => {}); on.X1 = s;
    await E.M.answerTake(list[0]); await flush();
    const row = E.P.el('tr-takes').innerHTML.split('data-lock="X1"')[1] || '';
    ok('E08-06: ' + s + ' at the click: the window and the list say it, no Confirm', views['sell:X1'].title === title && (views['sell:X1'].action || {}).label !== 'Confirm' && !/>Answer</.test(row.split('data-lock="X2"')[0]), views['sell:X1'].title + ' ' + row.slice(0, 300));
  }
}

group('#137 review 2: the review shows the amount the form shows, after every wait');
for (const wait of ['the terms', 'the rules']) for (const c of [
  { what: 'nothing changed', opens: '250' },
  { what: 'the price ran out', change: st => { st.ok = false; } },
  { what: 'a new price came', change: async (st, E) => { st.lunc = 0.00005; await E.M.loadMarket(); } },
  { what: 'the price ran out, the amount typed by hand', hand: '330', opens: '330', change: st => { st.ok = false; } },
  { what: 'a new price came, the amount typed by hand', hand: '330', opens: '330', change: async (st, E) => { st.lunc = 0.00005; await E.M.loadMarket(); } },
  { what: 'the total was changed', change: (st, E) => { E.P.el('tr-sell').value = '6000000'; } }]) {
  const st = { ok: true, lunc: 0.00004 }, lines = [];
  let E, armed = false;
  const during = async () => { if (armed && c.change) await c.change(st, E); };
  E = load({ say: true, lines, store: new Map([['fw:tron:addr:testnet:' + A, TA]]), rateOk: () => st.ok, swapRates: async () => ({ lunc: st.lunc, at: Date.now() }),
    getJSON: async u => (/\/balances\//.test(u) ? { balance: { amount: '9000000000000' } } : {}),
    needTerms: async () => { if (wait === 'the terms') await during(); return true; },
    api: async p => { if (p === '/tron/policy' && wait === 'the rules') await during(); return p.startsWith('/tron/takes') ? { takes: [], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}; } });
  E.P.fire('frontier:wallet', { addr: A }); await flush();
  await E.M.load(); await flush(); await E.M.loadPolicy(); await E.M.loadMarket();
  E.P.el('tr-sell').value = '6250000'; E.M.setMode(c.hand ? null : 0);
  if (c.hand) E.P.el('tr-get').value = c.hand;
  const before = E.P.el('tr-get').value;
  armed = true; await E.M.post().catch(() => {}); await flush();
  const shown = lines.length ? Object.fromEntries(lines[0])['You receive'] : null;
  ok('waiting for ' + wait + ', ' + c.what + ': ' + (c.opens ? 'the review, ' + c.opens + ' USDT' : 'no review, back to the form'), before === (c.hand || '250') && (c.opens ? !!shown && shown.includes(c.opens) : !shown && !!E.P.el('tr-msg').textContent), before + ' ' + shown + ' ' + E.P.el('tr-msg').textContent);
}

group('#138 review: the book and the last minute in words');
{
  const off = (id, over) => Object.assign({ id, maker: B, maker_tron: TB, price: '40000000', min_lunc: '1000000000000', max_lunc: '5000000000000', total_lunc: '5000000000000', remaining_lunc: '5000000000000', expires: Math.floor(Date.now() / 1000) + 9000, live: true }, over);
  const offers = [off('small'), off('fits', { price: '41000000', max_lunc: '9000000000000', total_lunc: '9000000000000', remaining_lunc: '9000000000000' }), off('mine', { maker: A })];
  const E = load({ usdtFor: REAL_USDT, pinTronPolicy: () => ({ answer_window_sec: 900, min_deal: '250000000', max_deal: '500000000' }), api: async p => (p.startsWith('/tron/takes') ? { takes: [], stats: {} } : p === '/tron/offers' ? { offers } : {}) });
  E.P.fire('frontier:wallet', { addr: A }); await flush(); await E.M.load(); await flush();
  const h = E.P.el('tr-book').innerHTML;
  ok('5,000,000 LUNC left at 40 per million, deals from 250 USDT: not in the book, no Buy', !/data-id="small"/.test(h) && !/200 USDT/.test(h), h);
  ok('an offer that fits: from 250 USDT, with Buy', /250(\.01)? - 369 USDT/.test(h) && /data-id="fits"/.test(h), h);
  ok('its own seller still sees theirs, with nothing to buy in it', /your offer/.test(h) && />0 USDT</.test(h), h);
  ok('counted without the one that is not listed', E.P.el('tr-book-n').textContent === '2 live', E.P.el('tr-book-n').textContent);
}
{
  const E = load({ usdtFor: REAL_USDT });
  await E.M.loadPolicy();
  E.P.el('tr-sell').value = '6000125'; E.P.el('tr-get').value = '250'; E.M.summary();
  const f = E.M.readForm(), shown = REAL_FORMAT(String(Math.round(1e12 / Number(f.price))), 0, 'en');
  ok('6,000,125 LUNC for 250 USDT: the form shows the rate of the signed price, as the book does', E.P.el('tr-sum').innerHTML.includes('1 USDT = ' + shown + ' LUNC') && shown === '24,000', E.P.el('tr-sum').innerHTML);
}
for (const [s, words] of [[61, '1s'], [60, '1s'], [59, null]]) {
  let clock = Math.floor(Date.now() / 1000); const cards = [];
  const t = { lock_id: 'V1', status: 'pending', created: clock - 900 + s, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: clock + 9000 } };
  const E = load({ now: () => clock, api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n) });
  await E.M.loadPolicy(); await E.M.watchTakes(); await flush(); E.M.drawTakes();
  const row = E.P.el('tr-takes').innerHTML, card = cards.find(c => c.key === 'tron:take:V1');
  ok(s + ' s: ' + (words ? 'the row and the card say ' + words + ', beside the button' : 'too late, no button'), words
    ? row.includes('Waiting for your answer · ' + words + ' left') && />Answer</.test(row) && card.valid() && card.text() === 'Confirm the deal within ' + words + '.'
    : /Too late to confirm/.test(row) && !/>Answer</.test(row) && !(card && card.valid()), row + ' ' + (card && card.text()));
}

group('#139 review: the seller\u2019s views move together, and an end stays');
{
  const t0 = () => Math.floor(Date.now() / 1000);
  const world = () => {
    const w = { view: null, cards: [], solid: 'open', head: 'open', hold: null };
    w.t = { lock_id: 'Y1', status: 'pending', created: t0() - 60, lunc: '1000000000', usdt: '2000000', hash: 'h', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: t0() + 9000 } };
    w.E = load({ say: true, api: async p => (p.startsWith('/tron/takes') ? { takes: [w.t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => w.cards.push(n),
      lockState: async () => { if (w.head === 'down') throw new Error('503'); return w.head; }, solidLockState: () => (w.hold ? w.hold : w.solid === 'down' ? Promise.reject(new Error('503')) : Promise.resolve(w.solid)),
      checkTronTake: async env => { const s = await env.state('Y1').catch(e => e.message); return { problems: s === 'open' ? [] : [s === 'unconfirmed' ? 'the buyer’s USDT lock is on Tron but not confirmed yet: try again in a minute' : 'the Tron lock is ' + s], timeout: 0 }; } });
    w.E.P.document.addEventListener('frontier:deals', e => { w.view = e.detail.list.find(v => v.key === 'sell:Y1'); });
    w.all = () => { const el = w.E.P.el; return { win: ((w.view || {}).action || {}).label === 'Confirm' && !w.view.action.off, list: />Answer</.test(el('tr-takes').innerHTML), home: /waiting for your answer/.test(el('xc-tron-deal').hidden ? '' : el('xc-tron-deal-t').textContent), title: (w.view || {}).title }; };
    return w;
  };
  const none = x => !x.win && !x.list && !x.home;
  for (const end of ['refunded', 'claimed']) {
    const w = world(); await w.E.M.loadPolicy(); await w.E.M.watchTakes(); w.E.M.drawTakes(); await flush();
    const tab = w.E.P.el('st-tron').classList; tab.remove('on');
    const before = w.all(); w.solid = end;
    await w.E.M.answerTake(w.t); await flush();
    ok(end + ' found by the click with the Tron tab closed: the three views at once, no repaint asked', before.list && none(w.all()), JSON.stringify([before, w.all()]));
  }
  for (const end of ['refunded', 'claimed']) {
    const w = world(); w.E.P.el('st-tron').classList.add('on');
    await w.E.M.loadPolicy(); await w.E.M.watchTakes(); await flush();
    ok('open: the window, the list and Home invite', w.all().win && w.all().list && w.all().home, JSON.stringify(w.all()));
    // a read of the watcher starts, the click then finds the end, the older answer comes last
    w.E.M.seen('Y1', 'unread'); let free; w.hold = new Promise(r => { free = r; });
    const round = w.E.M.watchTakes(); await flush();
    w.hold = null; w.solid = w.head = end;
    await w.E.M.answerTake(w.t); await flush();
    ok(end + ' at the click: gone from all three', none(w.all()), JSON.stringify(w.all()));
    free('open'); await round; await flush();
    ok('the watcher\u2019s older "open" does not bring it back', none(w.all()), JSON.stringify(w.all()));
    w.solid = 'down'; w.head = 'down'; await w.E.M.watchTakes(); await flush();
    w.solid = w.head = 'open'; await w.E.M.watchTakes(); await flush();
    ok('nor an unreadable Tron, then a node that is behind', none(w.all()) && /went back to the buyer|already closed/.test(w.all().title), JSON.stringify(w.all()));
  }
  {
    const w = world(); w.E.P.el('st-tron').classList.add('on');
    await w.E.M.loadPolicy(); await w.E.M.watchTakes(); await flush();
    w.solid = 'none';
    await w.E.M.answerTake(w.t); await flush();
    ok('not confirmed at the click: the three say so together', none(w.all()) && w.all().title === 'The payment is being confirmed', JSON.stringify(w.all()));
    w.solid = 'open'; await w.E.M.watchTakes(); await flush();
    ok('confirmed: the three invite again', w.all().win && w.all().list && w.all().home, JSON.stringify(w.all()));
  }
  // after the LUNC was claimed: the USDT going back, not final yet, also after a restart
  {
    const store = new Map(); let head = 'refunded', solid = 'open', view = null; const cards = [];
    const t = { lock_id: 'Y2', status: 'locked', terra_lock_id: 9, created: t0() - 300, lunc: '1000000000', usdt: '2000000', offer_id: 'o', taker_terra: B, terms: { amount: '2000000', recipient: TA, timeout: t0() + 4000 } };
    const open = async () => {
      const E = load({ store, api: async p => (p.startsWith('/tron/takes') ? { takes: [t], stats: {} } : p === '/tron/offers' ? { offers: [] } : {}), notify: n => cards.push(n), lockState: async () => { if (head === 'down') throw new Error('503'); return head; },
        solidLockState: async () => { if (solid === 'down') throw new Error('503'); return solid; }, getJSON: async () => ({ data: { status: 'claimed', timeout: t0() + 900, refund_to: A } }) });
      E.P.document.addEventListener('frontier:deals', e => { view = e.detail.list.find(v => v.key === 'sell:Y2') || view; });
      E.P.el('st-tron').classList.add('on');
      await E.M.loadPolicy(); E.M.remember('Y2', { id: 9, lunc: t.lunc, usdt: t.usdt, reported: true });
      await E.M.load(); await E.M.followDeals(); await flush(); E.M.drawTakes(); await flush();
      return E;
    };
    const says = E => [view.text, E.P.el('tr-takes').innerHTML, E.P.el('xc-tron-deal-s').textContent];
    for (const [h, s, when] of [['refunded', 'open', 'the final block still open'], ['refunded', 'down', 'the final block unreadable'], ['down', 'down', 'after a restart, Tron unreadable'], ['none', 'none', 'then a node that does not know the lock']]) {
      head = h; solid = s; const E = await open();
      ok('refunded to the buyer in the latest block, ' + when + ': the window, the list and Home say it is being confirmed', says(E).every(x => /going back to the buyer\. Tron is confirming it/.test(x)) && view.live && !cards.some(c => /tron:(lost|done)/.test(c.key)), says(E).join(' | '));
    }
    head = solid = 'open'; let E = await open();
    ok('open again: on its way, in all three', says(E).every(x => !/going back/.test(x)), says(E).join(' | '));
    head = solid = 'refunded'; E = await open();
    ok('final: the loss is said once', view.title === 'The USDT was not released in time' && cards.filter(c => /tron:lost/.test(c.key)).length === 1, view.title);
  }
}

report();
