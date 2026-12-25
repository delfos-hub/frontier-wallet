/* One invitation per wallet page on this device. The tutorial is read-only:
   selectors locate a control, never read its value or trigger its action.
   Keep setup, recovery, unlock and confirmation screens out of this list. */
const TOURS = {
  home: [
    ['.wtop', 'Wallets', 'Select the wallet name to switch wallets. Select the address below it to copy it.'],
    ['.bal, .dk-bal', 'Total balance', 'This estimate includes your wallet and DeFi positions. Refresh it to check for changes.'],
    ['#home-acts', 'Wallet actions', 'Receive shows your address. Sending, swapping and P2P trading require a wallet that can sign.'],
    ['#hm-seg', 'Tokens', 'Switch between tokens and NFTs here. Open a token to see its balance and history.'],
  ],
  receive: [
    ['#rc-qr', 'Receive', 'The sender can scan this code to get your public address on Terra Classic.'],
    ['#rc-copy', 'Copy address', 'Share only the public address. Never share your recovery phrase.'],
  ],
  send: [
    ['#sd-token', 'Asset', 'Choose what to send. The available balance changes with the asset.'],
    ['#send-to', 'Recipient', 'Check the entire address and make sure the recipient accepts transfers on Terra Classic.'],
    ['#send-memo', 'Memo, optional', 'If an exchange provides a memo, copy it exactly or the deposit may be lost.'],
    ['#send-review', 'Network fee', 'Review the amount, recipient and fee before confirming. A transfer cannot be undone.'],
  ],
  swap: [
    ['#sw-from', 'You pay', 'Choose the token to spend and enter the amount.'],
    ['#sw-to', 'You receive', 'Choose the other token. The amount shown is an estimate that can change.'],
    ['#sw-go', 'Swap', 'Check the minimum you will receive and the fees before confirming.'],
  ],
  stake: [
    ['.stk-hero', 'Staking', 'Delegating LUNC can earn rewards. After unstaking, you must wait before you can spend it.'],
    ['.stk-pop, .stk-card-top', 'Validators', 'Compare validators and their commission. This is the share they keep from rewards.'],
  ],
  gov: [
    ['.gv-power, .gvd-stats .gvd-tile:nth-child(2)', 'Your voting power', 'Your share of all staked LUNC determines the weight of your vote.'],
    ['.gv-card, .gv-row, .gvd-item', 'Governance', 'Open a proposal to read the changes, check the deadline and see the votes.'],
  ],
  activity: [
    ['#ac-chips', 'Activity', 'Filter the history by type to find a transfer, swap or other transaction.'],
    ['.ac-row, #ac-list .empty', 'Transaction', 'Open a transaction to check its status, fee and hash. The hash identifies it in the explorer.'],
  ],
  bridge: [
    ['.br-form-top', 'Status', 'Check the route status first. When a route is paused, do not use it on other sites either.'],
    ['#br-routes', 'Routes', 'These are the reserves locked for each route. Check when they were last read.'],
  ],
  token: [
    ['.tk-balcard', 'Your balance', 'See how much of this token you hold and its estimated value when a price is available.'],
    ['#tk-mkt', 'Market', 'Check where the price comes from. A listed price does not guarantee a swap at that rate.'],
    ['#tk-act', 'Recent activity', 'Look here for recent transactions involving this token.'],
  ],
  earn: [
    ['.tk-balcard', 'DeFi positions', 'This estimate groups your positions in staking, farms and pools. Open one for details.'],
    ['#earn-rescan', 'Scan again', 'Scan again to look for changes in your positions and rewards.'],
  ],
  epos: [
    ['.tk-balcard', 'Your position', 'Check the estimated value of this position and your share when available.'],
    ['#ep-holds', 'Inside', 'These are the assets in the position. Any pending rewards are shown separately below.'],
  ],
  p2p: [
    ['.p2p-top', 'P2P market', 'Here you trade with other people. Compare the price, limits and terms of each offer.'],
    ['#p2p-frame', 'Confirm in Frontier', 'Frontier shows a separate request to sign. Reject it if the details differ from the offer.'],
  ],
  gram: [
    ['.gx-tabs', 'Offers', 'Buy LUNC with GRAM on TON or sell LUNC to receive GRAM. Check which side you selected.'],
    ['.gx-bar', 'Your LUNC', 'Check the network and your LUNC balance. Refresh to follow offers and deals.'],
  ],
  tron: [
    ['.gx-tabs', 'Offers', 'Buy LUNC with USDT on Tron or sell LUNC to receive USDT. Check which side you selected.'],
    ['.gx-bar', 'Your LUNC', 'Check the network and your LUNC balance. Refresh to follow offers and deals.'],
  ],
  dev: [
    ['.dv-head .dv-net', 'Testnet', 'Check the test network here. Its coins have no real value.'],
    ['#dv-fc-go', 'Faucet', 'The faucet provides test coins for trying transfers and contracts.'],
  ],
  tsend: [
    ['#dv-to', 'Send test coins', 'Check the recipient on the test network, then choose the amount and asset.'],
    ['#dv-send-sim', 'Check the fee', 'Estimate the fee before sending. This check does not send any coins.'],
  ],
  settings: [
    ['#set-wallets', 'Wallets', 'Switch wallets, add one or follow a public address in read-only mode.'],
    ['#set-lang', 'Language', 'Choose the language for the wallet and its tutorials on this device.'],
    ['#set-tours', 'Page tutorials', 'Turn tutorials off here. Turn them back on to see each one again on your next visit.'],
  ],
};

