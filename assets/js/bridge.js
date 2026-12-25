/* The Bridge section: tokens to other networks over Hyperlane warp routes.

   Terra Classic's routes are the public ones from the Hyperlane registry
   (deployments/warp_routes/LUNC and /USTC): coins are locked in the route's
   contract here and the same amount is minted on BSC, Ethereum or Solana.

   This first part is read-only. It draws the section, takes the form
   (network, token, amount, recipient), and quotes the real fee from the
   chain; the button that signs comes in the next part. Nothing here signs.

   Why the fee is always a live quote: the registry's fixed numbers are stale
   (1,400 LUNC to Ethereum there, 3,644 on Dec 11 2026), and the mailbox does
   not refund what is paid above the quote. So the form shows exactly what
   the mailbox asks, read again whenever the amount, token or network change. */
import { LCD, esc } from './chain.js';
import { $ } from './shell.js';
import { currentLang, formatRaw, parseAmount } from './amount.js';
import { S } from './state.js';

/* Paused on 24 Dec 2026: the LUNC reserve behind the routes was found empty,
   with bridged LUNC still in circulation. While this is true the section shows
   why, asks for no quote and takes no amount or address; the routes' reserves
   are still read. Back to false only when the team has checked the backing. */
const PAUSED = true;

const MAILBOX = 'terra1fwg35n5esjgny7d8pxnz8usjpwsvpguk0txsy6cnqxy58x9fdlksjpx3p9';
const PROTOCOL_FEE = 283215;          // uluna, the mailbox's required hook
const GAS_EST = 93;                   // LUNC, Dec 11 test: ~2.18M gas x 1.5 x 28.325

const CHAINS = {
  bsc: { name: 'BNB Smart Chain', short: 'BSC', domain: 56, kind: 'evm', gas: 'BNB', eta: '~1-2 min' },
  ethereum: { name: 'Ethereum', short: 'ETH', domain: 1, kind: 'evm', gas: 'ETH', eta: '~1 min' },
  solana: { name: 'Solana', short: 'SOL', domain: 1399811149, kind: 'svm', gas: 'SOL', eta: '~1-2 min' },
};
// the routes' contracts, per token: here (the lock) and the router on each network
const ROUTES = {
  LUNC: { denom: 'uluna', warp: 'terra1m7jcqxfn4hd7q4sywhw508nxshaf078c4vh83y0ts43y9tlp9dcs50cggy', icon: 'assets/tokens/LUNC.png',
    to: { bsc: '0x481095ecEd7A907e7f390b6226F53a66D379e6e2', ethereum: '0xA4bc47a4C5461eB0E59A585a21A1222EF7544Ac6', solana: 'Dd3ajD8WbEyx7z3HqPnDyvUgFqEBzvF1VePjYd1NGnbr' } },
  USTC: { denom: 'uusd', warp: 'terra1qu3x6vhk4y6w6erhmedzfp2ug53qm5nwpyarxveqa7tvwg0telxqvd3ccf', icon: 'assets/tokens/USTC.png',
    to: { bsc: '0xfC067fd98FD123fC2cAd72d040AF60a523274339', ethereum: '0xf49408beb319aeCe3E8B3550a5C750C19b3F1e51', solana: '7CUdBt1Qn2R2StE7MDPhQW2EhmnGg8zKK8oJXwAGEoyf' } },
};

const sec = $('#st-bridge');

/* ---------- bytes ---------- */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58hex(s){
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let h = n.toString(16); if (h.length % 2) h = '0' + h;
  for (const c of s) { if (c === '1') h = '00' + h; else break; }
  return h;
}
// a 32-byte recipient, as the warp route wants it, or null when the text is not an address
function to32(chainKey, text){
  const t = String(text || '').trim();
  if (CHAINS[chainKey].kind === 'evm') return /^0x[0-9a-fA-F]{40}$/.test(t) ? t.slice(2).toLowerCase().padStart(64, '0') : null;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return null;
  const h = b58hex(t); return h && h.length === 64 ? h : null;
}
const b64 = s => btoa(unescape(encodeURIComponent(s)));
async function smartQ(contract, msg){
  const r = await fetch(LCD + '/cosmwasm/wasm/v1/contract/' + contract + '/smart/' + b64(JSON.stringify(msg)));
  if (!r.ok) throw new Error('query ' + r.status);
  return (await r.json()).data;
}
async function bankOf(addr, denom, signal){
  const r = await fetch(LCD + '/cosmos/bank/v1beta1/balances/' + addr + '/by_denom?denom=' + denom, signal ? { signal } : undefined);
  if (!r.ok) throw new Error('bank ' + r.status);
  // an account with none is answered with an explicit "0": anything else that
  // is not an amount of this coin is no reading, never a zero (#127 review)
  const b = ((await r.json()) || {}).balance;
  if (!b || b.denom !== denom || typeof b.amount !== 'string' || !/^[0-9]+$/.test(b.amount)) throw new Error('bank: unreadable');
  return BigInt(b.amount);
}

