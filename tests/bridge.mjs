/* Bridge form regressions (#103 review, Nans):

   1. amounts are read and shown in the wallet's language and precision:
      "1,5" in French is 1.5 (it quoted 15), "0.001" shows as 0.001 (it showed
      0), one micro-unit round-trips;
   2. a balance reply is used only for the token and wallet it was asked for:
      a LUNC reply that lands after the switch to USTC is dropped;
   3. a live fee is gone the moment its inputs change: no Ethereum fee marked
      Live on the Solana screen while the Solana quote is on its way;
   4. (second review) a quote is live only when the mailbox really answered:
      a failed or malformed hook lookup, a missing or empty fee list, another
      currency or a mixed list is Unavailable with LUNC MAX disabled (it showed
      "0 LUNC Live" with MAX on); an explicit "0" uluna fee stays valid; a later
      valid quote brings back both the live fee and MAX;
   5. the same with the real loadBal(), replies held back and let go in any
      order: another token or another wallet while a balance is on its way.

   The functions are lifted out of the shipped bridge.js (it touches the DOM on
   load); amount.js is the real module.

       node tests/bridge.mjs
*/
import fs from 'fs';
import path from 'path';
import { formatRaw, parseAmount, currentLang } from '../assets/js/amount.js';

let pass = 0, fail = 0;
function ok(name, cond, more){
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (more !== undefined ? '\n       ' + more : '')); }
}
const src = fs.readFileSync(path.resolve('assets/js/bridge.js'), 'utf8');
function lift(start){
  const i = src.indexOf(start);
  if (i < 0) throw new Error('not found: ' + start);
  if (start.startsWith('const ') && !src.slice(i, src.indexOf('\n', i)).includes('{')) return src.slice(i, src.indexOf('\n', i));
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && !--d) break; }
  return src.slice(i, j + 1) + (start.startsWith('const') ? ';' : '');
}
const code = [lift('const DEC ='), lift('function amountRaw('), lift('function amountErr('), lift('const showRaw ='), lift('function gate('), lift('function feeView(')].join('\n');
const B = new Function('parseAmount', 'formatRaw', 'currentLang', code + '\nreturn { amountRaw, amountErr, showRaw, gate, feeView };')(parseAmount, formatRaw, currentLang);

// 1. language and precision
ok('French "1,5" is 1.5 LUNC, not 15', B.amountRaw('1,5', 'fr') === 1500000n, String(B.amountRaw('1,5', 'fr')));
ok('English "1.5" is 1.5', B.amountRaw('1.5', 'en') === 1500000n);
ok('"0.001" is read as 1000 micro', B.amountRaw('0.001', 'en') === 1000n);
ok('and shown back as 0.001, not 0', B.showRaw(1000n, 'en') === '0.001', B.showRaw(1000n, 'en'));
ok('one micro-unit round-trips', B.showRaw(B.amountRaw('0.000001', 'en'), 'en') === '0.000001');
ok('in French too', B.showRaw(B.amountRaw('0,000001', 'fr'), 'fr') === '0,000001', B.showRaw(B.amountRaw('0,000001', 'fr'), 'fr'));
ok('a fee is shown with every digit', B.showRaw(3644617303n, 'en') === '3,644.617303', B.showRaw(3644617303n, 'en'));
ok('more decimals than the token has is refused, not cut', B.amountRaw('0.0000001', 'en') === null && /decimals/.test(B.amountErr('0.0000001', 'en')));
ok('"12,345" in English is a question, not 12.345', B.amountRaw('12,345', 'en') === null && B.amountErr('12,345', 'en') !== '');
ok('an empty field is no error', B.amountErr('', 'en') === '');

// 2. a balance reply for another token is dropped
{
  const G = B.gate();
  const lunc = G.take('terra1me|LUNC');          // asked, still on its way
  const ustc = G.take('terra1me|USTC');          // the user switched to USTC
  ok('the USTC reply, for the USTC screen, is used', G.ok(ustc, 'terra1me|USTC'));
  ok('the late LUNC reply on the USTC screen is dropped', !G.ok(lunc, 'terra1me|USTC'));
  ok('even if the user went back to LUNC meanwhile, an older ticket is dropped', !G.ok(lunc, 'terra1me|LUNC'));
  const other = G.take('terra1other|USTC');
  ok('a reply for another wallet is dropped', !G.ok(other, 'terra1me|USTC'));
}

