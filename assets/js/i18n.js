/* i18n.js - interface language, Settings > Language.

   The pages are written in English. In another language every text node whose
   whole text (trimmed) is a key of i18n-dict.js is shown translated, including
   text the other modules render later: a MutationObserver translates what they
   add. The English stays remembered per node, so switching back restores it.
   Elements marked data-i18n="key" (the tab bar) are looked up by "@key".
   A key with {name} in it is a pattern for text built around numbers
   ("{a} of {b} voted"); the values are kept, and translated when they are
   keys themselves. Placeholders of text fields are translated the same way.
   Tooltips and aria-labels are translated from "attr|" keys alone.
   Text that must never change (phrases, hashes, inputs, code, wallet names,
   memos: anything marked data-no-i18n) is skipped.
   A key written "scope|text" is used only inside an element marked
   data-i18n-scope="scope" (the staking review): its words ("Commission",
   "{n}% of rewards") are not translated wherever else they happen to appear,
   such as a wallet named Commission or a memo (#93 review).
   A key written "part|text" is a value inside another text (a delay, the
   burn tax), and is used only there: "in 5 h 3 min", never on its own.
   Several sentences joined in one text are translated one by one, when every
   one of them is known; otherwise the whole text stays in English.
   A translation can pick a word by number: "{n} {n|день|дня|дней}" (Russian:
   one, few, many; elsewhere: one, other).

   The first choice follows Telegram's language when Frontier has it; after
   that the user's pick is kept on this device (fw:lang). */
import { $, ask, tap, tg } from './shell.js';
import { LANGS, DICT } from './i18n-dict.js';

const KEY = 'fw:lang';
const SKIP = 'script,style,code,textarea,input,select,[data-no-i18n],.sd-words,#seedgrid .word b,.slot-w,.chip[data-w],.dragghost,.tx-hash';
let LANG = 'en';
const ORIG = new WeakMap();   // text node -> its English text
const WROTE = new WeakMap();  // text node -> the text this module wrote into it

function pick(){
  let c = null;
  try { c = localStorage.getItem(KEY); } catch (e) {}
  if (c === 'en' || (c && DICT[c])) return c;
  const u = tg && tg.initDataUnsafe && tg.initDataUnsafe.user;
  const l = String((u && u.language_code) || navigator.language || 'en').slice(0, 2).toLowerCase();
  return DICT[l] ? l : 'en';
}

