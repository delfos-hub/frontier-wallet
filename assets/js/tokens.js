import { CW20, KNOWN_CW20, KNOWN_IBC, LCD, NATIVE, THIN_LUNC, amt, chainLogo, clean, esc, fmt, getJSON, iconHTML, paintIcons, prices, smart, usd } from './chain.js';
import { DEC, cacheGet, cacheGetStale, cacheSet, cl8yList, graph, graphReady, knownAsset, mapLimit, mapPrice, marketComplete, owLogo, owMarket, poolPrice, txCandidates } from './market.js';
import { $, go } from './shell.js';

// keep=true means this contract is on the address's list, so it earns a row
// even at zero. Only an unknown contract has to prove itself with a balance.
// Without `known`, the balance is read here, under its own number taken as it
// is asked, and the answer goes into the wallet's ledger (#91 reviews). A
// token whose details do not answer keeps the details it had: a row is not
// lost because token_info timed out while its balance was read.
const UNREAD_RETRY = 15 * 60 * 1000;
async function tokenRow(c, addr, known, keep){
  const k = 'cw20:' + c;
  try {
    // The symbol, the decimals and the logo were fixed when this contract was
    // deployed. Only the balance is worth asking about again.
    let fixed = cacheGet('ti:' + c);
    // a record whose logo could not be read asks again (see below), at most
    // every UNREAD_RETRY: a logo that can never be downloaded is not worth
    // three queries on every read
    if (fixed && fixed.logoUnread && Date.now() - Number(fixed.logoUnread) >= UNREAD_RETRY) fixed = null;
    const seq = known === undefined ? ++ASK : null;
    const [info, bal, mkt] = await Promise.all([
      fixed ? null : smart(c, { token_info: {} }).catch(() => null),
      known === undefined
        ? smart(c, { balance: { address: addr } }).catch(() => null)
        : Promise.resolve({ data: { balance: known } }),
      fixed ? null : smart(c, { marketing_info: {} }).catch(() => null)
    ]);
    if (!fixed && info && info.data && typeof info.data.decimals === 'number') {
      const t = info.data;
      const lg = await chainLogo(c, mkt).catch(() => null);
      const prev = cacheGetStale('ti:' + c);
      fixed = {
        sym: t.symbol,
        dec: t.decimals,
        note: t.name,
        // the contract's own logo first, then the map's. Eight of your tokens
        // have nothing in marketing_info, and the chain simply has no picture
        // for them - it has to come from somewhere else or not at all.
        // A read that failed is not a token without a logo: the logo the
        // last record had stays rather than being cached away for 6 hours.
        logo: lg || owLogo(c) || (prev && prev.logo) || null
      };
      // marketing_info, or the download of an embedded logo, did not answer:
      // the record is used, and asked again on the next read
      // (not when the market map gave one: the row has a logo either way)
      if (!lg && !owLogo(c) && (!mkt || !!(mkt.data && mkt.data.logo))) fixed.logoUnread = Date.now();
      cacheSet('ti:' + c, fixed);
    }
    if (!fixed) {
      // token_info did not answer: the details this token had before, from
      // the last record (even an expired one) or the row this wallet knows
      const old = cacheGetStale('ti:' + c);
      const m = metaOf(addr, k);
      if (old && old.dec != null) fixed = old;
      else if (m && m.dec != null) fixed = { sym: m.sym, dec: m.dec, note: m.note, logo: m.logo || null };
      else return null;
    }
    /* Laid over the record when it is read, not when it is written.
       The issuer's list outranks the contract's own string - CL8Y ships as
       "CL8Y-cb" and is called CL8Y everywhere it is traded, including by the
       people who issued it. Doing this at write time meant the six hour cache
       kept the old name for everyone who already had a record, which is
       everyone; a name published tomorrow would have waited for the record to
       expire before it appeared. */
    const pub = knownAsset('cw20:' + c);
    const own = KNOWN_CW20[c];   // our own naming wins over any list
    // cleaned on every read, so a record cached before this rule is safe too
    const d = { symbol: clean((own && own.sym) || (pub && pub.sym) || fixed.sym, 16) || '?',
                decimals: fixed.dec, name: clean((own && own.note) || fixed.note, 40) };
    if (own && own.logo) fixed = Object.assign({}, fixed, { logo: own.logo });
    else if (pub && pub.logo && !fixed.logo) fixed = Object.assign({}, fixed, { logo: pub.logo });
    DEC['cw20:' + c] = d.decimals;
    // No pricing here. A balance is the one read that has to happen; a price is
    // many, and making the row wait on them is what left the screen empty.
    // dec travels with the row. It was used to compute v and then thrown away,
    // and every reader downstream had to assume six.
    const row = { sym: d.symbol, v: 0, dec: d.decimals, note: d.name,
                  logo: fixed.logo, pool: null, contract: c,
                  // fixed price only for the exact contract in KNOWN_CW20
                  usd: own && own.usd != null ? own.usd : undefined };
    // An answer without a valid balance is not a zero: the row keeps the
    // amount this wallet last read, marked unread, or is left out when there
    // is none. A valid answer, a zero included, is a reading.
    const raw = cwAmount(bal);
    if (raw !== null) {
      row.v = amt(raw, d.decimals);
      if (seq !== null) take(addr, k, raw, seq);
      setMeta(addr, k, row);
    } else {
      const e = entryOf(addr, k);
      if (!e || !keep) return null;
      row.v = valOf(e, d.decimals); row.unread = true;
      setMeta(addr, k, row);
    }
    if (!(row.v > 0) && !keep) return null;
    return row;
  } catch (e) { return null; }   // a dead contract must not take the screen down
}

// Prices whatever rows are on screen and redraws once. Called after each
// render, so an early list gets its numbers as soon as the market is readable.
// What staking, the fee check and the send screen's "max" spend from: the
// open wallet's newest accepted LUNC reading, the same one Home shows. Another
// wallet's LUNC is never used; nothing read yet for this one is 0 (#91 review).
const luncRaw = () => { const e = entryOf(LAST_ADDR, 'native:uluna'); return e && e.raw != null ? Number(e.raw) : 0; };

/* ---------------- the address's own token list ----------------
   This is the wallet's memory of what you hold, and it is only ever added to.
   A sweep that came back short must never be able to shorten it - that is how
   a token drops off the screen and then stops being looked for at all.
*/
function registry(addr){
  const r = cacheGetStale('reg:' + addr);
  if (Array.isArray(r)) return r;
  // first run after the change: adopt whatever the old list knew, so nobody
  // has to rediscover a wallet they already had
  const old = cacheGetStale('held:' + addr);
  const seed = Array.isArray(old) ? old : [];
  cacheSet('reg:' + addr, seed);
  return seed;
}

function remember(addr, contracts){
  const merged = registry(addr).concat(contracts.filter(Boolean));
  const out = merged.filter((c, i, a) => a.indexOf(c) === i);
  cacheSet('reg:' + addr, out);
  return out;
}

function forget(addr, contract){
  cacheSet('reg:' + addr, registry(addr).filter(c => c !== contract));
}

const keyOfRow = r => r.contract ? 'cw20:' + r.contract : 'native:' + r.denom;

/* One walk per session, and only on demand.
   Nothing here is speculative: it runs when rows exist that cannot be priced
   any other way, after they have already been drawn without prices. */
let FILLING = false;
function fillDeferred(list, found, px){
  if (FILLING || graphReady()) return;
  FILLING = true;
  graph()
    .then(function () { return priceRows(list, found, px); })
    .catch(function () {});
}

