/* seed.js - showing the recovery phrase of the active wallet.

   Settings > Recovery phrase. The PIN is asked again even when the wallet is
   unlocked: whoever holds an unlocked phone should still not be one tap away
   from the phrase. The words are decrypted from the stored blob with that
   PIN, shown blurred until "Reveal" is pressed, and wiped from the page when
   the sheet closes, when the app goes to the background, or after a minute.
   Its element ids start with rp-: the Send screen's token picker already
   owns sd-sheet and sd-x, and sharing them opened that hidden picker instead.
   There is no copy button: a phrase on the clipboard can be read by any app
   that looks. A watched address has no phrase, so the row is hidden there. */
import { $, buzz, libs, tap } from './shell.js';
import { S } from './state.js';
import { decryptSeed } from './storage.js';
import { pinFail, pinOk, pinWait, waitText } from './pinguard.js';
import { dots, focusPin } from './onboarding.js';

const PIN_LEN = 8;
let TIMER = null;

function wipe(){
  clearTimeout(TIMER);
  const w = $('#rp-words');
  if (w) { w.innerHTML = ''; w.classList.add('blur'); }
  const r = $('#rp-reveal'); if (r) r.hidden = true;
  const step = $('#rp-step-pin'); if (step) step.hidden = false;
  const shown = $('#rp-step-words'); if (shown) shown.hidden = true;
  const pin = $('#rp-pin'); if (pin) pin.value = '';
  dots('rp-pinrow', 0);
  const m = $('#rp-msg'); if (m) m.textContent = '';
}
// which opening of the sheet this is: a PIN check that finishes after the
// sheet was closed (or the wallet locked or switched) belongs to no sheet
let GEN = 0;
function close(){ GEN++; wipe(); $('#rp-sheet').hidden = true; }
function open(){
  if (!S.SAVED || S.SAVED.watch || !S.SAVED.blob) return;
  tap();
  GEN++;
  wipe();
  $('#rp-sheet').hidden = false;
  setTimeout(() => focusPin('#rp-pin'), 60);
}

async function check(){
  const pin = $('#rp-pin').value.replace(/\D/g, '');
  $('#rp-pin').value = pin;
  dots('rp-pinrow', pin.length);
  if (pin.length < PIN_LEN) return;
  const m = $('#rp-msg');
  const wait = pinWait();
  if (wait > 0) {
    m.textContent = 'Too many wrong PINs. Try again in ' + waitText(wait) + '.';
    m.style.color = 'var(--red)';
    dots('rp-pinrow', PIN_LEN, true);
    setTimeout(() => { $('#rp-pin').value = ''; dots('rp-pinrow', 0); }, 500);
    return;
  }
  const gen = GEN, addr = S.SAVED && S.SAVED.addr;
  m.textContent = 'Checking';
  m.style.color = 'var(--muted)';
  let words;
  try {
    await libs();
    words = (await decryptSeed(S.SAVED.blob, pin)).trim().split(/\s+/);
  } catch (e) {
    // only what AES-GCM throws on a bad key is a wrong PIN; anything else (the
    // libraries failing to load) is shown as itself and costs no try
    const badPin = e && (e.name === 'OperationError' || e.name === 'InvalidAccessError');
    if (!badPin) {
      if (gen !== GEN) return;
      m.textContent = 'Could not check the PIN: ' + ((e && e.message) || e) + '. Try again.';
      m.style.color = 'var(--red)';
      return;
    }
    const f = pinFail();                 // a wrong guess counts, sheet open or not
    if (gen !== GEN) return;
    buzz('error');
    m.textContent = 'Wrong PIN' + (f.until > Date.now() ? '. Next try in ' + waitText(f.until - Date.now()) : '');
    m.style.color = 'var(--red)';
    dots('rp-pinrow', PIN_LEN, true);
    setTimeout(() => { $('#rp-pin').value = ''; dots('rp-pinrow', 0); }, 500);
    return;
  }
  pinOk();
  // closed, locked or switched while the PIN was checked: nothing is drawn
  if (gen !== GEN || $('#rp-sheet').hidden || !S.SAVED || S.SAVED.addr !== addr) { words = null; return; }
  buzz('success');
  $('#rp-step-pin').hidden = true;
  $('#rp-step-words').hidden = false;
  const box = $('#rp-words');
  box.innerHTML = words.map((w, i) => '<span><i>' + (i + 1) + '</i>' + w.replace(/[^a-z]/g, '') + '</span>').join('');
  box.classList.add('blur');
  $('#rp-reveal').hidden = false;
  words = null;
  // a phrase left on screen is a phrase someone else can read
  TIMER = setTimeout(close, 60000);
}

const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
on('#set-seed', 'click', open);
on('#rp-x', 'click', close);
on('#rp-done', 'click', close);
on('#rp-sheet', 'click', function (e) { if (e.target === this) close(); });
on('#rp-pin', 'input', check);
on('#rp-pinbox', 'click', () => focusPin('#rp-pin'));
on('#rp-reveal', 'click', function () {
  tap();
  $('#rp-words').classList.remove('blur');
  this.hidden = true;
});
document.addEventListener('visibilitychange', () => { if (document.hidden && !$('#rp-sheet').hidden) close(); });
document.addEventListener('frontier:locked', () => { if (!$('#rp-sheet').hidden) close(); });
