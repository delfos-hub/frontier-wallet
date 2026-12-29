/* node tests/usdtclaim-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   #144 review 3: two tabs of one browser on claim-usdt.html, the same Terra lock,
   one storage. Claim A is over (expired, or failed) and tab 1's last answer about
   it is late; tab 2 has sent B meanwhile. B stays kept, and tab 1 follows it. The
   page, its storage and the browser's locks are real; the chains and TronLink are
   made up. */
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { group, ok, report } from './harness.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch {
  try {
    const global = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    ({ chromium } = createRequire(path.join(global, 'noop.js'))('playwright'));
  } catch { console.log('  skip usdtclaim: Playwright is not installed'); process.exit(0); }
}
const { encodeTerms } = await import('../assets/js/tron-tx.js'), { lockIdOf } = await import('../assets/js/tron-htlc.js'), { NETS } = await import('../assets/js/gram-net.js');
const net = NETS.testnet, base = 'http://localhost:3893', root = path.resolve('.'), NOW = 1900000000;
const secret = '11'.repeat(32), hash = createHash('sha256').update(Buffer.from(secret, 'hex')).digest('hex'), A = { tx: 'aa'.repeat(32), until: NOW + 600 };
const terms = { hash, amount: '397999999', fee: '1000000', network_fee: '9000000', timeout: NOW + 7200, taker_ref: 'ab'.repeat(32), recipient: net.tron.fee_to, refund_to: net.tron.relayer, fee_to: net.tron.fee_to, relayer: net.tron.relayer };
const ID = await lockIdOf(terms), data = 'cab565a6' + await encodeTerms(terms), KEY = 'fw:usdt-claim:testnet:' + ID;
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
const until = async f => { for (let i = 0; i < 300 && !(await f()); i++) await new Promise(r => setTimeout(r, 100)); };

for (const how of ['expired', 'failed']) {
  group('A ' + how + ', its last answer late in tab 1');
  const w = { time: NOW, info: null, sent: [] }, context = await browser.newContext({ viewport: { width: 390, height: 800 } }), bad = [];
  const tab = async () => {
    const page = await context.newPage(), t = { page, hold: null };
    page.on('pageerror', e => bad.push(e.message));
    await page.addInitScript(a => { window.signed = 0; window.tronWeb = { ready: true, defaultAddress: { base58: a }, fullNode: { host: 'https://nile.trongrid.io' }, trx: { sign: async tx => { window.signed++; return Object.assign({}, tx, { signature: ['aa'] }); } } }; window.tronLink = { ready: true, tronWeb: window.tronWeb, request: async () => ({ code: 200 }) }; }, terms.refund_to);
    await page.route('**/*', async route => {
      const url = new URL(route.request().url()), p = url.pathname;
      if (url.origin === base) { const f = path.resolve(root, '.' + p); return f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? route.fulfill({ path: f }) : route.abort(); }
      const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify(o) });
      if (p.includes('/smart/')) return json({ data: { hash, secret, status: 'claimed', timeout: NOW + 1000 } });
      if (p.endsWith('/transactions')) return json({ data: [{ txID: 'ef'.repeat(32), ret: [{ contractRet: 'SUCCESS' }], raw_data: { contract: [{ type: 'TriggerSmartContract', parameter: { value: { data } } }] } }], meta: {} });
      if (p.endsWith('/getnowblock')) return json({ block_header: { raw_data: { timestamp: w.time * 1000 } } });
      if (p.endsWith('/getchainparameters')) return json({ chainParameter: [{ key: 'getEnergyFee', value: 100 }] });
      if (p.endsWith('/getaccount')) return json({ balance: 100000000 });
      if (p.endsWith('/gettransactioninfobyid')) return json(w.info && JSON.parse(route.request().postData()).value === w.info.id ? w.info : {});
      if (p.endsWith('/triggersmartcontract')) return json({ result: { result: true }, transaction: { txID: 'x', raw_data: {}, raw_data_hex: '408080808008' + '1202abcd' } });
      if (p.endsWith('/broadcasttransaction')) { const b = JSON.parse(route.request().postData()); w.sent.push(b.txID); return json({ result: true, txid: b.txID }); }
      if (p.endsWith('/triggerconstantcontract')) {
        const b = JSON.parse(route.request().postData());
        if (b.function_selector !== 'state(bytes32)') return json({ result: { result: true }, energy_used: 60000, constant_result: [''], transaction: { ret: [{}] } });
        if (p.startsWith('/walletsolidity/') && t.gate) { const g = t.gate; t.gate = null; t.held = true; await g; }
        return json({ result: { result: true }, constant_result: ['1'.padStart(64, '0')] });
      }
      return route.abort();
    });
    await page.goto(base + '/claim-usdt.html?net=testnet&lock=9');
    t.look = () => page.click('#find'); t.said = () => page.textContent('#status'); t.buttons = () => page.locator('#found button').count(); t.link = () => page.locator('#status a').getAttribute('href');
    return t;
  };
  const one = await tab(), two = await tab(), kept = () => one.page.evaluate(k => JSON.parse(localStorage.getItem(k) || 'null'), KEY);
  await one.page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(A)]);
  await one.look(); await two.look();
  await until(async () => /A claim was sent/.test(await one.said()) && /A claim was sent/.test(await two.said()));
  ok('both tabs follow A, without a button', await one.buttons() === 0 && await two.buttons() === 0 && (await one.link()).endsWith(A.tx));
  let free; one.gate = new Promise(r => { free = r; });
  if (how === 'expired') w.time = NOW + 700; else w.info = { id: A.tx, receipt: { result: 'OUT_OF_ENERGY' }, result: 'FAILED' };
  await until(async () => one.held && await two.buttons() === 1 && /can claim again/.test(await two.said()));
  ok('tab 2 knows that A is over, and offers a claim', await two.buttons() === 1, await two.said());
  await two.page.click('#found button'); await until(() => w.sent.length);
  const B = await kept();
  ok('tab 2 has sent B', w.sent.length === 1 && B && B.tx === w.sent[0]);
  free(); await until(async () => String(await one.link()).endsWith(B.tx));
  ok('the late answer about A: B is still kept, tab 1 follows it and offers nothing', (await kept() || {}).tx === B.tx && (await one.link()).endsWith(B.tx) && await one.buttons() === 0, await one.said());
  await one.look(); await until(async () => /A claim was sent/.test(await one.said()));
  ok('looked up again in tab 1: the same', await one.buttons() === 0 && w.sent.length === 1 && await one.page.evaluate(() => window.signed) === 0, await one.said());
  ok('no page error', !bad.length, bad.join('|'));
  await context.close();
}
await browser.close();
report();