let PRICING = 0;
async function priceRows(list, found, px){
  const mine = ++PRICING;
  // Three things disqualify a row, not one. `tried` means it was asked and the
  // market had no answer; asking again in the same load produces the same
  // silence. `asking` means an earlier pass is in flight on it right now -
  // without that flag the sweep's pass re-requested every token the opening
  // pass had not finished paying for yet.
  //
  // `deferred` is the exception to `tried`: the row was not answered, it was
  // set aside because pricing it needed a market map nobody had yet. Once the
  // sweep has built one, it is worth asking again - and only then.
  // Asked once here rather than once per row: it reads a stored pair list of
  // several hundred entries out of localStorage, and nothing can build the
  // graph between this line and the end of this pass anyway.
  const ready = graphReady();
  // An IBC denom has no contract, and the filter asked for one - so USDC, which
  // the map prices in a single hop, was never even in the list. What decides is
  // whether the market can be asked about it, not which shape of address it
  // happens to have. uluna and uusd stay out: their price comes from the feed.
  const todo = found.filter(r => (r.contract || (r.denom && r.denom.slice(0, 4) === 'ibc/')) &&
    !r.pool && !r.asking && unitOf(r, px) == null &&
    (!r.tried || (r.deferred && ready)));
  if (!todo.length) return;
  todo.forEach(r => { r.asking = true; r.deferred = false; });

  // What can be answered from a direct pool or a bonding curve, which is most
  // of any wallet. Drawn as soon as it is in, so the screen fills instead of
  // waiting on whichever token is slowest.
  const quick = await mapLimit(todo, 10, r => (r.contract
    ? poolPrice(r.contract, true)
    : mapPrice(keyOfRow(r))).catch(() => null));
  // Recorded BEFORE the staleness check. An answer belongs to the row, not to
  // the pass that fetched it; discarding it because a newer pass had started
  // meant the newer pass repeated every request the first one had just paid
  // for. Only the drawing is stale, not the data.
  // tried, whatever the answer. Without this a row with no price is
  // indistinguishable from a row whose price has not been asked for yet.
  todo.forEach((r, i) => { if (quick[i]) readPool(r, quick[i]); r.tried = true; r.asking = false; });
  if (mine !== PRICING) return;   // a newer pass owns the screen
  renderTokens(list, found, px, LAST.hint);

  // The rest have no direct pool and no curve, so pricing them means routing
  // through other pools, which means the whole market map. That comment above
  // poolPrice - nothing that runs while someone is watching the screen should
  // start a cold graph - was true, but this call was the one starting it: a
  // thousand reads fired in the background of an ordinary open, quietly eating
  // the same six-wide queue everything else was waiting in.
  //
  // Set aside instead. The daily sweep builds the map for its own reasons and
  // the pass that follows it picks these up; the scan button forces the same
  // thing on demand. A handful of tokens priced a load late beats every load
  // being slow.
  const rest = todo.filter(r => !r.pool);
  if (!rest.length) return;

  // Two hops, off the map, before anything is deferred. UST1 has no pool
  // against LUNC at all - it trades against cUSTC - and that used to mean
  // waiting for a sweep to build a graph. The map already knows both legs.
  const hop = await mapLimit(rest, 4, r => mapPrice(keyOfRow(r)).catch(() => null));
  rest.forEach((r, i) => { if (hop[i]) readPool(r, hop[i]); });

  // Whatever two hops could not reach is where the full graph would have been
  // the only answer, and that is still not worth building while someone is
  // looking at the screen.
  const left = rest.filter(r => !r.pool);
  if (left.length && !ready) {
    left.forEach(r => { r.deferred = true; });
    // The walk is the only thing that can answer for these, and this is the
    // wallet's own list saying which. Started behind the finished screen rather
    // than in front of it, and once per session - the sweep would get here
    // eventually, but "eventually" is up to a day away on a device that swept
    // this morning.
    fillDeferred(list, found, px);
  } else if (left.length) {
    const slow = await mapLimit(left, 4, r => (r.contract
      ? poolPrice(r.contract)
      : Promise.resolve(null)).catch(() => null));
    left.forEach((r, i) => { if (slow[i]) readPool(r, slow[i]); });
  }
  rest.forEach(r => { r.tried = true; r.asking = false; if (r.pool) r.deferred = false; });
  if (mine !== PRICING) return;
  renderTokens(list, found, px, LAST.hint);
}

/* A row's dollar price, looked up by what the row IS, never by its symbol.
   Anyone can deploy a CW20 called USDT, LUNC or USDC.n and airdrop it; keyed
   by symbol, it would borrow the real token's price and show a believable
   dollar balance - a common scam. So:
     - a fixed price (usd) set on the row from our own maps, which match the
       full contract address or IBC denom;
     - the price feed only for the two native denoms it is about;
     - anything else is priced from its own pool, or not at all. */
const FEED = { uluna: 'LUNC', uusd: 'USTC' };
function unitOf(t, px){
  if (t.usd != null) return t.usd;
  // Straight from the maps as well, by the same full address or denom, so a
  // row built elsewhere (the swap screen's receive side, a snapshot saved
  // before rows carried usd) is priced the same as a fresh one.
  const kc = t.contract && KNOWN_CW20[t.contract];
  if (kc && kc.usd != null) return kc.usd;
  const ki = t.denom && KNOWN_IBC[t.denom];
  if (ki && ki.usd != null) return ki.usd;
  if (t.denom && FEED[t.denom] && px[FEED[t.denom]]) return px[FEED[t.denom]];
  return null;
}

// What a row is worth, or null. Same inputs, same arithmetic as the list.
function fiatOf(t){
  const px = (LAST && LAST.px) || {};
  if (!t) return null;
  const u = unitOf(t, px);
  if (u != null) return (t.v || 0) * u;
  if (t.pool && px.LUNC) return (t.v || 0) * t.pool.inLunc * px.LUNC;
  return null;
}

/* The same, from a price that is from now: a fixed one, the feed's, or a pool
   read here within POOL_TTL. A row drawn from the saved list keeps the pool of
   that day, twelve hours old perhaps: good enough to show the row, not to value
   today's reserves of a position with it (#135 review 7). */
function fiatNow(t){
  const px = (LAST && LAST.px) || {};
  if (!t) return null;
  return unitOf(t, px) != null || (t.pool && Date.now() - (POOL_AT.get(t.pool) || 0) < POOL_TTL) ? fiatOf(t) : null;
}

let SUNSET_CLOSED = false;
const HOME_NOTE = 'LUNC and USTC use a price feed. Everything else is priced from pools on chain, ' +
  'following a route to LUNC when there is no direct pair. The depth shown is the narrowest pool ' +
  'on that route, because that is the leg a real sale has to fit through.';

let HIDE_DUST = false;
try { HIDE_DUST = localStorage.getItem('fw:dust') === '1'; } catch (e) {}
let LAST = { found: [], px: {}, hint: '' };
// The order the list is drawn in, settled at the end of a complete reading and
// held through the incomplete ones that follow.
let ORDER = [];
// True while the market sweep is still running, which is exactly the window in
// which the total is real but incomplete. TOTAL_SHOWN is the last one that was
// not.
let SWEEPING = false, TOTAL_SHOWN = null;
// set by the button; makes the next load do a full sweep regardless of when
// the last one ran
let FORCE_SWEEP = false;
const nap = ms => new Promise(r => setTimeout(r, ms));
// The find new button doubles as the progress line while a sweep runs.
function scanProgress(done, total){
  const b = document.getElementById('tok-scan');
  if (!b || !b.dataset.busy) return;
  b.textContent = total ? 'looking ' + done + '/' + total : 'looking...';
}
// the address the visible list belongs to
let LAST_ADDR = null;
// One pass at a time, and not more often than the chain produces blocks.
let RUNNING = false, LOADED_AT = 0;
// which address the running pass reads, and which pass is the latest
let RUN_FOR = '', RUN_GEN = 0;
// This node answers 501 to denom_traces: the endpoint is not built here, and
// it will not be built by the next open either. That is a fact about the node,
// worth learning once a session rather than rediscovering with two sequential
// requests in front of every first paint.
let IBC_TRACES = true;
// What each token was worth the last time a sweep finished. A price that
// blinks out to "no price" on every refresh reads as the token having lost its
// market, which is a far bigger claim than "not asked yet".
const PRICE_SEEN = {};
/* The pool each row was last priced from, and when.
   Every refresh used to build its rows from nothing, so every row was
   unpriced until its pool had been read again - and for those seconds the
   list fell back to last-known figures drawn grey. A pool read a minute ago
   is as good as one read now for a wallet screen, so it is reused, and only
   pools older than POOL_TTL are asked again, quietly, behind numbers that
   are already on screen. */
const POOL_SEEN = {};
const POOL_TTL = 3 * 60 * 1000;
// when each pool was read from the chain, by this page. One that is not in
// here came with the saved list, whichever pass draws it (#135 review 7)
const POOL_AT = new WeakMap();
function readPool(r, pool){ r.pool = pool; POOL_AT.set(pool, Date.now()); }
function reusePools(rows){
  const now = Date.now();
  rows.forEach(function (r) {
    if (!r || r.pool) return;
    const s = POOL_SEEN[rowKey(r)];
    if (s && now - s.at < POOL_TTL) { r.pool = s.pool; r.tried = true; }
  });
}

// anything that rounds to $0.00 on screen counts as dust
const DUST = 0.005;

// LUNC and USTC are pinned above the list. Both slots stay put even when one is
// empty: a zero on a core asset is exactly the number a user came to check, and
// a panel that changes shape with the balance is a panel you cannot trust.
const CORE_SYMS = ['LUNC', 'USTC'];
// What a row is, as far as the screen is concerned. Two rows with this same
// key are the same row grown older, and must be edited rather than replaced.
function rowKey(t){
  return t.contract || t.denom || ('sym:' + t.sym);
}

