import { amt, fmt } from './chain.js';
import { finish } from './crypto.js';
import { PIN_LEN, digitsOnly, dots, focusPin, weakPin } from './onboarding.js';
// base was never imported here, so checking a watch address threw on every
// address and the catch reported it as a bad checksum
import { $, ask, base, bip39, buzz, dropKeyboard, go, libs, report, tap, tg } from './shell.js';
import { S } from './state.js';
import { activeId, addWatch, clearBook, decryptSeed, loadBook, removeWallet, saveWallet, short, showStore, Store, wallets } from './storage.js';
import { dropWallet } from './sync.js';
import { enter, switchLink } from './wallets.js';
import { paintSendTok } from './tx.js';
import { luncRaw, openWallet } from './tokens.js';
import { pinFail, pinOk, pinWait, waitText, pinLeft, pinSpan } from './pinguard.js';

/* ---------------- unlock ---------------- */
let tries = 0, busy = false, waitTimer = null;

const umsg = (text, tone) => {
  const m = $('#umsg');
  m.textContent = text;
  m.style.color = tone === 'bad' ? 'var(--red)' : tone === 'wait' ? 'var(--gold)' : 'var(--muted)';
};
const clock = ms => { const s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function mark(cls, on){ const a = $('#unlock-ava'); if (a) a.classList.toggle(cls, on); }
function shake(){
  const b = $('#pinboxU');
  b.classList.remove('ul-shake'); void b.offsetWidth; b.classList.add('ul-shake');
  setTimeout(() => b.classList.remove('ul-shake'), 500);
}
function goState(){
  const go_ = $('#unlock-go'), n = $('#pu').value.length;
  go_.disabled = busy || pinWait() > 0 || n !== PIN_LEN;
  go_.textContent = busy ? 'Unlocking\u2026' : pinWait() > 0 ? 'Wait ' + clock(pinWait()) : 'Unlock';
}

// Too many wrong PINs: the field is closed and the screen counts down to the
// next try (the wait itself is kept across reloads by pinguard).
function waitView(){
  const ms = pinWait(), bar = $('#ubar'), pu = $('#pu');
  if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
  if (ms <= 0) {
    bar.hidden = true; pu.disabled = false; $('#pinboxU').classList.remove('ul-wait');
    goState();
    return;
  }
  pu.value = ''; pu.disabled = true; dots('pinrowU', 0);
  $('#pinboxU').classList.add('ul-wait');
  const span = Math.max(ms, pinSpan());
  const paint = () => {
    const left = pinWait();
    if (left <= 0) { umsg(''); waitView(); focusPin('#pu'); return; }
    umsg('Too many wrong PINs. Next try in ' + clock(left), 'wait');
    bar.hidden = false;
    bar.firstElementChild.style.width = Math.round(100 * left / span) + '%';
    goState();
  };
  paint();
  waitTimer = setInterval(paint, 1000);
}

async function tryUnlock(){
  const v = $('#pu').value;
  if (busy || v.length !== PIN_LEN) return;
  if (pinWait() > 0) { waitView(); return; }
  busy = true; mark('fast', true); goState();
  umsg('Checking');
  try {
    await libs();
    S.MNEMONIC = await decryptSeed(S.SAVED.blob, v);
    S.PASS = v; tries = 0; pinOk();
    saveWallet(S.SAVED.addr, S.SAVED.blob);
    openWallet(S.SAVED.addr);
  } catch (e) {
    // OperationError is what AES-GCM throws on a bad key; anything else is a real fault
    const badPin = e && (e.name === 'OperationError' || e.name === 'InvalidAccessError');
    tries++;
    dots('pinrowU', PIN_LEN, true);
    buzz('error'); shake();
    mark('err', true); setTimeout(() => mark('err', false), 1200);
    if (badPin) {
      const f = pinFail();
      if (f.until > Date.now()) { busy = false; mark('fast', false); setTimeout(waitView, 550); return; }
      const left = pinLeft();
      umsg('Wrong PIN. ' + left + ' more tr' + (left === 1 ? 'y' : 'ies') + ' before a wait.', 'bad');
    } else {
      umsg('Could not unlock: ' + (e && e.message ? e.message : e), 'bad');
      report('unlock', e);
    }
    setTimeout(() => { $('#pu').value = ''; dots('pinrowU', 0); goState(); }, 550);
  } finally {
    busy = false; mark('fast', false); goState();
  }
}

$('#pinboxU').addEventListener('click', e => { if (!e.target.closest('#unlock-go')) focusPin('#pu'); });
$('#pu').addEventListener('input', () => {
  const v = digitsOnly($('#pu'));
  dots('pinrowU', v.length);
  if (pinWait() <= 0) umsg('');
  goState();
  // eight digits is a try, as before: the button is for a wide screen's Enter or a retry
  if (v.length === PIN_LEN) tryUnlock();
});
$('#pu').addEventListener('keydown', e => { if (e.key === 'Enter') tryUnlock(); });
$('#unlock-go').addEventListener('click', tryUnlock);
// coming to this screen: a wait still running is shown at once
new MutationObserver(() => { if ($('#st-unlock').classList.contains('on')) waitView(); })
  .observe($('#st-unlock'), { attributes: true, attributeFilter: ['class'] });

document.querySelectorAll('#tabs .tab').forEach(b =>
  b.addEventListener('click', () => go(b.dataset.tab)));
// Stake left the home row for P2P; it stays in the tab bar.
const _actStake = $('#act-stake');
if (_actStake) _actStake.addEventListener('click', () => go('stake'));
/* Receive used to be an alert with a bech32 string in it.

   The encoder is loaded when this screen opens and not before: it is fifty
   kilobytes that most sessions never need, and Receive is a deliberate act
   rather than something the wallet does on the way past. */
let QR = null;
async function drawQR(addr){
  const box = $('#rc-qr');
  if (!box) return;
  box.innerHTML = '<span class="spin"></span>';
  try {
    if (!QR) QR = (await import('../../vendor/qrcode.mjs')).default;
    const q = QR(0, 'M');
    q.addData(addr);
    q.make();
    // an svg rather than an image: it stays sharp at any size, and a blurred
    // qr is one a camera has to be coaxed into reading
    box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  } catch (e) {
    box.textContent = 'Could not draw the code. The address below still works.';
    report('qr', e);
  }
}

/* Copying, and saying so.
   The clipboard call can be refused - an insecure context, a webview that
   never implemented it - and a button that silently does nothing teaches
   people to distrust every other button. */
async function copyText(text, btn, done){
  const back = btn.textContent;
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else throw new Error('no clipboard');
    buzz('success');
    btn.textContent = done || 'Copied';
  } catch (e) {
    btn.textContent = 'Select it by hand, copying was refused';
  }
  setTimeout(function () { btn.textContent = back; }, 1600);
}

