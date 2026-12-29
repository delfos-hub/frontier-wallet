/* The seller's own claim of the USDT, without the relayer (claim-usdt.html,
   assets/js/usdt-claim.js), against two made-up chains: what is read, what is
   refused before anything is signed, and the call that is signed. */
import { createHash, randomBytes } from 'crypto';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const load = f => import(pathToFileURL(path.join(SRC, f)).href);
const C = await load('usdt-claim.js'), TX = await load('tron-tx.js'), H = await load('tron-htlc.js'), { NETS } = await load('gram-net.js');
const net = NETS.testnet, T = net.tron, sha = b => createHash('sha256').update(b).digest('hex');
const NOW = 1900000000, SELLER = T.fee_to, BUYER = T.relayer;

// a finished Terra claim, its Tron lock, and a TronLink; `o` changes one thing
async function world(o = {}) {
  const secret = o.secret || randomBytes(32).toString('hex'), hash = o.hash || sha(Buffer.from(secret, 'hex'));
  const make = async x => { const terms = Object.assign({ hash, amount: '5000000', fee: '1000000', network_fee: '9000000', timeout: NOW + 7200, taker_ref: 'ab'.repeat(32), recipient: SELLER, refund_to: BUYER, fee_to: T.fee_to, relayer: T.relayer }, x);
    return { terms, id: await H.lockIdOf(terms), data: 'cab565a6' + await TX.encodeTerms(terms), state: 1 }; };
  const locks = [await make(o.terms)]; for (const x of o.more || []) locks.push(await make(x));
  if (o.state !== undefined) locks[0].state = o.state;
  const w = { locks, secret, hash, sent: [], signed: [], asked: [], terra: Object.assign({ hash, secret, status: 'claimed', timeout: NOW + 1000 }, o.terra), time: NOW, trx: 100000000, energy: 60000, final: true, lag: 0, infos: 0 };
  const other = { txID: 'other', ret: [{ contractRet: 'SUCCESS' }], raw_data: { contract: [{ type: 'TransferContract', parameter: { value: {} } }] } };
  const row = (l, ret = 'SUCCESS') => ({ txID: 'lock-' + l.id.slice(0, 6), ret: [{ contractRet: ret }], raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: { data: l.data } } }] } });
  const answers = {
    '/wallet/getnowblock': () => ({ block_header: { raw_data: { timestamp: w.time * 1000 } } }),
    '/wallet/getchainparameters': () => ({ chainParameter: [{ key: 'getEnergyFee', value: 100 }] }),
    '/wallet/getaccount': () => ({ balance: w.trx }),
    '/wallet/triggerconstantcontract': b => {
      if (b.function_selector === 'state(bytes32)') { const l = locks.find(x => x.id === b.parameter); return { result: { result: true }, constant_result: [String(l ? l.state : 0).padStart(64, '0')] }; }
      w.tried = b; return w.refuse ? { result: { result: true, message: '4e6f' }, energy_used: 900, constant_result: [''], transaction: { ret: [{ ret: 'FAILED' }] } } : { result: { result: true }, energy_used: w.energy, constant_result: [''], transaction: { ret: [{}] } };
    },
    '/wallet/triggersmartcontract': b => { w.built = b; return { result: { result: true }, transaction: { txID: 'x', raw_data: {}, raw_data_hex: '40' + '80808080' + '08' + '1202abcd' } }; },
    '/wallet/broadcasttransaction': b => { if (w.refused) return { code: 'SIGERROR', message: '' }; w.sent.push(b); if (w.result) w.info = { id: b.txID, receipt: { result: w.result }, result: 'FAILED' };
      else if (!w.stuck) { locks[0].state = 2; w.info = { id: b.txID, receipt: { result: 'SUCCESS' } }; } if (w.lost) throw new Error('Failed to fetch'); return { result: true, txid: b.txID }; },
    // the final blocks: `final` false while the latest state is not in them, `lag` seconds behind
    '/walletsolidity/triggerconstantcontract': b => { const l = locks.find(x => x.id === b.parameter); return { result: { result: true }, constant_result: [String(l ? (w.final ? l.state : 1) : 0).padStart(64, '0')] }; },
    '/walletsolidity/getnowblock': () => ({ block_header: { raw_data: { timestamp: (w.time - w.lag) * 1000 } } }),
    '/walletsolidity/gettransactioninfobyid': b => { w.infos++; return w.final && w.info && w.info.id === b.value ? w.info : {}; }
  };
  w.fetch = async (u, i) => {
    w.asked.push(u); const J = x => ({ ok: true, status: 200, json: async () => x });
    if (u.includes('/smart/')) { if (w.down && u.startsWith(net.lcd)) throw new Error('down'); return J({ data: w.terra }); }
    if (u.includes('/transactions?')) return u.includes('page=2') ? J({ success: true, data: locks.map(l => row(l)), meta: {} })
      : J({ success: true, data: [other, row({ id: 'failed', data: locks[0].data.slice(0, -1) + '0' }, 'REVERT')], meta: { links: { next: T.api + '/v1/accounts/' + T.htlc + '/transactions?page=2' } } });
    const p = u.replace(T.api, ''); if (!answers[p]) throw new Error('unexpected ' + u);
    return J(answers[p](i && i.body ? JSON.parse(i.body) : {}));
  };
  w.link = { address: BUYER, sign: async tx => { w.signed.push(tx); return o.sign ? o.sign(tx) : Object.assign({}, tx, { signature: ['aa'] }); } };
  return w;
}
// no real waiting: each pause moves the chains' time on, and `at` may change them
const quick = (w, at = () => {}) => ({ sleep: async s => { w.pauses = (w.pauses || 0) + 1; w.time += s / 1000; at(w); await new Promise(r => setImmediate(r)); } });
const said = async p => { try { await p; return ''; } catch (e) { return e.message; } };