// The panel's shape never changes - two cells and a seam - so it is built once
// and edited afterwards. Rebuilding it threw away the two <img> elements the
// user looks at most, and they came back a letter at a time.
function renderCore(rows){
  const box = $('#core');
  if (!box) return;
  if (!box.querySelector('.core-cell')) {
    box.innerHTML = CORE_SYMS.map((sym, n) =>
      (n ? '<div class="core-seam"></div>' : '') +
      '<div class="core-cell" data-sym="' + sym + '">' +
        '<div class="core-top">' +
          '<span class="core-dot"></span>' +
          '<span class="core-sym">' + sym + '</span>' +
        '</div>' +
        '<div class="core-usd">\u2014</div>' +
        '<div class="core-qty">0</div>' +
      '</div>').join('');
  }
  let painted = false;
  CORE_SYMS.forEach(sym => {
    const cell = box.querySelector('.core-cell[data-sym="' + sym + '"]');
    if (!cell) return;
    const r = rows.find(x => x.t.sym === sym);
    // the placeholder dot becomes a real icon exactly once. A core asset shows
    // its logo even with no balance: the row only adds the contract's own
    // logo when there is one, the local file is found by the ticker anyway.
    if (cell.querySelector('.core-dot')) {
      cell.querySelector('.core-dot').outerHTML = iconHTML(r ? r.t : { sym: sym });
      painted = true;
    }
    const usdEl = cell.querySelector('.core-usd');
    const has = !!r && r.fiat !== null;
    setText(usdEl, has ? (r.shaky ? '\u2248' : '') + usd(r.fiat) : '\u2014');
    usdEl.classList.toggle('soft', !!(r && r.shaky));
    pulse(cell.querySelector('.core-qty'), fmt(r ? r.t.v : 0));
  });
  if (painted) paintIcons(box);
}

// Touching textContent when nothing changed still costs a layout pass on some
// webviews, and there are several redraws per load.
function setText(el, s){
  if (el && el.textContent !== s) el.textContent = s;
}

// Everything inside the <li> except the <li> itself, so the same markup builds
// a new row and is never used to rebuild an existing one.
function rowInner(r){
  const t = r.t;
  return iconHTML(t) +
    '<div class="row-main"><div class="row-name">' + t.sym + '</div>' +
    '<div class="row-amt"></div></div>' +
    '<div class="row-val"><div class="row-fiat"></div>' +
    '<div class="row-sub"></div></div>';
}

// A number that changed on its own deserves a glance, not a repaint: one soft
// pulse on that number, nothing on the ones that did not move.
function pulse(el, s){
  if (!el || el.textContent === s) return;
  const was = el.textContent;
  el.textContent = s;
  // nothing pulses on the first fill of a cold open: that is loading, not news
  if (TOTAL_SHOWN === null || !was || was === '\u2014' || !el.isConnected) return;
  el.classList.remove('bump');
  void el.offsetWidth;            // restart the animation if it is mid-way
  el.classList.add('bump');
}

function updateRow(el, r){
  const t = r.t;
  pulse(el.querySelector('.row-amt'), fmt(t.v) + (t.note ? ' \u00b7 ' + t.note : ''));
  const fiatEl = el.querySelector('.row-fiat');
  setText(fiatEl, r.fiat !== null ? (r.shaky ? '\u2248' : '') + usd(r.fiat) : '\u2014');
  fiatEl.classList.toggle('soft', !!r.shaky);
  const subEl = el.querySelector('.row-sub');
  setText(subEl, r.sub);
  subEl.style.color = (t.pool && t.pool.depth < THIN_LUNC) ? 'var(--gold)' : '';
  // A row can be drawn from a snapshot, which carries no logo, before the
  // contract's own picture has been read. When it arrives the icon is worth
  // one replacement - but only then, and only if a letter is still showing.
  const ic = el.querySelector('.sym');
  if (t.logo && ic && !ic.classList.contains('has-img') &&
      (ic.getAttribute('data-logo') || '') !== t.logo) {
    ic.outerHTML = iconHTML(t);
    paintIcons(el);
  }
}

/* Rows are matched to the elements already on screen by key, edited in place,
   and moved with insertBefore - which relocates a live node rather than
   building a new one, so an <img> that has finished loading stays loaded. The
   old code assigned innerHTML on every redraw, and with six redraws in a load
   every icon fell back to its letter six times while the browser fetched a
   picture it already had. */
function syncList(list, shown, emptyMsg){
  if (!shown.length) {
    if (!list.querySelector('li.empty')) list.innerHTML = '';
    const e = list.querySelector('li.empty');
    if (e) setText(e, emptyMsg);
    else {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = emptyMsg;
      list.appendChild(li);
    }
    return;
  }
  const gone = list.querySelector('li.empty');
  if (gone) gone.remove();

  const have = {};
  Array.prototype.forEach.call(list.querySelectorAll('li.row[data-k]'), el => {
    have[el.getAttribute('data-k')] = el;
  });

  let prev = null;
  const fresh = [];
  shown.forEach(r => {
    const k = rowKey(r.t);
    let el = have[k];
    if (el) {
      delete have[k];
      updateRow(el, r);
    } else {
      el = document.createElement('li');
      el.className = 'row';
      el.setAttribute('data-k', k);
      el.innerHTML = rowInner(r);
      updateRow(el, r);
      fresh.push(el);
    }
    const at = prev ? prev.nextSibling : list.firstChild;
    if (el !== at) list.insertBefore(el, at);
    prev = el;
  });
  for (const k in have) have[k].remove();
  fresh.forEach(el => paintIcons(el));
}
/* The big number is everything the address owns: the wallet plus what it has
   working in staking, farms and pools (defi.js reports that part). A wallet
   holding $0.21 next to $286 in DeFi read as an empty wallet. The line under
   the number splits the two. TOTAL_SHOWN stays the wallet alone - shares of
   "your wallet" on the token page are shares of what is spendable. */
let EXTRA = 0, EXTRA_EST = false, SHOWN_SUM = null;   // EXTRA_EST: the DeFi part holds an estimate
function showTotal(el){
  const sum = TOTAL_SHOWN + EXTRA;
  tweenTotal(el, SHOWN_SUM, sum);
  SHOWN_SUM = sum;
  // the wallet switcher shows each wallet's last total
  try { if (LAST_ADDR) localStorage.setItem('fw:tot:' + LAST_ADDR, String(sum)); } catch (e) {}
  drawSplit();
}
function drawSplit(){
  const el = $('#bal-split');
  if (!el) return;
  if (!(EXTRA > 0) || TOTAL_SHOWN === null) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = '<span>Wallet <b>' + usd(TOTAL_SHOWN) + '</b></span><i></i><span>DeFi <b>' + (EXTRA_EST ? '\u2248 ' : '') + usd(EXTRA) + '</b></span>';
}
function setExtraUsd(v, est){
  EXTRA = v > 0 ? v : 0;
  EXTRA_EST = !!est && EXTRA > 0;
  const el = $('#bal-total');
  if (el && TOTAL_SHOWN !== null) showTotal(el); else drawSplit();
}

/* The total moves to its new value instead of jumping to it - the way a
   balance changes in any wallet people trust. Only for a real change: a
   refresh that found the same money draws nothing at all. */
