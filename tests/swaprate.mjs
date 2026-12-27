/* The market price of the swap screens when the price feed refuses (trial of
   27 December): the shipped swaprate.js, only the feed is a stand-in.

       node tests/swaprate.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-rate-'));
fs.copyFileSync('assets/js/swaprate.js', path.join(dir, 'swaprate.js'));
fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
fs.writeFileSync(path.join(dir, 'chain.js'), 'export const getJSON = async () => { globalThis.N++; if (globalThis.DOWN) throw new Error("HTTP 429"); return globalThis.FEED; };');
const store = {}; let skew = 0; const clock = Date.now; Date.now = () => clock() + skew;
globalThis.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } };
globalThis.N = 0; globalThis.DOWN = false; globalThis.FEED = { 'terra-luna': { usd: 0.00004 }, 'the-open-network': { usd: 0.8 } };
let nth = 0; const start = async () => (await import(pathToFileURL(path.join(dir, 'swaprate.js')).href + '?' + ++nth)).swapRates;

group('the market price of the swap screens');
let rates = await start();
const [a, b] = await Promise.all([rates(), rates()]);
ok('both screens, one request', N === 1 && a.lunc === 0.00004 && b.gram === 0.8, N);
await rates(); ok('switching between them asks for nothing', N === 1);
skew += 60e3; FEED['terra-luna'].usd = 0.00005;
ok('a minute later it is read again', (await rates()).lunc === 0.00005 && N === 2);
const at = (await rates()).at;
DOWN = true; skew += 60e3;
let r = await rates();
ok('the feed refuses: the last price, with its own time', r && r.lunc === 0.00005 && r.at === at);
rates = await start(); r = await rates();
ok('also after a reload', r && r.at === at);
skew += 15 * 60e3;
ok('after a quarter of an hour it is not shown any more', await rates() === null);
DOWN = false; FEED = {};
ok('an empty answer is no price', await rates() === null);
store['fw:swaprate'] = '{broken'; rates = await start();
ok('nor is a broken record', await rates() === null);
FEED = { 'terra-luna': { usd: 0.00004 } }; r = await rates();
ok('GRAM missing from the answer: LUNC alone', r.lunc === 0.00004 && r.gram === null);
report();
