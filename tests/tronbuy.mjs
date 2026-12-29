/* The buyer's side of the USDT <-> LUNC swap, as shipped (assets/js/tron-tx.js).

   What the buyer's wallet builds and signs is worked out here, from the terms
   this device made: the lock call's bytes must be exactly the lock id's
   preimage (or the lock is not the one announced), the approve must name the
   pinned contract, the timeout must outlast the whole swap. Then the check of
   the seller's Terra lock before the secret leaves the device, and the
   TronGrid calls with fetch replaced. */
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const H = await import(pathToFileURL(path.join(SRC, 'tron-htlc.js')).href);
const T = await import(pathToFileURL(path.join(SRC, 'tron-tx.js')).href);
const hex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
const fromHex = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));

const MY_TRON = 'TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWD', BUYER_TRON = 'TLJpMBDgaXN7XufujoNFEwB4kjfKQgoM4N';
const FEE_TO = 'TKsU8iuie9RWvysdNEmPbXH4c5L9ozzJLp', RELAYER = 'TG8HLGQcipX7tYXf5hDFf2oCazjFahTrBp', HTLC = 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1';
const VEC = { hash: 'ab'.repeat(32), amount: '6000', fee: '1000000', network_fee: '13960000', timeout: 1800000000,
  taker_ref: 'cd'.repeat(32), recipient: MY_TRON, refund_to: BUYER_TRON, fee_to: FEE_TO, relayer: RELAYER };

group('the calls the Tron wallet signs');
const enc = await T.encodeTerms(VEC);
ok('lock(Terms) carries ten words', enc.length === 640);
ok('and they are the lock id’s preimage (the Worker’s vector)', hex(H.keccak256(fromHex(enc))) === 'f8e4f2127e39875b9d8b96151dbdee8742c065a67d7a7afbaa512bfc5b19ff84');
ok('the recipient word is the seller’s Tron address', enc.slice(6 * 64, 7 * 64) === '0'.repeat(24) + 'e42b420434518b231d24f9d6314f1a6b34e432ab');
const ap = await T.encodeApprove(HTLC, 1006000n);
ok('approve(spender, amount): the spender word and the amount word', ap.length === 128 && ap.slice(64) === (1006000).toString(16).padStart(64, '0'));
let err = '';
try { await T.encodeApprove('TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWE', 1n); } catch (e) { err = e.message; }
ok('a mistyped address is refused before anything is built', /not a Tron address/.test(err));
ok('the call signatures are HtlcTron’s', T.SIG.lock === 'lock((bytes32,uint256,uint256,uint256,uint64,bytes32,address,address,address,address))' && T.SIG.refund.startsWith('refund(('));

group('the buyer’s terms');
const TEST = { answer_window_sec: 900, t_terra_sec: 1200, terra_gap_sec: 900, min_tron_left_sec: 3300 };
const MAIN = { answer_window_sec: 1800, t_terra_sec: 21600, terra_gap_sec: 86400, min_tron_left_sec: 3300 };
ok('the signing budget: two ten-minute windows and the broadcast', T.SIGN_BUDGET_SEC === 2 * T.SIGN_WINDOW_MS / 1000 + T.BROADCAST_SEC && T.SIGN_BUDGET_SEC === 1320);
ok('testnet: answer + Terra lock + gap + slack (70 min) after the signing budget (92 min)', T.tronTimeoutFor(TEST, 0) === 1320 + 4200);
ok('mainnet: about 31 h after the signing budget', T.tronTimeoutFor(MAIN, 0) === 1320 + 111000);
ok('never less than the Worker’s min_tron_left plus room to announce, after the signing budget', T.tronTimeoutFor({ ...TEST, t_terra_sec: 0, terra_gap_sec: 0, answer_window_sec: 0 }, 0) === 1320 + 3900);

group('#101 review 2: the registration is still open when the lock lands');
ok('the Worker’s 1800 s registration: a nine-minute approve leaves room for the lock', T.intentCoversLock(1800, 1000, 1000 + 540));
ok('and two full windows', T.intentCoversLock(1800, 1000, 1000 + 600) && T.intentCoversLock(1800, 1000, 1000 + 1800 - 720));
ok('a registration ending before the lock could land: not signed', !T.intentCoversLock(1800, 1000, 1000 + 1800 - 719));
ok('the old 1200 s life after a nine-minute approve would not have covered it', !T.intentCoversLock(1200, 1000, 1000 + 540));
ok('no registration (rate limited) or an older Worker without intent_ttl_sec: not held back here', T.intentCoversLock(null, 1000, 99999) && T.intentCoversLock(1800, 0, 99999));

