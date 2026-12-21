/* The P2P bridge's gatekeeper, against the shipped assets/js/p2p.js.

   understand() decides what may be signed for the widget and writes the words
   the user reads before typing the PIN. A mistake here signs something the
   user did not agree to, so the cases below are the refusals from EMBEDDING.md
   rule 4 and the arithmetic behind the summary. Only the module's imports are
   stubbed; the file itself is the one that ships, with P2P_CONTRACT filled in
   because it is empty until deployment.

       node tests/p2p.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

const P2P = 'terra1f8zjd4rax6ptqn3zqglk5h5lwfjj3esvjt4lgx3d6hdz07gwjufsa2xy6m';
const TOKEN = 'terra1sxhzljjqhnfztc377wghtg80xmav5a99rdzk8xca9hmm3tjq7rzs5ejkdz';
const OTHER = 'terra1ctvrh09s3q2tgxm88vt6zexle8wcf22qwhxe5qa2wchc9e2ynw3qhvksyl';
const ME = 'terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l';
const SOMEONE = 'terra180wgtfvhmxcarmddhwzpapt8pasmvgv5skegx7';

const ORDERS = {
  7: { id: 7, seller: SOMEONE, offer: { native: { denom: 'uluna' } }, offer_total: '1000000000000',
       offer_remaining: '400000000000', ask: { cw20: { address: TOKEN } }, ask_total: '10000000', fee_bps: 10 },
  8: { id: 8, seller: SOMEONE, offer: { cw20: { address: TOKEN } }, offer_total: '5000000',
       offer_remaining: '5000000', ask: { native: { denom: 'uluna' } }, ask_total: '100000000000', fee_bps: 10 },
  11: { id: 11, seller: SOMEONE, offer: { native: { denom: 'ibc/0BB9D8513E8E8E9AE6A9D211D9136E6DA42288DDE6CFAA453A150A4566054DC5' } }, offer_total: '2000000000',
       offer_remaining: '2000000000', ask: { native: { denom: 'ibc/F52112392095A6D6D1B17EF1FE19BE0B39B2A79B8A2B2F55CD721FC7DBF5081F' } }, ask_total: '1996000000', fee_bps: 10 },
  10: { id: 10, seller: SOMEONE, offer: { native: { denom: 'uluna' } }, offer_total: '500000000000',
       offer_remaining: '500000000000', ask: { cw20: { address: TOKEN } }, ask_total: '10000000', fee_bps: 10 },
  12: { id: 12, seller: SOMEONE, offer: { native: { denom: 'uusd' } }, offer_total: '100000000',
       offer_remaining: '100000000', ask: { cw20: { address: TOKEN } }, ask_total: '10000000', fee_bps: 10 },
  // audit C009 / C010: H08-26 (order 35, a 50 USTC cap), L08-03 and H08-27 (36)
  35: { id: 35, seller: SOMEONE, offer: { native: { denom: 'uluna' } }, offer_total: '5000000000000',
       offer_remaining: '5000000000000', ask: { native: { denom: 'uusd' } }, ask_total: '50000000', fee_bps: 0 },
  36: { id: 36, seller: SOMEONE, offer: { native: { denom: 'uluna' } }, offer_total: '5000000000',
       offer_remaining: '5000000000', ask: { native: { denom: 'uusd' } }, ask_total: '50000', fee_bps: 10 },
  9: { id: 9, seller: ME, offer: { native: { denom: 'uluna' } }, offer_total: '2000000',
       offer_remaining: '1500000', ask: { native: { denom: 'uusd' } }, ask_total: '30000', fee_bps: 10 },
};

globalThis.__smart = async (addr, msg) => {
  if (addr === P2P && msg.assets) return { data: { assets: [
    { asset: { cw20: { address: TOKEN } } }, { asset: { native: { denom: 'uluna' } } } ] } };
  if (addr === P2P && msg.order) {
    const o = ORDERS[msg.order.order_id];
    if (!o) throw Object.assign(new Error('not found'), { status: 400 });
    return { data: o };
  }
  if (addr === TOKEN && msg.token_info) return { data: { symbol: 'TUSD', decimals: 6 } };
  throw new Error('unexpected query ' + addr + ' ' + JSON.stringify(msg));
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2p-'));
const stubs = {
  'chain.js': `export const KNOWN_IBC={'ibc/0BB9D8513E8E8E9AE6A9D211D9136E6DA42288DDE6CFAA453A150A4566054DC5':{sym:'USDC.n',dec:6},'ibc/F52112392095A6D6D1B17EF1FE19BE0B39B2A79B8A2B2F55CD721FC7DBF5081F':{sym:'USDC.inj',dec:6}};
export const amt=(r,d)=>Number(r||0)/Math.pow(10,d);
export const fmt=v=>v.toLocaleString('en-US',{maximumFractionDigits:v<1?6:2});
export const smart=(a,m)=>globalThis.__smart(a,m);`,
  'onboarding.js': `export const PIN_LEN=8; export const digitsOnly=e=>e.value; export const dots=()=>{}; export const focusPin=()=>{};`,
  'shell.js': `const ELS={};
const el=sel=>({addEventListener(t,f){(globalThis.__on||(globalThis.__on={}))[sel+':'+t]=f;},appendChild(){},classList:{contains:c=>sel==='#st-p2p'&&c==='on'&&!!globalThis.__screenOn},hidden:true,style:{},textContent:'',innerHTML:'',value:''});
export const $=sel=>ELS[sel]||(ELS[sel]=el(sel)); export const buzz=()=>{}; export const go=()=>{}; export const libs=async()=>{}; export const report=()=>{};`,
  'state.js': `export const S={ADDR:'${ME}',MNEMONIC:'x',SAVED:{addr:'${ME}',blob:{}}};`,
  'storage.js': `export const decryptSeed=async()=>'x';`,
  // __txMode: 'lost' (signed, then the broadcast answer is lost), 'pending'
  // (not in a block in time), 'failed' (in a block with a code), else confirmed
  'tx.js': `export const dryRunSwap=async()=>({gasFee:1}); export const sendSwap=async(a,st,mn,net,memo,fee,onSigned)=>{(globalThis.__sent||(globalThis.__sent=[])).push(a);const m=globalThis.__txMode;if(onSigned)await onSigned('AB'.repeat(32));if(m==='lost')throw new Error('socket hang up');return {hash:'AB'.repeat(32),wait:async()=>{if(m==='failed')throw new Error('failed on chain (code 5): out of funds');return m==='pending'?null:true;}};};`,
};
for (const [f, src] of Object.entries(stubs)) fs.writeFileSync(path.join(dir, f), src);
// amount.js has no imports and no DOM: the shipped one
fs.copyFileSync(path.resolve('assets/js/amount.js'), path.join(dir, 'amount.js'));

const shipped = fs.readFileSync(path.resolve('assets/js/p2p.js'), 'utf8')
  .replace(/\?v=[0-9a-f]+/g, '');
const LISTENERS = [];
globalThis.window = { addEventListener(t, f){ if (t === 'message') LISTENERS.push(f); } };
globalThis.location = { origin: 'https://delfos-hub.github.io' };
globalThis.atob = s => Buffer.from(s, 'base64').toString('binary');

async function load(contract){
  // whatever address ships (empty before the deploy, columbus-5's after),
  // the test runs against its own
  const src = shipped.replace(/const P2P_CONTRACT = '[^']*';/, "const P2P_CONTRACT = '" + contract + "';");
  const f = path.join(dir, 'p2p-' + Math.random().toString(36).slice(2) + '.js');
  fs.writeFileSync(f, src);
  return import(pathToFileURL(f).href);
}

let pass = 0, fail = 0;
async function expect(name, fn){
  try { await fn(); pass++; console.log('  ok   ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}
const refused = async (m, req, re) => {
  let got = null;
  try { await m.understand(req); } catch (e) { got = e.message; }
  if (!got) throw new Error('was allowed');
  if (re && !re.test(got)) throw new Error('refused for the wrong reason: ' + got);
};
const lineOf = (plan, k) => (plan.lines.find(l => l[0] === k) || [])[1] || '';
const hook = o => Buffer.from(JSON.stringify(o)).toString('base64');

const empty = await load('');
const m = await load(P2P);

console.log('p2p bridge');
await expect('no contract configured: every execute refused', () =>
  refused(empty, { contract: P2P, msg: { cancel_order: { order_id: 9 } }, funds: [] }, /not deployed/));

await expect('admin call on the P2P contract refused', () =>
  refused(m, { contract: P2P, msg: { update_config: { paused: true } }, funds: [] }, /not allowed/));
await expect('distribute_fees refused (not a user action here)', () =>
  refused(m, { contract: P2P, msg: { distribute_fees: { asset: { native: { denom: 'uluna' } } } }, funds: [] }, /not allowed/));
await expect('two actions in one msg refused', () =>
  refused(m, { contract: P2P, msg: { cancel_order: { order_id: 9 }, fill_order: { order_id: 7 } }, funds: [] }, /not allowed/));
await expect('call to an unrelated contract refused', () =>
  refused(m, { contract: OTHER, msg: { send: { contract: P2P, amount: '1', msg: hook({ fill_order: { order_id: 8 } }) } }, funds: [] }, /not listed/));
await expect('CW20 transfer refused', () =>
  refused(m, { contract: TOKEN, msg: { transfer: { recipient: SOMEONE, amount: '5' } }, funds: [] }, /only a CW20 send/));
await expect('CW20 send to anything but the P2P contract refused', () =>
  refused(m, { contract: TOKEN, msg: { send: { contract: OTHER, amount: '5', msg: hook({ fill_order: { order_id: 8 } }) } }, funds: [] }, /must go to the P2P/));
await expect('CW20 increase_allowance refused', () =>
  refused(m, { contract: TOKEN, msg: { increase_allowance: { spender: P2P, amount: '5' } }, funds: [] }, /only a CW20 send/));
await expect('CW20 send with an unknown hook refused', () =>
  refused(m, { contract: TOKEN, msg: { send: { contract: P2P, amount: '5', msg: hook({ distribute_fees: {} }) } }, funds: [] }, /hook is not allowed/));
await expect('CW20 send carrying native funds refused', () =>
  refused(m, { contract: TOKEN, msg: { send: { contract: P2P, amount: '5', msg: hook({ fill_order: { order_id: 7 } }) } }, funds: [{ denom: 'uluna', amount: '1' }] }, /must not carry/));
await expect('two coins refused', () =>
  refused(m, { contract: P2P, msg: { fill_order: { order_id: 8 } }, funds: [{ denom: 'uluna', amount: '1' }, { denom: 'uusd', amount: '1' }] }, /at most one/));
await expect('cancel with funds attached refused', () =>
  refused(m, { contract: P2P, msg: { cancel_order: { order_id: 9 } }, funds: [{ denom: 'uluna', amount: '1' }] }, /must not carry/));
await expect('cancelling somebody else\'s order refused', () =>
  refused(m, { contract: P2P, msg: { cancel_order: { order_id: 7 } }, funds: [] }, /not yours/));
await expect('paying an order with the wrong asset refused', () =>
  refused(m, { contract: P2P, msg: { fill_order: { order_id: 7 } }, funds: [{ denom: 'uluna', amount: '100' }] }, /different payment asset/));

await expect('native create_order described from the funds', async () => {
  const p = await m.understand({ contract: P2P, msg: { create_order: { ask: { cw20: { address: TOKEN } }, ask_total: '10000000', ttl: null } },
    funds: [{ denom: 'uluna', amount: '1000000000000' }] });
  if (lineOf(p, 'Action') !== 'Sell 1,000,000 LUNC') throw new Error(lineOf(p, 'Action'));
  if (!/^10 TUSD \(terra1sxhz/.test(lineOf(p, 'For'))) throw new Error(lineOf(p, 'For'));
  if (p.steps.length !== 1 || p.steps[0].contract !== P2P) throw new Error('steps changed');
});
await expect('CW20 fill: pays, gets proportional share minus 0.1%, excess refunded', async () => {
  // order 7: 1,000,000 LUNC for 10 TUSD, 400,000 LUNC left. Paying 5 TUSD would
  // buy 500,000 - capped at 400,000, which costs 4 TUSD, 1 TUSD comes back.
  const p = await m.understand({ contract: TOKEN, msg: { send: { contract: P2P, amount: '5000000', msg: hook({ fill_order: { order_id: 7, min_offer_out: null } }) } }, funds: [] });
  if (!/^4 TUSD [^(]*\(terra1[^)]*\) \(1 TUSD .* of the 5 TUSD .* sent comes back\)$/.test(lineOf(p, 'You pay'))) throw new Error(lineOf(p, 'You pay'));
  if (!/about 399,600 LUNC, before the chain burn tax/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
});
await expect('native fill of a CW20 order, minimum shown', async () => {
  // order 8: 5 TUSD for 100,000 LUNC. 20,000 LUNC buys 1 TUSD, minus 0.1%.
  const p = await m.understand({ contract: P2P, msg: { fill_order: { order_id: 8, min_offer_out: '990000' } }, funds: [{ denom: 'uluna', amount: '20000000000' }] });
  if (!/about 0\.999 TUSD/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
  if (!/^0\.99 TUSD/.test(lineOf(p, 'Minimum'))) throw new Error(lineOf(p, 'Minimum'));
});
await expect('Noble USDC named USDC.n, not a hash', async () => {
  const USDC = 'ibc/0BB9D8513E8E8E9AE6A9D211D9136E6DA42288DDE6CFAA453A150A4566054DC5';
  const p = await m.understand({ contract: P2P, msg: { create_order: { ask: { native: { denom: USDC } }, ask_total: '47000000', ttl: null } },
    funds: [{ denom: 'uluna', amount: '1000000000000' }] });
  if (lineOf(p, 'For') !== '47 USDC.n') throw new Error(lineOf(p, 'For'));
});
await expect('Injective USDC named USDC.inj', async () => {
  const INJ = 'ibc/F52112392095A6D6D1B17EF1FE19BE0B39B2A79B8A2B2F55CD721FC7DBF5081F';
  const p = await m.understand({ contract: P2P, msg: { create_order: { ask: { native: { denom: INJ } }, ask_total: '47000000', ttl: null } },
    funds: [{ denom: 'uluna', amount: '1000000000000' }] });
  if (lineOf(p, 'For') !== '47 USDC.inj') throw new Error(lineOf(p, 'For'));
});
await expect('a look-alike IBC denom is not called USDC', async () => {
  const p = await m.understand({ contract: P2P, msg: { create_order: { ask: { native: { denom: 'ibc/0BB9D85000000000000000000000000000000000000000000000000000000000' } }, ask_total: '1000000', ttl: null } },
    funds: [{ denom: 'uluna', amount: '1000000' }] });
  if (/USDC/.test(lineOf(p, 'For'))) throw new Error(lineOf(p, 'For'));
});
await expect('USDC payout carries no burn-tax note', async () => {
  const p = await m.understand({ contract: P2P, msg: { fill_order: { order_id: 11, min_offer_out: null } },
    funds: [{ denom: 'ibc/F52112392095A6D6D1B17EF1FE19BE0B39B2A79B8A2B2F55CD721FC7DBF5081F', amount: '998000000' }] });
  if (/burn tax/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
  if (!/USDC\.n/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
});
await expect('USTC payout carries the burn-tax note too', async () => {
  // order 12: 100 USTC for 10 TUSD. 1 TUSD buys 10 USTC, minus 0.1%.
  const p = await m.understand({ contract: TOKEN, msg: { send: { contract: P2P, amount: '1000000', msg: hook({ fill_order: { order_id: 12, min_offer_out: null } }) } }, funds: [] });
  if (!/about 9\.99 USTC, before the chain burn tax/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
});
await expect('own cancel allowed and described', async () => {
  const p = await m.understand({ contract: P2P, msg: { cancel_order: { order_id: 9 } }, funds: [] });
  if (!/^1\.5 LUNC/.test(lineOf(p, 'Returned to you'))) throw new Error(lineOf(p, 'Returned to you'));
});

const fillMsg = (id, amount, min) => ({ contract: TOKEN, funds: [],
  msg: { send: { contract: P2P, amount: amount, msg: hook({ fill_order: { order_id: id, min_offer_out: min } }) } } });
const refusedBatch = async (mod, msgs, re) => {
  let got = null;
  try { await mod.understandBatch(msgs); } catch (e) { got = e.message; }
  if (!got) throw new Error('was allowed');
  if (re && !re.test(got)) throw new Error('refused for the wrong reason: ' + got);
};

console.log('\nexecute-batch');
await expect('no contract configured: batch refused', () =>
  refusedBatch(empty, [fillMsg(7, '1', '1'), fillMsg(10, '1', '1')], /not deployed/));
await expect('a single fill is not a batch', () =>
  refusedBatch(m, [fillMsg(7, '2000000', '1')], /2 to 10/));
await expect('more than 10 fills refused', () =>
  refusedBatch(m, Array.from({ length: 11 }, (_, i) => fillMsg(7, '1', '1')), /2 to 10/));
await expect('a fill without min_offer_out refused', () =>
  refusedBatch(m, [fillMsg(7, '2000000', '1'), fillMsg(10, '5000000', null)], /needs min_offer_out/));
await expect('the same order twice refused', () =>
  refusedBatch(m, [fillMsg(7, '2000000', '1'), fillMsg(7, '1000000', '1')], /appears twice/));
await expect('fills on two different pairs refused', () =>
  refusedBatch(m, [fillMsg(7, '2000000', '1'), { contract: P2P, funds: [{ denom: 'uluna', amount: '20000000000' }], msg: { fill_order: { order_id: 8, min_offer_out: '1' } } }], /one pair|different payment/));
await expect('a cancel inside a batch refused', () =>
  refusedBatch(m, [fillMsg(7, '2000000', '1'), { contract: P2P, funds: [], msg: { cancel_order: { order_id: 9 } } }], /only fill orders/));
await expect('a CW20 transfer smuggled into a batch refused', () =>
  refusedBatch(m, [fillMsg(7, '2000000', '1'), { contract: TOKEN, funds: [], msg: { transfer: { recipient: SOMEONE, amount: '5' } } }], /only a CW20 send/));
await expect('sweep of two orders summed as one trade', async () => {
  // #7: 2 TUSD buys 200,000 LUNC; #10 (twice the price): 5 TUSD buys 250,000.
  // Net of 0.1%: 199,800 + 249,750 = 449,550 LUNC for 7 TUSD.
  const p = await m.understandBatch([fillMsg(7, '2000000', '199000000000'), fillMsg(10, '5000000', '249000000000')]);
  if (p.steps.length !== 2) throw new Error('steps: ' + p.steps.length);
  if (!/^Buy from 2 orders \(#7, #10\)$/.test(lineOf(p, 'Action'))) throw new Error(lineOf(p, 'Action'));
  if (!/^7 TUSD/.test(lineOf(p, 'You pay'))) throw new Error(lineOf(p, 'You pay'));
  if (!/about 449,550 LUNC/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
  if (!/^448,000 LUNC in total/.test(lineOf(p, 'Minimum'))) throw new Error(lineOf(p, 'Minimum'));
  if (!/^0\.00002 TUSD/.test(lineOf(p, 'Worst price'))) throw new Error(lineOf(p, 'Worst price'));
  if (!/^0\.000016 TUSD/.test(lineOf(p, 'Average price'))) throw new Error(lineOf(p, 'Average price'));
});

await expect('audit C009: a minimum is shown to the unit (L08-03: 2,460.0375 LUNC, H08-27: 4.995 LUNC), also in French', async () => {
  const fill = (id, pay, min) => ({ contract: P2P, msg: { fill_order: { order_id: id, min_offer_out: min } }, funds: [{ denom: 'uusd', amount: pay }] });
  let p = await m.understand(fill(35, '25000000', '2460037500'));
  if (!/^2,460\.0375 LUNC or the trade is cancelled$/.test(lineOf(p, 'Minimum'))) throw new Error(lineOf(p, 'Minimum'));
  p = await m.understand(fill(36, '50000', '4995000'));
  if (!/^4\.995 LUNC /.test(lineOf(p, 'Minimum'))) throw new Error(lineOf(p, 'Minimum'));
  if (!/^about 4,995 LUNC/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
  globalThis.document = { documentElement: { lang: 'fr' } };
  try {
    p = await m.understand(fill(35, '25000000', '2460037500'));
    if (!/^2\s460,0375 LUNC /.test(lineOf(p, 'Minimum'))) throw new Error(lineOf(p, 'Minimum'));
  } finally { delete globalThis.document; }
  // a batch keeps each minimum to its order: the total is their exact sum
  const b = await m.understandBatch([fill(35, '25000000', '2460037500'), fill(36, '50000', '4995000')]);
  if (!/^2,465\.0325 LUNC in total/.test(lineOf(b, 'Minimum'))) throw new Error(lineOf(b, 'Minimum'));
});
await expect('audit C010: a 50 USTC cap paid with 49.999999, 50 and 50.000001: 0, 0 and 0.000001 USTC back, the payment never over the cap', async () => {
  const pay = a => m.understand({ contract: P2P, msg: { fill_order: { order_id: 35, min_offer_out: null } }, funds: [{ denom: 'uusd', amount: a }] });
  let p = await pay('49999999');
  if (lineOf(p, 'You pay') !== '49.999999 USTC') throw new Error(lineOf(p, 'You pay'));
  p = await pay('50000000');
  if (lineOf(p, 'You pay') !== '50 USTC') throw new Error(lineOf(p, 'You pay'));
  p = await pay('50000001');
  if (lineOf(p, 'You pay') !== '50 USTC (0.000001 USTC of the 50.000001 USTC sent comes back)') throw new Error(lineOf(p, 'You pay'));
  if (!/^about 5,000,000 LUNC/.test(lineOf(p, 'You get'))) throw new Error(lineOf(p, 'You get'));
});

console.log('\nnetwork and account (widgets EMBEDDING.md)');
{
  const { S } = await import(pathToFileURL(path.join(dir, 'state.js')).href);
  const FRAMEWIN = { posted: [], postMessage(msg, origin){ this.posted.push({ msg, origin }); } };
  const dom = { createElement: () => ({ setAttribute(){}, contentWindow: FRAMEWIN, className: '', textContent: '', appendChild(){} }), addEventListener(){} };
  globalThis.document = dom;
  const w = await load(P2P);
  const onMessage = LISTENERS[LISTENERS.length - 1];
  w.openMarket();
  const ORIGIN = (fs.readFileSync(path.resolve('assets/js/p2p.js'), 'utf8').match(/const WIDGET_ORIGIN = '([^']+)'/) || [])[1];
  const send = data => { FRAMEWIN.posted.length = 0; onMessage({ source: FRAMEWIN, origin: ORIGIN, data: Object.assign({ channel: 'delfos-p2p-wallet' }, data) }); return FRAMEWIN.posted[0] && FRAMEWIN.posted[0].msg; };
  const tick = () => new Promise(r => setTimeout(r, 20));
  const cancel9 = { contract: P2P, msg: { cancel_order: { order_id: 9 } }, funds: [] };

  await expect('the address reply names the network', async () => {
    const r = send({ type: 'get-address', id: 'a1', chainId: 'columbus-5' });
    if (!r || r.type !== 'address' || r.address !== ME || r.chainId !== 'columbus-5') throw new Error(JSON.stringify(r));
  });
  await expect('an older widget (no chainId) still gets the address', async () => {
    const r = send({ type: 'get-address', id: 'a2' });
    if (!r || r.type !== 'address' || r.address !== ME) throw new Error(JSON.stringify(r));
  });
  await expect('a widget built for another network gets no address', async () => {
    const r = send({ type: 'get-address', id: 'a3', chainId: 'rebel-2' });
    if (!r || r.type !== 'error' || r.status !== 'rejected' || !/wrong network.*rebel-2/.test(r.message) || r.address) throw new Error(JSON.stringify(r));
  });
  await expect('execute for another network refused before anything is shown', async () => {
    globalThis.__screenOn = true;
    const r = send(Object.assign({ type: 'execute', id: 'e1', chainId: 'rebel-2', expectedAddress: ME }, cancel9));
    if (!r || r.type !== 'error' || r.status !== 'rejected' || !/wrong network/.test(r.message)) throw new Error(JSON.stringify(r));
  });
  await expect('execute for another account refused before anything is shown', async () => {
    const r = send(Object.assign({ type: 'execute', id: 'e2', chainId: 'columbus-5', expectedAddress: SOMEONE }, cancel9));
    if (!r || r.type !== 'error' || r.status !== 'rejected' || !/wrong account/.test(r.message)) throw new Error(JSON.stringify(r));
  });
  await expect('execute-batch for another account refused', async () => {
    const r = send({ type: 'execute-batch', id: 'e3', chainId: 'columbus-5', expectedAddress: SOMEONE, msgs: [fillMsg(7, '1', '1'), fillMsg(10, '1', '1')] });
    if (!r || r.type !== 'error' || r.status !== 'rejected' || !/wrong account/.test(r.message)) throw new Error(JSON.stringify(r));
  });
  await expect('an expectedAddress that is not a string refused', async () => {
    const r = send(Object.assign({ type: 'execute', id: 'e4', chainId: 'columbus-5', expectedAddress: { a: ME } }, cancel9));
    if (!r || r.status !== 'rejected' || !/wrong account/.test(r.message)) throw new Error(JSON.stringify(r));
  });
  await expect('the right network and account: signed and confirmed', async () => {
    globalThis.__sent = [];
    const r = send(Object.assign({ type: 'execute', id: 'e5', chainId: 'columbus-5', expectedAddress: ME }, cancel9));
    if (r) throw new Error('answered at once: ' + JSON.stringify(r));
    await tick();
    const { $ } = await import(pathToFileURL(path.join(dir, 'shell.js')).href);
    $('#p2p-pin').value = '12345678';
    await globalThis.__on['#p2p-pin:input']();
    await tick();
    const got = FRAMEWIN.posted.filter(p => p.msg.id === 'e5').map(p => p.msg.type + ':' + p.msg.txHash);
    if (got.join() !== ['submitted:' + 'AB'.repeat(32), 'execute-result:' + 'AB'.repeat(32)].join() || globalThis.__sent.length !== 1) throw new Error(JSON.stringify(FRAMEWIN.posted));
  });
  // audit C008: after a signature the widget is told the outcome with the
  // hash, never a refusal that would invite it to send again
  for (const [mode, status] of [['pending', 'uncertain'], ['failed', 'failed'], ['lost', 'uncertain']]) {
    await expect(`audit C008: signed, then ${mode}: status ${status} with the hash, one send`, async () => {
      globalThis.__sent = []; globalThis.__txMode = mode;
      const id = 'c8-' + mode;
      try {
        send(Object.assign({ type: 'execute', id, chainId: 'columbus-5', expectedAddress: ME }, cancel9));
        await tick();
        const { $ } = await import(pathToFileURL(path.join(dir, 'shell.js')).href);
        $('#p2p-pin').value = '12345678';
        await globalThis.__on['#p2p-pin:input']();
        await tick();
      } finally { globalThis.__txMode = undefined; }
      const mine = FRAMEWIN.posted.filter(p => p.msg.id === id).map(p => p.msg);
      const last = mine[mine.length - 1];
      if (!last || last.type !== 'error' || last.status !== status || last.txHash !== 'AB'.repeat(32) || globalThis.__sent.length !== 1) throw new Error(JSON.stringify(mine));
      if (mine.filter(x => x.type === 'error').length !== 1) throw new Error('one outcome only: ' + JSON.stringify(mine));
    });
  }
  await expect('audit C008: declined while the order is read, the late read closes nothing, and the next request goes on', async () => {
    let release; const hold = new Promise(r => { release = r; });
    const prev = globalThis.__smart;
    let first = true;          // only the first request's order read is held, then fails
    globalThis.__smart = async (addr, msg) => {
      if (msg.order && first) { first = false; await hold; throw new Error('order read failed'); }
      return prev(addr, msg);
    };
    try {
      send(Object.assign({ type: 'execute', id: 'c8-a', chainId: 'columbus-5', expectedAddress: ME }, cancel9));
      await tick();
      await globalThis.__on['#p2p-reject:click']();
      const a = FRAMEWIN.posted.filter(p => p.msg.id === 'c8-a').map(p => p.msg);
      if (a.length !== 1 || a[0].status !== 'rejected' || a[0].type !== 'error') throw new Error(JSON.stringify(a));
      // a second request opens while the first one's read is still out
      send(Object.assign({ type: 'execute', id: 'c8-b', chainId: 'columbus-5', expectedAddress: ME }, cancel9));
      await tick();
      release(); await tick();
      const after = FRAMEWIN.posted.map(p => p.msg);
      if (after.some(x => x.id === 'c8-a')) throw new Error('the declined request answered twice: ' + JSON.stringify(after));
      if (after.some(x => x.id === 'c8-b')) throw new Error('the next request was closed by the late read: ' + JSON.stringify(after));
      await globalThis.__on['#p2p-reject:click']();         // clean up: c8-b declined, once
      const b = FRAMEWIN.posted.filter(p => p.msg.id === 'c8-b').map(p => p.msg);
      if (b.length !== 1 || b[0].status !== 'rejected') throw new Error(JSON.stringify(b));
    } finally { globalThis.__smart = prev; }
  });
  await expect('the wallet changed while the sheet was open: refused at the PIN, nothing signed', async () => {
    globalThis.__sent = [];
    send(Object.assign({ type: 'execute', id: 'e6', chainId: 'columbus-5', expectedAddress: ME }, cancel9));
    await tick();
    const was = S.ADDR;
    S.ADDR = SOMEONE;
    const { $ } = await import(pathToFileURL(path.join(dir, 'shell.js')).href);
    $('#p2p-pin').value = '12345678';
    await globalThis.__on['#p2p-pin:input']();
    S.ADDR = was;
    await tick();
    const done = FRAMEWIN.posted.find(p => p.msg.id === 'e6');
    if (!done || done.msg.type !== 'error' || done.msg.status !== 'rejected' || !/wrong account/.test(done.msg.message) || globalThis.__sent.length) throw new Error(JSON.stringify(FRAMEWIN.posted));
  });
  await expect('a request the wallet cannot read is a clean refusal (status rejected), nothing signed', async () => {
    globalThis.__sent = [];
    send({ type: 'execute', id: 'e7', chainId: 'columbus-5', expectedAddress: ME, contract: TOKEN, msg: { transfer: { recipient: SOMEONE, amount: '5' } }, funds: [] });
    await tick();
    const done = FRAMEWIN.posted.find(p => p.msg.id === 'e7');
    if (!done || done.msg.type !== 'error' || done.msg.status !== 'rejected' || !/only a CW20 send/.test(done.msg.message) || globalThis.__sent.length) throw new Error(JSON.stringify(FRAMEWIN.posted));
  });
  await expect('replies go to the widget origin only', async () => {
    send({ type: 'get-address', id: 'a4', chainId: 'columbus-5' });
    if (!FRAMEWIN.posted.length || FRAMEWIN.posted.some(p => p.origin !== ORIGIN)) throw new Error(JSON.stringify(FRAMEWIN.posted));
  });
  globalThis.__screenOn = false;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
