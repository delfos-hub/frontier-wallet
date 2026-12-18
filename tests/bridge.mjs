/* Bridge form regressions (#103 review, Nans):

   1. amounts are read and shown in the wallet's language and precision:
      "1,5" in French is 1.5 (it quoted 15), "0.001" shows as 0.001 (it showed
      0), one micro-unit round-trips;
   2. a balance reply is used only for the token and wallet it was asked for:
      a LUNC reply that lands after the switch to USTC is dropped;
   3. a live fee is gone the moment its inputs change: no Ethereum fee marked
      Live on the Solana screen while the Solana quote is on its way;
   4. (second review) a quote is live only when the mailbox really answered:
      a failed or malformed hook lookup, a missing or empty fee list, another
      currency or a mixed list is Unavailable with LUNC MAX disabled (it showed
      "0 LUNC Live" with MAX on); an explicit "0" uluna fee stays valid; a later
      valid quote brings back both the live fee and MAX.

   The functions are lifted out of the shipped bridge.js (it touches the DOM on
   load); amount.js is the real module.

       node tests/bridge.mjs
*/
import fs from 'fs';
import path from 'path';
import { formatRaw, parseAmount, currentLang } from '../assets/js/amount.js';

let pass = 0, fail = 0;
function ok(name, cond, more){
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (more !== undefined ? '\n       ' + more : '')); }
}
const src = fs.readFileSync(path.resolve('assets/js/bridge.js'), 'utf8');
function lift(start){
  const i = src.indexOf(start);
  if (i < 0) throw new Error('not found: ' + start);
  if (start.startsWith('const ') && !src.slice(i, src.indexOf('\n', i)).includes('{')) return src.slice(i, src.indexOf('\n', i));
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && !--d) break; }
  return src.slice(i, j + 1) + (start.startsWith('const') ? ';' : '');
}
const code = [lift('const DEC ='), lift('function amountRaw('), lift('function amountErr('), lift('const showRaw ='), lift('function gate('), lift('function feeView(')].join('\n');
const B = new Function('parseAmount', 'formatRaw', 'currentLang', code + '\nreturn { amountRaw, amountErr, showRaw, gate, feeView };')(parseAmount, formatRaw, currentLang);

// 1. language and precision
ok('French "1,5" is 1.5 LUNC, not 15', B.amountRaw('1,5', 'fr') === 1500000n, String(B.amountRaw('1,5', 'fr')));
ok('English "1.5" is 1.5', B.amountRaw('1.5', 'en') === 1500000n);
ok('"0.001" is read as 1000 micro', B.amountRaw('0.001', 'en') === 1000n);
ok('and shown back as 0.001, not 0', B.showRaw(1000n, 'en') === '0.001', B.showRaw(1000n, 'en'));
ok('one micro-unit round-trips', B.showRaw(B.amountRaw('0.000001', 'en'), 'en') === '0.000001');
ok('in French too', B.showRaw(B.amountRaw('0,000001', 'fr'), 'fr') === '0,000001', B.showRaw(B.amountRaw('0,000001', 'fr'), 'fr'));
ok('a fee is shown with every digit', B.showRaw(3644617303n, 'en') === '3,644.617303', B.showRaw(3644617303n, 'en'));
ok('more decimals than the token has is refused, not cut', B.amountRaw('0.0000001', 'en') === null && /decimals/.test(B.amountErr('0.0000001', 'en')));
ok('"12,345" in English is a question, not 12.345', B.amountRaw('12,345', 'en') === null && B.amountErr('12,345', 'en') !== '');
ok('an empty field is no error', B.amountErr('', 'en') === '');

// 2. a balance reply for another token is dropped
{
  const G = B.gate();
  const lunc = G.take('terra1me|LUNC');          // asked, still on its way
  const ustc = G.take('terra1me|USTC');          // the user switched to USTC
  ok('the USTC reply, for the USTC screen, is used', G.ok(ustc, 'terra1me|USTC'));
  ok('the late LUNC reply on the USTC screen is dropped', !G.ok(lunc, 'terra1me|USTC'));
  ok('even if the user went back to LUNC meanwhile, an older ticket is dropped', !G.ok(lunc, 'terra1me|LUNC'));
  const other = G.take('terra1other|USTC');
  ok('a reply for another wallet is dropped', !G.ok(other, 'terra1me|USTC'));
}