// 3. the fee belongs to the inputs it was quoted for
{
  const eth = 'LUNC|ethereum|100000000', sol = 'LUNC|solana|100000000';
  const F = { fee: 3644617303n, feeKey: eth, feeErr: false };
  ok('on the Ethereum screen the Ethereum fee is live', B.feeView(F, eth) === 'live');
  ok('switched to Solana, the same fee is not live: it is loading', B.feeView(F, sol) === 'loading');
  const G = B.gate();
  const tEth = G.take(eth), tSol = G.take(sol);
  ok('a late Ethereum quote is not applied on the Solana screen', !G.ok(tEth, sol));
  ok('the Solana quote is', G.ok(tSol, sol));
  ok('a failed quote shows unavailable only for its own inputs', B.feeView({ fee: null, feeKey: sol, feeErr: true }, sol) === 'error' && B.feeView({ fee: null, feeKey: eth, feeErr: true }, sol) === 'loading');
  ok('a changed amount needs a new quote too', B.feeView(F, 'LUNC|ethereum|5000000') === 'loading');
}

// 4. the fee is live only when the mailbox really answered (second review)
{
  const Q = lift('async function quote('), H = lift('function hookOf('), Fo = lift('function feeOf('), M = lift('function maxOff('),
        RQ = lift('function requote('), FV = lift('function feeView('), G = lift('function gate(');
  const HOOK = 'terra1hook', ROUTER = 'a'.repeat(64);
  const routes = { LUNC: { warp: 'terra1warp', to: { ethereum: '0x' + 'a'.repeat(40) } } };
  const chains = { ethereum: { kind: 'evm', domain: 1 } };
  // stand-ins for the network, the screen and the debounce
  const make = new Function('smartQ', 'ROUTES', 'CHAINS', 'MAILBOX', 'b58hex', 'F', 'quoteKey', 'toMicro', 'drawNums', 'drawBal', 'setTimeout', 'clearTimeout',
    ['const PAUSED = false;', Q, H, Fo, M, FV, G, 'const QUOTE = gate(); let qTimer = null;', RQ].join('\n') +
    '\nreturn { quote, hookOf, feeOf, maxOff, feeView, requote };');
  function rig(answers){
    const F = { tok: 'LUNC', chain: 'ethereum', amount: '100', fee: null, feeKey: '', feeErr: false };
    let pending = null, asked = [];
    const smartQ = async (c, msg) => {
      asked.push(c);
      const a = c === 'terra1warp' ? answers.hook : answers.mailbox;
      if (a instanceof Error) throw a;
      return typeof a === 'function' ? a(msg) : a;
    };
    const R = make(smartQ, routes, chains, 'terra1mailbox', () => ROUTER, F, () => 'LUNC|ethereum|100000000', () => 100000000n,
      () => {}, () => {}, fn => { pending = fn; return 1; }, () => {});
    return { F, R, asked, set: a => Object.assign(answers, a), async run(){ R.requote(); await pending(); } };
  }
  const key = 'LUNC|ethereum|100000000';
  const unavailable = async (name, answers) => {
    const t = rig(answers); await t.run();
    ok(name + ': Unavailable, LUNC MAX off', t.R.feeView(t.F, key) === 'error' && t.R.maxOff(t.F, key, true) === true, JSON.stringify({ v: t.R.feeView(t.F, key), fee: String(t.F.fee) }));
    return t;
  };
  const okHook = { hook: HOOK }, okFee = { fees: [{ denom: 'uluna', amount: '3644617303' }] };

  // a failed or malformed hook lookup stops the quote before dispatch
  {
    const t = await unavailable('hook lookup fails', { hook: new Error('query 500'), mailbox: okFee });
    ok('and the mailbox is not asked with a guessed hook', !t.asked.includes('terra1mailbox'));
  }
  await unavailable('hook reply without a hook field', { hook: {}, mailbox: okFee });
  await unavailable('empty hook string', { hook: { hook: '  ' }, mailbox: okFee });
  await unavailable('hook of the wrong type', { hook: { hook: 42 }, mailbox: okFee });
  await unavailable('hook reply is null', { hook: null, mailbox: okFee });
  {
    let sent;
    const t = rig({ hook: { hook: null }, mailbox: msg => { sent = msg; return okFee; } }); await t.run();
    ok('an explicit hook: null is valid and sent as null', t.R.feeView(t.F, key) === 'live' && sent.hook.quote_dispatch.msg.hook === null);
  }
  {
    let sent;
    const t = rig({ hook: okHook, mailbox: msg => { sent = msg; return okFee; } }); await t.run();
    ok('the route hook is passed to the mailbox', sent.hook.quote_dispatch.msg.hook === HOOK);
  }

  // missing, empty or unsupported fees
  await unavailable('mailbox 200 without fees', { hook: okHook, mailbox: {} });
  await unavailable('fees: null', { hook: okHook, mailbox: { fees: null } });
  await unavailable('empty fee list', { hook: okHook, mailbox: { fees: [] } });
  await unavailable('only a uusd fee', { hook: okHook, mailbox: { fees: [{ denom: 'uusd', amount: '100' }] } });
  await unavailable('mixed uluna and uusd (no partial total)', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '100' }, { denom: 'uusd', amount: '5' }] } });
  await unavailable('a number instead of a string amount', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: 100 }] } });
  await unavailable('a negative amount', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '-1' }] } });
  await unavailable('a decimal amount', { hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '1.5' }] } });
  await unavailable('a null coin', { hook: okHook, mailbox: { fees: [null] } });
  await unavailable('mailbox reply is null', { hook: okHook, mailbox: null });
  await unavailable('mailbox query fails', { hook: okHook, mailbox: new Error('query 502') });

  // what stays valid
  {
    const t = rig({ hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '0' }] } }); await t.run();
    ok('an explicit "0" uluna fee is a live quote of 0', t.R.feeView(t.F, key) === 'live' && t.F.fee === 0n && t.R.maxOff(t.F, key, true) === false);
  }
  {
    const t = rig({ hook: okHook, mailbox: { fees: [{ denom: 'uluna', amount: '3000000000' }, { denom: 'uluna', amount: '644617303' }] } }); await t.run();
    ok('several uluna coins are added up', t.F.fee === 3644617303n);
  }

  // recovery: after a failure, a valid quote brings back the fee and MAX
  {
    const t = rig({ hook: okHook, mailbox: {} }); await t.run();
    ok('first reply has no fees: Unavailable, MAX off', t.R.feeView(t.F, key) === 'error' && t.R.maxOff(t.F, key, true));
    t.set({ mailbox: okFee }); await t.run();
    ok('next valid quote: live fee again', t.R.feeView(t.F, key) === 'live' && t.F.fee === 3644617303n && !t.F.feeErr);
    ok('and MAX is back on', t.R.maxOff(t.F, key, true) === false);
    t.set({ hook: new Error('down') }); await t.run();
    ok('a later hook failure turns it off again', t.R.feeView(t.F, key) === 'error' && t.R.maxOff(t.F, key, true));
    t.set({ hook: okHook }); await t.run();
    ok('and a valid quote restores it', t.R.feeView(t.F, key) === 'live' && !t.R.maxOff(t.F, key, true));
  }
  // USTC MAX does not wait for the LUNC fee, but still needs a balance
  {
    const R = rig({}).R;
    ok('USTC MAX is on with a balance even while the fee is unavailable', R.maxOff({ tok: 'USTC', fee: null, feeKey: key, feeErr: true }, key, true) === false);
    ok('and off without a balance', R.maxOff({ tok: 'USTC', fee: 1n, feeKey: key }, key, false) === true);
  }
}

