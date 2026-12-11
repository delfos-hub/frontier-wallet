/* Frontier Web on a wide screen: marks the page `dk` (desktop.css does the
   rest), puts the wordmark at the top of the side rail, and splits Home into
   two columns. Narrow again (a window made smaller), and everything goes
   back exactly where it was, so the phone layout is never touched. */
const WIDE = window.matchMedia('(min-width: 1100px)');
const home = document.getElementById('st-home');
const tabs = document.getElementById('tabs');
const LEFT = ['.bal', '.acts', '#txq', '#xc-gram', '#usdc-sunset', '.head', '#core'];
const RIGHT = ['#earn-open', '#ads', '#hm-seg', '#pane-tok', '#pane-nft'];
let order = null;     // Home's children before the split, to put them back

function pick(sel){
  return [...home.children].find(el => el.matches(sel) && !el.classList.contains('dk-home')) ||
         (home.querySelector('.dk-home ' + sel) || null);
}

function split(){
  if (!home || home.querySelector(':scope > .dk-home')) return;
  order = [...home.children];
  const wrap = document.createElement('div'); wrap.className = 'dk-home';
  const a = document.createElement('div'); a.className = 'dk-a';
  const b = document.createElement('div'); b.className = 'dk-b';
  wrap.append(a, b);
  const top = home.querySelector(':scope > .wtop');
  if (top) top.after(wrap); else home.prepend(wrap);
  LEFT.forEach(s => { const el = pick(s); if (el) a.append(el); });
  RIGHT.forEach(s => { const el = pick(s); if (el) b.append(el); });
}

function join(){
  const wrap = home && home.querySelector(':scope > .dk-home');
  if (!wrap || !order) return;
  order.forEach(el => home.append(el));
  wrap.remove();
  order = null;
}

function rail(on){
  if (!tabs) return;
  let logo = tabs.querySelector('.dk-logo'), foot = tabs.querySelector('.dk-foot');
  if (on && !logo) {
    logo = document.createElement('img');
    logo.className = 'dk-logo'; logo.alt = 'Frontier'; logo.src = 'assets/frontier-wordmark.png';
    tabs.prepend(logo);
    // the balance under the wordmark (Nans): a mirror of Home's own figures,
    // which the wallet keeps up to date; a click refreshes, like Home's button
    const bal = document.createElement('div');
    bal.className = 'dk-bal'; bal.title = 'Refresh';
    bal.tabIndex = 0; bal.setAttribute('role', 'button');
    bal.innerHTML = '<span class="dk-sr">Refresh balance. </span><div class="dk-bal-l"><span>Total balance</span><span class="dk-bal-upd" aria-hidden="true">Updated</span>' +
      '<span class="dk-eye" role="button" tabindex="0" aria-label="Hide balances"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="dk-eye-x" d="M4 4l16 16"/></svg></span></div>' +
      '<div class="dk-bal-v"></div><div class="dk-bal-s"></div><div class="dk-bal-bar" hidden><i></i><i></i></div>';
    bal.addEventListener('click', e => {
      if (e.target.closest('.dk-eye')) return;
      const r = document.getElementById('bal-refresh'); if (r) r.click();
    });
    // the eye: every amount blurred, for a screen someone else can see; kept per device
    const eye = bal.querySelector('.dk-eye');
    const hide = on => {
      document.documentElement.classList.toggle('bal-hide', on);
      eye.setAttribute('aria-label', on ? 'Show balances' : 'Hide balances');
      eye.setAttribute('aria-pressed', on ? 'true' : 'false');
      try { localStorage.setItem('fw:hide-bal', on ? '1' : '0'); } catch (e) {}
    };
    let was = false; try { was = localStorage.getItem('fw:hide-bal') === '1'; } catch (e) {}
    hide(was);
    eye.addEventListener('click', e => { e.stopPropagation(); hide(!document.documentElement.classList.contains('bal-hide')); });
    eye.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); eye.click(); } });
    bal.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bal.click(); } });
    logo.after(bal);
    mirror();
    foot = document.createElement('div');
    foot.className = 'dk-foot';
    foot.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6z"/><path d="m9 12 2 2 4-4"/></svg><b>FRONTIER WEB</b><span>Non-custodial. Your keys stay in this browser.</span>';
    tabs.append(foot);
  }
  if (!on) { if (logo) logo.remove(); if (foot) foot.remove(); const b = tabs.querySelector('.dk-bal'); if (b) b.remove(); }
}