// 3. the fee belongs to the inputs it was quoted for
{
  const eth = 'LUNC|ethereum|100000000', sol = 'LUNC|solana|100000000';
  const F = { fee: 3644617303n, feeKey: eth, feeErr: false };
  ok('on the Ethereum screen the Ethereum fee is live', B.feeView(F, eth) === 'live');
  ok('switched to Solana, the same fee is not live: it is loading', B.feeView(F, sol) === 'loading');
  const G = B.gate();
  const tEth = G.take(eth), tSol = G.take(sol);
  ok('a late Ethereum quote is not applied on the Solana screen', !G.ok(tEth, sol));
  ok('the Solana quote is', G.ok(tSol, sol));
  ok('a failed quote shows unavailable only for its own inputs', B.feeView({ fee: null, feeKey: sol, feeErr: true }, sol) === 'error' && B.feeView({ fee: null, feeKey: eth, feeErr: true }, sol) === 'loading');
  ok('a changed amount needs a new quote too', B.feeView(F, 'LUNC|ethereum|5000000') === 'loading');
}

// 4. the fee is live only when the mailbox really answered (second review)
{
  const Q = lift('async function quote('), H = lift('function hookOf('), Fo = lift('function feeOf('), M = lift('function maxOff('),
        RQ = lift('function requote('), FV = lift('function feeView('), G = lift('function gate(');
  const HOOK = 'terra1hook', ROUTER = 'a'.repeat(64);
  const routes = { LUNC: { warp: 'terra1warp', to: { ethereum: '0x' + 'a'.repeat(40) } } };
  const chains = { ethereum: { kind: 'evm', domain: 1 } };
  // stand-ins for the network, the screen and the debounce
  const make = new Function('smartQ', 'ROUTES', 'CHAINS', 'MAILBOX', 'b58hex', 'F', 'quoteKey', 'toMicro', 'drawNums', 'drawBal', 'setTimeout', 'clearTimeout',
    [Q, H, Fo, M, FV, G, 'const QUOTE = gate(); let qTimer = null;', RQ].join('\n') +
    '\nreturn { quote, hookOf, feeOf, maxOff, feeView, requote };');
  function rig(answers){
    const F = { tok: 'LUNC', chain: 'ethereum', amount: '100', fee: null, feeKey: '', feeErr: false };
    let pending = null, asked = [];
    const smartQ = async (c, msg) => {
      asked.push(c);
      const a = c === 'terra1warp' ? answers.hook : answers.mailbox;
      if (a instanceof Error) throw a;
      return typeof a === 'function' ? a(msg) : a;
    };
    const R = make(smartQ, routes, chains, 'terra1mailbox', () => ROUTER, F, () => 'LUNC|ethereum|100000000', () => 100000000n,
      () => {}, () => {}, fn => { pending = fn; return 1; }, () => {});
    return { F, R, asked, set: a => Object.assign(answers, a), async run(){ R.requote(); await pending(); } };
  }
  const key = 'LUNC|ethereum|100000000';
  const unavailable = async (name, answers) => {
    const t = rig(answers); await t.run();
    ok(name + ': Unavailable, LUNC MAX off', t.R.feeView(t.F, key) === 'error' && t.R.maxOff(t.F, key, true) === true, JSON.stringify({ v: t.R.feeView(t.F, key), fee: String(t.F.fee) }));
    return t;
  };
  const okHook = { hook: HOOK }, okFee = { fees: [{ denom: 'uluna', amount: '3644617303' }] };

  // a failed or malformed hook lookup stops the quote before dispatch
  {
    const t = await unavailable('hook lookup fails', { hook: new Error('query 500'), mailbox: okFee });
    ok('and the mailbox is not asked with a guessed hook', !t.asked.includes('terra1mailbox'));
  }
  await unavailable('hook reply without a hook field', { hook: {}, mailbox: okFee });
  await unavailable('empty hook string', { hook: { hook: '  ' }, mailbox: okFee });
  await unavailable('hook of the wrong type', { hook: { hook: 42 }, mailbox: okFee });
  await unavailable('hook reply is null', { hook: null, mailbox: okFee });
  {
    let sent;
    const t = rig({ hook: { hook: null }, mailbox: msg => { sent = msg; return okFee; } }); await t.run();
    ok('an explicit hook: null is valid and sent as null', t.R.feeView(t.F, key) === 'live' && sent.hook.quote_dispatch.msg.hook === null);
  }
  {
    let sent;
    const t = rig({ hook: okHook, mailbox: msg => { sent = msg; return okFee; } }); await t.run();
    ok('the route hook is passed to the mailbox', sent.hook.quote_dispatch.msg.hook === HOOK);
  }

  // missing, empty or unsupported fees
  await unavailable('mailbox 200 without fees', { hook: okHook, mailbox: {} });
  await unavailable('fees: null', { hook: okHook, mailbox: { fees: null } });
  await unavailable('empty fee list', { hook: okHook, mailbox: { fees: [] } });
  await unavailable('only a uusd fee', { hook: okHook, mailbox: { fees: [{ denom: 'uusd', amount: '100' }] } });
  await unavailable('mixed uluna and uusd (no partial total)', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '100' }, { denom: 'uusd', amount: '5' }] } });
  await unavailable('a number instead of a string amount', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: 100 }] } });
  await unavailable('a negative amount', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '-1' }] } });
  await unavailable('a decimal amount', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '1.5' }] } });
  await unavailable('a null coin', { hook: okHook, mailbox: { fees: [null] } });
  await unavailable('mailbox reply is null', { hook: okHook, mailbox: null });
  await unavailable('mailbox query fails', { hook: okHook, mailbox: new Error('query 502') });

  // what stays valid
  {
    const t = rig({ hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '0' }] } }); await t.run();
    ok('an explicit "0" uluna fee is a live quote of 0', t.R.feeView(t.F, key) === 'live' && t.F.fee === 0n && t.R.maxOff(t.F, key, true) === false);
  }
  {
    const t = rig({ hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '3000000000' }, { denom: 'uluna', amount: '644617303' }] } }); await t.run();
    ok('several uluna coins are added up', t.F.fee === 3644617303n);
  }

  // recovery: after a failure, a valid quote brings back the fee and MAX
  {
    const t = rig({ hook: okHook, mailbox: {} }); await t.run();
    ok('first reply has no fees: Unavailable, MAX off', t.R.feeView(t.F, key) === 'error' && t.R.maxOff(t.F, key, true));
    t.set({ mailbox: okFee }); await t.run();
    ok('next valid quote: live fee again', t.R.feeView(t.F, key) === 'live' && t.F.fee === 3644617303n && !t.F.feeErr);
    ok('and MAX is back on', t.R.maxOff(t.F, key, true) === false);
    t.set({ hook: new Error('down') }); await t.run();
    ok('a later hook failure turns it off again', t.R.feeView(t.F, key) === 'error' && t.R.maxOff(t.F, key, true));
    t.set({ hook: okHook }); await t.run();
    ok('and a valid quote restores it', t.R.feeView(t.F, key) === 'live' && !t.R.maxOff(t.F, key, true));
  }
  // USTC MAX does not wait for the LUNC fee, but still needs a balance
  {
    const R = rig({}).R;
    ok('USTC MAX is on with a balance even while the fee is unavailable', R.maxOff({ tok: 'USTC', fee: null, feeKey: key, feeErr: true }, key, true) === false);
    ok('and off without a balance', R.maxOff({ tok: 'USTC', fee: 1n, feeKey: key }, key, false) === true);
  }
}

