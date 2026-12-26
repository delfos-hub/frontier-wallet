/* Wallet-wide notifications: one pop-up card at a time, a chime, a
   vibration in Telegram. Any module can raise one (the P2P watcher, the
   GRAM swap, later anything else); the card shows over every screen.

     notify({ key, kind, theme, live, icon, label, title, text, valid, actions })
       kind     'info' | 'success' | 'warn'      (colours the card)
       theme    an extra look, e.g. 'gram'       (optional)
       live     true: a pulsing dot, for something waiting on the user
       icon     a token symbol, or a token row ({ sym, logo, ... }), optional
       label    small line above the title
       title, text   a string, or a function called when the card is shown, so a
                countdown is right even if the card waited in the queue
       valid    optional () => bool, checked when the card's turn comes: a
                card that no longer applies (the deal was answered, the
                window closed) is dropped instead of shown late
       actions  [{ label, primary, run }]         (a cross to close it is always added)
       wallet   optional address: the card belongs to that wallet. With
                another wallet open it waits in the queue (and leaves the
                screen if it was up); it comes up once that wallet is back
     chime(kind)   'alert' two tones up, 'done' three
     dismiss(keys, wallet)   cards that no longer apply (the server says so),
                one key or a list: all leave the queue first, then the screen
                if one is up, so a stale card never comes up in between.
                With wallet, only that wallet's cards are taken away

   Cards wait while the wallet is locked (nothing is shown over the PIN
   screen) and while a sheet is open (a confirmation is never covered; a card
   already up goes back to the front of the queue); they
   come up, in order, as soon as both are clear. A card with a key already
   queued or shown is not shown twice in this session. */
import { iconHTML, paintIcons } from './chain.js';
import { $, buzz } from './shell.js';

let AUDIO = null;
document.addEventListener('pointerdown', function () {
  if (!AUDIO) { try { AUDIO = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
}, { once: true });

function chime(kind){
  if (!AUDIO) return;
  const notes = kind === 'done' ? [[784, 0], [988, 0.13], [1319, 0.26]] : [[880, 0], [1320, 0.16]];
  try {
    const t0 = AUDIO.currentTime;
    notes.forEach(function (n) {
      const o = AUDIO.createOscillator(), g = AUDIO.createGain();
      o.type = 'sine'; o.frequency.value = n[0];
      g.gain.setValueAtTime(0.0001, t0 + n[1]);
      g.gain.exponentialRampToValueAtTime(0.22, t0 + n[1] + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + n[1] + 0.35);
      o.connect(g).connect(AUDIO.destination);
      o.start(t0 + n[1]); o.stop(t0 + n[1] + 0.4);
    });
  } catch (e) {}
}

const QUEUE = [], SHOWN = new Set();
let CURRENT = null;
let READY = false;          // the wallet is open (past the PIN screen)
let WAIT = null;
let OPEN_ADDR = '';         // the wallet open now, for cards that belong to one

const mineNow = c => !c.wallet || !OPEN_ADDR || c.wallet === OPEN_ADDR;

// openWallet (tokens.js) announces an open wallet; boot.js announces a lock
document.addEventListener('frontier:wallet', function (e) {
  READY = true;
  OPEN_ADDR = (e && e.detail && e.detail.addr) || OPEN_ADDR;
  // a card of another wallet leaves the screen and waits for its wallet
  if (CURRENT && !mineNow(CURRENT)) { QUEUE.unshift(CURRENT); CURRENT = null; $('#nt-card').hidden = true; }
  pump();
});
document.addEventListener('frontier:locked', function () {
  READY = false;
  if (CURRENT) { QUEUE.unshift(CURRENT); CURRENT = null; $('#nt-card').hidden = true; }
});

const sheetOpen = () => !!document.querySelector('.sw-sheet:not([hidden])');
const canShow = () => READY && !sheetOpen();
// a sheet opened under the card on screen: the card waits, so it can never lie
// over the amounts and buttons of another deal (#136 review)
function park(){
  if (!CURRENT || !sheetOpen()) return;
  CURRENT.heard = true;
  QUEUE.unshift(CURRENT); CURRENT = null;
  $('#nt-card').hidden = true;
  pump();
}
if (typeof MutationObserver === 'function') new MutationObserver(park).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['hidden'] });

