/* Interface languages (i18n-dict.js, i18n.js): every language has every
   string, the tab labels fit the dock, and the page carries the hooks the
   module looks for. */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const ROOT = path.resolve(SRC, '..', '..');
const { LANGS, KEYS, ROWS, DICT, EXTRA } = await import(pathToFileURL(path.join(SRC, 'i18n-dict.js')).href);

group('the dictionary');
ok('six languages, English first', LANGS.length === 6 && LANGS[0].code === 'en');
ok('every language but English has a dictionary', LANGS.slice(1).every(l => DICT[l.code]));
for (const code in ROWS) {
  ok(code + ': one translation per string, none empty',
     ROWS[code].length === KEYS.length && ROWS[code].every(s => typeof s === 'string' && s.trim().length > 0));
  ok(code + ': tab labels fit the dock (9 characters at most)',
     KEYS.filter(k => k.slice(0, 5) === '@tab.').every(k => DICT[code][k].length <= 9));
}
ok('no key repeats', new Set(KEYS).size === KEYS.length);
// a placeholder by its name: "{n|день|дня|дней}" picks a word for {n}
const ph = s => Array.from(new Set((s.match(/\{\w+(\|[^}]*)?\}/g) || []).map(x => x.replace(/\|[^}]*/, '')))).sort().join();
ok('Staking and Governance: five translations per string, none empty',
   Object.keys(EXTRA).every(k => EXTRA[k].length === 5 && EXTRA[k].every(s => s.trim().length > 0)));
ok('every pattern keeps its placeholders in every language',
   Object.keys(EXTRA).every(k => EXTRA[k].every(s => ph(s) === ph(k.replace(/^[\w-]+\|/, '')))));

// DEC11 (team decision 21 Dec 2026): an automatic check that nothing is
// missing in any language. Beyond a translation for every key, every number,
// every asset and network name and every placeholder of the English text is
// in each translation: a text about money cannot lose or change a figure or
// a ticker in translation (a decimal comma counts as the same number).
// Numbers match exactly. Of the names, none may be lost: a translation may say
// one twice, or name the coin where the English says "it".
const MONEY = /\d+(?:[.,]\d+)?|\b(?:LUNC|USTC|USDT|GRAM|TON|TRX|PIN|Terra Classic|Tron)\b/g;
const tokensOf = s => (s.replace(/\{[^}]*\}/g, '').match(MONEY) || []).map(t => t.replace(',', '.'));
const isNum = t => /^\d/.test(t);
const sameMoney = (en, v) => {
  const a = tokensOf(en), b = tokensOf(v), nums = x => x.filter(isNum).sort().join(' ');
  return nums(a) === nums(b) && a.every(t => b.includes(t));
};
const drift = [];
for (const l of LANGS.slice(1)) for (const [k, v] of Object.entries(DICT[l.code])) {
  const en = k.startsWith('@') ? '' : k.replace(/^[\w-]+\|/, '');
  if (!en) continue;
  if (!sameMoney(en, v) || ph(en) !== ph(v)) drift.push(l.code + ': ' + JSON.stringify(en).slice(0, 70) + ' -> ' + JSON.stringify(v).slice(0, 70));
}
ok('DEC11: every number, ticker and placeholder of the English is in every translation', drift.length === 0, drift.slice(0, 8).join('\n'));
ok('DEC11: a lost or swapped ticker and a changed number are caught, a repeated name is not',
   !sameMoney('Send 5 LUNC', 'Envoyer 5 USTC') && !sameMoney('Send 5 LUNC', 'Envoyer 5') && !sameMoney('Send 5 LUNC', 'Envoyer 50 LUNC') &&
   sameMoney('It returns the LUNC', 'Les LUNC : ces LUNC reviennent'));
ok('DEC11: every language has every key, strings and patterns alike',
   LANGS.slice(1).every(l => Object.keys(DICT.ru).every(k => typeof DICT[l.code][k] === 'string' && DICT[l.code][k].trim())));

group('the page');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
ok('the five tabs are keyed', ['home', 'stake', 'vote', 'activity', 'settings'].every(t => html.includes('data-i18n="tab.' + t + '"')));
ok('Settings has the language row, the picker and its grid', ['id="set-lang"', 'id="lang-sheet"', 'id="lang-grid"', 'id="lang-cur"'].every(x => html.includes(x)));
ok('the rows other modules wire up are still there', ['id="set-wallets"', 'id="set-seed"', 'id="btn-lock"', 'id="btn-close"', 'id="btn-reset"', 'id="store-kind"'].every(x => html.includes(x)));
const app = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');
ok('app.js loads i18n.js', /import '\.\/i18n\.js(\?v=[0-9a-f]+)?';/.test(app));

