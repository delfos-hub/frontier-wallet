/* The Bridge section: tokens to other networks over Hyperlane warp routes.

   Terra Classic's routes are the public ones from the Hyperlane registry
   (deployments/warp_routes/LUNC and /USTC): coins are locked in the route's
   contract here and the same amount is minted on BSC, Ethereum or Solana.

   The form takes the network, token, amount and recipient and quotes the
   real fee from the chain. Sending is the wallet's usual contract path
   (tx.js dryRunSwap / sendSwap): the transfer is simulated first, the review
   shows every cost, and a second press signs. Delivery is then watched on
   the other network itself: the destination mailbox's delivered(id) on BSC
   and Ethereum, the recipient's token balance on Solana.

   Why the fee is always a live quote: the registry's fixed numbers are stale
   (1,400 LUNC to Ethereum there, 3,644 on Dec 11 2026), and the mailbox does
   not refund what is paid above the quote. So the form shows exactly what
   the mailbox asks, read again whenever the amount, token or network change. */
import { LCD, esc } from './chain.js';
import { $, buzz } from './shell.js';
import { currentLang, formatRaw, parseAmount } from './amount.js';
import { S } from './state.js';
import { refreshBalances } from './tokens.js';
import { dryRunSwap, sendSwap } from './tx.js';
import { notify } from './notify.js';

const MAILBOX = 'terra1fwg35n5esjgny7d8pxnz8usjpwsvpguk0txsy6cnqxy58x9fdlksjpx3p9';
const PROTOCOL_FEE = 283215;          // uluna, the mailbox's required hook
const GAS_EST = 60;                   // LUNC, before a simulation; Dec 11 wallet send: 53.72