/* ---------- the fee: what the mailbox asks for this exact message ---------- */
async function quote(tok, chainKey, micro){
  const R = ROUTES[tok], C = CHAINS[chainKey];
  const router = C.kind === 'evm' ? R.to[chainKey].slice(2).toLowerCase().padStart(64, '0') : b58hex(R.to[chainKey]);
  const body = '0'.repeat(64) + BigInt(micro).toString(16).padStart(64, '0');
  // a failed or malformed hook lookup stops the quote: no fallback fee shown as live
  const hook = hookOf(await smartQ(R.warp, { connection: { get_hook: {} } }));
  const d = await smartQ(MAILBOX, { hook: { quote_dispatch: { sender: R.warp,
    msg: { dest_domain: C.domain, recipient_addr: router, msg_body: body, hook, metadata: null } } } });
  return feeOf(d);
}
// the route's hook: an explicit null is valid, anything else must be a non-empty address
function hookOf(r){
  const hook = r && typeof r === 'object' ? r.hook : undefined;
  if (hook !== null && (typeof hook !== 'string' || !hook.trim())) throw new Error('Invalid route hook');
  return hook;
}
// the mailbox fee, in uluna only: a missing or empty list, another currency or a bad
// amount is no quote (never a partial total or 0 LUNC); an explicit "0" stays valid
function feeOf(d){
  const fees = d && typeof d === 'object' ? d.fees : undefined;
  if (!Array.isArray(fees) || !fees.length) throw new Error('Missing bridge fee');
  return fees.reduce((total, coin) => {
    if (!coin || coin.denom !== 'uluna' || typeof coin.amount !== 'string' || !/^[0-9]+$/.test(coin.amount)) throw new Error('Unsupported or invalid bridge fee');
    return total + BigInt(coin.amount);
  }, 0n);
}

