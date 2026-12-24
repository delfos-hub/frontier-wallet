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

const SRC = path.resolve(process.argv[2] || 'assets/js');
const src = fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8');
const { formatRaw, parseAmount } = await import(pathToFileURL(path.join(SRC, 'amount.js')).href);
const box = src.slice(src.indexOf("let BUYING = null, PAYING = false;"), src.indexOf('const toHex = u =>'));
const human = src.slice(src.indexOf('function human(raw, dec){'), src.indexOf('\n}', src.indexOf('function human(raw, dec){')) + 2);
const LANGS = ['fr', 'it', 'ru', 'es', 'tr', 'en'];

function form(o, relayer = 'https://relayer.test'){
  const els = {}, page = { lang: 'en' };
  const $ = id => els[id] || (els[id] = { value: '', textContent: '', innerHTML: '', disabled: false, hidden: true, on: {},
    addEventListener(n, f){ this.on[n] = f; }, scrollIntoView(){}, classList: { toggle(){} } });
  const env = { $, document: { addEventListener: (n, f) => { page.heard = f; } }, currentLang: () => page.lang, formatRaw,
    toRaw: (t, d) => parseAmount(t, d, page.lang), say: (id, t) => { $(id).textContent = t || ''; }, gramFor: (l, p) => l * p / 1000000n, tipOf: () => 5000000n,
    dealErr: () => '', openErr: () => '', RESERVE_NANO: 100000000n, esc: x => x, feeTo: () => 'EQfee', shortAddr: x => x, relayerUrl: () => relayer };
  const M = new Function(...Object.keys(env), human + '\n' + box + '\nreturn { openBuy, quote, buyTerms, bbSay, paying: v => { PAYING = v; }, relangForm };')(...Object.values(env));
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
group('why GRAM is paused (GRAM_PAUSED, widgets#119)');
{
  const a = src.indexOf("const PAUSED_MSG ="), M = new Function(src.slice(a, src.indexOf('\n}', a) + 2) + '\nreturn { pausedMsg, burnTaxPause };')();
  const tax = "the chain's burn tax is now 100 bps but this service is set for 150; new offers and takes are paused until it is updated";
  ok('the burn tax, as before', /burn tax changed/.test(M.pausedMsg(tax)) && M.burnTaxPause(tax));
  const std = M.pausedMsg('new GRAM deals are paused for now; deals already started finish as usual');
  ok('the operator\u2019s switch: no word of a tax', std === 'New GRAM swaps are paused for now. Swaps already started finish as usual. Nothing was paid.' && !M.burnTaxPause(std));
  const own = M.pausedMsg('bridge incident.');
  ok('or the reason given', own === 'New GRAM swaps are paused: bridge incident. Nothing was paid.', own);
  const tr = await translator(SRC);
  for (const l of ['ru', 'fr', 'it', 'es', 'tr']) {
    const f = t => { const d = parse('<p>x</p>'); d.texts[0].nodeValue = t; return tr(d, l).all()[0]; };
    ok(l + ': both translated', !/swaps|paused|Nothing/.test(f(std) + f(own)) && f(own).includes('bridge incident'), f(std) + ' | ' + f(own));
  }
  for (const f of ['tron-buy.js', 'tron-swap.js']) ok(f + ': the GRAM switch does not stop USDT', /if \(burnTaxPause\((terra|p)\.paused\)\)/.test(fs.readFileSync(path.join(SRC, f), 'utf8')));
}
group('the notice stays on the screen (#128 review, Pablo)');
{
  // the shipped load(), on a Worker that is paused or not
  const lift = h => { const i = src.indexOf(h); let d = 0; for (let k = src.indexOf('{', i + h.length - 1); k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && !--d) return src.slice(i, k + 1); } };
  const pause = src.slice(src.indexOf('const PAUSED_MSG ='), src.indexOf('\n}', src.indexOf('const PAUSED_MSG =')) + 2);
  const open = async (paused, err = '') => {
    const said = [], el = {}, nop = () => {};
    const env = { say: (id, t, bad) => { if (id === '#gx-status') said.push([t || '', !!bad]); }, $: id => el[id] || (el[id] = { value: 'x' }), addrOf: () => 'terra1me', drawKnown: nop, showTon: nop, loadMarket: nop,
      askBook: () => 1, takeBook: nop, api: async p => (p === '/offers' ? { policy: { paused }, offers: [] } : { takes: [], stats: {} }), getJSON: async () => ({ balance: { amount: '5' } }), NET: { lcd: '' },
      takeTakes: nop, drawOffers: nop, drawBook: nop, drawBuys: nop, knownTakes: () => [], drawTakes: nop, dutyPaint: nop, tgStatus: nop, preview: nop, report_: nop, human: String, localStorage: { getItem: () => '' }, tonKey: () => 'k',
      TAKES_STATS: new Map(), showWaiting: () => [], alertTake: nop };
    const M = new Function(...Object.keys(env), 'let LOADING = false, LOAD_FOR = "", LOAD_GEN = 0, TAKES_ASK = 0, POLICY = null, POLICY_ERR = "", BAL, MY_LIVE, BOOK, TAKES; const setPolicy = p => { POLICY = p; POLICY_ERR = ' + JSON.stringify(err) + '; };\n' +
      pause + '\n' + lift('function idleText(){') + '\n' + lift('function idleStatus(){') + '\n' + lift('async function load(){') + '\nreturn { load, idleStatus };')(...Object.values(env));
    await M.load();
    return { last: said[said.length - 1], M, said };
  };
  const std = 'new GRAM deals are paused for now; deals already started finish as usual', tax = "the chain's burn tax is now 100 bps but this service is set for 150; new offers and takes are paused until it is updated";
  const a = await open(std), b = await open(tax), c = await open('bridge incident');
  ok('the operator\u2019s pause is what stays when the screen has loaded', a.last[0] === 'New GRAM swaps are paused for now. Swaps already started finish as usual.' && a.last[1], a.last[0]);
  ok('the burn tax too', /^Swaps are paused for now: .*Try again later\.$/.test(b.last[0]) && b.last[1], b.last[0]);
  ok('or the reason given', c.last[0] === 'New GRAM swaps are paused: bridge incident.', c.last[0]);
  a.M.idleStatus(); ok('a step that ends brings it back, not an empty line', a.said[a.said.length - 1][0] === a.last[0]);
  ok('rules this wallet refuses stay as well', (await open('', 'Unknown fee address.')).last.join() === 'Unknown fee address.,true');
  ok('nothing to say: empty', (await open('')).last.join() === ',false');
  ok('nothing on the GRAM screen clears the line any more', !/say\('#gx-status', ''/.test(src));
  const tr = await translator(SRC);
  for (const l of ['ru', 'fr', 'it', 'es', 'tr']) {
    const f = t => { const d = parse('<p>x</p>'); d.texts[0].nodeValue = t; return tr(d, l).all()[0]; };
    ok(l + ': the notice is translated', ![a, b, c].some(x => /paused|Swaps|Try again/.test(f(x.last[0]))), f(b.last[0]));
  }
  const ts = fs.readFileSync(path.join(SRC, 'tron-swap.js'), 'utf8');
  ok('the USDT screen says its pause as it opens too', /: book\.paused \? 'New USDT buys are paused: '/.test(ts) && /\|\| BAL_DOWN \|\| !!book\.paused\)/.test(ts));
}
report();
