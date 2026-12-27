/* The way in: the first screen, creating a wallet, restoring one, watching an
   address. onboarding.js and boot.js do the work and hold the rules (what a
   weak PIN is, when a phrase is valid, when a button opens); this file is what
   makes the screens easy to fill in: one box per word, a PIN typed twice in
   one place, a look at the address before it is added.

   The phrase stays in #imp, as one line, where it always was. The boxes only
   write into it, and are emptied with it. */
import { amt, fmt, getJSON, LCD } from './chain.js';
import { deriveAddress } from './crypto.js';
import { dots, focusPin, PIN_LEN, weakPin } from './onboarding.js';
import { $, $$, bip39, buzz, libs, tap, tg } from './shell.js';

const press = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', e => { tap(); fn(e); }); };
const keep = e => e.preventDefault();        // a press that leaves the focus, and a phone's keyboard, where they are

/* ---------------- the language, on the first screen ---------------- */
press('#en-lang', () => $('#set-lang').click());
(function () {
  const from = $('#lang-cur'), to = $('#en-lang-cur');
  const copy = () => { to.textContent = from.textContent; };
  new MutationObserver(copy).observe(from, { childList: true, characterData: true, subtree: true });
  copy();
})();

/* ---------------- a PIN: its digits on request ---------------- */
const ROW = { p1: 'pinrow1', p2: 'pinrow2', ip1: 'pinrowI' };
const shown = {};
function digits(id){
  const v = $('#' + id).value;
  $$('#' + ROW[id] + ' .pindot').forEach((d, i) => { d.textContent = shown[id] ? v[i] || '' : ''; });
}
function show(id, on){
  shown[id] = on;
  const b = $('.en-show[data-for="' + id + '"]');
  b.setAttribute('aria-pressed', String(on));
  b.querySelector('span').textContent = on ? 'Hide PIN' : 'Show PIN';
  digits(id);
}
Object.keys(ROW).forEach(id => {
  $('#' + ROW[id]).setAttribute('data-no-i18n', '');
  $('#' + id).addEventListener('input', () => digits(id));
  const b = $('.en-show[data-for="' + id + '"]');
  b.addEventListener('pointerdown', keep);
  b.addEventListener('click', () => { tap(); show(id, !shown[id]); });
});

/* ---------------- a new PIN, twice in one place ---------------- */
function pinStage(two){
  $('#pinbox1').hidden = two; $('#pinbox2').hidden = !two;
}
function pinFresh(){
  ['p1', 'p2'].forEach(id => { $('#' + id).value = ''; dots(ROW[id], 0); show(id, false); });
  $('#mtxt').textContent = ''; $('#mmatch').textContent = '';
  $('#btn-setup').disabled = true;
  pinStage(false);
}
$('#p1').addEventListener('input', () => {
  const v = $('#p1').value;
  if (v.length !== PIN_LEN || weakPin(v)) return;
  show('p1', false); show('p2', false);
  pinStage(true);
  $('#p2').focus();
});
$('#p2').addEventListener('input', () => {
  const v = $('#p2').value;
  if (v.length !== PIN_LEN || v === $('#p1').value) return;
  // onboarding.js has said that they differ: the box is emptied for another try
  buzz('error');
  dots('pinrow2', PIN_LEN, true);
  setTimeout(() => { if ($('#p2').value === v) { $('#p2').value = ''; dots('pinrow2', 0); } }, 600);
});
press('#pin-again', () => { pinFresh(); focusPin('#p1'); });

/* ---------------- a phrase, a box per word ---------------- */
const grid = $('#en-grid'), imp = $('#imp');
let N = 12;
const cells = () => $$('#en-grid input');
const norm = s => String(s || '').toLowerCase().trim().replace(/\s+/g, ' ');
// words out of a paste: "1. anchor", line breaks, commas and tabs are fine
const wordsOf = s => (String(s || '').toLowerCase().normalize('NFKD').match(/[a-z]+/g) || []);
const listed = w => !bip39 || bip39.wordlist.includes(w);