const KEY = 'fw:tours';
const screens = Object.keys(TOURS);
function preferences(){
  let off = false;
  const seen = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    off = saved?.off === true;
    if (Array.isArray(saved?.seen)) {
      for (const id of screens) if (saved.seen.includes(id)) seen.add(id);
    }
  } catch (e) {}   // unavailable storage: keep the choice for this session
  function save(){
    try { localStorage.setItem(KEY, JSON.stringify({ off, seen: [...seen] })); } catch (e) {}
  }
  return {
    get enabled(){ return !off; },
    offer(id){
      if (off || seen.has(id) || !screens.includes(id)) return false;
      seen.add(id);
      save();
      return true;
    },
    enable(on){
      off = !on;
      if (on) seen.clear();
      save();
    },
  };
}

// Both pieces live in the dialog's top layer. The apparent opening around
// the control is a shadow, never a hole a tap could pass through.
function position(area, card, spot, target){
  const a = area.getBoundingClientRect();
  const { width, height } = card.getBoundingClientRect();
  const gap = 16;
  const place = (x, y) => {
    card.style.left = Math.max(0, Math.min(a.width - width, x - a.left)) + 'px';
    card.style.top = Math.max(0, Math.min(a.height - height, y - a.top)) + 'px';
  };
  const center = () => place(a.left + (a.width - width) / 2, a.top + (a.height - height) / 2);
  spot.hidden = true;
  if (!target) return center();
  const pane = target.closest('.as-modal, #tabs');
  const bar = target.closest('.step:not(.as-modal)')?.querySelector(':scope > .bar');
  const top = a.top + (bar?.offsetHeight || 0);
  let r = target.getBoundingClientRect();
  if (r.top < top || r.bottom > a.bottom || pane) {
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    r = target.getBoundingClientRect();
  }
  const right = r.right + gap + width <= a.right;
  const left = r.left - gap - width >= a.left;
  if (!right && !left && r.top - a.top < height + gap && a.bottom - r.bottom < height + gap) {
    // At the end of a page there may be no more room to scroll down.
    // Pick the edge that leaves most of the control and the card in view.
    const scroller = pane || document.scrollingElement;
    const remaining = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    const high = Math.max(top, r.top - remaining);
    const low = Math.min(a.bottom - r.height, r.top + scroller.scrollTop);
    const above = low - a.top, below = a.bottom - high - r.height;
    scroller.scrollTop += r.top - (above > below ? low : high);
    r = target.getBoundingClientRect();
  }
  const middle = r.top + (r.height - height) / 2;
  let start = Math.max(r.top, top), end = Math.min(r.bottom, a.bottom);
  if (right || left) place(right ? r.right + gap : r.left - width - gap, middle);
  else {
    const x = r.left + (r.width - width) / 2;
    // A tall panel (the market frame, for example) may only fit in part.
    if (r.bottom + gap + height <= a.bottom || r.top - a.top < a.bottom - r.bottom) {
      end = Math.min(end, a.bottom - gap - height);
      place(x, end + gap);
    } else {
      start = Math.max(start, a.top + height + gap);
      place(x, start - gap - height);
    }
  }
  // A full-width control can extend behind the system buttons in landscape.
  const x1 = Math.max(a.left, r.left), x2 = Math.min(a.right, r.right);
  if (end <= start || x2 <= x1) return center();
  Object.assign(spot.style, {
    top: start - a.top - 5 + 'px', left: x1 - a.left - 5 + 'px',
    width: x2 - x1 + 10 + 'px', height: end - start + 10 + 'px',
  });
  spot.hidden = false;
}

