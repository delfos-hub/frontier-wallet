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
const code = [lift('const CHAINS = {'), src.match(/const B58 = '[^']+';/)[0], lift('function b58hex('), lift('function to32(')].join('\n');
const { to32, b58hex } = new Function(code + '\nreturn { to32, b58hex };')();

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

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