group('Core assets');
const core = fs.readFileSync(path.join(SRC, 'core.js'), 'utf8');
ok('a cell is rewritten only when what this module would write changes (no repaint loop)',
   /const LAST = new WeakMap\(\)/.test(core) && /LAST\.get\(el\) !== html/.test(core) && !/el\.innerHTML !== html/.test(core));

group('patterns: the most specific wins (staking review in French)');
{
  const src = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
  const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const T = new Function('DICT', 'LANG', 'let PATS = [];\n' + cut('const scopeOf = k =>', 'function doPh(') + '\nbuildPats();\nreturn lookup;');
  const fr = T(DICT, 'fr');
  ok('the staking note is translated whole, not as "Staked {x}"',
    fr('Staked LUNC earns rewards and can be moved at any time. Taking it back out takes 21 days.') === 'Les LUNC stakés rapportent des récompenses et peuvent être déplacés à tout moment. Les retirer prend 21 jours.',
    fr('Staked LUNC earns rewards and can be moved at any time. Taking it back out takes 21 days.'));
  ok('"Staked {x}" still translates what it is for', fr('Staked 5 LUNC') === 'Staké 5 LUNC');
  ok('the review lines, in the staking review: action and commission',
    fr('Stake 5 000 LUNC', 'stake') === 'Staker 5 000 LUNC' && fr('2,5% of rewards', 'stake') === '2,5 % des récompenses' && fr('Commission', 'stake') === 'Commission');
  const ru = T(DICT, 'ru');
  ok('and in Russian', ru('Unstake 1 000 LUNC', 'stake') === 'Вывести 1 000 LUNC' && /^LUNC в стейке/.test(ru('Staked LUNC earns rewards and can be moved at any time. Taking it back out takes 21 days.')));

  group('#93 review: wallet names and memos stay as entered, Russian days');
  const es = T(DICT, 'es'), tr = T(DICT, 'tr'), it = T(DICT, 'it');
  ok('a wallet named Commission stays "Commission" outside the staking review (Spanish)', es('Commission') === null && es('Commission', 'stake') === 'Comisión');
  ok('a memo "Fee: 5% of rewards" is not rebuilt (Turkish)', tr('Fee: 5% of rewards') === null && tr('5% of rewards', 'stake') === 'ödüllerin %5\u2019i');
  ok('"Stake {n} LUNC" outside the review is not translated', it('Stake 5 LUNC') === null && it('Stake 5 LUNC', 'stake') === 'Metti in stake 5 LUNC');
  ok('global words still translate inside the scope', fr('Claim rewards', 'stake') === 'Réclamer les récompenses');
  ok('Russian staking note: "21 день"', ru('Staked LUNC earns rewards and can be moved at any time. Taking it back out takes 21 days.') === 'LUNC в стейке приносят награды, их можно перенести в любой момент. Вывод занимает 21 день.',
    ru('Staked LUNC earns rewards and can be moved at any time. Taking it back out takes 21 days.'));
  ok('Russian plural forms: 1 день, 3 дня, 5 дней, 11 дней, 22 дня',
    ['1 день', '3 дня', '5 дней', '11 дней', '22 дня'].every(x => ru('Unstaking takes ' + x.split(' ')[0] + ' days. Moving stake to another validator is instant.') === 'Вывод занимает ' + x + '. Перенос к другому валидатору мгновенный.'));
  ok('по 21 дню, из 21 дня', ru('21 days each') === 'по 21 дню' && /из 21 дня$/.test(ru('from X \u00b7 3 of 21 days')), ru('from X \u00b7 3 of 21 days'));
  ok('French keeps its own plural (no form slot)', fr('Staked LUNC earns rewards and can be moved at any time. Taking it back out takes 21 days.').endsWith('21 jours.'));
}

