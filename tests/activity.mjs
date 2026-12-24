/* What a transaction is called, and which face it wears.

   The old reading walked every wasm event and kept the last `action` a contract
   logged about itself - so a swap through a router came back named after
   whatever the final contract in the chain happened to call its own bookkeeping.
   "receive cw20 fee" was a true statement about somebody's internals and a
   description of nothing the owner did.

   activity.js touches the DOM when it loads, so the functions are lifted from
   the shipped file the same way swap.js's are. */
import fs from 'fs';
import path from 'path';
import { ok, group } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const src = fs.readFileSync(path.join(SRC, 'activity.js'), 'utf8');

function lift(s, header){
  const i = s.indexOf(header);
  if (i < 0) throw new Error('not found in activity.js: ' + header);
  let d = 0;
  for (let k = s.indexOf('{', i); k < s.length; k++) {
    if (s[k] === '{') d += 1;
    else if (s[k] === '}') { d -= 1; if (!d) return s.slice(i, k + 1); }
  }
  throw new Error('unbalanced: ' + header);
}
function liftLine(s, header){
  const i = s.indexOf(header);
  return s.slice(i, s.indexOf(';\n', i) + 1);
}

// a small market: two tokens the wallet knows, and one it does not
const KNOWN = {
  'cw20:terra1cl8y': { sym: 'CL8Y', dec: 18 },
  'native:uusd': { sym: 'USTC', dec: 6 },
  'cw20:terra1pizza': { sym: 'PIZZAB', dec: 6 }
};

const api = new Function('atob', 'short', 'coins', 'fmt', 'amt', 'knownAsset', 'DEC', [
  liftLine(src, 'const keyFor ='),
  lift(src, 'function wasmCalls('),
  liftLine(src, 'const FACE ='),
  liftLine(src, 'const sentence ='),
  lift(src, 'function nameOf('),
  lift(src, 'function swapMoves('),
  liftLine(src, 'const VERB ='),
  lift(src, 'function hookOf('),
  liftLine(src, 'const PREP ='),
  lift(src, 'function spenderOf('),
  lift(src, 'function isPrep('),
  lift(src, 'function primaryMsg('),
  lift(src, 'function intentOf('),
  liftLine(src, 'const ICON ='),
  lift(src, 'function describe('),
  'return { describe, ICON, swapMoves, nameOf, wasmCalls };'
].join('\n'))(
  s => Buffer.from(s, 'base64').toString(),
  x => String(x).slice(0, 6) + '\u2026',
  c => (c && c[0] ? c[0].amount + ' ' + c[0].denom : ''),
  v => String(Math.round(v * 1e6) / 1e6),
  (raw, dec) => Number(raw) / Math.pow(10, dec),
  k => KNOWN[k] || null,
  {}
);

