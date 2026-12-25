/* The deal window: one place where a swap is followed, for the buyer and the
   seller, over any screen of the wallet.

   It only shows. The swap modules (tron-buy.js, tron-swap.js) keep the
   records, read the chains and sign; they tell this window what to show:

     document 'frontier:deals'      { side: 'buy' | 'sell', wallet, list: [view] }
     document 'frontier:deal-open'  { key }     cancelled (preventDefault) when it opened

   A view:
     key       'buy:<lock>' or 'sell:<lock>'
     tone      'n' going on | 'ok' done | 'warn' money coming back, or too late
     head      small line on top
     give, get { label, amount, sym }
     back      { amount, sym }: shown in the place of the two sides
     steps     names; step: how many are done (steps.length: all)
     title, text
     timer     { label, until (seconds) }
     rows      [[label, value]]
     note      something that needs reading (a problem), in full
     safe      what happens to the money if nothing happens
     action    { label, run, off, close }: the window stays under the PIN sheet,
               close: it goes first (the button leads to a screen)
     cards     keys of the notifications this view already says: taken away
     live      true: the strip at the bottom stays while the window is closed

   Closed, the window leaves a strip ("Swap in progress 28:40") that opens it
   again. Nothing is shown while the wallet is locked, and never a deal of
   another wallet. */
import { iconHTML, paintIcons } from './chain.js';
import { $, buzz, tap } from './shell.js';
import { dismiss } from './notify.js';

const VIEWS = { buy: [], sell: [] };
let OPEN = '';              // the key of the deal on screen
let READY = false, ADDR = '';
let LAST = '', FROM = null, WAS = '';

const all = () => ['buy', 'sell'].reduce((a, s) => a.concat(VIEWS[s].filter(v => !ADDR || v.wallet === ADDR)), []);
const find = k => all().find(v => v.key === k);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const sec = () => Math.floor(Date.now() / 1000);
// 28:40, or 5 h 03 min when it is long
function clock(s){
  if (!(s > 0)) return '0:00';
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), two = n => String(n).padStart(2, '0');
  return h ? h + ':' + two(m) + ':' + two(s % 60) : m + ':' + two(s % 60);
}

const RIFT = '<img class="dw-rift" src="assets/letters/spike.png" alt="">';
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
const SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>';
const sideHTML = (x, get) => '<div class="dw-side' + (get ? ' get' : '') + '"><span class="dw-oct"><i>' + iconHTML({ sym: x.sym }) + '</i></span>' +
  '<span class="dw-lab">' + esc(x.label) + '</span><b data-no-i18n>' + esc(x.amount) + '</b><em data-no-i18n>' + esc(x.sym) + '</em></div>';

function html(v){
  const hero = v.back
    ? '<div class="dw-back"><span class="dw-oct big"><i>' + BACK + '</i></span><b data-no-i18n>' + esc(v.back.amount) + ' ' + esc(v.back.sym) + '</b></div>'
    : '<div class="dw-pair">' + sideHTML(v.give) + RIFT + sideHTML(v.get, true) + '</div>';
  const steps = v.steps ? '<ol class="dw-steps">' + v.steps.map((n, k) =>
    '<li class="' + (k < v.step ? 'ok' : k === v.step ? 'now' : '') + '"' + (k === v.step ? ' aria-current="step"' : '') + '><i></i><span>' + esc(n) + '</span></li>').join('') + '</ol>' : '';
  return hero + steps +
    '<div class="dw-say"><h2 id="dw-title" tabindex="-1">' + esc(v.title) + '</h2><p>' + esc(v.text) + '</p></div>' +
    (v.timer ? '<div class="dw-timer" data-until="' + Number(v.timer.until) + '"><span>' + esc(v.timer.label) + '</span><b data-no-i18n></b></div>' : '') +
    (v.rows && v.rows.length ? '<dl class="dw-rows">' + v.rows.map(r => '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>').join('') + '</dl>' : '') +
    (v.note ? '<p class="dw-note">' + esc(v.note) + '</p>' : '') +
    (v.safe ? '<div class="dw-safe">' + SHIELD + '<p>' + esc(v.safe) + '</p></div>' : '');
}

function ticks(){
  document.querySelectorAll('#dw [data-until], #dw-pill [data-until]').forEach(el => {
    const left = Number(el.dataset.until) - sec(), b = el.querySelector('b');
    if (b) b.textContent = clock(left);
    el.hidden = left <= 0;
  });
}