function build(n, vals){
  N = n;
  grid.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const l = document.createElement('label'), k = document.createElement('i'), f = document.createElement('input');
    l.className = 'en-w'; k.textContent = i + 1; k.setAttribute('data-no-i18n', '');
    f.type = 'text'; f.value = (vals && vals[i]) || '';
    [['autocomplete', 'off'], ['autocapitalize', 'none'], ['autocorrect', 'off'], ['spellcheck', 'false'],
     ['enterkeyhint', 'next'], ['aria-label', 'Word ' + (i + 1)]].forEach(a => f.setAttribute(a[0], a[1]));
    l.append(k, f); grid.appendChild(l);
  }
  grid.classList.toggle('long', n > 12);
  $$('#en-count button').forEach(b => { const on = +b.dataset.n === n; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
}
const joined = () => cells().map(c => norm(c.value)).filter(Boolean).join(' ');

function paint(){
  const all = cells(), at = document.activeElement;
  let bad = null;
  all.forEach(c => {
    const w = norm(c.value);
    // a word still being typed is not wrong yet
    const typing = c === at && !!bip39 && bip39.wordlist.some(x => x.startsWith(w));
    const no = !!w && !listed(w) && !typing;
    c.parentElement.classList.toggle('bad', no);
    c.setAttribute('aria-invalid', String(no));
    if (no && !bad) bad = c;
  });
  $('#en-n').textContent = all.filter(c => norm(c.value)).length + ' of ' + N + ' words';
  hints(all, at, bad);
}
function chip(word, cell){
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = word; b.setAttribute('data-no-i18n', '');
  b.addEventListener('pointerdown', keep);
  b.addEventListener('click', () => { tap(); cell.value = word; changed(); next(cell); });
  return b;
}
function hints(all, at, bad){
  const box = $('#en-fix');
  box.innerHTML = '';
  if (!bip39) return;
  const w = all.includes(at) ? norm(at.value) : '';
  if (w.length > 1 && !listed(w)) {
    const m = bip39.wordlist.filter(x => x.startsWith(w)).slice(0, 4);
    if (m.length) { m.forEach(x => box.appendChild(chip(x, at))); return; }
  }
  if (!bad) return;
  const p = document.createElement('span');
  p.textContent = 'Word ' + (all.indexOf(bad) + 1) + ' is not in the word list';
  box.appendChild(p);
  near(norm(bad.value)).forEach(x => box.appendChild(chip(x, bad)));
}
// the listed words one or two letters away from what was typed
function near(w){
  const far = (a, b) => {
    let r = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const s = [i];
      for (let j = 1; j <= b.length; j++) s[j] = Math.min(r[j] + 1, s[j - 1] + 1, r[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      r = s;
    }
    return r[b.length];
  };
  return bip39.wordlist.filter(x => Math.abs(x.length - w.length) < 3).map(x => [far(w, x) + (x[0] === w[0] ? 0 : .5), x])
    .filter(x => x[0] <= 2).sort((a, b) => a[0] - b[0]).slice(0, 3).map(x => x[1]);
}
function changed(){
  imp.value = joined();
  imp.dispatchEvent(new Event('input'));      // boot.js checks the phrase
  paint();
}
function next(cell){
  const all = cells(), i = all.indexOf(cell);
  const to = all.slice(i + 1).find(c => !c.value) || all.find(c => !c.value);
  if (to) to.focus(); else cell.blur();
}
function put(words, from){
  // a whole phrase goes in from the first box, whichever one it was pasted into
  const whole = words.length === 12 || words.length === 24;
  const vals = whole ? [] : cells().map(c => c.value), at = whole ? 0 : from;
  words.slice(0, 24 - at).forEach((w, i) => { vals[at + i] = w; });
  build(whole ? words.length : vals.length > N ? 24 : N, vals);
  changed();
  const to = cells().find(c => !c.value);
  if (to) to.focus(); else if (document.activeElement) document.activeElement.blur();
}
grid.addEventListener('input', e => {
  const c = e.target, w = wordsOf(c.value);
  if (w.length > 1) { put(w, cells().indexOf(c)); return; }
  const done = /\s$/.test(c.value) && w.length === 1;
  // a keyboard left on another alphabet would look like a dead field
  const other = !w.length && /[^\x00-\x7f]/.test(c.value);
  c.value = w[0] || '';
  changed();
  if (other) say('#imptxt', 'The words are in English: switch the keyboard layout.');
  if (done) next(c);
});
// a paste with line breaks loses them in a one-line field: read it first
grid.addEventListener('paste', e => {
  const w = wordsOf(e.clipboardData && e.clipboardData.getData('text'));
  if (w.length < 2) return;
  e.preventDefault();
  put(w, cells().indexOf(e.target));
});
grid.addEventListener('keydown', e => {
  const all = cells(), i = all.indexOf(e.target);
  if (e.key === 'Enter') {
    e.preventDefault(); e.stopPropagation();
    if (!$('#btn-words').disabled) { $('#btn-words').click(); return; }
    // the only word that begins like this
    const w = norm(e.target.value), m = bip39 && w.length > 1 ? bip39.wordlist.filter(x => x.startsWith(w)) : [];
    if (m.length === 1) { e.target.value = m[0]; changed(); }
    if (e.target.value) next(e.target);
  } else if (e.key === 'Backspace' && !e.target.value && i > 0) { e.preventDefault(); all[i - 1].focus(); }
});
grid.addEventListener('focusin', paint);
grid.addEventListener('focusout', () => setTimeout(paint, 0));
// set from outside the boxes
imp.addEventListener('input', () => {
  const v = norm(imp.value);
  if (v === joined()) return;
  const w = v ? v.split(' ') : [];
  build(w.length > 12 ? 24 : 12, w);
  paint();
});
$('#en-count').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || +b.dataset.n === N) return;
  tap();
  build(+b.dataset.n, cells().map(c => c.value));
  changed();
});
async function clip(){ return navigator.clipboard.readText(); }
const NO_PASTE = 'Pasting from a button is not allowed here. Press and hold the field, then choose Paste.';
press('#en-paste', async () => {
  let t = '';
  try { t = await clip(); }
  catch (e) { say('#imptxt', NO_PASTE); cells()[0].focus(); return; }
  const w = wordsOf(t);
  if (w.length) put(w, 0); else say('#imptxt', 'There are no words in the clipboard.');
});
function say(sel, text, tone){ const t = $(sel); t.textContent = text; t.style.color = tone || 'var(--gold)'; }
function veil(on){
  grid.classList.toggle('veiled', on);
  $('#en-veil').setAttribute('aria-pressed', String(on));
  $('#en-veil span').textContent = on ? 'Show words' : 'Hide words';
}
press('#en-veil', () => veil(!grid.classList.contains('veiled')));

