/* getJSON against a node that answers 500 for two different reasons.

   A balance{} query sent to a contract that is not a CW20 comes back from
   publicnode as HTTP 500 with a parse error in the body. That is the contract
   answering, and must not be retried or counted as a failure; a 500 without
   one is the node struggling and is retried as before.

       node tests/getjson.mjs
*/
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

const store = {};
globalThis.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
globalThis.location = { search: '' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gj-'));
fs.writeFileSync(path.join(dir, 'shell.js'), 'export const $ = () => null;');
fs.writeFileSync(path.join(dir, 'chain.js'), fs.readFileSync(path.resolve('assets/js/chain.js'), 'utf8').replace(/\?v=[0-9a-f]+/g, ''));
const chain = await import(pathToFileURL(path.join(dir, 'chain.js')).href);

let calls = 0, reply = null;
globalThis.fetch = async () => { calls++; return reply(); };
const res = (status, body) => ({ ok: status < 300, status, text: async () => body, json: async () => JSON.parse(body) });

let pass = 0, fail = 0;
const check = (name, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ': ' + extra : '')); } };
async function run(r){ calls = 0; reply = r; try { await chain.getJSON('https://x/y', 2000, 3); return null; } catch (e) { return e; } }

console.log('getJSON and 500s');
let e = await run(() => res(500, '{"code":2,"message":"Error parsing into type cw721_base::msg::QueryMsg: unknown variant `balance`, expected one of `owner_of`"}'));
check('parse error: asked once', calls === 1, 'calls ' + calls);
check('parse error: marked refused', e && e.refused === true);
e = await run(() => res(500, '{"code":13,"message":"internal"}'));
check('plain 500: retried three times', calls === 3, 'calls ' + calls);
check('plain 500: not refused', e && !e.refused);
e = await run(() => res(429, 'slow down'));
check('429: retried, not refused', calls === 3 && e && !e.refused, 'calls ' + calls);
e = await run(() => res(400, 'bad'));
check('400: asked once (final), not refused', calls === 1 && e && !e.refused, 'calls ' + calls);


/* the wallet locked while a request waits: in the retry pause, or in the queue
   (#135 review 4). The real txCandidates over the real getJSON; only fetch is
   a stand-in, so the queue and the retry loop are the shipped ones. */
console.log('locked while a request waits');
const m = fs.readFileSync(path.resolve('assets/js/market.js'), 'utf8'), a = m.indexOf('async function txCandidates(');
const kept = [];
const txCandidates = new Function('cacheGet', 'cacheSet', 'getJSON', 'LCD', 'return ' + m.slice(a, m.indexOf('\n}\n', a) + 2))(() => null, k => kept.push(k), chain.getJSON, 'https://x');
const rest = ms => new Promise(r => setTimeout(r, ms));
let locked = false; const stop = () => locked;
calls = 0; reply = () => res(429, 'slow down');
let run1 = txCandidates('terra1aaa', stop); await rest(120);
const first = calls; locked = true; const got = await run1; await rest(300);
check('429, then locked in the pause: no second request', first === 1 && calls === 1, 'calls ' + calls);
check('nothing is returned or kept', got.length === 0 && !kept.length);
calls = 0; reply = () => res(429, 'slow down'); await txCandidates('terra1aaa'); 
check('without a check it retries as before', calls === 6, 'calls ' + calls);

locked = false; calls = 0; let free; const hold = new Promise(r => { free = r; });
reply = () => hold.then(() => res(200, '{}'));
const busy = []; for (let i = 0; i < 30; i++) busy.push(chain.getJSON('https://x/' + i, 20000, 1));
await rest(1500); const full = calls;
e = null; const waiting = chain.getJSON('https://x/mine', 20000, 3, stop).catch(x => { e = x; });
await rest(50); locked = true; free(); await Promise.all(busy); await waiting;
check('the queue was full', full < 30, 'calls ' + full);
check('queued, then locked: the request never leaves', calls === 30 && e && e.stopped === true, 'calls ' + calls);
reply = () => res(200, '{"ok":1}');
check('and its place in the queue is given back', (await Promise.all(Array.from({ length: 12 }, (_, i) => chain.getJSON('https://x/after' + i, 5000, 1)))).length === 12);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