// patterns of the current language: [regex, translation, fixed length, scope]
let PATS = [];
const scopeOf = k => { const i = k.indexOf('|'); return i > 0 && /^[\w-]+$/.test(k.slice(0, i)) ? k.slice(0, i) : ''; };
function buildPats(){
  PATS = [];
  if (LANG === 'en') return;
  for (const k in DICT[LANG]) {
    if (k.indexOf('{') < 0 || k.charAt(0) === '@') continue;
    const sc = scopeOf(k), text = sc ? k.slice(sc.length + 1) : k;
    const src = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{(\w+)\\\}/g, '(?<$1>.+?)');
    try { PATS.push([new RegExp('^' + src + '$'), DICT[LANG][k], text.replace(/\{\w+\}/g, '').length, sc]); } catch (e) {}
  }
  // the pattern with the most fixed text first: "Staked {x}" also matches the
  // whole staking note, and used to win over the note's own sentence
  PATS.sort((a, b) => b[2] - a[2]);
}
// the form of a word for a number: Russian one / few / many, else one / other
function plural(v, forms){
  const m = /\d[\d\s\u00a0\u202f]*/.exec(String(v));
  const n = m ? Number(m[0].replace(/\D/g, '')) : NaN;
  if (LANG === 'ru' && forms.length >= 3) {
    const a = n % 10, b = n % 100;
    return a === 1 && b !== 11 ? forms[0] : a >= 2 && a <= 4 && (b < 12 || b > 14) ? forms[1] : forms[2];
  }
  return n === 1 ? forms[0] : forms[forms.length - 1];
}
function fill(tr, m, d){
  return tr.replace(/\{(\w+)(?:\|([^}]*))?\}/g, (x, n, forms) => {
    const v = m.groups[n];
    // {V}: a name somebody chose (a validator), put in as it is, whatever it says
    if (/^[A-Z]/.test(n)) return v;
    return forms ? plural(v, forms.split('|')) : (d[v] || part(v, d) || v);
  });
}
// a value that is itself a text: "part|" keys only, and a list joined with
// "; " when each of its items is one. Names, amounts and addresses are none.
function part(v, d){
  const one = x => {
    if (d['part|' + x]) return d['part|' + x];
    for (const p of PATS) { if (p[3] !== 'part') continue; const m = p[0].exec(x); if (m) return fill(p[1], m, d); }
    return null;
  };
  const all = String(v).split('; ').map(one);
  return all.every(Boolean) ? all.join('; ') : null;
}
// scope: the data-i18n-scope the text sits in; its own keys come first, and
// a scoped key is never used outside its scope
function lookup(key, scope){
  // sentence by sentence, the longest known run first; all or nothing
  const s = key.split(/(?<=[.!?…])\s+(?=[A-Z\u201c"])/);
  if (s.length < 2 || s.length > 12) return lookupOne(key, scope);
  // a pattern for the whole text comes first, unless one of its values would
  // swallow the next sentence and leave it in English
  const whole = lookupOne(key, scope, v => !/[.!?…]\s+[A-Z\u201c"]/.test(v));
  if (whole) return whole;
  const out = [];
  for (let i = 0; i < s.length;) {
    let j = s.length, t = null;
    // short patterns ("{x} out") would match a sentence nobody translated
    for (; j > i && !t; j--) t = lookupOne(s.slice(i, j).join(' '), scope, v => !/[.!?…]\s+[A-Z\u201c"]/.test(v), 12);
    if (!t) return lookupOne(key, scope, null, 12);
    out.push(t); i = j + 1;
  }
  return out.join(' ');
}
// fits: which captured values are accepted; min: the least fixed text a
// pattern must have
function lookupOne(key, scope, fits, min){
  const d = DICT[LANG];
  if (scope && d[scope + '|' + key]) return d[scope + '|' + key];
  if (d[key] && !scopeOf(key)) return d[key];
  for (const pass of scope ? [scope, ''] : ['']) {
    for (const p of PATS) {
      if (p[3] !== pass || (min && p[2] < min)) continue;
      const m = p[0].exec(key);
      if (m && (!fits || Object.values(m.groups).every(fits))) return fill(p[1], m, d);
    }
  }
  return null;
}

// the English is remembered per field, and read again when the app has written
// a new one: the bridge's recipient field asks for another address on another
// network, and used to go back to the first one here (A-F10)
const WROTE_PH = new WeakMap();
function doPh(el){
  const now = el.getAttribute('placeholder');
  if (!el.hasAttribute('data-en-ph') || now !== WROTE_PH.get(el)) el.setAttribute('data-en-ph', now);
  const en = el.getAttribute('data-en-ph');
  const sc = el.closest('[data-i18n-scope]');
  const t = (LANG !== 'en' && lookup(en, sc ? sc.getAttribute('data-i18n-scope') : '')) || en;
  WROTE_PH.set(el, t);
  if (now !== t) el.setAttribute('placeholder', t);
}

// tooltips and names for screen readers. Only an "attr|" key is used, so an
// address, an amount or an error text in one of them is left as it is. The
// values of a pattern stay as they are too. data-no-i18n protects the text of
// an element, not its tooltip: an address button still says "Copy address".
const ATTRS = ['title', 'aria-label'];
const WROTE_AT = new WeakMap();   // element -> { attribute: [its English, what this module wrote] }
function attrText(en){
  const d = DICT[LANG];
  if (d['attr|' + en]) return d['attr|' + en];
  for (const p of PATS) {
    if (p[3] !== 'attr') continue;
    const m = p[0].exec(en);
    if (m) return p[1].replace(/\{(\w+)\}/g, (x, n) => m.groups[n]);
  }
  return null;
}
function doAttr(el, name){
  const now = el.getAttribute(name), had = WROTE_AT.get(el) || {};
  if (!now) return;
  const en = had[name] && had[name][1] === now ? had[name][0] : now;
  const t = (LANG !== 'en' && attrText(en)) || en;
  if (t === en && !had[name]) return;
  had[name] = [en, t]; WROTE_AT.set(el, had);
  if (now !== t) el.setAttribute(name, t);
}

function doText(n){
  const p = n.parentElement;
  if (!p || p.closest(SKIP) || p.closest('[data-i18n]')) return;
  let src = n.nodeValue;
  if (WROTE.has(n)) {
    if (WROTE.get(n) === src) src = ORIG.get(n);           // still ours: start from the English
    else { WROTE.delete(n); ORIG.delete(n); }              // the app wrote new text into it
  }
  const raw = src.trim();
  if (!raw) return;
  // a sentence that wraps over two lines in index.html carries the line break
  // and indent in its text node; the dictionary has it on one line
  const key = raw.replace(/\s+/g, ' ');
  const sc = p.closest('[data-i18n-scope]');
  const tr = LANG !== 'en' && lookup(key, sc ? sc.getAttribute('data-i18n-scope') : '');
  if (tr) {
    const out = src.replace(raw, tr);
    ORIG.set(n, src); WROTE.set(n, out);
    if (n.nodeValue !== out) n.nodeValue = out;
  } else if (ORIG.has(n)) {
    ORIG.delete(n); WROTE.delete(n);
    if (n.nodeValue !== src) n.nodeValue = src;
  }
}

function doKeyed(el){
  if (!el.hasAttribute('data-en')) el.setAttribute('data-en', el.textContent);
  const t = (LANG !== 'en' && DICT[LANG]['@' + el.getAttribute('data-i18n')]) || el.getAttribute('data-en');
  if (el.textContent !== t) el.textContent = t;
}

function walk(root){
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1) return;
  if (root.matches('[data-i18n]')) doKeyed(root);
  root.querySelectorAll('[data-i18n]').forEach(doKeyed);
  if (root.hasAttribute('placeholder')) doPh(root);
  root.querySelectorAll('[placeholder]').forEach(doPh);
  for (const a of ATTRS) {
    if (root.hasAttribute(a)) doAttr(root, a);
    root.querySelectorAll('[' + a + ']').forEach(el => doAttr(el, a));
  }
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) doText(n);
}

const mo = new MutationObserver(list => {
  for (const m of list) {
    if (m.type === 'characterData') doText(m.target);
    else if (m.type === 'attributes') {
      if (m.attributeName !== 'placeholder') doAttr(m.target, m.attributeName);
      else if (m.target.hasAttribute('placeholder')) doPh(m.target);
    }
    else m.addedNodes.forEach(walk);
  }
});

// Flags for the picker: drawn here, because flag emoji do not render on Windows.
const FLAG = {
  en: '<rect width="60" height="40" fill="#012169"/><path d="M0 0l60 40M60 0L0 40" stroke="#fff" stroke-width="8"/><path d="M0 0l60 40M60 0L0 40" stroke="#C8102E" stroke-width="3"/><path d="M30 0v40M0 20h60" stroke="#fff" stroke-width="12"/><path d="M30 0v40M0 20h60" stroke="#C8102E" stroke-width="7"/>',
  ru: '<rect width="60" height="40" fill="#fff"/><rect y="13.3" width="60" height="13.4" fill="#0039A6"/><rect y="26.7" width="60" height="13.3" fill="#D52B1E"/>',
  fr: '<rect width="60" height="40" fill="#fff"/><rect width="20" height="40" fill="#002395"/><rect x="40" width="20" height="40" fill="#ED2939"/>',
  it: '<rect width="60" height="40" fill="#fff"/><rect width="20" height="40" fill="#009246"/><rect x="40" width="20" height="40" fill="#CE2B37"/>',
  es: '<rect width="60" height="40" fill="#AA151B"/><rect y="10" width="60" height="20" fill="#F1BF00"/>',
  tr: '<rect width="60" height="40" fill="#E30A17"/><circle cx="22" cy="20" r="10" fill="#fff"/><circle cx="24.6" cy="20" r="8" fill="#E30A17"/><polygon points="29.3,20.0 32.8,18.8 32.9,15.1 35.1,18.0 38.7,16.9 36.6,20.0 38.7,23.1 35.1,22.0 32.9,24.9 32.8,21.2" fill="#fff"/>',
};
const flag = (c, cls) => '<svg class="' + cls + '" viewBox="0 0 60 40" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' + (FLAG[c] || '') + '</svg>';

const meta = c => LANGS.filter(l => l.code === c)[0] || LANGS[0];

function paintRow(){
  const el = $('#lang-cur');
  if (el) el.innerHTML = flag(LANG, 'lg-dot') + '<span>' + meta(LANG).name + '</span>';
}
function paintGrid(){
  const g = $('#lang-grid');
  if (!g) return;
  g.innerHTML = LANGS.map(l =>
    '<button class="lg-tile" type="button" data-lang="' + l.code + '" lang="' + l.code + '" aria-pressed="' + (l.code === LANG) + '">' +
      flag(l.code, 'lg-flag') +
      '<svg class="lg-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>' +
      '<span class="lg-hello">' + l.hello + '</span>' +
      '<span class="lg-name">' + l.name + '</span>' +
      '<span class="lg-en">' + l.en + '</span>' +
    '</button>').join('');
  const note = $('#lang-note');
  if (note) note.hidden = LANG === 'en';
}

function apply(code){
  LANG = DICT[code] ? code : 'en';
  document.documentElement.lang = LANG;
  buildPats();
  mo.disconnect();
  walk(document.body);
  if (LANG !== 'en') mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder'].concat(ATTRS) });
  paintRow();
  paintGrid();
  document.dispatchEvent(new CustomEvent('frontier:lang', { detail: LANG }));
}

// for modules that build text in code: t('Paid')
function t(s){ return (LANG !== 'en' && lookup(s)) || s; }

// native confirm() and prompt() texts (shell.js ask): the dictionary's own
// entry only, its placeholders left for the caller to fill
ask.in = (s, scope) => (LANG !== 'en' && ((scope && DICT[LANG][scope + '|' + s]) || DICT[LANG][s])) || s;

const sheet = $('#lang-sheet');
const close = () => { if (sheet) sheet.hidden = true; };
const row = $('#set-lang');
if (row && sheet) row.addEventListener('click', () => { tap(); paintGrid(); sheet.hidden = false; });
const x = $('#lang-x');
if (x) x.addEventListener('click', close);
if (sheet) sheet.addEventListener('click', e => { if (e.target === sheet) close(); });
const grid = $('#lang-grid');
if (grid) grid.addEventListener('click', e => {
  const b = e.target.closest('.lg-tile');
  if (!b) return;
  tap();
  const c = b.getAttribute('data-lang');
  try { localStorage.setItem(KEY, c); } catch (e2) {}
  apply(c);
  setTimeout(close, 220);
});

apply(pick());

export { t, LANGS };