let TWEEN = 0;
function tweenTotal(el, from, to){
  // "about" in front while the DeFi part holds an estimate (Pablo, #49)
  const usdT = v => (EXTRA_EST ? '\u2248 ' : '') + usd(v);
  const done = usdT(to);
  if (from === null || from === undefined || !isFinite(from) || el.textContent === done ||
      Math.abs(to - from) < 0.005 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    TWEEN++;
    setText(el, done);
    return;
  }
  const id = ++TWEEN, t0 = performance.now(), ms = 450;
  (function step(now){
    if (id !== TWEEN) return;
    const k = Math.min(1, (now - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);
    setText(el, k < 1 ? usdT(from + (to - from) * e) : done);
    if (k < 1) requestAnimationFrame(step);
  })(t0);
}

function renderTokens(list, found, px, hint){
  // a reading of another wallet, finishing after a switch, is not drawn
  if (found && found.__addr && found.__addr !== LAST_ADDR) return;
  // an older pass of the same wallet (A, B, back to A while A still read)
  if (found && found.__gen && found.__gen !== RUN_GEN) return;
  found = ledgerView(found, LAST_ADDR);
  LAST = { found: found, px: px, hint: hint };

  const rows = found.map(t => {
    let fiat = null, sub = 'no price';
    const u = unitOf(t, px);
    if (u != null) {
      fiat = t.v * u;
      sub = '';
    } else if (t.pool && px.LUNC) {
      fiat = t.v * t.pool.inLunc * px.LUNC;
      // a curve is not a pool and should not be described as one
      sub = t.pool.bond
        ? 'bonding curve, ' + fmt(t.pool.depth) + ' LUNC' +
          (t.pool.status && t.pool.status !== 'OPEN' ? ' \u00b7 ' + t.pool.status.toLowerCase() : '')
        : t.pool.hops > 1
          ? t.pool.hops + ' hops \u00b7 narrowest leg ' + fmt(t.pool.depth) + ' LUNC'
          : (t.pool.depth < THIN_LUNC ? 'thin pool, ' : 'pool ') + fmt(t.pool.depth) + ' LUNC';
    }
    // A curve states its own price and is not a route, so it is never shaky.
    // Everything else that had to pass through a link this thin is a guess.
    const shaky = !!(t.pool && !t.pool.bond && t.pool.depth < THIN_LUNC);
    return { t: t, fiat: fiat, sub: sub, shaky: shaky };
  });

  // A native row carries no contract, so it fell out of this check entirely -
  // and with it LUNC and USTC, whose price comes from the feed rather than
  // from a pool. When the feed was slow or refused, the total declared itself
  // final while missing the two largest holdings, then jumped when the feed
  // came back. Other native denoms are excluded on purpose: an IBC balance has
  // no price here and never will, so waiting on one would dim the total for
  // good.
  const waiting = rows.some(r => r.fiat === null &&
    (r.t.contract ? !r.t.tried : CORE_SYMS.indexOf(r.t.sym) >= 0));
  // Two different questions were being answered by one flag. SWEEPING means
  // the list can still grow; `waiting` means the prices are still arriving.
  // Either one makes this reading provisional, and only a reading that is not
  // provisional may define, or retract, what a token is worth.
  const settling = SWEEPING || waiting;

  rows.forEach(function (r) {
    const k = r.t.sym;
    const key = rowKey(r.t);
    // the saved list's pools are hours old: shown, not reused
    if (r.t.pool && POOL_AT.has(r.t.pool)) POOL_SEEN[key] = { pool: r.t.pool, at: POOL_AT.get(r.t.pool) };
    if (r.fiat !== null) {
      // kept per unit, not as a dollar total: after a send the balance has
      // changed and the old total would be wrong for it. The first price a
      // token gets is kept even mid-load, so a later pass has something to
      // stand on; after that only complete readings may redefine it.
      if (r.t.v > 0 && (!settling || !PRICE_SEEN[k])) PRICE_SEEN[k] = { unit: r.fiat / r.t.v, sub: r.sub };
    } else if (settling && PRICE_SEEN[k] && PRICE_SEEN[k].unit !== undefined) {
      // Last known while this pass catches up, drawn the same as any other
      // price. It is seconds old; greying the whole list for that said
      // "something is wrong" on every refresh.
      r.fiat = PRICE_SEEN[k].unit * r.t.v;
      r.sub = PRICE_SEEN[k].sub;
    } else if (!settling) {
      // asked in full and no price came back: the old one is now a fiction
      delete PRICE_SEEN[k];
    }
  });

  // by value, not by count - a hundred dollars belongs above eight cents no
  // matter how many decimal places the cheaper token happens to have
  const rank = r => (r.fiat === null ? -1 : r.fiat);
  // ...but not while the values are still arriving. Sorting on a key that is
  // -1 now and four hundred a second from now means the row a finger is
  // reaching for has moved by the time it lands. The order is settled once,
  // when the reading is complete, and held until the next complete one; rows
  // found in between keep their place and newcomers go at the end.
  if (!settling || !ORDER.length) {
    rows.sort((a, b) => rank(b) - rank(a) || b.t.v - a.t.v);
    if (!settling) ORDER = rows.map(r => rowKey(r.t));
  } else {
    const pos = {};
    ORDER.forEach((k, i) => { pos[k] = i; });
    rows.sort((a, b) => {
      const ia = pos[rowKey(a.t)], ib = pos[rowKey(b.t)];
      if (ia === undefined && ib === undefined) return rank(b) - rank(a) || b.t.v - a.t.v;
      if (ia === undefined) return 1;
      if (ib === undefined) return -1;
      return ia - ib;
    });
  }

  const total = rows.reduce((a, r) => a + (r.fiat || 0), 0);
  // "no price" is not the same as "worth nothing" - TCO has no pool yet, and
  // hiding 4.8 million of it behind a dust filter would be a lie
  renderCore(rows);
  // pinned above, so the list must not repeat them
  const rest = rows.filter(r => CORE_SYMS.indexOf(r.t.sym) < 0);
  // "Hide $0" hides what is worth nothing *and* what has no price at all: the
  // dead Terra Classic stables (UKRW, UIDR, UJPY...) and dust with no pool.
  // They had no price, so the old filter kept them - right where the eye goes.
  // A CW20 still waiting for its first price stays until it has been asked.
  const shown = HIDE_DUST ? rest.filter(r => r.fiat !== null ? r.fiat >= DUST : !(r.t.tried || !r.t.contract)) : rest;

  syncList(list, shown, rest.length
    ? 'Everything priced here rounds to zero. Turn off hide $0 to see it.'
    : 'This address holds nothing yet.');
  // the hidden ones are still counted, so the number never lies about the wallet
  $('#tok-count').textContent = !rest.length ? ''
    : (shown.length < rest.length ? shown.length + ' of ' + rest.length : String(rest.length));
  // The list may fill in as tokens are found - that reads as progress. The
  // total may not: a number that drops to a fifth and climbs back looks like
  // money went missing, and after a swap that is a frightening thing to show.
  // A total is complete when every token in it has had its price asked for -
  // not when the sweep happens to be idle. The balances arrive long before the
  // prices do, and calling that moment "complete" is what froze $2.34 over a
  // list worth two hundred.
  const totalEl = $('#bal-total');
  // The total waits for prices, not for the sweep. A sweep is the daily hunt
  // for tokens this address has never shown; on a fresh install it runs for a
  // couple of minutes, and holding the total for all of it froze an early
  // partial figure ($0.20 over a $45 wallet) for exactly that long. Anything
  // the sweep finds only adds a row, and the total follows it.
  if (!waiting) {
    TOTAL_SHOWN = total;
    totalEl.classList.remove('stale');
    showTotal(totalEl);
  } else if (TOTAL_SHOWN !== null) {
    // A complete figure is already on screen. It stays exactly as it is until
    // the next complete one replaces it - no dimming, no partial sums.
  } else {
    // Dimmed and climbing as prices land. It reads as loading, which is what
    // it is; a frozen figure reads as final, which it is not.
    totalEl.textContent = usd(Math.max(total, waiting ? 0 : (TOTAL_SHOWN || 0)));
    totalEl.classList.add('stale');
  }
  // on a cold start there is nothing honest to put here yet, so the placeholder
  // stays until the sweep finishes
  $('#home-note').textContent = hint || HOME_NOTE;
  const nob = found.find(t => t.denom && KNOWN_IBC[t.denom] && KNOWN_IBC[t.denom].sunset && t.v > 0);
  const sun = $('#usdc-sunset');
  if (sun) {
    sun.hidden = !nob || SUNSET_CLOSED;
    if (nob) $('#usdc-sunset-amt').textContent = fmt(nob.v) + ' ' + nob.sym;
  }
}

(function wireDust(){
  const b = $('#dust-toggle');
  if (!b) return;
  b.classList.toggle('on', HIDE_DUST);
  b.addEventListener('click', () => {
    HIDE_DUST = !HIDE_DUST;
    try { localStorage.setItem('fw:dust', HIDE_DUST ? '1' : '0'); } catch (e) {}
    b.classList.toggle('on', HIDE_DUST);
    renderTokens($('#tok-list'), LAST.found, LAST.px, LAST.hint);
  });
})();

// force=true is the button and the post-send refresh: those know something
// changed and are worth interrupting the schedule for. Everything else is
// polling and can be skipped.
async function loadBalances(addr, force){
  // The guard lives here because there is no other way in. Callers used to
  // reach around it, which is how three passes ended up sharing one list.
  // One pass per address. A pass still reading the previous wallet used to
  // hold the new one back for up to a minute (switchTo waited, then gave up
  // while it was still running), and Home kept showing the old wallet's
  // numbers. That pass draws nothing (every draw checks the address), so
  // the new one starts at once beside it.
  if (RUNNING && RUN_FOR === addr) return;
  if (!force && addr === LAST_ADDR && Date.now() - LOADED_AT < 15000) return;
  RUNNING = true;
  RUN_FOR = addr;
  const gen = ++RUN_GEN;
  // the list on screen already belongs to this address and is newer than any
  // snapshot, so redrawing the snapshot over it only flashes old numbers
  const warm = LAST_ADDR === addr && LAST.found.length > 0;
  LAST_ADDR = addr;
  const list = $('#tok-list');
  SWEEPING = true;
  try {

  // The last complete reading, drawn before a single request goes out. It is
  // minutes old at worst and it is replaced as soon as the chain answers - but
  // it means the wallet opens with numbers in it instead of a blank waiting to
  // be filled, which is the whole difference in how fast this feels.
  try {
    const snap = cacheGetStale('snap:' + addr);
    if (!warm && snap && Array.isArray(snap.found) && snap.found.length) {
      // its amounts and details are what this wallet falls back on until
      // each is read again (#91 review)
      seedSaved(addr, snap.found);
      snap.found.__addr = addr;
      snap.found.__gen = gen;
      SWEEPING = false;              // that reading was complete when it was saved
      renderTokens(list, snap.found, snap.px || {}, '');
      SWEEPING = true;
    }
  } catch (e) { /* a bad snapshot is not worth failing the open over */ }

  try {
    // The feed used to be awaited alongside the balances, so nothing at all
    // was drawn until CoinGecko answered - and from a phone it answers 429
    // often enough that three paced retries put twenty seconds of blank screen
    // in front of a wallet whose balances were already in hand. It runs on its
    // own now, seeded from the last figures it gave us, and the screen is
    // redrawn if and when it lands.
    // Kicked off, not awaited: it is needed to name IBC denoms a few lines
    // below, and it will be needed for pricing a moment later regardless. On a
    // warm cache it is a localStorage read.
    const owReady = owMarket().catch(() => null);
  // one local file, and it names assets neither the feed nor the chain will
  const listReady = cl8yList().catch(() => null);
    // its own number as it asks; every page: a coin on a later page is not a zero
    const bseq = ++ASK;
    const bank = await bankAll(addr);
    takeBank(addr, bseq, bank.balances);
    redraw(addr);
    const px = Object.assign({}, cacheGetStale('px') || {});
    prices().then(function (fresh) {
      if (!fresh || (!fresh.LUNC && !fresh.USTC)) return;
      cacheSet('px', fresh);
      Object.assign(px, fresh);
      if (LAST_ADDR !== addr || gen !== RUN_GEN || !LAST.found.length) return;
      // whichever pass owns the screen now, not necessarily this one
      Object.assign(LAST.px, fresh);
      renderTokens(list, LAST.found, LAST.px, LAST.hint);
    }).catch(function () {});

    const found = [];
    found.__addr = addr;
    found.__gen = gen;

    // every native denom the address actually holds, ibc ones resolved to
    // whatever they were before they crossed the bridge
    for (const b of (bank.balances || [])) {
      // a denom the chain could have made (the SDK's own pattern); anything
      // else is a node making things up, and it never reaches the screen
      if (!b || !/^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/.test(String(b.denom)) || !/^\d+$/.test(String(b.amount))) continue;
      if (NATIVE[b.denom]) {
        const m = NATIVE[b.denom];
        // the denom is what a swap has to name in offer_asset; the symbol is
        // only what a human reads
        found.push({ sym: m.sym, v: amt(b.amount, m.dec), note: '', denom: b.denom, dec: m.dec });
      } else if (KNOWN_IBC[b.denom]) {
        // named here, ahead of the market map: two different USDCs must never
        // show under the same name, and one of them is being retired
        const k = KNOWN_IBC[b.denom];
        // the dollar price rides on the row, matched by the full denom above
        found.push({ sym: k.sym, v: amt(b.amount, k.dec), note: k.note, denom: b.denom, dec: k.dec, logo: k.logo, usd: k.usd });
      } else if (b.denom.startsWith('ibc/')) {
        let sym = 'IBC', note = b.denom.slice(4, 12) + '\u2026';
        // The market map names the denoms that actually trade, which is the set
        // worth naming, and it is already loaded. The node is asked only for
        // what the map has never heard of.
        await owReady; await listReady;
        const mapped = knownAsset('native:' + b.denom);
        if (mapped && mapped.sym) {
          found.push({ sym: mapped.sym, v: amt(b.amount, mapped.dec), note: 'IBC',
                       denom: b.denom, dec: mapped.dec, logo: mapped.logo });
          continue;
        }
        // A hash resolves to the same trace forever, so the answer is worth
        // keeping; and where the node refuses to answer at all, that refusal
        // is worth keeping too. Both were being paid for on every open, in the
        // one place where the cost is visible - before anything is drawn.
        const seen = cacheGetStale('ibc:' + b.denom);
        if (seen && seen.sym) {
          sym = clean(seen.sym, 16);
          note = clean(seen.note, 60);
        } else if (IBC_TRACES) {
          try {
            const tr = await getJSON(LCD + '/ibc/apps/transfer/v1/denom_traces/' + b.denom.slice(4));
            const base = tr.denom_trace.base_denom;
            sym = clean((base.startsWith('u') ? base.slice(1) : base).toUpperCase(), 16);
            note = clean(tr.denom_trace.path, 60);
            cacheSet('ibc:' + b.denom, { sym: sym, note: note });
          } catch (e) {
            // not "this denom is unknown" but "this node does not do this"
            if (e && e.status === 501) IBC_TRACES = false;
          }
        }
        found.push({ sym: sym, v: amt(b.amount, 6), note: note, denom: b.denom, dec: 6 });
      } else {
        found.push({ sym: b.denom.toUpperCase(), v: amt(b.amount, 6), note: '', denom: b.denom, dec: 6 });
      }
    }

    // the seeded few first, so the screen is useful within a second
    // Balances are already in hand at this point - put them on screen before
    // anything that talks to a pool.
    //
    // On a refresh there is already a fuller list on screen than this, because
    // `found` here is natives only: the CW20 rows are read below. Drawing it
    // would blank every token for a second or two on a timer, which is what the
    // 45 second poll was doing. A cold open has nothing better to show, so it
    // still draws.
    if (!LAST.found.length) renderTokens(list, found, px, '');

    // The list, and nothing but the list. This is the whole of a normal open.
    // one request, and every logo and decimal below comes for free
    await owMarket().catch(() => null);

    const mine = registry(addr);
    const firstRound = CW20.concat(mine.filter(c => CW20.indexOf(c) < 0));

    // Ten at a time: enough to finish in about a second, few enough that the
    // node does not start refusing.
    const seeded = await mapLimit(firstRound, 10, c => tokenRow(c, addr, undefined, true));
    for (const r of seeded) if (r) found.push(r);
    // tokens a transaction named that had no balance yet when first asked:
    // asked again here until they do, or for a day (#91 review)
    const follow = followOf(addr).filter(c => firstRound.indexOf(c) < 0);
    if (follow.length) {
      const got = await mapLimit(follow, 6, c => tokenRow(c, addr, undefined, false));
      got.forEach((r, i) => { if (r && r.v > 0) { found.push(r); remember(addr, [follow[i]]); unfollow(addr, follow[i]); } });
    }
    // the rows as the bank named them, so the ledger can draw them later
    for (const r of found) if (!r.contract && r.denom) setMeta(addr, 'native:' + r.denom, r);
    reusePools(found);
    remember(addr, seeded.filter(Boolean).map(r => r.contract));
    // From here the list is complete as far as this address knows, so the
    // total is honest even though prices are still arriving.
    SWEEPING = false;
    renderTokens(list, found, px, '');
    // Not awaited here - the sweep below must not wait on prices. Kept, though,
    // because the snapshot at the end must.
    const opening = priceRows(list, found, px).catch(() => null);

    // then everything that trades anywhere, which is the part nobody should
    // have to maintain by hand
    // two sources, one list: what trades somewhere, and what ever arrived here.
    // Contracts that are not tokens at all just answer nothing to balance{}.
    const seed = {};
    for (const c of firstRound) seed[c] = 1;
    // The full sweep asks balance{} of every contract the market knows - two
    // hundred requests, which is where the 429s came from. What it finds
    // barely changes between openings, and the remembered list above already
    // covers everything this address holds, so the sweep runs on a schedule
    // instead of on every open. A new token arriving is worth an hour's wait.
    // Once a day on its own, or whenever you press the button. Never in the
    // way of the balances above.
    const SWEEP_EVERY = 24 * 60 * 60 * 1000;
    const sweptAt = Number(cacheGetStale('swept:' + addr) || 0);
    const skipSweep = !FORCE_SWEEP && Date.now() - sweptAt < SWEEP_EVERY;
    FORCE_SWEEP = false;
    // Contracts a previous sweep could not get an answer from. An error is not
    // a zero balance: they are asked again on every open until they answer,
    // which costs a handful of reads instead of a whole sweep.
    const failedBefore = (cacheGetStale('sweepfail:' + addr) || []).filter(c => !seed[c]);
    const failed = [];
    let asked = 0, total = 0;
    const have = c => found.some(r => r.contract === c);

    // Asks a batch at a time and puts every hit on screen as soon as its batch
    // is in. The old sweep asked all six hundred first and drew nothing until
    // the end, two minutes later - on a phone the mini app was usually closed
    // by then, and nothing it had found was kept.
    async function probe(cands){
      for (let i = 0; i < cands.length; i += 40) {
        const chunk = cands.slice(i, i + 40).filter(c => !have(c));
        // each under its own number; a zero is recorded like any reading, so an
        // older answer cannot bring back what the sweep found empty (#91)
        const seqs = chunk.map(() => 0);
        const bals = await mapLimit(chunk, 8, async (c, k) => {
          seqs[chunk.indexOf(c)] = ++ASK;
          try { return cwAmount(await smart(c, { balance: { address: addr } })); }
          // "not a token" is an answer, and it is zero; only silence, or an
          // answer without a balance, is a failure, asked again next open
          catch (e) { return e && e.refused ? '0' : null; }
        });
        const hits = [];
        chunk.forEach((c, k) => {
          if (bals[k] === null) failed.push(c);
          else if (Number(bals[k]) > 0) hits.push({ c: c, bal: bals[k], seq: seqs[k] });
          else take(addr, 'cw20:' + c, '0', seqs[k]);
        });
        asked += chunk.length;
        scanProgress(asked, total);
        if (!hits.length) continue;
        SWEEPING = true;
        const rows = await mapLimit(hits, 6, h => tokenRow(h.c, addr, h.bal));
        rows.forEach((r, i) => { if (r) take(addr, 'cw20:' + r.contract, hits[i].bal, hits[i].seq); });
        reusePools(rows);
        for (const r of rows) if (r && !have(r.contract)) found.push(r);
        // kept at once, so a sweep cut short still remembers what it found
        remember(addr, hits.map(h => h.c));
        renderTokens(list, found, px, 'Found ' + found.filter(r => r.contract).length + ' tokens so far.');
        priceRows(list, found, px).catch(() => null);
      }
    }

    if (failedBefore.length) { total += failedBefore.length; await probe(failedBefore); }
    if (!skipSweep) {
      renderTokens(list, found, px, 'Looking for tokens this address has not seen before.');
      // history first: sixty contracts, and the likeliest to be held
      const txc = await txCandidates(addr).catch(() => []);
      const hist = txc.filter((c, i, a) => !seed[c] && a.indexOf(c) === i && failedBefore.indexOf(c) < 0);
      total += hist.length;
      await probe(hist);
      // then everything that trades anywhere - the graph is a thousand reads
      // and only built when something is actually going to be done with it
      const g = await graph().catch(() => ({ tokens: [] }));
      const mkt = g.tokens.filter((c, i, a) => !seed[c] && a.indexOf(c) === i &&
        hist.indexOf(c) < 0 && failedBefore.indexOf(c) < 0);
      total += mkt.length;
      await probe(mkt);
    }
    // one slower pass over whatever did not answer, then write down the rest
    if (failed.length) {
      const again = failed.splice(0);
      await nap(1500);
      const seqs = again.map(() => 0);
      const bals = await mapLimit(again, 3, async c => {
        seqs[again.indexOf(c)] = ++ASK;
        try {
          const raw = cwAmount(await smart(c, { balance: { address: addr } }));
          if (raw === null) failed.push(c);          // no balance in the answer: asked again next open
          return raw;
        }
        catch (e) { if (!(e && e.refused)) { failed.push(c); return null; } return '0'; }
      });
      const hits = [];
      again.forEach((c, k) => {
        if (bals[k] === null) return;
        if (Number(bals[k]) > 0) hits.push({ c: c, bal: bals[k], seq: seqs[k] });
        else take(addr, 'cw20:' + c, '0', seqs[k]);
      });
      const rows = await mapLimit(hits, 6, h => tokenRow(h.c, addr, h.bal));
      rows.forEach((r, i) => { if (r) take(addr, 'cw20:' + r.contract, hits[i].bal, hits[i].seq); });
      for (const r of rows) if (r && !have(r.contract)) found.push(r);
      remember(addr, hits.map(h => h.c));
    }
    cacheSet('sweepfail:' + addr, failed);
    // Written at the end, not the start. Written first, a sweep the phone cut
    // off half way counted as done, and the next one was a day away.
    if (!skipSweep) cacheSet('swept:' + addr, Date.now());
    scanProgress(0, 0);
    remember(addr, found.map(r => r.contract));
    await opening;
    await priceRows(list, found, px);
    // everything that could be found has been found and priced; from here the
    // total is the whole wallet
    SWEEPING = false;
    // kept for the next open. Logos are dropped: a contract logo arrives as a
    // base64 data url and would fill the storage quota by itself.
    try {
      cacheSet('snap:' + addr, {
        found: found.map(function (t) {
          const c = {};
          for (const k in t) if (k !== 'logo') c[k] = t[k];
          return c;
        }),
        px: px
      });
    } catch (e) {}
    renderTokens(list, found, px, marketComplete() ? '' :
      'Could not read every exchange just now, so some prices may be based on ' +
      'the wrong pool. Reopening usually fixes it.');
  } catch (e) {
    if (LAST_ADDR !== addr || gen !== RUN_GEN) return;     // a read of the previous wallet failing: not this screen's news
    SWEEPING = false;
    list.innerHTML = '<li class="empty">Could not reach the chain: ' + esc(e.message || e) + '</li>';
    // a failed read is not a zero balance, and must not be drawn as one
    if (TOTAL_SHOWN === null) $('#bal-total').textContent = '\u2014';
  }
  } finally {
    // only the latest pass ends the run; an older one finishing late must not
    // free the guard while the newer one still reads
    if (gen === RUN_GEN) { RUNNING = false; RUN_FOR = ''; LOADED_AT = Date.now(); }
  }
}

// Which address the screen is showing, so anything can ask for a fresh read
// without carrying the address around.
// Two sessions each kept the address under their own name. One of them had
// to go, and the guard they each half-implemented now lives in loadBalances.

// A balance changes when a block lands, not when a transaction was signed, so
// the screen has to be told to look again. Two guards: never twice at once,
// and never more often than every fifteen seconds - the chain does not move
// faster than that, and neither should the polling.
/* ---------------- right after a transaction ----------------
   A claim, a swap or a send changes a few balances, and the full pass that
   redraws the list can take a while: it queues behind everything else on the
   one node (positions read again, a sweep still running), and a forced pass
   waits for a running one. So the balances alone are read first - the bank,
   and balance{} of each token row on screen plus any token the transaction
   named - and laid over the list at once. No pools and no sweep: the full
   pass after it fills in the rest. A token the transaction paid out that the
   wallet never held gets its row here and is remembered for every pass. */
/* The ledger: per wallet, the newest accepted reading of every asset.
   Every balance read takes a number from one counter at the moment it is
   asked: the bank (all its pages), each token's balance{} in a full pass,
   each one in a quick read, each one in the discovery sweep. An answer is
   taken only if no read of that asset asked after it has been taken already,
   whatever kind each read is and whichever pass it belongs to; a confirmed
   zero is a reading like any other, with or without a row on screen. Home's
   numbers, the rows it adds or drops, the LUNC that staking and the fee check
   spend all come from here, so they cannot disagree, and a late answer cannot
   undo a newer one, not even after A, B and back to A (#91 reviews).
   A read that failed, or answered without a usable amount, takes nothing:
   what was known stays.
   A reading is kept as the chain's raw amount; the amount shown is worked
   out from it with the decimals known when it is drawn, so a token whose
   decimals become known later is shown right (#91 review). A complete bank
   answer covers every coin it gives a usable amount for, or leaves out: one
   asked before it is refused for those coins, even one this wallet never
   had, and a row an older pass built for such a coin is not drawn. A coin
   it lists without a usable amount is not covered: a valid older reading
   can still be taken for it. The last saved list seeds the ledger
   under number 0, so any reading replaces it but a failed one does not
   lose it. */
const LEDGER = new Map();
let ASK = 0;
const ledgerOf = addr => { let L = LEDGER.get(addr); if (!L) LEDGER.set(addr, L = { v: {}, meta: {}, banks: [] }); return L; };
// was coin d covered by a complete bank answer asked after seq? (the last
// few answers taken, each with the coins it listed without a usable amount)
const coveredAfter = (L, d, seq) => L.banks.some(b => b.seq > seq && !b.unread.has(d));
const entryOf = (addr, k) => { const L = addr && LEDGER.get(addr); return L ? L.v[k] || null : null; };
const metaOf = (addr, k) => { const L = addr && LEDGER.get(addr); return L ? L.meta[k] || null : null; };
// take the reading `raw` (the chain's amount, a string of digits) of asset k,
// asked as number `seq`; true if it is now the newest
function take(addr, k, raw, seq){
  const L = ledgerOf(addr), e = L.v[k];
  if (e && e.seq > seq) return false;
  if (/^native:/.test(k) && coveredAfter(L, k.slice(7), seq)) return false;
  L.v[k] = { raw: String(raw), seq: seq };
  return true;
}
// a reading as shown, with these decimals; a seed from the saved list
// carries its shown amount instead of a raw one
// LUNC for staking and the fee check: only from a reading of the chain,
// never from the saved list (#91 review)
const valOf = (e, dec) => e.raw != null ? amt(e.raw, dec != null ? dec : 6) : (e.v || 0);
const posOf = e => e.raw != null ? /[1-9]/.test(e.raw) : e.v > 0;
// the last saved list, for a wallet this session has not read yet: number 0
function seedSaved(addr, rows){
  const L = ledgerOf(addr);
  for (const r of rows) {
    if (!r || (!r.contract && !r.denom)) continue;
    const k = keyOfRow(r);
    if (!L.v[k] && typeof r.v === 'number' && isFinite(r.v)) L.v[k] = { raw: null, v: r.v, seq: 0 };
    if (!L.meta[k]) setMeta(addr, k, r);
  }
}
// what a row is called and how it looks, kept so the ledger can draw it
const META = ['sym', 'dec', 'note', 'denom', 'contract', 'logo', 'usd'];
function setMeta(addr, k, row){
  const m = {};
  META.forEach(f => { if (row[f] !== undefined && row[f] !== null) m[f] = row[f]; });
  ledgerOf(addr).meta[k] = Object.assign(ledgerOf(addr).meta[k] || {}, m);
}
// A complete bank answer, asked as `seq`: every coin in it, and a zero for
// every coin this wallet had that it leaves out.
// A coin listed with an amount that is missing or not a number is not
// known: it keeps what it had (#91 review).
// Returns the coins with a usable amount and the set of every coin listed.
function takeBank(addr, seq, balances){
  const L = ledgerOf(addr), got = {}, listed = new Set();
  for (const b of balances) {
    if (!b || !/^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/.test(String(b.denom))) continue;
    listed.add(b.denom);
    if (/^\d+$/.test(String(b.amount))) got[b.denom] = String(b.amount);
  }
  for (const d in got) {
    const k = 'native:' + d;
    take(addr, k, got[d], seq);
    if (!L.meta[k]) setMeta(addr, k, nativeRow(d, got[d]));
  }
  for (const k of Object.keys(L.v)) if (/^native:/.test(k) && !listed.has(k.slice(7))) take(addr, k, '0', seq);
  if (!listed.has('uluna')) take(addr, 'native:uluna', '0', seq);
  L.banks.push({ seq: seq, unread: new Set([...listed].filter(d => !(d in got))) });
  L.banks.sort((a, b) => b.seq - a.seq).splice(8);
  return { got: got, listed: listed };
}
// The list as Home draws it: every row at the ledger's amount, a coin the
// ledger knows to be gone left out (the bank leaves it out too), and any
// asset the ledger holds above zero that this pass has no row for added (a
// first reward, a token whose read failed this time). The rows added are kept
// as objects, so their prices survive from one drawing to the next.
const SHOWN_ROWS = new Map();
function ledgerView(found, addr){
  const L = addr && LEDGER.get(addr);
  const shown = SHOWN_ROWS.get(addr) || new Map();
  if (addr) SHOWN_ROWS.set(addr, shown);
  const view = found.filter(r => {
    const k = keyOfRow(r), e = L && L.v[k];
    // a coin with no reading of its own that a complete bank answer taken
    // already left out (any of them, not only the newest: a newer one may
    // have listed it unreadable): the row came from an older answer that was
    // refused (#91 review)
    if (!e && L && !r.contract && r.denom && L.banks.some(b => !b.unread.has(r.denom))) return false;
    if (e) r.v = valOf(e, r.dec);
    // gone: a coin at zero, or a row the ledger added that is now at zero
    return !(e && !posOf(e) && (!r.contract || shown.get(k) === r));
  });
  ['__addr', '__gen'].forEach(p => { view[p] = found[p]; });
  if (!L) return view;
  for (const k in L.v) {
    const e = L.v[k], m = L.meta[k];
    if (!posOf(e) || !m || view.some(r => keyOfRow(r) === k)) continue;
    let r = shown.get(k);
    if (!r) { r = Object.assign({ note: '', pool: null }, m); shown.set(k, r); }
    if (m.dec != null) r.dec = m.dec;
    r.v = valOf(e, r.dec);
    view.push(r);
  }
  return view;
}
// Home again from the ledger, over whatever list is on screen for this wallet
function redraw(addr){
  const list = $('#tok-list');
  // also with nothing on screen yet: a first receipt is drawn at once (#91)
  if (!list || addr !== LAST_ADDR) return;
  const view = LAST.found.slice();
  view.__addr = addr; view.__gen = RUN_GEN;
  renderTokens(list, view, LAST.px, LAST.hint);
}
// Every page of the bank's answer. A coin missing from one page may be on the
// next, so an answer is complete only when the last page has been read; a
// page that fails, or a cursor seen twice, makes the whole read fail (#91
// review: a first page without LUNC had shown 0 LUNC).
async function bankAll(addr, ms, tries){
  const out = [], keys = new Set();
  let key = '';
  for (let n = 0; n < 20; n++) {
    const j = await getJSON(LCD + '/cosmos/bank/v1beta1/balances/' + addr + (key ? '?pagination.key=' + encodeURIComponent(key) : ''), ms, tries);
    if (!j || !Array.isArray(j.balances)) throw new Error('the bank gave no list');
    out.push(...j.balances);
    const next = j.pagination && j.pagination.next_key;
    if (!next) return { balances: out };
    if (keys.has(next)) throw new Error('the bank gave the same page again');
    keys.add(next); key = next;
  }
  throw new Error('too many bank pages');
}
// a CW20 balance{} answer: its amount, or null when it gives none (not zero)
const cwAmount = r => { const b = r && r.data && r.data.balance; return typeof b === 'string' && /^\d+$/.test(b) ? b : null; };
// a native row named as the full loader names it, without asking the node
// anything (an unknown ibc hash keeps the name the loader cached, or "IBC")
function nativeRow(denom, amount){
  if (NATIVE[denom]) { const m = NATIVE[denom]; return { sym: m.sym, v: amt(amount, m.dec), note: '', denom: denom, dec: m.dec }; }
  if (KNOWN_IBC[denom]) { const k = KNOWN_IBC[denom]; return { sym: k.sym, v: amt(amount, k.dec), note: k.note, denom: denom, dec: k.dec, logo: k.logo, usd: k.usd }; }
  if (denom.startsWith('ibc/')) {
    const mapped = knownAsset('native:' + denom);
    if (mapped && mapped.sym) return { sym: mapped.sym, v: amt(amount, mapped.dec), note: 'IBC', denom: denom, dec: mapped.dec, logo: mapped.logo };
    const seen = cacheGetStale('ibc:' + denom);
    return { sym: seen && seen.sym ? clean(seen.sym, 16) : 'IBC', v: amt(amount, 6), note: seen && seen.sym ? clean(seen.note, 60) : denom.slice(4, 12) + '…', denom: denom, dec: 6 };
  }
  return { sym: denom.toUpperCase(), v: amt(amount, 6), note: '', denom: denom, dec: 6 };
}
/* Right after a transaction: the bank first, drawn the moment it answers,
   then balance{} of each token on screen and each the transaction named,
   each under its own number. No pools and no sweep. A token the transaction
   paid out that the wallet never held gets its row and is remembered. */
/* A token a transaction named (a reward claimed) whose balance read zero or
   did not answer may only be a node answering from the block before. It is
   kept for this wallet, in storage, and the full pass asks it again until it
   shows a balance (then it joins the wallet's list) or a day has passed. The
   5 s retry runs only while the wallet is open; this does not depend on it. */
const FOLLOW_MS = 24 * 60 * 60 * 1000;
function followOf(addr){
  const now = Date.now(), all = cacheGetStale('follow:' + addr) || [];
  return (Array.isArray(all) ? all : []).filter(x => x && x.until > now).map(x => x.c);
}
function follow(addr, c){
  const now = Date.now(), all = (cacheGetStale('follow:' + addr) || []).filter(x => x && x.until > now && x.c !== c);
  all.push({ c: c, until: now + FOLLOW_MS });
  cacheSet('follow:' + addr, all);
}
function unfollow(addr, c){
  cacheSet('follow:' + addr, (cacheGetStale('follow:' + addr) || []).filter(x => x && x.c !== c));
}
async function quickBalances(addr, keys){
  if (!addr || addr !== LAST_ADDR) return;
  const named = keys || [];
  // Every token the transaction named that is not on this wallet's list yet
  // is kept for it at once, before any read: a read that returns the block
  // before, a token_info that times out, a switch or a restart cannot lose
  // it. It is let go once the token is identified and on the list (#91).
  const reg = registry(addr);
  for (const k of named) if (/^cw20:/.test(k) && reg.indexOf(k.slice(5)) < 0) follow(addr, k.slice(5));
  // the tokens of this wallet's list, taken now: another wallet may be open
  // by the time the bank answers
  const onScreen = LAST.found.filter(r => r.contract).map(r => r.contract);
  const bseq = ++ASK;
  const bank = await bankAll(addr, 8000, 2).catch(() => null);
  if (bank) {
    const { listed } = takeBank(addr, bseq, bank.balances);
    // a coin the transaction named and the answer leaves out: its zero too,
    // so an older positive answer cannot bring it back. One it lists without
    // a usable amount is not known (#91 review).
    for (const k of named.filter(k => /^native:/.test(k))) if (!listed.has(k.slice(7))) take(addr, k, '0', bseq);
    redraw(addr);
  }
  // With another wallet open by now, the tokens the transaction named are
  // still read for this one: a first reward is found and remembered under
  // its own wallet, and shown when it is opened again (#91 review).
  const cs = (addr === LAST_ADDR ? onScreen : [])
    .concat(named.filter(k => /^cw20:/.test(k)).map(k => k.slice(5)))
    .filter((c, i, a) => a.indexOf(c) === i);
  const added = [];
  await mapLimit(cs, 8, async c => {
    const k = 'cw20:' + c, seq = ++ASK;
    const raw = await smart(c, { balance: { address: addr } }, 2).then(cwAmount).catch(() => null);
    if (raw === null) return;                       // no answer is not a zero
    const m = metaOf(addr, k);
    if (m && m.dec != null) { take(addr, k, raw, seq); return; }
    if (!(Number(raw) > 0)) { take(addr, k, '0', seq); return; }
    // a token this wallet never showed: its details, then its reading
    const r = await tokenRow(c, addr, raw).catch(() => null);
    // identified: on the wallet's list first, then out of follow-up, so a
    // restart in between finds it in one or the other (#91 review)
    if (r && take(addr, k, raw, seq)) { added.push(c); remember(addr, [c]); unfollow(addr, c); }
  });
  // kept for this wallet even when another one is open by now, so its next
  // full pass (and the next start) reads the new token (#91 review)
  if (added.length) remember(addr, added);
  if (addr !== LAST_ADDR) return;
  redraw(addr);
  if (added.length) priceRows($('#tok-list'), LAST.found, LAST.px).catch(() => null);
}

async function refreshBalances(force, keys){
  if (!LAST_ADDR) return;
  // the numbers a transaction changed, on screen in a second or two; asked
  // again a few seconds on, as a node can answer from the block before
  if (force) {
    const a = LAST_ADDR;
    quickBalances(a, keys).catch(() => {});
    setTimeout(() => { if (LAST_ADDR === a) quickBalances(a, keys).catch(() => {}); }, 5000);
  }
  // A forced read comes from someone who knows the chain just moved. A pass
  // already running may have read the old state, and loadBalances returns at
  // once while it runs - which swallowed exactly the refresh after a send.
  if (force) { for (let i = 0; RUNNING && RUN_FOR === LAST_ADDR && i < 200; i++) await nap(300); }
  try { await loadBalances(LAST_ADDR, force); }
  catch (e) { /* a failed refresh is not a failed swap */ }
}

// Only while the wallet is actually on screen. A mini app that keeps polling
// after it is closed is a battery complaint waiting to happen.
const onHome = () => {
  const h = document.getElementById('st-home');
  return !document.hidden && h && h.classList.contains('on');
};
setInterval(() => { if (onHome()) refreshBalances(false); }, 45000);
document.addEventListener('visibilitychange', () => { if (onHome()) refreshBalances(false); });

/* Another wallet: nothing of the previous one may stay on screen.
   Switching from a watched address back to the main wallet showed the
   watched address's tokens: openWallet set the new address before
   loadBalances ran, so loadBalances took it for "the same wallet, read 4 s
   ago" and returned, and the old list, total and prices stayed. Now the
   screen is emptied, the new address is read in full, and a pass still
   running for the old address finishes without drawing anything. */
async function switchTo(addr){
  if (LAST_ADDR === addr) loadBalances(addr, true);
}
function openWallet(addr){
  if (addr !== LAST_ADDR) {
    LAST = { found: [], px: {}, hint: '' };
    TOTAL_SHOWN = null; SHOWN_SUM = null; EXTRA = 0; LOADED_AT = 0;
    const list = $('#tok-list'); if (list) list.innerHTML = '<li class="empty">Loading balances</li>';
    const tot = $('#bal-total'); if (tot) { tot.textContent = '...'; tot.classList.remove('stale'); }
    const sp = $('#bal-split'); if (sp) sp.hidden = true;
    const n = $('#tok-count'); if (n) n.textContent = '';
    // the Core assets cells belong to the old wallet too: drawn again by the new read
    const core = $('#core'); if (core) core.innerHTML = '';
    LAST_ADDR = addr;
    $('#home-addr').textContent = addr.slice(0,14) + '\u2026' + addr.slice(-6);
    go('home');
    switchTo(addr);
    document.dispatchEvent(new CustomEvent('frontier:wallet', { detail: { addr: addr } }));
    return;
  }
  LAST_ADDR = addr;
  $('#home-addr').textContent = addr.slice(0,14) + '\u2026' + addr.slice(-6);
  go('home');
  loadBalances(addr);
  // staking lives in stake.js now; it reads on this signal
  document.dispatchEvent(new CustomEvent('frontier:wallet', { detail: { addr: addr } }));
}

// The swap screen needs the same rows the list is drawn from, priced and all.
// Handing back LAST.found beats asking the chain a second time.
const heldTokens = () => LAST.found || [];
/* One order for every list of held tokens: the home list, the send picker,
   the swap picker. Worth most first; a token with no price goes after every
   priced one, ordered by how much of it there is; nothing at zero. The pickers
   used to keep the order the balances happened to arrive in, with empty rows
   mixed in. */
function sortHeld(rows, keepZero){
  // the same "Hide $0" choice holds in the send and swap pickers; LUNC stays,
  // it is what every fee is paid in
  return rows.filter(r => keepZero || (r.v || 0) > 0).map(r => ({ r: r, f: fiatOf(r) }))
    .filter(x => !HIDE_DUST || x.r.denom === 'uluna' || (x.f !== null && x.f >= DUST))
    .sort(function (a, b) {
      const fa = a.f === null ? -1 : a.f, fb = b.f === null ? -1 : b.f;
      return (fb - fa) || ((b.r.v || 0) - (a.r.v || 0)) || String(a.r.sym).localeCompare(String(b.r.sym));
    }).map(x => x.r);
}
const luncUsd = () => ((LAST && LAST.px) || {}).LUNC || null;
const walletUsd = () => TOTAL_SHOWN;
const tokKey = t => !t ? '' : (t.contract ? 'cw20:' + t.contract : 'native:' + t.denom);

// A row on the home screen opens that token's own page.
(function wireRows(){
  const open = key => { if (key) document.dispatchEvent(new CustomEvent('frontier:token', { detail: { key: key } })); };
  const list = $('#tok-list');
  if (list) list.addEventListener('click', function (e) {
    const li = e.target.closest('li.row[data-k]');
    if (!li) return;
    const k = li.getAttribute('data-k');
    const r = (LAST.found || []).filter(x => rowKey(x) === k)[0];
    open(r ? tokKey(r) : '');
  });
  const core = $('#core');
  if (core) core.addEventListener('click', function (e) {
    const c = e.target.closest('.core-cell');
    if (!c) return;
    open(c.dataset.sym === 'USTC' ? 'native:uusd' : 'native:uluna');
  });
})();

export { fiatNow, fiatOf, forget, registry, remember, heldTokens, luncRaw, luncUsd, openWallet, refreshBalances, setExtraUsd, sortHeld, tokKey, walletUsd };

// A sweep is two hundred requests. It is worth doing on demand and worth not
// doing otherwise, so it gets a button that says what it is doing.
(function wireScan(){
  const b = $('#tok-scan');
  if (!b) return;
  b.addEventListener('click', async () => {
    if (b.dataset.busy || !LAST_ADDR) return;
    b.dataset.busy = '1';
    const was = b.textContent;
    b.textContent = 'looking...';
    // A load already in progress used to swallow the press: loadBalances
    // returned at once, the button flipped back, and nothing was looked for.
    while (RUNNING) await nap(300);
    FORCE_SWEEP = true;
    try { await loadBalances(LAST_ADDR, true); } catch (e) { /* the banner reports it */ }
    b.textContent = was;
    delete b.dataset.busy;
  });
})();

// Noble USDC notice: the link and the close button. Closing lasts until the
// app is reopened. The notice states the announced route schedule and tells
// nobody to move by a date (audit C077).
(function () {
  const close = $('#usdc-sunset-x');
  if (close) close.addEventListener('click', function () {
    SUNSET_CLOSED = true;
    $('#usdc-sunset').hidden = true;
  });
  const more = $('#usdc-sunset-more');
  if (more) more.addEventListener('click', function (e) {
    e.preventDefault();
    const url = more.getAttribute('href');
    if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openLink) Telegram.WebApp.openLink(url);
    else window.open(url, '_blank', 'noopener');
  });
})();