/* ---------- icons ---------- */
let UID = 0;
function bridgeIcon(size, speed){
  const u = 'bi' + (++UID);
  const arc = 'M12 17C15 3.5 33 3.5 36 17';
  return '<svg class="br-icon" width="' + size + '" height="' + size + '" viewBox="0 0 48 48" aria-hidden="true"><defs>' +
    '<linearGradient id="' + u + 'a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ecfeff"/><stop offset="1" stop-color="#67e8f9"/></linearGradient>' +
    '<linearGradient id="' + u + 'b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#0e7490"/></linearGradient>' +
    '<linearGradient id="' + u + 'c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0891b2"/><stop offset="1" stop-color="#083344"/></linearGradient>' +
    '<linearGradient id="' + u + 'd" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fdf4ff"/><stop offset="1" stop-color="#f0abfc"/></linearGradient>' +
    '<linearGradient id="' + u + 'e" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d946ef"/><stop offset="1" stop-color="#86198f"/></linearGradient>' +
    '<linearGradient id="' + u + 'f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a21caf"/><stop offset="1" stop-color="#4a044e"/></linearGradient>' +
    '<linearGradient id="' + u + 'g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#22d3ee"/><stop offset=".5" stop-color="#8b5cf6"/><stop offset="1" stop-color="#e879f9"/></linearGradient>' +
    '<radialGradient id="' + u + 'h"><stop offset="0" stop-color="#fff"/><stop offset=".45" stop-color="#ddd6fe"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient>' +
    '</defs>' +
    '<path d="' + arc + '" stroke="url(#' + u + 'g)" stroke-width="1.8" stroke-linecap="round" fill="none"/>' +
    '<path d="' + arc + '" stroke="#fff" stroke-width="1" stroke-linecap="round" stroke-dasharray="0.01 3.2" fill="none" opacity=".9"><animate attributeName="stroke-dashoffset" from="0" to="-6.4" dur="1s" repeatCount="indefinite"/></path>' +
    '<path d="M4 23.6L12 28.2V37.4L4 32.8z" fill="url(#' + u + 'b)"/><path d="M20 23.6L12 28.2V37.4L20 32.8z" fill="url(#' + u + 'c)"/><path d="M12 19L20 23.6L12 28.2L4 23.6z" fill="url(#' + u + 'a)"/>' +
    '<path d="M4 23.6L12 19L20 23.6M12 28.2V37.4" stroke="#fff" stroke-width=".6" fill="none" opacity=".7"/>' +
    '<path d="M28 23.6L36 28.2V37.4L28 32.8z" fill="url(#' + u + 'e)"/><path d="M44 23.6L36 28.2V37.4L44 32.8z" fill="url(#' + u + 'f)"/><path d="M36 19L44 23.6L36 28.2L28 23.6z" fill="url(#' + u + 'd)"/>' +
    '<path d="M28 23.6L36 19L44 23.6M36 28.2V37.4" stroke="#fff" stroke-width=".6" fill="none" opacity=".7"/>' +
    '<circle cx="12" cy="17" r="1.7" fill="#ecfeff"/><circle cx="36" cy="17" r="1.7" fill="#fdf4ff"/>' +
    '<circle r="4.5" fill="url(#' + u + 'h)"><animateMotion dur="' + speed + '" repeatCount="indefinite" path="' + arc + '"/></circle></svg>';
}
// the link between networks (Nans's art): Terra's cyan cube and the other
// network's magenta one on Frontier's own spike, a pulse running across
function linkArt(w, speed){
  const u = 'lk' + (++UID), h = Math.round(w * 124 / 464);
  const g = (id, x2, y2, a, b) => '<linearGradient id="' + u + id + '" x1="0" y1="0" x2="' + x2 + '" y2="' + y2 + '"><stop offset="0" stop-color="' + a + '"/><stop offset="1" stop-color="' + b + '"/></linearGradient>';
  const path = 'M-210 -25.5 L-151 -24.5 L-86 -22.5 L-53 -22 L-28.5 0 L8 0 L32.5 -22 L71 -22.5 L155 -24.5 L204 -25.5';
  return '<svg class="br-link" width="' + w + '" height="' + h + '" viewBox="0 0 464 124" aria-hidden="true"><defs>' +
    g('a', 1, 1, '#ecfeff', '#67e8f9') + g('b', 0, 1, '#22d3ee', '#0e7490') + g('c', 0, 1, '#0891b2', '#083344') +
    g('d', 1, 1, '#fdf4ff', '#f0abfc') + g('e', 0, 1, '#d946ef', '#86198f') + g('f', 0, 1, '#a21caf', '#4a044e') +
    '<radialGradient id="' + u + 'h"><stop offset="0" stop-color="#fff"/><stop offset=".45" stop-color="#ddd6fe"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="' + u + 't"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient>' +
    '<filter id="' + u + 'g" x="0" y="0" width="464" height="124" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="5.6"/></filter>' +
    '<image id="' + u + 's" href="assets/letters/spike.png" width="41" height="431" transform="translate(451.5 50) rotate(90)"/>' +
    '<g id="' + u + 'p"><path d="M-19 0 Q-8 -.55 -1 -2.6 L-1 2.6 Q-8 .55 -19 0Z" fill="url(#' + u + 't)"/><circle r="10.5" fill="url(#' + u + 'h)"/><circle r="3.3" fill="#fff"/></g>' +
    '</defs>' +
    '<g filter="url(#' + u + 'g)" opacity=".63"><use href="#' + u + 's"/></g><use href="#' + u + 's"/>' +
    '<g transform="translate(239 81.5)"><g class="lk-flow">' +
      '<animateMotion begin="-1.02s" dur="' + speed + '" path="' + path + '" rotate="auto" calcMode="paced" repeatCount="indefinite"/>' +
      '<animate begin="-1.02s" attributeName="opacity" values="0;1;1;0" keyTimes="0;.07;.93;1" dur="' + speed + '" repeatCount="indefinite"/>' +
      '<use href="#' + u + 'p"/></g><use class="lk-rest" href="#' + u + 'p" display="none"/></g>' +
    '<g transform="translate(154 60) scale(3.55) translate(-12 -28.2)">' +
      '<path d="M4 23.6L12 28.2V37.4L4 32.8z" fill="url(#' + u + 'b)"/><path d="M20 23.6L12 28.2V37.4L20 32.8z" fill="url(#' + u + 'c)"/><path d="M12 19L20 23.6L12 28.2L4 23.6z" fill="url(#' + u + 'a)"/>' +
      '<path d="M4 23.6L12 19L20 23.6M12 28.2V37.4" stroke="#fff" stroke-width=".6" fill="none" opacity=".7"/></g>' +
    '<g transform="translate(305 60) scale(3.55) translate(-36 -28.2)">' +
      '<path d="M28 23.6L36 28.2V37.4L28 32.8z" fill="url(#' + u + 'e)"/><path d="M44 23.6L36 28.2V37.4L44 32.8z" fill="url(#' + u + 'f)"/><path d="M36 19L44 23.6L36 28.2L28 23.6z" fill="url(#' + u + 'd)"/>' +
      '<path d="M28 23.6L36 19L44 23.6M36 28.2V37.4" stroke="#fff" stroke-width=".6" fill="none" opacity=".7"/></g></svg>';
}
// official marks from the Hyperlane registry (chains/*/logo.svg), each on a round badge
const chainSvg = (k, s) => '<img class="br-chain" src="assets/chains/' + k + '.svg" width="' + s + '" height="' + s + '" alt="">';
const pill = (txt, cls) => '<span class="br-pill' + (cls ? ' ' + cls : '') + '">' + txt + '</span>';
const dot = '<span class="br-dot"></span>';