function install(){
  const $ = sel => document.querySelector(sel);
  const dialog = $('#page-tour'), settings = $('#set-tours');
  // An older webview without modal dialogs cannot keep the wallet inert.
  if (!dialog?.showModal || !window.ResizeObserver || !settings) return;
  const area = $('.tour-area'), card = $('.tour-card'), spot = $('.tour-spot');
  const next = $('#tour-next'), back = $('#tour-back'), progress = $('#tour-progress');
  const invites = new Map();
  let prefs = preferences(), active = null, index = 0, scroll, frame;
  const current = () => $('.step.on.as-modal') || $('.step.on');
  const interrupts = '.sw-sheet, #nt-card, #nft-sheet, #dev-ask';
  const blocked = () => $('.sync-ask, .crash.on') || $(':is(' + interrupts + '):not([hidden])');

  function paintSettings(){
    settings.hidden = false;
    settings.setAttribute('aria-checked', String(prefs.enabled));
    $('#tour-state').textContent = prefs.enabled ? 'On' : 'Off';
    $('#tour-hint').textContent = prefs.enabled
      ? 'Show a tutorial on the first visit to each page.' : 'Turn back on to see each tutorial again.';
    if (!prefs.enabled) {
      for (const invite of invites.values()) invite.hidden = true;
      close();
    }
  }
  function enable(on){ prefs.enable(on); paintSettings(); }
  settings.addEventListener('click', () => enable(!prefs.enabled));
  window.addEventListener('storage', e => {
    if (e.key === KEY || e.key === null) { prefs = preferences(); paintSettings(); }
  });

  // The invitation leaves the whole screen usable. An ignored invitation,
  // like a skipped or finished one, does not reappear on the next visit.
  // A desktop window can be open alongside the page underneath it.
  const pages = new MutationObserver(navigate);
  let previous;
  function navigate(){
    const page = current();
    // Narrowing the window can hide the page behind a desktop dialog
    // without changing the current page.
    for (const [screen, invite] of invites) {
      if (!invite.hidden && !screen.classList.contains('on')) invite.hidden = true;
    }
    if (page === previous) { schedule(); return; }
    previous = page;
    if (active && active !== page) close(false);
    if (invites.has(page) && prefs.offer(page.id.slice(3))) invites.get(page).hidden = false;
  }
  function dismiss(page){
    const invite = invites.get(page);
    const focused = invite.contains(document.activeElement);
    invite.hidden = true;
    if (focused && current() === page) focusPage(page);
  }
  function focusPage(page){
    page.tabIndex = -1;
    page.focus({ preventScroll: true });
  }
  for (const page of document.querySelectorAll('.step')) {
    pages.observe(page, { attributes: true, attributeFilter: ['class'] });
    if (!screens.includes(page.id.slice(3))) continue;
    const invite = $('#tour-invite').content.firstElementChild.cloneNode(true);
    // Leave the page heading, Back button and any market pause notice first.
    const header = page.querySelector('.br-stop, #gx-status, #tr-status') ||
      page.querySelector(':scope > :is(.fw-brand, .lede, .tk-head, .head, .dv-head, .dv-tsub, .p2p-top)') ||
      page.querySelector(':scope > .bar');
    if (header) header.after(invite); else page.prepend(invite);
    invites.set(page, invite);
    invite.querySelector('.tour-start').addEventListener('click', () => {
      if (page !== current() || blocked() || active || invite.hidden) return;
      active = page;
      scroll = [window.scrollY, page.scrollTop];
      invite.hidden = true;
      show(0);
      document.body.classList.add('touring');
      dialog.showModal();
      watch();
    });
    invite.querySelector('.tour-skip').addEventListener('click', () => dismiss(page));
    invite.querySelector('.tour-off').addEventListener('click', () => { dismiss(page); enable(false); });
  }

  function show(i){
    const steps = TOURS[active.id.slice(3)];
    index = i;
    const [, title, text] = steps[i];
    $('#tour-title').textContent = title;
    $('#tour-text').textContent = text;
    $('#tour-count').textContent = 'Step ' + (i + 1) + ' of ' + steps.length;
    progress.max = steps.length;
    progress.value = i + 1;
    back.disabled = i === 0;
    next.textContent = i === steps.length - 1 ? 'Done' : 'Next';
    if (back.disabled && dialog.open) next.focus({ preventScroll: true });
    card.scrollTop = 0;
    schedule();
  }
  function close(restore = true){
    if (!active) return;
    const page = active;
    active = null;
    cancelAnimationFrame(frame);
    frame = null;
    sizes.disconnect();
    changes.disconnect();
    dialog.close();
    document.body.classList.remove('touring');
    spot.hidden = true;
    if (restore && page === current()) {
      window.scrollTo(0, scroll[0]);
      page.scrollTop = scroll[1];
      focusPage(page);
    }
  }
  back.addEventListener('click', () => show(index - 1));
  next.addEventListener('click', () => {
    if (index + 1 === TOURS[active.id.slice(3)].length) close();
    else show(index + 1);
  });
  dialog.querySelector('.tour-skip').addEventListener('click', () => close());
  dialog.querySelector('.tour-off').addEventListener('click', () => enable(false));
  dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
  // A tap or Escape in the tutorial must not also close the Send/Swap window.
  dialog.addEventListener('pointerdown', e => e.stopPropagation());
  dialog.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key !== 'Tab') return;
    const first = back.disabled ? next : back, last = dialog.querySelector('.tour-off');
    if (e.target === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  });
  document.addEventListener('frontier:locked', () => close(false));
  document.addEventListener('frontier:wallet', () => close(false));

  // Watch only during a tour. Give priority to a signing request, wallet
  // notification or other sheet, even if it arrives between steps.
  const sizes = new ResizeObserver(schedule);
  const changes = new MutationObserver(() => {
    if (blocked()) close(false);
    else schedule();
  });
  function watch(){
    for (const el of [area, card, active]) sizes.observe(el);
    // Capacitor can swap left and right insets without resizing the viewport.
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    for (const el of document.querySelectorAll(interrupts)) {
      changes.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    }
    changes.observe(document.body, { childList: true });
    changes.observe(active, { childList: true, subtree: true });
    const crash = $('.crash');
    if (crash) changes.observe(crash, { attributes: true, attributeFilter: ['class'] });
  }
  function schedule(){
    if (!active || frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!active) return;
      const [selector] = TOURS[active.id.slice(3)][index];
      // Balances move to the rail on desktop. Lists may still be loading,
      // or be replaced while their step is on screen.
      const target = [...document.querySelectorAll(selector)].find(el =>
        (active.contains(el) || el.closest('#tabs')) && el.offsetWidth && el.offsetHeight)
        || active.querySelector(':scope > .head');
      position(area, card, spot, target);
    });
  }
  paintSettings();
  navigate();
}

if (typeof document !== 'undefined') install();
export { TOURS, preferences };