// 5. the real balance read, with the user faster than the node (audit C050)
{
  const code = ['const PAUSED = false;', lift('const DEC ='), lift('const showRaw ='), lift('function gate('), lift('function feeView('), lift('const balKey ='), lift('const balReady ='),
    lift('function maxOff('), lift('function drawBal('), 'const fromMicro = n => showRaw(n, "en"), BAL = gate();', lift('async function loadBal(')].join('\n');
  const make = new Function('F', 'addrOf', 'bankOf', '$', 'ROUTES', 'quoteKey', 'formatRaw', 'currentLang', code + '\nreturn { loadBal, balReady };');
  const A = 'terra1aaa', W = 'terra1bbb';
  const HELD = { [A + '|uluna']: 9000000000n, [A + '|uusd']: 40000000n, [W + '|uluna']: 4000000000n, [W + '|uusd']: 7000000n };
  // a node that answers only when told to, for the request it is told to
  const rig = () => {
    const el = { '#br-bal': {}, '#br-max': {} }, asked = [];
    const F = { tok: 'USTC', bal: null, balKey: '' };
    const t = { F, me: A, asked, text: () => el['#br-bal'].textContent, max: () => !el['#br-max'].disabled };
    const R = make(F, () => t.me, (addr, denom) => new Promise((yes, no) => asked.push({ key: addr + '|' + denom, yes, no })), q => el[q],
      { LUNC: { denom: 'uluna' }, USTC: { denom: 'uusd' } }, () => 'k', formatRaw, () => 'en');
    t.pick = (tok, me) => { F.tok = tok; if (me) t.me = me; R.loadBal(); };
    t.answer = async n => { asked[n].yes(HELD[asked[n].key]); await new Promise(r => setTimeout(r)); };
    t.fail = async n => { asked[n].no(new Error('bank 500')); await new Promise(r => setTimeout(r)); };
    return t;
  };
  let t = rig(); t.pick('USTC'); await t.answer(0);
  ok('a balance that arrives is shown, and MAX is on', t.text() === '40 USTC' && t.max(), t.text());
  t.pick('LUNC');
  ok('the other token: the old balance goes at once, MAX off', t.text() === '—' && !t.max(), t.text());

  t = rig(); t.pick('LUNC'); t.pick('USTC'); await t.answer(0);
  ok('token changed, the late LUNC reply is not shown as USTC', t.text() === '—' && !t.max(), t.text());
  await t.answer(1);
  ok('then the USTC reply is', t.text() === '40 USTC' && t.max(), t.text());
  t = rig(); t.pick('LUNC'); t.pick('USTC'); await t.answer(1); await t.answer(0);
  ok('replies in the wrong order: still USTC', t.text() === '40 USTC' && t.F.bal === 40000000n, t.text());

  t = rig(); t.pick('USTC', A); t.pick('USTC', W); await t.answer(0);
  ok('wallet changed, the first wallet’s reply is not shown', t.text() === '—' && !t.max(), t.text());
  await t.answer(1);
  ok('then the second wallet’s is', t.text() === '7 USTC', t.text());
  t = rig(); t.pick('USTC', A); t.pick('USTC', W); await t.answer(1); await t.answer(0);
  ok('replies in the wrong order: still the second wallet', t.text() === '7 USTC' && t.F.bal === 7000000n, t.text());
  t = rig(); t.pick('USTC', A); t.me = W; await t.answer(0);
  ok('wallet changed with no new read yet: the reply is dropped too', t.text() === '—' && t.F.bal === null, t.text());

  t = rig(); t.pick('LUNC', A); t.pick('USTC', W); t.pick('USTC', A); await t.answer(1); await t.answer(0);
  ok('there and back: neither older reply counts', t.text() === '—', t.text());
  await t.answer(2);
  ok('only the last one', t.text() === '40 USTC', t.text());
  t = rig(); t.pick('USTC'); t.pick('LUNC'); t.pick('USTC'); await t.answer(2);
  t.asked[0].yes(1000000n); await new Promise(r => setTimeout(r));
  ok('back on the same token: its first reply, older, does not replace the last', t.text() === '40 USTC', t.text());
  t = rig(); t.pick('LUNC'); t.pick('USTC'); await t.answer(1); await t.fail(0);
  ok('a late failure of the first read does not clear the balance on screen', t.text() === '40 USTC' && t.max(), t.text());
}

