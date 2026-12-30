/* The GRAM buy form when the language changes (#125 follow-up, Nans).

   The form showed "De 789.123 \u00e0 40,000 LUNC" in French over an input reading
   "789,123", and after some changes Pay stayed on for an amount the click would
   refuse without a word. The figures are now written again from base units, the
   amount keeps its value, an unclear one stays refused, and the button and the
   message follow at once. The shipped buy box of gram.js runs here on a stub
   page; amount.js, the dictionary and the translator are the real ones.

       node tests/gramlang.mjs
*/
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';
import { parse, translator } from './minidom.mjs';
import { pauseWords } from './pausewords.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const src = fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8');
const { formatRaw, parseAmount } = await import(pathToFileURL(path.join(SRC, 'amount.js')).href);
const box = src.slice(src.indexOf("let BUYING = null, PAYING = false;"), src.indexOf('const toHex = u =>'));
const human = src.slice(src.indexOf('function human(raw, dec){'), src.indexOf('\n}', src.indexOf('function human(raw, dec){')) + 2);
const LANGS = ['fr', 'it', 'ru', 'es', 'tr', 'en'];

function form(o, relayer = 'https://relayer.test', more = '', extra = {}){
  const els = {}, page = { lang: 'en' };
  const $ = id => els[id] || (els[id] = { value: '', textContent: '', innerHTML: '', disabled: false, hidden: true, on: {},
    addEventListener(n, f){ this.on[n] = f; }, scrollIntoView(){}, classList: { toggle(){} } });
  const env = { $, document: { addEventListener: (n, f) => { page.heard = f; } }, currentLang: () => page.lang, formatRaw,
    toRaw: (t, d) => parseAmount(t, d, page.lang), say: (id, t) => { $(id).textContent = t || ''; }, gramFor: (l, p) => l * p / 1000000n, tipOf: () => 5000000n,
    dealErr: () => '', openErr: () => '', RESERVE_NANO: 100000000n, esc: x => x, feeTo: () => 'EQfee', shortAddr: x => x, relayerUrl: () => relayer, ...extra };
  const M = new Function(...Object.keys(env), human + '\n' + box + '\n' + more + '\nreturn { openBuy, quote, buyTerms, bbSay, paying: v => { PAYING = v; }, relangForm };')(...Object.values(env));
  M.openBuy(o);
  const f = $('#gx-bb-lunc');
  return { M, $, f, type: t => { f.value = t; f.on.input(); }, max: () => $('#gx-bb-max').on.click(), to: l => { page.lang = l; page.heard(); },
    pay: () => !$('#gx-bb-pay').disabled, msg: () => $('#gx-bb-msg').textContent, range: () => $('#gx-bb-range').textContent, sum: () => $('#gx-bb-sum').innerHTML };
}
const OFFER = { id: 'o1', price: '35000', min_lunc: '789123000', max_lunc: '40000000000' };
const plain = t => t.replace(/[\u00a0\u202f]/g, ' ');

