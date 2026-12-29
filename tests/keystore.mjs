/* Where the encrypted key is kept, the address check on Send, and auto-lock.

   storage.js is loaded with a fake Telegram object: each test sets which
   stores the client has (SecureStorage, DeviceStorage, CloudStorage), their
   contents, and whether they refuse. The rule under test: the key is never
   written to Telegram's CloudStorage, and a copy an older version left there
   is moved to this device and then removed. bech32Ok and the auto-lock wiring
   are read from the shipped tx.js and boot.js. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const KEY = 'frontier_wallet_v1';

function fakeStore(name, opts = {}){
  const data = Object.assign({}, opts.data || {});
  const log = [];
  const cb = (f) => (...a) => { const done = a.pop(); setTimeout(() => {
    if (opts.refuse) return done(new Error('UNSUPPORTED'));
    try { done(null, f(...a)); } catch (e) { done(e); } }, 0); };
  return { data, log,
    getItem: cb(k => { log.push('get'); return data[k] ?? null; }),
    setItem: cb((k, v) => { log.push('set'); data[k] = v; return true; }),
    removeItem: cb(k => { log.push('remove'); delete data[k]; return true; }) };
}
async function loadStore({ version = '9.1', secure, device, cloud, local = {}, localBroken = false, host = true }){
  // a Telegram client gives the page a bridge; a plain tab has none
  if (host) globalThis.TelegramWebviewProxy = { postEvent(){} }; else delete globalThis.TelegramWebviewProxy;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-'));
  const tg = { initData: 'auth_date=1&hash=' + '0'.repeat(64), isVersionAtLeast: v => parseFloat(version) >= parseFloat(v) };
  if (secure) tg.SecureStorage = secure;
  if (device) tg.DeviceStorage = device;
  if (cloud) tg.CloudStorage = cloud;
  globalThis.__TG = tg;
  const ls = Object.assign({}, local);
  globalThis.localStorage = { getItem: k => (localBroken ? null : (ls[k] ?? null)),
    setItem: (k, v) => { if (localBroken) throw new Error('quota'); ls[k] = v; }, removeItem: k => { delete ls[k]; } };
  fs.writeFileSync(path.join(dir, 'shell.js'), "export const $=()=>null; export const report=()=>{}; export const tg=globalThis.__TG;");
  fs.writeFileSync(path.join(dir, 'state.js'), 'export const S={};');
  fs.writeFileSync(path.join(dir, 'storage.js'), fs.readFileSync(path.join(SRC, 'storage.js'), 'utf8').replace(/\?v=[0-9a-f]+/g, ''));
  const m = await import(pathToFileURL(path.join(dir, 'storage.js')).href);
  return { Store: m.Store, ls };
}

group('Telegram storage only in a Telegram client');
{
  const secure = fakeStore('secure');
  const { Store, ls } = await loadStore({ version: '8.0', secure, host: false });
  await Store.save('BLOB');
  ok('signed-looking initData in a plain tab (from the address) does not pick SecureStorage',
    Store.kind === 'local' && ls[KEY] === 'BLOB' && !secure.log.includes('set'), Store.kind);
}
{
  const mute = { getItem(){}, setItem(){}, removeItem(){} };     // never calls back
  const { Store } = await loadStore({ version: '8.0', secure: mute });
  const t0 = Date.now();
  let err = null;
  try { await Store.load(); } catch (e) { err = e; }
  ok('a store that never answers ends in an error after a while, not an empty wallet',
    err && /did not answer/.test(err.message) && Date.now() - t0 >= 9000, err && err.message);
  ok('and nothing lower was tried in its place', Store.kind === 'secure');
}

group('the encrypted key stays on the device');
{
  const secure = fakeStore('secure'), cloud = fakeStore('cloud');
  const { Store } = await loadStore({ version: '8.0', secure, cloud });
  await Store.save('BLOB');
  ok('a client with SecureStorage keeps it in the Keychain/Keystore', Store.kind === 'secure' && secure.data[KEY] === 'BLOB');
  ok('and never writes Telegram\u2019s cloud', !cloud.log.includes('set'));
}
{
  const cloud = fakeStore('cloud');
  const { Store, ls } = await loadStore({ version: '7.2', cloud });
  await Store.save('BLOB');
  ok('a client with only CloudStorage (6.9-8.0) keeps it in the page\u2019s storage, not the cloud',
    Store.kind === 'local' && ls[KEY] === 'BLOB' && !cloud.log.includes('set'));
}
{
  // Telegram Desktop: SecureStorage present but refusing
  const secure = fakeStore('secure', { refuse: true }), device = fakeStore('device'), cloud = fakeStore('cloud');
  const { Store } = await loadStore({ version: '9.1', secure, device, cloud });
  await Store.save('BLOB');
  ok('a refusing SecureStorage steps down to DeviceStorage, not to the cloud',
    Store.kind === 'device' && device.data[KEY] === 'BLOB' && !cloud.log.includes('set'));
}

group('a copy left in the cloud by an older version');
{
  const cloud = fakeStore('cloud', { data: { [KEY]: 'OLD' } });
  const { Store, ls } = await loadStore({ version: '7.2', cloud });
  const v = await Store.load();
  ok('is read, so the wallet still opens', v === 'OLD');
  ok('is moved to this device', ls[KEY] === 'OLD');
  ok('and removed from the cloud', !(KEY in cloud.data));
}
{
  const cloud = fakeStore('cloud', { data: { [KEY]: 'OLD' } });
  const { Store } = await loadStore({ version: '7.2', cloud, localBroken: true });
  const v = await Store.load();
  ok('if this device cannot keep it, the cloud copy is not deleted (nothing is lost)', v === 'OLD' && cloud.data[KEY] === 'OLD');
}
{
  const secure = fakeStore('secure', { data: { [KEY]: 'X' } }), cloud = fakeStore('cloud', { data: { [KEY]: 'Y' } });
  const { Store } = await loadStore({ version: '8.0', secure, cloud });
  await Store.clear();
  ok('deleting the wallet clears the cloud copy too', !(KEY in cloud.data) && !(KEY in secure.data));
}

group('two different books: wallets are merged, never dropped (review of #34)');
{
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Phone', addr: 'terra1aaa', blob: 'BA' }] });
  const B = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Desktop', addr: 'terra1bbb', blob: 'BB' }] });
  const secure = fakeStore('secure', { data: { [KEY]: A } }), cloud = fakeStore('cloud', { data: { [KEY]: B } });
  const { Store } = await loadStore({ version: '8.0', secure, cloud });
  const v = JSON.parse(await Store.load());
  const addrs = v.list.map(w => w.addr).sort().join(',');
  ok('the wallet only in the cloud is added to the device’s book', addrs === 'terra1aaa,terra1bbb', addrs);
  ok('the device’s active wallet stays active, ids stay unique', v.active === 'w1' && new Set(v.list.map(w => w.id)).size === 2);
  ok('the merged book is kept on the device', JSON.parse(secure.data[KEY]).list.length === 2);
  ok('and only then the cloud copy goes', !(KEY in cloud.data));
}
{
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Phone', addr: 'terra1aaa', blob: 'BA' }] });
  const B = JSON.stringify({ v: 2, active: 'w9', list: [{ id: 'w9', name: 'Same', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure', { data: { [KEY]: A } }), cloud = fakeStore('cloud', { data: { [KEY]: B } });
  const { Store } = await loadStore({ version: '8.0', secure, cloud });
  ok('a cloud book with nothing new: the device book is unchanged, the cloud copy goes',
    (await Store.load()) === A && !(KEY in cloud.data));
}
{
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Phone', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure', { data: { [KEY]: A } }), cloud = fakeStore('cloud', { data: { [KEY]: 'not json' } });
  const { Store } = await loadStore({ version: '8.0', secure, cloud });
  ok('a cloud copy that cannot be read is left alone', (await Store.load()) === A && cloud.data[KEY] === 'not json');
}
{
  // an old single-wallet record { addr, blob } in the cloud next to a book on the device
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Phone', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure', { data: { [KEY]: A } }), cloud = fakeStore('cloud', { data: { [KEY]: JSON.stringify({ addr: 'terra1old', blob: 'BO' }) } });
  const { Store } = await loadStore({ version: '8.0', secure, cloud });
  const v = JSON.parse(await Store.load());
  ok('an older single-wallet record is merged too', v.list.some(w => w.addr === 'terra1old' && w.blob === 'BO'));
}

group('every copy on the device is found, and clear removes them all (audit F06)');
{
  // a key kept in DeviceStorage before SecureStorage started to work
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Main', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure'), device = fakeStore('device', { data: { [KEY]: A } });
  const { Store } = await loadStore({ version: '9.1', secure, device });
  ok('a wallet in DeviceStorage is found when SecureStorage is empty', (await Store.load()) === A);
  ok('it is moved into SecureStorage', secure.data[KEY] === A);
  ok('and the DeviceStorage copy goes only after that', !(KEY in device.data) && secure.log.indexOf('set') >= 0);
}
{
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Main', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure', { refuse: true }), device = fakeStore('device', { data: { [KEY]: A } });
  const { Store } = await loadStore({ version: '9.1', secure, device });
  ok('when SecureStorage refuses, the DeviceStorage copy is read and kept', (await Store.load()) === A && device.data[KEY] === A);
}
{
  // the page's own storage holding a copy while SecureStorage works
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Main', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure');
  const { Store, ls } = await loadStore({ version: '8.0', secure, local: { [KEY]: A } });
  ok('a copy in the page storage is moved into SecureStorage', (await Store.load()) === A && secure.data[KEY] === A && !(KEY in ls));
  ok('clear leaves nothing anywhere', (await Store.clear()) === true && !(KEY in secure.data) && !(KEY in ls));
  ok('and nothing comes back on the next read', (await Store.load()) === null);
}
{
  const A = JSON.stringify({ v: 2, active: 'w1', list: [{ id: 'w1', name: 'Main', addr: 'terra1aaa', blob: 'BA' }] });
  const secure = fakeStore('secure', { data: { [KEY]: A } }), device = fakeStore('device', { data: { [KEY]: A } }), cloud = fakeStore('cloud', { data: { [KEY]: A } });
  const { Store, ls } = await loadStore({ version: '9.1', secure, device, cloud, local: { [KEY]: A } });
  await Store.clear();
  ok('clear empties every store the client has', !(KEY in secure.data) && !(KEY in device.data) && !(KEY in cloud.data) && !(KEY in ls));
}
{
  const { Store } = await loadStore({ version: '7.0', localBroken: true });
  const kept = await Store.save('BLOB');
  ok('a save that lands nowhere says so', kept === false && Store.kind === 'memory');
}

group('the fee signed is the fee reviewed (audit F04)');
{
  const tx = fs.readFileSync(path.join(SRC, 'tx.js'), 'utf8');
  const a = tx.indexOf('const FEE_SLACK'), b = tx.indexOf('\n}\n', tx.indexOf('function checkFee')) + 3;
  const checkFee = new Function('fmt', tx.slice(a, b) + '\nreturn checkFee;')(n => String(n));
  let threw = null;
  try { checkFee(368225000, 3682250); } catch (e) { threw = e.message; }
  ok('a fee 100x the reviewed one is refused before signing', threw && /review it again/.test(threw), threw);
  let fine = true;
  try { checkFee(3682250 * 1.2, 3682250); checkFee(3000000, 3682250); } catch (e) { fine = false; }
  ok('a small rise between two simulations passes', fine);
  let missingFee = null;
  try { checkFee(3682250); } catch (e) { missingFee = e.message; }
  ok('a send with no reviewed fee is refused, not waved through', missingFee && /review it again/.test(missingFee), missingFee);
  let optOut = true;
  try { checkFee(368225000, 'no fee review'); } catch (e) { optOut = false; }
  const gramCalls = fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8').match(/await sendSwap\([^;]*;/g) || [];
  ok('an opt-out works only by saying so, and the GRAM swap no longer uses it', optOut &&
    gramCalls.length === 3 && gramCalls.every(c => /, fee(, rec|, undefined, lastCheck)?\);$/.test(c)));
  ok('every signing function checks it before it signs',
    ['sendNative', 'sendSwap', 'sendStake', 'sendVote'].every(n => /checkFee\(/.test(tx.slice(tx.indexOf('async function ' + n + '('), tx.indexOf('sign(', tx.indexOf('async function ' + n + '('))))));
  const callers = { 'tx.js': 2, 'swap.js': 1, 'p2p.js': 1, 'defi.js': 1, 'stake.js': 1, 'gov.js': 1 };
  const missing = [];
  for (const f in callers) {
    const src = fs.readFileSync(path.join(SRC, f), 'utf8');
    (src.match(/await send(Native|Swap|Stake|Vote)\([^;]*;/g) || []).forEach(c => {
      // the fee last, or just before an onSigned callback (audit C008)
      if (!/(maxFee|gasFee|\.fee)(\)|, \w+ => )/.test(c)) missing.push(f + ': ' + c.slice(0, 60));
    });
  }
  ok('every reviewed send passes the reviewed fee', missing.length === 0, missing.join(' | '));
  ok('a node answer with no gas figure is refused', /Number\.isSafeInteger\(used\) \|\| used <= 0\) throw/.test(tx));
}

group('Send checks the address checksum');
const tx = fs.readFileSync(path.join(SRC, 'tx.js'), 'utf8');
const a = tx.indexOf('const B32 ='), b = tx.indexOf('\n}\n', tx.indexOf('function bech32Ok')) + 3;
const bech32Ok = new Function(tx.slice(a, b) + '\nreturn bech32Ok;')();
ok('a wallet address passes', bech32Ok('terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l', 'terra'));
ok('a contract address (32 bytes) passes', bech32Ok('terra1k65g4hy99sy6h7f2khrt5rz97ydlemtn4459gj9qhrt79tp83hcsdsq5uj', 'terra'));
ok('one changed character fails', !bech32Ok('terra1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2m', 'terra'));
ok('two swapped characters fail', !bech32Ok('terra1hjtmkmakjvvtwur05klc7fd72e5n39m4x75c2l', 'terra'));
ok('another chain\u2019s prefix fails', !bech32Ok('cosmos1jhtmkmakjvvtwur05klc7fd72e5n39m4x75c2l', 'terra'));
ok('upper case fails (Send takes lower case)', !bech32Ok('TERRA1JHTMKMAKJVVTWUR05KLC7FD72E5N39M4X75C2L', 'terra'));
ok('Send uses it before signing', /if \(!bech32Ok\(to, 'terra'\)\)/.test(tx));

group('auto-lock');
const boot = fs.readFileSync(path.join(SRC, 'boot.js'), 'utf8');
ok('the lock button and the timers share one lock', /\$\('#btn-lock'\)\.addEventListener\('click', lockWallet\)/.test(boot) && (boot.match(/lockWallet\(\)/g) || []).length >= 2);
ok('locks after 10 min idle and after 5 min in the background', /IDLE_MS = 10 \* 60 \* 1000/.test(boot) && /HIDDEN_MS = 5 \* 60 \* 1000/.test(boot));
ok('armed only once a saved wallet is open', /frontier:wallet', \(\) => \{ S\.ARMED = true/.test(boot)
  && /S\.ARMED && S\.MNEMONIC && !document\.hidden/.test(boot) && /S\.ARMED && S\.MNEMONIC && hiddenAt/.test(boot));
const onb = fs.readFileSync(path.join(SRC, 'onboarding.js'), 'utf8');
ok('not while a new phrase is written down or imported', /S\.ARMED = false;[^\n]*\n\s*S\.MNEMONIC = bip39\.generateMnemonic/.test(onb) && /S\.ARMED = false;[^\n]*\n\s*S\.MNEMONIC = \$\('#imp'\)/.test(boot));
const p2p = fs.readFileSync(path.join(SRC, 'p2p.js'), 'utf8');
ok('a widget request is not activity (audit F05)', !/frontier:activity/.test(p2p) && !/frontier:activity/.test(boot));
{
  // the real timer, two hours with focus resting in the widget's frame and no touch
  const a = boot.indexOf('const IDLE_MS ='), b = boot.indexOf("$('#btn-reset')", a);
  let now = 0, tick = null, locks = 0;
  const S = { ARMED: true, MNEMONIC: 'x' };
  const document = { hidden: false, activeElement: { tagName: 'IFRAME' }, addEventListener(){} };
  new Function('Date', 'S', 'document', 'lockWallet', 'setInterval', boot.slice(a, b))(
    { now: () => now }, S, document, () => { locks += 1; S.MNEMONIC = null; }, fn => { tick = fn; });
  for (now = 30000; now <= 2 * 3600 * 1000 && !locks; now += 30000) tick();
  ok('focus resting in the widget frame does not keep the wallet open', locks === 1 && now <= 11 * 60 * 1000, 'locked at ' + now / 60000 + ' min');
}
ok('the GRAM and P2P PIN sheets close on lock', /frontier:locked', function \(\) \{ if \(PENDING && !PENDING\.busy\)/.test(p2p)
  && /frontier:locked', function\(\)\{\n  if \(SHEET\(\)\.hidden/.test(fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8')));

report();