/* the phrase is right: the words leave the screen, the PIN comes, and the
   address says whether it is the wallet that was meant */
function stage(pin){
  $('#en-words').hidden = pin; $('#btn-words').hidden = pin;
  $('#en-ipin').hidden = !pin; $('#btn-import').hidden = !pin;
}
let ASKED = 0;
press('#btn-words', async () => {
  if ($('#btn-words').disabled) return;
  const n = ++ASKED, phrase = norm(imp.value);
  stage(true);
  say('#imptxt', '');
  $('#en-addr').textContent = '';
  focusPin('#ip1');
  try {
    await libs();
    const a = await deriveAddress(phrase);
    if (n === ASKED && !$('#en-ipin').hidden) $('#en-addr').textContent = a.slice(0, 12) + '\u2026' + a.slice(-6);
  } catch (e) { /* only a hint: Restore derives it again and says what is wrong */ }
});
press('#en-edit', () => { ASKED++; stage(false); imp.dispatchEvent(new Event('input')); });
$('#ip1').addEventListener('input', () => { if ($('#ip1').value.length < PIN_LEN) say('#imptxt', ''); });

/* ---------------- an address to watch ---------------- */
const wa = $('#wa'), peek = $('#wa-peek'), watchBtn = $('#btn-watch');
wa.addEventListener('input', () => {
  if (wordsOf(wa.value).length < 6 || !/\s/.test(wa.value.trim())) return;
  // a phrase in the wrong field does not stay on the screen
  wa.value = '';
  watchBtn.disabled = true;
  say('#watxt', 'That looks like a recovery phrase, so it was cleared. Only an address goes here.', 'var(--red)');
});
let PEEK = 0;
async function look(){
  const n = ++PEEK, a = norm(wa.value);
  peek.hidden = true;
  if (watchBtn.disabled || !a) return;
  try {
    const r = await getJSON(LCD + '/cosmos/bank/v1beta1/balances/' + a, 9000, 2);
    if (n !== PEEK || watchBtn.disabled) return;
    const l = r.balances || [], luna = l.find(x => x.denom === 'uluna'), more = l.length - (luna ? 1 : 0);
    $('#wa-lunc').textContent = fmt(amt(luna ? luna.amount : 0, 6)) + ' LUNC';
    $('#wa-more').textContent = more ? 'and other coins: ' + more : '';
    peek.hidden = false;
  } catch (e) { /* the address is fine without it */ }
}
wa.addEventListener('input', () => { PEEK++; peek.hidden = true; if (!watchBtn.disabled) look(); });
new MutationObserver(look).observe(watchBtn, { attributes: true, attributeFilter: ['disabled'] });
function address(text){
  const m = /terra1[02-9ac-hj-np-z]{38,58}/.exec(String(text || '').toLowerCase());
  wa.value = m ? m[0] : String(text || '').trim();
  wa.dispatchEvent(new Event('input'));
  return !!m;
}
press('#wa-paste', async () => {
  try { address(await clip()); }
  catch (e) { say('#watxt', NO_PASTE); wa.focus(); }
});
// Telegram has a scanner of its own; a browser has none that works everywhere
if (tg && tg.showScanQrPopup && tg.initData && tg.isVersionAtLeast && tg.isVersionAtLeast('6.4')) {
  $('#wa-qr').hidden = false;
  press('#wa-qr', () => { try { tg.showScanQrPopup({}, t => address(t)); } catch (e) { /* the field is still there */ } });
}