// the shipped code really uses these: no hand-rolled parser left, requote clears first
ok('bridge.js reads amounts through amount.js', /from '\.\/amount\.js'/.test(src) && !/replace\(\/\[\\s,\]\/g/.test(src));
ok('requote drops the old fee before its debounce', /function requote\(\)\{[\s\S]*?F\.fee = null;[\s\S]*?setTimeout/.test(src));
ok('the balance reply is checked against the current token and wallet', /BAL\.ok\(t, balKey\(\)\)/.test(src));
ok('opening the Bridge reads the balance again (a wallet change goes to Home first)', /function enter\(\)\{\s*adsIn\(\);\s*loadBal\(\); requote\(\);/.test(src));
ok('MAX waits for a current balance', /if \(!balReady\(\)\) return;/.test(src));
ok('no fallback hook and no silent fee filter left', !/catch \(e\) \{\}\s*\n\s*const d = await smartQ\(MAILBOX/.test(src) && !/\.filter\(c => c\.denom === 'uluna'\)/.test(src));
ok('MAX is drawn through maxOff', /mx\.disabled = maxOff\(F, quoteKey\(\), balReady\(\)\)/.test(src));

// 6. paused on 24 Dec 2026: no quote, no form, no promise that the coins are backed
{
  ok('paused', /^const PAUSED = true;/m.test(src));
  let asked = 0;
  const run = new Function('PAUSED', 'F', 'QUOTE', 'BAL', 'drawBal', 'drawNums', 'quoteKey', 'balKey', 'addrOf', 'toMicro', 'quote', 'bankOf', 'ROUTES', 'setTimeout', 'clearTimeout',
    'let qTimer;' + lift('function requote(') + lift('async function loadBal(') + '\nreturn { requote, loadBal };');
  const g = { take: () => ({}), ok: () => true }, hit = async () => { asked++; return 1n; };
  const go = async P => { asked = 0; const later = []; const R = run(P, { tok: 'LUNC', chain: 'bsc' }, g, g, () => {}, () => {}, () => '', () => '', () => 'terra1me', () => 1n, hit, hit, { LUNC: { denom: 'uluna' } }, f => later.push(f), () => {});
    R.requote(); await R.loadBal(); for (const f of later) await f(); return asked; };
  ok('paused: neither the fee nor the balance is asked for', await go(true) === 0);
  ok('(not paused, both are)', await go(false) === 2);
  ok('the notice says what happened, and that the wallet is not affected', /class="br-stop" role="note"/.test(src) && /reserve behind this bridge on Terra Classic was found empty/.test(src) && /in your own wallet on Terra Classic are not affected/.test(src));
  ok('no fixed text promises the backing any more, paused or not', !/1:1|backed/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')));
  ok('nor in the dictionary', !/1:1|1 a 1|1 pour 1/.test(fs.readFileSync(path.resolve('assets/js/i18n-dict.js'), 'utf8')));
  ok('paused: no word of a transfer to come', /PAUSED \? 'No transfers yet from this wallet' : 'A transfer you send/.test(src));
  ok('the form is disabled, not only hidden', /if \(PAUSED\) sec\.querySelectorAll\('\.br-form input, \.br-form button'\)/.test(src));
  const { DICT } = await import('../assets/js/i18n-dict.js');
  const texts = ['Transfers are paused', 'Paused', 'LUNC and USTC, every network', 'Hyperlane routes between Terra Classic and other networks'].concat(
    [...src.slice(src.indexOf('br-stop')).matchAll(/<p>([^<]+)<\/p>/g)].slice(0, 3).map(m => m[1]), ['Frontier sends nothing over these routes. The coins locked for each one are read live from the chain.']);
  for (const l of ['ru', 'fr', 'it', 'es', 'tr']) { const miss = texts.filter(t => !(t in DICT[l])); ok(l + ': the pause texts are translated', !miss.length, miss.join(' | ')); }
}

// 7. the reserves on screen (#127 review, Nans)
{
  // the bank answer: only an explicit amount of this coin is a reading
  const bank = a => new Function('fetch', 'LCD', lift('async function bankOf(') + '\nreturn bankOf("terra1x", "uluna");')(async () => ({ ok: a !== 500, status: a, json: async () => a }), 'L').then(String, () => 'unreadable');
  ok('an explicit 0 is zero', await bank({ balance: { denom: 'uluna', amount: '0' } }) === '0');
  ok('an amount is read', await bank({ balance: { denom: 'uluna', amount: '9095404100' } }) === '9095404100');
  for (const [n, a] of [['no amount', { balance: { denom: 'uluna' } }], ['an empty amount', { balance: { denom: 'uluna', amount: '' } }], ['a number', { balance: { denom: 'uluna', amount: 0 } }], ['no balance', {}], ['null', null], ['another coin', { balance: { denom: 'uusd', amount: '5' } }], ['a failed request', 500]])
    ok(n + ' is unreadable, not 0', await bank(a) === 'unreadable', await bank(a));

  const run = () => {
    const rows = ['LUNC', 'USTC'].map(tok => { const v = {}, at = {}; return { dataset: { tok }, v, at, querySelector: q => (q === '.br-rt-v' ? v : at) }; });
    const box = { children: rows, querySelectorAll: () => rows }, w = { lang: 'en', asked: [], ms: new Date(2026, 11, 24, 20, 41).getTime(), timers: [] };
    const D = class extends Date { constructor(...a){ super(...(a.length ? a : [w.ms])); } static now(){ return w.ms; } };
    const code = [lift('const DEC ='), lift('const showRaw ='), lift('const fromMicroWhole ='), lift('function gate('), src.slice(src.indexOf('const RES = {'), src.indexOf('/* ---------- the banner carousel'))].join('\n');
    Object.assign(w, new Function('$', 'formatRaw', 'currentLang', 'bankOf', 'ROUTES', 'CHAINS', 'chainSvg', 'pill', 'PAUSED', 'Date', 'document', 'setInterval', 'clearInterval', code + '\nreturn { drawRoutes, readRoutes, watchRoutes };')(
      () => box, formatRaw, () => w.lang, (a, d) => new Promise((yes, no) => w.asked.push({ d, yes, no })), { LUNC: { denom: 'uluna' }, USTC: { denom: 'uusd' } }, {}, () => '', () => '', true, D, { hidden: false }, f => { w.timers.push(f); return w.timers.length; }, n => { if (n) w.timers[n - 1] = null; }));
    w.text = () => rows.map(r => r.v.textContent); w.at = () => rows.map(r => r.at.textContent);
    w.answer = async (l, u) => { const [a, b] = w.asked.splice(0, 2); for (const [q, v] of [[a, l], [b, u]]) v === null ? q.no(new Error('down')) : q.yes(v); await new Promise(z => setTimeout(z)); };
    return w;
  };
  let w = run(); w.drawRoutes();
  ok('before the first answer: updating, no figure', w.text().join() === 'Updating\u2026,Updating\u2026' && w.at().join('') === '', w.text().join());
  w.watchRoutes(true); await w.answer(0n, 9095404100n);
  ok('0 and 9,095, with the time', w.text().join(' | ') === '0 LUNC locked on Terra Classic | 9,095 USTC locked on Terra Classic' && w.at().every(t => /^Read at .*(08|20):41/.test(t)), w.at().join());
  w.lang = 'fr'; w.drawRoutes();
  ok('in French the same amount in French notation', /^9[\u00a0\u202f ]095 USTC/.test(w.text()[1]), w.text()[1]);
  w.lang = 'en'; w.watchRoutes(false);
  ok('closed: no more reads', w.timers.every(t => t === null) && !w.asked.length);
  w.ms += 600000; w.watchRoutes(true); await w.answer(56000000n, 94000000n);
  ok('opened again: read again (56 and 94)', /^56 LUNC/.test(w.text()[0]) && /^94 USTC/.test(w.text()[1]) && /51/.test(w.at()[0]), w.text().join());
  w.ms += 60000; w.timers.filter(Boolean)[0](); await w.answer(null, 999999n);
  ok('a failed read: Unavailable, with the last good time, and no old figure', w.text()[0] === 'Unavailable' && /^Last read at .*51/.test(w.at()[0]), w.text()[0] + ' ' + w.at()[0]);
  ok('999,999 micro is "< 1", not 0', w.text()[1] === '< 1 USTC locked on Terra Classic' && /^Read at .*52/.test(w.at()[1]), w.text()[1]);
  w.ms += 86400000; w.drawRoutes();
  ok('the next day the time has its date', /Dec 24/.test(w.at()[0]), w.at()[0]);
  w = run(); w.readRoutes(); w.readRoutes(); const old = w.asked.splice(0, 2); await w.answer(5000000n, 6000000n); old[0].yes(1000000n); old[1].yes(1000000n); await new Promise(z => setTimeout(z));
  ok('a late answer of an older read is dropped', /^5 LUNC/.test(w.text()[0]) && /^6 USTC/.test(w.text()[1]), w.text().join());
  // one read per coin at a time, bounded; closing ends it without a false "Unavailable" (#129 review)
  {
    const bankOf = lift('async function bankOf('), reqs = [], limits = [];
    const rows = ['LUNC', 'USTC'].map(tok => { const v = {}, at = {}; return { dataset: { tok }, v, querySelector: q => (q === '.br-rt-v' ? v : at) }; });
    const box = { children: rows, querySelectorAll: () => rows };
    const fetchStub = (u, o) => new Promise((yes, no) => { const q = { luna: /uluna/.test(u), live: true, yes: v => { q.live = false; yes({ ok: true, json: async () => ({ balance: { denom: q.luna ? 'uluna' : 'uusd', amount: v } }) }); } }; o.signal.addEventListener('abort', () => { q.live = false; no(new Error('aborted')); }); reqs.push(q); });
    const M = new Function('$', 'fetch', 'LCD', 'formatRaw', 'currentLang', 'ROUTES', 'CHAINS', 'PAUSED', 'document', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
      [bankOf, lift('const DEC ='), lift('const showRaw ='), lift('const fromMicroWhole ='), lift('function gate('), src.slice(src.indexOf('const RES = {'), src.indexOf('/* ---------- the banner carousel'))].join('\n') + '\nreturn { watchRoutes, readRoutes };')(
      () => box, fetchStub, 'L', formatRaw, () => 'en', { LUNC: { denom: 'uluna' }, USTC: { denom: 'uusd' } }, {}, true, { hidden: false }, () => 1, () => {}, f => { limits.push(f); return limits.length; }, () => {});
    const settle = () => new Promise(z => setTimeout(z, 5)), live = l => reqs.filter(q => q.live && q.luna === l).length;
    M.watchRoutes(true);
    for (let i = 0; i < 3; i++) { await settle(); reqs.filter(q => q.live && !q.luna).forEach(q => q.yes('94000000')); await settle(); M.readRoutes(); }
    ok('LUNC held open over four reads: one is pending, not four', live(true) === 1 && live(false) === 1, live(true) + ' ' + live(false));
    ok('USTC goes on meanwhile', rows[1].v.textContent === '94 USTC locked on Terra Classic', rows[1].v.textContent);
    limits.slice(-2).forEach(f => f()); await settle();
    ok('a read that takes too long is ended: Unavailable', live(true) === 0 && rows[0].v.textContent === 'Unavailable' && rows[1].v.textContent === 'Unavailable', rows[0].v.textContent);
    M.readRoutes(); await settle(); reqs.filter(q => q.live).forEach(q => q.yes('5000000')); await settle();
    M.readRoutes(); await settle(); M.watchRoutes(false); await settle();
    ok('closing ends the reads, and the last figures stay', live(true) + live(false) === 0 && rows[0].v.textContent === '5 LUNC locked on Terra Classic', rows[0].v.textContent);
  }
  ok('read when the section opens, stopped when it closes', /railH\(\); watchRoutes\(true\);/.test(src) && /adsOut\(\); watchRoutes\(false\);/.test(src));
}

// the rail (Nans's idea): a soft streak gliding down the left edge, quiet under reduced motion
ok('rail: the streak runs down the left of the column', /class="br-rail" aria-hidden="true"><i><\/i><\/span>/.test(src) && /railH\(\);/.test(src));
ok('rail: its run covers the column height', /--br-rail-h/.test(src));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