group('#101 review 1: two slow signatures still leave the Worker’s minimum at announcement');
for (const [name, P] of [['testnet', TEST], ['mainnet', MAIN], ['floor', { ...TEST, t_terra_sec: 0, terra_gap_sec: 0, answer_window_sec: 0 }]]) {
  const pay = 1000, timeout = T.tronTimeoutFor(P, pay);
  // approve signed after 9 min, lock signed 9 min later, a minute to land
  const approved = pay + 540, signed = approved + 540, announced = signed + 60;
  ok(name + ': the lock may still be signed after a nine-minute approve', T.lockTimeLeftOk(P, timeout, approved));
  ok(name + ': at announcement, at least min_tron_left is left (' + (timeout - announced) + ' s)', timeout - announced >= P.min_tron_left_sec);
  ok(name + ': and the whole answer + Terra lock + gap + slack after the lock lands', timeout - announced >= P.answer_window_sec + P.t_terra_sec + P.terra_gap_sec + T.SLACK);
  // both windows used to the end and the broadcast budget: still within the Worker's minimum
  ok(name + ': two full windows and the broadcast still leave min_tron_left', timeout - (pay + T.SIGN_BUDGET_SEC) >= P.min_tron_left_sec);
}
{
  const pay = 1000, timeout = T.tronTimeoutFor(TEST, pay);
  ok('an approve that took far longer than its window (30 min): the lock is not signed', !T.lockTimeLeftOk(TEST, timeout, pay + 1800));
  ok('the limit is the Worker’s minimum plus one window and the broadcast', T.lockTimeLeftOk(TEST, timeout, timeout - 3300 - 720) && !T.lockTimeLeftOk(TEST, timeout, timeout - 3300 - 719));
}
// the seller's Terra lock at the end of the answer window still leaves the gap
const p = { ...TEST, fee_bps: 30, min_fee: '1000000', fee_to: FEE_TO, relayer: RELAYER };
ok('a seller answering at the window’s end still gets a full Terra lock', Math.min(900 + 1200, T.tronTimeoutFor(TEST, 0) - 900 - H.MARGIN) === 2100);
const ME = 'terra1x6ssv5nvukgzuqd3ztmt3sy8uqmyl4qk8nwc3n';
const bt = await T.buyerTerms({ policy: p, offer: { id: 'o1', price: '40000000', maker_tron: MY_TRON }, me: ME, lunc: 500000000n,
  refundTo: BUYER_TRON, networkFee: 13960000n, hash: 'ab'.repeat(32), now: 1000 });
ok('pays the offer’s Tron address', bt.terms.recipient === MY_TRON);
ok('the USDT for the LUNC at the offer’s price, rounded up', bt.terms.amount === '20000' && bt.amount === 20000n);
ok('the Delfos fee by the pinned rules (here the 1 USDT minimum)', bt.terms.fee === '1000000');
ok('the pinned treasury and relayer, the quoted network fee', bt.terms.fee_to === FEE_TO && bt.terms.relayer === RELAYER && bt.terms.network_fee === '13960000');
ok('the refund goes to the paying address', bt.terms.refund_to === BUYER_TRON);
ok('committed to this buy (taker, offer, amount)', bt.terms.taker_ref === await H.takeRefOf(ME, 'o1', 500000000n));
ok('the id is the lock id of these terms', bt.id === await H.lockIdOf(bt.terms));