// the shipped code really uses these: no hand-rolled parser left, requote clears first
ok('bridge.js reads amounts through amount.js', /from '\.\/amount\.js'/.test(src) && !/replace\(\/\[\\s,\]\/g/.test(src));
ok('requote drops the old fee before its debounce', /function requote\(\)\{[\s\S]*?F\.fee = null;[\s\S]*?setTimeout/.test(src));
ok('the balance reply is checked against the current token and wallet', /BAL\.ok\(t, balKey\(\)\)/.test(src));
ok('MAX waits for a current balance', /if \(!balReady\(\)\) return;/.test(src));
ok('no fallback hook and no silent fee filter left', !/catch \(e\) \{\}\s*\n\s*const d = await smartQ\(MAILBOX/.test(src) && !/\.filter\(c => c\.denom === 'uluna'\)/.test(src));
ok('MAX is drawn through maxOff', /mx\.disabled = maxOff\(F, quoteKey\(\), balReady\(\)\)/.test(src));

// the rail (Nans's idea): a soft streak gliding down the left edge, quiet under reduced motion
ok('rail: the streak runs down the left of the column', /class="br-rail" aria-hidden="true"><i><\/i><\/span>/.test(src) && /railH\(\);/.test(src));
ok('rail: its run covers the column height', /--br-rail-h/.test(src));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