$('#act-recv').addEventListener('click', () => {
  const a = S.SAVED && S.SAVED.addr;
  if (!a) return;
  $('#rc-addr').textContent = a;
  go('receive');
  drawQR(a);
});

$('#rc-copy').addEventListener('click', function () {
  const a = S.SAVED && S.SAVED.addr;
  if (a) copyText(a, this, 'Copied to clipboard');
});

$('#home-addr').addEventListener('click', function () {
  const a = S.SAVED && S.SAVED.addr;
  if (a) copyText(a, this, 'Copied');
});

/* A way out, where one exists.
   Telegram can close a Mini App; a browser tab cannot close itself, so outside
   Telegram the row is simply not there. */
(function () {
  const row = $('#btn-close');
  if (!row) return;
  const C = window.Capacitor;
  const app = C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.App;
  // telegram-web-app.js defines Telegram.WebApp everywhere; only a real
  // launch from Telegram carries signed initData, and only there close() works
  const inTg = tg && typeof tg.close === 'function' && typeof tg.initData === 'string' && tg.initData.length > 0;
  if (!app && !inTg) return;
  row.hidden = false;
  row.addEventListener('click', function () {
    tap();
    try { if (app) app.exitApp(); else tg.close(); } catch (e) {}
  });
})();
$('#act-send').addEventListener('click', () => {
  // the asset picker starts from whatever the wallet actually holds
  // paintSendTok writes the balance of the chosen asset itself. Writing the
  // LUNC balance over it afterwards showed LUNC as available for any token.
  paintSendTok();
  go('send');
});

