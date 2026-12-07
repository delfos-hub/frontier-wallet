/* Balances right after a transaction (assets/js/tokens.js, #91).

   After a DeFi claim the token list waited for a full pass, which queues
   behind the positions being read again and any sweep still running. Now
   refreshBalances(true, keys) reads the balances alone first, again 5 s on,
   and lays them over the list. These cases drive refreshBalances itself, with
   the full pass held open and the node's answers released in any order.

   The functions are lifted from the shipped tokens.js (it touches the page
   when it loads); stake.js's delegation limit is lifted the same way.

       node tests/quickbal.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const src = fs.readFileSync(path.resolve('assets/js/tokens.js'), 'utf8');
const defi = fs.readFileSync(path.resolve('assets/js/defi.js'), 'utf8');
const stake = fs.readFileSync(path.resolve('assets/js/stake.js'), 'utf8');
const between = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
const fnOf = (s, head) => { const i = s.indexOf(head); let d = 0; for (let j = s.indexOf('{', i); j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}' && --d === 0) return s.slice(i, j + 1); } };
const A = 'terra1' + 'a'.repeat(38), B = 'terra1' + 'b'.repeat(38);
const LTK = 'terra1ltk', JUR = 'terra1jur', NEW = 'terra1new';
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

// a node whose every answer waits until the test releases it
function node(){
  const q = [];
  const ask = (kind, what) => new Promise((res, rej) => q.push({ kind, what, res, rej }));
  return { q, ask,
    find: (kind, what, i = 0) => q.filter(x => x.kind === kind && (what === undefined || x.what === what))[i],
    // i counts the requests of that kind still waiting for an answer
    bank: (amounts, i, next) => { const x = q.filter(x => x.kind === 'bank' && !x.done)[i]; x.done = true; x.res({ balances: Object.entries(amounts).map(([denom, amount]) => ({ denom, amount })), pagination: { next_key: next || null } }); },
    cw: (c, amount, i) => { const x = q.filter(x => x.kind === 'smart' && x.what === c && !x.done)[i]; x.done = true; x.res({ data: { balance: amount } }); },
    // a token answer as the node gave it, balance or not
    cwRaw: (c, body, i) => { const x = q.filter(x => x.kind === 'smart' && x.what === c && !x.done)[i]; x.done = true; x.res(body); } };
}

function wallet(N){
  const drawn = [], remembered = [], timers = [];
  const runs = [];
  const env = new Function('N', 'drawn', 'remembered', 'timers', 'runs',
    `let LAST_ADDR = null, RUN_GEN = 0, RUNNING = false, RUN_FOR = '', LUNC_RAW = 0;
     let LAST = { found: [], px: {}, hint: '' };
     const LCD = 'L';
     const NATIVE = { uluna: { sym: 'LUNC', dec: 6 }, uusd: { sym: 'USTC', dec: 6 } };
     const KNOWN_IBC = {};
     const knownAsset = () => null, cacheGetStale = () => null, clean = s => s;
     const amt = (raw, dec) => Number(raw || 0) / Math.pow(10, dec);
     const $ = () => ({});
     const keyOfRow = r => r.contract ? 'cw20:' + r.contract : 'native:' + r.denom;
     const getJSON = (url) => N.ask('bank', url);
     const smart = (c) => N.ask('smart', c);
     const mapLimit = (xs, n, f) => Promise.all(xs.map(f));
     const tokenRow = async (c, addr, bal) => ({ sym: c.slice(6).toUpperCase(), v: Number(bal) / 1e6, dec: 6, contract: c });
     const remember = (a, cs) => remembered.push(...cs);
     const priceRows = async () => {};
     const nap = () => new Promise(r => setImmediate(r));
     const setTimeout = (f, ms) => timers.push({ f, ms });
     function renderTokens(list, found, px, hint){
       if (found && found.__addr && found.__addr !== LAST_ADDR) return;
       if (found && found.__gen && found.__gen !== RUN_GEN) return;
       overlayFresh(found);
       LAST = { found: found, px: px, hint: hint };
       drawn.push(found.map(r => r.sym + '=' + r.v).join(' '));
     }
     // the full pass, held open until the test finishes it
     async function loadBalances(addr){
       if (RUNNING && RUN_FOR === addr) return;
       RUNNING = true; RUN_FOR = addr; const gen = ++RUN_GEN; LAST_ADDR = addr;
       // as the loader: its number is taken when it asks the bank
       const started = Date.now(), order = ++ASK;
       const run = { gen, started, order };
       runs.push(run);
       // bank: the complete bank answer it read, as the loader passes it on
       await new Promise(r => { run.finish = (rows, read, bank) => {
         const f = rows.slice(); f.__addr = addr; f.__gen = gen; f.__started = started; f.__order = order; f.__bank = true; f.__read = new Set(read || []);
         if (LAST_ADDR === addr) {
           if (bank) { fullRead(addr, order, true, []); fullLunc(addr, order, Object.entries(bank).map(([denom, amount]) => ({ denom, amount }))); }
           fullRead(addr, order, false, (read || []).map(k => k.slice(5)));
         }
         renderTokens(null, f, {}, ''); RUNNING = false; r(); }; });
     }
     ${between(src, '// Per wallet, the newest accepted read', 'async function refreshBalances(')}
     ${fnOf(src, 'async function refreshBalances(')}
     return { refreshBalances,
       open: (a, rows) => { LAST_ADDR = a; const f = rows.slice(); f.__addr = a; f.__gen = RUN_GEN; f.__started = 1; f.__bank = true; f.__read = new Set(); LAST = { found: f, px: {}, hint: '' }; },
       screen: () => LAST.found.map(r => r.sym + '=' + r.v).join(' '),
       luncRaw: () => LUNC_RAW, switchTo: a => { LAST_ADDR = a; } };`);
  return Object.assign(env(N, drawn, remembered, timers, runs), { drawn, remembered, timers, runs });
}
const rows0 = () => [{ sym: 'LUNC', v: 100, dec: 6, denom: 'uluna' }, { sym: 'LTK', v: 1, dec: 6, contract: LTK }, { sym: 'JURIS', v: 5, dec: 6, contract: JUR }];
const has = (T, re) => re.test(T.screen());

group('a full pass still reading does not hold the quick numbers back');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  const done = T.refreshBalances(true, ['native:uluna']);
  await settle();
  ok('the full pass has started (a newer generation than the list on screen)', T.runs.length === 1);
  N.bank({ uluna: '99000000' }, 0); await settle(); for (const c of [LTK, JUR]) N.cw(c, '0', 0); await settle();
  ok('the first quick read shows 99 LUNC while the full pass is pending', has(T, /LUNC=99\b/), T.screen());
  T.timers.find(t => t.ms === 5000).f(); await settle();
  N.bank({ uluna: '99000000' }, 0); await settle(); for (const c of [LTK, JUR]) N.cw(c, '0', 0); await settle();
  ok('the retry keeps 99', has(T, /LUNC=99\b/));
  T.runs[0].finish([{ sym: 'LUNC', v: 99, dec: 6, denom: 'uluna' }]); await done;
  ok('and the full pass that read after the claim draws its own 99', has(T, /LUNC=99\b/));
}

group('answers out of order: the newest read wins');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, ['cw20:' + LTK]); await settle();
  T.timers.find(t => t.ms === 5000).f(); await settle();
  // the retry answers first (9), then the first request (1)
  N.bank({ uluna: '100000000' }, 1); await settle(); N.cw(LTK, '9000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('the retry shows 9 LTK', has(T, /LTK=9\b/), T.screen());
  N.bank({ uluna: '100000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('the slower first answer (1) does not roll it back', has(T, /LTK=9\b/), T.screen());
  // an older full pass redraws its own list later
  T.runs[0] && T.runs[0].finish([{ sym: 'LUNC', v: 100, dec: 6, denom: 'uluna' }, { sym: 'LTK', v: 1, dec: 6, contract: LTK }]);
  await settle();
}

group('a CW20 reward the wallet never held');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  // a full pass is already running from before the claim (the 45 s poll)
  const poll = T.refreshBalances(false); await settle();
  const old = T.runs[0];
  T.refreshBalances(true, ['cw20:' + NEW]); await settle();
  N.bank({ uluna: '100000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); N.cw(NEW, '3000000', 0); await settle();
  ok('the new token gets its row: 3 NEW', has(T, /NEW=3\b/), T.screen());
  ok('and is remembered for every pass', T.remembered.includes(NEW));
  T.timers.find(t => t.ms === 5000).f(); await settle();
  N.bank({ uluna: '100000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); N.cw(NEW, '3000000', 0); await settle();
  ok('the retry keeps the row and its amount', has(T, /NEW=3\b/), T.screen());
  // the pass that started before the claim finishes with its older list
  old.finish(rows0(), ['cw20:' + LTK, 'cw20:' + JUR]); await poll; await settle();
  ok('an older pass redrawing its list does not remove the row', has(T, /NEW=3\b/), T.screen());
  // a later pass that read NEW and found nothing: the chain has the last word
  const p2 = T.refreshBalances(false); await settle();
  const r2 = T.runs[T.runs.length - 1];
  if (r2 !== old) { r2.finish(rows0(), ['cw20:' + LTK, 'cw20:' + JUR, 'cw20:' + NEW]); await p2; }
  ok('a pass that started after it and read that token decides', r2 !== old && !has(T, /NEW=/), T.screen());
}

group('a first native reward');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, ['native:uusd', 'native:uluna']); await settle();
  N.bank({ uluna: '100000000', uusd: '7000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('7 USTC gets its row from the bank answer, named as the loader names it', has(T, /USTC=7\b/), T.screen());
  T.timers.find(t => t.ms === 5000).f(); await settle();
  N.bank({ uluna: '100000000', uusd: '7000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('still there after the retry', has(T, /USTC=7\b/) && (T.screen().match(/USTC=/g) || []).length === 1, T.screen());
}

group('staking spends the LUNC on screen');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, []); await settle();
  N.bank({ uluna: '150000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  const limits = new Function('luncRaw', 'RESERVE', 'DATA', 'delegatedTo', fnOf(stake, 'function limits(f)') + '\nreturn limits;')(
    T.luncRaw, 20000000n, {}, () => 0n);
  ok('Home shows 150 LUNC and staking reads the same 150', has(T, /LUNC=150\b/) && T.luncRaw() === 150000000, T.luncRaw());
  ok('the delegation maximum is 150 - 20 kept for fees = 130 LUNC', limits({ kind: 'delegate' }).max === 130000000n, String(limits({ kind: 'delegate' }).max));
  T.timers.find(t => t.ms === 5000).f(); await settle();
  N.bank({}, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('a confirmed zero is a zero for staking too', T.luncRaw() === 0 && has(T, /LUNC=0\b/), T.luncRaw() + ' ' + T.screen());
  ok('the delegation maximum is then 0', limits({ kind: 'delegate' }).max === 0n);
  ok('the full loader sets LUNC_RAW for a confirmed zero as well, unless a newer quick read set it',
    src.includes("LUNC_RAW = lu && /^\\d+$/.test(String(lu.amount)) ? Number(lu.amount) : 0;") && /fullLunc\(addr, order, bank\.balances\)/.test(src));
}

group('what is not known is not changed, and another wallet');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, []); await settle();
  N.q.find(x => x.kind === 'bank').rej(new Error('down')); await settle(); N.cw(LTK, '2000000', 0); N.q.find(x => x.kind === 'smart' && x.what === JUR && !x.done).rej(new Error('timeout')); await settle();
  ok('a failed token read keeps its number, a failed bank read keeps LUNC', has(T, /LUNC=100\b/) && has(T, /JURIS=5\b/) && has(T, /LTK=2\b/), T.screen());
  const N2 = node(), U = wallet(N2);
  U.open(A, rows0());
  U.refreshBalances(true, []); await settle();
  U.switchTo(B);
  const n = U.drawn.length;
  N2.bank({ uluna: '1' }, 0); await settle(); N2.cw(LTK, '9', 0); N2.cw(JUR, '9', 0); await settle();
  ok('reads for A that land after a switch to B are not drawn', U.drawn.length === n && U.luncRaw() === 0);
}

group('#91 review: a late quick answer cannot move staking away from Home');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  const lim = () => new Function('luncRaw', 'RESERVE', 'DATA', 'delegatedTo', fnOf(stake, 'function limits(f)') + '\nreturn limits;')(
    T.luncRaw, 20000000n, {}, () => 0n)({ kind: 'delegate' }).max;
  const done = T.refreshBalances(true, []); await settle();
  // the full pass asked after the quick read and answers first: 150
  T.runs[0].finish([{ sym: 'LUNC', v: 150, dec: 6, denom: 'uluna' }, { sym: 'LTK', v: 1, dec: 6, contract: LTK }, { sym: 'JURIS', v: 5, dec: 6, contract: JUR }], [], { uluna: '150000000' });
  await done; await settle();
  ok('the newer full read: Home 150, staking offers 130', has(T, /LUNC=150\b/) && lim() === 130000000n, T.screen() + ' ' + lim());
  // then the older quick answer: 100
  N.bank({ uluna: '100000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('the older quick answer changes neither: Home 150', has(T, /LUNC=150\b/), T.screen());
  ok('and staking still offers 130 (fee check reads the same LUNC_RAW)', lim() === 130000000n && T.luncRaw() === 150000000, String(lim()));
}

group('#91 review: a spent reward does not come back from an older answer');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, ['native:uusd', 'cw20:' + NEW]); await settle();
  T.timers.find(t => t.ms === 5000).f(); await settle();
  // the newer read (the retry) confirms zero for both, with no row on screen
  N.bank({ uluna: '100000000' }, 1); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); N.cw(NEW, '0', 0); await settle();
  ok('no row for either after the confirmed zero', !has(T, /USTC=|NEW=/), T.screen());
  // the older read then answers 7 USTC and 3 NEW
  N.bank({ uluna: '100000000', uusd: '7000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); N.cw(NEW, '3000000', 0); await settle();
  ok('the older positive answer recreates neither the native nor the CW20 balance', !has(T, /USTC=|NEW=/), T.screen());
  ok('the token is not remembered from the older answer', !T.remembered.includes(NEW));
}
{
  // the same with a newer full pass that read the token and found nothing
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  const done = T.refreshBalances(true, ['cw20:' + NEW]); await settle();
  T.runs[0].finish(rows0(), ['cw20:' + LTK, 'cw20:' + JUR, 'cw20:' + NEW], { uluna: '100000000' }); await done; await settle();
  N.bank({ uluna: '100000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); N.cw(NEW, '3000000', 0); await settle();
  ok('a newer full pass that read the token wins over an older quick 3', !has(T, /NEW=/), T.screen());
}

group('#91 review: an incomplete answer is not a zero');
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, []); await settle();
  N.bank({ uusd: '1' }, 0, 'k1'); await settle();
  const next = N.q.find(x => x.kind === 'bank' && !x.done);
  ok('a first bank page without LUNC but with next_key: the next page is asked', !!next && /pagination\.key=k1/.test(next.what), next && next.what);
  ok('and nothing is drawn as zero before it is read', has(T, /LUNC=100\b/) && T.luncRaw() === 0 && T.drawn.length === 0, T.screen());
  N.bank({ uluna: '120000000' }, 0); await settle(); N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('LUNC from the second page: Home 120 and staking reads 120', has(T, /LUNC=120\b/) && T.luncRaw() === 120000000, T.screen());
}
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, []); await settle();
  N.bank({ uusd: '1' }, 0, 'k1'); await settle();
  N.q.find(x => x.kind === 'bank' && !x.done).rej(new Error('down')); await settle();
  N.cw(LTK, '1000000', 0); N.cw(JUR, '5000000', 0); await settle();
  ok('a later page that fails keeps the known LUNC', has(T, /LUNC=100\b/) && T.luncRaw() === 0, T.screen());
}
{
  const N = node(), T = wallet(N);
  T.open(A, rows0());
  T.refreshBalances(true, []); await settle();
  N.bank({ uluna: '100000000' }, 0); await settle();
  N.cwRaw(LTK, { data: {} }, 0); N.cwRaw(JUR, { data: { balance: 'lots' } }, 0); await settle();
  ok('a CW20 answer without data.balance, or with an invalid one, keeps the last known amount', has(T, /LTK=1\b/) && has(T, /JURIS=5\b/), T.screen());
  T.timers.find(t => t.ms === 5000).f(); await settle();
  N.bank({ uluna: '100000000' }, 0); await settle(); N.cw(LTK, '0', 0); N.cw(JUR, '0', 0); await settle();
  ok('a confirmed zero still updates the wallet', has(T, /LTK=0\b/) && has(T, /JURIS=0\b/), T.screen());
}

group('#91 review: the full pass keeps a token whose answer has no balance');
{
  const mk = (answer, onScreen) => new Function('LAST_ADDR', 'LAST', 'answer',
    `const cacheGet = () => ({ sym: 'LTK', dec: 6, note: '' }), cacheSet = () => {}, knownAsset = () => null, KNOWN_CW20 = {}, DEC = {};
     const clean = s => s, amt = (raw, dec) => Number(raw || 0) / Math.pow(10, dec);
     const smart = async () => answer;
     ${src.slice(src.indexOf('const cwAmount = r =>'), src.indexOf('\n', src.indexOf('const cwAmount = r =>')))}
     ${fnOf(src, 'async function tokenRow(')}
     return tokenRow;`)(A, { found: onScreen ? [{ sym: 'LTK', v: 1, dec: 6, contract: LTK }] : [] }, answer);
  const r1 = await mk({ data: {} }, true)(LTK, A, undefined, true);
  ok('no data.balance: the row keeps 1 and is marked unread', r1 && r1.v === 1 && r1.unread === true, JSON.stringify(r1));
  const r2 = await mk({ data: { balance: '-5' } }, true)(LTK, A, undefined, true);
  ok('an invalid balance: the same', r2 && r2.v === 1 && r2.unread === true, JSON.stringify(r2));
  const r3 = await mk({ data: {} }, false)(LTK, A, undefined, true);
  ok('with nothing known, no row rather than a zero', r3 === null);
  const r4 = await mk({ data: { balance: '0' } }, true)(LTK, A, undefined, true);
  ok('a confirmed zero is a zero', r4 && r4.v === 0 && !r4.unread, JSON.stringify(r4));
  ok('an unread row is not counted as read by the pass',
    /const readOk = \(r, i\) => r && !r\.unread;/.test(src) && /fullRead\(addr, order, false, firstRound\.filter\(\(c, i\) => readOk\(seeded\[i\], i\)\)\)/.test(src));
}

group('where it is used');
ok('a claim names every token its positions hold or pay out', /refreshBalances\(true, keysOf\(p\)\)/.test(defi) && /refreshBalances\(true, \[\]\.concat\(\.\.\.use\.map\(it => keysOf\(it\.p\)\)\)\)/.test(defi));
ok('every full pass records when it started and what it read', /found\.__started = started;/.test(src) && /found\.__read\.add\('cw20:' \+ firstRound\[i\]\)/.test(src));
report();