group('the limits and the amount follow the language');
{
  const w = form(OFFER);
  ok('opened in English on the smallest amount', w.range() === 'From 789.123 to 40,000 LUNC' && w.f.value === '789.123' && w.pay(), w.range());
  const before = w.M.buyTerms().lunc;
  for (const l of LANGS) {
    w.to(l);
    const shown = formatRaw('789123000', 6, l, { group: false });
    ok(l + ': the same separators in the limits and in the input, the same amount, Pay on',
      plain(w.range()) === plain('From ' + formatRaw('789123000', 6, l) + ' to ' + formatRaw('40000000000', 6, l) + ' LUNC') && w.f.value === shown && w.M.buyTerms().lunc === before && w.pay() && w.msg() === '', w.range() + ' | ' + w.f.value + ' | ' + w.msg());
    ok(l + ': what is received too', w.sum().includes(formatRaw('789123000', 6, l) + ' LUNC, no gas'));
  }
  const tr = await translator(SRC);
  const fr = form(OFFER); fr.to('fr');
  const d = parse('<p>x</p>'); d.texts[0].nodeValue = fr.range();
  ok('the French line as reported, now in one notation', plain(tr(d, 'fr').all()[0]) === 'De 789,123 \u00e0 40 000 LUNC', tr(d, 'fr').all()[0]);
}
group('Pay never stays on for an amount the click would refuse');
{
  let n = 0, wrong = [];
  for (const from of ['en', 'fr', 'it', 'es', 'ru', 'tr']) for (const to of ['en', 'fr', 'it', 'es', 'ru', 'tr']) for (const t of ['789.123', '789,123', '1234.5', '1234,5', '900', '12.345', '12,345', '']) {
    if (from === to) continue;
    const w = form(OFFER); w.to(from); w.type(t);
    const was = w.M.buyTerms(), payWas = w.pay();
    w.to(to); n++;
    const is = w.M.buyTerms();
    if (w.pay() !== !is.err || (is.err && w.msg() !== is.err) || w.pay() !== payWas || is.lunc !== was.lunc) wrong.push([from, to, t, w.pay(), is.err, w.msg()].join(' '));
  }
  ok(n + ' changes: the button, the message and the amount agree, and none changes its mind', !wrong.length, wrong.slice(0, 5).join('\n'));
  const w = form(OFFER); w.type('12,345');
  ok('an unclear amount is a question', !w.pay() && /^This could mean/.test(w.msg()));
  w.to('it');
  ok('in Italian it stays one, though it now reads as a decimal', w.f.value === '12,345' && !w.pay() && /12345 or 12,345/.test(w.msg()), w.msg());
  w.type('12,3456'); ok('until it is edited', /sells from/.test(w.msg()));
  const x = form({ ...OFFER, min_lunc: '1000000', max_lunc: '12345000' }); x.type('12,345'); x.to('it'); x.max();
  ok('Max is an answer too', x.f.value === '12,345' && x.pay(), x.msg());
}
group('messages and a payment under way');
{
  const w = form(OFFER), said = 'Payment cancelled in the TON wallet. Nothing was sent.';
  w.M.bbSay(said, true);
  for (const l of LANGS) { w.$('#gx-bb-msg').textContent = 'translated ' + l; w.to(l); ok(l + ': the message of a payment stays, from its English text', w.msg() === said, w.msg()); }
  const p = form(OFFER); p.$('#gx-bb-pay').disabled = true; p.M.paying(true); p.to('fr');
  ok('during a payment nothing is redrawn and Pay stays off', p.range() === 'From 789.123 to 40,000 LUNC' && !p.pay());
  p.max(); p.M.openBuy({ ...OFFER, id: 'o2' }); ok('nor does Max or another offer change it', p.f.value === '789.123' && !p.pay());
  p.M.paying(false); p.M.relangForm();
  ok('afterwards the form follows', p.f.value === '789,123' && p.pay());
  const r = form(OFFER, ''); r.to('fr'); ok('no relayer: said, and Pay off, in any language', !r.pay() && /No relayer address/.test(r.msg()));
}
group('Pay after a payment that did not happen (#128 review, Nans)');
{
  // the shipped Pay handler over the shipped form, with a TON Connect that takes its time
  const head = "$('#gx-bb-pay').addEventListener('click', async function(){", a = src.indexOf(head);
  const handler = src.slice(a, src.indexOf('\n});', a) + 4);
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  const cases = { 'no wallet chosen': [async () => ({ wallet: null, openModal: async () => {} }), /^Connect your TON wallet/], 'the library does not load': [async () => { throw new Error('User cancelled'); }, /^Payment cancelled/] };
  for (const [name, [connect, says]] of Object.entries(cases)) {
    let go; const gate = new Promise(r => { go = r; });
    const w = form({ ...OFFER, max_lunc: '1000000000000' }, undefined, handler, { addrOf: () => 'terra1me', needTerms: async () => true, loadTonConnect: async () => { await gate; return connect(); }, buys: () => ({}), saveBuyOf(){}, drawBuys(){}, watchBuys(){}, load(){} });
    const f = w.f, total = w.sum(), btn = w.$('#gx-bb-pay');
    btn.on.click.call(btn); await flush();
    ok(name + ': while it runs the amount cannot be typed over and Pay is off', f.readOnly === true && !w.pay());
    // even a change that gets past the lock is answered at the end
    f.value = '1000'; f.on.input();
    ok('  nothing is redrawn meanwhile', w.sum() === total);
    go(); await flush();
    ok('  afterwards the total is the one of the amount in the field', w.sum() !== total && w.sum().includes('1,000 LUNC, no gas') && w.pay() && f.readOnly === false, w.sum());
    ok('  and the message stays', says.test(w.msg()), w.msg());
    for (const t of ['', '0', '12,345']) {
      let go2; const g2 = new Promise(r => { go2 = r; });
      const x = form(OFFER, undefined, handler, { addrOf: () => 'terra1me', needTerms: async () => true, loadTonConnect: async () => { await g2; return connect(); }, buys: () => ({}), saveBuyOf(){}, drawBuys(){}, watchBuys(){}, load(){} });
      const b = x.$('#gx-bb-pay'); b.on.click.call(b); await flush(); x.f.value = t; go2(); await flush();
      ok('  "' + t + '" in the field at the end: Pay off', !x.pay() && !!x.M.buyTerms().err, x.msg());
    }
  }
  const n = form(OFFER, undefined, handler, { addrOf: () => 'terra1me', needTerms: async () => false, loadTonConnect: async () => ({}), buys: () => ({}), load(){} });
  const b = n.$('#gx-bb-pay'); b.on.click.call(b); await flush();
  ok('the Terms not accepted: said, the form usable again', /Accept the Terms/.test(n.msg()) && n.pay() && !n.f.readOnly);
}
group('why a pair is paused, and where it is said (#128 and #130 reviews)');
{
  const lift = h => { const i = src.indexOf(h); let d = 0; for (let k = src.indexOf('{', i + h.length - 1); k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && !--d) return src.slice(i, k + 1); } };
  const M = pauseWords(), tax = "the chain's burn tax is now 100 bps but this service is set for 150; new offers and takes are paused until it is updated";
  const std = p => 'new ' + p + ' deals are paused for now; deals already started finish as usual';
  ok('the burn tax, on both pairs', ['GRAM', 'USDT'].every(p => /burn tax changed/.test(M.pausedMsg(tax, p))));
  ok('each switch\u2019s standard reason', ['GRAM', 'USDT'].every(p => M.pausedMsg(std(p), p) === 'New ' + p + ' swaps are paused for now. Swaps already started finish as usual. Nothing was paid.'));
  const own = M.pausedMsg('GRAM maintenance while reviewing burn tax');
  ok('the operator\u2019s words as written, also when they mention the tax', own === 'New GRAM swaps are paused: GRAM maintenance while reviewing burn tax. Nothing was paid.', own);
  const tr = await translator(SRC), say = (t, l) => { const d = parse('<p>x</p>'); d.texts[0].nodeValue = t; return tr(d, l).all()[0]; };
  for (const l of ['ru', 'fr', 'it', 'es', 'tr']) {
    const known = [tax, std('GRAM')].map(t => say(M.pausedMsg(t), l)).concat(say(M.pausedMsg(std('USDT'), 'USDT'), l));
    ok(l + ': the known reasons are translated whole', !known.some(t => /paused|Swaps|swaps|deals|Try again|Nothing/.test(t)), known.join(' | '));
    ok(l + ': the operator\u2019s words are kept inside a translated line', ['GRAM', 'USDT'].every(p => { const t = say(M.pausedMsg('bridge incident', p), l); return t.includes('bridge incident') && !/paused|Nothing/.test(t); }));
  }
  // the notice: written only by a read of the rules
  const said = {}, N = pauseWords((id, t, bad) => { said[id] = [t || '', !!bad]; });
  const rules = new Function('pairNotice', 'pinPolicy', 'let POLICY = null, POLICY_ERR = "", POLICY_AT = 0, HEARD = null;' + lift('function setPolicy(p, ask){') + '\nreturn setPolicy;')(N.pairNotice, p => { if (p.bad) throw new Error('Unknown fee address.'); return p; });
  rules({ paused: std('GRAM') });
  ok('a pause is said by the read of the rules', said['#gx-notice'].join() === 'New GRAM swaps are paused for now. Swaps already started finish as usual.,true', said['#gx-notice'].join());
  rules({}); ok('and goes when the Worker says trading is back', said['#gx-notice'].join() === ',false');
  rules({ bad: 1 }); ok('rules this wallet refuses are said there too', said['#gx-notice'].join() === 'Unknown fee address.,true');
  const all = ['gram.js', 'tron-buy.js', 'tron-swap.js'].map(f => fs.readFileSync(path.join(SRC, f), 'utf8'));
  ok('no message of a wallet, a balance or a step is written on a notice', !all.some(t => /say\('#(gx|tr)-notice'/.test(t)));
  ok('no screen decides from the words of a reason', !all.some(t => /burnTaxPause/.test(t)) && !/terra\.paused|terraPolicy\(\); if/.test(all[1] + all[2]));
  const html = fs.readFileSync(path.resolve(SRC, '../../index.html'), 'utf8');
  ok('both screens have their notice, above the status line', /id="gx-notice"><\/div>\s*<div class="gx-msg" id="gx-status"/.test(html) && /id="tr-notice"><\/div>\s*<div class="gx-msg" id="tr-status"/.test(html));
}
report();