group('the seller’s Terra lock, before the secret leaves the device');
const NOW = 1_800_000_000;
const b = { hash: 'ab'.repeat(32), lunc: '500000000', terms: { timeout: NOW + 4200 } };
const lock = { status: 'open', hash: 'ab'.repeat(32), recipient: ME, asset: { native: { denom: 'uluna' } }, amount: '502512563', timeout: NOW + 1200 };
const chk = (l, over = {}) => T.sellerLockProblems(Object.assign({ reads: [l], b: b, me: ME, taxBps: 50, terraGap: 900, claimMargin: 300, now: NOW }, over));
ok('a right lock passes', chk(lock).length === 0, chk(lock).join('; '));
ok('another hash: refused', chk({ ...lock, hash: 'ee'.repeat(32) }).includes('another hash'));
ok('paying someone else: refused', chk({ ...lock, recipient: 'terra1other' }).includes('it does not pay you'));
ok('not LUNC: refused', chk({ ...lock, asset: { native: { denom: 'uusd' } } }).includes('it is not LUNC'));
ok('too little after the burn tax: refused', chk({ ...lock, amount: '500000000' }).some(x => /burn tax/.test(x)));
ok('ending too soon to claim: refused', chk({ ...lock, timeout: NOW + 100 }).some(x => /too soon/.test(x)));
ok('ending too late for the seller to be paid: refused', chk({ ...lock, timeout: NOW + 4200 - 600 }).some(x => /too late/.test(x)));
ok('already claimed: refused', chk({ ...lock, status: 'claimed' }).some(x => /claimed/.test(x)));
// audit C011/C027: the relayer refuses a first claim at timeout <= now + margin
// (relayer/src/core.mjs). With no transport allowance the wallet decides the
// same at both boundaries; with it, nothing offered is refused for time.
{
  const relayerTakes = (left, margin) => !(NOW + left <= NOW + margin);
  const rows = [];
  for (const margin of [300, 3600]) for (const left of [margin - 1, margin, margin + 1]) rows.push([margin, left, T.handoffLeft(NOW + left, NOW, margin, 0), relayerTakes(left, margin)]);
  ok('the six boundary points: the wallet and the relayer agree, equality refused on both sides', rows.every(r => r[2] === r[3]) && rows.map(r => r[2]).join() === 'false,false,true,false,false,true', JSON.stringify(rows));
  for (const margin of [300, 3600]) {
    const at = left => T.handoffLeft(NOW + left, NOW, margin);
    ok(`margin ${margin}: with the ${T.HANDOFF_ALLOWANCE} s allowance the last handoff is at ${margin + T.HANDOFF_ALLOWANCE + 1} s left, and the relayer takes it after the allowance`,
      !at(margin + T.HANDOFF_ALLOWANCE) && at(margin + T.HANDOFF_ALLOWANCE + 1) && relayerTakes(margin + 1, margin));
    // E05-06: too late for the relayer is not too late for the buyer's own claim
    const lockOk = left => chk({ ...lock, timeout: NOW + left }, { claimMargin: margin, b: { ...b, terms: { timeout: NOW + left + 4000 } } }).length === 0;
    ok(`margin ${margin}: the seller's lock is accepted down to ${margin / 2 + 1} s left, as the claim by hand`, lockOk(margin) && lockOk(margin / 2 + 1) && !lockOk(margin / 2));
  }
}
ok('a node that does not answer: not handed over', chk(null, { reads: [lock, null] }).some(x => /could not be read/.test(x)));
ok('two nodes that disagree: not handed over', chk(null, { reads: [lock, { ...lock, recipient: 'terra1other' }] }).some(x => /disagree/.test(x)));

group('TronGrid, with fetch replaced');
const NET = { api: 'https://nile.test', htlc: HTLC, usdt: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf' };
const fake = (out, status = 200) => { const f = async (url, init) => { f.last = { url, body: JSON.parse(init.body) }; return new Response(JSON.stringify(out), { status }); }; return f; };
let f = fake({ result: { result: true }, transaction: { txID: 'aa', raw_data: {} } });
const tx = await T.buildCall(NET, { owner: BUYER_TRON, contract: HTLC, sig: T.SIG.lock, param: enc, callValue: 13960000n, feeLimit: 150000000 }, f);
ok('the call is built by the node from this wallet’s bytes', tx.txID === 'aa' && f.last.url === 'https://nile.test/wallet/triggersmartcontract' &&
  f.last.body.parameter === enc && f.last.body.call_value === 13960000 && /^41[0-9a-f]{40}$/.test(f.last.body.owner_address) && /^41[0-9a-f]{40}$/.test(f.last.body.contract_address) && f.last.body.visible === false);
err = '';
try { await T.buildCall(NET, { owner: BUYER_TRON, contract: HTLC, sig: 'x', param: '', feeLimit: 1 }, fake({ result: { code: 'CONTRACT_VALIDATE_ERROR', message: Buffer.from('balance is not sufficient').toString('hex') } })); } catch (e) { err = e.message; }
ok('a node that refuses to build says why', /balance is not sufficient/.test(err), err);
ok('a balance is read from the token’s answer', (await T.usdtBalance(NET, BUYER_TRON, fake({ constant_result: ['0'.repeat(58) + '0f4240'] }))) === 1000000n);
ok('TRX from the account', (await T.trxBalance(NET, BUYER_TRON, fake({ balance: 25000000 }))) === 25000000n);
ok('a broadcast answers the id', (await T.broadcast(NET, { txID: 'bb', signature: ['x'] }, fake({ result: true, txid: 'bb' }))) === 'bb');
ok('a duplicate broadcast is not an error', (await T.broadcast(NET, { txID: 'bb', signature: ['x'] }, fake({ code: 'DUP_TRANSACTION_ERROR' }))) === 'bb');
ok('a receipt not in a block yet reads null', (await T.receipt(NET, 'bb', fake({}))) === null);
ok('a successful receipt', (await T.receipt(NET, 'bb', fake({ id: 'bb', receipt: { result: 'SUCCESS' } }))).ok === true);
ok('a reverted receipt is not ok', (await T.receipt(NET, 'bb', fake({ id: 'bb', result: 'FAILED', receipt: { result: 'REVERT' } }))).ok === false);

group('an approve TronLink built again with another cap');
const OWNER = 'TLJpMBDgaXN7XufujoNFEwB4kjfKQgoM4N';
const apx = async (cap, over = {}) => ({ txID: 'zz', raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: Object.assign({
  owner_address: OWNER, contract_address: NET.usdt, data: T.APPROVE_SELECTOR + (await T.encodeApprove(HTLC, cap)) }, over) } }] } });