// Home's total and its wallet / DeFi split, copied into the rail whenever
// the wallet changes them
function mirror(){
  const box = tabs && tabs.querySelector('.dk-bal');
  if (!box) return;
  const total = document.getElementById('bal-total'), split = document.getElementById('bal-split');
  const v = box.querySelector('.dk-bal-v');
  // dollars large, cents small: the figure reads at a glance
  const txt = total ? total.textContent : '';
  const m = txt.match(/^(.*?)(\.\d+)$/);
  v.innerHTML = '';
  if (m) { v.append(m[1]); const c = document.createElement('small'); c.textContent = m[2]; v.append(c); }
  else v.textContent = txt;
  // dimmed while the figure is still loading, as Home's own is (Pablo)
  v.classList.toggle('stale', !!(total && total.classList.contains('stale')));
  const upd = document.getElementById('bal-upd'), u = box.querySelector('.dk-bal-upd');
  if (u) {
    const on = !!(upd && upd.classList.contains('on'));
    u.classList.toggle('on', on);
    u.setAttribute('aria-hidden', on ? 'false' : 'true');   // read only while it is shown (CodeRabbit)
  }
  const s = box.querySelector('.dk-bal-s');
  s.innerHTML = split && !split.hidden ? split.innerHTML : '';
  // the bar under them: wallet and DeFi as shares of the total
  const bar = box.querySelector('.dk-bal-bar');
  if (bar) {
    const num = el => { const m = el && el.textContent.replace(/,/g, '').match(/[\d.]+/); return m ? Number(m[0]) : 0; };
    const b = s.querySelectorAll('b'), w = num(b[0]), d = num(b[1]);
    bar.hidden = !(w + d > 0);
    if (w + d > 0) { bar.children[0].style.width = (100 * w / (w + d)) + '%'; bar.children[1].style.width = (100 * d / (w + d)) + '%'; }
    // each part's share, after its amount
    if (w + d > 0) [w, d].forEach((x, i) => {
      if (!b[i]) return;
      const p = document.createElement('em');
      const pc = 100 * x / (w + d);
      p.textContent = pc > 0 && pc < 1 ? '<1%' : Math.round(pc) + '%';
      b[i].after(p);
    });
  }
}
['bal-total', 'bal-split', 'bal-upd'].forEach(id => {
  const el = document.getElementById(id);
  if (el) new MutationObserver(mirror).observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
});

function apply(){
  const on = WIDE.matches;
  document.documentElement.classList.toggle('dk', on);
  rail(on);
  if (on) split(); else join();
}
WIDE.addEventListener('change', apply);
apply();

/* Stake and Vote on a wide screen, like Home: two columns. The left one
   holds what is mine (the stake ring, its tiles and actions; my voting power
   and what is being voted now) and stays in view; the right one holds the
   lists (validators, unstaking; recent proposals). Each screen draws its body
   again on every refresh, so the columns are made again after each drawing.
   Narrower than 1100 px, the body is put back as it was drawn. */
const SPLITS = {
  'stk-body': { left: el => el.matches('.stk-hero, .stk-bigacts, .stk-steps') },
  // everything before the "Recent" heading is the left column
  'gov-body': { rightFrom: el => el.classList.contains('head') && !!el.nextElementSibling && el.nextElementSibling.classList.contains('gv-recent') },
};
function unsplit(box){
  const cur = box.querySelector(':scope > .dk-split');
  if (!cur) return;
  [...cur.querySelector('.dk-l').children, ...cur.querySelector('.dk-r').children].forEach(c => box.insertBefore(c, cur));
  cur.remove();
}
function resplit(id){
  const box = document.getElementById(id);
  if (!box) return;
  if (!WIDE.matches) { unsplit(box); return; }
  const kids = [...box.children];
  if (kids.length === 1 && kids[0].classList.contains('dk-split')) return;     // already in columns
  // Decide both columns before anything moves (Pablo, #53): when one of them
  // would be empty (no "Recent" heading, a failed request), nothing is
  // touched, so the observer sees no change and does not run again.
  const cur = box.querySelector(':scope > .dk-split');
  const all = cur ? [...cur.querySelector('.dk-l').children, ...cur.querySelector('.dk-r').children, ...kids.filter(k => k !== cur)] : kids;
  const rule = SPLITS[id];
  const left = [], right = [];
  let toRight = false;
  for (const k of all) {
    if (rule.rightFrom) { if (!toRight && rule.rightFrom(k)) toRight = true; (toRight ? right : left).push(k); }
    else (rule.left(k) ? left : right).push(k);
  }
  if (!left.length || !right.length) { if (cur) unsplit(box); return; }        // as drawn
  const wrap = document.createElement('div'); wrap.className = 'dk-split';
  const l = document.createElement('div'); l.className = 'dk-l';
  const r = document.createElement('div'); r.className = 'dk-r';
  l.append(...left); r.append(...right);
  wrap.append(l, r);
  box.append(wrap);
  if (cur) cur.remove();
}
Object.keys(SPLITS).forEach(id => {
  const box = document.getElementById(id);
  if (box) new MutationObserver(() => resplit(id)).observe(box, { childList: true });
});
WIDE.addEventListener('change', () => Object.keys(SPLITS).forEach(resplit));
Object.keys(SPLITS).forEach(resplit);
