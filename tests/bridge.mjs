/* Bridge form regressions (#103 review, Nans):

   1. amounts are read and shown in the wallet's language and precision:
      "1,5" in French is 1.5 (it quoted 15), "0.001" shows as 0.001 (it showed
      0), one micro-unit round-trips;
   2. a balance reply is used only for the token and wallet it was asked for:
      a LUNC reply that lands after the switch to USTC is dropped;
   3. a live fee is gone the moment its inputs change: no Ethereum fee marked
      Live on the Solana screen while the Solana quote is on its way.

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

// the shipped code really uses these: no hand-rolled parser left, requote clears first
ok('bridge.js reads amounts through amount.js', /from '\.\/amount\.js'/.test(src) && !/replace\(\/\[\\s,\]\/g/.test(src));
ok('requote drops the old fee before its debounce', /function requote\(\)\{[\s\S]*?F\.fee = null;[\s\S]*?setTimeout/.test(src));
ok('the balance reply is checked against the current token and wallet', /BAL\.ok\(t, balKey\(\)\)/.test(src));
ok('MAX waits for a current balance', /if \(!balReady\(\)\) return;/.test(src));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
