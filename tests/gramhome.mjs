/* The GRAM card on Home: this wallet's own live offers get a line of their own,
   as on the Tron card, and the market figures stay for other sellers' offers
   (the ones this wallet can buy). The line is shown only for the wallet the
   book was read for, and gives way to a deal of that wallet.

   homeMine, mineNow and paintMarket are lifted from the shipped gram.js and run
   against a small stand-in page.

       node tests/gramhome.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const src = fs.readFileSync(path.resolve('assets/js/gram.js'), 'utf8');
const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
const lift = head => {
  const i = src.indexOf(head);
  if (i < 0) throw new Error('not found: ' + head);
  let d = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}' && --d === 0) return src.slice(i, j + 1);
  }
};
const A = 'terra1' + 'a'.repeat(38), B = 'terra1' + 'b'.repeat(38);

function page(){
  const els = {};
  const el = id => (els[id] = els[id] || { id, textContent: '', hidden: true,
    classList: (() => { const c = new Set(); return { toggle: (x, on) => (on ? c.add(x) : c.delete(x)), contains: x => c.has(x) }; })() });
  return el;
}
function make(){
  const el = page();
  let me = A;
  const body = 'let MINE_GRAM = { addr: \'\', list: [] };\n'
    + src.match(/const mineNow = [^\n]+\n/)[0]
    + lift('function homeMine(free){') + '\n' + lift('function paintMarket(m){')
    + '\nreturn { homeMine, paintMarket, mineNow, setMine: (addr, list) => { MINE_GRAM = { addr, list }; } };';
  const M = new Function('$', 'addrOf', 'human', body)(q => el(q.replace('#', '')), () => me, r => String(Number(r) / 1e6));
  return { M, el, use: a => { me = a; } };
}
const off = (maker, price, left) => ({ maker, price: String(price), live: true, remaining_lunc: String(left), total_lunc: String(left) });

group('the GRAM card: my offers apart from the market');
{
  const E = make();
  // the book read for A: two offers of A's (the market figures are painted from the others only)
  E.M.setMine(A, [off(A, 50_000_000_000, 20_000_000), off(A, 51_000_000_000, 5_000_000)]);
  E.M.homeMine(true);
  ok('my two offers get their own line', !E.el('xc-gram-mine').hidden && /^Your 2 offers are live$/.test(E.el('xc-gram-mine-t').textContent));
  ok('with what is left of them and my best price', /^25 LUNC at 1 GRAM = 20,000 LUNC/.test(E.el('xc-gram-mine-s').textContent), E.el('xc-gram-mine-s').textContent);
  E.M.paintMarket({ n: 0, price: '', size: '', time: '' });
  ok('no other seller: the pill says so, not "No offers yet"', E.el('xc-gram-live').textContent === 'No other offers');
  E.M.paintMarket({ n: 1, price: '1 GRAM = 19,000 LUNC', size: '', time: '' });
  ok('other sellers: they are what the pill counts', E.el('xc-gram-live').textContent === '1 offer live');
  E.M.homeMine(false);
  ok('a deal of mine running: the deal line instead', E.el('xc-gram-mine').hidden);
  E.M.homeMine(true);
  E.use(B);
  E.M.homeMine(true);
  ok('another wallet open: A’s line is not shown for B', E.el('xc-gram-mine').hidden);
  E.M.paintMarket({ n: 0 });
  ok('and B’s pill does not count A’s offers', E.el('xc-gram-live').textContent === 'No offers yet');
}
{
  const E = make();
  E.M.setMine(A, []);
  E.M.homeMine(true);
  ok('no offer of mine: no line', E.el('xc-gram-mine').hidden);
}

group('#100 review 2: the Sell read, older reads and expired offers');
function makeBook(store){
  const el = page();
  let me = A, t = Math.floor(Date.now() / 1000);
  const ls = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const body = 'let MINE_GRAM = { addr: \'\', list: [] };\n'
    + src.match(/const mineNow = [^\n]+\n/)[0] + lift('function homeMine(free){') + '\n'
    + src.slice(src.indexOf("const HOME_KEY = 'fw:gram:home:'"), src.indexOf('async function homeMarket'))
    + '\nreturn { takeBook, askBook, paintBook };';
  const M = new Function('$', 'addrOf', 'human', 'now', 'localStorage', 'NET', 'card', body)(
    q => el(q.replace('#', '')), () => me, r => String(Number(r) / 1e6), () => t, ls, { name: 'testnet' }, { hidden: false });
  el('xc-gram-deal').hidden = true;
  return { M, el, use: a => { me = a; }, at: x => { t = x; }, now: () => t };
}
const gbook = (...offers) => ({ offers, policy: {} });
const goff = (maker, exp) => ({ maker, price: '50000000000', live: true, remaining_lunc: '20000000', expires: exp });
{
  const store = new Map(), E = makeBook(store), exp = E.now() + 3600;
  E.M.takeBook(E.M.askBook(), gbook(goff(A, exp)));
  ok('A\u2019s offer on Home', !E.el('xc-gram-mine').hidden);
  // A cancels it; the Sell screen reads the book again: Home follows at once
  E.M.takeBook(E.M.askBook(), gbook());
  ok('after the cancel, Sell\u2019s read: Home no longer says my offer is live', E.el('xc-gram-mine').hidden && E.el('xc-gram-live').textContent === 'No offers yet');
  E.M.takeBook(E.M.askBook(), gbook(goff(A, exp)));
  ok('after a publish, Sell\u2019s read: the line is there at once', !E.el('xc-gram-mine').hidden && E.el('xc-gram-live').textContent === 'No other offers');
}
{
  const store = new Map(), E = makeBook(store), exp = E.now() + 3600;
  const homeAsk = E.M.askBook(), sellAsk = E.M.askBook();
  E.M.takeBook(sellAsk, gbook(goff(A, exp), goff(A, exp), goff(B, exp)));
  const took = E.M.takeBook(homeAsk, gbook());
  ok('an older answer arriving after a newer one is dropped', took === false && /Your 2 offers are live/.test(E.el('xc-gram-mine-t').textContent) && E.el('xc-gram-live').textContent === '1 offer live');
  ok('and the kept copy is the newer book', JSON.parse(store.get('fw:gram:home:testnet')).offers.length === 3);
}
{
  const store = new Map(), E = makeBook(store);
  E.M.takeBook(E.M.askBook(), gbook(goff(A, E.now() + 60), goff(B, E.now() + 60)));
  ok('while it lasts: my line', !E.el('xc-gram-mine').hidden);
  // a new visit a day later (less a minute), nothing read yet
  const E2 = makeBook(store); E2.at(E.now() + 86340);
  E2.M.paintBook();
  ok('reopened after the expiry: not shown as live, and not counted', E2.el('xc-gram-mine').hidden && E2.el('xc-gram-live').textContent === 'No offers yet');
  const old = new Map([['fw:gram:home:testnet', JSON.stringify({ at: E.now(), offers: [{ maker: A, price: '50000000000', remaining_lunc: '20000000' }] })]]);
  const E3 = makeBook(old);
  E3.M.paintBook();
  ok('a kept copy without expiries counts for nothing', E3.el('xc-gram-mine').hidden && E3.el('xc-gram-live').textContent === 'No offers yet');
  // the copy main keeps today: figures, no offers array (Pablo, #100)
  const pre = new Map([['fw:gram:home:testnet', JSON.stringify({ at: E.now(), n: 2, price: '1 GRAM = 19,000 LUNC', size: '', time: '' })]]);
  const E4 = makeBook(pre);
  E4.M.paintBook();
  ok('the copy from before #100 counts as no copy: dashes, not "No offers yet"', E4.el('xc-gram-live').hidden && E4.el('xc-gram-price').textContent === '\u2014');
}

group('wiring');
ok('the line is in index.html with its Open button to the Sell tab', /id="xc-gram-mine"[\s\S]{0,400}id="xc-gram-mine-go" data-tab="sell"/.test(html));
ok('the book is classified for the wallet open now: mine apart, the others to buy', /MINE_GRAM = \{ addr: me, list: all\.filter\(o => o\.maker === me\) \};/.test(src)
  && /offers = all\.filter\(o => o\.maker !== me\)/.test(src) && /paintMarket\(m\);\s*homeMine\(/.test(src));
ok('the Sell screen\u2019s book goes to Home, in the same order as Home\u2019s reads', /const bookAsk = askBook\(\);/.test(src) && /api\('\/offers'\)\.then\(b => \{ takeBook\(bookAsk, b\); return b; \}\)/.test(src));
ok('every homeDeal paints the line, hidden while a deal is shown', /box\.hidden = !d;\s*homeMine\(!d\);/.test(src));

report();