// mailboxes and public nodes: the Hyperlane registry, chains/*/addresses.yaml and metadata.yaml
const CHAINS = {
  bsc: { name: 'BNB Smart Chain', short: 'BSC', domain: 56, kind: 'evm', gas: 'BNB', eta: '~1-2 min',
    mailbox: '0x2971b9Aec44bE4eb673DF1B88cDB57b96eefe8a4', rpc: ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org'], scan: 'https://bscscan.com/token/' },
  ethereum: { name: 'Ethereum', short: 'ETH', domain: 1, kind: 'evm', gas: 'ETH', eta: '~1 min',
    mailbox: '0xc005dc82818d67AF737725bD4bf75435d065D239', rpc: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'], scan: 'https://etherscan.io/token/' },
  solana: { name: 'Solana', short: 'SOL', domain: 1399811149, kind: 'svm', gas: 'SOL', eta: '~1-2 min',
    rpc: ['https://api.mainnet-beta.solana.com'], scan: 'https://solscan.io/token/' },
};
// the routes' contracts, per token: here (the lock) and the router on each network
const ROUTES = {
  LUNC: { denom: 'uluna', warp: 'terra1m7jcqxfn4hd7q4sywhw508nxshaf078c4vh83y0ts43y9tlp9dcs50cggy', icon: 'assets/tokens/LUNC.png',
    to: { bsc: '0x481095ecEd7A907e7f390b6226F53a66D379e6e2', ethereum: '0xA4bc47a4C5461eB0E59A585a21A1222EF7544Ac6', solana: 'Dd3ajD8WbEyx7z3HqPnDyvUgFqEBzvF1VePjYd1NGnbr' },
    mint: '8dxTo5reLtvRDx3Q8WEP33Uj2C5u6372EygJdNbsLFKG' },
  USTC: { denom: 'uusd', warp: 'terra1qu3x6vhk4y6w6erhmedzfp2ug53qm5nwpyarxveqa7tvwg0telxqvd3ccf', icon: 'assets/tokens/USTC.png',
    to: { bsc: '0xfC067fd98FD123fC2cAd72d040AF60a523274339', ethereum: '0xf49408beb319aeCe3E8B3550a5C750C19b3F1e51', solana: '7CUdBt1Qn2R2StE7MDPhQW2EhmnGg8zKK8oJXwAGEoyf' },
    mint: 'GNUbsF5mrurtDzNc65HipN5Fyzzzqbj5UonLNhj9frjF' },
};

const sec = $('#st-bridge');

/* ---------- bytes ---------- */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58hex(s){
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let h = n === 0n ? '' : n.toString(16); if (h.length % 2) h = '0' + h;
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
/* The route's own contracts are never a recipient: a token sent to its own
   router (the LUNC or USTC token on that network) is lost. Pasting the token
   address from an explorer instead of the wallet's own is an easy mistake. */
function isRouteContract(chainKey, text){
  const h = to32(chainKey, text);
  if (!h) return false;
  return Object.values(ROUTES).some(r => {
    const a = r.to[chainKey];
    return h === (CHAINS[chainKey].kind === 'evm' ? a.slice(2).toLowerCase().padStart(64, '0') : b58hex(a));
  });
}
const b64 = s => btoa(unescape(encodeURIComponent(s)));
async function smartQ(contract, msg){
  const r = await fetch(LCD + '/cosmwasm/wasm/v1/contract/' + contract + '/smart/' + b64(JSON.stringify(msg)));
  if (!r.ok) throw new Error('query ' + r.status);
  return (await r.json()).data;
}
async function bankOf(addr, denom){
  const r = await fetch(LCD + '/cosmos/bank/v1beta1/balances/' + addr + '/by_denom?denom=' + denom);
  if (!r.ok) throw new Error('bank ' + r.status);
  return BigInt((await r.json()).balance.amount || '0');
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
        '<div class="br-card br-head r"><div class="br-head-t"><h2>Bridge</h2><p>Move tokens between networks via Hyperlane, no custodian</p></div>' +
          '<div class="br-route"><div class="br-chip from"><img src="assets/tokens/LUNC.png" alt="" width="40" height="40"><div><span class="br-lb">From</span><b>Terra Classic</b></div></div>' +
          '<span class="br-land" id="br-land">' + linkArt(172, '2.4s') + '</span>' +
          '<div class="br-chip to"><span id="br-to-ico"></span><div><span class="br-lb">To</span><b id="br-to-name"></b></div></div></div></div>' +
        '<div class="br-card br-form r">' +
          '<div class="br-form-top"><span class="br-pair"><img id="br-tok-ico" alt="" width="40" height="40"><span id="br-pair-chain"></span></span>' +
            '<div class="br-form-t"><b id="br-title"></b><span id="br-sub"></span></div>' + pill(dot + 'Live route') + '</div>' +
          '<div class="br-seg" role="radiogroup" aria-label="Token"><button type="button" role="radio" data-tok="LUNC">LUNC</button><button type="button" role="radio" data-tok="USTC">USTC</button></div>' +
          '<div class="br-row2"><div class="br-tile br-amt"><label class="br-lb" for="br-amount">Amount</label><input id="br-amount" inputmode="decimal" autocomplete="off" placeholder="0"><span class="br-unit" id="br-unit"></span><button type="button" class="br-max" id="br-max">MAX</button><p class="br-amt-err" id="br-amt-err" hidden></p></div>' +
            '<div class="br-tile"><span class="br-lb">Available</span><b class="br-v" id="br-bal">—</b></div></div>' +
          '<div class="br-tile br-rcpt"><div class="br-rcpt-in"><label class="br-lb" for="br-rcpt" id="br-rcpt-l"></label><input id="br-rcpt" autocomplete="off" spellcheck="false"></div><span id="br-rcpt-ok"></span></div>' +
          '<div class="br-tiles"><div class="br-tile"><span class="br-lb">You receive</span><b class="br-v" id="br-recv">—</b></div>' +
            '<div class="br-tile"><span class="br-lb">Bridge fee</span><b class="br-v" id="br-fee">—</b></div>' +
            '<div class="br-tile"><span class="br-lb">Arrives in</span><b class="br-v" id="br-eta"></b></div></div>' +
          '<p class="br-cost" id="br-cost"></p>' +
          '<div class="br-review" id="br-review" hidden></div>' +
          '<p class="br-err" id="br-err" hidden></p>' +
          '<div class="br-acts"><button type="button" class="br-go" id="br-go"><b id="br-go-t">Review transfer</b><small id="br-go-s"></small></button>' +
            '<a class="br-alt" href="https://explorer.hyperlane.xyz" target="_blank" rel="noopener"><b>Hyperlane Explorer</b><small>track any message</small></a></div>' +
        '</div>' +
        '<h3 class="br-h r">In transit</h3>' +
        '<div id="br-flight" class="r"></div>' +
        '<div id="br-recent" class="r"></div>' +
      '</div>' +
      '<aside class="br-side">' +
        '<div class="br-card br-act r">' + bridgeIcon(38, '2.4s') + '<div><b>Bridge activity</b><span id="br-act-s">No transfers yet from this wallet</span></div></div>' +
        '<div class="br-ads r" id="br-ads"></div>' +
        '<div class="br-h2 r"><span>Routes</span><em>2</em></div>' +
        '<div id="br-routes"></div>' +
        '<p class="br-foot r">Routes run on the public Hyperlane contracts on Terra Classic. Every wrapped coin on the other networks is backed 1:1 by coins locked here. The fee is quoted live from the chain for each transfer.</p>' +
      '</aside>' +
    '</div>';
  sec.querySelectorAll('.r').forEach((el, i) => el.style.setProperty('--i', i));

  sec.querySelectorAll('.br-net').forEach(b => b.addEventListener('click', () => { if (SEND.busy) return; F.chain = b.dataset.chain; drop(); draw(); requote(); }));
  sec.querySelectorAll('.br-seg button').forEach(b => b.addEventListener('click', () => { if (SEND.busy) return; F.tok = b.dataset.tok; drop(); draw(); loadBal(); requote(); }));
  $('#br-amount').addEventListener('input', e => { F.amount = e.target.value; drop(); drawNums(); requote(); });
  $('#br-rcpt').addEventListener('input', e => { F.rcpt = e.target.value; drop(); drawRcpt(); drawGo(); });
  $('#br-go').addEventListener('click', press);
  $('#br-max').addEventListener('click', () => {
    // only with this token's and this wallet's own balance, and for LUNC a
    // current fee: MAX leaves room for the fee and the gas
    if (!balReady()) return;
    if (F.tok === 'LUNC' && feeView(F, quoteKey()) !== 'live') return;
    let m = F.bal;
    if (F.tok === 'LUNC') m -= F.fee + BigInt(GAS_EST * 2) * 1000000n;
    if (m < 0n) m = 0n;
    F.amount = formatRaw(m, DEC, currentLang(), { group: false });
    $('#br-amount').value = F.amount; drop(); drawNums(); requote();
  });
  draw();
  routes();
  drawFlight();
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
  $('#br-title').textContent = F.tok + ' → ' + C.name;
  $('#br-sub').textContent = 'Hyperlane warp route · arrives as ' + F.tok + ' (Hyperlane synthetic, 1:1 backed) on ' + C.name;
  $('#br-unit').textContent = F.tok;
  $('#br-rcpt-l').textContent = 'Recipient on ' + C.name;
  $('#br-rcpt').placeholder = C.kind === 'evm' ? '0x… address on ' + C.short : 'Solana address';
  $('#br-eta').textContent = C.eta;
  drawRcpt(); drawNums(); drawBal();
}
function drawBal(){
  $('#br-bal').textContent = balReady() ? fromMicro(F.bal) + ' ' + F.tok : '—';
  const mx = $('#br-max');
  mx.disabled = maxOff(F, quoteKey(), balReady());
  drawGo();
}
// MAX needs a current balance; for LUNC also a live fee, since MAX leaves room for it
function maxOff(f, keyNow, balOk){ return !balOk || (f.tok === 'LUNC' && feeView(f, keyNow) !== 'live'); }
function drawRcpt(){
  const box = $('#br-rcpt-ok'); const C = CHAINS[F.chain];
  if (!F.rcpt.trim()) { box.innerHTML = ''; return; }
  if (isRouteContract(F.chain, F.rcpt)) { box.innerHTML = pill('Token contract, not a wallet', 'warn'); return; }
  box.innerHTML = to32(F.chain, F.rcpt)
    ? pill('<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 5.2l2.2 2.2 4.8-5" stroke="#67e8f9" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>' + (C.kind === 'evm' ? 'EVM address' : 'Solana address'), 'soft')
    : pill('Not a ' + C.short + ' address', 'warn');
}
function drawNums(){
  const m = toMicro(F.amount);
  $('#br-recv').textContent = m && m > 0n ? fromMicro(m) + ' ' + F.tok : '—';
  const ae = $('#br-amt-err'), why = amountErr(F.amount, currentLang());
  ae.textContent = why; ae.hidden = !why;
  const fee = $('#br-fee');
  const v = feeView(F, quoteKey());
  if (v === 'live') fee.innerHTML = esc(fromMicro(F.fee)) + ' LUNC' + pill('Live', 'soft tiny');
  else if (v === 'error') fee.textContent = 'Unavailable';
  else fee.innerHTML = '<span class="br-wait">Updating\u2026</span>';
  const cost = $('#br-cost');
  // the gas from the simulation once there is one; before it, the usual amount
  const gasTxt = SEND.plan ? fromMicro(BigInt(SEND.plan.gasFee)) + ' LUNC (simulated)' : 'about ' + GAS_EST + ' LUNC';
  cost.textContent = v === 'live' ? 'Plus network gas on Terra Classic, ' + gasTxt + '. Paid above the quote is not refunded, so the transfer attaches exactly this fee.' : '';
  drawGo();
}

/* ---------- live data ---------- */
const QUOTE = gate(), BAL = gate();
let qTimer = null;
function requote(){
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
  F.bal = null; F.balKey = ''; drawBal();
  const a = addrOf(); if (!a) return;
  const t = BAL.take(balKey());
  let v = null, lunc = null;
  try { v = await bankOf(a, ROUTES[F.tok].denom); } catch (e) {}
  try { lunc = F.tok === 'LUNC' ? v : await bankOf(a, 'uluna'); } catch (e) {}
  if (!BAL.ok(t, balKey())) return;
  F.bal = v; F.balKey = v == null ? '' : t.key; F.lunc = lunc;
  drawBal();
}
async function routes(){
  const box = $('#br-routes');
  const row = (tok, locked) => '<div class="br-rt r"><img src="' + ROUTES[tok].icon + '" alt="" width="40" height="40"><div><b>' + tok + '</b><span>' +
    (locked == null ? 'Locked on Terra Classic' : fromMicroWhole(locked) + ' ' + tok + ' locked on Terra Classic') + '</span></div>' +
    '<span class="br-rt-n">' + Object.keys(CHAINS).map(k => chainSvg(k, 22)).join('') + '</span></div>';
  box.innerHTML = row('LUNC', null) + row('USTC', null);
  const [a, b] = await Promise.all(['LUNC', 'USTC'].map(t => bankOf(ROUTES[t].warp, ROUTES[t].denom).catch(() => null)));
  box.innerHTML = row('LUNC', a) + row('USTC', b);
  box.querySelectorAll('.r').forEach(el => el.style.setProperty('--i', 6));
}

/* ---------- sending ----------
   Press 1 (Review): a fresh quote, the exact message, a simulation, and every
   cost on screen. Press 2 arms (8 s), press 3 signs - the wallet's usual
   double press. Anything typed meanwhile drops the review, so what is signed
   is always what was shown. */
const SEND = { plan: null, steps: null, fee: null, armed: false, busy: '' };
const GAS_ROOM = 150000000n;   // 150 LUNC kept back for gas when checking the balance
function steps(fee){
  const R = ROUTES[F.tok], m = toMicro(F.amount);
  // coins in a message are sorted by denom: uluna before uusd
  const funds = F.tok === 'LUNC'
    ? [{ denom: 'uluna', amount: String(m + fee) }]
    : [{ denom: 'uluna', amount: String(fee) }, { denom: R.denom, amount: String(m) }];
  return [{ contract: R.warp, funds,
    msg: { transfer_remote: { dest_domain: CHAINS[F.chain].domain, recipient: to32(F.chain, F.rcpt), amount: String(m) } } }];
}
// why the button cannot go yet, or '' when it can
function blocker(){
  const m = toMicro(F.amount);
  if (!addrOf()) return 'Open a wallet first';
  if (!S.MNEMONIC) return 'Unlock the wallet to send (a watched address cannot)';
  const why = amountErr(F.amount, currentLang());
  if (why) return why;
  if (!m || m <= 0n) return 'Enter an amount';
  if (!to32(F.chain, F.rcpt)) return 'Enter the recipient on ' + CHAINS[F.chain].short;
  if (isRouteContract(F.chain, F.rcpt)) return 'That is the token contract: coins sent there are lost. Use your wallet address';
  // a fee and a balance only for what is on screen now (#103 review)
  const fv = feeView(F, quoteKey());
  if (fv !== 'live') return fv === 'error' ? 'The fee quote is unavailable' : 'Getting the fee…';
  if (!balReady()) return 'Getting your balance…';
  if (F.tok === 'LUNC' && m + F.fee + GAS_ROOM > F.bal) return 'Not enough LUNC for the amount, fee and gas';
  if (F.tok !== 'LUNC' && m > F.bal) return 'Not enough ' + F.tok;
  if (F.lunc != null && F.tok !== 'LUNC' && F.fee + GAS_ROOM > F.lunc) return 'Not enough LUNC for the fee and gas';
  return '';
}
function drawGo(){
  const b = $('#br-go'); if (!b) return;
  const why = blocker();
  let t = 'Review transfer', sub = why || 'simulated before anything is signed';
  if (SEND.busy) { t = SEND.busy; sub = 'keep this screen open'; }
  else if (SEND.plan && SEND.armed) { t = 'Press again to send'; sub = 'signs with this wallet'; }
  else if (SEND.plan) { t = 'Confirm and send'; sub = F.tok + ' to ' + CHAINS[F.chain].name; }
  $('#br-go-t').textContent = t; $('#br-go-s').textContent = sub;
  b.disabled = !!SEND.busy || (!SEND.plan && !!why);
  b.classList.toggle('armed', !!SEND.armed);
}
function err(t){ const e = $('#br-err'); e.textContent = t || ''; e.hidden = !t; }
function drop(){
  if (SEND.busy) return;
  SEND.plan = SEND.steps = SEND.fee = null; SEND.armed = false;
  $('#br-review').hidden = true; err(''); drawGo();
}
function drawReview(){
  const C = CHAINS[F.chain], m = toMicro(F.amount), p = SEND.plan;
  const gas = BigInt(p.gasFee);
  const totalLunc = (F.tok === 'LUNC' ? m : 0n) + SEND.fee + gas;
  const row = (k, v, strong) => '<div class="br-rv-row' + (strong ? ' strong' : '') + '"><span>' + k + '</span><b>' + v + '</b></div>';
  const r = $('#br-review');
  r.innerHTML = '<div class="br-rv-h">' + pill(dot + 'Simulated') + '<span>Check it before you send</span></div>' +
    row('You send', esc(fromMicro(m)) + ' ' + F.tok) +
    row('Arrives on ' + esc(C.name), esc(fromMicro(m)) + ' ' + F.tok) +
    row('To', '<code>' + esc(F.rcpt.trim()) + '</code>') +
    row('Delivery fee', esc(fromMicro(SEND.fee)) + ' LUNC') +
    row('Network gas', esc(fromMicro(gas)) + ' LUNC') +
    row('Total from this wallet', esc(fromMicro(totalLunc)) + ' LUNC' + (F.tok !== 'LUNC' ? ' + ' + esc(fromMicro(m)) + ' ' + F.tok : ''), true) +
    '<p class="br-rv-n">The recipient needs ' + C.gas + ' on ' + esc(C.name) + ' to move the tokens later. A transfer cannot be called back once it is sent.</p>';
  r.hidden = false;
}
async function review(){
  err('');
  SEND.busy = 'Checking…'; drawGo();
  try {
    const fee = await quote(F.tok, F.chain, toMicro(F.amount));     // fresh, not the one on screen
    const st = steps(fee);
    const plan = await dryRunSwap(addrOf(), st, S.MNEMONIC);
    SEND.fee = fee; SEND.steps = st; SEND.plan = plan;
    F.fee = fee; F.feeKey = quoteKey(); F.feeErr = false;
    drawReview();
  } catch (e) { SEND.plan = null; err('Not possible right now: ' + String(e.message || e)); buzz('error'); }
  SEND.busy = ''; drawNums();
}
async function press(){
  if (SEND.busy) return;
  if (!SEND.plan) { await review(); return; }
  if (!SEND.armed) {
    SEND.armed = true; drawGo();
    const mine = SEND.plan;
    setTimeout(() => { if (SEND.plan === mine && SEND.armed && !SEND.busy) { SEND.armed = false; drawGo(); } }, 8000);
    return;
  }
  SEND.busy = 'Signing and sending…'; SEND.armed = false; drawGo();
  const signer = addrOf();
  const t = { tok: F.tok, chain: F.chain, amount: String(toMicro(F.amount)), rcpt: F.rcpt.trim(), fee: String(SEND.fee), at: Date.now(), wallet: signer, state: 'signing' };
  let sent;
  // Solana has no delivered(id) to ask over plain RPC: the arrival shows as the
  // recipient's balance going up, so the balance before is kept with the transfer
  if (CHAINS[t.chain].kind === 'svm') { try { t.before = String(await solBal(t.rcpt, ROUTES[t.tok].mint)); } catch (e) {} }
  try {
    // the price of delivery can move while the review was open: asked again,
    // and a higher one goes back to the review instead of being signed
    const now = await quote(F.tok, F.chain, toMicro(F.amount));
    if (now > SEND.fee) {
      SEND.busy = ''; SEND.plan = null; F.fee = now; F.feeKey = quoteKey(); $('#br-review').hidden = true;
      err('The delivery fee went up to ' + fromMicro(now) + ' LUNC. Review again.'); drawNums(); return;
    }
    sent = await sendSwap(signer, SEND.steps, S.MNEMONIC, undefined, '', SEND.plan.gasFee,
      hash => { t.hash = hash; t.state = 'sent'; save(t); drawFlight(); });
  } catch (e) {
    SEND.busy = ''; SEND.plan = null; $('#br-review').hidden = true;
    if (t.hash) { t.state = 'failed'; t.error = String(e.message || e).slice(0, 200); save(t); drawFlight(); }
    err('Not sent: ' + String(e.message || e)); buzz('error'); drawGo(); return;
  }
  buzz('success');
  SEND.busy = 'Waiting for the block…'; drawGo();
  let res = null, bad = null;
  try { res = await sent.wait(); } catch (e) { bad = e; }
  if (bad) { t.state = 'failed'; t.error = String(bad.message || bad).replace(/^failed on chain \(code \d+\):\s*/, '').slice(0, 200); }
  else if (res) { t.state = 'dispatched'; t.height = res.height; t.msgId = msgIdOf(res); }
  save(t); drawFlight(); watch();
  const C = CHAINS[t.chain];
  notify({ key: 'bridge:' + sent.hash, wallet: signer, kind: bad ? 'warn' : (res ? 'success' : 'info'), label: 'Bridge',
    title: bad ? 'Not sent: ' + t.tok + ' to ' + C.name : fromMicro(BigInt(t.amount)) + ' ' + t.tok + ' on its way to ' + C.name,
    text: bad ? t.error : (res ? 'Left Terra Classic in block ' + res.height + '. It lands on ' + C.name + ' in about a minute.' : 'Accepted by the network, not in a block yet.') });
  document.dispatchEvent(new CustomEvent('frontier:tx', { detail: { hash: sent.hash, addr: signer } }));
  try { refreshBalances(true, ['native:uluna', 'native:uusd']); } catch (e) {}
  SEND.busy = ''; SEND.plan = SEND.steps = SEND.fee = null; SEND.armed = false;
  $('#br-review').hidden = true;
  if (!bad) { F.amount = ''; $('#br-amount').value = ''; }
  drawNums(); loadBal();
}

/* ---------- transfers in flight, per wallet, kept on this device ---------- */
const KEY = 'fw:bridge:tx';
function all(){ try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function save(t){
  const list = all().filter(x => !(x.hash && x.hash === t.hash));
  list.unshift(t);
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 30))); } catch (e) {}
}
function drawFlight(){
  const box = $('#br-flight'); if (!box) return;
  const me = addrOf();
  const mine = all().filter(t => t.wallet === me && t.hash);
  const live = mine.filter(t => t.state === 'sent' || t.state === 'dispatched').slice(0, 3);
  drawRecent(mine.filter(t => t.state === 'delivered' || t.state === 'failed').slice(0, 3));
  const s = $('#br-act-s');
  if (s) s.textContent = mine.length ? mine.length + ' sent from this wallet' + (live.length ? ' · ' + live.length + ' in flight' : '') : 'No transfers yet from this wallet';
  if (!live.length) {
    box.innerHTML = '<div class="br-card br-empty">' + bridgeIcon(44, '3.2s') + '<div><b>Nothing in flight</b><span>A transfer you send shows here until it lands on the other network.</span></div></div>';
    return;
  }
  box.innerHTML = live.map(t => {
    const C = CHAINS[t.chain], left = t.state === 'dispatched', at = left ? 62.5 : 37.5;
    const slow = left && Date.now() - t.at > 30 * 60000;
    const step = (txt, cls) => '<div class="br-st' + (cls ? ' ' + cls : '') + '"><i></i><span>' + txt + '</span></div>';
    return '<div class="br-card br-fl">' +
      '<div class="br-fl-h"><b>' + esc(fromMicro(BigInt(t.amount))) + ' ' + t.tok + ' → ' + esc(C.name) + '</b>' +
      pill(dot + (slow ? 'Taking longer than usual' : left ? 'Crossing networks' : 'Waiting for the block'), slow ? 'warn' : '') + '</div>' +
      '<div class="br-track"><img src="' + ROUTES[t.tok].icon + '" alt="" width="34" height="34"><div class="br-line"><div class="br-flow"></div>' +
        '<div class="br-fill" style="width:' + at + '%"></div><div class="br-pkt" style="--to:' + at + '%"></div></div>' + chainSvg(t.chain, 34) + '</div>' +
      '<div class="br-steps">' + step('Signed', 'done') + step(left ? 'Left Terra Classic' : 'In the block', left ? 'done' : 'now') +
        step('Validators signing · relaying', left ? 'now' : '') + step('Delivered on ' + esc(C.name), '') + '</div>' +
      '<a class="br-fl-a" href="https://explorer.hyperlane.xyz/?search=' + encodeURIComponent(t.hash) + '" target="_blank" rel="noopener">Track on Hyperlane Explorer ↗</a>' +
    '</div>';
  }).join('');
}