group('what is read');
{
  const w = await world(), l = await C.terraLock(net, 74, w.fetch), s = await C.secretOf(l), all = await C.tronLocks(net, l, w.fetch);
  ok('the public secret, checked against the hash', s === w.secret);
  ok('the lock is found on the second page, its terms give back its id', all.length === 1 && all[0].id === w.locks[0].id && all[0].state === 'open' && await H.lockIdOf(all[0].terms) === all[0].id);
  ok('every term is the one that was locked', H.TERMS.every(k => String(all[0].terms[k]) === String(w.locks[0].terms[k])), JSON.stringify(all[0].terms));
  ok('nothing but a Terra node and TronGrid is asked: no relayer, no offers service', w.asked.every(u => u.startsWith(net.lcd) || u.startsWith(T.api + '/')) && !w.asked.some(u => u.startsWith(net.worker)));
  w.down = true; ok('the second Terra node answers when the first does not', !net.lcd2 || (await C.terraLock(net, 74, w.fetch)).hash === w.hash);
  ok('another call, or a cut one, is not a lock', await C.termsOf('ee0bfee8' + w.locks[0].data.slice(8)) === null && await C.termsOf(w.locks[0].data.slice(0, -2)) === null);
  const m = await world({ more: [{ recipient: BUYER, amount: '1' }] }), two = await C.tronLocks(net, m.terra, m.fetch);
  ok('a second lock for the same secret is shown apart, with whom it pays', two.length === 2 && new Set(two.map(x => x.terms.recipient)).size === 2);
}
group('refused before anything is signed');
for (const [name, o, re, set] of [
  ['the buyer has not claimed', { terra: { status: 'open', secret: null } }, /not claimed the LUNC yet/],
  ['the Terra lock was refunded', { terra: { status: 'refunded', secret: null } }, /was refunded/],
  ['a secret of another lock', { hash: 'ab'.repeat(32) }, /does not open/],
  ['already released', { state: 2 }, /already released/],
  ['refunded on Tron', { state: 3 }, /refunded to the buyer/],
  ['not held by the contract', { state: 0 }, /does not hold/],
  ['the lock is over', { terms: { timeout: NOW - 1 } }, /has ended/],
  ['the lock ends in under three minutes', { terms: { timeout: NOW + C.ROOM - 1 } }, /too soon/],
  ['the contract would refuse', {}, /would refuse/, w => { w.refuse = true; }],
  ['not enough TRX', {}, /needs 10 TRX \(up to 9 for energy and 1 for bandwidth\) and has 5\./, w => { w.trx = 5000000; }]]) {
  const w = await world(o); if (set) set(w);
  const m = await said(C.claim(net, 74, w.locks[0], w.link, () => {}, w.fetch));
  ok(name, re.test(m) && !w.signed.length && !w.sent.length, m);
}
{
  const w = await world(), x = { id: w.locks[0].id, terms: Object.assign({}, w.locks[0].terms, { recipient: BUYER }) };
  ok('terms that are not those of the lock', /not this lock/.test(await said(C.claim(net, 74, x, w.link, () => {}, w.fetch))) && !w.signed.length);
}
group('the claim');
{
  const w = await world(), lines = [], done = await C.claim(net, 74, w.locks[0], w.link, t => lines.push(t), w.fetch), id = done.tx;
  const want = await TX.encodeTerms(w.locks[0].terms) + w.secret;
  ok('its end is certain: paid, by this transaction', done.next === 'paid' && done.ours === true && C.sentFor(net, w.locks[0].id) === null, JSON.stringify(done));
  ok('it goes out once, from the connected wallet, to the pinned contract', w.sent.length === 1 && w.sent[0].txID === id && w.built.owner_address === '41' + await H.tronHex(BUYER) && w.built.contract_address === '41' + await H.tronHex(T.htlc));
  ok('claim(terms, secret): the ten terms, then the secret, no TRX with it', w.built.function_selector === C.CLAIM && w.built.parameter === want && w.tried.parameter === want && w.built.parameter.length === 704 && w.built.call_value === 0);
  ok('the fee limit is half above the measured cost', w.built.fee_limit === 9000000 && /Estimated energy: 6 TRX, limited to 9 TRX\. Bandwidth can take up to 1 TRX more\./.test(lines.join()), lines.join('|'));
  ok('it expires in ten minutes', w.signed[0].raw_data.expiration === (NOW + 600) * 1000);
  const e = await world({ terms: { timeout: NOW + 300 } }); await C.claim(net, 74, e.locks[0], e.link, () => {}, e.fetch);
  ok('...and never after the lock has ended', e.signed[0].raw_data.expiration === (NOW + 299) * 1000);
  const c = await world({ sign: tx => Object.assign({}, tx, { txID: 'changed', signature: ['aa'] }) });
  ok('another transaction than the one made here is not sent', /did not sign the claim made here/.test(await said(C.claim(net, 74, c.locks[0], c.link, () => {}, c.fetch))) && !c.sent.length);
  const f = await world(); f.result = 'OUT_OF_ENERGY';
  const bad = await C.claim(net, 74, f.locks[0], f.link, () => {}, f.fetch);
  ok('a claim that fails on Tron is said to have failed, and may be sent again', bad.next === 'retry' && /failed on Tron \(OUT_OF_ENERGY\)/.test(bad.why) && !C.sentFor(net, f.locks[0].id), JSON.stringify(bad));
}
group('#144 review: read again right before the wallet, and before the broadcast');
{
  const go = async (o, set) => { const w = await world(o); set(w); const m = await said(C.claim(net, 74, w.locks[0], w.link, () => {}, w.fetch)); return { w, m, signed: w.signed.length, sent: w.sent.length }; };
  // the transaction is built: something happens meanwhile
  const during = (w, f) => { const get = w.fetch; w.fetch = async (u, i) => { const r = await get(u, i); if (u.endsWith('/wallet/triggersmartcontract')) f(w); return r; }; };
  const confirming = (w, f) => { const sign = w.link.sign; w.link.sign = async tx => { const s = await sign(tx); f(w); return s; }; };
  let r = await go({ terms: { timeout: NOW + 181 } }, w => during(w, () => { w.time += 3; }));
  ok('181 s left, 3 s of setup: the wallet is not opened with 178', /too soon/.test(r.m) && !r.signed && !r.sent, r.m);
  r = await go({ terms: { timeout: NOW + 183 } }, w => during(w, () => { w.time += 3; }));
  ok('183 s left, 3 s of setup: 180 is enough', r.signed === 1 && r.sent === 1, r.m);
  r = await go({}, w => during(w, () => { w.locks[0].state = 2; }));
  ok('the relayer paid during the setup: the wallet is not opened', /already released.*Nothing was sent/.test(r.m) && !r.signed, r.m);
  r = await go({}, w => confirming(w, () => { w.locks[0].state = 2; }));
  ok('the relayer paid while the wallet was open: nothing is broadcast', /already released.*Nothing was sent/.test(r.m) && r.signed === 1 && !r.sent, r.m);
  r = await go({}, w => confirming(w, () => { w.locks[0].state = 3; }));
  ok('refunded while the wallet was open: nothing is broadcast', /refunded to the buyer/.test(r.m) && !r.sent, r.m);
  r = await go({}, w => confirming(w, () => { w.time += 610; }));
  ok('610 s to confirm: expired, nothing is broadcast', /too late.*expired\. Nothing was sent/.test(r.m) && !r.sent, r.m);
  r = await go({ terms: { timeout: NOW + 300 } }, w => confirming(w, () => { w.time += 300; }));
  ok('the lock ended while the wallet was open: nothing is broadcast', /expired/.test(r.m) && !r.sent, r.m);
  r = await go({}, w => confirming(w, () => { w.time += 590; }));
  ok('590 s to confirm: still in time, sent', r.sent === 1, r.m);
  r = await go({}, w => { const get = w.fetch; let off = false; w.fetch = async (u, i) => { if (off) throw new Error('down'); return get(u, i); }; confirming(w, () => { off = true; }); });
  ok('Tron cannot be read after the confirmation: nothing is broadcast', /could not be read after you confirmed\. Nothing was sent/.test(r.m) && !r.sent, r.m);
}
group('#144 review 2: a claim that was sent is followed until its end is known');
{
  const store = new Map(); globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const send = async (w, at) => { try { return await C.claim(net, 74, w.locks[0], w.link, () => {}, w.fetch, () => {}, quick(w, at)); } catch (e) { return e; } };
  const key = w => 'fw:usdt-claim:testnet:' + w.locks[0].id;
  let w = await world(), kept = null; const net0 = w.fetch;
  w.fetch = async (u, i) => { if (u.endsWith('/broadcasttransaction')) kept = JSON.parse(store.get(key(w)) || 'null'); return net0(u, i); };
  await send(w);
  ok('kept per network and lock before it is sent, with its end; dropped once it is settled', kept && kept.tx === w.sent[0].txID && kept.until === NOW + 600 && !store.size, JSON.stringify(kept));
  // the answer to the broadcast is lost
  w = await world(); w.lost = true; let r = await send(w);
  ok('the broadcast\u2019s answer is lost, the claim went through: paid', r.next === 'paid' && r.ours, String(r.message || r.next));
  w = await world(); w.lost = w.stuck = true; w.lag = 60; r = await send(w);
  ok('lost, and no trace of it after 40 looks: uncertain, with its transaction', r.pending === true && r.tx === w.sent[0].txID && /No other one is needed/.test(r.message) && w.pauses === 40, r.message);
  const again = await send(w);
  ok('a second claim while the first is valid: TronLink is not opened', again.pending && again.tx === r.tx && w.signed.length === 1 && w.sent.length === 1, again.message);
  ok('...the same after a reload: it is read from this browser', JSON.parse(store.get(key(w))).tx === r.tx);
  const look = async (w, o = {}) => { Object.assign(w, o); return C.outcome(net, w.locks[0], C.sentFor(net, w.locks[0].id) || { tx: r.tx, until: NOW + 600 }, w.fetch); };
  ok('still open up to its end, and until the final blocks are a minute past it', (await look(w, { time: NOW + 600 })).next === 'wait' && (await look(w, { time: NOW + 720 })).next === 'wait');
  const over = await look(w, { time: NOW + 721 });
  ok('...then it can be sent again', over.next === 'retry' && /has expired/.test(over.why), JSON.stringify(over));
  await C.settle(net, w.locks[0], C.sentFor(net, w.locks[0].id), { fetchImpl: w.fetch, sleep: quick(w).sleep });
  ok('...and nothing of it is kept', !store.size);
  // only an id in the receipt
  w = await world(); w.stuck = true; w.lag = 60; const f0 = w.fetch;
  w.fetch = async (u, i) => (u.endsWith('/gettransactioninfobyid') ? { ok: true, json: async () => ({ id: JSON.parse(i.body).value }) } : f0(u, i));
  r = await send(w); ok('a receipt with only an id proves nothing: not paid', r.pending === true, r.message || r.next); store.clear();
  // released in the latest block, which is then replaced
  w = await world(); w.final = false; r = await send(w, w => { if (w.pauses === 5) w.locks[0].state = 1; });
  ok('released in a block that is replaced: never said to be paid', r.pending === true, r.message || r.next); store.clear();
  w = await world(); w.final = false; r = await send(w, w => { if (w.pauses === 15) w.final = true; });
  ok('paid only once a final block has it', r.next === 'paid' && w.pauses === 15, String(w.pauses));
  w = await world(); w.final = false; w.result = 'OUT_OF_ENERGY'; r = await send(w, w => { if (w.pauses === 7) w.final = true; });
  ok('a failure counts from the final blocks too', r.next === 'retry' && w.pauses === 7, String(w.pauses));
  w = await world(); w.stuck = true; r = await send(w, w => { if (w.pauses === 3) w.locks[0].state = 2; });
  ok('the relayer\u2019s claim came first, no receipt of this one: paid, without saying by which', r.next === 'paid' && r.ours === null, String(r.ours));
  w = await world(); w.stuck = true; r = await send(w, w => { if (w.pauses === 3) { w.locks[0].state = 2; w.info = { id: w.sent[0].txID, receipt: { result: 'REVERT' }, result: 'FAILED' }; } });
  ok('...this one failed in a block: paid by another transaction', r.next === 'paid' && r.ours === false, String(r.ours));
  w = await world(); w.refused = true; r = await send(w);
  ok('the node refuses it: nothing is kept, a new one may be signed', /refused the transaction/.test(r.message) && !r.pending && !store.size, r.message);
  // #144 review 3: the receipts are not served
  const deaf = w => { const get = w.fetch; w.fetch = async (u, i) => (u.endsWith('/walletsolidity/gettransactioninfobyid') ? { ok: false, status: 503 } : get(u, i)); };
  const at = (w, s) => { w.time = NOW + 600 + s; return C.outcome(net, w.locks[0], { tx: 'ab'.repeat(32), until: NOW + 600 }, w.fetch).then(o => o.next + '|' + o.ours, e => 'unread'); };
  w = await world(); deaf(w);
  ok('receipts 503, the final blocks 120 s past the end, still open: a new claim is possible', await at(w, 120) === 'retry|undefined' && await at(w, 61) === 'retry|undefined');
  ok('...not before the minute is over', await at(w, 60) === 'wait|undefined' && await at(w, -100) === 'wait|undefined');
  w.locks[0].state = 2; ok('...paid is still said, by no transaction in particular', await at(w, 120) === 'paid|null');
  for (const path of ['getnowblock', 'triggerconstantcontract']) {
    w = await world(); deaf(w); const get = w.fetch; w.fetch = async (u, i) => (u.endsWith('/walletsolidity/' + path) ? { ok: false, status: 503 } : get(u, i));
    ok('...and nothing is decided when the final ' + (path === 'getnowblock' ? 'time' : 'state') + ' cannot be read either', await at(w, 120) === 'unread');
  }
  // #144 review 3: two tabs, one record. Tab 1's last answer about A is late
  const C2 = await import(pathToFileURL(path.join(SRC, 'usdt-claim.js')).href + '?tab=2');
  for (const how of ['expired', 'failed']) {
    w = await world(); w.stuck = true; const x = w.locks[0], A = { tx: 'aa'.repeat(32), until: NOW + 600 };
    store.set(key(w), JSON.stringify(A));
    if (how === 'expired') w.time = NOW + 700; else w.info = { id: A.tx, receipt: { result: 'OUT_OF_ENERGY' }, result: 'FAILED' };
    let free, reached; const gate = new Promise(z => { free = z; }), there = new Promise(z => { reached = z; }); let held = false;
    const slow = async (u, i) => { const v = await w.fetch(u, i); if (!held && u.endsWith('/walletsolidity/triggerconstantcontract')) { held = true; reached(); await gate; } return v; };
    let looks = 0; const one = C.settle(net, x, A, { fetchImpl: slow, tries: 3, sleep: async () => { looks++; } });
    await there;
    const two = await C2.settle(net, x, A, { fetchImpl: w.fetch, sleep: quick(w).sleep });
    const sentB = C2.claim(net, 74, x, w.link, () => {}, w.fetch, () => {}, { tries: 0 }).catch(e => e), eB = await sentB, B = JSON.parse(store.get(key(w)));
    free(); const o = await one;
    ok(how + ', the last answer about A late in tab 1: B, sent from tab 2, stays kept', two.next === 'retry' && eB.pending && B.tx === w.sent[0].txID && JSON.parse(store.get(key(w)) || '{}').tx === B.tx, store.get(key(w)));
    ok('...tab 1 follows B, and offers nothing', o.next === 'wait' && o.tx === B.tx && looks > 0, JSON.stringify(o));
    const e = await C.claim(net, 74, x, w.link, () => {}, w.fetch, () => {}, { tries: 0 }).catch(z => z);
    ok('...a claim from tab 1 is refused with B\u2019s transaction, the wallet is not opened', e.pending && e.tx === B.tx && w.signed.length === 1 && w.sent.length === 1);
    store.clear();
  }
  // two tabs: the other one sends while this wallet prompt is open
  w = await world(); const sign = w.link.sign; w.link.sign = async tx => { const s = await sign(tx); store.set(key(w), JSON.stringify({ tx: 'cd'.repeat(32), until: NOW + 600 })); return s; };
  r = await send(w); ok('another tab sent one meanwhile: this one is not broadcast', r.pending === true && r.tx === 'cd'.repeat(32) && !w.sent.length, r.message); store.clear();
  delete globalThis.localStorage;
}
group('#144 review: the figures');
{
  const lines = [], w = await world(); w.energy = 77694;
  await C.claim(net, 74, w.locks[0], w.link, t => lines.push(t), w.fetch);
  ok('Nile: 7.7694 TRX expected, 11.6541 the limit signed, 1 for bandwidth', w.built.fee_limit === 11654100 && /Estimated energy: 7\.7694 TRX, limited to 11\.6541 TRX\. Bandwidth can take up to 1 TRX more/.test(lines.join()), lines.join('|'));
  const p = await world(); p.trx = 9999999;
  const m = await said(C.claim(net, 74, p.locks[0], p.link, () => {}, p.fetch));
  ok('9.999999 TRX is not said to be 10', /needs 10 TRX .* has 9\.999999\./.test(m), m);
  ok('exact to the sixth decimal', ['397999999', '1', '1000000', '0', '10000000', '1500000', 123456789012345678n].map(C.units).join() === '397.999999,0.000001,1,0,10,1.5,123456789012.345678', C.units('397999999'));
}
group('#144 review: the page holds one Terra lock at a time');
{
  const pause = ms => new Promise(r => setTimeout(r, ms)), tick = () => pause(120), until = async f => { for (let i = 0; i < 400 && !f(); i++) await pause(10); };
  const node = tag => { const e = { tag, kids: [], on: {}, text: '', disabled: false, value: '',
    get textContent(){ return e.text + e.kids.map(k => (typeof k === 'string' ? k : k.textContent)).join(' '); }, set textContent(t){ e.text = t; e.kids = []; },
    append(...k){ e.kids.push(...k); k.forEach(x => { if (typeof x !== 'string') x.up = e; }); }, replaceChildren(...k){ e.text = ''; e.kids = []; e.append(...k); },
    remove(){ e.up.kids = e.up.kids.filter(k => k !== e); }, addEventListener(n, f){ e.on[n] = f; },
    all(t){ return e.kids.flatMap(k => (typeof k === 'string' ? [] : (k.tag === t ? [k] : []).concat(k.all(t)))); } }; return e; };
  const open = async (o = {}) => {
    const els = {}, w = await world({ terms: { amount: '397999999' } }), P = { w, asked: [], hold: {} };
    globalThis.document = { querySelector: s => els[s] || (els[s] = node(s)), createElement: node }; globalThis.location = { search: '?net=testnet' };
    const own = w.fetch, get = (u, i) => (w.fetch === own ? own : w.fetch)(u, i);
    const fetchImpl = async (u, i) => { if (u.includes('/smart/')) { const id = JSON.parse(atob(decodeURIComponent(u.split('/smart/')[1]))).lock.id; P.asked.push(id); if (P.hold[id]) await P.hold[id]; } return get(u, i); };
    C.page({ fetchImpl, connect: async () => { if (P.connecting) P.connecting(); return w.link; }, sleep: async s => { w.time += s / 1000; await pause(5); } });
    P.link = () => els['#status'].all('a').map(a => a.href)[0] || '';
    P.type = v => { els['#lock'].value = v; els['#lock'].on.input(); };
    P.send = () => els['#form'].on.submit({ preventDefault(){} });
    P.look = async () => { P.send(); await until(() => P.buttons().length); };
    P.buttons = () => els['#found'].all('button'); P.found = () => els['#found'].textContent; P.said = () => els['#status'].textContent; P.els = els;
    return P;
  };
  let P = await open(); P.type('9'); await P.look();
  ok('looked up: the card names the Terra lock and the exact amount', /#9/.test(P.found()) && /397\.999999 USDT/.test(P.found()) && P.buttons().length === 1, P.found());
  const old = P.buttons()[0];
  P.type('10');
  ok('the number is edited: the cards of 9 are gone', !P.buttons().length && !P.found().trim());
  await old.onclick(); await tick();
  ok('...and an old button that is still pressed opens no wallet', !P.w.signed.length && /number was changed.*Nothing was sent/.test(P.said()), P.said());
  // two lookups, the older one answered last
  P = await open(); let free; P.hold[9] = new Promise(r => { free = r; });
  P.type('9'); P.send(); await tick(); P.type('10'); await P.look();
  ok('a second lookup does not wait for the first', /#10/.test(P.found()), P.said());
  free(); await tick();
  ok('the late answer for 9 is dropped', /#10/.test(P.found()) && !/#9/.test(P.found()) && P.buttons().length === 1);
  P = await open(); P.hold[9] = new Promise(r => { free = r; }); P.type('9'); P.send(); await tick(); P.type('10'); free(); await tick();
  ok('edited while it is looked up: nothing is shown for 9', !P.found().trim());
  // changed without an input event while the wallet connects
  P = await open(); P.type('9'); await P.look(); P.connecting = () => { P.els['#lock'].value = '10'; };
  await P.buttons()[0].onclick(); await tick();
  ok('changed while TronLink connects: not opened for signing', !P.w.signed.length && /number was changed/.test(P.said()), P.said());
  P = await open(); P.type(' #9 '); await P.look(); let locked; P.connecting = () => { locked = P.els['#lock'].disabled; };
  await P.buttons()[0].onclick(); await tick();
  ok('the claim: the field is held meanwhile, and what was paid is said to the last decimal', locked === true && !P.els['#lock'].disabled && P.w.sent.length === 1 && /397\.999999 USDT was paid to .*Terra lock #9/.test(P.said()), P.said());
  // the page and a claim whose end is not known
  P = await open(); P.w.stuck = P.w.lost = true; P.w.lag = 1e6; P.type('9'); await P.look(); P.buttons()[0].onclick();
  await until(() => !P.els['#lock'].disabled && /A claim was sent/.test(P.said()));
  ok('the answer is lost: "a claim was sent", its link, and no button', /A claim was sent/.test(P.said()) && P.link() === T.explorer + P.w.sent[0].txID && !P.buttons().length, P.said());
  P.type('9'); P.send(); await until(() => P.found()); await tick();
  ok('looked up again: still no button', !P.buttons().length && /A claim was sent from this browser/.test(P.found()) && P.w.signed.length === 1, P.found());
  P.w.lag = 0; P.w.time = NOW + 700; await until(() => P.buttons().length); await until(() => /claim again/.test(P.said()));
  ok('expired without a trace: the button is back, and why', P.buttons().length === 1 && /has expired\. The USDT is still in the lock\. You can claim again/.test(P.said()), P.said());
  // a failure final with 116 s left: the three minutes hold for the new offer too
  for (const [left, back] of [[116, false], [300, true]]) {
    P = await open(); P.w.result = 'OUT_OF_ENERGY'; P.w.final = false; P.type('9'); await P.look(); const end = Number(P.w.locks[0].terms.timeout);
    P.buttons()[0].onclick(); await until(() => P.w.sent.length); P.w.time = end - left; P.w.final = true;
    await until(() => /OUT_OF_ENERGY/.test(P.said()));
    ok('failed with ' + left + ' s left: ' + (back ? 'offered again' : 'not offered again, and why'), /OUT_OF_ENERGY/.test(P.said()) && P.buttons().length === (back ? 1 : 0) && (back ? /You can claim again\./ : /ends too soon to claim safely\./).test(P.said()) && (back || !/can claim again/.test(P.said())), P.said());
  }
  // the relayer pays right after this claim's failure is known (#144, the approval)
  P = await open(); P.w.result = 'OUT_OF_ENERGY'; P.type('9'); await P.look();
  { const get = P.w.fetch, w = P.w; let after = false;
    w.fetch = async (u, i) => { if (u.endsWith('/walletsolidity/triggerconstantcontract') && w.sent.length && !after) { const v = await get(u, i); after = true; w.locks[0].state = 2; return v; } return get(u, i); }; }
  P.buttons()[0].onclick(); await until(() => /already released/.test(P.said()));
  ok('failed, and the relayer paid meanwhile: the failure of this claim, then the payout as the lock has it', /^\s*Your claim failed on Tron \(OUT_OF_ENERGY\)\. This USDT was already released to the seller\./.test(P.said()) && !/not paid|still in the lock/.test(P.said()) && !P.buttons().length, P.said());
  // a browser that saves nothing
  globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
  P = await open(); P.w.stuck = true; P.w.lag = 1e6; P.type('9'); await P.look(); P.buttons()[0].onclick(); await until(() => P.w.sent.length && /could not save it/.test(P.said()));
  ok('the claim could not be saved: "keep this tab open", and no claim elsewhere', /A claim was sent.*could not save it\. Keep this tab open, and do not claim from another tab, browser or device/.test(P.said()), P.said());
  await until(() => !P.els['#lock'].disabled); P.type('9'); P.send(); await until(() => /could not save it/.test(P.said())); 
  ok('...said again when the lock is looked up again', !P.buttons().length && P.w.signed.length === 1, P.said());
  delete globalThis.localStorage;
  P.type('10');
  delete globalThis.document; delete globalThis.location;
}
report();