group('#93 review: the page marks what is typed by people');
{
  const stake = fs.readFileSync(path.join(SRC, 'stake.js'), 'utf8');
  const act = fs.readFileSync(path.join(SRC, 'activity.js'), 'utf8');
  const wl = fs.readFileSync(path.join(SRC, 'wallets.js'), 'utf8');
  const st = fs.readFileSync(path.join(SRC, 'storage.js'), 'utf8');
  const i18n = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
  ok('the staking review is the scope of its words', /class="p2p-lines" data-i18n-scope="stake"/.test(stake));
  ok('validator names and addresses in the review are verbatim', /VERBATIM = new Set\(\['Validator', 'Address', 'To address'\]\)/.test(stake) && /data-no-i18n/.test(stake));
  ok('the commission is written the language\u2019s way', /pct\(\(DATA\.byAddr\[f\.validator\] \|\| \{\}\)\.rate \* 100 \|\| 0\) \+ '% of rewards'/.test(stake) && /Intl\.NumberFormat\(currentLang\(\)/.test(stake));
  ok('a receipt\u2019s memo is verbatim', /row\('Memo', memo, '', true\)/.test(act));
  ok('wallet names are verbatim: header, list, unlock chips, unlock screen',
    /toggleAttribute\('data-no-i18n', !!w\.name\)/.test(wl) && (wl.match(/<span data-no-i18n>' \+ esc\(w\.name\)/g) || []).length === 2 && /n\.setAttribute\('data-no-i18n', ''\); n\.textContent = w\.name/.test(st));
  ok('marked text is skipped by the walker', /\[data-no-i18n\]/.test(i18n));
}
group('#93 review: switching languages on the page');
{
  const src = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
  const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  // a few elements: tag, attributes, parent; closest() for the selectors i18n.js uses
  const el = (tag, attrs, parent) => ({ tag, attrs: attrs || {}, parent,
    matches(sel){ return sel.split(',').some(x => { x = x.trim();
      if (x[0] === '[') return x.slice(1, -1) in this.attrs;
      if (x[0] === '.') return (this.attrs.class || '').split(' ').includes(x.slice(1));
      return x === this.tag; }); },
    closest(sel){ for (let e = this; e; e = e.parent) if (e.matches(sel)) return e; return null; },
    getAttribute(n){ return this.attrs[n]; } });
  const text = (v, parent) => ({ nodeValue: v, parentElement: parent });
  const body = el('body');
  const header = el('b', { 'data-no-i18n': '' }, body);                         // #wl-name with the wallet's own name
  const receipt = el('div', { class: 'tx-line' }, body);
  const memoKey = el('span', {}, receipt), memoVal = el('b', { 'data-no-i18n': '' }, receipt);
  const review = el('div', { class: 'p2p-lines', 'data-i18n-scope': 'stake' }, body);
  const line = el('div', { class: 'p2p-line' }, review);
  const comKey = el('span', {}, line), comVal = el('b', {}, line);
  const act = el('b', {}, el('div', {}, review));
  const nodes = { name: text('Commission', header), memoK: text('Memo', memoKey), memo: text('Fee: 5% of rewards', memoVal),
    comK: text('Commission', comKey), com: text('2,5% of rewards', comVal), act: text('Stake 5 000 LUNC', act) };
  const env = new Function('DICT', `let LANG = 'en', PATS = [];
    const SKIP = ${JSON.stringify(src.match(/const SKIP = '([^']+)'/)[1])};
    const ORIG = new WeakMap(), WROTE = new WeakMap();
    ${cut('const scopeOf = k =>', 'function doPh(')}
    ${cut('function doText(n){', 'function doKeyed(')}
    return { set: l => { LANG = l; buildPats(); }, doText };`)(DICT);
  const run = l => { env.set(l); Object.values(nodes).forEach(env.doText); };
  const got = () => Object.fromEntries(Object.entries(nodes).map(([k, n]) => [k, n.nodeValue]));
  for (const [l, com, comK, act] of [['es', '2,5% de las recompensas', 'Comisión', 'Hacer staking de 5 000 LUNC'],
                                     ['tr', 'ödüllerin %2,5’i', 'Komisyon', '5 000 LUNC stake et'],
                                     ['fr', '2,5 % des récompenses', 'Commission', 'Staker 5 000 LUNC'],
                                     ['ru', '2,5% от наград', 'Комиссия', 'Застейкать 5 000 LUNC']]) {
    run(l);
    const g = got();
    ok(l + ': the staking review translates', g.com === com && g.comK === comK && g.act === act, JSON.stringify(g));
    ok(l + ': the wallet name and the memo stay exactly as entered', g.name === 'Commission' && g.memo === 'Fee: 5% of rewards', JSON.stringify(g));
  }
  run('en');
  const g = got();
  ok('back to English: everything as written', g.com === '2,5% of rewards' && g.comK === 'Commission' && g.act === 'Stake 5 000 LUNC' && g.name === 'Commission' && g.memo === 'Fee: 5% of rewards', JSON.stringify(g));
}

report();