/* ---------------- the seed screen from a keyboard ---------------- */
['#veil', '#chk'].forEach(id => $(id).addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $(id).click(); }
}));

/* ---------------- nothing left behind ----------------
   With wipeForms (onboarding.js) when a wallet opens or locks, and already when
   one of these screens is left by Back. */
function clear(){
  ASKED++; PEEK++;
  imp.value = ''; build(12); veil(false); stage(false);
  $('#ip1').value = ''; dots('pinrowI', 0); show('ip1', false);
  ['#en-addr', '#en-fix', '#imptxt', '#watxt'].forEach(id => { $(id).textContent = ''; });
  $('#btn-words').disabled = true; $('#btn-import').disabled = true;
  wa.value = ''; peek.hidden = true; watchBtn.disabled = true;
  pinFresh();
  paint();
}
document.addEventListener('frontier:wallet', clear);
document.addEventListener('frontier:locked', clear);
$$('#st-setup .back, #st-import .back, #st-watch .back').forEach(b => b.addEventListener('click', clear));
build(12); paint();
// the word list, before the first word is typed
new MutationObserver(() => { if ($('#st-import').classList.contains('on')) libs().then(paint).catch(() => {}); })
  .observe($('#st-import'), { attributes: true, attributeFilter: ['class'] });