// pop-ups (notify.js) wait while the wallet is locked or gone
const locked = () => document.dispatchEvent(new CustomEvent('frontier:locked'));

function lockWallet(){
  if (S.SAVED && S.SAVED.watch) return;          // nothing to lock: no key here
  S.ARMED = false;
  S.MNEMONIC = null; S.PASS = null; locked();
  $('#pu').value = ''; dots('pinrowU', 0); $('#umsg').textContent = '';
  go('unlock');
  $('#pu').focus();
}
$('#btn-lock').addEventListener('click', lockWallet);

/* Auto-lock. An unlocked wallet keeps its phrase in memory, and Send asks for
   no PIN while it is open; so it locks itself after IDLE_MS without a touch,
   and on coming back after HIDDEN_MS in the background. The background grace
   is long enough to confirm a payment in a TON wallet and return.

   It is armed only while a saved wallet is open (frontier:wallet), never
   while a new phrase is being written down or verified: there the phrase is
   the only copy, and locking would wipe it (review of #34). Only a touch on
   this page counts. Focus resting in the P2P widget's frame, or a request
   from it, used to refresh the timer too, so a focused frame kept the wallet
   open for good, and a widget could keep it open by asking (audit F05). A
   widget request is signed only after the PIN is typed here, which is a
   touch on this page anyway. */
const IDLE_MS = 10 * 60 * 1000, HIDDEN_MS = 5 * 60 * 1000;
let lastTouch = Date.now(), hiddenAt = 0;
const touched = () => { lastTouch = Date.now(); };
['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach(ev =>
  document.addEventListener(ev, touched, { passive: true, capture: true }));
