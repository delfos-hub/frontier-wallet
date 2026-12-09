/* A swap made in the wallet: a card says how it ended, and Activity has it at
   once, before the node's search lists it (assets/js/swap.js, activity.js).

       node tests/swaptx.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve('assets/js');
const swap = fs.readFileSync(path.join(SRC, 'swap.js'), 'utf8');
const act = fs.readFileSync(path.join(SRC, 'activity.js'), 'utf8');

group('the swap tells the rest of the wallet');
ok('after waiting, it sends frontier:tx with the hash, the confirmed tx and the wallet',
  /document\.dispatchEvent\(new CustomEvent\('frontier:tx', \{ detail: \{ hash: res\.hash, tx: done \|\| undefined, addr: me \} \}\)\);/.test(swap));
ok('a card for each ending: swapped, still on its way, not done', /title: 'Swapped'/.test(swap) && /title: 'Still on its way'/.test(swap) && /title: 'Swap not done'/.test(swap));
ok('the cards belong to the wallet that swapped, with a Details button', (swap.match(/wallet: me, kind:/g) || []).length === 3 && /frontier:show-tx/.test(swap));
ok('the event comes before the balances are read again', swap.indexOf("new CustomEvent('frontier:tx'") < swap.indexOf('remember(addrOf(), [bought.contract'));

group('Activity lays in what this wallet just sent');
{
  const block = act.slice(act.indexOf('const OWN = {};'), act.indexOf('\n}\n', act.indexOf('function addOwn(')) + 3);
  const E = new Function('TXS', 'render', `let ALL = [], LOADED_FOR = 'A';
    ${block}
    return { addOwn, mergeOwn, set: (l, w) => { ALL = l; LOADED_FOR = w; }, all: () => ALL.map(t => t.txhash).join() };`);
  let drawn = 0;
  const T = E({}, () => { drawn++; });
  const t = (h, ts) => ({ txhash: h, timestamp: ts, height: '1' });
  T.set([t('OLD', '2026-12-09T10:00:00Z')], 'A');
  T.addOwn('A', t('SWAP', '2026-12-09T14:39:47Z'));
  ok('the swap is on the list at once, newest first, and drawn', T.all() === 'SWAP,OLD' && drawn === 1);
  T.set([t('OLD', '2026-12-09T10:00:00Z')], 'A');            // the list read again, the search does not have it yet
  T.mergeOwn('A');
  ok('a fresh read that does not have it yet keeps it', T.all() === 'SWAP,OLD');
  T.set([t('SWAP', '2026-12-09T14:39:47Z'), t('OLD', '2026-12-09T10:00:00Z')], 'A');   // the search has it now
  T.mergeOwn('A');
  ok('once the search has it, it is not doubled', T.all() === 'SWAP,OLD');
  T.set([t('B1', '2026-12-09T09:00:00Z')], 'B');
  T.mergeOwn('B');
  ok('another wallet’s list does not get it', T.all() === 'B1');
  T.addOwn('A', { txhash: 'X' });
  ok('a transaction without a time is not laid in', T.all() === 'B1');
}
ok('frontier:tx: the given tx, or the one read by its hash, goes in at once',
  /if \(d\.tx && d\.tx\.txhash\) addOwn\(me, d\.tx\);/.test(act) && /getJSON\(LCD \+ '\/cosmos\/tx\/v1beta1\/txs\/' \+ d\.hash, 10000, 3\)\.then\(r => addOwn\(me, r && r\.tx_response\)\)/.test(act));
ok('every read of the list lays them in again', (act.match(/mergeOwn\(me\);/g) || []).length >= 2);

report();