const said = x => { if (typeof x !== 'function') return x || ''; try { return x() || ''; } catch (e) { return ''; } };
// the words of the card on screen; set only when they change (the translation
// lives in the page, not here)
function words(n){
  const title = said(n.title), text = said(n.text);
  if (n.saidTitle !== title) $('#nt-title').textContent = n.saidTitle = title;
  if (n.saidText !== text) $('#nt-text').textContent = n.saidText = text;
}
// a card about something that runs out keeps its time right, and goes when it
// no longer applies
function tick(){
  if (!CURRENT || !CURRENT.live) return;
  let ok = true;
  if (typeof CURRENT.valid === 'function') { try { ok = !!CURRENT.valid(); } catch (e) { ok = false; } }
  if (ok) words(CURRENT); else done();
}
setInterval(tick, 1000);

function notify(n){
  if (n.key && SHOWN.has(n.key)) return;
  if (n.key) SHOWN.add(n.key);
  QUEUE.push(n);
  pump();
}

function pump(){
  if (CURRENT || !QUEUE.some(mineNow)) return;
  if (!canShow()) {
    if (!WAIT) WAIT = setInterval(function () {
      if (!QUEUE.some(mineNow)) { clearInterval(WAIT); WAIT = null; return; }
      if (canShow()) { clearInterval(WAIT); WAIT = null; pump(); }
    }, 700);
    return;
  }
  next();
}

function next(){
  let n = null;
  for (let i = 0; i < QUEUE.length;) {
    const c = QUEUE[i];
    // another wallet's card stays where it is until that wallet is open
    if (!mineNow(c)) { i++; continue; }
    QUEUE.splice(i, 1);
    let ok = true;
    if (typeof c.valid === 'function') { try { ok = !!c.valid(); } catch (e) { ok = false; } }
    if (ok) { n = c; break; }
  }
  CURRENT = n;
  const box = $('#nt-card');
  if (!n) { box.hidden = true; return; }
  $('#nt-in').className = 'nt-in ' + (n.kind || 'info') + (n.theme ? ' ' + n.theme : '');
  // a symbol, or the token row itself so a CW20 gets its own logo
  $('#nt-ico').innerHTML = n.icon ? iconHTML(typeof n.icon === 'object' ? n.icon : { sym: n.icon }) : '';
  paintIcons($('#nt-ico'));
  const dot = $('#nt-dot');
  if (dot) dot.hidden = !n.live;
  $('#nt-label').textContent = n.label || '';
  n.saidTitle = n.saidText = null;
  words(n);
  const btns = $('#nt-btns');
  btns.innerHTML = '';
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'nt-x'; close.ariaLabel = 'Close';
  close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  close.addEventListener('click', done);
  (n.actions || []).forEach(function (a) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn solid'; b.textContent = a.label;
    b.addEventListener('click', function () {
      // the action first: what it opens is on screen before the next card is
      // looked at, so that card waits instead of landing on it (#136 review)
      CURRENT = null;
      $('#nt-card').hidden = true;
      try { a.run(); } catch (e) {}
      pump();
    });
    btns.appendChild(b);
  });
  btns.appendChild(close);
  box.hidden = false;
  if (n.heard) return;
  chime(n.kind === 'success' ? 'done' : 'alert');
  buzz(n.kind === 'warn' ? 'warning' : 'success');
}

// the card is closed: the next one comes when nothing is in its way
function done(){
  CURRENT = null;
  $('#nt-card').hidden = true;
  pump();
}

// Cards that no longer apply, removed in one go: every one leaves the queue
// before the one on screen closes, so closing it cannot bring up (with a
// chime) another card that is just as stale (#77 review). Their keys stay
// shown, so the same take does not come back later.
function dismiss(keys, wallet){
  const set = new Set([].concat(keys));
  if (!set.size) return;
  const its = c => c && set.has(c.key) && (!wallet || c.wallet === wallet);
  for (let i = QUEUE.length - 1; i >= 0; i--) if (its(QUEUE[i])) QUEUE.splice(i, 1);
  if (its(CURRENT)) done();
}

// a small red count on any element (an action button, a card)
function badge(el, n){
  if (!el) return;
  let b = el.querySelector('.nt-badge');
  if (!b) { b = document.createElement('span'); b.className = 'nt-badge'; el.appendChild(b); }
  b.textContent = n > 9 ? '9+' : String(n);
  b.hidden = !n;
}

export { notify, chime, badge, dismiss };