document.addEventListener('frontier:wallet', () => { S.ARMED = true; touched(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (S.ARMED && S.MNEMONIC && hiddenAt && Date.now() - hiddenAt >= HIDDEN_MS) lockWallet();
  hiddenAt = 0; touched();
});
setInterval(() => {
  if (S.ARMED && S.MNEMONIC && !document.hidden && Date.now() - lastTouch >= IDLE_MS) lockWallet();
}, 30 * 1000);

$('#btn-reset').addEventListener('click', async () => {
  if (!confirm(ask('Remove all wallets from this device? You will need the recovery phrase for each wallet to restore it.'))) return;
  for (const w of wallets()) await dropWallet(w.addr);
  await clearBook();
  S.MNEMONIC = null; S.PASS = null;
  locked();
  go('welcome');
});

// the wallet on the unlock screen only; the others stay
$('#btn-forget').addEventListener('click', async () => {
  if (!confirm(ask('Remove this wallet from this device? You will need its recovery phrase to restore it.'))) return;
  const id = activeId(), w = wallets().find(x => x.id === id);
  if (w && !wallets().some(x => x.id !== id && x.addr === w.addr)) await dropWallet(w.addr);
  await removeWallet(id);
  enter();
});

/* ---------------- boot ---------------- */
(async function boot(){
  showStore();
  try {
    const w = await loadBook();
    if (!w) return;
    $('#st-welcome').classList.remove('on', 'intro');
    // a watched address has no PIN: straight to its home screen
    if (w.watch) { openWallet(w.addr); return; }
    $('#st-unlock').classList.add('on');
    dots('pinrowU', 0);
    switchLink();
  } catch (e) {
    // the store did not answer: the wallets may well be there, so the screen
    // says so instead of offering to create one over them
    if (e && e.timedOut) {
      const box = $('#st-welcome');
      box.querySelectorAll('[data-go]').forEach(b => { b.hidden = true; });
      const p = document.createElement('div');
      p.className = 'sbad';
      p.textContent = e.message;
      const at = box.querySelector('[data-go]');
      if (at && at.parentNode) at.parentNode.insertBefore(p, at); else box.appendChild(p);
      return;
    }
    report('boot', e);
  }
})();

/* ---------------- import ---------------- */
async function checkImport(){
  const v = $('#imp').value.trim().toLowerCase().replace(/\s+/g,' ');
  const n = v ? v.split(' ').length : 0;
  const t = $('#imptxt');
  const pin = $('#ip1').value;
  const passOk = new RegExp('^\\d{' + PIN_LEN + '}$').test(pin) && !weakPin(pin);
  if (!n) { t.textContent = ''; $('#btn-import').disabled = true; return; }
  if (n !== 12 && n !== 24) {
    t.textContent = 'Words entered \u00b7 ' + n + '. Enter 12 or 24 words.';
    t.style.color = 'var(--muted)';
    $('#btn-import').disabled = true; return;
  }
  await libs();
  const ok = bip39.validateMnemonic(v, bip39.wordlist);
  t.textContent = !ok ? 'Checksum failed, a word is wrong or out of order'
    : weakPin(pin) ? 'Valid phrase. That PIN is too easy to guess, pick another' : 'Valid phrase';
  t.style.color = !ok ? 'var(--red)' : weakPin(pin) ? 'var(--gold)' : 'var(--green)';
  $('#btn-import').disabled = !(ok && passOk);
}
$('#imp').addEventListener('input', checkImport);
$('#ip1').addEventListener('input', checkImport);

/* ---------------- watch only ---------------- */
async function checkWatch(){
  const v = $('#wa').value.trim().toLowerCase();
  const t = $('#watxt');
  if (!v) { t.textContent = ''; $('#btn-watch').disabled = true; return; }
  if (!/^terra1[02-9ac-hj-np-z]{38,58}$/.test(v)) {
    t.textContent = 'Not a Terra address yet';
    t.style.color = 'var(--muted)';
    $('#btn-watch').disabled = true; return;
  }
  await libs();
  let ok = false, kind = '';
  try {
    const d = base.bech32.decode(v);
    const bytes = base.bech32.fromWords(d.words);
    ok = d.prefix === 'terra' && (bytes.length === 20 || bytes.length === 32);
    kind = bytes.length === 32 ? 'Valid, this is a contract address' : 'Valid address';
  } catch (e) { ok = false; }
  t.textContent = ok ? kind : 'Checksum failed, a character is wrong';
  t.style.color = ok ? 'var(--green)' : 'var(--red)';
  $('#btn-watch').disabled = !ok;
}
$('#wa').addEventListener('input', checkWatch);

// Watching used to end on a page that showed the address and nothing else.
// Now it is a wallet in the book, with no key, opened like any other.
$('#btn-watch').addEventListener('click', async () => {
  tap();
  const addr = $('#wa').value.trim().toLowerCase();
  S.MNEMONIC = null; S.PASS = null;
  await addWatch(addr);
  $('#wa').value = '';
  openWallet(addr);
});

$('#btn-import').addEventListener('click', async () => {
  const b = $('#btn-import'), t = $('#imptxt');
  dropKeyboard();
  b.disabled = true; b.innerHTML = '<span class="spin"></span>Restoring';
  try {
    await libs();
    S.ARMED = false;                             // no auto-lock until the imported wallet is saved and open
    S.MNEMONIC = $('#imp').value.trim().toLowerCase().replace(/\s+/g,' ');
    S.PASS = $('#ip1').value;
    if (!bip39.validateMnemonic(S.MNEMONIC, bip39.wordlist)) throw new Error('checksum');
    if (S.PASS.length !== PIN_LEN) throw new Error('PIN must be 8 digits');
    if (weakPin(S.PASS)) throw new Error('PIN too easy to guess');
    await finish(S.MNEMONIC);
    b.innerHTML = 'Restore';                 // only reset on the way out
  } catch (e) {
    b.innerHTML = 'Restore';
    b.disabled = false;
    t.textContent = 'Could not restore: ' + (e && e.message ? e.message : 'unknown error');
    t.style.color = 'var(--red)';
    console.error('[import]', e);
  }
});

// Desktop Telegram hands the webview a window wider than what is actually
// visible, so anything centred lands off to one side. expand() puts the
// viewport into a state the app can trust, and the ready() before it is what
// tells Telegram the page is up.
(function () {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg) return;
  try { tg.ready(); } catch (e) {}
  try { tg.expand(); } catch (e) {}
})();
