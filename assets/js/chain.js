import { $ } from './shell.js';

/* ---------------- chain reads ---------------- */
const LCD = 'https://terra-classic-lcd.publicnode.com';
// A second operator, asked only for what a signature depends on (market.js
// checkPool): one LCD lying about a pool's code is not enough to pass it.
const LCD2 = 'https://lcd.terra-classic.hexxagon.io';
// A seed, not the whole list. Everything that trades is discovered from the
// factory pools below. What lives here is what discovery cannot see: TCO has
// no pool at all yet, so nothing but this line would ever show it.
const CW20 = [
  'terra1566znlxwke0kp9jkhe6qgapsmcfdmc7k9czh380tlx80va8zlsgqzvjtfp',
  'terra1vhgq25vwuhdhn9xjll0rhl2s67jzw78a4g2t78y5kz89q9lsdskq2pxcj2',
  'terra1ex0hjv3wurhj4wgup4jzlzaqj4av6xqd8le4etml7rg9rs207y4s8cdvrp',
  'terra12f3f5fzfzxckc0qlv3rmwwkjfhzevpwmx77345n0zuu2678vxf0sm6vvcw',
  'terra1mm8tdp40r2slzwqxk8jsz66ayc4zp69muxeateq37x2xquttzsaqy7275a',
  'terra1ljyvgw50u67r3ep7pp7qexgnsgy96fl57q0suut325ehed7eal8qwdtdq4',
  'terra1z0xe7t5ymmltg4vju8tghkq0pewy4et548ta23nlu9zxtl950uyqkv8mv4'    // USDT (CL8Y bridge)
];
// CW20 tokens the wallet names and prices itself, by full address.
//   USDT: Tether brought over by the CL8Y bridge, 18 decimals (BNB Chain's
//   USDT). Minted by an account, not a contract (terra1zlmv2...hep7, also the
//   admin), with no mint cap: it is worth a dollar while the bridge's signers
//   keep it backed, which the note says.
// The usd price here is applied by address only; see unitOf in tokens.js.
const KNOWN_CW20 = {
  'terra1z0xe7t5ymmltg4vju8tghkq0pewy4et548ta23nlu9zxtl950uyqkv8mv4':
    { sym: 'USDT', note: 'Tether \u00b7 bridged by CL8Y', logo: 'assets/tokens/USDT.png', usd: 1 },
};
const NATIVE = { uluna:{sym:'LUNC',dec:6}, uusd:{sym:'USTC',dec:6} };
// IBC denoms the wallet names itself, by full hash only - a prefix match could
// put a USDC label on some other token. Each hash checked by recomputing
// sha256 of its trace:
//   ibc/0BB9D85... = transfer/channel-113/uusdc (Noble USDC). Circle's CCTP v1
//     deprecation (1 Dec 2026) exempts Noble; no Noble redemption date is
//     stated in the app without a Noble-specific source (audit C077).
//   ibc/F5211239... = transfer/channel-143/erc20:0xa00C...235a (Injective USDC),
//     where community liquidity moved under Prop 12226.
// `usd: 1` prices them at a dollar; neither has a LUNC pool worth trusting.
const KNOWN_IBC = {
  'ibc/0BB9D8513E8E8E9AE6A9D211D9136E6DA42288DDE6CFAA453A150A4566054DC5':
    { sym: 'USDC.n', dec: 6, note: 'Noble', logo: 'assets/tokens/USDC.png', usd: 1, sunset: true },
  'ibc/F52112392095A6D6D1B17EF1FE19BE0B39B2A79B8A2B2F55CD721FC7DBF5081F':
    { sym: 'USDC.inj', dec: 6, note: 'Injective', logo: 'assets/tokens/USDC.png', usd: 1 },
};
const COLOR  = { LUNC:'#7B5CFF', USTC:'#00FFB0', TCO:'#00D4FF', TERRA:'#E8C840' };
// Terraswap-fork factories. Every pair they make answers {pool:{}} the same
// way, so one code path covers Terraport, Astroport and the rest. Pools that
// were deployed straight from a wallet are invisible here - that is a known
// gap, not an oversight.
// Every TerraSwap shaped factory we know about. Adding one here widens both
// discovery and pricing at once, because the candidate list and the route
// graph are both built from whatever these return.
// Two dialects. "ts" is the TerraSwap shape: pairs{limit,start_after} paged
// thirty at a time, sides in an asset_infos array. "garuda" answers pairs{}
// once and names the sides asset1 / asset2. Adding a factory is still one line.
// Names read off the chain, not guessed. "ts" means the TerraSwap message
// shape - pairs{limit,start_after}, sides in asset_infos - which four of these
// speak regardless of who built them. Garuda speaks its own, and worse, its
// factory answers pairs{} with ten pools out of 205 and ignores every paging
// field without complaining, so its pools are listed by code id instead.
const FACTORIES = [
  { a: 'terra1n75fgfc8clsssrm2k0fswgtzsvstdaah7la6sfu96szdu22xta0q57rqqr', k: 'ts', n: 'Terraport V2' },
  { a: 'terra1y55punu6m5cm8sgqdgt6ngevtyklaylc09qxputn6ksye4ptf9ysxmtyl6', k: 'ts', n: 'Terraport V3' },
  { a: 'terra1fctq9rwk6vn2v6pdyhydmczxxdsttrxd2qcsq6ffzp7akfnw2uqq3ueskn', k: 'ts', n: 'TwingoSwap' },
  { a: 'terra1ejpgvv7g3hj0u6fpcnxhflqp84g0w3cnaskqkg5733ygwlmf963sfchsea', k: 'ts', n: 'CL8Y' },
  { a: 'terra1ypwj6sw25g0qcykv7mzmcvsndvx56r3yrgkaw3fds7yzwl7fwwcsnxkeh7', k: 'code', n: 'Garuda', code: 10907 }
];
// Pools that exist on chain but appear in no factory listing. Reserves are
// read the same way as any other pool; only the discovery is manual.
const EXTRA_PAIRS = [
  'terra1treu8r8908lsr8r48yc85rdp7mk52vuukugw2x9z9a7h6085hens5sphtw',   // VIMA
  'terra1cf0fxnvhcmsqnw8levj3vrhrq3nxgfmc86w9d6pxyeghqyrkgj2spgqarl'    // DO
];
// The code ids a swap may be sent to (market.js checkPool). Read off the chain
// on 2026-10-30 for every pool in the market map and in the factory listings
// above: each one was instantiated by its exchange's factory, except Weso
// DeFi's, which are one code per pool, uploaded and instantiated by wallets.
// A pool on a code not listed here is not quoted; a pool migrated to other
// code is refused at signing.
const POOL_CODES = {
  8214: 'Terraswap',
  8260: 'Terraport V2',
  9335: 'Terraport V3', 9337: 'Terraport V3', 10478: 'Terraport V3', 10479: 'Terraport V3',
  8868: 'TwingoSwap',
  11715: 'CL8Y',
  10902: 'Garuda', 10907: 'Garuda',
  9913: 'LuncSwap', 11615: 'LuncSwap',
  11412: 'Weso DeFi', 11418: 'Weso DeFi', 11462: 'Weso DeFi', 11463: 'Weso DeFi',
  11563: 'Weso DeFi', 11610: 'Weso DeFi', 11634: 'Weso DeFi'
};
const THIN_LUNC = 500000;   // below this the quote is real but barely tradeable
const IPFS = 'https://ipfs.io/ipfs/';