function draw(){
  const box = $('#dw');
  if (!box) return;
  const v = OPEN && READY ? find(OPEN) : null;
  if (!v) { if (!box.hidden) hide(); pill(); return; }
  const body = $('#dw-body'), h = html(v);
  const key = v.key + '\n' + h;
  if (key !== LAST) {
    LAST = key;
    body.innerHTML = h;
    paintIcons(body);
  }
  $('#dw-in').className = 'dw-in t-' + v.tone;
  $('#dw-head').textContent = v.head;
  const a = $('#dw-act');
  a.hidden = !v.action;
  if (v.action) { a.textContent = v.action.label; a.disabled = !!v.action.off; }
  const c = $('#dw-min');
  c.textContent = v.live ? 'Hide' : 'Done';
  c.className = 'btn ' + (v.action || v.live ? 'dw-q' : 'solid');
  const mark = v.key + v.title;
  if (WAS && WAS !== mark && !v.live) buzz(v.tone === 'warn' ? 'warning' : 'success');
  WAS = mark;
  if (box.hidden) { box.hidden = false; const t = $('#dw-title'); if (t) t.focus({ preventScroll: true }); }
  // what this window says needs no card on top of it as well
  if (v.cards && v.cards.length) dismiss(v.cards, v.wallet);
  ticks();
  pill();
}
function hide(){
  $('#dw').hidden = true;
  OPEN = ''; LAST = ''; WAS = '';
  if (FROM && FROM.isConnected && !FROM.closest('[hidden]')) FROM.focus({ preventScroll: true });
  FROM = null;
}
function close(){ if (!OPEN) return; hide(); pill(); }

function pill(){
  const p = $('#dw-pill');
  if (!p) return;
  const live = all().filter(v => v.live);
  const show = READY && !OPEN && live.length > 0;
  p.hidden = !show;
  document.body.classList.toggle('has-deal', show);
  if (!show) return;
  // the one that needs an answer first, else the one that ends first
  const v = live.slice().sort((a, b) => (b.action ? 1 : 0) - (a.action ? 1 : 0) || ((a.timer || {}).until || 9e12) - ((b.timer || {}).until || 9e12))[0];
  const h = '<i class="dw-dot"></i><span>' + esc(live.length > 1 ? live.length + ' swaps in progress' : v.title) + '</span>' +
    (v.timer ? '<span class="dw-pt" data-until="' + Number(v.timer.until) + '"><b data-no-i18n></b></span>' : '');
  if (p.dataset.h !== h) { p.dataset.h = h; p.innerHTML = h; }
  p.dataset.key = v.key;
  p.classList.toggle('ask', !!v.action && !v.action.off);
  ticks();
}

function open(key){
  if (!READY || !find(key)) return false;
  if (!OPEN) FROM = document.activeElement;
  OPEN = key; LAST = ''; WAS = '';
  draw();
  return true;
}

document.addEventListener('frontier:deals', e => {
  const d = (e && e.detail) || {};
  if (!VIEWS[d.side]) return;
  VIEWS[d.side] = (d.list || []).map(v => Object.assign({ wallet: d.wallet }, v));
  draw();
});
document.addEventListener('frontier:deal-open', e => {
  if (e && e.detail && open(e.detail.key) && e.preventDefault) e.preventDefault();
});
document.addEventListener('frontier:wallet', e => {
  READY = true;
  const a = (e && e.detail && e.detail.addr) || ADDR;
  if (a !== ADDR) { ADDR = a; close(); }
  draw();
});
document.addEventListener('frontier:locked', () => { READY = false; close(); pill(); });

if ($('#dw')) {
  $('#dw-x').addEventListener('click', () => { tap(); close(); });
  $('#dw-min').addEventListener('click', () => { tap(); close(); });
  $('#dw').addEventListener('click', e => { if (e.target === $('#dw')) close(); });
  $('#dw-act').addEventListener('click', () => {
    const v = find(OPEN);
    if (!v || !v.action || v.action.off) return;
    tap();
    if (v.action.close) close();
    v.action.run();
  });
  $('#dw-pill').addEventListener('click', () => { tap(); open($('#dw-pill').dataset.key); });
  document.addEventListener('keydown', e => {
    if ($('#dw').hidden) return;
    // a sheet over the window (the PIN) has the keyboard
    if ([...document.querySelectorAll('.sw-sheet:not([hidden])')].some(s => s.id !== 'dw')) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const f = [...$('#dw-in').querySelectorAll('button:not([disabled])')].filter(x => x.getClientRects().length);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey ? i <= 0 : i < 0 || i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
  }, true);
  setInterval(ticks, 1000);
}

export { open, close, clock };
