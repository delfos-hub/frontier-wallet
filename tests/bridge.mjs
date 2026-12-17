/* Bridge regressions. The recipient of a bridge transfer, as the warp route
   reads it; and the #103 review cases (amount language and precision, stale
   balance and fee replies), further down.

   The recipient of a bridge transfer, as the warp route reads it.

   A wrong encoding here sends coins to an address nobody holds, so the two
   forms are checked against values worked out independently: an EVM address
   is 20 bytes left-padded to 32 (the form used by the mainnet test transfer of
   Dec 11 2026, delivered), a Solana address is its 32 base58-decoded bytes.
   The functions are lifted out of the shipped bridge.js, which touches the DOM
   on load.

       node tests/bridge.mjs
*/
import fs from 'fs';
import path from 'path';
import { formatRaw, parseAmount, currentLang } from '../assets/js/amount.js';

let pass = 0, fail = 0;
function ok(name, cond, more){
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (more ? '\n       ' + more : '')); }
}
const src = fs.readFileSync(path.resolve('assets/js/bridge.js'), 'utf8');
function lift(start){
  const i = src.indexOf(start);
  if (i < 0) throw new Error('not found: ' + start);
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && !--d) break; }
  return src.slice(i, j + 1) + (start.startsWith('const') ? ';' : '');
}
const code = [lift('const CHAINS = {'), lift('const ROUTES = {'), src.match(/const B58 = '[^']+';/)[0], lift('function b58hex('), lift('function to32('), lift('function isRouteContract('), lift('function msgIdOf(')].join('\n');
const { to32, b58hex, isRouteContract, msgIdOf } = new Function(code + '\nreturn { to32, b58hex, isRouteContract, msgIdOf };')();

ok('an EVM address is padded to 32 bytes',
  to32('ethereum', '0x31Cef7476Fca9cb9393fEb841d86B5BC363ce0ed') === '00000000000000000000000031cef7476fca9cb9393feb841d86b5bc363ce0ed');
ok('the same on BSC', to32('bsc', '0x31Cef7476Fca9cb9393fEb841d86B5BC363ce0ed').length === 64);
ok('spaces around an address are ignored', to32('ethereum', '  0x31Cef7476Fca9cb9393fEb841d86B5BC363ce0ed ') !== null);
ok('a short EVM address is refused', to32('ethereum', '0x31Cef7476Fca9cb9393fEb841d86B5BC363ce0') === null);
ok('a Terra address is refused for Ethereum', to32('ethereum', 'terra1crthyfyvw9v80ru3wsqvaa37fm5qycqfvnups8') === null);
ok('an EVM address is refused for Solana', to32('solana', '0x31Cef7476Fca9cb9393fEb841d86B5BC363ce0ed') === null);
// the system program: 32 zero bytes
ok('base58 of 32 ones is 32 zero bytes', to32('solana', '11111111111111111111111111111111') === '0'.repeat(64));
// the LUNC route's own Solana program id; the bytes are from Python's base58 package
const sol = to32('solana', 'Dd3ajD8WbEyx7z3HqPnDyvUgFqEBzvF1VePjYd1NGnbr');
ok('a Solana address decodes to the same bytes as the base58 library', sol === 'bb8812381e07b070e8d37945ae659b8ad17ff2c5c36f019f351f332d45a3b261', String(sol));
ok('base58 keeps leading zero bytes', b58hex('1112').startsWith('000000'));
ok('a Solana address with a 0 in it is refused', to32('solana', 'Dd3ajD8WbEyx7z3HqPnDyvUgFqEBzvF1VePjYd1NGnb0') === null);

// Dec 11 2026: the LUNC token address on Ethereum was pasted as the recipient
ok('the LUNC token on Ethereum is refused as a recipient', isRouteContract('ethereum', '0xA4bc47a4C5461eB0E59A585a21A1222EF7544Ac6'));
ok('in any letter case', isRouteContract('ethereum', '0xa4bc47a4c5461eb0e59a585a21a1222ef7544ac6'));
ok('the USTC token on BSC is refused', isRouteContract('bsc', '0xfC067fd98FD123fC2cAd72d040AF60a523274339'));
ok('the LUNC program on Solana is refused', isRouteContract('solana', 'Dd3ajD8WbEyx7z3HqPnDyvUgFqEBzvF1VePjYd1NGnbr'));
ok('a wallet address is not a route contract', !isRouteContract('ethereum', '0x31Cef7476Fca9cb9393fEb841d86B5BC363ce0ed'));

// the message id that delivery is asked about, out of the transaction's events
const ID = 'ab'.repeat(32);
ok('the dispatch id is read from the wasm event', msgIdOf({ events: [{ type: 'wasm' }, { type: 'wasm-mailbox_dispatch_id', attributes: [{ key: '_contract_address', value: 'terra1x' }, { key: 'message_id', value: ID }] }] }) === ID);
ok('and from base64 attributes', msgIdOf({ events: [{ type: 'wasm-mailbox_dispatch_id', attributes: [{ key: btoa('message_id'), value: btoa(ID) }] }] }) === ID);
ok('no event, no id', msgIdOf({ events: [{ type: 'transfer', attributes: [] }] }) === null);

// Activity names a bridge transfer from its own message (activity.js bridgeRow)
{
  const act = fs.readFileSync(path.resolve('assets/js/activity.js'), 'utf8');
  const liftA = start => { const i = act.indexOf(start); let d = 0, j = act.indexOf('{', i);
    for (; j < act.length; j++) { if (act[j] === '{') d++; else if (act[j] === '}' && !--d) break; }
    return act.slice(i, j + 1) + (start.startsWith('const') ? ';' : ''); };
  const br = new Function([liftA('const WARPS = {'), liftA('const BRIDGE_TO = {'), act.match(/const B58 = '[^']+';/)[0], liftA('function hexB58('), liftA('function bridgeRow(')].join('\n') + '\nreturn bridgeRow;')();
  // the Dec 11 2026 wallet transfer, as the chain recorded it
  const m = { contract: 'terra1m7jcqxfn4hd7q4sywhw508nxshaf078c4vh83y0ts43y9tlp9dcs50cggy', funds: [{ denom: 'uluna', amount: '3744617303' }],
    msg: { transfer_remote: { dest_domain: 1, recipient: '00000000000000000000000031cef7476fca9cb9393feb841d86b5bc363ce0ed', amount: '100000000' } } };
  const r = br(m, 'transfer_remote');
  ok('a bridge transfer is named for Ethereum', r && r.name === 'Ethereum' && r.chain === 'ethereum');
  ok('the amount that crossed is 100 LUNC, the fee the rest', r.amount === 100000000 && r.fee === 3644617303);
  ok('the recipient reads as the EVM address', r.rcpt === '0x31cef7476fca9cb9393feb841d86b5bc363ce0ed');
  const sol = br(Object.assign({}, m, { msg: { transfer_remote: { dest_domain: 1399811149, recipient: 'bb8812381e07b070e8d37945ae659b8ad17ff2c5c36f019f351f332d45a3b261', amount: '1' } } }), 'transfer_remote');
  ok('a Solana recipient reads back as base58', sol.rcpt === 'Dd3ajD8WbEyx7z3HqPnDyvUgFqEBzvF1VePjYd1NGnbr', sol.rcpt);
  ok('another contract with the same message is not the bridge', br(Object.assign({}, m, { contract: 'terra1other' }), 'transfer_remote') === null);
}

// #103 review (Nans): language and precision, stale balance replies, stale fees
function lift2(start){
  const i = src.indexOf(start);
  if (i < 0) throw new Error('not found: ' + start);
  if (start.startsWith('const ') && !src.slice(i, src.indexOf('\n', i)).includes('{')) return src.slice(i, src.indexOf('\n', i));
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && !--d) break; }
  return src.slice(i, j + 1) + (start.startsWith('const') ? ';' : '');
}
const codeR = [lift2('const DEC ='), lift2('function amountRaw('), lift2('function amountErr('), lift2('const showRaw ='), lift2('function gate('), lift2('function feeView(')].join('\n');
const RB = new Function('parseAmount', 'formatRaw', 'currentLang', codeR + '\nreturn { amountRaw, amountErr, showRaw, gate, feeView };')(parseAmount, formatRaw, currentLang);

// 1. language and precision
ok('French "1,5" is 1.5 LUNC, not 15', RB.amountRaw('1,5', 'fr') === 1500000n, String(RB.amountRaw('1,5', 'fr')));
ok('English "1.5" is 1.5', RB.amountRaw('1.5', 'en') === 1500000n);
ok('"0.001" is read as 1000 micro', RB.amountRaw('0.001', 'en') === 1000n);
ok('and shown back as 0.001, not 0', RB.showRaw(1000n, 'en') === '0.001', RB.showRaw(1000n, 'en'));
ok('one micro-unit round-trips', RB.showRaw(RB.amountRaw('0.000001', 'en'), 'en') === '0.000001');
ok('in French too', RB.showRaw(RB.amountRaw('0,000001', 'fr'), 'fr') === '0,000001', RB.showRaw(RB.amountRaw('0,000001', 'fr'), 'fr'));
ok('a fee is shown with every digit', RB.showRaw(3644617303n, 'en') === '3,644.617303', RB.showRaw(3644617303n, 'en'));
ok('more decimals than the token has is refused, not cut', RB.amountRaw('0.0000001', 'en') === null && /decimals/.test(RB.amountErr('0.0000001', 'en')));
ok('"12,345" in English is a question, not 12.345', RB.amountRaw('12,345', 'en') === null && RB.amountErr('12,345', 'en') !== '');
ok('an empty field is no error', RB.amountErr('', 'en') === '');

// 2. a balance reply for another token is dropped
{
  const G = RB.gate();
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
  ok('on the Ethereum screen the Ethereum fee is live', RB.feeView(F, eth) === 'live');
  ok('switched to Solana, the same fee is not live: it is loading', RB.feeView(F, sol) === 'loading');
  const G = RB.gate();
  const tEth = G.take(eth), tSol = G.take(sol);
  ok('a late Ethereum quote is not applied on the Solana screen', !G.ok(tEth, sol));
  ok('the Solana quote is', G.ok(tSol, sol));
  ok('a failed quote shows unavailable only for its own inputs', RB.feeView({ fee: null, feeKey: sol, feeErr: true }, sol) === 'error' && RB.feeView({ fee: null, feeKey: eth, feeErr: true }, sol) === 'loading');
  ok('a changed amount needs a new quote too', RB.feeView(F, 'LUNC|ethereum|5000000') === 'loading');
}

// the shipped code really uses these: no hand-rolled parser left, requote clears first
ok('bridge.js reads amounts through amount.js', /from '\.\/amount\.js'/.test(src) && !/replace\(\/\[\\s,\]\/g/.test(src));
ok('requote drops the old fee before its debounce', /function requote\(\)\{[\s\S]*?F\.fee = null;[\s\S]*?setTimeout/.test(src));
ok('the balance reply is checked against the current token and wallet', /BAL\.ok\(t, balKey\(\)\)/.test(src));
ok('MAX waits for a current balance', /if \(!balReady\(\)\) return;/.test(src));


console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