// marketing_info answers with either a url, the word "embedded", or nothing at
// all - JURIS ships an empty string, which is the owner's right and not a bug
// on our side. Whatever is missing here falls through to the local file.
async function chainLogo(contract, mkt){
  const lg = mkt && mkt.data && mkt.data.logo;
  if (!lg) return null;
  if (typeof lg === 'string' || lg.embedded !== undefined) {
    const r = await smart(contract, { download_logo: {} }).catch(() => null);
    const dl = r && r.data;
    if (!dl || !dl.data) return null;
    return 'data:' + (dl.mime_type || 'image/png') + ';base64,' + dl.data;
  }
  if (!lg.url) return null;
  return lg.url.startsWith('ipfs://') ? IPFS + lg.url.slice(7) : lg.url;
}

const attr = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/* Text that someone else wrote - a token's symbol or name, a memo, a chain's
   error - is data, never markup. clean() is applied where such names enter
   the wallet, so every list that shows them is safe however it draws them;
   esc() is for free text shown as it was sent (memos, logs). */
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>"'`&\u0000-\u001f]/g, '').trim().slice(0, n || 32);
const esc = s => String(s == null ? '' : s).replace(/[&<>"'`]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' })[c]);

// A ticker with no local file is a fact about this build, not a network
// hiccup, so asking again on the next render only produces the same 404. What
// is remembered per symbol: the url that worked, or minus the time of a miss
// ("nothing there", believed for ICON_MISS_TTL, then looked for again).
// A failed image load is not proof that a file is missing: the phone may have
// had no signal, the tab may have been in the background, a gateway may have
// answered 429. Until 2026-12 one such failure was stored as a miss (3 days,
// or 7 for a remote url) and the logo stayed gone after the network came back.
// The keys were renamed so the misses stored that way are dropped once.
for (const old of ['fw:icons', 'fw:icons:dead']) { try { localStorage.removeItem(old); } catch (e) {} }
const ICON_KEY = 'fw:icons:v2';
let ICON_SEEN = {};
try { ICON_SEEN = JSON.parse(localStorage.getItem(ICON_KEY) || '{}') || {}; } catch (e) {}
// A miss is stored as minus the time it happened and believed for 3 days;
// the old plain 0 meant "never again" and is dropped.
const ICON_MISS_TTL = 3 * 86400000;
for (const k in ICON_SEEN) {
  const v = ICON_SEEN[k];
  if (v === 0 || (typeof v === 'number' && Date.now() + v > ICON_MISS_TTL)) delete ICON_SEEN[k];
}
let ICON_T = null;
function iconRemember(sym, val){
  if (!sym || ICON_SEEN[sym] === val) return;
  ICON_SEEN[sym] = val;
  // written in one go rather than on every icon
  clearTimeout(ICON_T);
  ICON_T = setTimeout(function () {
    try { localStorage.setItem(ICON_KEY, JSON.stringify(ICON_SEEN)); } catch (e) {}
  }, 500);
}
const localIcon = sym => 'assets/tokens/' + sym.toUpperCase().replace(/[^A-Z0-9]/g, '');

// A logo url that 404s will 404 again on the next render, and there are
// several renders per load - LTK's free image host dropped its file, so that
// one was being requested six times an open and losing the icon to a letter
// each time. Remembered per url rather than per symbol, so a token whose owner
// later points marketing_info somewhere that works is unaffected. Hosts do
// come back, so an entry is only believed for a week.
// A url is taken for dead only after it failed on DEAD_AFTER different opens;
// within one open it is not asked again after its first failure (FAILED_NOW).
const DEAD_KEY = 'fw:icons:dead:v2';
const FAILS_KEY = 'fw:icons:fails';
const DEAD_TTL = 7 * 24 * 3600 * 1000;
const DEAD_AFTER = 3;
let ICON_DEAD = {};
try {
  const raw = JSON.parse(localStorage.getItem(DEAD_KEY) || '{}') || {};
  const now = Date.now();
  for (const u in raw) if (now - raw[u] < DEAD_TTL) ICON_DEAD[u] = raw[u];
} catch (e) {}
let ICON_FAILS = {};
try {
  const raw = JSON.parse(localStorage.getItem(FAILS_KEY) || '{}') || {};
  const now = Date.now();
  for (const u in raw) if (raw[u] && now - raw[u].at < DEAD_TTL) ICON_FAILS[u] = raw[u];
} catch (e) {}
const FAILED_NOW = {};
let DEAD_T = null;
function saveDead(){
  clearTimeout(DEAD_T);
  DEAD_T = setTimeout(function () {
    try {
      localStorage.setItem(DEAD_KEY, JSON.stringify(ICON_DEAD));
      localStorage.setItem(FAILS_KEY, JSON.stringify(ICON_FAILS));
    } catch (e) {}
  }, 500);
}
function iconFailed(url){
  if (FAILED_NOW[url] || ICON_DEAD[url]) return;
  FAILED_NOW[url] = true;
  const f = ICON_FAILS[url] = { n: ((ICON_FAILS[url] && ICON_FAILS[url].n) || 0) + 1, at: Date.now() };
  if (f.n >= DEAD_AFTER) { ICON_DEAD[url] = Date.now(); delete ICON_FAILS[url]; }
  saveDead();
}
function iconWorked(url){
  if (!ICON_FAILS[url]) return;
  delete ICON_FAILS[url];
  saveDead();
}
const usable = u => !ICON_DEAD[u] && !FAILED_NOW[u];

// A miss for a local file is remembered only once the server says it is not
// there for each of the symbol's local candidates: a 404, or a 200 that is not
// an image (Cloudflare Pages answers a missing file with index.html). A
// request that does not get an answer, a 429 or a 5xx proves nothing, and a
// path that loaded before is kept. Asked once per open.
const CHECKED = {};
function localMissing(sym, cands){
  if (!CHECKED[sym]) CHECKED[sym] = (async function () {
    const local = cands.filter(c => c.indexOf('assets/') === 0);
    if (!local.length) return false;
    for (const c of local) {
      try {
        const r = await fetch(c, { method: 'HEAD', cache: 'no-store' });
        const type = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
        if (!(r.status === 404 || (r.ok && type !== '' && type.indexOf('image/') !== 0))) return false;
      } catch (e) { return false; }
    }
    return true;
  })();
  return CHECKED[sym];
}
// an IPFS logo gets a second gateway, as NFT images do (nft.js)
const IPFS_ALT = 'https://dweb.link/ipfs/';

// Three chances per icon, in order: the contract's own logo, a local file
// named after the ticker, the first letter. The letter is what renders first,
// so a slow image never leaves an empty hole in the row.
function iconHTML(t){
  const sym = t.sym;
  const known = ICON_SEEN[sym];
  const cands = [];
  if (t.logo && usable(t.logo)) cands.push(t.logo);
  if (t.logo && t.logo.indexOf(IPFS) === 0 && usable(IPFS_ALT + t.logo.slice(IPFS.length))) cands.push(IPFS_ALT + t.logo.slice(IPFS.length));
  if (typeof known === 'string') {
    cands.push(known);                       // уже знаем, какой файл есть
  } else if (typeof known !== 'number') {
    const base = localIcon(sym);             // ещё не искали
    cands.push(base + '.png', base + '.svg', base + '.webp');
  }                                          // known is a number - recent miss, not searched
  // Until (or unless) a picture loads: the four core tokens keep their own
  // colour and letter; any other token gets one calm coin with a question mark,
  // the same for all, instead of a letter on a random colour.
  const core = !!COLOR[sym];
  return '<span class="sym' + (core ? '' : ' q') + '"' + (core ? ' style="background:' + COLOR[sym] + '"' : '') + ' ' +
         'data-sym="' + attr(sym) + '" ' +
         'data-logo="' + attr(t.logo || '') + '" ' +
         'data-icons="' + attr(cands.join('|')) + '">' + (core ? attr(sym[0]) : Q_MARK) + '</span>';
}
const Q_MARK = '<svg class="q-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.2 9.2a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.5-2.8 4.3"/><path d="M12 18.2h.01"/></svg>';

// The tint is dropped the moment a real image loads, because most token art is
// transparent and a coloured disc behind it reads as the token's own colour.
function paintIcons(root){
  root.querySelectorAll('.sym[data-icons]').forEach(el => {
    const cands = el.getAttribute('data-icons').split('|').filter(Boolean);
    const sym = el.getAttribute('data-sym') || '';
    let i = 0;
    (function next(){
      if (i >= cands.length) {
        // every candidate failed: a miss only if the server confirms it, and
        // an existing miss keeps its time, or it would never expire
        if (sym && typeof ICON_SEEN[sym] !== 'number')
          localMissing(sym, cands).then(gone => { if (gone && typeof ICON_SEEN[sym] !== 'number') iconRemember(sym, -Date.now()); });
        return;
      }
      const img = new Image();
      img.alt = '';
      img.onload = () => {
        el.textContent = '';
        el.removeAttribute('style');
        el.classList.remove('q');
        el.classList.add('has-img');
        el.appendChild(img);
        // only local paths are worth remembering: a contract logo arrives as a
        // data url, and storing those would fill the quota with base64
        if (sym && cands[i].indexOf('assets/') === 0) iconRemember(sym, cands[i]);
        else iconWorked(cands[i]);
      };
      img.onerror = () => {
        // a local miss is checked per symbol above; this is for the remote
        // urls: skipped for the rest of this open, dead after a few opens
        const c = cands[i];
        if (c.indexOf('assets/') !== 0 && c.indexOf('data:') !== 0) iconFailed(c);
        i += 1; next();
      };
      img.src = cands[i];
    })();
  });
}

// Some questions have no second answer. A factory that does not hold a pair
// says so with a 500 rather than a 400, and asking again three times only
// produces three of them - so the caller can say how many times to try.
const smart = (addr, msg, tries, stop) =>
  getJSON(LCD + '/cosmwasm/wasm/v1/contract/' + addr + '/smart/' + btoa(JSON.stringify(msg)),
          12000, tries || 3, stop);

// One node, one queue. Every mapLimit caps its own fan-out, but several run at
// the same time, so nothing ever capped the total - and the total is what a
// public node answers 500 to. This gate is the only place that sees them all.
const GATE = { n: 0, max: 6, q: [] };
// A public node counts requests per minute, not requests at once, so six in
// flight still delivers a hundred inside ten seconds - which is what it was
// answering 429 to. The queue paces as well as caps: one start every PACE_MS.
const PACE_MS = 120;
const PACE = { next: 0 };
async function slot(){
  if (GATE.n < GATE.max) GATE.n += 1;
  else await new Promise(function (res) { GATE.q.push(res); });
  const now = Date.now();
  const at = Math.max(now, PACE.next);
  PACE.next = at + PACE_MS;
  if (at > now) await nap(at - now);
}
function release(){
  const next = GATE.q.shift();
  if (next) next(); else GATE.n -= 1;
}
const nap = ms => new Promise(function (r) { setTimeout(r, ms); });

// A public node under load answers 429 or simply takes too long. One such
// answer used to be indistinguishable from "there is nothing more here", which
// is how a partial market got mistaken for the whole one.
// `stop` (optional) is asked before every attempt and again once the queue lets
// the request through: a wallet locked meanwhile sends nothing more (#135 review 4)
function halted(){ const e = new Error('stopped'); e.stopped = e.final = true; return e; }
async function getJSON(url, ms = 12000, tries = 3, stop){
  let last;
  for (let i = 0; i < tries; i++) {
    // A retry that leaves immediately is the same burst again, which is why the
    // node was answering 500 three times instead of once.
    if (i) await nap(200 + 300 * i * i);
    if (stop && stop()) throw halted();
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms);
    try {
      await slot();
      let r;
      try {
        if (stop && stop()) throw halted();
        r = await fetch(url, { signal:c.signal });
      }
      finally { release(); }
      if (!r.ok) {
        const err = new Error(url.split('/').pop() + ' -> ' + r.status);
        // callers that need to tell a refusal from a silence read this
        err.status = r.status;
        // 4xx is the node answering. A smart query for a pair that does not
        // exist comes back 400, and asking twice more does not conjure it up.
        // 429 is the exception: that one means "later", not "no".
        // 501 is a 5xx that will never turn into anything else: the endpoint
        // is not built on this node. denom_traces is one of those, and asking
        // three times only made it three refusals.
        err.final = (r.status >= 400 && r.status < 500 && r.status !== 429) ||
                    r.status === 501;
        // A contract asked something it does not understand - a balance{}
        // sent to a pool or an NFT - comes back from publicnode as a 500 with
        // a parse error in the body. That is the contract answering "not me",
        // not the node struggling: no retry, and callers can tell it apart.
        if (r.status >= 500) {
          let body = '';
          try { body = (await r.text()).slice(0, 400); } catch (x) {}
          err.body = body;
          if (/unknown variant|Error parsing into type|missing field|expected one of/i.test(body)) {
            err.final = true;
            err.refused = true;
          }
        }
        throw err;
      }
      return await r.json();
    } catch (e) {
      last = e;
      if (e && e.final) break;
      if (i < tries - 1) await new Promise(z => setTimeout(z, 400 * (i + 1)));
    } finally { clearTimeout(t); }
  }
  throw last;
}
/* Kept in the build, silent by default.

   These traces are how a price computed at six decimals instead of eighteen
   was found, and how an empty hub list was told apart from a hub list with no
   route in it. Neither would have been found by reading the code - both looked
   right. So they stay, and they stay off: ?debug=1 to turn them on, and it is
   remembered until ?debug=0. */
const DEBUG = (function () {
  try {
    if (/[?&]debug=1/.test(location.search)) { localStorage.setItem('fw:debug', '1'); return true; }
    if (/[?&]debug=0/.test(location.search)) { localStorage.removeItem('fw:debug'); return false; }
    return localStorage.getItem('fw:debug') === '1';
  } catch (e) { return false; }
})();
function dbg(){ if (DEBUG) console.info.apply(console, arguments); }

const amt = (raw, dec) => Number(raw || 0) / Math.pow(10, dec);
const fmt = v => v.toLocaleString('en-US', { maximumFractionDigits: v < 1 ? 6 : 2 });
const usd = v => '$' + v.toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:2 });

async function prices(){
  try {
    const d = await getJSON('https://api.coingecko.com/api/v3/simple/price?ids=terra-luna,terrausd&vs_currencies=usd', 8000, 2);
    return { LUNC: d['terra-luna'] && d['terra-luna'].usd, USTC: d['terrausd'] && d['terrausd'].usd };
  } catch (e) { return {}; }
}

export { CW20, DEBUG, EXTRA_PAIRS, FACTORIES, KNOWN_CW20, KNOWN_IBC, LCD, LCD2, NATIVE, POOL_CODES, THIN_LUNC, amt, chainLogo, clean, dbg, esc, fmt, getJSON, iconHTML, paintIcons, prices, smart, usd };