/* ---------- delivery: asked of the other network, not of Terra ---------- */
// the message id the mailbox gave the dispatch (its wasm event)
function msgIdOf(res){
  for (const ev of (res && res.events) || []) {
    if (!/mailbox_dispatch_id$/.test(ev.type || '')) continue;
    for (const a of ev.attributes || []) {
      // older nodes hand event attributes over in base64
      let k = a.key, v = a.value;
      if (k !== 'message_id') { try { k = atob(k); v = atob(v || ''); } catch (e) { continue; } }
      if (k === 'message_id' && /^(0x)?[0-9a-fA-F]{64}$/.test(v || '')) return v.replace(/^0x/, '').toLowerCase();
    }
  }
  return null;
}
async function rpc(urls, body){
  let last;
  for (const u of urls) {
    try {
      const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ jsonrpc: '2.0', id: 1 }, body)) });
      const d = await r.json();
      if (d.error) throw new Error(d.error.message || 'rpc error');
      return d.result;
    } catch (e) { last = e; }
  }
  throw last || new Error('no node');
}
// Mailbox.delivered(bytes32): selector e495f1d4
async function evmDelivered(chainKey, id){
  const C = CHAINS[chainKey];
  const out = await rpc(C.rpc, { method: 'eth_call', params: [{ to: C.mailbox, data: '0xe495f1d4' + id.padStart(64, '0') }, 'latest'] });
  return /1$/.test(String(out || ''));
}
async function solBal(owner, mint){
  const r = await rpc(CHAINS.solana.rpc, { method: 'getTokenAccountsByOwner', params: [owner, { mint }, { encoding: 'jsonParsed' }] });
  return ((r && r.value) || []).reduce((a, x) => a + BigInt(x.account.data.parsed.info.tokenAmount.amount || '0'), 0n);
}
async function lcdTx(hash){
  const r = await fetch(LCD + '/cosmos/tx/v1beta1/txs/' + hash);
  if (!r.ok) throw new Error('tx ' + r.status);
  return (await r.json()).tx_response || {};
}
async function arrived(t){
  if (CHAINS[t.chain].kind === 'svm') {
    if (t.before == null) return false;
    return (await solBal(t.rcpt, ROUTES[t.tok].mint)) >= BigInt(t.before) + BigInt(t.amount);
  }
  if (!t.msgId) { t.msgId = msgIdOf(await lcdTx(t.hash)); if (t.msgId) save(t); }
  return t.msgId ? evmDelivered(t.chain, t.msgId) : false;
}
/* One loop for every transfer this device sent, whichever wallet or screen is
   open: every 15 s while one is in flight, stopped when none is. A transfer
   still not in after 2 h stops being asked about; its card says to check the
   explorer. */
