/* The recipient of a bridge transfer, as the warp route reads it.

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

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
