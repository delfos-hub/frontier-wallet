/* A transaction made in the wallet: a card says how it ended, and Activity has
   it at once, under the wallet that signed it, before the node's search lists
   it (assets/js/swap.js, activity.js, tx.js, defi.js, incoming.js).

       node tests/swaptx.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve('assets/js');
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const swap = read('swap.js'), act = read('activity.js'), tx = read('tx.js'), defi = read('defi.js'), inc = read('incoming.js');
const fnOf = (s, head) => { const i = s.indexOf(head); let d = 0; for (let j = s.indexOf('{', i); j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}' && --d === 0) return s.slice(i, j + 1); } };

group('the swap tells the rest of the wallet');
{
  const h = swap.slice(swap.indexOf("$('#cf-go').addEventListener"));
  ok('the signing wallet and the asset given are taken before anything is awaited',
    h.indexOf('const me = addrOf(), from = FROM;') > 0 && h.indexOf('const me = addrOf(), from = FROM;') < h.search(/\bawait [a-zA-Z(]/));
  ok('it signs as that wallet and remembers the bought token for it', /sendSwap\(me, PLAN\.steps/.test(h) && /remember\(me, \[bought\.contract/.test(h) && !/addrOf\(\)/.test(h.slice(h.indexOf('const me = addrOf()') + 30, h.indexOf('export'))));
  ok('after waiting, frontier:tx carries the hash, the confirmed tx and that wallet',
    /new CustomEvent\('frontier:tx', \{ detail: \{ hash: res\.hash, tx: done \|\| undefined, addr: me \} \}\)/.test(h));
  ok('a card for each ending, owned by that wallet', /title: 'Swapped'/.test(h) && /title: 'Still on its way'/.test(h) && /title: 'Swap not done'/.test(h) && (h.match(/wallet: me, kind:/g) || []).length === 3);
}

group('every sender names the wallet that signed');
ok('a send: the job’s own from', /new CustomEvent\('frontier:tx', \{ detail: \{ hash: j\.hash, addr: j\.from \} \}\)/.test(tx));
ok('a DeFi action and Claim all: the signer taken before signing', (defi.match(/const signer = me\(\);/g) || []).length === 2 &&
  (defi.match(/new CustomEvent\('frontier:tx', \{ detail: \{ hash: sent\.hash, addr: signer \} \}\)/g) || []).length === 2);
ok('something received: the address that was polled', /new CustomEvent\('frontier:tx', \{ detail: \{ hash: fresh\[0\]\.t\.txhash, addr: addr \} \}\)/.test(inc));

group('Activity: laid in at once, under its own wallet only');
{
  const block = act.slice(act.indexOf('const OWN = {};'), act.indexOf('\n}\n', act.indexOf('function addOwn(')) + 3);
  const listener = act.slice(act.indexOf("document.addEventListener('frontier:tx', e => {"), act.indexOf('\n});', act.indexOf("document.addEventListener('frontier:tx', e => {")) + 4);
  const E = new Function('TXS', 'render', 'keep', 'document', 'S', 'getJSON', 'LCD', `let ALL = [], LOADED_FOR = 'A', LOADED = '';
    ${block}
    ${fnOf(act, 'function finishRead(me, prev)')}
    ${listener}
    return { addOwn, mergeOwn, finishRead, set: (l, w) => { ALL = l; LOADED_FOR = w; }, all: () => ALL.map(t => t.txhash).join() };`);
  let drawn = 0, kept = null, handler = null;
  const doc = { addEventListener: (n, f) => { if (n === 'frontier:tx') handler = f; }, getElementById: () => null };
  const T = E({}, () => { drawn++; }, () => { kept = 'saved'; }, doc, { ADDR: 'B' }, async () => ({}), 'L');
  const t = (h, ts) => ({ txhash: h, timestamp: ts, height: '1' });

  T.set([t('OLD', '2026-12-09T10:00:00Z')], 'A');
  T.addOwn('A', t('SWAP', '2026-12-09T14:39:47Z'));
  ok('the swap is on A’s list at once, newest first', T.all() === 'SWAP,OLD' && drawn === 1);
  T.set([t('OLD', '2026-12-09T10:00:00Z')], 'A'); T.mergeOwn('A');
  ok('a fresh read without it yet keeps it', T.all() === 'SWAP,OLD');
  T.set([t('SWAP', '2026-12-09T14:39:47Z'), t('OLD', '2026-12-09T10:00:00Z')], 'A'); T.mergeOwn('A');
  ok('once the search has it, it is not doubled', T.all() === 'SWAP,OLD');

  // A signed, B is open when the chain answers
  T.set([t('B1', '2026-12-09T09:00:00Z')], 'B');
  handler({ detail: { hash: 'X'.repeat(64), tx: t('ASWAP', '2026-12-09T15:00:00Z'), addr: 'A' } });
  ok('A’s transaction confirmed while B is open: not on B’s list', T.all() === 'B1');
  handler({ detail: { tx: t('NOADDR', '2026-12-09T15:01:00Z') } });
  ok('an event that names no wallet lays nothing in (B is open)', T.all() === 'B1');
  T.set([t('OLD', '2026-12-09T10:00:00Z')], 'A'); T.mergeOwn('A');
  ok('back on A: A’s transaction is there', T.all().split(',').includes('ASWAP') && !T.all().includes('NOADDR'));

  // the searches do not answer: two kept, one confirmed here
  const prev = [t('K1', '2026-12-08T10:00:00Z'), t('K2', '2026-12-07T10:00:00Z')];
  const F = E({}, () => {}, () => { kept = 'saved'; }, doc, { ADDR: 'C' }, async () => ({}), 'L');
  F.set([], 'C');
  F.addOwn('C', t('NEW', '2026-12-09T15:39:47Z'));
  kept = null;
  F.set([t('NEW', '2026-12-09T15:39:47Z')], 'C');   // what the read gathered: only the local one
  F.finishRead('C', prev);
  ok('the searches down: the kept history and the new one are all shown, once each', F.all() === 'NEW,K1,K2', F.all());
  ok('and saved', kept === 'saved');
}

group('the cards belong to the wallet that signed');
ok('every DeFi card (an action, Claim all; done or not) carries the signer', (defi.match(/notify\(\{ key: 'earn:' \+ sent\.hash, wallet: signer,/g) || []).length === 4);
ok('and the signer is taken before anything is awaited, in both', /let sent;\s*const signer = me\(\);[^\n]*\n\s*try \{ await confirmCode/.test(defi) && /let sent;\s*const signer = me\(\);[^\n]*\n\s*try \{\s*for \(const it of use\) await confirmCode/.test(defi));
{
  // the notification queue keeps a card with a wallet for that wallet only
  const nt = read('notify.js');
  ok('a card with a wallet waits for that wallet (notify.js)', /wallet/.test(nt) && /OPEN_ADDR/.test(nt));
}

group('the swap card states what the receipt shows');
{
  const recv = new Function(fnOf(swap, 'function receivedIn(res, me, t)') + '\nreturn receivedIn;')();
  const ME = 'terra1me', USTC = { sym: 'USTC', denom: 'uusd' }, LTK = { sym: 'LTK', contract: 'terra1ltk' };
  const ev = (type, kv) => ({ type, attributes: Object.entries(kv).map(([key, value]) => ({ key, value })) });
  // quoted 100 USTC, filled 99.5 (inside the slippage tolerance)
  const native = { events: [ev('coin_received', { receiver: ME, amount: '99500000uusd' }), ev('transfer', { recipient: ME, sender: 'pair', amount: '99500000uusd' }),
                            ev('coin_received', { receiver: 'pair', amount: '1000000uluna' })] };
  ok('a coin: 99.5 USTC from the receipt, not the quoted 100', recv(native, ME, USTC) === '99500000');
  const cw = { logs: [{ events: [ev('wasm', { _contract_address: 'terra1ltk', action: 'transfer', from: 'pair', to: ME, amount: '995000' })] }] };
  ok('a CW20: its transfer to this address', recv(cw, ME, LTK) === '995000');
  ok('another address’s receipt: nothing', recv(native, 'terra1other', USTC) === null);
  ok('a receipt without it: no amount (the card names the token only)', recv({ events: [] }, ME, USTC) === null);
  const h = swap.slice(swap.indexOf("$('#cf-go').addEventListener"));
  ok('the card and the result use that amount, never the quote', /const got = done \? receivedIn\(done, me, bought\) : null;/.test(h) &&
    /\(gotTxt \? 'You received ' \+ gotTxt : 'You received ' \+ bought\.sym\)/.test(h) && /'You received ' \+ \(gotTxt \|\| bought\.sym\)/.test(h) && !/fmt\(want\)/.test(h));
}

group('#96 review: one CW20 transfer in both event lists counts once');
{
  const recv = new Function(fnOf(swap, 'function receivedIn(res, me, t)') + '\nreturn receivedIn;')();
  const ME = 'terra1me', TEST = { sym: 'TEST', contract: 'terra1test', dec: 6 };
  const ev = (type, kv) => ({ type, attributes: Object.entries(kv).map(([key, value]) => ({ key, value })) });
  const one = { _contract_address: 'terra1test', action: 'transfer', from: 'pair', to: ME, amount: '99500000' };
  // the node puts msg_index only on the flat list
  const both = { events: [ev('wasm', Object.assign({}, one, { msg_index: '0' }))], logs: [{ msg_index: 0, events: [ev('wasm', one)] }] };
  ok('the same transfer in events and in logs: 99.5, not 199', recv(both, ME, TEST) === '99500000', recv(both, ME, TEST));
  const two = { events: [ev('wasm', Object.assign({}, one, { msg_index: '0' })), ev('wasm', Object.assign({}, one, { msg_index: '1' }))],
                logs: [{ events: [ev('wasm', one)] }, { events: [ev('wasm', one)] }] };
  ok('two real transfers of the same amount: both counted (199)', recv(two, ME, TEST) === '199000000');
  ok('logs only (an older node): read from the logs', recv({ logs: both.logs }, ME, TEST) === '99500000');
  const coin = { events: [ev('coin_received', { receiver: ME, amount: '99500000uusd', msg_index: '0' })], logs: [{ events: [ev('coin_received', { receiver: ME, amount: '99500000uusd' })] }] };
  ok('a coin in both lists: counted once', recv(coin, ME, { sym: 'USTC', denom: 'uusd' }) === '99500000');
  // the confirmation: the card and the result line use this one figure
  const h = swap.slice(swap.indexOf("$('#cf-go').addEventListener"));
  ok('the card and the result both use that figure', /const got = done \? receivedIn\(done, me, bought\) : null;/.test(h) && (h.match(/gotTxt/g) || []).length >= 3);
}

report();
