/* What is signed is what is shown (swap and send).

   - A pool is used only for the two tokens it actually holds, read from the
     pool itself, not from the market feed; before signing, from two nodes.
   - A token's decimals come from its own contract before the feed, and 0 is
     a real answer (a token with no fractions is not sent x1e6).
   - A swap plan belongs to the quote it was built from; a send review to the
     form it was asked for, and it names the recipient.
   - TerraSwap's price guard is taken on the return before its commission, so
     the floor it enforces is the floor shown.
   Run: node tests/signing.mjs */
import fs from 'fs';
import path from 'path';
import { loadMarket, ok, group, report } from './harness.mjs';
import { A, META, POOLS, makeChain } from './fixture.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const swap = read('swap.js'), tx = read('tx.js');
function lift(src, header){
  const i = src.indexOf(header);
  if (i < 0) throw new Error('not found: ' + header);
  let d = 0;
  for (let k = src.indexOf('{', i); k < src.length; k++) {
    if (src[k] === '{') d += 1;
    else if (src[k] === '}') { d -= 1; if (!d) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced: ' + header);
}
const liftLine = (src, header) => { const i = src.indexOf(header); return src.slice(i, src.indexOf(';\n', i) + 1); };

// a pool made with a known pair code, holding LUNC and a junk token, that a
// wrong feed row calls LUNC/USTC
const JUNK = 'cw20:terra1junk';
META[JUNK] = { sym: 'JUNK', dec: 6 };
POOLS.P_EVIL = { a: JUNK, ra: '1000000000000000', b: A.LUNC, rb: '1000000000000', dex: 'ts' };
const chain = makeChain();
const realGet = chain.getJSON;
chain.getJSON = async (url, ...r) => {
  const d = await realGet(url, ...r);
  if (String(url).indexOf('orbitwire') >= 0) {
    d.pairs.push({ pool: 'P_EVIL', dex: 'FeedSwap', liquidity: 999999999,
      base: { type: 'NATIVE', address: 'uluna', symbol: 'LUNC', decimals: 6 },
      quote: { type: 'NATIVE', address: 'uusd', symbol: 'USTC', decimals: 6 } });
    // and a feed row that says 6 for a contract that says 18
    for (const p of d.pairs) for (const s of [p.base, p.quote]) if (s && s.address === 'terra1ustr') s.decimals = 6;
  }
  return d;
};
const { mod } = await loadMarket({ chain });
await mod.owMarket(); await mod.graph();

group('a pool is used only for what it holds');
{
  ok('the wrong feed row does offer the pool for LUNC -> USTC', mod.poolsBetween(A.LUNC, A.USTC).some(p => p.pair === 'P_EVIL'));
  let err = null;
  try { await mod.simulateSwap('P_EVIL', A.LUNC, '1000000', 'ts', A.USTC); } catch (e) { err = e; }
  ok('quoting it as LUNC -> USTC is refused', err && /does not hold the pair/.test(err.message), err && err.message);
  const good = await mod.simulateSwap('P_USTC_LUNC', A.LUNC, '1000000', 'ts', A.USTC).catch(e => e);
  ok('a real LUNC/USTC pool quotes (either order of its sides)', good && Number(good.return_amount) > 0, good && good.message);
  const gd = await mod.simulateSwap('P_CL8Y_USTC', A.USTC, '1000000', 'gd', A.CL8Y).catch(e => e);
  ok('a Garuda pool, read through pool{}, quotes', gd && Number(gd.return_amount) > 0, gd && gd.message);
  ok('before signing, both nodes are asked', await mod.poolHolds('P_USTC_LUNC', A.LUNC, A.USTC, true).then(() => true, () => false));
  chain.second.holds.P_JURIS_LUNC = [JUNK, A.LUNC];
  const two = await mod.poolHolds('P_JURIS_LUNC', A.JURIS, A.LUNC, true).then(() => null, e => e);
  ok('a second node that disagrees stops the signature', two && /disagree/.test(two.message), two && two.message);
  delete chain.second.holds.P_JURIS_LUNC;
  chain.second.down = true;
  const down = await mod.poolHolds('P_JURIS_LUNC', A.JURIS, A.LUNC, true).then(() => null, e => e);
  ok('and one that does not answer stops it too', down && /second LCD/.test(down.message), down && down.message);
  chain.second.down = false;
  ok('every quote asks for both sides (direct, and each leg of a hop)',
     (swap.match(/await bestPool\(.*, keyOf\(TO\)\);/g) || []).length === 2 && /await bestPool\(m\.first, .*, m\.key\);/.test(swap));
  ok('signing reads each leg’s tokens again from two nodes', /await poolHolds\(leg\.pair, leg\.offerKey, leg\.askKey, true\)/.test(swap));
}

group('decimals from the token itself, and 0 is a real answer');
{
  ok('the feed says 6 for USTR', mod.knownAsset(A.USTR) && true);
  const d = await mod.confirmDec(A.USTR);
  ok('the contract is asked and says 18', d === 18, d);
  ok('after that the wallet uses 18, not the feed’s 6', mod.DEC[A.USTR] === 18 && mod.knownAsset(A.USTR).dec === 18, mod.knownAsset(A.USTR).dec);
  const ZERO = 'cw20:terra1zero';
  META[ZERO] = { sym: 'ZERO', dec: 0 };
  ok('a token with 0 decimals is 0', (await mod.confirmDec(ZERO)) === 0 && mod.DEC[ZERO] === 0);
  const ODD = 'cw20:terra1odd';
  META[ODD] = { sym: 'ODD', dec: 99 };
  const seen = await mod.learnAsset(ODD);
  ok('a token giving invalid decimals is shown with 6', seen && seen.dec === 6);
  ok('but that 6 is not kept as its answer', !mod.cacheGetStale('as:' + ODD));
  let oddErr = null;
  try { await mod.confirmDec(ODD); } catch (e) { oddErr = e; }
  ok('so signing asks again and refuses it', oddErr && /does not say its decimals/.test(oddErr.message), oddErr && oddErr.message);
  ok('the price-impact probe names the side it asks for', /simulateSwap\(leg\.pair, keyOf\(FROM\), raw, leg\.dex, leg\.ask\)/.test(swap));
  ok('changing the send token drops a review on its way', /function paintSendTok\(\)\{[\s\S]{0,120}REV\+\+/.test(tx));
  ok('a quote waits for both tokens’ own decimals', /await Promise\.all\(\[confirmDec\(keyOf\(FROM\)\), confirmDec\(keyOf\(TO\)\)\]\)/.test(swap));
  const swapDec = new Function('DEC', 'keyOf', lift(swap, 'function decOf(') + '; return decOf;')({ 'cw20:z': 0 }, t => t && t.key);
  ok('swap: 0 decimals stay 0', swapDec({ key: 'cw20:z', dec: 6 }) === 0 && swapDec({ dec: 0 }) === 0);
  ok('swap: nothing known means 6, nonsense means 6', swapDec({}) === 6 && swapDec({ dec: 99 }) === 6);
  const txDec = new Function(lift(tx, 'function decOf(') + '; return decOf;')();
  ok('send: 0 decimals stay 0', txDec({ dec: 0 }) === 0 && txDec({ dec: '0' }) === 0);
  ok('send: missing means 6', txDec({}) === 6 && txDec(null) === 6 && txDec({ dec: '' }) === 6);
  ok('send: no "|| 6" is left anywhere', !/dec \|\| 6/.test(tx) && !/dec \|\| 6/.test(swap) && !/dec \|\| 6/.test(read('token.js')));
}

group('what is signed is the quote on screen');
{
  const sw = swap.slice(swap.indexOf("$('#sw-go').addEventListener"), swap.indexOf("$('#cf-cancel')"));
  ok('the plan is dropped when a new quote came in while the node was asked', /if \(QUOTE !== q \|\| SEQ !== my\) return;/.test(sw));
  ok('the plan carries its quote, tolerance and amount', /PLAN = \{ steps: plan, est: est, quote: q, seq: my, slip: SLIP, amount:/.test(sw));
  const cf = swap.slice(swap.indexOf("$('#cf-go').addEventListener"));
  ok('signing refuses a plan that is not the quote on screen', /PLAN\.quote !== QUOTE \|\| PLAN\.seq !== SEQ \|\| PLAN\.slip !== SLIP/.test(cf));
  ok('a new quote closes the review panel', /closeConfirm\(\);\n  if \(!TO/.test(swap) || /armGo\('Enter an amount', false\);\n  closeConfirm\(\);/.test(swap));
  ok('the price is checked against the floor just before signing', /the price moved past your tolerance/.test(cf));
}

group('the floor TerraSwap enforces is the one shown');
{
  const env = q => new Function('FROM', 'QUOTE', 'SLIP', 'gdInfo', 'keyOf', lift(swap, 'const scaleRaw = (raw, f) =>') + ';\n' + lift(swap, 'function envelope(') + '; return envelope;')(
    { denom: 'uluna' }, null, 0.01, () => ({}), () => 'native:uluna')(null, q);
  // a pool with a 0.3% commission on the return: net 997, commission 3
  const m = env({ pair: 'p', dialect: 'ts', offerRaw: '1000', returnRaw: '997', feeRaw: '3' }).msg.swap;
  const expected = 1000 / Number(m.belief_price);        // the gross return the pool checks against
  // the pool accepts while (gross actual) >= expected * (1 - max_spread); the
  // net then is gross * 997/1000
  const netFloor = expected * (1 - Number(m.max_spread)) * 0.997;
  ok('the price is taken on the gross return', Math.abs(expected - 1000) < 1e-9, expected);
  ok('so the net floor equals the minimum shown', Math.abs(netFloor - 997 * 0.99) < 1e-6, netFloor);
  const old = env({ pair: 'p', dialect: 'ts', offerRaw: '1000', returnRaw: '997' }).msg.swap;
  ok('with no commission reported it is what it was', Math.abs(1000 / Number(old.belief_price) - 997) < 1e-9);
  ok('CL8Y signs the minimum shown (min_return), so the review no longer hedges it', /min_return: floor/.test(swap) && !/takes a price limit rather than a minimum/.test(swap));
}

group('a floor of 18-decimal tokens is written out in digits');
{
  const env = q => new Function('FROM', 'QUOTE', 'SLIP', 'gdInfo', 'keyOf', 'btoa', lift(swap, 'const scaleRaw = (raw, f) =>') + ';\n' + lift(swap, 'function envelope(') + '; return envelope;')(
    { contract: 'terra1cl8y' }, null, 0.01, () => ({ cw20: 'terra1cl8y' }), () => 'cw20:terra1cl8y', s => Buffer.from(s).toString('base64'))(null, q);
  const hook = e => JSON.parse(Buffer.from(e.msg.send.msg, 'base64').toString()).swap;
  const BIG = '2000000000000000000000';                    // 2,000 tokens at 18 decimals
  const cl = hook(env({ pair: 'p', dialect: 'cl', offerRaw: '5', returnRaw: BIG }));
  const gd = hook(env({ pair: 'p', dialect: 'gd', offerRaw: '5', returnRaw: BIG }));
  ok('CL8Y min_return: 1980000000000000000000, not 1.98e+21', cl.min_return === '1980000000000000000000', cl.min_return);
  ok('Garuda min_receive the same', gd.min_receive === '1980000000000000000000', gd.min_receive);
  const scale = new Function(lift(swap, 'const scaleRaw = (raw, f) =>') + '; return scaleRaw;')();
  ok('exact for any size', scale('123456789012345678901234567890', 0.5) === '61728394506172839450617283945');
  ok('1 keeps it, 0 or junk gives 0', scale('77', 1) === '77' && scale('77', 0) === '0' && scale('abc', 0.5) === '0');
  ok('the two-step middle amount too', /const min1 = scaleRaw\(/.test(swap));
  const defiSrc = read('defi.js');
  ok('DeFi withdraw and unstake amounts too', /const part = \(r, f\) => scaleRaw\(r, f\);/.test(defiSrc) &&
    /min_asset1: scaleRaw\(/.test(defiSrc) && !/String\(Math\.floor\(Number/.test(defiSrc));
}

group('a send review belongs to its form and names the recipient');
{
  const rv = tx.slice(tx.indexOf('async function review('), tx.indexOf('async function confirmSend('));
  ok('a review answer for an older form is dropped', (rv.match(/if \(my !== REV\) return;/g) || []).length >= 3);
  ok('editing the form invalidates a review on its way', /REV\+\+;/.test(tx));
  ok('both review panels show the recipient in full', (rv.match(/line\('To', '<code class="saddr">' \+ esc\(to\) \+ '<\/code>'\)/g) || []).length === 2);
  const cs = tx.slice(tx.indexOf('async function confirmSend('));
  ok('sending checks the form is still what was reviewed (the text as typed)', /\$\('#send-to'\)\.value\.trim\(\) !== to \|\| \$\('#send-amt'\)\.value\.trim\(\) !== typed/.test(cs));
}

group('the second press sends (it went back to the review since the amount became { raw })');
{
  const body = tx.slice(tx.indexOf('async function confirmSend('), tx.indexOf('/* ---------------- after the send'));
  const mk = (fields) => {
    const els = {};
    const el = id => (els[id] = els[id] || { value: '', innerHTML: '', textContent: '', disabled: false, hidden: false, classList: { add(){}, remove(){} } });
    Object.entries(fields).forEach(([k, v]) => { el(k).value = v; });
    const sent = [], reviewed = [], timers = [], tracked = [];
    const run = new Function('$', 'sent', 'reviewed', 'setTimeout', 'fail', 'tracked', `
      let ARMED = null;
      const SEND_TOK = { sym: 'LTK', contract: 'terra1ltk', dec: 6 };
      const S = { MNEMONIC: 'm' }, MAINNET = {};
      const decOf = t => t.dec, balanceOf = () => 1569.211215, isCw20 = t => !!t.contract;
      const toRaw = (h, d) => (h && typeof h === 'object') ? h.raw : String(Math.round(Number(h) * 10 ** d));
      const cw20Step = (t, to, human) => ({ contract: t.contract, msg: { transfer: { recipient: to, amount: toRaw(human, 6) } } });
      const sendSwap = async (from, steps) => {
        if (fail.on) throw new Error('fee estimate failed: out of gas');
        sent.push(steps);
        // the node took it, and its answer never came back
        if (fail.lost) { const e = new Error('The node did not respond. It may already have accepted the transfer.'); e.uncertain = true; e.hash = 'AB'.repeat(32); throw e; }
        return { hash: 'H' }; };
      const sendNative = async () => { sent.push('native'); return 'H'; };
      const reviewBtn = show => { if (show) reviewed.push(1); };
      const buzz = () => {}, esc = String, go = () => {}, track = j => tracked.push(j);
      // as the wallet does: the form is emptied once a send has left
      const clearSend = () => ['#send-to', '#send-amt', '#send-memo'].forEach(id => { $(id).value = ''; });
      const formatRaw = r => r, currentLang = () => 'en';
      ${body}
      return { confirmSend, disarm: () => { ARMED = null; } };`);
    const fail = { on: false, lost: false };
    const R = run((s) => el(s.replace('#', '')), sent, reviewed, (f, ms) => timers.push({ f, ms }), fail, tracked);
    return { confirmSend: R.confirmSend, disarm: R.disarm, sent, reviewed, el, timers, fail, tracked };
  };
  const T = mk({ 'send-to': 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', 'send-amt': '1569.211215', 'send-memo': '' });
  const btn = { textContent: 'Send 1,569.211215 LTK', disabled: false, classList: { add(){}, remove(){} } };
  const human = { raw: '1569211215' };
  await T.confirmSend(btn, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', human, '', 'terra1me', 1000, '1569.211215');
  ok('first press arms', /Press again/.test(btn.textContent) && T.sent.length === 0);
  await T.confirmSend(btn, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', human, '', 'terra1me', 1000, '1569.211215');
  ok('second press sends, without going back to the review', T.sent.length === 1 && T.reviewed.length === 0, JSON.stringify(T.sent) + ' reviewed=' + T.reviewed.length);
  ok('the signed amount is the reviewed integer', T.sent[0][0].msg.transfer.amount === '1569211215');
  const U = mk({ 'send-to': 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', 'send-amt': '1569.211215', 'send-memo': '' });
  const b2 = { textContent: 'Send', disabled: false, classList: { add(){}, remove(){} } };
  await U.confirmSend(b2, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', human, '', 'terra1me', 1000, '1569.211215');
  U.el('send-amt').value = '10';
  await U.confirmSend(b2, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', human, '', 'terra1me', 1000, '1569.211215');
  ok('a field changed between the presses still goes back to the review, nothing sent', U.sent.length === 0 && U.reviewed.length === 1);
  // #90 review: a refusal before sending offers the fee check again
  const F = mk({ 'send-to': 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', 'send-amt': '5', 'send-memo': '' });
  const b3 = { textContent: 'Send 5 LTK', disabled: false, classList: { add(){}, remove(){} } };
  F.fail.on = true;
  await F.confirmSend(b3, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  await F.confirmSend(b3, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  ok('the fee estimate fails at sending: the error is shown and the fee check is offered again',
    F.sent.length === 0 && F.reviewed.length === 1 && /out of gas/.test(F.el('send-out').innerHTML) && b3.disabled === false, F.el('send-out').innerHTML);
  F.fail.on = false;
  // #90 review: each arming has its own timer
  const M = mk({ 'send-to': 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', 'send-amt': '5', 'send-memo': '' });
  const first = { textContent: 'Send 5 LTK', disabled: false, classList: { add(){}, remove(){} } };
  await M.confirmSend(first, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  // the memo is edited (the form drops the arming) and reviewed again: a new button
  M.disarm(); M.el('send-memo').value = 'deposit 42';
  const second = { textContent: 'Send 5 LTK', disabled: false, classList: { add(){}, remove(){} } };
  await M.confirmSend(second, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, 'deposit 42', 'terra1me', 1000, '5');
  M.timers[0].f();                        // the first arming's timer runs out now
  ok('the first arming’s timer leaves the second one armed', /Press again/.test(second.textContent));
  await M.confirmSend(second, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, 'deposit 42', 'terra1me', 1000, '5');
  ok('so the next press sends: no third press', M.sent.length === 1);
  M.timers[1].f();
  ok('its own timer, once it has sent, changes nothing', M.sent.length === 1);
  // #90 review (Dec 7): the node took the transfer and its answer was lost
  const Lz = mk({ 'send-to': 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', 'send-amt': '5', 'send-memo': '' });
  const bl = { textContent: 'Send 5 LTK', disabled: false, classList: { add(){}, remove(){} } };
  Lz.fail.lost = true;
  await Lz.confirmSend(bl, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  await Lz.confirmSend(bl, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  ok('an accepted transfer whose answer was lost is watched by its signed hash, as uncertain',
    Lz.sent.length === 1 && Lz.tracked.length === 1 && Lz.tracked[0].hash === 'AB'.repeat(32) && Lz.tracked[0].uncertain === true, JSON.stringify(Lz.tracked));
  ok('and no retry is offered: no fee check, no error to send again from', Lz.reviewed.length === 0 && !/sbad/.test(Lz.el('send-out').innerHTML));
  await Lz.confirmSend(bl, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  await Lz.confirmSend(bl, 'terra1upfhju7tta6gq5ua8h5jxkeugq72xtz8d4yefh', { raw: '5000000' }, '', 'terra1me', 1000, '5');
  ok('pressing the old button again sends nothing a second time (the form was cleared)', Lz.sent.length === 1, String(Lz.sent.length));
  ok('the review hands the field’s text on with the amount', /confirmSend\(b, to, human, memo, from, gasFee, typed\)/.test(tx) && /const typed = human;/.test(tx));
}

group('broadcast: a lost answer is uncertain, a refusal is certain (#90 review)');
{
  const body = tx.slice(tx.indexOf('const mine = hash =>'), tx.indexOf('async function waitFor('));
  const raw = Uint8Array.from([1, 2, 3]);
  const run = async (answer) => {
    const posted = [];
    const fetchStub = async (url, init) => { posted.push(init.body); return answer(); };
    const B = new Function('fetch', 'sha', 'b64', 'MAINNET', 'localStorage', body + '\nreturn broadcast;')(
      fetchStub, { sha256: () => Uint8Array.from(Array(32).fill(0xab)) }, x => 'AQID', { lcd: 'L' },
      { getItem: () => '[]', setItem(){} });
    try { return { ok: await B(raw), posted }; } catch (e) { return { err: e, posted }; }
  };
  const json = (status, d) => () => ({ ok: status < 300, status, json: async () => d });
  const H = 'AB'.repeat(32);
  let r = await run(() => { throw new TypeError('Failed to fetch'); });
  ok('the connection drops after the request: uncertain, with the hash signed before sending', r.err && r.err.uncertain === true && r.err.hash === H && r.posted.length === 1);
  r = await run(() => ({ ok: false, status: 504, json: async () => { throw new SyntaxError('not JSON'); } }));
  ok('a gateway timeout with an HTML page: uncertain', r.err && r.err.uncertain === true && r.err.hash === H);
  r = await run(json(502, { message: 'bad gateway' }));
  ok('a 5xx with no answer from the node: uncertain', r.err && r.err.uncertain === true);
  r = await run(json(400, { message: 'tx parse error' }));
  ok('a 4xx refusal is certain: the retry stays open', r.err && !r.err.uncertain && /tx parse error/.test(r.err.message));
  r = await run(json(200, { tx_response: { code: 32, raw_log: 'account sequence mismatch' } }));
  ok('a non-zero code is certain', r.err && !r.err.uncertain && /code 32/.test(r.err.message));
  r = await run(json(200, { tx_response: { code: 19, codespace: 'sdk', raw_log: 'tx already in mempool' } }));
  ok('sdk code 19 (already in the mempool): uncertain, followed by its hash', r.err && r.err.uncertain === true && r.err.hash === H);
  r = await run(json(408, { message: 'request timeout' }));
  ok('HTTP 408 with no rejection from the node: uncertain', r.err && r.err.uncertain === true && r.err.hash === H);
  r = await run(() => ({ ok: false, status: 408, json: async () => { throw new SyntaxError('not JSON'); } }));
  ok('HTTP 408 with an empty body: uncertain', r.err && r.err.uncertain === true);
  r = await run(json(408, { tx_response: { code: 5, raw_log: 'insufficient funds' } }));
  ok('a 408 that carries an explicit rejection stays a rejection', r.err && !r.err.uncertain && /code 5/.test(r.err.message));
  r = await run(json(408, { tx_response: { code: 19, codespace: 'sdk', raw_log: 'tx already in mempool' } }));
  ok('HTTP 408 carrying sdk code 19: uncertain, followed by its hash (no second payment)', r.err && r.err.uncertain === true && r.err.hash === H, r.err && r.err.message);
  r = await run(json(502, { tx_response: { code: 19, codespace: 'sdk', raw_log: 'tx already in mempool' } }));
  ok('HTTP 502 carrying sdk code 19: uncertain, followed by its hash', r.err && r.err.uncertain === true && r.err.hash === H, r.err && r.err.message);
  r = await run(json(400, { tx_response: { code: 19, codespace: 'sdk', raw_log: 'tx already in mempool' } }));
  ok('any status carrying sdk code 19 is followed, never offered again', r.err && r.err.uncertain === true && r.err.hash === H, r.err && r.err.message);
  r = await run(json(502, { tx_response: { code: 19, codespace: 'wasm', raw_log: 'other' } }));
  ok('a 502 with code 19 from another module stays a rejection', r.err && !r.err.uncertain && /code 19/.test(r.err.message));
  r = await run(json(200, { tx_response: { code: 19, codespace: 'wasm', raw_log: 'other' } }));
  ok('code 19 from another module is a rejection', r.err && !r.err.uncertain);
  r = await run(json(200, { tx_response: { code: 0, txhash: 'X' } }));
  ok('accepted: the hash of the signed bytes, not the node\'s', r.ok === H);
}
report();