let a = await T.approveOf(await apx(2000000n));
ok('read back: owner, token, spender and the cap typed in the wallet', a && a.owner === await H.tronHex(OWNER) && a.token === await H.tronHex(NET.usdt) &&
  a.spender === await H.tronHex(HTLC) && a.cap === 2000000n);
a = await T.approveOf(await apx(1n, { owner_address: '41' + (await H.tronHex(OWNER)) }));
ok('hex addresses read the same', a && a.owner === await H.tronHex(OWNER));
ok('another call than approve is not taken for one', (await T.approveOf(await apx(1n, { data: 'a9059cbb' + (await T.encodeApprove(HTLC, 1n)) }))) === null);
ok('an approve with TRX attached is not taken', (await T.approveOf(await apx(1n, { call_value: 5 }))) === null);
ok('a spender other than the pinned contract shows', (await T.approveOf({ txID: 'y', raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: {
  owner_address: OWNER, contract_address: NET.usdt, data: T.APPROVE_SELECTOR + (await T.encodeApprove(MY_TRON, 1n)) } } }] } })).spender === await H.tronHex(MY_TRON));
ok('the approve selector is keccak("approve(address,uint256)")', hex(H.keccak256(new TextEncoder().encode(T.SIG.approve))).slice(0, 8) === T.APPROVE_SELECTOR);

group('the signing window (a phone over WalletConnect)');
{
  // a node-built transaction, and the same one with a later expiration, both encoded
  // by TronWeb (utils.transaction.txJsonToPb / txPbToRawDataHex / txPbToTxID)
  const raw = { contract: [{ type: 'TriggerSmartContract' }], expiration: 1796914000000 };
  const tx = { visible: false, raw_data: raw, raw_data_hex: '0a021a2b22080123456789abcdef4080e1ae83a6345aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a1541aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa121541bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2244a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000123470a08cab83a634900180a3c347', txID: 'fd657a0cdb3ed40eb6310f099cf74b5d26afa3745623f678d179a470f0fd2722' };
  const out = await T.withExpiration(tx, 1796914600000);
  ok('raw_data_hex is TronWeb\u2019s with the new expiration', out.raw_data_hex === '0a021a2b22080123456789abcdef40c0b0d383a6345aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a1541aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa121541bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2244a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000123470a08cab83a634900180a3c347');
  ok('the txID is its sha256, as TronWeb computes it', out.txID === '3abdc56368eceabc9c5b29642522d4b663e5d508802930c0e883bd6ac72a14cb');
  ok('raw_data.expiration follows, the rest of the transaction is kept', out.raw_data.expiration === 1796914600000 && out.raw_data.contract === raw.contract && out.visible === false);
  ok('the original is not changed', tx.raw_data.expiration === 1796914000000 && tx.txID === 'fd657a0cdb3ed40eb6310f099cf74b5d26afa3745623f678d179a470f0fd2722');
  let bad = '';
  try { await T.withExpiration({ raw_data: {}, raw_data_hex: '0a021a2b' }, 1); } catch (e) { bad = e.message; }
  ok('raw data without an expiration is refused, not signed as is', /no expiration/.test(bad), bad);
  ok('the window is ten minutes', T.SIGN_WINDOW_MS === 600000);
}

