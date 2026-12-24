/* wallets.js - several wallets on one device, and watching an address.

   Tap the wallet name at the top of home: every wallet on this device, its
   last known total, a check on the active one. Tap another to switch - a
   wallet with a key asks its own PIN (keys are stored apart, each under its
   own PIN), a watched address opens at once. From the same sheet: create,
   import, watch, rename, remove.

   A watched address has no key. Balances, DeFi, NFTs and history all show;
   everything that would sign is switched off (body.is-watch), and the header
   says "Read only". Importing that address's phrase later turns it into a
   full wallet in place. */
import { $, ask, buzz, go, tap } from './shell.js';
import { S } from './state.js';
import { activeId, removeWallet, renameWallet, setActive, short, wallets } from './storage.js';
import { dots } from './onboarding.js';
import { openWallet } from './tokens.js';
import { dropWallet } from './sync.js';

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// one colour per address, so wallets can be told apart at a glance
function hue(addr){
  let h = 0;
  for (let i = 0; i < addr.length; i++) h = (h * 31 + addr.charCodeAt(i)) % 360;
  return h;
}
// the two colours of a wallet's ring, as CSS variables (see .wava in app.css)
const avaVars = addr => '--wa:hsl(' + hue(addr) + ' 80% 58%);--wb:hsl(' + ((hue(addr) + 70) % 360) + ' 85% 62%)';
function lastTotal(addr){
  try { const v = Number(localStorage.getItem('fw:tot:' + addr)); return isFinite(v) && v > 0 ? v : null; } catch (e) { return null; }
}
const usd = v => '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* Go into the active wallet: a PIN for a key, straight in for a watch.
   Whatever was unlocked before is dropped first. */
function enter(){
  const w = S.SAVED;
  S.MNEMONIC = null; S.PASS = null;
  document.dispatchEvent(new CustomEvent('frontier:locked'));
  if (!w) { go('welcome'); backLink(); return; }
  if (w.watch) { openWallet(w.addr); return; }
  const pu = $('#pu');
  if (pu) pu.value = '';
  dots('pinrowU', 0);
  const m = $('#umsg'); if (m) m.textContent = '';
  go('unlock');
  switchLink();
  setTimeout(() => { if (pu) pu.focus(); }, 60);
}

/* ---------------- header ---------------- */
function header(){
  const w = S.SAVED;
  document.body.classList.toggle('is-watch', !!(w && w.watch));
  const n = $('#wl-name');
  // a wallet's name is shown as its owner typed it, in every language (#93)
  if (n && w) { n.toggleAttribute('data-no-i18n', !!w.name); n.textContent = w.name || 'Wallet'; }
  const a = document.querySelector('.wtop .wava');
  if (a && w) a.setAttribute('style', avaVars(w.addr));
}
document.addEventListener('frontier:wallet', header);

/* ---------------- the sheet ---------------- */
function draw(){
  const list = wallets(), act = activeId();
  $('#wl-list').innerHTML = list.map(function (w) {
    const t = lastTotal(w.addr);
    return '<div class="wl-row' + (w.id === act ? ' on' : '') + '" data-id="' + esc(w.id) + '">' +
      '<span class="wl-ava" style="' + avaVars(w.addr) + '"></span>' +
      '<span class="wl-mid"><b><span data-no-i18n>' + esc(w.name) + '</span>' + (w.watch ? '<i class="wl-tag">Watch</i>' : '') + '</b>' +
        '<span class="wl-addr">' + esc(short(w.addr)) +
          '<button type="button" class="wl-copy" data-copy="' + esc(w.addr) + '" aria-label="Copy address" title="Copy address">' +
          '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button></span></span>' +
      '<span class="wl-r">' + (t !== null ? '<b>' + usd(t) + '</b>' : '') +
        (w.id === act ? '<svg class="wl-check" viewBox="0 0 24 24"><path d="m5 12 4.5 4.5L19 7"/></svg>' : '') + '</span>' +
      '<button type="button" class="wl-more" data-more="' + esc(w.id) + '" aria-label="Wallet options"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>' +
      '<div class="wl-acts" hidden><button type="button" data-rename="' + esc(w.id) + '">Rename</button>' +
        '<button type="button" class="danger" data-remove="' + esc(w.id) + '">Remove</button></div>' +
    '</div>';
  }).join('');
}
function open(){ tap(); draw(); $('#wl-sheet').hidden = false; }
function close(){ $('#wl-sheet').hidden = true; }

async function pick(id){
  close();
  if (id === activeId() && S.SAVED && (S.SAVED.watch || S.MNEMONIC)) return;
  await setActive(id);
  enter();
}