// Add a token by its contract address. Some tokens reach an address in ways
// nothing can find again: an airdrop older than the node's history, a token
// with no pool anywhere. The address is checked (it has to answer token_info
// like a CW20) and then joins this wallet's own list for good.
(function wireAdd(){
  const open = $('#tok-add'), sheet = $('#tok-add-sheet');
  if (!open || !sheet) return;
  const out = $('#tok-add-out'), inp = $('#tok-add-in'), go_ = $('#tok-add-go');
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  open.addEventListener('click', () => { out.innerHTML = ''; inp.value = ''; sheet.hidden = false; });
  $('#tok-add-x').addEventListener('click', () => { sheet.hidden = true; });
  go_.addEventListener('click', async () => {
    const c = inp.value.trim();
    if (!/^terra1[02-9ac-hj-np-z]{38}([02-9ac-hj-np-z]{20})?$/.test(c)) {
      out.innerHTML = '<div class="sbad">That is not a Terra contract address.</div>';
      return;
    }
    if (!LAST_ADDR) return;
    go_.disabled = true; go_.textContent = 'Checking\u2026';
    try {
      const r = await smart(c, { token_info: {} }, 2);
      const t = r && r.data;
      if (!t || typeof t.decimals !== 'number') throw new Error('no token_info');
      remember(LAST_ADDR, [c]);
      out.innerHTML = '<div class="sline strong"><span>Added</span><b>' + esc(t.symbol) + ' \u00b7 ' + esc(t.name || '') + '</b></div>';
      while (RUNNING) await nap(300);
      loadBalances(LAST_ADDR, true);
      setTimeout(() => { sheet.hidden = true; }, 1200);
    } catch (e) {
      out.innerHTML = '<div class="sbad">This address does not answer like a CW20 token.</div>';
    } finally {
      go_.disabled = false; go_.textContent = 'Check and add';
    }
  });
})();