let WATCH = null, ASKING = false;
function watch(){
  if (WATCH) return;
  WATCH = setInterval(async () => {
    if (ASKING) return;
    const open = all().filter(t => t.state === 'dispatched' && Date.now() - t.at < 2 * 3600000);
    if (!open.length) { clearInterval(WATCH); WATCH = null; return; }
    ASKING = true;
    for (const t of open) {
      let yes = false;
      try { yes = await arrived(t); } catch (e) {}
      if (!yes) continue;
      t.state = 'delivered'; t.doneAt = Date.now();
      save(t); drawFlight();
      const C = CHAINS[t.chain];
      notify({ key: 'bridge-in:' + t.hash, wallet: t.wallet, kind: 'success', label: 'Bridge',
        title: fromMicro(BigInt(t.amount)) + ' ' + t.tok + ' arrived on ' + C.name,
        text: 'Delivered in ' + Math.max(1, Math.round((t.doneAt - t.at) / 60000)) + ' min to ' + t.rcpt.slice(0, 6) + '…' + t.rcpt.slice(-4) + '.' });
    }
    ASKING = false;
  }, 15000);
}
// delivered and failed transfers, newest first, under the ones in flight
function drawRecent(list){
  const box = $('#br-recent'); if (!box) return;
  if (!list.length) { box.innerHTML = ''; return; }
  const when = t => new Date(t.doneAt || t.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  box.innerHTML = '<div class="br-h br-rc-h"><span>Recent transfers</span></div><div class="br-rc">' + list.map(t => {
    const C = CHAINS[t.chain], ok = t.state === 'delivered', tokOn = ROUTES[t.tok].to[t.chain];
    const mins = ok && t.doneAt ? ' · ' + Math.max(1, Math.round((t.doneAt - t.at) / 60000)) + ' min' : '';
    return '<div class="br-rc-c"><div class="br-rc-t"><b>' + t.tok + ' → ' + C.short + '</b>' +
      pill(ok ? 'Delivered' : 'Not sent', ok ? 'soft' : 'warn tiny') + '</div>' +
      '<b class="br-v">' + esc(fromMicro(BigInt(t.amount))) + ' ' + t.tok + '</b>' +
      '<span class="br-rc-m">' + when(t) + mins + '</span>' +
      (ok ? '<a class="br-rc-a" href="' + C.scan + tokOn + '" target="_blank" rel="noopener">' + t.tok + ' token on ' + C.short + ' ↗</a>'
          : '<span class="br-rc-m">' + esc(t.error || '') + '</span>') +
    '</div>';
  }).join('') + '</div>';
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
  loadBal(); requote(); drawFlight(); railH();
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  sec.classList.remove('br-play', 'br-quick');
  void sec.offsetWidth;
  if (calm) return;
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
function leave(){ sec.classList.remove('br-play', 'br-quick'); adsOut(); }

// last: everything above is declared by now
if (sec) { init(); watch(); }

export { isRouteContract, quote, to32 };