/* ---------- state ---------- */
const F = { chain: 'ethereum', tok: 'LUNC', amount: '', rcpt: '', bal: null, balKey: '', fee: null, feeKey: '', feeErr: false };
const addrOf = () => S.ADDR || (S.SAVED && S.SAVED.addr) || '';
/* Amounts go through the wallet's own amount.js (#103 review): typed in the
   interface language ("1,5" in French is one and a half, not fifteen), read
   once into base units, and shown back with every digit, down to one micro. */
const DEC = 6;
function amountRaw(text, lang){ try { return BigInt(parseAmount(text, DEC, lang)); } catch (e) { return null; } }
function amountErr(text, lang){
  if (!String(text || '').trim()) return '';
  try { parseAmount(text, DEC, lang); return ''; } catch (e) { return e.code === 'empty' ? '' : e.message; }
}
const showRaw = (n, lang) => formatRaw(n, DEC, lang || currentLang());
const toMicro = v => amountRaw(v, currentLang());
const fromMicro = n => showRaw(n);
// big figures (a route's locked total) in whole coins
const fromMicroWhole = n => showRaw((BigInt(n) / 1000000n) * 1000000n);

/* A reply counts only for the inputs it was asked for (#103 review): every
   request takes a ticket, and a reply is used only if its ticket is still the
   latest and the inputs are still the same. A LUNC balance that comes back
   after the switch to USTC, or an Ethereum fee after the switch to Solana, is
   dropped. */
function gate(){
  let seq = 0;
  return { take: key => ({ key, n: ++seq }), ok: (t, keyNow) => t.n === seq && t.key === keyNow };
}
const balKey = () => addrOf() + '|' + F.tok;
const quoteKey = () => F.tok + '|' + F.chain + '|' + String(toMicro(F.amount) || 0n);
// what the fee tile says: the quote only for the inputs on screen
function feeView(f, keyNow){
  if (f.fee != null && f.feeKey === keyNow) return 'live';
  return f.feeErr && f.feeKey === keyNow ? 'error' : 'loading';
}
const balReady = () => F.bal != null && F.balKey === balKey();

