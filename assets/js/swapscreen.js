/* The look of the swap screens (USDT on Tron and GRAM on TON): the switch
   between the two, the token icons, which steps are shown, and which offer is
   picked. gram.js, tron-swap.js and tron-buy.js do everything else and know
   nothing of this file. */
import { iconHTML, paintIcons } from './chain.js';
import { $ } from './shell.js';

const SCREENS = [
  { net: 'gram', el: $('#st-gram'), sell: $('#gx-pane-sell'), box: $('#gx-buybox'), book: $('#gx-book'), first: '#gx-sell' },
  { net: 'tron', el: $('#st-tron'), sell: $('#tr-pane-sell'), box: $('#tr-buybox'), book: $('#tr-book'), first: '#tr-sell' }
].filter(s => s.el && s.sell);

document.querySelectorAll('.sx-ic[data-sym]').forEach(el => { el.innerHTML = iconHTML({ sym: el.dataset.sym }); paintIcons(el); });

document.querySelectorAll('[data-sx]').forEach(el => { el.innerHTML = el.dataset.sx.split(',').map(sym => iconHTML({ sym })).join(''); paintIcons(el); });

// the network's sign, large and faint, behind the rate: the same drawing as on Home
SCREENS.forEach(s => {
  const m = s.el.querySelector('.sx-mark'), g = document.querySelector('#xc-chains [data-chain="' + (s.net === 'gram' ? 'ton' : 'tron') + '"] .xch-logo svg');
  if (m && g) m.appendChild(g.cloneNode(true));
});

// A swap is offered in the switch exactly when its card on Home is: the card's
// own buttons open it, with the side (buy or sell) kept
const opener = (net, side) => {
  const card = $('#xc-gram'), live = $('#xc-tron-live');
  if (!card || card.hidden) return null;
  if (net === 'gram') return card.querySelector('[data-tab="' + side + '"]');
  return live && !live.hidden ? live.querySelector('[data-ttab="' + side + '"]') : null;
};
function draw(s){
  const side = s.sell.hidden ? 'buy' : 'sell';
  if (s.el.dataset.side !== side) s.el.dataset.side = side;
  s.el.querySelectorAll('.sx-net-b').forEach(b => { b.hidden = b.dataset.net !== s.net && !opener(b.dataset.net, side); });
  const net = s.el.querySelector('.sx-net');
  net.hidden = net.querySelectorAll('.sx-net-b:not([hidden])').length < 2;
  // the picked offer, as long as its form is open (it opens a moment after
  // the press, once the offer is read again)
  s.el.classList.toggle('sx-picked', !s.box.hidden);
  s.book.querySelectorAll('.sx-offer').forEach(r => {
    const b = r.querySelector('button[data-id]');
    r.classList.toggle('sel', !s.box.hidden && !!s.picked && !!b && b.dataset.id === s.picked);
  });
}
SCREENS.forEach(s => {
  s.picked = '';
  s.book.addEventListener('click', e => {
    const b = e.target.closest('button[data-id]');
    if (b) { s.picked = b.dataset.id; draw(s); }
    // no offers: the button of the empty list opens the seller's side
    if (e.target.closest('.sx-make')) {
      const t = s.el.querySelector('.gx-tab[data-tab="sell"], .gx-tab[data-ttab="sell"]');
      if (t) t.click();
      const f = $(s.first);
      if (f) f.focus();
    }
  });
  s.el.querySelector('.sx-net').addEventListener('click', e => {
    const b = e.target.closest('.sx-net-b');
    if (!b || b.dataset.net === s.net) return;
    const o = opener(b.dataset.net, s.el.dataset.side);
    if (!o) return;
    // one place with a switch: it stays scrolled where it was, on the shorter
    // of the two screens as well
    const y = window.scrollY, to = SCREENS.find(x => x.net === b.dataset.net);
    if (to) to.el.style.minHeight = y ? y + window.innerHeight + 'px' : '';
    o.click();
    window.scrollTo(0, y);
  });
  const again = new MutationObserver(() => draw(s));
  again.observe(s.sell, { attributes: true, attributeFilter: ['hidden'] });
  again.observe(s.box, { attributes: true, attributeFilter: ['hidden'] });
  again.observe(s.book, { childList: true });
  draw(s);
});
// the home cards come up when the wallet opens
document.addEventListener('frontier:wallet', () => SCREENS.forEach(draw));
