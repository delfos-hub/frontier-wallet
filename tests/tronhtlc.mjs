/* The Tron side of the USDT <-> LUNC swap, as shipped (assets/js/tron-htlc.js).

   The lock id is what ties a take to a funded Tron lock: the contract stores
   only state[keccak256(abi.encode(terms))]. A wrong keccak or a wrong word
   order here would have the seller read the state of some other id - always
   "none" - or, worse, match a lock with other terms. The vectors come from
   the offers Worker's tron.mjs (@noble/hashes), which matched HtlcTron on
   Nile in the e2e runs. Then the seller's check, against the offer this device
   signed: every way a take can try to pay someone else, or too little. */
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const H = await import(pathToFileURL(path.join(SRC, 'tron-htlc.js')).href);
const hex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');

group('keccak256 and Tron addresses');
ok('keccak256 of nothing', hex(H.keccak256(new Uint8Array(0))) === 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
ok('keccak256 across a block boundary (200 bytes)',
  hex(H.keccak256(new Uint8Array(200).map((_, i) => i))) === 'bfb0aa97863e797943cf7c33bb7e880bb4543f3d2703c0923c6901c2af57b890');
ok('a Tron address to its 20 bytes', (await H.tronHex('TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWD')) === 'e42b420434518b231d24f9d6314f1a6b34e432ab');
ok('and back', (await H.tronB58('e42b420434518b231d24f9d6314f1a6b34e432ab')) === 'TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWD');
ok('a typo fails the checksum', (await H.tronHex('TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWE')) === null);
ok('a TON or Terra address is not a Tron one', !(await H.isTron('terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l')) && !(await H.isTron('UQ' + 'A'.repeat(46))));

const NOW = 1_800_000_000;
const ME = 'terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l', BUYER = 'terra1x6ssv5nvukgzuqd3ztmt3sy8uqmyl4qk8nwc3n';
const MY_TRON = 'TWmetQX33vzLWBf4N8JwdnQYPri4ydNtWD', BUYER_TRON = 'TLJpMBDgaXN7XufujoNFEwB4kjfKQgoM4N';
const FEE_TO = 'TKsU8iuie9RWvysdNEmPbXH4c5L9ozzJLp', RELAYER = 'TG8HLGQcipX7tYXf5hDFf2oCazjFahTrBp';
const VEC = { hash: 'ab'.repeat(32), amount: '6000', fee: '1000000', network_fee: '13960000', timeout: 1800000000,
  taker_ref: 'cd'.repeat(32), recipient: MY_TRON, refund_to: BUYER_TRON, fee_to: FEE_TO, relayer: RELAYER };
ok('the lock id is the Worker’s and HtlcTron’s', (await H.lockIdOf(VEC)) === 'f8e4f2127e39875b9d8b96151dbdee8742c065a67d7a7afbaa512bfc5b19ff84');
ok('one field changed, another id', (await H.lockIdOf({ ...VEC, amount: '6001' })) !== 'f8e4f2127e39875b9d8b96151dbdee8742c065a67d7a7afbaa512bfc5b19ff84');

group('the pinned Tron rules');
const PIN = { htlc: 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1', usdt: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', fee_to: FEE_TO, relayer: RELAYER, fee_bps: 30, min_fee: '1000000' };
const TERRA = { htlc: 'terra1htlc', policy: { t_terra_sec: 1200, terra_gap_sec: 900, min_terra_left_sec: 900, report_slack_sec: 300, answer_window_sec: 900 } };
const W = { chain: 'tron', network: 'testnet', tron_htlc: PIN.htlc, usdt: PIN.usdt, fee_to: FEE_TO, relayer: RELAYER, fee_bps: 30, min_fee: '1000000',
  min_deal: null, max_deal: null, min_tron_left_sec: 3300, terra_htlc: 'terra1htlc', t_terra_sec: 1200, terra_gap_sec: 900,
  min_terra_left_sec: 900, report_slack_sec: 300, answer_window_sec: 900 };
const P = H.pinTronPolicy(PIN, TERRA, W);
ok('the Worker’s rules as pinned are taken', P.fee_to === FEE_TO && P.t_terra_sec === 1200);
for (const [k, v, why] of [['fee_to', BUYER_TRON, 'another treasury'], ['relayer', BUYER_TRON, 'another relayer'], ['tron_htlc', BUYER_TRON, 'another contract'],
  ['min_fee', '1', 'a smaller fee'], ['terra_gap_sec', 60, 'a shorter gap'], ['terra_htlc', 'terra1other', 'another Terra contract']]) {
  let err = '';
  try { H.pinTronPolicy(PIN, TERRA, { ...W, [k]: v }); } catch (e) { err = e.message; }
  ok('a Worker naming ' + why + ' is refused', !!err, err);
}

group('the seller checks a Tron take against the offer it signed');
const OFFER = { type: 'htlc-offer-tron', v: 1, network: 'testnet', maker: ME, maker_tron: MY_TRON,
  min_lunc: '100000000', max_lunc: '1000000000', total_lunc: '1000000000', price: '40000000', expires: NOW + 3600 };
const LUNC = '500000000';
async function take(over = {}, termsOver = {}){
  const terms = { hash: 'ab'.repeat(32), amount: String(H.usdtFor(LUNC, OFFER.price)), fee: '1000000', network_fee: '13960000',
    timeout: NOW + 30 * 3600, taker_ref: await H.takeRefOf(BUYER, 'o1', LUNC), recipient: MY_TRON, refund_to: BUYER_TRON,
    fee_to: FEE_TO, relayer: RELAYER, ...termsOver };
  return { offer_id: 'o1', lock_id: await H.lockIdOf(terms), hash: 'ab'.repeat(32), taker_terra: BUYER, lunc: LUNC,
    created: NOW - 60, terms, ...over };
}
let STATE = 'open', CLOCK = '';
const check = (t, env = {}) => H.checkTronTake(Object.assign({ policy: P, offer: OFFER, me: ME, mine: {}, now: () => NOW,
  state: async () => STATE, clockProblem: async () => CLOCK }, env), t);

let r = await check(await take());
ok('a take that matches the signed offer and an open lock passes', r.problems.length === 0, r.problems.join('; '));
ok('the Terra lock ends T_terra from now, inside the gap', r.timeout === NOW + 1200);
r = await check(await take({}, { recipient: BUYER_TRON }));
ok('a lock paying another Tron address is refused', r.problems.some(p => /does not pay your Tron address/.test(p)));
r = await check(await take({}, { amount: '1' }));
ok('a lock with too little USDT is refused', r.problems.some(p => /too little USDT/.test(p)));
r = await check(await take({}, { taker_ref: 'ee'.repeat(32) }));
ok('a lock committed to another take is refused', r.problems.some(p => /another take/.test(p)));
r = await check(await take({}, { fee_to: BUYER_TRON }));
ok('a lock paying its fee elsewhere is refused', r.problems.some(p => /treasury/.test(p)));
r = await check(await take({}, { relayer: BUYER_TRON }));
ok('a lock naming another relayer is refused', r.problems.some(p => /another relayer/.test(p)));
let t = await take(); t.lock_id = 'ff'.repeat(32);
r = await check(t);
ok('terms that are not the lock’s own are refused (a Worker swapping them)', r.problems.some(p => /not the ones of this Tron lock/.test(p)));
t = await take(); t.hash = 'ee'.repeat(32);
r = await check(t);
ok('a take whose hash is not its lock’s is refused', r.problems.some(p => /another hash/.test(p)));
STATE = 'none'; r = await check(await take()); STATE = 'open';
ok('no lock on Tron yet: refused', r.problems.some(p => /not on Tron/.test(p)));
STATE = 'refunded'; r = await check(await take()); STATE = 'open';
ok('a refunded lock: refused', r.problems.some(p => /refunded/.test(p)));
r = await check(await take(), { state: async () => { throw new Error('Tron could not be read (503)'); } });
ok('Tron unreadable: not answered', r.problems.some(p => /could not be read/.test(p)));
r = await check(await take(), { offer: null });
ok('an offer not signed on this device: not answered', r.problems.some(p => /not signed on this device/.test(p)));
r = await check(await take(), { offer: { ...OFFER, type: 'htlc-offer' } });
ok('a TON offer of the same id: not answered', r.problems.some(p => /not signed on this device/.test(p)));
r = await check(await take({ lunc: '50000000' }));
ok('below the smallest part: refused', r.problems.some(p => /outside the amounts/.test(p)));
r = await check(await take(), { offer: { ...OFFER, expires: NOW - 10 } });
ok('an ended offer: refused', r.problems.some(p => /has ended/.test(p)));
r = await check(await take({ held_since: NOW - 300, created: NOW - 60 }), { offer: { ...OFFER, expires: NOW - 10 } });
ok('an intent registered while the offer was live: answered', r.problems.length === 0, r.problems.join('; '));
r = await check(await take({ held_since: NOW - 86400, created: NOW - 60 }), { offer: { ...OFFER, expires: NOW - 10 } });
ok('a held_since from long before the take is not believed', r.problems.some(p => /has ended/.test(p)));
r = await check(await take(), { mine: { other: { id: 7, offer_id: 'o1', lunc: '600000000' } } });
ok('past the offer’s total with this device’s own locks: refused', r.problems.some(p => /more than your offer/.test(p)));
r = await check(await take({}, { timeout: NOW + 1200 }));
ok('a Tron lock ending too soon: refused', r.problems.some(p => /too soon/.test(p)));
CLOCK = 'this device’s clock is 5 min off'; r = await check(await take()); CLOCK = '';
ok('a device clock off the chain: refused', r.problems.some(p => /clock/.test(p)));

group('reading a lock’s state');
const NET = { api: 'https://nile.test', htlc: PIN.htlc };
const fake = out => async (url, init) => { fake.last = { url, body: JSON.parse(init.body) }; return new Response(JSON.stringify(out), { status: 200 }); };
ok('state 1 reads open', (await H.lockState(NET, 'ab'.repeat(32), fake({ result: { result: true }, constant_result: ['0'.repeat(63) + '1'] }))) === 'open');
ok('it asks state(bytes32) of the pinned contract', fake.last.body.function_selector === 'state(bytes32)' && fake.last.body.contract_address === PIN.htlc && fake.last.url === 'https://nile.test/wallet/triggerconstantcontract');
ok('state 2 reads claimed', (await H.lockState(NET, 'ab'.repeat(32), fake({ constant_result: ['0'.repeat(63) + '2'] }))) === 'claimed');
let err = '';
try { await H.lockState(NET, 'ab'.repeat(32), fake({ result: { result: false }, constant_result: [''] })); } catch (e) { err = e.message; }
ok('a failed call is an error, not "none"', /no answer/.test(err));

group('#86 item 2: the seller answers only a solidified lock');
ok('the solidified read asks the walletsolidity endpoint, same call', (await H.solidLockState(NET, 'ab'.repeat(32), fake({ constant_result: ['0'.repeat(63) + '1'] }))) === 'open'
  && fake.last.url === 'https://nile.test/walletsolidity/triggerconstantcontract' && fake.last.body.function_selector === 'state(bytes32)');
r = await check(await take(), { state: async () => 'unconfirmed' });
ok('open in the latest block only: refused for now, with a wait', r.problems.some(p => /not confirmed yet: try again in a minute/.test(p)), JSON.stringify(r.problems));
group('audit C026: luncBoundsFor agrees with the Worker, both bounds inclusive, USDT rounded up');
{
  const admit = (l, p, mn, mx) => { const u = H.usdtFor(l, p); return (!mn || u >= mn) && (!mx || u <= mx); };
  let bad = 0, n = 0;
  for (const p of [1n, 7n, 40n, 99n, 100n, 333n, 40000000n, 100000000n, 123456789n, 3000000000n]) {
    for (const [mn, mx] of [[100000000n, 500000000n], [1n, 2n], [999999n, 1000001n], [12345678n, 87654321n]]) {
      const b = H.luncBoundsFor(p, mn, mx); n++;
      if (!(admit(b.lo, p, mn, 0n) && !admit(b.lo - 1n, p, mn, 0n) && admit(b.hi, p, 0n, mx) && !admit(b.hi + 1n, p, 0n, mx))) { bad++; console.log('  off at', String(p), String(mn), String(mx), JSON.stringify(b, (k, v) => typeof v === 'bigint' ? String(v) : v)); }
    }
  }
  ok(`lo is the least LUNC the Worker admits, hi the most, at ${n} prices and bounds`, bad === 0, bad + ' off');
  const b = H.luncBoundsFor(100000000n, 100000000n, 500000000n);
  ok('F10-51: at 100 micro-USDT per LUNC the minimum is 999,999.990001 LUNC, so 1,000,000 LUNC reaches 100 USDT', b.lo === 999999990001n && b.lo <= 1000000000000n, String(b.lo));
  ok('and 500 USDT is 5,000,000 LUNC', b.hi === 5000000000000n, String(b.hi));
  ok('bounds not set give 0', H.luncBoundsFor(100n, null, null).lo === 0n && H.luncBoundsFor(100n, null, null).hi === 0n);
  // the Worker's own cases (test/tron-intents.test.mjs, PRICE 40 micro-USDT per LUNC): 100 USDT is
  // 2,500,000 LUNC and 500 USDT 12,500,000 LUNC exactly; one uluna under 2,500,000 LUNC still rounds up to 100 USDT
  const w = H.luncBoundsFor(40000000n, 100000000n, 500000000n);
  ok('Worker PRICE 40: lo 2,499,999.975001 LUNC, hi 12,500,000 LUNC', w.lo === 2499999975001n && H.usdtFor(2499999975000n, 40000000n) === 99999999n && w.hi === 12500000000000n, JSON.stringify(w, (k, v) => typeof v === 'bigint' ? String(v) : v));
  ok('and 2,500,000 LUNC less one uluna is 100 USDT, rounded up, as the Worker admits', H.usdtFor(2499999999999n, 40000000n) === 100000000n);
  const n2 = H.luncBoundsFor(99999999n, 100000000n, 500000000n);
  ok('Nans, 21 Dec: at 99.999999 per LUNC the least LUNC for 100 USDT is 1,000,000.000001', n2.lo === 1000000000001n && H.usdtFor(1000000000000n, 99999999n) === 99999999n, String(n2.lo));
}

group('E04-03: the size a deal can have is the one the Worker admits');
{
  // the Worker's rule (offers-worker/src/tron-offers.mjs), written out: within the
  // seller's range and what is left, and worth min_deal to max_deal, price rounded up
  const admits = (o, p, u) => { const usdt = (u * BigInt(o.price) + 999999999999n) / 1000000000000n;
    return u >= BigInt(o.min_lunc) && u <= BigInt(o.max_lunc) && u <= BigInt(o.remaining_lunc) && (!p.min_deal || usdt >= BigInt(p.min_deal)) && (!p.max_deal || usdt <= BigInt(p.max_deal)); };
  let bad = [], checked = 0, none = 0;
  for (const price of ['50000000', '41666660', '99999999', '38000001'])
    for (const [min_lunc, max_lunc, remaining_lunc] of [['1', '11000000000000', '25000000000000'], ['2000000000000', '10000000000000', '25000000000000'], ['300000050000', '6000001000000', '300000050000'], ['1', '25000000000000', '4999999999999']])
      for (const p of [{}, { min_deal: '100000000', max_deal: '500000000' }, { min_deal: '250000000', max_deal: '500000000' }]) {
        const o = { price, min_lunc, max_lunc, remaining_lunc }, r = H.dealRange(o, p);
        if (!r) { none++; for (const u of [1n, BigInt(min_lunc), BigInt(max_lunc), BigInt(remaining_lunc)]) if (admits(o, p, u)) bad.push(['none', price, min_lunc, u]); continue; }
        for (const [u, want] of [[r.lo - 1n, false], [r.lo, true], [r.lo + 1n, r.lo + 1n <= r.hi], [r.hi - 1n, r.hi - 1n >= r.lo], [r.hi, true], [r.hi + 1n, false]]) {
          checked++; if (u > 0n && admits(o, p, u) !== want) bad.push([price, min_lunc, JSON.stringify(p), String(u), want]);
        }
      }
  ok('both ends and one uluna around them, ' + checked + ' amounts; ' + none + ' offers with no deal left', !bad.length && none > 0, bad.slice(0, 3).join(' | '));
}

report();