const exec = (msg, logs) => ({
  tx: { body: { messages: [
    { '@type': '/cosmwasm.wasm.v1.MsgExecuteContract', contract: 'terra1pool', msg }
  ] } },
  logs: logs || []
});
const native = (from, to) => ({
  tx: { body: { messages: [
    { '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: from, to_address: to, amount: [] }
  ] } }
});

group('a transaction is named by what was asked for');
{
  // the exact case that produced "receive cw20 fee" on screen
  const hook = Buffer.from(JSON.stringify({ swap: { max_spread: '0.01' } })).toString('base64');
  const t = exec({ send: { contract: 'terra1p', amount: '100', msg: hook } },
                 [{ events: [{ type: 'wasm',
                    attributes: [{ key: 'action', value: 'receive cw20 fee' }] }] }]);
  const d = api.describe(t, 'me');
  ok('a cw20 send whose hook is a swap is a swap', d.title === 'Swapped', d.title);
  ok('and it wears the swap face', d.kind === 'swap', d.kind);
  ok("what a downstream contract logged about itself does not name it",
     d.title.indexOf('receive') < 0 && d.title.indexOf('fee') < 0, d.title);

  // a token transfer: the signer is the message's sender
  const xfer = (sender, msg) => {
    const t = exec(msg);
    Object.assign(t.tx.body.messages[0], { sender: sender, contract: 'terra1pizza' });
    return t;
  };
  const sent = api.describe(xfer('me', { transfer: { recipient: 'terra1x', amount: '50709939' } }), 'me');
  ok('a transfer reads as sent', sent.title === 'Sent', sent.title);
  ok('and says how much of what', sent.value === '-50.709939 PIZZAB', sent.value);
  ok('and to whom, not which contract', sent.sub === 'to terra1\u2026', sent.sub);
  ok('a token transfer leaves the wallet', sent.kind === 'out', sent.kind);
  const got = api.describe(xfer('terra1y', { transfer: { recipient: 'me', amount: '5000000' } }), 'me');
  ok('a token someone else sent here reads as received', got.title === 'Received', got.title);
  ok('with a plus and the ticker', got.value === '+5 PIZZAB', got.value);
  ok('and wears the incoming face', got.kind === 'in', got.kind);
  ok('liquidity has words of its own',
     api.describe(exec({ provide_liquidity: {} }), 'me').title === 'Added liquidity');

  const odd = api.describe(exec({ record_entry: {} }), 'me');
  // shown as it came, but as a sentence: a lower case fragment reads as a leak
  ok('an action nobody has a word for is shown as it came',
     odd.title === 'Record entry', odd.title);
  ok('and is not dressed up as something known', odd.kind === 'code', odd.kind);
}

group('the badge carries the meaning');
{
  const seen = {
    out:   api.describe(native('me', 'terra1x'), 'me').kind,
    in:    api.describe(native('terra1x', 'me'), 'me').kind,
    swap:  api.describe(exec({ swap: {} }), 'me').kind,
    stake: api.describe({ tx: { body: { messages: [
             { '@type': '/cosmos.staking.v1beta1.MsgDelegate', amount: {} }] } } }, 'me').kind,
    gift:  api.describe({ tx: { body: { messages: [
             { '@type': '/cosmos.distribution.v1beta1.MsgWithdrawDelegatorReward' }] } } }, 'me').kind
  };
  for (const want in seen) {
    ok('a ' + want + ' is marked as one', seen[want] === want, seen[want]);
  }
  // a face with no glyph falls back to a shared one, and every act looks alike
  const missing = Object.keys(seen).concat(['code']).filter(k => !api.ICON[k]);
  ok('every face has a glyph of its own', missing.length === 0, missing.join(','));

  const glyphs = Object.keys(api.ICON).map(k => api.ICON[k]);
  ok('and no two acts share a drawing',
     new Set(glyphs).size === glyphs.length);
}

group('several messages are counted, not hidden');
{
  const many = native('me', 'terra1x');
  many.tx.body.messages.push({ '@type': '/cosmos.bank.v1beta1.MsgSend' });
  ok('a transaction with more than one message says so',
     api.describe(many, 'me').title === 'Sent +1', api.describe(many, 'me').title);
}

group('a swap says what it moved');
{
  // the amounts are in the events the pools emit; a row that omits them is
  // half a sentence, and it was half of every swap on the screen
  const wasm = (attrs) => ({ type: 'wasm', attributes:
    Object.keys(attrs).map(k => ({ key: k, value: String(attrs[k]) })) });

  const one = { logs: [{ events: [wasm({
    action: 'swap', offer_asset: 'terra1cl8y', offer_amount: '8233232000000000000',
    ask_asset: 'uusd', return_amount: '806730000' })] }] };
  const m = api.swapMoves(one);
  ok('the amount received is read', m && m.got === '806.73 USTC', m && m.got);
  ok('and the amount paid', m && m.gave === '8.233232 CL8Y', m && m.gave);
  ok('the pair replaces a contract address', m && m.pair === 'CL8Y \u2192 USTC', m && m.pair);
  ok('each side at its own decimals', m && m.gave.indexOf('8233232') < 0);

  // two pools in one transaction: the first offer and the last return are the
  // two ends of what the owner did, and the middle token is not either of them
  const two = { logs: [{ events: [
    wasm({ action: 'swap', offer_asset: 'terra1cl8y', offer_amount: '1000000000000000000',
           ask_asset: 'terra1mid', return_amount: '500' }),
    wasm({ action: 'swap', offer_asset: 'terra1mid', offer_amount: '500',
           ask_asset: 'uusd', return_amount: '990000' })
  ] }] };
  const h = api.swapMoves(two);
  ok('a two pool trade reports its ends, not its middle',
     h.gave.indexOf('CL8Y') >= 0 && h.got.indexOf('USTC') >= 0, h.gave + ' -> ' + h.got);
  ok('and the middle token appears in neither',
     h.pair.indexOf('terra1mid') < 0, h.pair);

  ok('a transaction with no swap events reports nothing',
     api.swapMoves({ logs: [] }) === null);

  // and the row has to actually use it, which is the whole point
  const row = api.describe({
    tx: { body: { messages: [{ '@type': '/cosmwasm.wasm.v1.MsgExecuteContract',
                               contract: 'terra1pool', msg: { swap: {} } }] } },
    logs: [{ events: [wasm({
      action: 'swap', offer_asset: 'terra1cl8y', offer_amount: '8233232000000000000',
      ask_asset: 'uusd', return_amount: '806730000' })] }]
  }, 'me');
  ok('the row carries the amount received', row.value === '+806.73 USTC', row.value);
  ok('and the pair instead of the contract', row.sub === 'CL8Y \u2192 USTC', row.sub);
  ok('and is coloured as a gain', row.gain === true);

  // an asset nobody has heard of still gets a readable name
  const un = api.nameOf('uwhat');
  ok('an unknown denom is named from itself', un.sym === 'WHAT', un.sym);
  ok('and assumed to be six decimals until told otherwise', un.dec === 6);
}

group('one wasm event, several contracts');
{
  /* The chain concatenates every contract's attributes into one event, in the
     order they ran, separated only by a fresh _contract_address. Reading that
     as a single object gives the first action in the chain - which for a swap
     paid in a CW20 is the token's own send, never the pool's swap. */
  const chained = { logs: [{ events: [{ type: 'wasm', attributes: [
    { key: '_contract_address', value: 'terra1cl8y' },
    { key: 'action', value: 'send' },
    { key: 'from', value: 'me' },
    { key: '_contract_address', value: 'terra1pool' },
    { key: 'action', value: 'swap' },
    { key: 'offer_asset', value: 'terra1cl8y' },
    { key: 'offer_amount', value: '8233232000000000000' },
    { key: 'ask_asset', value: 'uusd' },
    { key: 'return_amount', value: '806730000' }
  ] }] }] };

  const calls = api.wasmCalls(chained);
  ok('each contract is read separately', calls.length === 2, String(calls.length));
  ok("the token's own action does not stand for the pool's",
     calls[0].action === 'send' && calls[1].action === 'swap');

  const m = api.swapMoves(chained);
  ok('so the swap behind a cw20 send is found at last', !!m);
  ok('with the amount that came back', m && m.got === '806.73 USTC', m && m.got);
  ok('and the pair', m && m.pair === 'CL8Y \u2192 USTC', m && m.pair);
}

group('a contract call wears the face of what it did');
{
  const exec2 = (msg) => ({ tx: { body: { messages: [
    { '@type': '/cosmwasm.wasm.v1.MsgExecuteContract', contract: 'terra1cl8y', msg } ] } } });

  ok('staking is not filed under "some code ran"',
     api.describe(exec2({ stake: {} }), 'me').kind === 'stake');
  ok('nor is unstaking', api.describe(exec2({ unbond: {} }), 'me').kind === 'stake');
  ok('a reward wears the reward face',
     api.describe(exec2({ claim_rewards: {} }), 'me').kind === 'gift');
  ok('and is named in words', api.describe(exec2({ claim_rewards: {} }), 'me').title
     === 'Claimed rewards');
  ok('something with no name still starts with a capital',
     api.describe(exec2({ record_entry: {} }), 'me').title === 'Record entry',
     api.describe(exec2({ record_entry: {} }), 'me').title);
  ok('and still admits it is only code',
     api.describe(exec2({ record_entry: {} }), 'me').kind === 'code');

  // the amount a cw20 carries out of the wallet lives in the message
  const staked = api.describe(exec2({ send: { contract: 'terra1farm',
                                              amount: '1500000000000000000' } }), 'me');
  ok('a cw20 leaving the wallet reports how much',
     staked.value === '-1.5 CL8Y', staked.value);
}

group('approvals before the action do not name it');
{
  const ex = msg => ({ '@type': '/cosmwasm.wasm.v1.MsgExecuteContract', contract: 'terra1pool', msg });
  const t = { tx: { body: { messages: [ex({ increase_allowance: { spender: 'terra1pool', amount: '1' } }),
    ex({ increase_allowance: { spender: 'terra1pool', amount: '1' } }), ex({ provide_liquidity: {} })] } }, logs: [] };
  ok('two approvals and a deposit read as the deposit', api.describe(t, 'me').title === 'Added liquidity', api.describe(t, 'me').title);
  const only = { tx: { body: { messages: [ex({ increase_allowance: { spender: 'x', amount: '1' } })] } }, logs: [] };
  ok('an approval on its own is still named', api.describe(only, 'me').title === 'Approved spending', api.describe(only, 'me').title);
  const other = { tx: { body: { messages: [ex({ increase_allowance: { spender: 'terra1stranger', amount: '1' } }),
    ex({ provide_liquidity: {} })] } }, logs: [] };
  const o = api.describe(other, 'me');
  ok('an approval to someone else is counted, not hidden', o.title === 'Added liquidity +1', o.title);
  const sendTo = { tx: { body: { messages: [ex({ increase_allowance: { spender: 'terra1farm', amount: '1' } }),
    { '@type': '/cosmwasm.wasm.v1.MsgExecuteContract', contract: 'terra1tok', msg: { send: { contract: 'terra1farm', amount: '5', msg: '' } } }] } }, logs: [] };
  ok('an approval for the contract a cw20 is sent to is part of it', !/\+1/.test(api.describe(sendTo, 'me').title), api.describe(sendTo, 'me').title);
  ok('the period summary counts the fee of a failed transaction too',
     /within\.forEach\(t => \{ if \(Number\(t\.code\) !== 0\) fee \+= feePaid\(t, me\); \}\)/.test(src));
  ok('a prediction is named in words', api.describe({ tx: { body: { messages: [ex({ predict: {} })] } }, logs: [] }, 'me').title === 'Prediction placed');
}

group('network fees: top-level events and logs');
{
  const FEE = 'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa';
  const fx0 = new Function(
    liftLine(src, 'const FEE_COLLECTOR =') + '\n' + lift(src, 'function eventsOf(') + '\n' + lift(src, 'function feePayer(') + '\n' + liftLine(src, 'const MOVES =') + '\n' + lift(src, 'function reconcile(') + '\n' + lift(src, 'function txEvents(') + '\n' + lift(src, 'function collectorMoves(') + '\n' + lift(src, 'function taxPaid(') + '\n' +
    lift(src, 'function feePaid(') + '\nreturn { feePaid, taxPaid };')();
  const fees = fx0; const fx = (t, me) => fees.feePaid(t, me);
  const tr = (from, to, amount) => ({ type: 'transfer', attributes: [{ key: 'recipient', value: to }, { key: 'sender', value: from }, { key: 'amount', value: amount }] });
  const msgLogs = [{ events: [tr('me', 'terra1bob', '200000000uluna')] }];
  const feeOnly = [tr('me', FEE, '10000000uluna')];
  ok('fee in top-level events, transfer in the logs: 10 LUNC', fx({ logs: msgLogs, events: feeOnly }, 'me') === 10000000, fx({ logs: msgLogs, events: feeOnly }, 'me'));
  ok('the same with empty logs: 10 LUNC', fx({ logs: [], events: feeOnly }, 'me') === 10000000);
  ok('events holding the messages too: counted once', fx({ logs: msgLogs, events: feeOnly.concat(msgLogs[0].events) }, 'me') === 10000000);
  ok('a fee paid by another address is not this one’s', fx({ logs: msgLogs, events: [tr('terra1granter', FEE, '10000000uluna')] }, 'me') === 0);
  const tax = { type: 'tax_payment', attributes: [{ key: 'tax_amount', value: '5000000uluna' }] };
  const taxed = [tr('me', FEE, '10000000uluna'), tr('me', FEE, '5000000uluna'), tax];
  ok('the burn tax in the same events is left out', fx({ logs: [], events: taxed }, 'me') === 10000000, fx({ logs: [], events: taxed }, 'me'));
  ok('only logs (an old node): still read', fx({ logs: [{ events: feeOnly }] }, 'me') === 10000000);

  // #68 review 2: the tax listed only at the top level, the logs holding the
  // ordinary transfer: the summary and the detail both say 10 LUNC
  const top = [tr('me', FEE, '10000000uluna'), tr('me', FEE, '5000000uluna'), tax];
  const t1 = { logs: msgLogs, events: top };
  ok('tax only at the top level, logs with the transfer: fee 10 LUNC, not 15', fx(t1, 'me') === 10000000, fx(t1, 'me'));
  ok('and the detail still finds the 5 LUNC burn tax', fees.taxPaid(t1, 'me').map(c => c.amount).join() === '5000000');
  // split the other way: fee at the top, tax in the logs
  const t2 = { logs: [{ events: [tr('me', 'terra1bob', '200000000uluna'), tr('me', FEE, '5000000uluna'), tax] }], events: feeOnly };
  ok('fee at the top, tax only in the logs: 10 LUNC', fx(t2, 'me') === 10000000, fx(t2, 'me'));
  ok('and the detail finds the tax in the logs', fees.taxPaid(t2, 'me').map(c => c.amount).join() === '5000000');
  // duplicated: the top level repeats the logs' events
  const t3 = { logs: [{ events: [tr('me', 'terra1bob', '200000000uluna'), tr('me', FEE, '5000000uluna'), tax] }],
               events: [tr('me', FEE, '10000000uluna'), tr('me', 'terra1bob', '200000000uluna'), tr('me', FEE, '5000000uluna'), tax] };
  ok('events duplicated between the logs and the top level: 10 LUNC', fx(t3, 'me') === 10000000, fx(t3, 'me'));
  ok('a tax_payment with no transfer of its own is not taken off the fee', fx({ logs: [], events: [tr('me', FEE, '10000000uluna'), tax] }, 'me') === 10000000);
}

group('the period: whole local days, like the bars');
{
  const calDay = new Function(lift(src, 'function calDay(') + '\nreturn calDay;')();
  const was = process.env.TZ;
  process.env.TZ = 'Europe/Paris';
  try {
    const now = new Date('2026-11-23T12:00:00Z').getTime();                  // 13:00 in Paris
    const from7 = calDay(now, 6).getTime();
    ok('7D starts at local midnight on 17 November', from7 === new Date('2026-11-16T23:00:00Z').getTime(), new Date(from7).toISOString());
    ok('so 14:00 on 16 November is outside it, as the bars are', new Date('2026-11-16T13:00:00Z').getTime() < from7);
    const keys = [];
    const dk = d => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    const nowOct = new Date('2026-10-27T10:00:00Z').getTime();
    for (let i = 6; i >= 0; i--) keys.push(dk(calDay(nowOct, i)));
    ok('across the October clock change each day appears once', new Set(keys).size === 7 && keys.includes('2026-10-25'), keys.join(' '));
    ok('the window and the bars use the same days', /const from = PERIOD \? dayAt\(PERIOD - 1\)\.getTime\(\)/.test(src) && /const d = dayAt\(i\), k = dayKey\(d\)/.test(src));
  } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
}

group('rows: approvals to others, grouped unstakes, wallet switch');
{
  // #68 review 4: an allowance raised or lowered for a third party, both views
  const al = new Function('short', [liftLine(src, 'const PREP ='), lift(src, 'function spenderOf('), lift(src, 'function isPrep('),
    lift(src, 'function intentOf('), lift(src, 'function alsoOf('), lift(src, 'function alsoTitle('), lift(src, 'function alsoRow('),
    'return { alsoOf, alsoTitle, alsoRow };'].join('\n'))(x => String(x).slice(0, 8) + '…');
  const ex = (contract, msg) => ({ '@type': '/cosmwasm.wasm.v1.MsgExecuteContract', contract, msg });
  const dep = ex('terra1pool', { provide_liquidity: {} });
  const up = [ex('terra1tok', { increase_allowance: { spender: 'terra1stranger', amount: '1' } }), dep];
  const dn = [ex('terra1tok', { decrease_allowance: { spender: 'terra1stranger', amount: '1' } }), dep];
  const own = [ex('terra1tok', { increase_allowance: { spender: 'terra1pool', amount: '1' } }), dep];
  const aUp = al.alsoOf(up, dep), aDn = al.alsoOf(dn, dep);
  ok('a raised allowance for a stranger: "+approval" in the row', al.alsoTitle(aUp) === ' +approval', al.alsoTitle(aUp));
  ok('and "Also approved: spending by" in the detail', al.alsoRow(aUp[0])[0] === 'Also approved' && /^spending by /.test(al.alsoRow(aUp[0])[1]));
  ok('a lowered allowance: "+allowance lowered" in the row', al.alsoTitle(aDn) === ' +allowance lowered', al.alsoTitle(aDn));
  ok('and "Also lowered: allowance of" in the detail, never "approved"', al.alsoRow(aDn[0])[0] === 'Also lowered' && /^allowance of /.test(al.alsoRow(aDn[0])[1]));
  ok('one of each: counted as changes', al.alsoTitle(al.alsoOf([up[0], dn[0], dep], dep)) === ' +2 allowance changes');
  ok('the pool’s own allowance is part of the deposit, nothing added', al.alsoOf(own, dep).length === 0 && al.alsoTitle([]) === '');
  const lk = lift(src, 'function look(');
  ok('the row title and the detail use these', /title \+= alsoTitle\(also\)/.test(lk) && /const r = alsoRow\(a\); html \+= row\(r\[0\], r\[1\]/.test(src));

  // folded runs (#68 review 3 and 5)
  const foldSrc = src.slice(src.indexOf('let fold = { n: run.length };'), src.indexOf('// otherwise only the count'));
  const H = f => Math.abs(f.raw) / 1e6;
  const sym = k => k === 'native:uusd' ? 'USTC' : 'LUNC';
  const amountText = f => (f.raw > 0 ? '+' : '-') + H(f) + ' ' + sym(f.key);
  const fold = new Function('fmt', 'human', 'symOfKey', 'amountText', 'run', 'main', 'sameKey', lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + foldSrc + '\nreturn fold;');
  const F = (rows) => { const main = rows.map(r => r.main); return fold(x => String(x), H, sym, amountText, rows.map(r => ({ l: r })), main, main.every(f => f && f.key === main[0].key)); };
  const unst = [{ main: { key: 'native:uluna', raw: 0, req: 20e6 } }, { main: { key: 'native:uluna', raw: 0, req: 30e6 } }];
  ok('two unstakes of 20 and 30 fold to 50 LUNC, not -0', F(unst).top === '50 LUNC', F(unst).top);
  const odd = [{ main: { key: 'native:uluna', raw: 0 } }, { main: { key: 'native:uluna', raw: 0 } }];
  ok('with no amount to add up, only the count', F(odd).top === undefined);
  const sw = [{ kind: 'swap', main: { key: 'native:uluna', raw: -20e6 }, second: { key: 'native:uusd', raw: 2e6 }, usd: 0 },
              { kind: 'swap', main: { key: 'native:uluna', raw: -30e6 }, second: { key: 'native:uusd', raw: 3e6 }, usd: 0 }];
  const fs2 = F(sw);
  ok('two swaps fold to +5 USTC received', fs2.top === '+5 USTC' && fs2.topIn === true, JSON.stringify(fs2));
  ok('and -50 LUNC spent below it', fs2.below === '-50 LUNC', fs2.below);
  const outs = [{ main: { key: 'native:uluna', raw: -20e6 } }, { main: { key: 'native:uluna', raw: -30e6 } }];
  ok('two sends fold to -50 LUNC, styled as going out', F(outs).top === '-50 LUNC' && F(outs).topIn === false);
  const mixed = [sw[0], { kind: 'swap', main: { key: 'native:uluna', raw: -30e6 }, second: { key: 'cw20:terra1x', raw: 3e6 }, usd: 0 }];
  ok('swaps into two different tokens: no total, only the count', F(mixed).top === undefined, JSON.stringify(F(mixed)));

  // the folded header itself, drawn by rowHTML: native undelegations 20 + 30
  const row = new Function('TXS', 'look', 'dayName', 'clock', 'usd', 'short', 'esc', 'face',
    lift(src, 'function rowHTML(') + '\nreturn rowHTML;')({},
    t => Object.assign({ title: 'Undelegated', kind: 'stake', group: 'staking', sub: 'terra1val', usd: 0, place: '', below: '', topIn: false }, t.l),
    () => 'Today', () => '12:00', v => '$' + v.toFixed(2), x => x, x => String(x), () => '');
  const one = { txhash: 'A', code: 0, timestamp: '', l: { top: '20 LUNC' } };
  const head = row(one, 'me', false, { n: 2, top: '50 LUNC' });
  ok('the folded undelegation header shows 50 LUNC', /Undelegated ×2/.test(head) && />50 LUNC</.test(head) && !/>20 LUNC</.test(head), head);
  const headNo = row(one, 'me', false, { n: 2 });
  ok('without a total it shows only the count, not the first row’s 20', /Undelegated ×2/.test(headNo) && !/20 LUNC/.test(headNo), headNo);
  ok('the expanded rows keep their own amounts', />20 LUNC</.test(row(one, 'me')));
  const swHead = row({ txhash: 'B', code: 0, timestamp: '', l: { title: 'Swapped', kind: 'swap', top: '+2 USTC', topIn: true, below: '-20 LUNC' } }, 'me', false, { n: 2, top: '+5 USTC', topIn: true, below: '-50 LUNC' });
  ok('the folded swap header: +5 USTC in, -50 LUNC below', /class="ac-v in">\+5 USTC</.test(swHead) && /-50 LUNC/.test(swHead), swHead);
  ok('a native undelegation carries its amount for the fold', /if \(!msgKey && coin && STAKING_MSG\.test\(type\)\) \{ msgKey = 'native:' \+ coin\.denom; req = Number\(coin\.amount\); \}/.test(lk));

  // #68 review 1: the summary is the open wallet's only
  const doc = { box: { hidden: false, innerHTML: 'A: -$123', dataset: { for: 'A' } } };
  const sumFns = new Function('document', 'S', 'isDesk', 'ALL', 'LOADED_FOR',
    lift(src, 'function clearSummary(') + '\n' + lift(src, 'function summary(') + '\nreturn { clearSummary, summary };');
  const D = { getElementById: id => id === 'ac-sum' ? doc.box : null };
  const B = sumFns(D, { ADDR: 'B' }, () => true, [{}], 'A');
  B.summary('A');
  ok('A’s summary is not drawn once B is the open wallet (A’s late read): hidden and emptied', doc.box.hidden === true && doc.box.innerHTML === '', JSON.stringify(doc.box));
  doc.box = { hidden: false, innerHTML: 'A: -$123', dataset: { for: 'A' } };
  B.summary('B');
  ok('nor while B’s history is still being read (ALL is not B’s yet)', doc.box.hidden === true && doc.box.innerHTML === '', JSON.stringify(doc.box));
  doc.box = { hidden: false, innerHTML: 'A: -$123', dataset: { for: 'A' } };
  B.clearSummary();
  ok('clearSummary empties it', doc.box.hidden && doc.box.innerHTML === '' && doc.box.dataset.for === '');
  const wl = src.slice(src.indexOf("document.addEventListener('frontier:wallet'"), src.indexOf('function openLink('));
  ok('the wallet-change event clears it at once', /if \(\(LOADED_FOR && LOADED_FOR !== me\) \|\| \(ON_SCREEN && ON_SCREEN !== me\)\) \{[\s\S]*clearSummary\(\);/.test(wl));
  const rd = lift(src, 'async function read(');
  ok('and read() clears it before waiting for the old wallet’s read', rd.indexOf('clearSummary()') >= 0 && rd.indexOf('clearSummary()') < rd.indexOf('while (FETCH_P)'));
}

group('#68 review on 308e9be: pending sends, fee and tax lists, unstake rewards, one-sided swaps');
{
  // 1. a pending send stays with the wallet it was sent from
  const tx = fs.readFileSync(path.join(SRC, 'tx.js'), 'utf8');
  ok('tx.js: the job keeps the sender address', /const job = \{ hash: hash, tok: t, sym: t\.sym, to: to, from: from,/.test(tx));
  ok('tx.js: frontier:pending carries it', /to: j\.to, from: j\.from, state: j\.state/.test(tx));
  const listeners = {};
  const el = () => ({ innerHTML: '', textContent: '', classList: { contains: () => true } });
  const els = { '#ac-list': el(), '#ac-chips': null, '#ac-note': el() };
  const fakeDoc = { addEventListener: (n, f) => { listeners[n] = f; }, getElementById: id => id === 'st-activity' ? el() : null };
  const S = { ADDR: 'A' };
  const lst = src.slice(src.indexOf("document.addEventListener('frontier:pending'"), src.indexOf("$('#tx-x')"));
  const P = new Function('document', 'S', '$', 'esc', 'short', 'face', 'look', 'dayKey', 'dayName', 'worthOf', 'usd', 'foldDay', 'paintIcons', 'summary', 'learnPlaces', 'GROUPS',
    "let ALL = [], FILTER = 'all', SHOWN = 40, PENDING = [], MORE = false;\n" +
    lift(src, 'function pendingRow(') + '\n' + lift(src, 'function render(') + '\n' + lst +
    '\nreturn { render, setAll: a => { ALL = a; } };')(
    fakeDoc, S, q => els[q] || null, x => String(x), x => String(x), () => '', () => ({ group: 'transfers', flows: [] }),
    () => 'd', () => 'Today', () => 0, v => '$' + v, () => '<div>row</div>', () => {}, () => {}, () => {}, [['all', 'All']]);
  const send = (state) => listeners['frontier:pending']({ detail: { jobs: [{ hash: 'H', key: 'native:uluna', sym: 'LUNC', amount: '17', to: 'terra1recipientofa', from: 'A', state }] } });
  const shows = () => /terra1recipientofa|-17 LUNC/.test(els['#ac-list'].innerHTML);
  P.setAll([{ txhash: 'x', timestamp: '' }]);
  send('wait'); P.render();
  ok('A queues a 17 LUNC send: A’s Activity shows it on the way', shows(), els['#ac-list'].innerHTML);
  S.ADDR = 'B'; P.setAll([]); P.render();
  ok('switch to B with an empty history: neither the recipient nor the amount', !shows(), els['#ac-list'].innerHTML);
  send('slow'); P.render();
  ok('an update for A’s send arrives while B is open: still nothing of A’s', !shows(), els['#ac-list'].innerHTML);
  P.setAll([{ txhash: 'y', timestamp: '' }]); send('slow');
  ok('nor when B has a history and the update repaints the list', !shows(), els['#ac-list'].innerHTML);
  S.ADDR = 'A'; P.setAll([{ txhash: 'x', timestamp: '' }]); P.render();
  ok('back on A while it is pending: shown there again', shows(), els['#ac-list'].innerHTML);

  // 2. fee transfers and tax markers in different lists
  const FEE = 'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa';
  const T = new Function('coins',
    liftLine(src, 'const FEE_COLLECTOR =') + '\n' + lift(src, 'function eventsOf(') + '\n' + lift(src, 'function feePayer(') + '\n' + liftLine(src, 'const MOVES =') + '\n' + lift(src, 'function reconcile(') + '\n' + lift(src, 'function txEvents(') + '\n' + lift(src, 'function collectorMoves(') + '\n' + lift(src, 'function taxPaid(') + '\n' +
    lift(src, 'function feePaid(') + '\n' + lift(src, 'function feeOf(') + '\nreturn { feePaid, taxPaid, feeOf };')(
    cs => cs.map(c => Number(c.amount) / 1e6 + ' LUNC').join(', '));
  const tr = (from, to, amount) => ({ type: 'transfer', attributes: [{ key: 'recipient', value: to }, { key: 'sender', value: from }, { key: 'amount', value: amount }] });
  const mark = (v) => ({ type: 'tax_payment', attributes: [{ key: 'tax_amount', value: v }] });
  const part = { tx: { auth_info: { fee: { amount: [{ denom: 'uluna', amount: '10000000' }] } } },
    events: [tr('me', FEE, '10000000uluna'), tr('me', FEE, '5000000uluna')],
    logs: [{ events: [tr('me', 'terra1bob', '200000000uluna'), tr('me', FEE, '5000000uluna'), mark('5000000uluna')] }] };
  ok('partial duplication: the period summary counts 10 LUNC of network fees, not 15', T.feePaid(part, 'me') === 10000000, T.feePaid(part, 'me'));
  ok('the detail says 10 LUNC network fee', T.feeOf(part) === '10 LUNC', T.feeOf(part));
  ok('and 5 LUNC burn tax, on its own line', T.taxPaid(part, 'me').map(c => c.amount + c.denom).join() === '5000000uluna');
  const twice = { events: [tr('me', FEE, '10000000uluna'), tr('me', FEE, '5000000uluna'), tr('me', FEE, '5000000uluna'), mark('5000000uluna'), mark('5000000uluna')], logs: [] };
  ok('two 5 LUNC taxes with two transfers: both taken off (10 left)', T.feePaid(twice, 'me') === 10000000, T.feePaid(twice, 'me'));
  const oneTr = { events: [tr('me', FEE, '10000000uluna'), tr('me', FEE, '5000000uluna'), mark('5000000uluna'), mark('5000000uluna')], logs: [] };
  ok('two markers but one tax transfer in the fee total: taken off once (10 left)', T.feePaid(oneTr, 'me') === 10000000, T.feePaid(oneTr, 'me'));
  const notIn = { events: [tr('me', FEE, '10000000uluna')], logs: [{ events: [tr('me', FEE, '5000000uluna'), mark('5000000uluna')] }] };
  ok('a tax whose transfer is not in the fee total is not taken off it', T.feePaid(notIn, 'me') === 10000000, T.feePaid(notIn, 'me'));
  const other = { events: [tr('me', FEE, '10000000uluna'), tr('me', FEE, '5000000uluna'),
    { type: 'tax_payment', attributes: [{ key: 'tax_amount', value: '5000000uluna' }, { key: 'payer', value: 'terra1else' }] }], logs: [] };
  ok('a marker naming another payer is not this wallet’s tax', T.feePaid(other, 'me') === 15000000 && T.taxPaid(other, 'me').length === 0);

  // 3. native undelegations: the requested amount, rewards as income
  const H = f => Math.abs(f.raw) / 1e6;
  const sym = () => 'LUNC';
  const amountText = f => (f.raw > 0 ? '+' : '-') + H(f) + ' ' + sym(f.key);
  const LK = new Function('primaryMsg', 'describe', 'intentOf', 'flows', 'alsoOf', 'alsoTitle', 'placeOf', 'symOfKey', 'fmt', 'human', 'amountText', 'worthOf',
    'gramSwapRow', 'permGet', 'PLACE_CODE', 'PLACE_FIXED', 'PROPHECY', 'STAKING_MSG', 'DEFI_INTENT', 'short',
    lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + lift(src, 'function look(') + '\nreturn look;')(
    ms => ms[0], () => ({ title: 'Undelegated', kind: 'stake', sub: 'terra1val' }), () => '', t => t._flows, () => [], () => '', () => '',
    sym, x => String(x), H, amountText, () => 0, () => null, () => '', {}, {}, {},
    /MsgDelegate|MsgUndelegate|MsgBeginRedelegate|WithdrawDelegatorReward/, /stake/, x => x);
  const und = (amount, reward) => ({ code: 0, _flows: [{ key: 'native:uluna', raw: reward }],
    tx: { body: { messages: [{ '@type': '/cosmos.staking.v1beta1.MsgUndelegate', validator_address: 'terravaloper1x', amount: { denom: 'uluna', amount: String(amount) } }] } } });
  const u20 = LK(und(20e6, 1e6), 'me'), u30 = LK(und(30e6, 2e6), 'me');
  ok('an undelegation of 20 with 1 LUNC rewards: the row shows 20 LUNC requested', u20.top === '20 LUNC' && u20.topIn === false, u20.top);
  ok('and the 1 LUNC rewards under it, as income', u20.below === '+1 LUNC rewards', u20.below);
  ok('the 30 one shows 30', u30.top === '30 LUNC', u30.top);
  const foldSrc = src.slice(src.indexOf('let fold = { n: run.length };'), src.indexOf('// otherwise only the count'));
  const fold = new Function('fmt', 'human', 'symOfKey', 'amountText', 'run', 'main', 'sameKey', lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + foldSrc + '\nreturn fold;');
  const F = ls => { const main = ls.map(l => l.main); return fold(x => String(x), H, sym, amountText, ls.map(l => ({ l })), main, main.every(f => f && f.key === main[0].key)); };
  const fu = F([u20, u30]);
  ok('folded: 50 LUNC requested, not the +3 of rewards', fu.top === '50 LUNC' && !fu.topIn, JSON.stringify(fu));
  ok('folded: the 3 LUNC of rewards stay apart, as income', fu.below === '+3 LUNC rewards', fu.below);

  // 4. folded swaps: each known side once
  const k = { key: 'native:uusd' };
  const oneSide = r => { const f = Object.assign({ raw: r }, k); return { kind: 'swap', main: f, second: f, usd: 0 }; };
  const amountUs = f => (f.raw > 0 ? '+' : '-') + H(f) + (f.key === 'native:uusd' ? ' USTC' : ' LUNC');
  const F2 = ls => { const main = ls.map(l => l.main); return fold(x => String(x), H, sym, amountUs, ls.map(l => ({ l })), main, main.every(f => f && f.key === main[0].key)); };
  const os2 = F2([oneSide(2e6), oneSide(3e6)]);
  ok('two swaps with only +2 and +3 USTC known: +5 USTC received, once', os2.top === '+5 USTC' && os2.topIn === true, JSON.stringify(os2));
  ok('and the spent line left empty', !os2.below, JSON.stringify(os2));
  const two = [{ kind: 'swap', main: { key: 'native:uluna', raw: -20e6 }, second: { key: 'native:uusd', raw: 2e6 }, usd: 0 },
               { kind: 'swap', main: { key: 'native:uluna', raw: -30e6 }, second: { key: 'native:uusd', raw: 3e6 }, usd: 0 }];
  const ts = F2(two);
  ok('two-sided swaps still: +5 USTC received, -50 LUNC spent', ts.top === '+5 USTC' && ts.below === '-50 LUNC', JSON.stringify(ts));
}

group('#68 review on be90cfe: equal fee and tax, rewards in several assets');
{
  // 1. a 5 LUNC fee and a 5 LUNC tax: the summary and the detail, rendered
  const FEE = 'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa';
  const coinsTxt = cs => cs.map(c => Number(c.amount) / 1e6 + ' LUNC').join(', ');
  const L = new Function('coins', 'esc',
    liftLine(src, 'const FEE_COLLECTOR =') + '\n' + lift(src, 'function eventsOf(') + '\n' + lift(src, 'function feePayer(') + '\n' + liftLine(src, 'const MOVES =') + '\n' + lift(src, 'function reconcile(') + '\n' + lift(src, 'function txEvents(') + '\n' + lift(src, 'function collectorMoves(') + '\n' + lift(src, 'function taxPaid(') + '\n' +
    lift(src, 'function feePaid(') + '\n' + lift(src, 'function feeOf(') + '\n' + lift(src, 'function row(') +
    '\nreturn { feePaid, taxPaid, feeOf, row };')(coinsTxt, x => String(x));
  const tr = (from, to, amount, mi) => ({ type: 'transfer', attributes: [{ key: 'recipient', value: to }, { key: 'sender', value: from }, { key: 'amount', value: amount }]
    .concat(mi != null ? [{ key: 'msg_index', value: String(mi) }] : []) });
  const mark = (v, mi, payer) => ({ type: 'tax_payment', attributes: [{ key: 'tax_amount', value: v }].concat(payer ? [{ key: 'payer', value: payer }] : [])
    .concat(mi != null ? [{ key: 'msg_index', value: String(mi) }] : []) });
  const send = { '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: 'me', to_address: 'terra1bob' };
  const eq = { code: 0, timestamp: new Date().toISOString(),
    tx: { body: { messages: [send] }, auth_info: { fee: { amount: [{ denom: 'uluna', amount: '5000000' }] } } },
    events: [tr('me', FEE, '5000000uluna')],
    logs: [{ msg_index: 0, events: [tr('me', 'terra1bob', '100000000uluna'), tr('me', FEE, '5000000uluna'), mark('5000000uluna', null, 'me')] }] };
  // the period summary as drawn
  const box = { hidden: true, innerHTML: '', dataset: {}, addEventListener(){} };
  const sumFns = new Function('document', 'S', 'isDesk', 'ALL', 'LOADED_FOR', 'PERIOD', 'calDay', 'flows', 'worthOf', 'dayKey', 'feePaid', 'fmt', 'usd', 'esc', '$',
    lift(src, 'function clearSummary(') + '\n' + lift(src, 'function summary(') + '\nreturn summary;');
  const drawSum = t => {
    sumFns({ getElementById: id => id === 'ac-sum' ? box : null }, { ADDR: 'me' }, () => true, [t], 'me', 0, (n, i) => new Date(n - i * 864e5),
      () => [], () => 0, () => 'd', L.feePaid, v => String(v), v => '$' + v, x => String(x), () => null)('me');
    const m = /<span>Network fees<\/span><b>([^<]*)<\/b>/.exec(box.innerHTML);
    return m ? m[1] : 'none';
  };
  const detail = t => L.row('Network fee', L.feeOf(t)) + L.taxPaid(t, 'me').map(c => L.row('Burn tax', coinsTxt([c]))).join('');
  ok('fee and tax both 5 LUNC: the period summary says 5 LUNC of network fees, not 0', drawSum(eq) === '5 LUNC', drawSum(eq));
  const d1 = detail(eq);
  ok('the detail says 5 LUNC network fee and 5 LUNC burn tax on its own line',
     /<span>Network fee<\/span><b>5 LUNC<\/b>/.test(d1) && /<span>Burn tax<\/span><b>5 LUNC<\/b>/.test(d1), d1);
  // the same with message indexes at the top level: the tax is found by where it is
  const idx = Object.assign({}, eq, { events: [tr('me', FEE, '5000000uluna'), tr('me', 'terra1bob', '100000000uluna', 0), tr('me', FEE, '5000000uluna', 0), mark('5000000uluna', 0, 'me')] });
  ok('top level with msg_index: the fee (no index) stays, the tax of message 0 comes off: 5 LUNC', drawSum(idx) === '5 LUNC', drawSum(idx));
  const idxOut = Object.assign({}, eq, { events: [tr('me', FEE, '5000000uluna'), tr('me', 'terra1bob', '100000000uluna', 0)] });
  ok('indexed top level without the tax transfer: nothing taken off the 5 LUNC fee', drawSum(idxOut) === '5 LUNC', drawSum(idxOut));
  const both = Object.assign({}, eq, { events: [tr('me', FEE, '5000000uluna'), tr('me', FEE, '5000000uluna')] });
  ok('no index, both 5 LUNC transfers at the top: the asked fee tells them apart, 5 LUNC', drawSum(both) === '5 LUNC', drawSum(both));

  // 2. undelegation rewards in two assets, summed per asset in the header
  const H = f => Math.abs(f.raw) / 1e6;
  const sym = k => k === 'native:uusd' ? 'USTC' : 'LUNC';
  const amountText = f => (f.raw > 0 ? '+' : '-') + H(f) + ' ' + sym(f.key);
  const LK = new Function('primaryMsg', 'describe', 'intentOf', 'flows', 'alsoOf', 'alsoTitle', 'placeOf', 'symOfKey', 'fmt', 'human', 'amountText', 'worthOf',
    'gramSwapRow', 'permGet', 'PLACE_CODE', 'PLACE_FIXED', 'PROPHECY', 'STAKING_MSG', 'DEFI_INTENT', 'short',
    lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + lift(src, 'function look(') + '\nreturn look;')(
    ms => ms[0], () => ({ title: 'Undelegated', kind: 'stake', sub: 'terra1val' }), () => '', t => t._flows, () => [], () => '', () => '',
    sym, x => String(x), H, amountText, () => 0, () => null, () => '', {}, {}, {},
    /MsgDelegate|MsgUndelegate|MsgBeginRedelegate|WithdrawDelegatorReward/, /stake/, x => x);
  const und = (h, amount, flows) => ({ txhash: h, code: 0, timestamp: '', _flows: flows,
    tx: { body: { messages: [{ '@type': '/cosmos.staking.v1beta1.MsgUndelegate', validator_address: 'terravaloper1x', amount: { denom: 'uluna', amount: String(amount) } }] } } });
  const t20 = und('A', 20e6, [{ key: 'native:uluna', raw: 1e6 }, { key: 'native:uusd', raw: 4e6 }]), t30 = und('B', 30e6, [{ key: 'native:uluna', raw: 2e6 }]);
  const l20 = LK(t20, 'me'), l30 = LK(t30, 'me');
  ok('row: 20 LUNC requested, +1 LUNC and +4 USTC rewards', l20.top === '20 LUNC' && l20.below === '+1 LUNC · +4 USTC rewards', l20.top + ' | ' + l20.below);
  const foldSrc = src.slice(src.indexOf('let fold = { n: run.length };'), src.indexOf('// otherwise only the count'));
  const fold = new Function('fmt', 'human', 'symOfKey', 'amountText', 'run', 'main', 'sameKey',
    lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + foldSrc + '\nreturn fold;');
  const ls = [l20, l30], main = ls.map(l => l.main);
  const f = fold(x => String(x), H, sym, amountText, ls.map(l => ({ l })), main, main.every(m => m && m.key === main[0].key));
  // the folded header and its rows, drawn by rowHTML
  const byHash = { A: l20, B: l30 };
  const row = new Function('TXS', 'look', 'dayName', 'clock', 'usd', 'short', 'esc', 'face',
    lift(src, 'function rowHTML(') + '\nreturn rowHTML;')({}, t => Object.assign({}, byHash[t.txhash]), () => 'Today', () => '12:00', v => '$' + v, x => x, x => String(x), () => '');
  const head = row(t20, 'me', false, f);
  ok('header: 50 LUNC requested', /class="ac-v">50 LUNC</.test(head), head);
  ok('header: +3 LUNC and +4 USTC in rewards, none dropped', /\+3 LUNC · \+4 USTC rewards/.test(head), head);
  ok('expanded rows: 20 and 30, each with its own rewards', />20 LUNC</.test(row(t20, 'me')) && />30 LUNC</.test(row(t30, 'me')) && /\+2 LUNC rewards/.test(row(t30, 'me')));
}

group('#68 review on 8d313f8: who paid the tax, markers across lists, unstakes in one transaction, a bar below the list');
{
  const FEE = 'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa';
  const coinsTxt = cs => cs.map(c => Number(c.amount) / 1e6 + ' LUNC').join(', ');
  const L = new Function('coins', 'esc', 'wasmCalls', 'worthOf', 'short',
    [liftLine(src, 'const FEE_COLLECTOR ='), lift(src, 'function eventsOf('), lift(src, 'function feePayer('), liftLine(src, 'const MOVES ='), lift(src, 'function reconcile(') + '\n' + lift(src, 'function txEvents(') + '\n' + lift(src, 'function collectorMoves('),
     lift(src, 'function taxPaid('), lift(src, 'function flows('), lift(src, 'function feePaid('), lift(src, 'function feeOf('), lift(src, 'function row('),
     'return { feePaid, taxPaid, flows, feeOf, row, feePayer };'].join('\n'))(coinsTxt, x => String(x), () => [], () => 0, x => x);
  const tr = (from, to, amount, mi) => ({ type: 'transfer', attributes: [{ key: 'recipient', value: to }, { key: 'sender', value: from }, { key: 'amount', value: amount }]
    .concat(mi != null ? [{ key: 'msg_index', value: String(mi) }] : []) });
  const mark = (v, mi) => ({ type: 'tax_payment', attributes: [{ key: 'tax_amount', value: v }].concat(mi != null ? [{ key: 'msg_index', value: String(mi) }] : []) });
  // the summary's fee tile and the detail's lines, as drawn
  const box = { hidden: true, innerHTML: '', dataset: {}, addEventListener(){} };
  const sumFns = new Function('document', 'S', 'isDesk', 'ALL', 'LOADED_FOR', 'PERIOD', 'calDay', 'flows', 'worthOf', 'dayKey', 'feePaid', 'fmt', 'usd', 'esc', '$',
    lift(src, 'function clearSummary(') + '\n' + lift(src, 'function summary(') + '\nreturn summary;');
  const tile = (t, me) => {
    sumFns({ getElementById: id => id === 'ac-sum' ? box : null }, { ADDR: me }, () => true, [t], me, 0, (n, i) => new Date(n - i * 864e5),
      () => [], () => 0, () => 'd', L.feePaid, v => String(v), v => '$' + v, x => String(x), () => null)(me);
    return (/<span>Network fees<\/span><b>([^<]*)<\/b>/.exec(box.innerHTML) || [])[1];
  };
  const detail = (t, me) => {
    const p = L.feePayer(t);
    return L.row('Network fee', L.feeOf(t) + (p && p !== me ? ' · paid by ' + p : '')) + L.taxPaid(t, me).map(c => L.row('Burn tax', coinsTxt([c]))).join('');
  };
  ok('the detail names a fee paid by someone else', /if \(feeOf\(t\)\) html \+= row\('Network fee', feeOf\(t\) \+ \(payer && payer !== me \? ' \\u00b7 paid by ' \+ short\(payer\) : ''\)\);/.test(src));

  // 1. Alice pays 5 LUNC tax on a send to Bob; Bob sponsors the 5 LUNC fee
  const sponsored = (copies) => ({ code: 0, timestamp: new Date().toISOString(),
    tx: { body: { messages: [{ '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: 'alice', to_address: 'bob' }] },
          auth_info: { fee: { amount: [{ denom: 'uluna', amount: '5000000' }], granter: 'bob' } } },
    events: [tr('bob', FEE, '5000000uluna')].concat(copies ? [tr('alice', 'bob', '95000000uluna', 0), tr('alice', FEE, '5000000uluna', 0), mark('5000000uluna', 0)] : []),
    logs: [{ msg_index: 0, events: [tr('alice', 'bob', '95000000uluna'), tr('alice', FEE, '5000000uluna'), mark('5000000uluna')] }] });
  for (const copies of [false, true]) {
    const t = sponsored(copies), w = copies ? ' (top level with indexed copies)' : '';
    const fb = L.flows(t, 'bob');
    ok('Bob’s row: +95 LUNC received, not +90' + w, fb.length === 1 && fb[0].raw === 95000000, JSON.stringify(fb));
    ok('Bob: 5 LUNC in network fees in the summary' + w, tile(t, 'bob') === '5 LUNC', tile(t, 'bob'));
    ok('Bob’s detail: 5 LUNC fee and no burn tax' + w, /Network fee<\/span><b>5 LUNC<\/b>/.test(detail(t, 'bob')) && !/Burn tax/.test(detail(t, 'bob')), detail(t, 'bob'));
    const fa = L.flows(t, 'alice');
    ok('Alice’s row: -100 LUNC (95 sent, 5 tax)' + w, fa.length === 1 && fa[0].raw === -100000000, JSON.stringify(fa));
    ok('Alice’s detail: 5 LUNC burn tax, the fee named as Bob’s' + w, /Burn tax<\/span><b>5 LUNC<\/b>/.test(detail(t, 'alice')) && /paid by bob/.test(detail(t, 'alice')), detail(t, 'alice'));
    ok('Alice: no network fees in the period summary' + w, tile(t, 'alice') === '0 LUNC', tile(t, 'alice'));
  }

  // 2. two messages, taxes of 3 and 5, a 10 LUNC fee; the top level has the
  // three moves and only the first marker, the logs have both markers
  const two = { code: 0, timestamp: new Date().toISOString(),
    tx: { body: { messages: [{ '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: 'me' }, { '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: 'me' }] },
          auth_info: { fee: { amount: [{ denom: 'uluna', amount: '10000000' }] } } },
    events: [tr('me', FEE, '10000000uluna'), tr('me', FEE, '3000000uluna'), tr('me', FEE, '5000000uluna'), mark('3000000uluna')],
    logs: [{ msg_index: 0, events: [tr('me', 'terra1a', '97000000uluna'), tr('me', FEE, '3000000uluna'), mark('3000000uluna')] },
           { msg_index: 1, events: [tr('me', 'terra1b', '95000000uluna'), tr('me', FEE, '5000000uluna'), mark('5000000uluna')] }] };
  ok('the summary: 10 LUNC in network fees, not 15', tile(two, 'me') === '10 LUNC', tile(two, 'me'));
  const d2 = detail(two, 'me');
  ok('the detail: both taxes, 3 and 5 LUNC (8 in all)', (d2.match(/Burn tax<\/span><b>([0-9.]+) LUNC/g) || []).map(x => x.replace(/\D+/g, '')).join('+') === '3+5', d2);
  ok('and the 10 LUNC fee', /Network fee<\/span><b>10 LUNC<\/b>/.test(d2), d2);
  const noAuth = Object.assign({}, two, { tx: { body: two.tx.body } });
  ok('the same without the fee in auth_info: still 10 and 3 + 5', tile(noAuth, 'me') === '10 LUNC' && L.taxPaid(noAuth, 'me').map(c => c.amount / 1e6).join('+') === '3+5');

  // 3. two MsgUndelegate in one transaction
  const H = f => Math.abs(f.raw) / 1e6;
  const sym = k => k === 'native:uusd' ? 'USTC' : 'LUNC';
  const amountText = f => (f.raw > 0 ? '+' : '-') + H(f) + ' ' + sym(f.key);
  const LK = new Function('primaryMsg', 'describe', 'intentOf', 'flows', 'alsoOf', 'alsoTitle', 'placeOf', 'symOfKey', 'fmt', 'human', 'amountText', 'worthOf',
    'gramSwapRow', 'permGet', 'PLACE_CODE', 'PLACE_FIXED', 'PROPHECY', 'STAKING_MSG', 'DEFI_INTENT', 'short',
    lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + lift(src, 'function look(') + '\nreturn look;')(
    ms => ms[0], () => ({ title: 'Undelegated', kind: 'stake', sub: 'terra1val' }), () => '', t => t._flows, () => [], () => '', () => '',
    sym, x => String(x), H, amountText, () => 0, () => null, () => '', {}, {}, {},
    /MsgDelegate|MsgUndelegate|MsgBeginRedelegate|WithdrawDelegatorReward/, /stake/, x => x);
  const um = a => ({ '@type': '/cosmos.staking.v1beta1.MsgUndelegate', delegator_address: 'me', validator_address: 'terravaloper1x', amount: { denom: 'uluna', amount: String(a) } });
  const one = { txhash: 'U', code: 0, timestamp: '', _flows: [{ key: 'native:uluna', raw: 1e6 }, { key: 'native:uusd', raw: 4e6 }], tx: { body: { messages: [um(20e6), um(30e6)] } } };
  const lu = LK(one, 'me');
  ok('one transaction, two unstakes of 20 and 30: Undelegated ×2, 50 LUNC requested', /×2$/.test(lu.title) && lu.top === '50 LUNC' && lu.main.req === 50e6, lu.title + ' | ' + lu.top);
  ok('its rewards stay apart as income', lu.below === '+1 LUNC · +4 USTC rewards', lu.below);
  const foldSrc = src.slice(src.indexOf('let fold = { n: run.length };'), src.indexOf('// otherwise only the count'));
  const fold = new Function('fmt', 'human', 'symOfKey', 'amountText', 'run', 'main', 'sameKey',
    lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + foldSrc + '\nreturn fold;');
  const lu2 = LK({ txhash: 'V', code: 0, timestamp: '', _flows: [{ key: 'native:uluna', raw: 2e6 }], tx: { body: { messages: [um(10e6)] } } }, 'me');
  const fz = fold(x => String(x), H, sym, amountText, [lu, lu2].map(l => ({ l })), [lu.main, lu2.main], true);
  ok('folded with a 10 LUNC unstake: 60 LUNC, rewards +3 LUNC · +4 USTC', fz.top === '60 LUNC' && fz.below === '+3 LUNC · +4 USTC rewards', JSON.stringify(fz));
  const foreign = LK({ txhash: 'W', code: 0, timestamp: '', _flows: [], tx: { body: { messages: [um(20e6), Object.assign(um(30e6), { delegator_address: 'terra1else' })] } } }, 'me');
  ok('another delegator’s message in it is not added', foreign.top === '20 LUNC', foreign.top);

  // 4. a bar for a day below the first 40 rows
  const today = new Date(), yday = new Date(Date.now() - 864e5);
  const dk = d => { const x = new Date(d); return x.getFullYear() + '-' + (x.getMonth() + 1) + '-' + x.getDate(); };
  const txs = Array.from({ length: 40 }, (_, i) => ({ txhash: 'T' + i, timestamp: today.toISOString() })).concat([{ txhash: 'Y', timestamp: yday.toISOString() }]);
  const list = { innerHTML: '' }, scrolled = [];
  const docB = { getElementById: id => {
    if (!/^ac-d-/.test(id) || list.innerHTML.indexOf('id="' + id + '"') < 0) return null;
    return { scrollIntoView: () => scrolled.push(id) };
  } };
  const els = { '#ac-list': list, '#ac-chips': null, '#ac-note': { textContent: '' } };
  const B = new Function('document', 'S', '$', 'esc', 'short', 'face', 'look', 'dayKey', 'dayName', 'worthOf', 'usd', 'foldDay', 'paintIcons', 'summary', 'learnPlaces', 'GROUPS', 'TXS',
    "let ALL = TXS, FILTER = 'all', SHOWN = 40, PENDING = [], MORE = false, PERIOD = 30;\n" +
    lift(src, 'function pendingRow(') + '\n' + lift(src, 'function render(') + '\n' + lift(src, 'function sumClick(') + '\n' + lift(src, 'function revealDay(') +
    '\nreturn { render, sumClick, shown: () => SHOWN };')(
    docB, { ADDR: 'me' }, q => els[q] || null, x => String(x), x => x, () => '', () => ({ group: 'transfers', flows: [] }),
    dk, () => 'day', () => 0, v => '$' + v, xs => xs.map(x => '<div class="ac-row">' + x.t.txhash + '</div>').join(''), () => {}, () => {}, () => {}, [['all', 'All']], txs);
  B.render();
  const yk = dk(yday);
  ok('41 rows, 40 drawn: yesterday’s heading is not in the list yet', list.innerHTML.indexOf('ac-d-' + yk) < 0 && (list.innerHTML.match(/class="ac-row"/g) || []).length === 40);
  const bar = { getAttribute: () => yk };
  B.sumClick({ target: { closest: sel => sel === '[data-day]' ? bar : null } });
  ok('clicking yesterday’s bar draws its heading and its row', list.innerHTML.indexOf('id="ac-d-' + yk + '"') >= 0 && list.innerHTML.indexOf('>Y<') >= 0, B.shown());
  ok('and scrolls to that heading', scrolled.length === 1 && scrolled[0] === 'ac-d-' + yk, JSON.stringify(scrolled));
  ok('the summary’s bars use this click', /box\.addEventListener\('click', sumClick\);/.test(src));
}

group('#68 review on 8b99a18: events found only at the top level, unstakes of this wallet only');
{
  const FEE = 'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa';
  const coinsTxt = cs => cs.map(c => Number(c.amount) / 1e6 + ' LUNC').join(', ');
  const L = new Function('coins', 'esc', 'wasmCalls', 'worthOf', 'short',
    [liftLine(src, 'const FEE_COLLECTOR ='), lift(src, 'function eventsOf('), lift(src, 'function feePayer('), liftLine(src, 'const MOVES ='), lift(src, 'function reconcile('),
     lift(src, 'function txEvents('), lift(src, 'function collectorMoves('), lift(src, 'function taxPaid('), lift(src, 'function flows('), lift(src, 'function feePaid('),
     lift(src, 'function feeOf('), lift(src, 'function row('), 'return { feePaid, taxPaid, flows, feeOf, row };'].join('\n'))(coinsTxt, x => String(x), () => [], () => 0, x => x);
  const tr = (from, to, amount, mi) => ({ type: 'transfer', attributes: [{ key: 'recipient', value: to }, { key: 'sender', value: from }, { key: 'amount', value: amount }]
    .concat(mi != null ? [{ key: 'msg_index', value: String(mi) }] : []) });
  const box = { hidden: true, innerHTML: '', dataset: {}, addEventListener(){} };
  const sumFns = new Function('document', 'S', 'isDesk', 'ALL', 'LOADED_FOR', 'PERIOD', 'calDay', 'flows', 'worthOf', 'dayKey', 'feePaid', 'fmt', 'usd', 'esc', '$',
    lift(src, 'function clearSummary(') + '\n' + lift(src, 'function summary(') + '\nreturn summary;');
  const tile = (t, me) => {
    sumFns({ getElementById: id => id === 'ac-sum' ? box : null }, { ADDR: me }, () => true, [t], me, 0, (n, i) => new Date(n - i * 864e5),
      () => [], () => 0, () => 'd', L.feePaid, v => String(v), v => '$' + v, x => String(x), () => null)(me);
    return (/<span>Network fees<\/span><b>([^<]*)<\/b>/.exec(box.innerHTML) || [])[1];
  };
  // 1. everything at the top level; the log has only Bob's 95
  const t1 = { code: 0, timestamp: new Date().toISOString(),
    tx: { body: { messages: [{ '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: 'alice', to_address: 'bob' }] }, auth_info: { fee: { amount: [{ denom: 'uluna', amount: '10000000' }] } } },
    events: [tr('alice', FEE, '10000000uluna'), tr('alice', 'bob', '95000000uluna', 0), tr('alice', FEE, '5000000uluna', 0),
             { type: 'tax_payment', attributes: [{ key: 'tax_amount', value: '5000000uluna' }, { key: 'msg_index', value: '0' }] }],
    logs: [{ msg_index: 0, events: [tr('alice', 'bob', '95000000uluna')] }] };
  const fa = L.flows(t1, 'alice');
  ok('Alice’s row: -100 LUNC, the tax found only at the top level included', fa.length === 1 && fa[0].raw === -100000000, JSON.stringify(fa));
  const d = L.row('Network fee', L.feeOf(t1)) + L.taxPaid(t1, 'alice').map(c => L.row('Burn tax', coinsTxt([c]))).join('');
  ok('the detail: 5 LUNC burn tax', /Burn tax<\/span><b>5 LUNC<\/b>/.test(d), d);
  ok('the summary: 10 LUNC in network fees', tile(t1, 'alice') === '10 LUNC', tile(t1, 'alice'));
  ok('Bob’s 95 is counted once, not twice', L.flows(t1, 'bob')[0].raw === 95000000, JSON.stringify(L.flows(t1, 'bob')));
  // two equal events in one message: two moves, each with at most one copy dropped
  const t2 = { events: [tr('me', 'terra1a', '1000000uluna', 0), tr('me', 'terra1a', '1000000uluna', 0)], logs: [{ events: [tr('me', 'terra1a', '1000000uluna')] }] };
  ok('two equal moves at the top level, one in the log: both counted', L.flows(t2, 'me')[0].raw === -2000000, JSON.stringify(L.flows(t2, 'me')));

  // 3. undelegations: this wallet's messages give the count, amount and validator
  const H = f => Math.abs(f.raw) / 1e6;
  const sym = () => 'LUNC';
  const amountText = f => (f.raw > 0 ? '+' : '-') + H(f) + ' ' + sym(f.key);
  const describe = new Function('t', 'me', 'return { title: "Undelegated", kind: "stake", sub: t.tx.body.messages[0].validator_address };');
  const LK = new Function('primaryMsg', 'describe', 'intentOf', 'flows', 'alsoOf', 'alsoTitle', 'placeOf', 'symOfKey', 'fmt', 'human', 'amountText', 'worthOf',
    'gramSwapRow', 'permGet', 'PLACE_CODE', 'PLACE_FIXED', 'PROPHECY', 'STAKING_MSG', 'DEFI_INTENT', 'short',
    lift(src, 'function byAsset(') + '\n' + liftLine(src, 'const rewardText =') + '\n' + lift(src, 'function look(') + '\nreturn look;')(
    ms => ms[0], describe, () => '', t => t._flows, () => [], () => '', () => '',
    sym, x => String(x), H, amountText, () => 0, () => null, () => '', {}, {}, {},
    /MsgDelegate|MsgUndelegate|MsgBeginRedelegate|WithdrawDelegatorReward/, /stake/, x => x);
  const um = (who, val, a) => ({ '@type': '/cosmos.staking.v1beta1.MsgUndelegate', delegator_address: who, validator_address: val, amount: { denom: 'uluna', amount: String(a) } });
  const ab = LK({ code: 0, _flows: [], tx: { body: { messages: [um('me', 'valA', 20e6), um('me', 'valB', 30e6)] } } }, 'me');
  ok('20 from A and 30 from B: ×2, 50 LUNC across two validators', ab.title === 'Undelegated ×2' && ab.top === '50 LUNC' && ab.sub === '2 validators', ab.title + ' | ' + ab.top + ' | ' + ab.sub);
  const mix = LK({ code: 0, _flows: [], tx: { body: { messages: [um('terra1else', 'valA', 20e6), um('me', 'valB', 30e6)] } } }, 'me');
  ok('another delegator’s 20 from A first, this wallet’s 30 from B: one request, 30 LUNC, validator B',
    mix.title === 'Undelegated' && mix.top === '30 LUNC' && mix.sub === 'valB' && mix.main.req === 30e6, mix.title + ' | ' + mix.top + ' | ' + mix.sub);
}

group('#68 review on 8b4c1d3: the older SDK log, several transfers in one event');
{
  const L = new Function('wasmCalls', 'worthOf', 'coins',
    [liftLine(src, 'const FEE_COLLECTOR ='), lift(src, 'function eventsOf('), lift(src, 'function feePayer('), liftLine(src, 'const MOVES ='), lift(src, 'function reconcile('),
     lift(src, 'function txEvents('), lift(src, 'function collectorMoves('), lift(src, 'function taxPaid('), lift(src, 'function flows('), lift(src, 'function transfersIn('),
     'return { flows, transfersIn };'].join('\n'))(() => [], () => 0, cs => cs.map(c => c.amount + c.denom).join());
  const A = (k, v) => ({ key: k, value: v });
  const tr = (from, to, amount) => ({ type: 'transfer', attributes: [A('recipient', to), A('sender', from), A('amount', amount)] });
  const topEv = [tr('alice', 'bob', '20000000uluna'), tr('alice', 'carol', '30000000uluna')];
  const grouped = { type: 'transfer', attributes: [A('recipient', 'bob'), A('sender', 'alice'), A('amount', '20000000uluna'),
    A('recipient', 'carol'), A('sender', 'alice'), A('amount', '30000000uluna')] };
  const forms = [['grouped log attributes', [grouped]], ['separate log events', topEv]];
  for (const [name, logEvents] of forms) {
    for (const withTop of [false, true]) {
      const t = { logs: [{ events: logEvents }], events: withTop ? topEv : [] }, w = name + (withTop ? ', with the top-level list' : ', logs only');
      const fb = L.flows(t, 'bob'), fc = L.flows(t, 'carol'), fa = L.flows(t, 'alice');
      ok(w + ': Bob +20 LUNC', fb.length === 1 && fb[0].raw === 20000000, JSON.stringify(fb));
      ok(w + ': Carol +30 LUNC', fc.length === 1 && fc[0].raw === 30000000, JSON.stringify(fc));
      ok(w + ': Alice -50 LUNC', fa.length === 1 && fa[0].raw === -50000000, JSON.stringify(fa));
    }
  }
  // two genuine identical payments in one grouped event still count twice
  const twice = { logs: [{ events: [{ type: 'transfer', attributes: [A('recipient', 'bob'), A('sender', 'alice'), A('amount', '20000000uluna'),
    A('recipient', 'bob'), A('sender', 'alice'), A('amount', '20000000uluna')] }] }], events: [tr('alice', 'bob', '20000000uluna'), tr('alice', 'bob', '20000000uluna')] };
  ok('two identical payments of 20, grouped in the log and separate at the top: Bob +40', L.flows(twice, 'bob')[0].raw === 40000000, JSON.stringify(L.flows(twice, 'bob')));
  ok('Alice’s detail lists both recipients from a grouped log', L.transfersIn({ logs: [{ events: [grouped] }] }, 'alice').map(m => m.other).join() === 'bob,carol');
}

group('#125 review: another language draws the day names of the open chart and list again');
{
  const summaryBox = { hidden: true, innerHTML: '', dataset: {}, addEventListener(){} }, list = { innerHTML: '' }, note = { textContent: '' };
  const heard = {}, doc = { documentElement: { lang: 'en' }, getElementById: id => id === 'ac-sum' ? summaryBox : null, addEventListener: (n, f) => { heard[n] = f; } };
  const S = { ADDR: 'A' };
  const day = new Date(); day.setDate(day.getDate() - 3); day.setHours(12, 0, 0, 0);
  const wire = (src.match(/^document\.addEventListener\('frontier:lang'.*$/m) || [''])[0];
  const M = new Function('document', 'S', 'isDesk', 'flows', 'worthOf', 'feePaid', 'fmt', 'usd', 'esc', '$', 'GROUPS', 'look', 'foldDay', 'paintIcons', 'learnPlaces', 'pendingRow', 'T',
    `let ALL = [T], LOADED_FOR = 'A', PERIOD = 7, FILTER = 'all', SHOWN = 40, MORE = false, PENDING = [], ON_SCREEN = '';\n` +
    [lift(src, 'const dayKey ='), lift(src, 'function dayName('), lift(src, 'function calDay('), lift(src, 'function clearSummary('), lift(src, 'function summary('), lift(src, 'function render('), lift(src, 'function relang(')].join('\n') +
    '\n' + wire + '\nreturn { render };')(doc, S, () => true, () => [{ raw: 1, key: 'k' }], () => 5, () => 0, String, v => String(v), String,
    s => s === '#ac-list' ? list : s === '#ac-note' ? note : null, [], () => ({ group: 'transfers', flows: [], title: 'Received' }), () => '', () => {}, () => {}, () => '', { code: 0, timestamp: day.toISOString(), txhash: 'h' });
  M.render();
  const short = l => day.toLocaleDateString(l, { day: 'numeric', month: 'short' }), long = l => day.toLocaleDateString(l, { day: 'numeric', month: 'long' });
  const bar = () => (/title="([^"]*): \+/.exec(summaryBox.innerHTML) || [])[1];
  ok('opened in English: ' + short('en-GB'), bar() === short('en-GB') && list.innerHTML.includes('<span>' + long('en-GB') + '</span>'), bar());
  for (const l of ['fr', 'ru', 'it', 'es', 'tr', 'en']) {
    doc.documentElement.lang = l; heard['frontier:lang'] && heard['frontier:lang']();
    const want = l === 'en' ? 'en-GB' : l;
    ok(l + ', the chart still open: its days read ' + short(want), bar() === short(want), bar());
    ok(l + ': and so do the list’s headings', list.innerHTML.includes('<span>' + long(want) + '</span>'), list.innerHTML);
  }
  // not over another wallet: nothing is drawn for one whose history is not read yet
  S.ADDR = 'B'; doc.documentElement.lang = 'fr'; const was = summaryBox.innerHTML; heard['frontier:lang']();
  ok('another wallet opened meanwhile: A’s chart is not drawn again for it', summaryBox.innerHTML === was);
}
