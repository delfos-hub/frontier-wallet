/* Balances right after a transaction (assets/js/tokens.js quickBalances).

   After a DeFi claim the token list waited for a full pass, which queues
   behind the positions being read again and any sweep still running: the
   claimed rewards showed up late, and a reward token the wallet never held
   only with the next daily sweep. The balances alone are now read first and
   laid over the list. The functions are lifted from the shipped tokens.js
   (it touches the page when it loads) and run against a stand-in node.

       node tests/quickbal.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const src = fs.readFileSync(path.resolve('assets/js/tokens.js'), 'utf8');
const defi = fs.readFileSync(path.resolve('assets/js/defi.js'), 'utf8');
const lift = (head, end) => src.slice(src.indexOf(head), src.indexOf(end, src.indexOf(head)));
const A = 'terra1' + 'a'.repeat(38), B = 'terra1' + 'b'.repeat(38);
const LTK = 'terra1ltk', JUR = 'terra1jur', NEW = 'terra1new';

function make(node){
  const drawn = [], remembered = [];
  const env = new Function('node', 'drawn', 'remembered',
    `let LAST_ADDR = null, RUN_GEN = 1, LAST = { found: [], px: {}, hint: '' };
     const amt = (raw, dec) => Number(raw || 0) / Math.pow(10, dec);
     const LCD = 'L';
     const $ = () => ({});
     const keyOfRow = r => r.contract ? 'cw20:' + r.contract : 'native:' + r.denom;
     const getJSON = async url => node.bank(url);
     const smart = async (c, msg) => node.smart(c, msg);
     const mapLimit = (xs, n, f) => Promise.all(xs.map(f));
     const tokenRow = async (c, addr, bal) => ({ sym: c.slice(6).toUpperCase(), v: Number(bal) / 1e6, dec: 6, contract: c });
     const remember = (a, cs) => remembered.push(...cs);
     const priceRows = async () => {};
     function renderTokens(list, found, px, hint){
       if (found && found.__addr && found.__addr !== LAST_ADDR) return;
       if (found && found.__gen && found.__gen !== RUN_GEN) return;
       overlayFresh(found);
       LAST = { found: found, px: px, hint: hint };
       drawn.push(found.map(r => r.sym + '=' + r.v).join(' '));
     }
     ${lift('let FRESH = {', 'async function refreshBalances(')}
     return { renderTokens, quickBalances, set: (a, f) => { LAST_ADDR = a; LAST = { found: f, px: {}, hint: '' }; }, last: () => LAST, addr: a => { LAST_ADDR = a; } };`);
  return Object.assign(env(node, drawn, remembered), { drawn, remembered });
}
const rowsOf = (started) => { const f = [{ sym: 'LUNC', v: 100, dec: 6, denom: 'uluna' }, { sym: 'LTK', v: 1, dec: 6, contract: LTK }, { sym: 'JURIS', v: 5, dec: 6, contract: JUR }];
  f.__addr = A; f.__gen = 1; if (started) f.__started = started; return f; };
const text = T => T.last().found.map(r => r.sym + '=' + r.v).join(' ');

group('a claim: the new numbers at once');
{
  const node = { bank: () => ({ balances: [{ denom: 'uluna', amount: '99000000' }] }),
    smart: c => ({ data: { balance: { [LTK]: '1569210000', [JUR]: '20000000000', [NEW]: '3000000' }[c] } }) };
  const T = make(node);
  const before = rowsOf(Date.now() - 60000);
  T.set(A, before);
  await T.quickBalances(A, ['cw20:' + LTK, 'cw20:' + JUR, 'cw20:' + NEW, 'native:uluna']);
  ok('every row on screen gets its new balance (LTK and JURIS both, not only one)', /LTK=1569\.21/.test(text(T)) && /JURIS=20000\b/.test(text(T)), text(T));
  ok('the native balance too', /LUNC=99\b/.test(text(T)), text(T));
  ok('a reward token the wallet never held gets its row', /NEW=3\b/.test(text(T)), text(T));
  ok('and is remembered, so every later pass reads it', T.remembered.includes(NEW));
  // the full pass that was already running draws its own (older) numbers later
  const old = rowsOf(Date.now() - 30000);
  T.renderTokens(null, old, {}, '');
  ok('a pass that started before the reads keeps the new numbers on screen', /LTK=1569\.21/.test(text(T)) && /NEW=3\b/.test(text(T)), text(T));
  // one that started after them has newer numbers of its own
  const later = rowsOf(Date.now() + 1000); later[1].v = 1600;
  T.renderTokens(null, later, {}, '');
  ok('a pass that started after them is drawn as it read', /LTK=1600\b/.test(text(T)), text(T));
}

group('what is not known is not changed');
{
  const node = { bank: () => { throw new Error('down'); }, smart: c => { if (c === JUR) throw new Error('timeout'); return { data: { balance: '2000000' } }; } };
  const T = make(node);
  T.set(A, rowsOf(1));
  await T.quickBalances(A, []);
  ok('a token whose read failed keeps its number (no answer is not zero)', /JURIS=5\b/.test(text(T)) && /LTK=2\b/.test(text(T)), text(T));
  ok('a failed bank read leaves LUNC as it was', /LUNC=100\b/.test(text(T)));
}

group('another wallet');
{
  let release;
  const node = { bank: () => new Promise(r => { release = () => r({ balances: [{ denom: 'uluna', amount: '1' }] }); }), smart: () => ({ data: { balance: '9000000' } }) };
  const T = make(node);
  T.set(A, rowsOf(1));
  const q = T.quickBalances(A, []);
  T.addr(B);
  release(); await q;
  ok('reads for A that land after a switch to B are not drawn', T.drawn.length === 0);
}

group('where it is used');
ok('a forced refresh reads the balances first, and again a few seconds on', /if \(force\) \{\s*const a = LAST_ADDR;\s*quickBalances\(a, keys\)/.test(src) && /setTimeout\(\(\) => \{ if \(LAST_ADDR === a\) quickBalances\(a, keys\)/.test(src));
ok('every full pass records when it started', /found\.__started = started;/.test(src));
ok('a claim names every token its positions hold or pay out', /refreshBalances\(true, keysOf\(p\)\)/.test(defi) && /refreshBalances\(true, \[\]\.concat\(\.\.\.use\.map\(it => keysOf\(it\.p\)\)\)\)/.test(defi));
report();