function init(){
  sec.innerHTML =
    '<div class="br-hero" aria-hidden="true"><div class="br-hero-glow"></div><div class="br-hero-ring"></div><div class="br-hero-ring b"></div>' +
      '<div class="br-hero-ico">' + linkArt(464, '1.3s') + '</div>' +
      '<div class="br-hero-cap"><b>CONNECTING NETWORKS</b><span>Terra Classic · BSC · Ethereum · Solana</span></div></div>' +
    '<div class="br-grid">' +
      '<div class="br-nets r" role="radiogroup" aria-label="Destination network"><span class="br-lb">To</span>' +
        Object.keys(CHAINS).map(k => '<button type="button" role="radio" class="br-net" data-chain="' + k + '">' + chainSvg(k, 34) + '<span>' + CHAINS[k].short + '</span></button>').join('') +
      '</div>' +
      '<div class="br-main">' +
        '<span class="br-rail" aria-hidden="true"><i></i></span>' +
        '<div class="br-card br-head r"><div class="br-head-t"><h2>Bridge</h2><p>' + (PAUSED ? 'Hyperlane routes between Terra Classic and other networks' : 'Move tokens between networks via Hyperlane, no custodian') + '</p></div>' +
          '<div class="br-route"><div class="br-chip from"><img src="assets/tokens/LUNC.png" alt="" width="40" height="40"><div><span class="br-lb">From</span><b>Terra Classic</b></div></div>' +
          '<span class="br-land" id="br-land">' + linkArt(172, '2.4s') + '</span>' +
          '<div class="br-chip to"><span id="br-to-ico"></span><div><span class="br-lb">To</span><b id="br-to-name"></b></div></div></div></div>' +
        '<div class="br-card br-form r">' +
          '<div class="br-form-top"><span class="br-pair"><img id="br-tok-ico" alt="" width="40" height="40"><span id="br-pair-chain"></span></span>' +
            '<div class="br-form-t"><b id="br-title"></b><span id="br-sub"></span></div>' + (PAUSED ? pill('Paused', 'warn') : pill(dot + 'Live route')) + '</div>' +
          (PAUSED ? '<div class="br-stop" role="note"><p>The LUNC reserve behind this bridge on Terra Classic was found empty on 24 December 2026, while bridged LUNC is still in circulation on other networks.</p>' +
            '<p>USTC is on hold as a precaution. Please do not use these routes from other sites either.</p>' +
            '<p>LUNC and USTC in your own wallet on Terra Classic are not affected.</p></div>' : '') +
          '<div class="br-seg" role="radiogroup" aria-label="Token"><button type="button" role="radio" data-tok="LUNC">LUNC</button><button type="button" role="radio" data-tok="USTC">USTC</button></div>' +
          '<div class="br-row2"><div class="br-tile br-amt"><label class="br-lb" for="br-amount">Amount</label><input id="br-amount" inputmode="decimal" autocomplete="off" placeholder="0"><span class="br-unit" id="br-unit"></span><button type="button" class="br-max" id="br-max">MAX</button><p class="br-amt-err" id="br-amt-err" hidden></p></div>' +
            '<div class="br-tile"><span class="br-lb">Available</span><b class="br-v" id="br-bal">—</b></div></div>' +
          '<div class="br-tile br-rcpt"><div class="br-rcpt-in"><label class="br-lb" for="br-rcpt" id="br-rcpt-l"></label><input id="br-rcpt" autocomplete="off" spellcheck="false"></div><span id="br-rcpt-ok"></span></div>' +
          '<div class="br-tiles"><div class="br-tile"><span class="br-lb">You receive</span><b class="br-v" id="br-recv">—</b></div>' +
            '<div class="br-tile"><span class="br-lb">Bridge fee</span><b class="br-v" id="br-fee">—</b></div>' +
            '<div class="br-tile"><span class="br-lb">Arrives in</span><b class="br-v" id="br-eta"></b></div></div>' +
          '<p class="br-cost" id="br-cost"></p>' +
          '<div class="br-acts"><button type="button" class="br-go" id="br-go" disabled><b>Review transfer</b><small>Signing arrives in the next update</small></button>' +
            '<a class="br-alt" href="https://explorer.hyperlane.xyz" target="_blank" rel="noopener"><b>Hyperlane Explorer</b><small>track any message</small></a></div>' +
        '</div>' +
        '<h3 class="br-h r">In transit</h3>' +
        '<div class="br-card br-empty r">' + bridgeIcon(44, '3.2s') + '<div><b>Nothing in flight</b><span>' + (PAUSED ? 'No transfers yet from this wallet' : 'A transfer you send shows here until it lands on the other network.') + '</span></div></div>' +
      '</div>' +
      '<aside class="br-side">' +
        '<div class="br-card br-act r">' + bridgeIcon(38, '2.4s') + '<div><b>Bridge activity</b><span>No transfers yet from this wallet</span></div></div>' +
        '<div class="br-ads r" id="br-ads"></div>' +
        '<div class="br-h2 r"><span>Routes</span><em>2</em></div>' +
        '<div id="br-routes"></div>' +
        '<p class="br-foot r">' + (PAUSED ? 'Frontier sends nothing over these routes. The coins locked for each one are read live from the chain.'
          : 'Routes run on the public Hyperlane contracts on Terra Classic. The coins locked for each one are read live from the chain, and so is the fee for each transfer.') + '</p>' +
      '</aside>' +
    '</div>';
  sec.classList.toggle('br-off', PAUSED);
  if (PAUSED) sec.querySelectorAll('.br-form input, .br-form button').forEach(el => { el.disabled = true; });
  sec.querySelectorAll('.r').forEach((el, i) => el.style.setProperty('--i', i));

  sec.querySelectorAll('.br-net').forEach(b => b.addEventListener('click', () => { F.chain = b.dataset.chain; draw(); requote(); }));
  sec.querySelectorAll('.br-seg button').forEach(b => b.addEventListener('click', () => { F.tok = b.dataset.tok; draw(); loadBal(); requote(); }));
  $('#br-amount').addEventListener('input', e => { F.amount = e.target.value; drawNums(); requote(); });
  $('#br-rcpt').addEventListener('input', e => { F.rcpt = e.target.value; drawRcpt(); });
  $('#br-max').addEventListener('click', () => {
    // only with this token's and this wallet's own balance, and for LUNC a
    // current fee: MAX leaves room for the fee and the gas
    if (!balReady()) return;
    if (F.tok === 'LUNC' && feeView(F, quoteKey()) !== 'live') return;
    let m = F.bal;
    if (F.tok === 'LUNC') m -= F.fee + BigInt(GAS_EST * 2) * 1000000n;
    if (m < 0n) m = 0n;
    F.amount = formatRaw(m, DEC, currentLang(), { group: false });
    $('#br-amount').value = F.amount; drawNums(); requote();
  });
  draw();
  // the amount is read in the interface language, and shown in it
  document.addEventListener('frontier:lang', draw);
  // only a change of 'on' counts: enter() itself sets classes on the section,
  // and reacting to those would loop forever
  let was = sec.classList.contains('on');
  new MutationObserver(() => {
    const now = sec.classList.contains('on');
    if (now === was) return;
    was = now;
    if (now) enter(); else leave();
  }).observe(sec, { attributes: true, attributeFilter: ['class'] });
}

