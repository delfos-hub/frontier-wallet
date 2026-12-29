/* Interface languages (i18n-dict.js, i18n.js): every language has every
   string, the tab labels fit the dock, and the page carries the hooks the
   module looks for. */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';
import { parse, translator } from './minidom.mjs';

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

group('#121 review: the native questions follow the language');
{
  const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
  const sh = read('shell.js');
  const at = sh.indexOf('const ask = ');
  const ask = new Function(sh.slice(at, sh.indexOf(';\n', at) + 1) + '\nreturn ask;')();
  const Q = ['Remove all wallets from this device? You will need the recovery phrase for each wallet to restore it.',
    'Remove this wallet from this device? You will need its recovery phrase to restore it.', 'Name for this wallet', 'Stop watching {a}?',
    'Remove {a} from this device? You will need its recovery phrase to restore it.', 'Relayer address (https://...)'];
  ok('before i18n.js loads: English', ask(Q[0]) === Q[0] && ask(Q[3], { a: 'Send' }) === 'Stop watching Send?');
  ok('i18n.js gives it the dictionary', /ask\.in = \(s, scope\) => \(LANG !== 'en' && \(\(scope && DICT\[LANG\]\[scope \+ '\|' \+ s\]\) \|\| DICT\[LANG\]\[s\]\)\) \|\| s;/.test(read('i18n.js')));
  for (const l of LANGS.slice(1)) {
    ask.in = s => DICT[l.code][s] || s;
    ok(l.code + ': all six are translated', Q.every(q => DICT[l.code][q] && ask(q) !== q), Q.filter(q => !DICT[l.code][q]).join());
    ok(l.code + ': a wallet named "Send" or "$& {a}" keeps its name', ask(Q[4], { a: 'Send' }).includes('Send') && ask(Q[4], { a: '$& {a}' }).includes('$& {a}'));
    ok(l.code + ': one wallet and all wallets are two different questions', ask(Q[0]) !== ask(Q[1]));
  }
  // the real remove handler of wallets.js, up to the native dialog: what confirm() is given
  {
    const wl = read('wallets.js');
    const i = wl.indexOf("const rm = e.target.closest('[data-remove]');");
    const body = wl.slice(i, wl.indexOf('const was = ', i)) + 'return "went on"; }';
    const asked = async (lang, w) => {
      let got = null;
      ask.in = s => DICT[lang][s] || s;
      const e = { target: { closest: () => ({ dataset: { remove: w.id } }) } };
      const run = new (Object.getPrototypeOf(async () => {}).constructor)('e', 'wallets', 'ask', 'confirm', body);
      const after = await run(e, () => [w], ask, m => { got = m; return false; });
      return { got, stopped: after === undefined };
    };
    const watched = { id: 'w1', name: 'Mon compte', watch: true }, keyed = { id: 'w2', name: 'Send', watch: false };
    const a = await asked('fr', watched), b = await asked('fr', keyed);
    ok('French, a watched address: the dialog is in French, the name as entered', a.got === 'Arrêter de suivre Mon compte ?' && a.stopped, a.got);
    ok('French, a wallet with a key named "Send": in French, still "Send"', b.got === 'Retirer Send de cet appareil ? Vous aurez besoin de sa phrase de récupération pour le restaurer.' && b.stopped, b.got);
    for (const l of LANGS.slice(1)) {
      const x = await asked(l.code, { id: 'x', name: 'Close', watch: true }), y = await asked(l.code, { id: 'y', name: 'Close', watch: false });
      ok(l.code + ': both dialogs translated, a wallet named "Close" kept', x.got.includes('Close') && y.got.includes('Close') && !/Stop watching|recovery phrase/.test(x.got + y.got), x.got + ' | ' + y.got);
    }
  }
  // no native question left with a bare English text
  const bare = [];
  for (const f of fs.readdirSync(SRC).filter(f => f.endsWith('.js'))) for (const m of read(f).matchAll(/\b(?:confirm|prompt|alert)\(\s*['"`][^)]*/g)) bare.push(f + ': ' + m[0].slice(0, 60));
  ok('every confirm() and prompt() goes through ask()', bare.length === 0, bare.join('\n'));
  ok('the questions in the code are the dictionary\'s keys', Q.every(q => ['boot.js', 'wallets.js', 'gram.js'].some(f => read(f).includes("ask('" + q + "'"))));
}

group('Core assets');
const core = fs.readFileSync(path.join(SRC, 'core.js'), 'utf8');
ok('a cell is rewritten only when what this module would write changes (no repaint loop)',
   /const LAST = new WeakMap\(\)/.test(core) && /LAST\.get\(el\) !== html/.test(core) && !/el\.innerHTML !== html/.test(core));

group('22 Dec review, P1: values inside a text, and sentences joined in one');
{
  const src = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
  const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const T = l => new Function('DICT', 'LANG', 'let PATS = [];\n' + cut('const scopeOf = k =>', 'function doPh(') + '\nbuildPats();\nreturn lookup;')(DICT, l);
  const fr = T('fr'), ru = T('ru'), es = T('es');
  const is = (name, got, want) => ok(name, got === want, String(got));
  is('a delay inside a refund line', fr('The seller did not answer. Your GRAM can come back in 5 h 3 min.'), 'Le vendeur n’a pas répondu. Vous pouvez récupérer vos GRAM dans 5 h 3 min.');
  is('"now" there too', ru('The seller did not answer. Your USDT can come back now.'), 'Продавец не ответил. Вы можете вернуть USDT сейчас.');
  is('the burn tax inside a refund line', fr('If a buyer never claims, your LUNC comes back less the 1.5% burn tax the network takes on the way out.'),
    'Si l’acheteur ne récupère pas les LUNC, ils vous reviennent après déduction de la taxe de destruction de 1.5\u00a0% prélevée par le réseau à la sortie.');
  is('a sentence nobody translated is not caught by a short pattern', fr('Nothing was paid. The seller pulled 5 out'), null);
  for (const v of ['now', 'in 5 min', 'in 5 h 3 min', 'less the 1.5% burn tax the network takes on the way out'])
    ok('on its own "' + v + '" does not use its inner key', fr(v) !== DICT.fr['part|' + v] && !/^(dans|après)/.test(fr(v) || ''), fr(v));
  is('one day and several (Russian)', [1, 3, 30].map(n => ru('in ' + n + (n === 1 ? ' day' : ' days'))).join('|'), 'через 1 день|через 3 дня|через 30 дней');
  const both = fr('If it is not claimed, your USDT comes back after the Tron lock’s timeout (12:30). Nothing was paid.');
  ok('two known sentences are translated one by one', both && !/claimed|paid/.test(both) && both.endsWith('Aucun paiement effectué.'), both);
  is('one unknown sentence leaves the whole text in English', fr('Nothing has been sent yet. Zorblax quux.'), null);
  const two = es('This buy changed since you saw it: the relayer’s network fee is now 13 TRX (it was 10); the Tron energy price rose from 100 to 101 sun per unit. Check the new total above and press Pay again. Nothing was paid.');
  ok('several changes in one review line', two && two.includes('(antes 10); el precio de la energía en Tron subió de 100 a 101 sun') && !/network fee|energy price|Check/.test(two), two);
  // the recovery sentences of #119, joined the way gram.js and tron-buy.js join them
  const D = '12/24/2026, 1:30:00 PM', gram = ' your GRAM comes back after the TON lock ends (' + D + ')', usdt = ' your USDT comes back after the Tron lock ends (' + D + ')';
  const watch = 'This wallet is watch-only here and cannot sign the claim. To claim the LUNC, import its recovery phrase on this device before ' + D + '.';
  const soon = 'The seller’s lock ends too soon to claim the LUNC safely, so nothing is claimed and the secret stays here.';
  const said = [watch + ' Otherwise' + gram + '.', watch + ' Otherwise' + usdt + '.',
    soon + ' Your' + gram.slice(5) + ': Frontier then shows “Get my GRAM back”.', soon + ' Your' + usdt.slice(5) + ': Frontier then shows “Get my USDT back”.',
    'The relayer is not reachable at https://relayer.example.net. Frontier keeps trying. It is too late to claim the LUNC yourself safely. If it is not claimed,' + gram + '.',
    'The relayer is not reachable; Frontier keeps trying. If it stays down, claim the LUNC yourself when the button appears.',
    'The relayer is not reachable; Frontier keeps trying. ' + watch + ' If it is not claimed,' + usdt + '.',
    'The relayer kept the secret back: a lock is too close to its end to claim safely. Claim the LUNC yourself now.',
    'The seller’s lock ends too soon for the relayer to claim in time. The secret stays here: claim the LUNC yourself now.'];
  // the list above against the code: every fixed sentence of the late-claim texts, from both files
  const texts = ['gram', 'tron-buy'].flatMap(f => { const c = fs.readFileSync(path.join(SRC, f + '.js'), 'utf8').replace(/\\u2019/g, '’').replace(/\\u201c/g, '“').replace(/\\u201d/g, '”');
    const from = c.indexOf('const watchClaimText'), at = c.indexOf('function problemOf(');
    return [...c.slice(from, at).matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map(m => m[1].trim()).filter(x => /^[A-Z].{25,}/.test(x)); });
  ok('the late-claim texts are found in both files', texts.length >= 10 && texts.some(x => x.startsWith('The relayer kept the secret back')), String(texts.length));
  const listed = said.join(' | ') + ' | The seller’s lock could not be read just now, so this still needs confirmation. Frontier reads it again in a few seconds.';
  const missing = texts.filter(x => !x.split(/(?<=[.!?]) /).every(q => listed.includes(q.replace(/[.:(]*$/, ''))));
  ok('and each of them is in this test', !missing.length, missing.join('\n'));
  for (const l of LANGS.slice(1)) {
    const f = T(l.code), left = said.filter(x => { const t = f(x); return !t || /\b(claim|lock|seller|back|yourself|shows|keeps)\b/.test(t) || (x.includes(D) && !t.includes(D)); });
    ok(l.code + ': the late, watch-only and relayer-down sentences are translated whole', left.length === 0, left.map(x => x + ' => ' + f(x)).join('\n'));
  }
  is('a word slot of the recovery check', ru('Word 7', 'seed'), 'Слово №7');
  is('"Word 7" anywhere else is left alone', ru('Word 7'), null);
  ok('the recovery words given by the seed screen', LANGS.slice(1).every(l => T(l.code)('These 24 words give access to your wallet. Write them down in order. Anyone who knows them can transfer your funds.')));
  // every English source text reworded by the review is still the one in the code
  const code = ['boot', 'tron-buy', 'tx', 'activity', 'swap', 'wallets', 'onboarding', 'gov'].map(f => fs.readFileSync(path.join(SRC, f + '.js'), 'utf8')).join('\n');
  for (const k of ['Remove all wallets from this device? You will need the recovery phrase for each wallet to restore it.', 'Approval and lock',
    'Above about {a}, the estimated price impact in this pool exceeds 1%.', 'LUNC locked for sale in exchange for GRAM', 'The node did not respond. It may already have accepted the transfer.'])
    ok('in the code and in the dictionary: ' + k.slice(0, 40), code.includes(k) && EXTRA[k]);
  const page = html.replace(/&rsquo;/g, '’');
  for (const k of Object.keys(EXTRA).filter(k => /^(If the swap is refunded, you get|If more spending|Once the buyer locks|If the seller does not respond|Anyone who knows these|These words give)/.test(k)))
    ok('on the page and in the dictionary: ' + k.slice(0, 40), page.includes(k));
}

group('22 Dec review, Android P1: a field hint follows what the app writes (A-F10)');
{
  const src = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
  const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const env = new Function('DICT', `let LANG = 'en', PATS = [];
    ${cut('const scopeOf = k =>', 'function doPh(')}
    ${cut('function doPh(', 'function doText(n){')}
    return { set: l => { LANG = l; buildPats(); }, doPh };`)(DICT);
  const HINT = { evm: s => '0x… address on ' + s, sol: 'Solana address' };
  const nets = { ETH: HINT.evm('ETH'), BSC: HINT.evm('BSC'), Solana: HINT.sol };
  const want = (l, n) => l === 'en' ? nets[n] : n === 'Solana' ? DICT[l]['bridge|Solana address'] : DICT[l]['bridge|0x… address on {a}'].replace('{a}', n);
  const wrong = [];
  let tried = 0;
  for (const a of LANGS.map(l => l.code)) for (const b of LANGS.map(l => l.code)) for (const n of ['BSC', 'Solana', 'ETH']) {
    if (a === b) continue;
    tried++;
    const at = {};
    const el = { hasAttribute: k => k in at, getAttribute: k => at[k], setAttribute: (k, v) => { at[k] = v; }, closest: () => ({ getAttribute: () => 'bridge' }) };
    // drawn for Ethereum before the language is applied, then the network is
    // picked, then the language changes in Settings
    at.placeholder = nets.ETH; env.set(a); env.doPh(el);
    at.placeholder = nets[n]; env.doPh(el);
    if (at.placeholder !== want(a, n)) wrong.push(a + ' ' + n + ': ' + at.placeholder);
    env.set(b); env.doPh(el);
    if (at.placeholder !== want(b, n)) wrong.push(a + '>' + b + ' ' + n + ': ' + at.placeholder);
  }
  ok('all ' + tried + ' changes of language, on three networks', tried === 90 && wrong.length === 0, wrong.slice(0, 5).join('\n'));
  ok('a hint written while the page is open is seen', /attributes: true, attributeFilter: \['placeholder'\]\.concat\(ATTRS\)/.test(src));
  ok('the bridge texts are used in the bridge only', /id="st-bridge" data-i18n-scope="bridge"/.test(html) && !DICT.fr['Token'] && !DICT.fr['Bridge']);
  const sh = fs.readFileSync(path.join(SRC, 'shell.js'), 'utf8'), at = sh.indexOf('const ask = ');
  const ask = new Function(sh.slice(at, sh.indexOf(';\n', at) + 1) + '\nreturn ask;')();
  ask.in = (s, scope) => (scope && DICT.fr[scope + '|' + s]) || DICT.fr[s] || s;
  ok('the send button and what the recipient gets, a symbol left as it is',
    ask('Send {a} {b}', { a: '5', b: 'Send' }, 'send') === 'Envoyer 5 Send' && /^4,975\sLUNC \(taxe de destruction de 0,5\s%\)$/.test(ask('{a} {b} ({c}% burn tax)', { a: '4,975', b: 'LUNC', c: '0,5' })),
    ask('{a} {b} ({c}% burn tax)', { a: '4,975', b: 'LUNC', c: '0,5' }));
  ok('a sentence starting with "Send" is not taken for the button', !DICT.fr['Send {a} {b}']);
}

group('22 Dec review: tooltips and names for screen readers (A-F16)');
{
  const src = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
  const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const env = new Function('DICT', `let LANG = 'en', PATS = [];
    ${cut('const scopeOf = k =>', 'function doPh(')}
    ${cut('const ATTRS =', 'function doText(n){')}
    return { set: l => { LANG = l; buildPats(); }, doAttr };`)(DICT);
  const el = at => ({ at, getAttribute: k => at[k], setAttribute: (k, v) => { at[k] = v; } });
  // every fixed one in the page and in the code has its key
  const NOT = ['Frontier'];
  const lits = new Set([...html.matchAll(/\s(?:title|aria-label)="([^"]+)"/g)].map(m => m[1]));
  for (const f of fs.readdirSync(SRC).filter(f => /\.js$/.test(f) && !/^i18n/.test(f))) {
    const c = fs.readFileSync(path.join(SRC, f), 'utf8');
    for (const m of c.matchAll(/\s(?:title|aria-label)="([^"'$]+)"/g)) lits.add(m[1]);
    for (const m of c.matchAll(/(?:\b(?!out\b)\w+\.title = (?:on \? )?|setAttribute\('(?:title|aria-label)', )'([^']+)'(?: : '([^']+)')?/g)) { lits.add(m[1]); if (m[2]) lits.add(m[2]); }
  }
  const missing = [...lits].filter(k => !NOT.includes(k) && LANGS.slice(1).some(l => !DICT[l.code]['attr|' + k]));
  ok('all ' + lits.size + ' fixed tooltips and labels have a key in every language', lits.size > 30 && missing.length === 0, missing.join(' | '));
  const b = el({ title: 'Copy address', 'aria-label': 'Copy address' });
  env.set('fr'); env.doAttr(b, 'title'); env.doAttr(b, 'aria-label'); env.doAttr(b, 'title');
  ok('French, and a second pass changes nothing', b.at.title === 'Copier l’adresse' && b.at['aria-label'] === 'Copier l’adresse', JSON.stringify(b.at));
  env.set('ru'); env.doAttr(b, 'title');
  ok('from French to Russian, through the English', b.at.title === 'Копировать адрес', b.at.title);
  const star = el({ title: 'Add to favorites' }); env.doAttr(star, 'title'); star.at.title = 'Remove from favorites'; env.doAttr(star, 'title');
  ok('a tooltip the app changes is translated again', star.at.title === 'Убрать из избранного', star.at.title);
  env.set('en'); env.doAttr(b, 'title'); env.doAttr(star, 'title');
  ok('back to English', b.at.title === 'Copy address' && star.at.title === 'Remove from favorites');
  env.set('fr');
  const same = ['Send', 'Commission', 'terra1abc', '5 LUNC', 'Unexpected token } in JSON', 'Close to the sun'].filter(v => { const e = el({ title: v }); env.doAttr(e, 'title'); return e.at.title !== v; });
  ok('a name, an address, an amount or an error in a tooltip is left alone', same.length === 0, same.join());
  const day = el({ title: '12 mars: 5 in / 3 out' }), tx = el({ title: 'Transaction Close' }); env.doAttr(day, 'title'); env.doAttr(tx, 'title');
  ok('the day of the chart, and the value of a pattern as it is', /^12 mars\s· entrées 5 \/ sorties 3$/.test(day.at.title) && tx.at.title === 'Transaction Close', day.at.title + ' | ' + tx.at.title);
}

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
group('#123 review: a validator keeps its name on every staking screen, in every language');
{
  const src = fs.readFileSync(path.join(SRC, 'stake.js'), 'utf8').replace(/^import [\s\S]*?;\s*$/mg, '').replace(/^export \{[^}]*\};\s*$/mg, '');
  // names that are also words of the interface, none of them on these screens
  const NAMES = ['Send', 'Swap', 'Settings'];
  const vals = NAMES.map((name, i) => ({ addr: 'terravaloper1' + String(i).repeat(38), name, rate: 0.05, tokens: BigInt(9 - i) * 10n ** 12n, jailed: false, bonded: true, ident: '' }));
  const els = {};
  const el = id => els[id] = els[id] || { id, innerHTML: '', textContent: '', value: '', hidden: false, dataset: {}, style: {}, addEventListener(){}, focus(){}, blur(){},
    classList: { add(){}, remove(){}, toggle(){}, contains: () => false }, querySelectorAll: () => [], querySelector: () => null, getAttribute: () => null };
  const doc = { documentElement: { lang: 'en', classList: { contains: () => false } }, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, addEventListener(){}, body: el('body') };
  const { formatRaw } = await import(pathToFileURL(path.join(SRC, 'amount.js')).href);
  const deps = { LCD: '', amt: (r, d) => Number(r) / 10 ** d, fmt: n => String(n), getJSON: async () => ({}), prices: async () => ({}), $: s => el(s.slice(1)), buzz(){}, S: { ADDR: 'terra1me' },
    luncRaw: () => 5e9, refreshBalances(){}, dryRunStake: async () => ({}), sendStake: async () => ({}), toRaw: x => x, currentLang: () => 'en', formatRaw, document: doc,
    IntersectionObserver: class { observe(){} disconnect(){} }, MutationObserver: class { observe(){} disconnect(){} }, setTimeout: () => 0, fetch: async () => { throw new Error('no fetch'); }, localStorage: { getItem: () => null, setItem(){} }, navigator: {}, window: { addEventListener(){} } };
  const M = new Function(...Object.keys(deps), src + '\nreturn { draw, startPick, startAmount, set: d => { DATA = d; } };')(...Object.values(deps));
  const byAddr = Object.fromEntries(vals.map(v => [v.addr, v]));
  const mine = { dels: vals.map(v => ({ val: v.addr, amount: 5000000n, reward: 2000000n })), unbonding: vals.map(v => ({ val: v.addr, amount: 1000000n, at: new Date(Date.now() + 18 * 86400000) })), vals, byAddr, bondedTotal: 10n ** 14n, restakeOk: true };
  const tr = await translator(SRC);
  const screens = {};
  M.set(mine); M.draw(); screens['your validators and what is unstaking'] = [el('stk-body').innerHTML, 6];
  M.set(Object.assign({}, mine, { dels: [], unbonding: [] })); M.draw(); screens['popular validators'] = [el('stk-body').innerHTML, 3];
  M.set(mine); M.startPick('delegate'); await new Promise(r => setImmediate(r)); screens['the validator list'] = [el('stk-vals').innerHTML, 3];
  M.startAmount({ kind: 'redelegate', from: vals[0].addr, to: vals[1].addr });
  const sheet = Object.values(els).find(e => /p2p-line/.test(e.innerHTML)); screens['the amount step'] = [sheet ? sheet.innerHTML : '', 1];
  for (const [name, [html, n]] of Object.entries(screens)) {
    // the same page through every language, then back to English
    const page = parse(html), en = page.all(), at = en.map((t, i) => i).filter(i => NAMES.some(x => en[i].includes(x)));
    for (const lang of ['ru', 'fr', 'it', 'es', 'tr']) {
      const got = tr(page, lang).all(), lost = at.filter(i => !NAMES.every(x => !en[i].includes(x) || got[i].includes(x))).map(i => en[i] + ' => ' + got[i]);
      ok(lang + ', ' + name + ': the names stay', at.length === n && !lost.length, at.length + ' ' + JSON.stringify(lost));
    }
    ok('the language changed five times, then English: ' + name + ' as written', JSON.stringify(tr(page, 'en').all()) === JSON.stringify(en));
  }
  const line = parse('<small>from Send \u00b7 3 of 21 days</small>');
  ok('the unstaking line: its words are translated, the name is not', tr(line, 'fr').all()[0] === 'de Send \u00b7 3 sur 21 jours', line.all()[0]);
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

group('W-F01: recovery words are shown as they are, in every language');
{
  const { wordlist } = await import(pathToFileURL(path.join(ROOT, 'vendor', 'crypto.js')).href);
  const seed = new Set(wordlist);
  const both = LANGS.slice(1).flatMap(l => Object.keys(DICT[l.code])).filter(k => seed.has(k));
  ok('the case is real: some seed words are dictionary keys too', seed.size === 2048 && both.includes('cancel') && both.includes('change') && both.includes('close'), Array.from(new Set(both)).join());
  // every place onboarding.js writes a seed word: the grid, the filled slot, the chips, the dragged copy
  const onb = fs.readFileSync(path.join(SRC, 'onboarding.js'), 'utf8');
  ok('the phrase grid is marked', onb.includes("'</i><b data-no-i18n>' + w + '</b></div>'"));
  ok('the filled slot is marked', onb.includes('<span class="slot-w" data-no-i18n></span>'));
  ok('the chips are marked', /<div class="chip" data-no-i18n data-w="' \+ w \+ '">' \+ w \+ '<\/div>/.test(onb));
  ok('the dragged copy is marked before it is in the page',
     onb.indexOf("ghost.setAttribute('data-no-i18n', '')") > 0 && onb.indexOf("ghost.setAttribute('data-no-i18n', '')") < onb.indexOf('document.body.appendChild(ghost)'));
  // and i18n.js skips them by itself, should a mark be lost in a rewrite
  const skip = /const SKIP = '([^']+)'/.exec(fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8'))[1].split(',');
  ok('i18n.js skips them too, and the words in Settings', ['[data-no-i18n]', '.sd-words', '#seedgrid .word b', '.slot-w', '.chip[data-w]', '.dragghost'].every(x => skip.includes(x)), skip.join());
}

{
  group('#140 review: the time being checked, the whole paragraph as the screens write it');
  const tr = await translator(SRC), C = 'Checking how much time is left\u2026';
  const T3 = ['The seller locked your LUNC and this wallet checked it \u2713. ' + C + ' The seller\u2019s lock ends at 18:05.', 'The seller did not answer. ' + C, 'The LUNC was not claimed in time. ' + C];
  const { UNSURE_TEXT, ALONE_TEXT, heldText, deviceNow } = await import('../assets/js/clock.js');
  // a claim that is held: why, and the time left to try again (issue 141, #142 review)
  for (const l of LANGS.slice(1)) for (const why of [UNSURE_TEXT, ALONE_TEXT, /const TIME_UNREAD = '([^']+)'/.exec(fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8'))[1].replace('\\u2019', '\u2019') + '.']) for (const s of [131, 41, -5, 7565]) {
    const t = heldText(why, deviceNow() + s), out = tr(parse('<p>' + t[0].toUpperCase() + t.slice(1) + '</p>'), l.code).all().join(' ');
    ok(l.code + ': a claim held, ' + s + ' s: all of it translated, the time kept', !/This device|could not|was signed|second chain|Try again|about|left to|chain\u2019s/.test(out) && (s < 0 || new RegExp(s > 7000 ? '2\\D+[56]' : s > 60 ? '2\\D+1[01]' : '4[01]').test(out)), t + ' => ' + out);
  }
  const over = /const NOT_OVER = '([^']+)'/.exec(fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8'))[1].replace('\\u2019', '\u2019');
  for (const l of LANGS.slice(1)) for (const t of [over, 'Refund: ' + over]) {
    const out = tr(parse('<p>' + t + '</p>'), l.code).all().join(' ');
    ok(l.code + ': a refund before the end, translated (#140 review 6)', !/has not ended|nothing was|Try again/.test(out), out);
  }
  for (const l of LANGS.slice(1)) {
    const left = T3.filter(t => { const out = tr(parse('<p>' + t + '</p>'), l.code).all().join(' '); return /Checking|seller|lock ends|LUNC was/.test(out) || (t.includes('18:05') && !out.includes('18:05')); });
    ok(l.code + ': all of it is translated, the end time kept', !left.length, left.join(' | '));
  }
}

report();