group('#86: what a buy costs before signing');
{
  // Nans' numbers: 100 USDT, 1 USDT fee, quote 10.36 TRX (both receivers hold USDT), 100 sun energy, TRX at 0.271
  const c = T.buyCost({ usdt: 100000000n, fee: 1000000n, networkFee: 10360000n, energyPrice: 100, trxUsd: 0.271 });
  ok('own approve + lock: 110,000 energy at 100 sun + 1 TRX bandwidth = 12 TRX', c.ownSun === 12000000n, String(c.ownSun));
  ok('all TRX: 22.36', c.trxSun === 22360000n, String(c.trxSun));
  ok('in USD: 22.36 x 0.271 = 6.06 + the 1 USDT fee = 7.06', c.feesUsd === 7059560n, String(c.feesUsd));
  ok('as a share of the deal: 7.0596% rounded once to 7.06', c.pct === 7.06, String(c.pct));
  ok('shown as $7.06 and 7.06% (cents and the share rounded once, at display)', T.usdTxt(c.feesUsd) === '$7.06' && T.pctTxt(c.pct) === '7.06%', T.usdTxt(c.feesUsd) + ' ' + T.pctTxt(c.pct));
  ok('cents round half up, thousands grouped', T.usdTxt(5000n) === '$0.01' && T.usdTxt(4999n) === '$0.00' && T.usdTxt(1234565000n) === '$1,234.57' && T.usdTxt(0n) === '$0.00');
  const share = fee => T.buyCost({ usdt: 100000000n, fee, networkFee: 0n, energyPrice: 0, trxUsd: 1 }).pct;   // 1 TRX of bandwidth at $1, plus the fee
  ok('the share rounds half up once: 1.1249% -> 1.12, 1.125% -> 1.13', share(124900n) === 1.12 && share(125000n) === 1.13, share(124900n) + ' ' + share(125000n));
  ok('the approve is a flag, not read back from the energy price', c.approve === true);
  const a = T.buyCost({ usdt: 100000000n, fee: 1000000n, networkFee: 10360000n, energyPrice: 100, trxUsd: 0.271, approve: false });
  ok('already approved: the approve energy is left out', a.ownSun === 9700000n && a.approve === false);
  const cheap = T.buyCost({ usdt: 100000000n, fee: 1000000n, networkFee: 10360000n, energyPrice: 1, trxUsd: 0.271 });
  ok('at a very low energy price the label still follows the approve', cheap.approve === true);
  // DEC05: the energy the quote gives (USDT at 4.4 times on mainnet), and 20% more of the buyer's own part to hold, never counted as a fee
  const m = T.buyCost({ usdt: 100000000n, fee: 1000000n, networkFee: 39256000n, energyPrice: 100, trxUsd: 0.271, lockEnergy: '209400', approveEnergy: '101200' });
  ok('mainnet: approve + lock 310,600 energy = 32.06 TRX', m.ownSun === 32060000n, String(m.ownSun));
  ok('expected 71.316 TRX, to hold 77.728', m.trxSun === 71316000n && m.holdSun === 77728000n, m.trxSun + ' ' + m.holdSun);
  ok('the dollars and the share follow what it costs, not what is held', m.feesUsd === 1000000n + 19326636n && m.pct === 20.33, m.feesUsd + ' ' + m.pct);
  ok('the 20% is on the own part only: 22.36 expected, 24.76 to hold', c.holdSun === 24760000n && a.holdSun === 22000000n, c.holdSun + ' ' + a.holdSun);
  for (const bad of [undefined, null, '', 'x', '0', -5]) ok('an energy the quote does not give (' + bad + '): the measured one', T.buyCost({ usdt: 1n, fee: 0n, networkFee: 0n, energyPrice: 100, lockEnergy: bad, approveEnergy: bad }).ownSun === 12000000n);
  const n = T.buyCost({ usdt: 100000000n, fee: 1000000n, networkFee: 10360000n, energyPrice: 100, trxUsd: null });
  ok('no TRX price: TRX only, no USD or share', n.feesUsd === null && n.pct === null && n.trxSun === 22360000n);
}
group('audit C022: relayState reads the relayer’s answer');
{
  const t = { chain: 'tron', terraLockId: 1, lock: 'ab', done: false };
  ok('200 with withheld: held', T.relayState(200, Object.assign({}, t, { withheld: true })) === 'held');
  ok('202 pending: retrying', T.relayState(202, Object.assign({}, t, { pending: true })) === 'retrying');
  ok('200, no hold: accepted', T.relayState(200, t) === 'accepted');
  ok('200 with no usable body: unknown', T.relayState(200, null) === 'unknown' && T.relayState(200, {}) === 'unknown' && T.relayState(200, 'ok') === 'unknown');
  ok('429 and 503: unavailable', T.relayState(429, { error: 'x' }) === 'unavailable' && T.relayState(503, null) === 'unavailable');
}
report();