function draw(){
  const C = CHAINS[F.chain];
  sec.querySelectorAll('.br-net').forEach(b => { const on = b.dataset.chain === F.chain; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  sec.querySelectorAll('.br-seg button').forEach(b => { const on = b.dataset.tok === F.tok; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  $('#br-to-ico').innerHTML = chainSvg(F.chain, 40);
  $('#br-to-name').textContent = C.name;
  $('#br-tok-ico').src = ROUTES[F.tok].icon;
  $('#br-pair-chain').innerHTML = chainSvg(F.chain, 40);
  $('#br-title').textContent = PAUSED ? 'Transfers are paused' : F.tok + ' → ' + C.name;
  $('#br-sub').textContent = PAUSED ? 'LUNC and USTC, every network' : 'Hyperlane warp route · arrives as ' + F.tok + ' (Hyperlane synthetic) on ' + C.name;
  $('#br-unit').textContent = F.tok;
  $('#br-rcpt-l').textContent = 'Recipient on ' + C.name;
  $('#br-rcpt').placeholder = C.kind === 'evm' ? '0x… address on ' + C.short : 'Solana address';
  $('#br-eta').textContent = C.eta;
  drawRcpt(); drawNums(); drawBal(); drawRoutes();
}
function drawBal(){
  $('#br-bal').textContent = balReady() ? fromMicro(F.bal) + ' ' + F.tok : '—';
  const mx = $('#br-max');
  mx.disabled = maxOff(F, quoteKey(), balReady());
}
// MAX needs a current balance; for LUNC also a live fee, since MAX leaves room for it
function maxOff(f, keyNow, balOk){ return !balOk || (f.tok === 'LUNC' && feeView(f, keyNow) !== 'live'); }
function drawRcpt(){
  const box = $('#br-rcpt-ok'); const C = CHAINS[F.chain];
  if (!F.rcpt.trim()) { box.innerHTML = ''; return; }
  box.innerHTML = to32(F.chain, F.rcpt)
    ? pill('<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 5.2l2.2 2.2 4.8-5" stroke="#67e8f9" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>' + (C.kind === 'evm' ? 'EVM address' : 'Solana address'), 'soft')
    : pill('Invalid address for ' + C.short, 'warn');
}
function drawNums(){
  const m = toMicro(F.amount);
  $('#br-recv').textContent = m && m > 0n ? fromMicro(m) + ' ' + F.tok : '—';
  const ae = $('#br-amt-err'), why = amountErr(F.amount, currentLang());
  ae.textContent = why; ae.hidden = !why;
  const fee = $('#br-fee');
  const v = feeView(F, quoteKey());
  if (v === 'live') fee.innerHTML = esc(fromMicro(F.fee)) + ' LUNC' + pill('Current fee', 'soft tiny');
  else if (v === 'error') fee.textContent = 'Unavailable';
  else fee.innerHTML = '<span class="br-wait">Updating\u2026</span>';
  const cost = $('#br-cost');
  cost.textContent = v === 'live' ? 'Plus network gas on Terra Classic, about ' + GAS_EST + ' LUNC. Paid above the quote is not refunded, so the transfer attaches exactly this fee.' : '';
}

/* ---------- live data ---------- */
const QUOTE = gate(), BAL = gate();
let qTimer = null;
function requote(){
  if (PAUSED) return;                  // no fee on screen: it would look like a working route
  // the old fee goes the moment its inputs change, not when the new one lands
  clearTimeout(qTimer);
  F.fee = null; F.feeErr = false; F.feeKey = '';
  const t = QUOTE.take(quoteKey());
  drawNums(); drawBal();
  qTimer = setTimeout(async () => {
    const m = toMicro(F.amount); const micro = m && m > 0n ? m : 1000000n;
    let q = null, bad = false;
    try { q = await quote(F.tok, F.chain, micro); } catch (e) { bad = true; }
    if (!QUOTE.ok(t, quoteKey())) return;
    F.fee = q; F.feeErr = bad; F.feeKey = t.key;
    drawNums(); drawBal();
  }, 350);
}
async function loadBal(){
  if (PAUSED) return;
  F.bal = null; F.balKey = ''; drawBal();
  const a = addrOf(); if (!a) return;
  const t = BAL.take(balKey());
  let v = null;
  try { v = await bankOf(a, ROUTES[F.tok].denom); } catch (e) {}
  if (!BAL.ok(t, balKey())) return;
  F.bal = v; F.balKey = v == null ? '' : t.key;
  drawBal();
}
/* The coins locked for each route (#127 review): read when the section opens
   and once a minute while it stays open, with the time of the last good read.
   The raw amounts are kept, so another language only writes them again. */
const RES = { LUNC: { raw: null, at: 0, state: 'wait' }, USTC: { raw: null, at: 0, state: 'wait' } };
const RES_READ = gate();
function lockedText(tok, r){
  if (r.state === 'wait') return 'Updating\u2026';
  if (r.state !== 'ok') return 'Unavailable';
  const n = r.raw > 0n && r.raw < 1000000n ? '< 1' : fromMicroWhole(r.raw);
  return n + ' ' + tok + ' locked on Terra Classic';
}
function readText(r, nowMs, lang){
  if (!r.at) return '';
  const d = new Date(r.at), t = { hour: '2-digit', minute: '2-digit' };
  const day = d.toDateString() === new Date(nowMs).toDateString() ? {} : { day: 'numeric', month: 'short' };
  return (r.state === 'ok' ? 'Read at ' : 'Last read at ') + d.toLocaleString(lang, Object.assign(day, t));
}
function drawRoutes(){
  const box = $('#br-routes');
  if (!box) return;
  if (!box.children.length) {
    box.innerHTML = Object.keys(RES).map(tok => '<div class="br-rt r" data-tok="' + tok + '"><img src="' + ROUTES[tok].icon + '" alt="" width="40" height="40"><div><b>' + tok + '</b>' +
      '<span class="br-rt-v"></span><span class="br-rt-at"></span></div>' +
      '<span class="br-rt-n">' + Object.keys(CHAINS).map(k => chainSvg(k, 22)).join('') + '</span>' + (PAUSED ? pill('Paused', 'warn tiny') : '') + '</div>').join('');
    box.querySelectorAll('.r').forEach(el => el.style.setProperty('--i', 6));
  }
  box.querySelectorAll('.br-rt').forEach(el => {
    const r = RES[el.dataset.tok];
    el.querySelector('.br-rt-v').textContent = lockedText(el.dataset.tok, r);
    el.querySelector('.br-rt-at').textContent = readText(r, Date.now(), currentLang());
  });
}
// One read per coin at a time, for at most RES_WAIT, answer body included: a
// newer one ends the older, and so does closing the section (#129 review)
const RES_WAIT = 15000, RES_CTL = {};
async function readRoutes(){
  const t = RES_READ.take('routes');
  await Promise.all(Object.keys(RES).map(async tok => {
    let raw = null;
    if (RES_CTL[tok]) RES_CTL[tok].abort();
    const c = RES_CTL[tok] = new AbortController(), stop = setTimeout(() => c.abort(), RES_WAIT);
    try { raw = await bankOf(ROUTES[tok].warp, ROUTES[tok].denom, c.signal); } catch (e) {}
    clearTimeout(stop);
    if (RES_CTL[tok] === c) delete RES_CTL[tok];
    if (!RES_READ.ok(t, 'routes')) return;                  // a newer read is under way
    const r = RES[tok];
    if (raw === null) r.state = 'error';
    else Object.assign(r, { raw, at: Date.now(), state: 'ok' });
    drawRoutes();
  }));
}
let resTimer = null;
function watchRoutes(on){
  clearInterval(resTimer); resTimer = null;
  if (!on) {
    // a read cut off by closing says nothing about the reserve: its answer is dropped
    RES_READ.take('closed');
    Object.values(RES_CTL).forEach(c => c.abort());
    return;
  }
  readRoutes();
  resTimer = setInterval(() => { if (!document.hidden) readRoutes(); }, 60000);
}

/* ---------- the banner carousel joins the section, then goes back home ---------- */
let adsHome = null;
function adsIn(){
  const ads = document.getElementById('ads'), slot = $('#br-ads');
  if (!ads || !slot || slot.contains(ads)) return;
  adsHome = { parent: ads.parentNode, next: ads.nextSibling };
  slot.append(ads);
}
function adsOut(){
  const ads = document.getElementById('ads');
  if (!ads || !adsHome || !$('#br-ads').contains(ads)) return;
  if (adsHome.next && adsHome.next.parentNode === adsHome.parent) adsHome.parent.insertBefore(ads, adsHome.next);
  else adsHome.parent.append(ads);
  adsHome = null;
}

/* ---------- the opening ---------- */
let seen = false;
function enter(){
  adsIn();
  loadBal(); requote(); railH(); watchRoutes(true);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  sec.classList.remove('br-play', 'br-quick');
  void sec.offsetWidth;
  if (calm) return;
  if (PAUSED) { sec.classList.add('br-quick'); return; }   // no "connecting networks" opening
  if (!seen) {
    seen = true;
    // where the big icon lands: the small one between From and To
    requestAnimationFrame(() => {
      const hero = sec.querySelector('.br-hero-ico'), land = $('#br-land');
      if (hero && land) {
        const h = hero.getBoundingClientRect(), l = land.getBoundingClientRect();
        if (l.width) {
          sec.style.setProperty('--br-dx', (l.left + l.width / 2 - (h.left + h.width / 2)) + 'px');
          sec.style.setProperty('--br-dy', (l.top + l.height / 2 - (h.top + h.height / 2)) + 'px');
          sec.style.setProperty('--br-s', (l.width / h.width).toFixed(3));
        }
      }
      sec.classList.add('br-play');
    });
  } else sec.classList.add('br-quick');
}
// the rail's streak runs the full height of the column, however tall it is
function railH(){ const m = sec.querySelector('.br-main'); if (m) sec.style.setProperty('--br-rail-h', (m.offsetHeight + 20) + 'px'); }
function leave(){ sec.classList.remove('br-play', 'br-quick'); adsOut(); watchRoutes(false); }

// last: everything above is declared by now
if (sec) init();

export { quote, to32 };