$('#wl-list').addEventListener('click', async function (e) {
  // the address, copied without opening the wallet
  const cp = e.target.closest('[data-copy]');
  if (cp) {
    e.stopPropagation();
    try {
      if (!navigator.clipboard || !window.isSecureContext) throw new Error('no clipboard');
      await navigator.clipboard.writeText(cp.dataset.copy);
      buzz('success');
      cp.classList.add('ok');
      setTimeout(() => cp.classList.remove('ok'), 1200);
    } catch (err) { cp.classList.add('bad'); setTimeout(() => cp.classList.remove('bad'), 1600); }
    return;
  }
  const more = e.target.closest('[data-more]');
  if (more) {
    tap();
    const acts = more.parentNode.querySelector('.wl-acts');
    acts.hidden = !acts.hidden;
    return;
  }
  const ren = e.target.closest('[data-rename]');
  if (ren) {
    const w = wallets().filter(x => x.id === ren.dataset.rename)[0];
    const name = prompt(ask('Name for this wallet'), w ? w.name : '');
    if (name !== null) { await renameWallet(ren.dataset.rename, name); header(); draw(); }
    return;
  }
  const rm = e.target.closest('[data-remove]');
  if (rm) {
    const w = wallets().filter(x => x.id === rm.dataset.remove)[0];
    if (!w) return;
    const msg = w.watch ? ask('Stop watching {a}?', { a: w.name })
      : ask('Remove {a} from this device? You will need its recovery phrase to restore it.', { a: w.name });
    if (!confirm(msg)) return;
    const was = activeId() === w.id;
    // its server copy can be deleted only while its key is at hand
    if (!wallets().some(x => x.id !== w.id && x.addr === w.addr)) await dropWallet(w.addr);
    await removeWallet(w.id);
    if (was) { close(); enter(); } else draw();
    return;
  }
  const row = e.target.closest('.wl-row[data-id]');
  if (row) { tap(); pick(row.dataset.id); }
});

const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
on('#wl-open', 'click', open);
on('#set-wallets', 'click', open);
on('#wl-x', 'click', close);
on('#wl-sheet', 'click', function (e) { if (e.target === this) close(); });
// adding a wallet goes through the same screens as the first one
on('#wl-create', 'click', () => { close(); go('setup'); });
on('#wl-import', 'click', () => { close(); go('import'); });
on('#wl-watch', 'click', () => { close(); go('watch'); });

/* From the unlock screen: another wallet instead of this one. From the
   welcome screen, when wallets already exist: back to them. */
function switchLink(){
  const list = wallets(), act = activeId();
  const b = $('#unlock-switch');
  if (b) b.hidden = list.length < 2;
  // the mark over the PIN in this wallet's colours
  const me = list.find(w => w.id === act);
  const av = $('#unlock-ava');
  if (av && me) av.setAttribute('style', avaVars(me.addr));
  // wide screens: the other wallets as chips under the PIN (the phone keeps
  // its Switch wallet button, which opens the same list as a sheet)
  const ws = $('#unlock-ws'), row = $('#unlock-ws-row');
  if (!ws || !row) return;
  const others = list.filter(w => w.id !== act);
  ws.hidden = !others.length;
  const n = $('#unlock-ws-n');
  if (n) n.textContent = others.length + ' more on this device';
  row.innerHTML = others.map(w =>
    '<button type="button" class="ul-chip" data-pick="' + esc(w.id) + '">' +
      '<span class="wl-ava" style="' + avaVars(w.addr) + '"></span>' +
      '<span><span data-no-i18n>' + esc(w.name) + '</span>' + (w.watch ? ' <i class="wl-tag">Watch</i>' : '') + '</span><small>' + esc(w.addr.slice(-6)) + '</small></button>').join('') +
    '<button type="button" class="ul-chip ul-add" data-add="1"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Add wallet</span></button>';
}
on('#unlock-ws-row', 'click', e => {
  const p = e.target.closest('[data-pick]');
  if (p) { tap(); pick(p.dataset.pick); return; }
  if (e.target.closest('[data-add]')) { tap(); go('welcome'); backLink(); }
});
function backLink(){
  const b = $('#welcome-back');
  if (b) b.hidden = !wallets().length;
}
on('#unlock-switch', 'click', open);
on('#welcome-back', 'click', () => { tap(); enter(); });
// the welcome screen is reached from every "back" of the add-a-wallet flows
document.querySelectorAll('[data-go="welcome"]').forEach(b => b.addEventListener('click', backLink));

export { enter, header, switchLink, backLink };
