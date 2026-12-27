/* DeFi positions: what this address has working outside the wallet.

   Validator staking has its own tab. This is everything else: LP staked in
   Garuda farms, liquidity in Garuda pools, Garuda token staking, GRDX
   staking, Terraport's TERRA staking, Juris tier locks and open Garuda
   limit orders - with the rewards waiting in each and when locked tokens
   come back.

   Where the positions come from, cheapest first:
     1. the contracts every user may have a position in (FIXED);
     2. the contracts this address has called or been paid by, sorted by the
        code they were built from (one code = one kind of contract);
     3. every contract built from the codes of the farm and staking kinds,
        read for this address - the only way to find a position whose
        transactions are older than the history the LCD returns. This one
        is a few hundred light reads, so it runs in the background, at most
        every six hours, and its finds are kept.

   What each contract answers is parsed in defi-parse.js, against real
   mainnet answers (tests/defi.mjs). This screen only reads; claiming,
   unstaking and withdrawing come once the execute messages are confirmed
   from real transactions. */
import { amt, clean, fmt, getJSON, iconHTML, LCD, LCD2, paintIcons, smart, usd } from './chain.js';
import { DEC, knownAsset, mapLimit, reserves, txCandidates, mapPrice, poolPrice } from './market.js';
import { $, buzz, go, tap } from './shell.js';
import { S } from './state.js';
import { fiatNow, fiatOf, heldTokens, refreshBalances, setExtraUsd, tokKey } from './tokens.js';
import * as P from './defi-parse.js';
import { dryRunSwap, sendSwap } from './tx.js';
import { notify } from './notify.js';

const FINDER = 'https://finder.terraclassic.community/columbus-5/address/';
const JURIS = 'cw20:terra1vhgq25vwuhdhn9xjll0rhl2s67jzw78a4g2t78y5kz89q9lsdskq2pxcj2';

// one code id = one kind of contract (read from mainnet, 29 Oct 2026)
const KIND_OF_CODE = {
  '10913': 'farm', '10899': 'farm',          // Garuda farms, current and earlier
  '10907': 'pool',                           // Garuda pools
  '10920': 'stake',                          // Garuda token staking
  '10715': 'dynamic',                        // Terraport dynamic staking
  '11230': 'juris', '11764': 'juris',        // Juris staking, and its staking_v2 (Dec 2026)
  '11408': 'orders'                          // Garuda order book
};
const PLATFORM = { farm: 'Garuda', pool: 'Garuda', stake: 'Garuda', grdx: 'Garuda', orders: 'Garuda',
                   dynamic: 'Terraport', juris: 'Juris' };
const FIXED = [
  { kind: 'grdx', contract: 'terra1dttut659lxn35m7elu794rglzjzmph3a7v8cs6866qn0csa05u7sk0jg3s' },
  { kind: 'dynamic', contract: 'terra1x44ptyv7zp9e289jxqu6x5asxazhjc8gvuj9ltfs6mzvjfuzn8lqluk4u7' },
  { kind: 'juris', contract: 'terra1rta0rnaxz9ww6hnrj9347vdn66gkgxcmcwgpm2jj6qulv8adc52s95qa5y' },
  { kind: 'orders', contract: 'terra15gk54rgdzd4xltxxzfe52y0jlhf7eh0wjvkkr877uvketw8ut90sr7ej8m' }
];
// the kinds worth reading for every contract of their code
const SWEEP_CODES = ['10913', '10920'];
// The sweep asks every farm and staking contract of these codes whether this
// address has a position: a few hundred reads, three or four minutes. A new
// position always comes from a transaction of this address, so the history
// step finds it; the sweep only adds positions older than the history the
// nodes keep, and those do not appear again. So it runs on the first scan of
// an address, and again only when asked (the refresh).
function sweepDue(was, full){ return !!full || !(was && was.swept); }

const me = () => S.ADDR || (S.SAVED && S.SAVED.addr) || '';
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// raw * f, rounded down, in BigInt: Number turns an 18-decimal amount of a
// thousand tokens or more into "1e+21", which no contract takes as a Uint128
const scaleRaw = (raw, f) => {
  const t = String(raw == null ? '0' : raw).trim();
  const n = Number(t);
  const r = /^\d+$/.test(t) ? BigInt(t) : BigInt(Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  if (!(f < 1)) return r.toString();
  if (!(f > 0)) return '0';
  return (r * BigInt(Math.round(f * 1e9)) / 1000000000n).toString();
};
const cut = a => !a ? '' : a.slice(0, 10) + '\u2026' + a.slice(-4);
// in the interface language (the translator sets the page's lang); English as before
const dayLoc = () => { const l = document.documentElement.lang; return l && l !== 'en' ? l : 'en-GB'; };
const day = t => t ? new Date(t * 1000).toLocaleDateString(dayLoc(), { day: 'numeric', month: 'short', year: 'numeric' }) : '';

function permGet(k){ try { const v = localStorage.getItem('fw:perm:' + k); return v === null ? undefined : JSON.parse(v); } catch (e) { return undefined; } }
function permSet(k, v){ try { localStorage.setItem('fw:perm:' + k, JSON.stringify(v)); } catch (e) {} }
function keep(k, v){ try { localStorage.setItem('fw:earn:' + k, JSON.stringify(v)); } catch (e) {} }
function kept(k){ try { return JSON.parse(localStorage.getItem('fw:earn:' + k) || 'null'); } catch (e) { return null; } }

/* A refusal is an answer ("this address has nothing here") and comes back
   as null. Silence - a timeout, a rate limit - is not: it throws, so the
   position is asked again instead of quietly vanishing. That is how Juris
   staking went missing from the list: one 429 during the background sweep
   and the reader saw "no locks". */
class Silent extends Error {}

/* Juris staking_v2 (code 11764): this address's positions come from
   positions_by_owner { owner, limit, start_after }, a page at a time. The
   result is used only when it holds exactly as many positions as user_info
   counts (open_positions); otherwise, or when a page does not answer, the
   read throws, so the last complete result stays on screen and the position
   is asked again (#94 review). */
const JURIS_PAGE = 30;
async function jurisPositions(c, addr, want, rd = q){
  if (!want) return [];
  const out = [], seen = new Set();
  for (let n = 0, after = null; n < 20; n++) {
    const page = await rd(c, { positions_by_owner: after ? { owner: addr, start_after: after, limit: JURIS_PAGE } : { owner: addr, limit: JURIS_PAGE } });
    if (page === null) throw new Silent('positions refused');
    const list = Array.isArray(page) ? page : [];
    let fresh = 0;
    list.forEach(p => { if (p && p.owner === addr && !seen.has(String(p.id))) { seen.add(String(p.id)); out.push(p); fresh++; } });
    if (out.length >= want || list.length < JURIS_PAGE || !fresh) break;
    after = String(list[list.length - 1].id);
  }
  if (out.length !== want) throw new Silent('Juris: ' + out.length + ' of ' + want + ' positions read');
  return out;
}
async function q(c, msg, stop){
  const a = await ask(c, msg, stop);
  if (a.ok) return a.data;
  if (a.refused) return null;
  throw new Silent('no answer from ' + c.slice(0, 12));
}

/* An answer, a refusal, or silence - and only the first two may be kept.
   A query that timed out or hit a rate limit used to be stored as "this
   contract has no minter" for good, which is why every Garuda farm said
   "Could not value the LP": its LP token's minter had been asked during a
   burst, got a 429, and was remembered as nobody. */
/* A contract that answered "no" vs a node that did not answer.
   publicnode returns a contract's own error as a 500 with the reason in the
   body, and returns overload as a 500 too - so the status alone said "no" to
   what was only a busy node, and Juris staking read as "no locks". The body
   decides: a contract's refusal names the contract or the query. */
function refusal(e){
  if (!e || typeof e.status !== 'number') return false;
  if (e.refused) return true;
  if (e.status === 429) return false;
  if (e.status >= 400 && e.status < 500) return true;
  return /query wasm contract failed|not found|Generic error|Custom Error|Unauthorized|Overflow/i.test(e.body || '');
}
/* Contract reads for this screen go to several public nodes in turn.

   One node took every read - balances, prices and a few hundred position
   queries - and answered the burst with 500s and 429s: slow pages, farms
   "not valued", Juris gone and back. Spread over two nodes the same reads
   finish several times faster and rarely hit a limit. A node that fails is
   rested (15 s when busy, a minute when unreachable or blocked by CORS) and
   the next one is asked. */
// Only nodes that answer a browser (checked 29 Oct 2026 with an Origin header):
// binodes sends no access-control-allow-origin, autostake 404s the LCD paths.
const NODES = [
  'https://terra-classic-lcd.publicnode.com',
  'https://lcd.terra-classic.hexxagon.io'
];
const REST = {};
let TURN = 0;
const REFUSED_BODY = /query wasm contract failed|Generic error|Custom Error|Unauthorized|Overflow|Error parsing|unknown variant|missing field|StakedAsset|UnstakedAsset/i;

// Every reader of a position gets its questions through this one: once `stop`
// says the wallet is locked or changed, not one more leaves, whatever the
// reader was about to ask next (#135 review 4)
const reader = stop => Object.assign((c, msg) => q(c, msg, stop), { stop: stop });
class Stopped extends Error { constructor(){ super('stopped'); this.stopped = true; } }

async function ask(c, msg, stop){
  const path = '/cosmwasm/wasm/v1/contract/' + c + '/smart/' + encodeURIComponent(btoa(JSON.stringify(msg)));
  for (let i = 0; i < NODES.length * 2; i++) {
    const node = NODES[TURN++ % NODES.length];
    if ((REST[node] || 0) > Date.now()) continue;
    if (stop && stop()) throw new Stopped();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 9000);
    try {
      const r = await fetch(node + path, { signal: ctl.signal });
      if (r.ok) { const j = await r.json(); return { ok: true, data: j ? j.data : null }; }
      let body = '';
      try { body = await r.text(); } catch (x) {}
      // Only the contract's own words make a refusal. A node that does not
      // serve this route answers 404 or 400 too, and reading that as "no"
      // is how every farm's LP lost its pool: its minter was asked on the
      // second node, which said 404, and the LP was taken to have none.
      if (REFUSED_BODY.test(body)) return { ok: false, refused: true };
      REST[node] = Date.now() + (r.status === 404 || r.status === 400 || r.status === 501 ? 600000 : 15000);
    } catch (e) {
      REST[node] = Date.now() + 60000;            // unreachable or not for browsers
    } finally { clearTimeout(timer); }
  }
  // every node resting: fall back to the wallet's own reader, once
  if (stop && stop()) throw new Stopped();
  try { const r = await smart(c, msg, 1, stop); return { ok: true, data: r ? r.data : null }; }
  catch (e) { if (e && e.stopped) throw e; return { ok: false, refused: refusal(e) }; }
}

/* ---------------- tokens: names, decimals, prices ---------------- */
const META = {};
/* Name, decimals and logo of a token, from the best place that has them.
   The wallet's own row comes first and is looked up every time: a scan that
   started before the balances arrived used to keep a bare entry for good,
   so VIMA had no price on its staking card and JURIS showed "?" with no
   logo. A name read from a contract is kept, so the next cold open has it
   before any query. A silent node never breaks a position: the address
   stands in for the name until it answers. */
const heldRow = key => heldTokens().filter(r => tokKey(r) === key)[0];
async function meta(key, rd = q){
  const held = heldRow(key);
  if (held) {
    const m = { sym: held.sym, dec: held.dec === undefined ? 6 : held.dec, logo: held.logo };
    if (!META[key] || META[key].sym !== m.sym) permSet('m:' + key, m);
    return (META[key] = m);
  }
  if (META[key] && !META[key].guess) return META[key];
  const k = knownAsset(key);
  let m = null;
  if (key === 'native:uluna') m = { sym: 'LUNC', dec: 6 };
  else if (key === 'native:uusd') m = { sym: 'USTC', dec: 6 };
  else if (k && k.sym) m = { sym: k.sym, dec: k.dec === undefined ? (DEC[key] === undefined ? 6 : DEC[key]) : k.dec, logo: k.logo };
  else if (permGet('m:' + key)) { m = permGet('m:' + key); m = Object.assign({}, m, { sym: clean(m.sym, 16) }); }
  else if (key.slice(0, 5) === 'cw20:') {
    let d = null;
    try { d = await rd(key.slice(5), { token_info: {} }); } catch (e) { /* silent node: try later */ }
    if (d && d.symbol) { m = { sym: clean(d.symbol, 16), dec: d.decimals === undefined ? 6 : d.decimals }; permSet('m:' + key, m); }
    else m = { sym: key.slice(5, 13).toUpperCase(), dec: 6, guess: true };
  } else m = { sym: key.slice(7, 13).toUpperCase(), dec: 6, guess: true };
  return (META[key] = m);
}

function rowOf(key){
  const held = heldRow(key);
  if (held) return held;
  const m = META[key] || permGet('m:' + key) || {};
  const r = { sym: m.sym || '?', dec: m.dec === undefined ? 6 : m.dec, logo: m.logo };
  if (key.slice(0, 5) === 'cw20:') r.contract = key.slice(5); else r.denom = key.slice(7);
  return r;
}
function human(x){ const m = META[x.key] || { dec: 6 }; return amt(x.raw, m.dec); }
/* A token's dollar price for a position. The wallet's own list prices only
   what it holds, and only while the pool it read is fresh: VIMA staked in
   full has no row there, and a row priced through a route lost its price at
   the next refresh until the route was walked again - so the staking card
   showed a sum one moment and nothing the next. Positions now keep the last
   price they had (a day at most), and ask the market themselves for a token
   the list cannot price. */
const PX = {};
const PX_AGE = 24 * 3600 * 1000;
function keepUnit(key, u){
  if (!(u > 0) || !isFinite(u)) return;
  const was = PX[key] || permGet('px:' + key);
  PX[key] = { u: u, at: Date.now() };
  if (!was || Date.now() - was.at > 10 * 60 * 1000 || Math.abs(was.u - u) / u > 0.02) permSet('px:' + key, PX[key]);
}
function keptUnit(key){
  const k = PX[key] || permGet('px:' + key);
  return k && k.u > 0 && Date.now() - k.at < PX_AGE ? k.u : null;
}
function unitUsd(key){
  const row = Object.assign({}, rowOf(key), { v: 1 }), u = fiatNow(row);
  if (u !== null && u > 0) { keepUnit(key, u); OLD[key] = false; return u; }
  // the list may still show a price from the saved list: the last resort
  const k = keptUnit(key), s = k === null ? fiatOf(row) : k;
  OLD[key] = s > 0;
  return s > 0 ? s : null;
}
// a token whose dollar price is the kept one, not a fresh read (#80 review)
const OLD = {};
function dollars(x){
  const u = unitUsd(x.key);
  return u === null ? null : u * human(x);
}
// at most one question per token every few minutes; an answer redraws
const ASKED = {}, ASKING = {}, SINCE = {};
// one asked for already is waited for, not taken as answered (review of #135)
function askPrice(key){
  return ASKING[key] || (ASKING[key] = askOnce(key).finally(() => { delete ASKING[key]; }));
}
async function askOnce(key){
  if (!key || key === 'native:uluna' || key === 'native:uusd') return;
  const u = fiatNow(Object.assign({}, rowOf(key), { v: 1 }));
  if (u !== null && u > 0) { SINCE[key] = Date.now(); keepUnit(key, u); return; }
  if (ASKED[key] && Date.now() - ASKED[key] < 3 * 60 * 1000) return;
  ASKED[key] = SINCE[key] = Date.now();
  const lunc = fiatOf({ sym: 'LUNC', denom: 'uluna', v: 1 });
  if (!(lunc > 0)) { ASKED[key] = 0; return; }
  let p = null;
  try {
    if (key.slice(0, 5) === 'cw20:') p = await poolPrice(key.slice(5), true);
    if (!p) p = await mapPrice(key);
  } catch (e) { p = null; }
  if (p && p.inLunc > 0) { keepUnit(key, p.inLunc * lunc); draw(); }
}

/* ---------------- an LP token, worth what ---------------- */
// The pair is the LP token's minter. Its reserves times the share are the
// two sides; the share is staked LP over the LP token's supply.
async function lpSides(lp, lpRaw, rd = q){
  if (!lp || !lpRaw || lpRaw === '0') return null;
  let pair = permGet('minter3:' + lp) || undefined;
  if (pair === undefined) {
    const a = await ask(lp, { minter: {} }, rd.stop);
    if (!a.ok && !a.refused) throw new Silent('no answer from LP ' + lp.slice(0, 12));
    pair = (a.ok && a.data && a.data.minter) || '';
    // an LP token always has a minter: only an actual one is remembered
    if (pair) permSet('minter3:' + lp, pair);
  }
  if (!pair) { console.warn('[earn] LP has no minter', lp); return null; }
  // one read gives everything: a Garuda pool reports both reserves and the
  // LP supply itself; a Terraswap-style one reports assets and total_share
  const d = await rd(pair, { pool: {} });
  if (!d) { console.warn('[earn] pool refused', pair); return null; }
  let sides = null;
  if (d.asset1 && d.reserve1 !== undefined) sides = [{ key: P.assetKey(d.asset1), raw: String(d.reserve1) }, { key: P.assetKey(d.asset2), raw: String(d.reserve2) }];
  else if (Array.isArray(d.assets)) sides = d.assets.map(a => ({ key: P.assetKey(a.info), raw: String(a.amount) }));
  const total = Number(d.total_supply || d.total_share);
  if (!total || !sides) { console.warn('[earn] pool answer not understood', pair, d); return null; }
  const f = Number(lpRaw) / total;
  return { pair: pair, share: f, sides: sides.map(r => ({ key: r.key, raw: scaleRaw(r.raw, f) })) };
}

/* ---------------- reading one contract for this address ----------------
   Each returns null when the address has nothing there. */
/* Each reader returns null when the address has nothing there, or:
     kind, label    what it is
     holds          [{ key, raw }] the tokens in it that are yours
     rewards        [{ key, raw }] waiting to be claimed
     notes          short lines for the list card
     stats          [{ label, text } | { label, key, raw } | { label, list }]
                    the detail page's facts, formatted when drawn */
const pct = f => (f * 100 < 0.01 ? '<0.01' : (f * 100).toFixed(f * 100 < 1 ? 3 : 2)) + '%';
const READ = {
  async farm(c, addr, q){
    const st = await q(c, { stake_info: { address: addr } });
    if (!st || !Number(st.staked_amount)) return null;
    let cfg = permGet('cfg:' + c);
    if (cfg === undefined) { cfg = await q(c, { config: {} }); if (cfg) permSet('cfg:' + c, cfg); }
    // an instant-unstake farm has nothing pending to ask about
    const instant = cfg && !Number(cfg.unstake_duration);
    const [rw, un, tot] = await Promise.all([q(c, { reward_info: { address: addr } }),
      instant ? null : q(c, { pending_unstakes: { address: addr } }), q(c, { total_staked: {} })]);
    const f = P.farm(cfg, st, rw, un);
    const lp = await lpSides(f.lp, f.staked, q);
    const notes = [], stats = [];
    const ended = f.endsAt && f.endsAt * 1000 < Date.now();
    if (f.endsAt) notes.push((ended ? 'Ended ' : 'Runs until ') + day(f.endsAt));
    f.leaving.forEach(u => notes.push('Unstaking' + (u.at ? ', back ' + day(u.at) : '')));
    const total = Number(tot && tot.total_staked);
    if (total) stats.push({ label: 'Your share of the farm', text: pct(Number(f.staked) / total) });
    if (lp) stats.push({ label: 'Your share of the pool', text: pct(lp.share) });
    stats.push({ label: 'LP tokens staked', text: fmt(amt(f.staked, 6)) });
    if (f.claimed.length) stats.push({ label: 'Claimed so far', list: f.claimed });
    if (f.endsAt) stats.push({ label: ended ? 'Ended' : 'Runs until', text: day(f.endsAt) });
    stats.push({ label: 'Unstaking', text: f.unstakeDelay ? 'takes ' + dur(f.unstakeDelay) : 'instant' });
    return { kind: 'farm', label: 'Farm', holds: lp ? lp.sides : [], rewards: f.rewards, notes: notes, stats: stats,
             share: lp && lp.share, pair: lp && lp.pair, missing: !lp, keys: f.claimed.map(x => x.key),
             data: { staked: f.staked } };
  },
  async pool(c, addr, q){
    const pos = await q(c, { user_position: { address: addr } });
    if (!pos || !Number(pos.lp_tokens)) return null;
    const raw0 = await q(c, { pool: {} });
    const res = await reserves(c, q.stop);
    const p = P.pool(pos, res ? { asset1: keyToGd(res[0].key), asset2: keyToGd(res[1].key) } : {});
    p.lpToken = raw0 && raw0.liquidity_token;
    return { kind: 'pool', label: 'Liquidity', holds: p.sides.filter(s => s.key), rewards: [], notes: [], share: p.share,
             data: { lp: p.lp, lpToken: p.lpToken || '', sides: p.sides },
             stats: [{ label: 'Your share of the pool', text: pct(p.share) }, { label: 'LP tokens', text: fmt(amt(p.lp, 6)) }] };
  },
  async stake(c, addr, q){
    const st = await q(c, { stake: { staker: addr } });
    if (!st || !st.stake || !Number(st.stake.amount)) return null;
    let cfg = permGet('cfg:' + c);
    if (cfg === undefined) { cfg = await q(c, { config: {} }); if (cfg) permSet('cfg:' + c, cfg); }
    const [rw, un, all] = await Promise.all([q(c, { reward: { staker: addr } }), q(c, { unstake: { staker: addr } }),
      q(c, { staking_stat: {} })]);
    const s = P.tokenStake(cfg, st, rw, un);
    if (!s.token) return null;
    const notes = [], stats = [];
    if (s.apr !== null) notes.push('APR ' + (s.apr * 100).toFixed(s.apr * 100 % 1 ? 1 : 0) + '%');
    s.leaving.forEach(u => notes.push('Unstaking' + (u.at ? ', back ' + day(u.at) : '')));
    if (s.apr !== null) stats.push({ label: 'APR', text: (s.apr * 100).toFixed(s.apr * 100 % 1 ? 1 : 0) + '%' });
    if (all && Number(all.total_staking)) {
      stats.push({ label: 'Your share', text: pct(Number(s.staked) / Number(all.total_staking)) });
      stats.push({ label: 'Staked by everyone', key: s.token, raw: String(all.total_staking) });
    }
    if (all && all.total_staker) stats.push({ label: 'Stakers', text: String(all.total_staker) });
    const since = Number(st.stake.staked_at);
    if (since) stats.push({ label: 'Staked since', text: day(Math.floor(since / 1e9)) });
    return { kind: 'stake', label: 'Staking', holds: [{ key: s.token, raw: s.staked }],
             rewards: s.reward !== '0' ? [{ key: s.token, raw: s.reward }] : [], notes: notes, stats: stats,
             data: { staked: s.staked, token: s.token } };
  },
  async grdx(c, addr, q){
    const a = await q(c, { assets: { staker: addr } });
    if (!a) return null;                       // refused = nothing staked
    let cfg = permGet('cfg:' + c);
    if (cfg === undefined) { cfg = await q(c, { config: {} }); if (cfg) permSet('cfg:' + c, cfg); }
    const g = P.grdxStake(cfg, a);
    if (!g.token || g.staked === '0') return null;
    return { kind: 'stake', label: 'GRDX staking', holds: [{ key: g.token, raw: g.staked }], rewards: [],
             notes: ['Rewards in several tokens - shown on Garuda'], stats: [] };
  },
  async dynamic(c, addr, q){
    const u = await q(c, { user_info: { address: addr } });
    if (!u) return null;
    let cfg = permGet('cfg:' + c);
    if (cfg === undefined) { cfg = await q(c, { config: {} }); if (cfg) permSet('cfg:' + c, cfg); }
    const d = P.dynamicStake(cfg, u);
    if (!d.staked.length && !d.rewards.length && !d.unstakes.length) return null;
    const notes = [], stats = [];
    // tokens on their way out are still yours, and the ones past the unlock
    // time are waiting for you to withdraw them
    d.unstakes.forEach(x => notes.push((x.ready ? 'Ready to withdraw: ' : 'Unlocking until ' + day(x.at) + ': ') +
      '{' + x.key + '|' + x.raw + '}'));
    if (d.staked.length) stats.push({ label: 'Staked', list: d.staked });
    d.unstakes.forEach(x => stats.push({ label: x.ready ? 'Unstaked, ready to withdraw' : 'Unlocking until ' + day(x.at), key: x.key, raw: x.raw }));
    if (d.withdrawn.length) stats.push({ label: 'Rewards claimed so far', list: d.withdrawn });
    if (d.unlockSeconds) stats.push({ label: 'Unstaking takes', text: dur(d.unlockSeconds) });
    return { kind: 'stake', label: d.staked.length ? 'Staking' : 'Unstaked', holds: d.staked.concat(d.unstakes.map(x => ({ key: x.key, raw: x.raw }))),
             rewards: d.rewards, notes: notes, stats: stats, ready: d.unstakes.some(x => x.ready),
             keys: d.withdrawn.map(x => x.key), data: { staked: d.staked, unstakes: d.unstakes } };
  },
  async juris(c, addr, q){
    const u = await q(c, { user_info: { address: addr } });
    const v2 = !!u && !Array.isArray(u.tiered);
    const j = P.jurisStake(u, v2 ? await jurisPositions(c, addr, Number(u.open_positions) || 0, q) : null);
    await meta(JURIS, q);
    // v2 pays rewards in several coins: user_rewards { address } -> [{ denom, amount }]
    const rewards = v2 ? P.jurisRewards(await q(c, { user_rewards: { address: addr } })) : [];
    await Promise.all(rewards.map(r => meta(r.key, q)));
    if (!j.locks.length && j.bonded === '0' && !rewards.length) return null;
    const holds = [], notes = [], stats = [];
    let total = 0;
    j.locks.forEach(l => { total += Number(l.raw); });
    if (j.bonded !== '0') total += Number(j.bonded);
    holds.push({ key: JURIS, raw: String(total) });
    j.locks.forEach(l => notes.push(cap(l.tier) + ' lock \u00b7 ' + fmtRaw(JURIS, l.raw) + ' until ' + day(l.release)));
    j.locks.forEach(l => stats.push({ label: cap(l.tier) + ' lock #' + l.id + ', until ' + day(l.release), key: JURIS, raw: l.raw }));
    if (j.power !== '0') stats.push({ label: 'Voting power', text: fmt(Number(j.power)) });
    return { kind: 'lock', label: 'Tier staking', holds: holds, rewards: rewards, notes: notes, stats: stats,
             data: { released: j.released, v2: v2 } };
  },
  async orders(c, addr, q){
    const d = await q(c, { user_orders: { address: addr } });
    const o = P.orders(d);
    if (!o.length) return null;
    await Promise.all(o.map(x => x.get.key ? meta(x.get.key, q) : null));
    return { kind: 'order', label: o.length === 1 ? 'Open order' : o.length + ' open orders',
             holds: o.map(x => x.give), rewards: [], notes: o.map(x => 'Order #' + x.id + (x.get.key ? ' \u2192 ' + ((META[x.get.key] || {}).sym || '') : '')),
             wants: o.map(x => x.get).filter(x => x.key),
             data: { orders: o },
             stats: o.map(x => ({ label: 'Order #' + x.id + ' sells', key: x.give.key, raw: x.give.raw }))
               .concat(o.filter(x => x.get.key).map(x => ({ label: 'Order #' + x.id + ' for', text: (META[x.get.key] || {}).sym || '' }))) };
  }
};
function dur(s){
  if (s >= 86400) return Math.round(s / 86400) + (Math.round(s / 86400) === 1 ? ' day' : ' days');
  if (s >= 3600) return Math.round(s / 3600) + ' h';
  return Math.round(s / 60) + ' min';
}
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
const keyToGd = k => k.slice(0, 5) === 'cw20:' ? { cw20: k.slice(5) } : { native: k.slice(7) };
function fmtRaw(key, r){ const m = META[key] || { dec: 6 }; return fmt(amt(r, m.dec)); }

/* ---------------- finding the contracts ---------------- */
async function codeOf(c, stop){
  let code = permGet('code:' + c);
  if (code === undefined) {
    try {
      const r = await getJSON(LCD + '/cosmwasm/wasm/v1/contract/' + c, 10000, 1, stop);
      code = String(((r && r.contract_info) || {}).code_id || '');
    } catch (e) { return ''; }
    permSet('code:' + c, code);
  }
  return code;
}

/* Before signing, the code of the contract the action goes to is read again,
   from two LCDs, and must still be a code the wallet knows for this kind of
   position. The cached code (codeOf) only decides which contracts are shown;
   it is never what an action is signed on. */
async function codeNow(lcd, c){
  const r = await getJSON(lcd + '/cosmwasm/wasm/v1/contract/' + c, 12000, 1);
  return String(((r && r.contract_info) || {}).code_id || '');
}
async function confirmCode(c, kind){
  // the contracts pinned by address above are trusted on their address
  if (FIXED.some(j => j.contract === c && j.kind === kind)) return;
  const [a, b] = await Promise.all([codeNow(LCD, c), codeNow(LCD2, c).catch(() => null)]);
  if (b === null) throw new Error('could not confirm this contract on a second LCD. Nothing was signed.');
  if (a !== b) throw new Error('the two LCDs disagree on this contract. Nothing was signed.');
  if (KIND_OF_CODE[a] !== kind) throw new Error('this contract is no longer a known ' + kind + ' contract. Nothing was signed.');
  permSet('code:' + c, a);
}

// contracts this address has called, including the target inside a cw20 send
async function called(addr, stop){
  try {
    const r = await getJSON(LCD + '/cosmos/tx/v1beta1/txs?query=' + encodeURIComponent("message.sender='" + addr + "'") +
      '&pagination.limit=100&order_by=ORDER_BY_DESC', 20000, 1, stop);
    const out = {};
    for (const t of (r.tx_responses || [])) {
      for (const m of (((t.tx || {}).body || {}).messages || [])) {
        if (!m.contract) continue;
        out[m.contract] = 1;
        const s = m.msg && (m.msg.send || m.msg.send_nft);
        if (s && s.contract) out[s.contract] = 1;
      }
    }
    return Object.keys(out);
  } catch (e) { return null; }         // not told, which is not "nothing called"
}

// whole: every page came. A list cut short is used, never kept, and does not
// make a sweep complete (review of #135)
async function codeList(code, stop){
  const hit = kept('code:' + code);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return { list: hit.list, whole: true };
  const list = [];
  let key = '', whole = false;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await getJSON(LCD + '/cosmwasm/wasm/v1/code/' + code + '/contracts?pagination.limit=500' +
        (key ? '&pagination.key=' + encodeURIComponent(key) : ''), 15000, 1, stop);
      list.push(...((r && r.contracts) || []));
      key = (r && r.pagination && r.pagination.next_key) || '';
      if (!key) { whole = !!(r && Array.isArray(r.contracts)); break; }
    } catch (e) { break; }
  }
  if (whole && list.length) keep('code:' + code, { at: Date.now(), list: list });
  if (!whole && hit) hit.list.forEach(c => { if (list.indexOf(c) < 0) list.push(c); });
  return { list: list, whole: whole };
}

/* ---------------- the scan ---------------- */
let FOUND = {}, LAST = {}, BUSY = false, SEQ = 0;

// null = nothing there; FAILED = could not tell, keep what was known
const FAILED = { failed: true };
async function readJob(j, addr, stop){
  const rd = reader(stop);
  for (let i = 0; i < 3; i++) {
    try {
      const p = await READ[j.kind](j.contract, addr, rd);
      if (p) { p.contract = j.contract; p.platform = PLATFORM[j.kind] || 'Other'; p.src = j.kind; }
      return p;
    } catch (e) {
      if (e && e.stopped) return FAILED;                   // locked or another wallet: no answer, and no noise
      if (!(e instanceof Silent)) { console.warn('[earn]', j.kind, j.contract, e); return null; }
      await new Promise(r => setTimeout(r, 1200 * (i + 1)));
      if (stop && stop()) return FAILED;                   // the same, during the wait
    }
  }
  return FAILED;
}

/* The home card reads the positions by itself: it used to know only what the
   DeFi screen had left on this device, so a wallet opened here for the first
   time showed no positions, and a total without them, until that screen was
   opened. A scan for home is quiet: the card and the total keep what they had
   until the positions are read and priced, then change once. */
const HOME_AGE = 10 * 60 * 1000;        // read again on the next opening after this long
const HOME_SWEEP = 24 * 3600 * 1000;    // the long sweep is tried from home once a day at most
const HOMED = {};                       // address -> when home last read it in full and showed it
// one test of "read recently", for reading and for trying again alike: a date
// that is only there, and long past, once stopped the retries (review of #135)
const fresh = addr => !!HOMED[addr] && Date.now() - HOMED[addr] < HOME_AGE;
// The wallet is open, and which opening this is. A lock or another wallet ends
// it: whatever waits (a retry, a price, a queued scan) looks again after its
// wait and stops, so nothing is read or kept behind the PIN (review of #135)
let OPENED = false, OPENING = 0;
let BUSY_FOR = '', BUSY_SEQ = 0;         // whose scan is running, and its number
let QUIET = false;                      // a home scan is under way: draw() leaves the card alone
let AGAIN = null;                       // asked for while another scan ran
let KNOWN = '';                         // the address read to the end here: only then may "none" replace the kept line
const HOME_RETRY = [60 * 1000, 3 * 60 * 1000, 5 * 60 * 1000];   // a home scan the nodes did not answer in full
const nap = ms => new Promise(res => setTimeout(res, ms));
const earnOn = () => { const e = document.getElementById('st-earn'); return !!e && e.classList.contains('on'); };
async function scanHome(){
  const addr = me(), opening = OPENING;
  const live = () => OPENED && opening === OPENING && me() === addr;
  // a position is worth something only once LUNC has a price, and the
  // balances go first: they are what the screen opens for. A price that is
  // late is waited for, ten minutes at most; it costs no request here
  const priced = () => fiatOf({ sym: 'LUNC', denom: 'uluna', v: 1 }) > 0;
  for (let i = 0; i < 140 && live() && !priced(); i++) await nap(i < 30 ? 1000 : 5000);
  for (let n = 0; addr && live() && !fresh(addr) && priced(); n++) {
    if (!earnOn()) await scan(false, true);
    if (n >= HOME_RETRY.length || !live() || fresh(addr)) return;
    await nap(HOME_RETRY[n]);
  }
}

async function scan(full, home){
  const addr = me();
  if (!addr || (home && !OPENED)) return;
  // one at a time; what is asked for meanwhile runs right after, so neither
  // opening the DeFi screen nor another wallet is lost to a home scan
  if (BUSY) {
    if (!home || addr !== BUSY_FOR || BUSY_SEQ !== SEQ) AGAIN = { full: !!full || !!(AGAIN && AGAIN.full), home: !!home && !(AGAIN && !AGAIN.home) };
    return;
  }
  BUSY = true;
  BUSY_FOR = addr;
  QUIET = !!home;
  const seq = BUSY_SEQ = ++SEQ;
  const gone = () => seq !== SEQ;       // locked, or another wallet: nothing more is drawn or kept
  const was = kept('found:' + addr) || { at: 0, list: [], swept: 0 };
  const n0 = Object.keys(kept('pos:' + addr) || {}).length;
  status(n0 ? 'Updating ' + n0 + (n0 === 1 ? ' position' : ' positions') + '\u2026' : 'Reading your positions\u2026');
  const jobs = {}, add = (kind, c) => { if (READ[kind] && !jobs[c]) jobs[c] = { kind: kind, contract: c }; };
  FIXED.forEach(j => add(j.kind, j.contract));
  (was.list || []).forEach(j => add(j.kind, j.contract));

  // What is known so far, written before it is drawn: a lock or a closed app in
  // the middle of a scan loses nothing that was already shown (#135 review 3)
  const save = () => {
    keep('pos:' + addr, FOUND);
    keep('found:' + addr, { at: Date.now(), swept: was.swept || 0, tried: was.tried || 0, left: was.left || [],
      list: Object.values(FOUND).map(p => ({ kind: kindOfPos(p), contract: p.contract })) });
  };
  try {
    // the fast part: fixed contracts and what was found before
    // what was there last time is on screen at once, and stays if a read fails
    LAST = kept('pos:' + addr) || {};
    FOUND = Object.assign({}, LAST);
    for (const c in FOUND) FOUND[c].stale = true;
    // the kept positions need their tokens' names before they can be drawn
    await Promise.all([].concat.apply([], Object.values(FOUND).map(p =>
      p.holds.concat(p.rewards, p.wants || []).map(x => x.key).concat(p.keys || []))).map(k => meta(k, reader(gone))));
    if (gone()) return;
    draw();
    let missed = (await readAll(Object.values(jobs), addr, seq)).length;
    const mute = missed > 0;              // the nodes do not answer: no time for the long sweep
    if (gone()) return;
    draw();

    // then the history
    status('Checking your history\u2026');
    const past = await called(addr, gone);
    if (gone()) return;
    if (!past) missed++;
    const cands = Array.from(new Set((past || []).concat(await txCandidates(addr, gone).catch(() => []))));
    if (gone()) return;
    const codes = await mapLimit(cands, 4, c => (gone() ? '' : codeOf(c, gone)));
    if (gone()) return;
    if (cands.some((c, i) => !codes[i] && permGet('code:' + c) === undefined)) missed++;
    const fresh = [];
    cands.forEach((c, i) => { const k = KIND_OF_CODE[codes[i]]; if (k && !jobs[c]) { add(k, c); fresh.push(jobs[c]); } });
    if (gone()) return;
    missed += (await readAll(fresh, addr, seq)).length;
    if (gone()) return;
    // read to the end: what is there now is the answer, none included. With
    // a read missing, the positions known stay and home asks again soon
    // (review of #135)
    // a kept position leaves only when its own contract says so
    if (!missed || (Object.keys(LAST).length && !Object.keys(FOUND).length)) KNOWN = addr;
    if (QUIET) {
      // the card changes once, with the prices in
      const keys = Array.from(new Set([].concat.apply([], Object.values(FOUND).map(p => p.holds.concat(p.rewards).map(x => x.key)))));
      await Promise.race([Promise.all(keys.map(k => askPrice(k).catch(() => {}))), nap(12000)]);
      if (gone()) return;
      QUIET = false;
    }
    save();
    draw();
    // only now, with the prices waited for and the total shown: a lock during
    // that wait used to leave a low total for ten minutes (review of #135)
    if (!missed && home) HOMED[addr] = Date.now();

    // then every farm and staking contract there is, now and then
    status('');
    let sweep = sweepDue(was, full);
    // what the last sweep got no answer from is asked again, that alone
    const left = (was.left || []).filter(j => j && READ[j.kind] && !jobs[j.contract]);
    let more = sweep || left.length > 0, daily = false;
    if (more && home && !earnOn()) {
      // a history that keeps failing does not hold the sweep back: the sweep
      // is what finds a position then (Pablo, #135)
      if (mute || (was.tried && Date.now() - was.tried < HOME_SWEEP)) more = false;
      else daily = true;
    }
    if (more) {
      const all = [];
      let whole = true;
      if (sweep) {
        for (const code of SWEEP_CODES) {
          const l = await codeList(code, gone);
          if (gone()) return;
          if (!l.whole) whole = false;
          for (const c of l.list) if (!jobs[c]) { add(KIND_OF_CODE[code], c); all.push(jobs[c]); }
        }
      }
      // with a list missing, these are asked by name all the same
      left.forEach(j => { if (!jobs[j.contract]) { add(j.kind, j.contract); all.push(jobs[j.contract]); } });
      if (gone()) return;
      // swept = every farm and staking contract was listed; the few that gave
      // no answer are kept by name. Not all listed, by Scan again too: the
      // sweep is open again, and home finishes it (review of #135)
      if (sweep) was.swept = whole ? Date.now() : 0;
      // Written before the reading starts, and again as it goes: cut short, the
      // next opening goes on from there, and the daily limit counts only a
      // sweep that came to its end (#135 review 3)
      const todo = new Map(all.map(j => [j.contract, { kind: j.kind, contract: j.contract }]));
      const mark = () => { was.left = [...todo.values()]; save(); };
      mark();
      let n = 0;
      await readAll(all, addr, seq, true, (j, found) => { todo.delete(j.contract); if (found || ++n % 10 === 0) mark(); });
      if (gone()) return;
      was.left = [...todo.values()];
      if (daily) was.tried = Date.now();
    }
    // a position read nowhere this time (a contract that moved on) goes
    for (const c in FOUND) if (FOUND[c].stale && !jobs[c]) delete FOUND[c];
    save();
    draw();
    status('');
  } catch (e) {
    if (!home) throw e;
    console.warn('[earn] home', e);     // nobody asked for it: the card keeps what it had
  } finally {
    BUSY = false;
    QUIET = false;
    const next = AGAIN;
    AGAIN = null;
    if (next && OPENED) scan(next.full, next.home);
  }
}

// which READ produced a position, so the next open reads it first
function kindOfPos(p){
  if (p.kind === 'farm') return 'farm';
  if (p.kind === 'pool') return 'pool';
  if (p.kind === 'lock') return 'juris';
  if (p.kind === 'order') return 'orders';
  if (p.platform === 'Terraport') return 'dynamic';
  if (p.label === 'GRDX staking') return 'grdx';
  return 'stake';
}

// answers with the jobs that got no answer; `told` hears of each one that did,
// before it is drawn
async function readAll(list, addr, seq, counted, told){
  const missed = [], stop = () => seq !== SEQ, rd = reader(stop);
  let n = 0;
  // spread over two nodes (ask): six wide in front, three behind
  await mapLimit(list, counted ? 3 : 6, async function (j) {
    if (seq !== SEQ) return;                        // another wallet by now: nothing more is asked
    const p = await readJob(j, addr, stop);
    n++;
    if (counted && n % 10 === 0) status('Looking for other positions in the background \u00b7 ' + n + ' of ' + list.length);
    if (seq !== SEQ) return;
    if (p === FAILED) { missed.push(j); return; }         // keep the last known one
    if (!p) { const had = !!FOUND[j.contract]; delete FOUND[j.contract]; if (told) told(j, had); if (had) draw(); return; }
    {
      const keys = p.holds.concat(p.rewards, p.wants || []).map(x => x.key).concat(p.keys || []);
      await Promise.all(keys.map(k => meta(k, rd)));
      if (seq !== SEQ) return;                      // names can take a while: still the same wallet?
      FOUND[p.contract] = p;
      if (told) told(j, true);
      // asked before drawing: from here on a kept price is one from before
      keys.forEach(k => { askPrice(k).catch(() => {}); });
      draw();
    }
  });
  return missed;
}

/* ---------------- drawing ---------------- */
const ICON = {
  farm: '<path d="M12 21V11"/><path d="M12 11c0-4 3-6 7-6 0 4-3 6-7 6Z"/><path d="M12 14c0-3-2.5-5-6-5 0 3 2.5 5 6 5Z"/>',
  pool: '<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/>',
  stake: '<path d="m12 3 8.5 4.7-8.5 4.7-8.5-4.7Z"/><path d="m3.5 12 8.5 4.7 8.5-4.7"/><path d="m3.5 16.4 8.5 4.7 8.5-4.7"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  order: '<path d="M4 7h16"/><path d="M4 12h10"/><path d="M4 17h6"/>'
};

const isPair = p => (p.kind === 'farm' || p.kind === 'pool') && p.holds.length === 2;
/* Is this price from now? The list has it, or it came after the market was last
   asked. A kept one from before that question is up to a day old, and in a pair
   it must not multiply the amounts of today: twelve hours on, $10 of liquidity
   was shown as $25 (#135 review 6). */
function current(key){
  if (unitUsd(key) === null) return false;
  if (!OLD[key]) return true;
  const k = PX[key] || permGet('px:' + key);
  return !!k && SINCE[key] > 0 && k.at >= SINCE[key];
}

// `was` (the home card only): the unit prices this very position had on the card
// before, by token, for a token whose new price has not come yet
function worth(p, was){
  const pair = isPair(p);
  let sum = 0, priced = 0, old = false, lent = 0, lentN = 0;
  for (const x of p.holds) {
    const d = dollars(x);
    if (d !== null && pair && !current(x.key)) { lent += d; lentN++; }
    else if (d !== null) { sum += d; priced++; if (OLD[x.key]) old = true; }
    else if (was && was[x.key] && Date.now() - was[x.key].at < LENT_AGE) { lent += was[x.key].u * human(x); lentN++; }
  }
  // A constant-product pool holds equal value on each side, so a pair with one
  // side unpriced is worth twice the other: what the exchange itself shows
  // (IDEV/LTK on Garuda), marked as an estimate rather than "at least".
  if (pair && priced === 1 && sum > 0) {
    return { usd: sum * 2, complete: false, est: true, old: old };
  }
  // only then the price from before: in a pair, the side priced now says more
  // than an old price over amounts the pool has moved since (#135 review 5).
  // One old price and nothing for the other side: still a pair, twice that
  // side, or its worth halves when a quote goes missing (#135 review 6)
  if (pair && !priced && lentN === 1) return { usd: lent * 2, complete: false, est: true, old: true };
  if (lentN) return { usd: sum + lent, complete: false, est: true, old: true };
  return { usd: sum, complete: priced === p.holds.length && p.holds.length > 0, old: old };
}
/* What the home card keeps beside its total. A price can be later than the scan
   waits for it, and the position then counted for nothing until the next full
   read (#135 review 4). So the card remembers the unit price of each token in
   each position and goes on with it, a week at most, over the amounts of
   today: a position that left takes its price with it, another contract never
   inherits it. `low`: a price was missing, so the next opening reads again. */
const LENT_AGE = 7 * 24 * 3600 * 1000;
function homePrices(list, was){
  const px = {};
  let low = false;
  list.forEach(p => {
    const w = worth(p), mine = {};
    p.holds.forEach(x => {
      const u = unitUsd(x.key), k = PX[x.key] || permGet('px:' + x.key), b = (was[p.contract] || {})[x.key];
      if (u !== null) {
        if (k || !OLD[x.key]) mine[x.key] = { u: u, at: (k && k.at) || Date.now() };
        // a price from before today's question stands in: in a pair the next
        // opening reads again, elsewhere when the answer was still on its way
        if (!current(x.key) && (isPair(p) || ASKING[x.key])) low = true;
      } else {
        // late: it had a price here before, so one is expected, also when the
        // other side of the pair stands in for it (#135 review 5)
        if (!w.est || b) low = true;
        if (b && Date.now() - b.at < LENT_AGE) mine[x.key] = b;
      }
    });
    if (Object.keys(mine).length) px[p.contract] = mine;
  });
  return { px: px, low: low };
}
function rewardWorth(p){
  let sum = 0;
  for (const x of p.rewards) { const d = dollars(x); if (d !== null) sum += d; }
  return sum;
}

function draw(){
  const list = Object.values(FOUND);
  const box = $('#earn-list');
  if (!box) return;
  const total = list.reduce((a, p) => a + worth(p).usd, 0);
  const rewards = list.reduce((a, p) => a + rewardWorth(p), 0);
  const est = list.some(p => worth(p).est);
  $('#earn-total').textContent = (est ? '\u2248 ' : '') + usd(total);
  $('#earn-count').textContent = list.length ? list.length + (list.length === 1 ? ' position' : ' positions') +
    (rewards >= 0.01 ? ' \u00b7 ' + usd(rewards) + ' in rewards waiting' : '') : '';
  // the home card shows the tokens your biggest positions are in
  const tops = [];
  list.slice().sort((a, b) => worth(b).usd - worth(a).usd).forEach(function (p) {
    const k = p.holds[0] && p.holds[0].key;
    if (k && tops.indexOf(k) < 0) tops.push(k);
  });
  // nothing in hand is not "no positions": after a reopening the kept line
  // stands until this address has been read (review of #135)
  if (!QUIET && (list.length || KNOWN === me())) {
    const was = (kept('home:' + me()) || {}).px || {};
    const home = list.map(p => worth(p, was[p.contract]));
    homeLine(list.length, home.reduce((a, w) => a + w.usd, 0), rewards, tops.slice(0, 3).map(function (k) {
      const r = rowOf(k);
      return { sym: r.sym, contract: r.contract, denom: r.denom, logo: r.logo };
    }), home.some(w => w.est), homePrices(list, was));
  }

  if (!list.length) {
    DRAWN = '';
    drawClaimAll();
    box.innerHTML = BUSY ? skel() : '<div class="tk-none">No staking, farm or pool positions found on Garuda, Terraport or Juris for this address.</div>';
    return;
  }
  const by = {};
  list.forEach(p => { (by[p.platform] = by[p.platform] || []).push(p); });
  const html = Object.keys(by).sort().map(function (plat) {
    const ps = by[plat].sort((a, b) => worth(b).usd - worth(a).usd);
    const sub = ps.reduce((a, p) => a + worth(p).usd, 0);
    return '<div class="head"><h2>' + esc(plat) + '</h2><span class="ea-sum">' + (sub > 0 ? usd(sub) : '') + '</span></div>' +
      '<div class="tk-card ea-card">' + ps.map(card).join('') + '</div>';
  }).join('');
  drawClaimAll();
  // Redrawn every few seconds as prices and positions arrive. Nothing changed:
  // nothing touched. Something did: the logos already on screen are moved
  // into the new cards as they are, because a fresh one starts as a letter
  // and only then loads its picture - the blinking around the logos.
  if (html === DRAWN) return;
  DRAWN = html;
  const had = {};
  box.querySelectorAll('.ea-logos[data-k]').forEach(n => { (had[n.dataset.k] = had[n.dataset.k] || []).push(n); });
  box.innerHTML = html;
  box.querySelectorAll('.ea-logos[data-k]').forEach(n => {
    const o = had[n.dataset.k] && had[n.dataset.k].shift();
    if (o) n.replaceWith(o); else paintIcons(n);
  });
}
let DRAWN = '';

// one or two token logos, the second tucked under the first like a pair badge
function logos(p, big){
  let keys = p.holds.map(x => x.key);
  if (p.kind === 'order') keys = [p.holds[0] && p.holds[0].key, p.wants && p.wants[0] && p.wants[0].key];
  keys = keys.filter(Boolean).filter((k, i, a) => a.indexOf(k) === i).slice(0, 2);
  const id = keys.map(k => { const r = rowOf(k); return k + '~' + r.sym + '~' + (r.logo || ''); }).join(',') + (big ? '~big' : '');
  return '<span class="ea-logos' + (keys.length > 1 ? ' two' : '') + (big ? ' big' : '') + '" data-k="' + esc(id) + '">' +
    keys.map(k => iconHTML(rowOf(k))).join('') + '</span>';
}

function titleOf(p){
  const syms = p.holds.map(x => (META[x.key] || {}).sym).filter(Boolean)
    .filter((k, i, a) => a.indexOf(k) === i);
  if ((p.kind === 'farm' || p.kind === 'pool') && syms.length === 2) return syms.join(' / ');
  if (p.kind === 'order' && p.wants && p.wants[0]) return syms[0] + ' \u2192 ' + ((META[p.wants[0].key] || {}).sym || '');
  return syms[0] || p.label;
}

// "{cw20:terra1...|123}" inside a note is an amount, drawn with its ticker
function noteHTML(n){
  return esc(n).replace(/\{([a-z0-9:\/]+)\|(\d+)\}/gi, function (m, key, r) {
    return '<b>' + fmt(human({ key: key, raw: r })) + ' ' + esc((META[key] || {}).sym || '') + '</b>';
  });
}

function card(p){
  const w = worth(p);
  const holds = p.holds.map(x =>
    '<span class="ea-amt"><b>' + fmt(human(x)) + '</b> ' + esc((META[x.key] || {}).sym) + '</span>').join('<i class="ea-plus">+</i>');
  const rew = p.rewards.length ? '<div class="ea-rew">Rewards ' + p.rewards.map(x =>
    '<b>' + fmt(human(x)) + ' ' + esc((META[x.key] || {}).sym) + '</b>').join(' + ') + '</div>' : '';
  const tag = (p.ready ? '<span class="ea-tag">ready to withdraw</span>' : '') +
    (p.stale ? '<span class="ea-stale">updating\u2026</span>' : '');
  return '<div class="ea-pos" data-pos="' + esc(p.contract) + '">' +
    '<div class="ea-top">' + logos(p) +
      '<div class="ea-mid"><b>' + esc(titleOf(p)) + '</b><span>' + esc(p.label) +
        (p.share ? ' \u00b7 ' + pct(p.share) + ' of pool' : '') + tag + '</span></div>' +
      '<div class="ea-usd">' + (w.usd > 0 ? (w.complete ? '' : w.est ? '\u2248 ' : '\u2265 ') + usd(w.usd) +
        (w.old ? '<i class="ea-old" title="The market could not be read just now: this uses the last price seen, up to a day old">earlier price</i>' : '') : '') + '</div>' +
      '<svg class="ea-chev" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></div>' +
    (p.missing ? '<div class="ea-note">Could not value the LP right now</div>' : '<div class="ea-holds">' + holds + '</div>') +
    rew +
    (p.notes.length ? '<div class="ea-note">' + p.notes.map(noteHTML).join('<br>') + '</div>' : '') +
    '</div>';
}

/* ---------------- one position, on its own page ---------------- */
/* ---------------- what a position lets you do ----------------
   Every message below was checked against the live contract with a dry run
   (args-probe.mjs, 29 Oct 2026): the field names, their types, and that the
   contract accepts them. An action whose fields could not be confirmed is
   not offered; the position page says to manage it on the platform.

   An action: { id, label, note?, pick?: { max, fmt(frac) }, steps(frac) }
   pick asks how much (a share of the position, 25/50/75/100%); steps builds
   the messages for that share. */
const assetObj = k => ({ asset_type: k.slice(0, 5) === 'cw20:' ? 'cw20' : 'native', address: k.slice(k.indexOf(':') + 1) });
const part = (r, f) => scaleRaw(r, f);

function actionsOf(p){
  const c = p.contract, d = p.data || {}, out = [];
  if (p.src === 'farm') {
    if (p.rewards.length) out.push({ id: 'claim', label: 'Claim rewards', steps: () => [{ contract: c, msg: { claim_rewards: {} } }] });
    out.push({ id: 'unstake', label: 'Unstake', pick: true,
      describe: f => 'LP worth ' + p.holds.map(x => fmt(human({ key: x.key, raw: part(x.raw, f) })) + ' ' + ((META[x.key] || {}).sym || '')).join(' + ') +
        ' comes back to the wallet; Withdraw liquidity then turns it into the two tokens',
      steps: f => [{ contract: c, msg: { unstake: { amount: part(d.staked, f) } } }] });
  }
  if (p.src === 'stake' && p.rewards.length) {
    out.push({ id: 'claim', label: 'Claim rewards', steps: () => [{ contract: c, msg: { withdraw: {} } }] });
  }
  if (p.src === 'dynamic') {
    if ((d.unstakes || []).some(u => u.ready)) {
      const r = d.unstakes.filter(u => u.ready);
      out.push({ id: 'withdraw', label: 'Withdraw ' + r.map(u => fmt(human(u)) + ' ' + ((META[u.key] || {}).sym || '')).join(' + '),
        steps: () => [{ contract: c, msg: { withdraw_unlocked: {} } }] });
    }
    if (p.rewards.length) out.push({ id: 'claim', label: 'Claim rewards', steps: () => [{ contract: c, msg: { claim_rewards: {} } }] });
    (d.staked || []).forEach(function (x) {
      out.push({ id: 'unstake', label: 'Unstake', pick: true,
        note: 'Unstaked tokens unlock after the waiting period, then a Withdraw button appears here.',
        describe: f => fmt(human({ key: x.key, raw: part(x.raw, f) })) + ' ' + ((META[x.key] || {}).sym || ''),
        steps: f => [{ contract: c, msg: { unstake: { asset: assetObj(x.key), amount: part(x.raw, f) } } }] });
    });
  }
  // v1 only, and only once a read has confirmed v1 (v2: false): v2 has no
  // withdraw_rewards and its claim message is not verified yet, and a
  // position saved by an earlier version carries no v2 field at all, so it
  // shows no Claim until it is read again (#94 review)
  if (p.src === 'juris' && d.v2 === false) {
    out.push({ id: 'claim', label: 'Claim rewards', steps: () => [{ contract: c, msg: { withdraw_rewards: {} } }] });
    if (Number(d.released) > 0) out.push({ id: 'released', label: 'Withdraw released',
      steps: () => [{ contract: c, msg: { withdraw_released: {} } }] });
  }
  if (p.src === 'orders') {
    (d.orders || []).forEach(o => out.push({ id: 'cancel' + o.id, label: 'Cancel order #' + o.id,
      steps: () => [{ contract: c, msg: { cancel_order: { order_id: Number(o.id) } } }] }));
  }
  if (p.src === 'pool' && d.lpToken) {
    out.push({ id: 'withdraw', label: 'Withdraw liquidity', pick: true,
      // what comes back, and the allowance it takes: the LP token and how much
      // of it the pool may pull, shown before anything is signed
      describe: f => d.sides.map(x => fmt(human({ key: x.key, raw: part(x.raw, f) })) + ' ' + ((META[x.key] || {}).sym || '')).join(' + ') +
        '. To do it, the pool ' + String(c).slice(0, 12) + '\u2026' + String(c).slice(-6) + ' is allowed to take ' +
        fmt(amt(part(d.lp, f), 6)) + ' LP tokens (' + String(d.lpToken).slice(0, 12) + '\u2026' + String(d.lpToken).slice(-6) + ') from this wallet.',
      // the pool takes the LP through an allowance, then pays both sides; 2%
      // under the current split is the least it may pay back
      steps: f => [
        { contract: d.lpToken, msg: { increase_allowance: { spender: c, amount: part(d.lp, f) } } },
        { contract: c, msg: { withdraw_liquidity: { lp_amount: part(d.lp, f),
          min_asset1: scaleRaw(part(d.sides[0].raw, f), 0.98),
          min_asset2: scaleRaw(part(d.sides[1].raw, f), 0.98) } } }] });
  }
  return out;
}

/* One action at a time: choose (if it takes an amount), check what it would
   cost (a dry run - the contract's own answer, fee included), press again to
   send. Then the page waits for the block and says how it went. */
let ACT = null;           // { a, frac, plan, armed }

function drawActions(p){
  const list = actionsOf(p);
  const box = $('#ep-actions');
  if (!list.length) {
    box.innerHTML = '<p class="tk-note">Nothing to do from the wallet for this position right now; manage it on ' + esc(p.platform) + '.</p>';
    return;
  }
  box.innerHTML = '<div class="ep-btns">' + list.map(a =>
    '<button class="ep-act' + (ACT && ACT.a.id === a.id ? ' on' : '') + '" type="button" data-act="' + a.id + '">' + esc(a.label) + '</button>').join('') +
    '</div><div class="ep-panel" id="ep-panel"></div>';
  if (ACT) drawPanel();
}

function drawPanel(){
  const box = $('#ep-panel');
  if (!box || !ACT) return;
  const a = ACT.a;
  let html = '';
  if (a.pick) {
    html += '<div class="ep-picks">' + [0.25, 0.5, 0.75, 1].map(f =>
      '<button type="button" class="ep-pick' + (ACT.frac === f ? ' on' : '') + '" data-frac="' + f + '">' + (f === 1 ? 'All' : f * 100 + '%') + '</button>').join('') + '</div>';
    if (ACT.frac) html += '<div class="ep-what">' + esc(a.describe(ACT.frac)) + '</div>';
  }
  if (a.note) html += '<p class="tk-note">' + esc(a.note) + '</p>';
  if (ACT.err) html += '<div class="sbad">' + esc(ACT.err) + '</div>';
  if (ACT.plan) html += '<div class="tk-line"><span>Network fee</span><b>' + fmt(amt(ACT.plan.gasFee, 6)) + ' LUNC</b></div>';
  const ready = !a.pick || ACT.frac;
  if (ACT.sending) html += '<button class="btn" type="button" disabled>' + esc(ACT.sending) + '</button>';
  else if (ACT.plan) html += '<button class="btn solid' + (ACT.armed ? ' danger' : '') + '" type="button" id="ep-go">' +
    (ACT.armed ? 'Press again to confirm' : 'Confirm ' + esc(a.label.toLowerCase())) + '</button>';
  else html += '<button class="btn solid" type="button" id="ep-check"' + (ready ? '' : ' disabled') + '>' +
    (ACT.checking ? 'Checking\u2026' : 'Check what this would cost') + '</button>';
  box.innerHTML = html;
}

// the tokens a position holds, pays out or waits for
const keysOf = p => p ? p.holds.concat(p.rewards || [], p.wants || []).map(x => x && x.key).filter(Boolean) : [];

async function check(){
  if (!S.MNEMONIC) { ACT.err = 'Unlock the wallet first.'; drawPanel(); return; }
  ACT.checking = true; ACT.err = ''; drawPanel();
  try {
    // every message carries a funds list, empty when no coins ride along
    ACT.steps = ACT.a.steps(ACT.frac || 1).map(st => Object.assign({ funds: [] }, st));
    ACT.plan = await dryRunSwap(me(), ACT.steps, S.MNEMONIC);
  } catch (e) {
    ACT.err = String(e.message || e);
  }
  ACT.checking = false;
  drawPanel();
}

async function confirm(){
  const opening = OPENING, left = () => opening !== OPENING;     // locked or another wallet since
  if (!ACT.armed) {
    ACT.armed = true; drawPanel();
    const mine = ACT;
    setTimeout(() => { if (ACT === mine && ACT.armed && !ACT.sending) { ACT.armed = false; drawPanel(); } }, 8000);
    return;
  }
  const a = ACT.a, p = FOUND[OPEN_POS], title = titleOf(p) + ' \u00b7 ' + a.label;
  ACT.sending = 'Signing and sending\u2026'; drawPanel();
  let sent;
  const signer = me();   // the wallet that signs, before anything is awaited
  try { await confirmCode(p.contract, p.src); }
  catch (e) { ACT.sending = ''; ACT.armed = false; ACT.plan = null; ACT.err = String(e.message || e); buzz('error'); drawPanel(); return; }
  try { sent = await sendSwap(signer, ACT.steps, S.MNEMONIC, undefined, '', ACT.plan && ACT.plan.gasFee); }
  catch (e) { ACT.sending = ''; ACT.armed = false; ACT.plan = null; ACT.err = String(e.message || e); buzz('error'); drawPanel(); return; }
  buzz('success');
  ACT.sending = 'Waiting for the block\u2026'; drawPanel();
  let res = null, err = null;
  try { res = await sent.wait(); } catch (e) { err = e; }
  if (err || !res) {
    notify({ key: 'earn:' + sent.hash, wallet: signer, kind: err ? 'warn' : 'info', label: p.platform, title: err ? 'Not done: ' + a.label : 'Still on its way',
      text: err ? String(err.message || err).replace(/^failed on chain \(code \d+\):\s*/, '').slice(0, 160)
                : 'Accepted by the network, not in a block yet.' });
  } else {
    notify({ key: 'earn:' + sent.hash, wallet: signer, kind: 'success', label: p.platform, title: title,
      text: 'Done in block ' + res.height + '. Balances and the position are being read again.' });
  }
  ACT = null;
  document.dispatchEvent(new CustomEvent('frontier:tx', { detail: { hash: sent.hash, addr: signer } }));
  if (left()) return;                    // nothing more is read about a locked address (#135 review 4)
  // every token the position holds or pays out: their balances first
  refreshBalances(true, keysOf(p));
  // the position has changed; read it again and redraw this page from it
  const kind = p.src;
  const again = await readJob({ kind: kind, contract: p.contract }, me(), left);
  if (left()) return;
  if (again === FAILED) { /* no answer: what was there stays, the next scan reads it */ }
  else if (again) { await Promise.all(again.holds.concat(again.rewards).map(x => meta(x.key))); FOUND[p.contract] = again; }
  else delete FOUND[p.contract];
  // LP unstaked from a farm lands in the wallet: its pool is now a position too
  if (kind === 'farm' && p.pair) {
    const pool = await readJob({ kind: 'pool', contract: p.pair }, me(), left);
    if (left()) return;
    if (pool && pool !== FAILED) { await Promise.all(pool.holds.map(x => meta(x.key))); FOUND[p.pair] = pool; }
  }
  draw();
  if (FOUND[p.contract] && OPEN_POS === p.contract) detail(p.contract);
  else if (OPEN_POS === p.contract) go('earn');
}

/* ---------------- every reward at once ----------------
   One transaction with a claim for each position that has something waiting:
   the same claim messages each position page sends, checked the same way (a
   dry run, the fee shown, a second press to sign). A claim the contract
   would refuse is left out and named, so one stuck position does not hold
   up the rest. */
let ALL = null;           // { sig, items, steps, plan, skipped, armed, err, checking, sending }
const hasReward = p => p.rewards.some(x => { try { return BigInt(x.raw || '0') > 0n; } catch (e) { return Number(x.raw) > 0; } });
function claimables(){
  return Object.values(FOUND).map(function (p) {
    if (!hasReward(p)) return null;
    const a = actionsOf(p).filter(a => a.id === 'claim')[0];
    return a ? { p: p, a: a } : null;
  }).filter(Boolean).sort((x, y) => rewardWorth(y.p) - rewardWorth(x.p));
}
// what all of it adds up to, token by token
function rewardSum(items){
  const by = {};
  items.forEach(it => it.p.rewards.forEach(function (x) {
    let r = 0n;
    try { r = BigInt(x.raw || '0'); } catch (e) {}
    by[x.key] = (by[x.key] || 0n) + r;
  }));
  return Object.keys(by).filter(k => by[k] > 0n).map(k => ({ key: k, raw: by[k].toString() }));
}
function drawClaimAll(){
  const box = $('#earn-claim');
  if (!box) return;
  const items = claimables();
  const sig = items.map(it => it.p.contract).join(',');
  // the positions moved under a checked plan: it is checked again
  if (ALL && ALL.sig !== sig && !ALL.sending) ALL = null;
  if (items.length < 2 && !(ALL && ALL.sending)) { box.hidden = true; box.innerHTML = ''; box.dataset.drawn = ''; return; }
  const worthAll = items.reduce((a, it) => a + rewardWorth(it.p), 0);
  const sums = rewardSum(items);
  let h = '<div class="ea-ca-row"><div class="ea-ca-t"><b>Rewards waiting' + (worthAll >= 0.01 ? ' · ' + usd(worthAll) : '') + '</b>' +
    '<span>' + items.length + ' positions · ' + sums.map(x => fmt(human(x)) + ' ' + esc((META[x.key] || {}).sym || '')).join(' + ') + '</span></div>' +
    '<button class="ea-ca-btn' + (ALL ? ' on' : '') + '" type="button" data-ca="open"' + (ALL && (ALL.sending || ALL.checking) ? ' disabled' : '') + '>Claim all</button></div>';
  if (ALL) {
    h += '<div class="ea-ca-panel">';
    h += '<div class="ea-ca-list">' + items.map(it => '<div class="tk-line"><span>' + esc(it.p.platform) + ' · ' + esc(titleOf(it.p)) + '</span><b>' +
      it.p.rewards.filter(x => x.raw && x.raw !== '0').map(x => fmt(human(x)) + ' ' + esc((META[x.key] || {}).sym || '')).join(' + ') +
      ((ALL.skipped || []).indexOf(it.p.contract) >= 0 ? ' <i class="ea-ca-skip">left out</i>' : '') + '</b></div>').join('') + '</div>';
    if (ALL.skipped && ALL.skipped.length) h += '<p class="tk-note">The contract refused the claim for the position marked "left out" right now; claim it from its own page.</p>';
    if (ALL.err) h += '<div class="sbad">' + esc(ALL.err) + '</div>';
    if (ALL.plan) h += '<div class="tk-line"><span>Network fee, one transaction</span><b>' + fmt(amt(ALL.plan.gasFee, 6)) + ' LUNC</b></div>';
    if (ALL.sending) h += '<button class="btn" type="button" disabled>' + esc(ALL.sending) + '</button>';
    else if (ALL.plan) h += '<button class="btn solid' + (ALL.armed ? ' danger' : '') + '" type="button" data-ca="go">' +
      (ALL.armed ? 'Press again to confirm' : 'Claim from ' + (ALL.use || []).length + ' positions') + '</button>';
    else h += '<button class="btn solid" type="button" data-ca="check"' + (ALL.checking ? ' disabled' : '') + '>' +
      (ALL.checking ? 'Checking…' : 'Check what this would cost') + '</button>';
    h += '</div>';
  }
  box.hidden = false;
  if (box.dataset.drawn !== h) { box.dataset.drawn = h; box.innerHTML = h; }
}
const withFunds = st => Object.assign({ funds: [] }, st);
async function checkAll(){
  const A = ALL;
  if (!A) return;
  if (!S.MNEMONIC) { A.err = 'Unlock the wallet first.'; drawClaimAll(); return; }
  const items = claimables();
  A.checking = true; A.err = ''; A.skipped = []; drawClaimAll();
  try {
    let use = items;
    let steps = use.map(it => it.a.steps().map(withFunds)).flat();
    let plan = null;
    try { plan = await dryRunSwap(me(), steps, S.MNEMONIC); }
    catch (e) {
      // which one: each asked alone, the ones that pass go together
      const ok = [];
      for (const it of items) {
        try { await dryRunSwap(me(), it.a.steps().map(withFunds), S.MNEMONIC); ok.push(it); }
        catch (e2) { A.skipped.push(it.p.contract); }
      }
      if (!ok.length) throw e;
      use = ok;
      steps = use.map(it => it.a.steps().map(withFunds)).flat();
      plan = await dryRunSwap(me(), steps, S.MNEMONIC);
    }
    A.use = use; A.steps = steps; A.plan = plan;
  } catch (e) {
    A.err = String(e.message || e);
  }
  A.checking = false;
  drawClaimAll();
}
async function confirmAll(){
  const opening = OPENING, left = () => opening !== OPENING;
  // A local reference: whatever happens to ALL meanwhile (a press on Claim all,
  // the positions moving), the claim in flight still reports and refreshes.
  const A = ALL;
  if (!A) return;
  if (!A.armed) {
    A.armed = true; drawClaimAll();
    setTimeout(() => { if (A.armed && !A.sending) { A.armed = false; drawClaimAll(); } }, 8000);
    return;
  }
  const use = A.use || [];
  A.sending = 'Signing and sending…'; drawClaimAll();
  let sent;
  const signer = me();   // the wallet that signs, before anything is awaited
  try {
    for (const it of use) await confirmCode(it.p.contract, it.p.src);
    sent = await sendSwap(signer, A.steps, S.MNEMONIC, undefined, '', A.plan && A.plan.gasFee);
  } catch (e) { A.sending = ''; A.armed = false; A.plan = null; A.err = String(e.message || e); buzz('error'); drawClaimAll(); return; }
  buzz('success');
  A.sending = 'Waiting for the block…'; drawClaimAll();
  let res = null, err = null;
  try { res = await sent.wait(); } catch (e) { err = e; }
  if (err || !res) {
    // the card belongs to the wallet that claimed (#96 review)
    notify({ key: 'earn:' + sent.hash, wallet: signer, kind: err ? 'warn' : 'info', label: 'DeFi', title: err ? 'Not done: claim all rewards' : 'Still on its way',
      text: err ? String(err.message || err).replace(/^failed on chain \(code \d+\):\s*/, '').slice(0, 160)
                : 'Accepted by the network, not in a block yet.' });
  } else {
    notify({ key: 'earn:' + sent.hash, wallet: signer, kind: 'success', label: 'DeFi', title: 'Rewards claimed from ' + use.length + ' positions',
      text: 'Done in block ' + res.height + '. Balances and positions are being read again.' });
  }
  if (ALL === A) ALL = null;
  document.dispatchEvent(new CustomEvent('frontier:tx', { detail: { hash: sent.hash, addr: signer } }));
  if (left()) return;
  refreshBalances(true, [].concat(...use.map(it => keysOf(it.p))));
  await Promise.all(use.map(async function (it) {
    const again = await readJob({ kind: it.p.src, contract: it.p.contract }, me(), left);
    if (left()) return;
    if (again && again !== FAILED) { await Promise.all(again.holds.concat(again.rewards).map(x => meta(x.key))); FOUND[it.p.contract] = again; }
    else if (!again) delete FOUND[it.p.contract];
  }));
  if (left()) return;
  draw();
}
(document.getElementById('earn-claim') || { addEventListener(){} }).addEventListener('click', function (e) {
  const b = e.target.closest('[data-ca]');
  if (!b || b.disabled) return;
  tap();
  const what = b.dataset.ca;
  // while a claim is checked, signed or on its way the block stays open (#80 review)
  if (what === 'open') { if (ALL && (ALL.sending || ALL.checking)) return; ALL = ALL ? null : { sig: claimables().map(it => it.p.contract).join(',') }; drawClaimAll(); }
  else if (what === 'check') checkAll();
  else if (what === 'go') confirmAll();
});

let OPEN_POS = '';

function amountRow(x, cls){
  const d = dollars(x);
  return '<div class="ep-row' + (cls ? ' ' + cls : '') + '">' + iconHTML(rowOf(x.key)) +
    '<span class="ep-sym">' + esc((META[x.key] || {}).sym || '') + '</span>' +
    '<span class="ep-amt"><b>' + fmt(human(x)) + '</b><i>' + (d !== null ? usd(d) : '') + '</i></span></div>';
}

function statRow(st){
  let v;
  if (st.list) v = st.list.map(x => fmt(human(x)) + ' ' + esc((META[x.key] || {}).sym || '')).join(' + ');
  else if (st.key) v = fmt(human(st)) + ' ' + esc((META[st.key] || {}).sym || '');
  else v = esc(st.text);
  return '<div class="tk-line"><span>' + esc(st.label) + '</span><b>' + v + '</b></div>';
}

function detail(c){
  const p = FOUND[c];
  if (!p) return;
  OPEN_POS = c;
  const w = worth(p);
  $('#ep-logos').outerHTML = logos(p, true).replace('<span class="ea-logos', '<span id="ep-logos" class="ea-logos');
  $('#ep-title').textContent = titleOf(p);
  $('#ep-sub').textContent = p.platform + ' \u00b7 ' + p.label;
  $('#ep-usd').textContent = w.usd > 0 ? (w.complete ? '' : w.est ? '\u2248 ' : '\u2265 ') + usd(w.usd) : '\u2014';
  $('#ep-share').textContent = p.share ? pct(p.share) + ' of the pool' : (p.ready ? 'Ready to withdraw' : '');
  $('#ep-holds').innerHTML = p.missing ? '<div class="tk-none">Could not value the LP right now.</div>'
    : p.holds.map(x => amountRow(x)).join('');
  $('#ep-rew-wrap').hidden = !p.rewards.length;
  $('#ep-rew').innerHTML = p.rewards.map(x => amountRow(x, 'gain')).join('');
  const stats = (p.stats || []);
  $('#ep-stats-wrap').hidden = !stats.length;
  $('#ep-stats').innerHTML = stats.map(statRow).join('');
  if (!ACT || ACT.pos !== c) ACT = null;
  drawActions(p);
  paintIcons($('#st-epos'));
  go('epos');
}

const skel = () => '<div class="tk-card">' + '<div class="tk-skel"></div>'.repeat(4) + '</div>';
function status(t){ const s = $('#earn-status'); if (s) { s.textContent = t; s.hidden = !t; } }

// the card's own mark, put back when a wallet has no positions known
const STACK0 = (document.getElementById('earn-stack') || {}).innerHTML || '';
function homeLine(n, total, rewards, rows, est, more){
  const sub = $('#earn-sub'), r = $('#earn-home-total'), rw = $('#earn-home-rew'), st = $('#earn-stack');
  if (sub) sub.textContent = n ? n + (n === 1 ? ' position' : ' positions') + ' \u00b7 Garuda, Terraport, Juris'
                               : 'Staking, farms and pools on DEXes';
  if (r) r.textContent = n && total > 0 ? (est ? '\u2248 ' : '') + usd(total) : '';
  setExtraUsd(n ? total : 0, !!est);
  if (rw) rw.textContent = n && rewards >= 0.01 ? '+' + usd(rewards) + ' rewards' : '';
  // up to three logos of what your positions hold, overlapping like a hand of
  // cards; with nothing known yet, the plain mark stays
  if (st) {
    if (rows && rows.length) {
      const h = rows.map(x => iconHTML(x)).join('') + (n > rows.length ? '<span class="earn-more">+' + (n - rows.length) + '</span>' : '');
      // the same logos as last time stay as they are, pictures loaded
      if (st.dataset.drawn !== h) {
        st.dataset.drawn = h;
        st.innerHTML = h;
        st.classList.add('logos');
        paintIcons(st);
      }
    } else {
      // nothing to show (no positions, or positions whose logos are not
      // known): the plain mark, never the previous wallet's logos
      st.classList.remove('logos');
      st.dataset.drawn = '';
      st.innerHTML = STACK0;
    }
  }
  const addr = me();
  if (addr) keep('home:' + addr, { n: n, total: total, rewards: rewards || 0, rows: rows || [], est: !!est, px: (more && more.px) || {}, low: !!(more && more.low) });
}

/* ---------------- wiring ---------------- */
function open(){
  tap();
  go('earn');
  if (!Object.keys(FOUND).length) $('#earn-list').innerHTML = skel();
  // what a home scan has so far belongs to this screen now
  if (Object.keys(FOUND).length) QUIET = false;
  draw();
  scan(false);
}
const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
on('#earn-open', 'click', open);
on('#earn-rescan', 'click', function () { tap(); scan(true); });
on('#earn-list', 'click', function (e) {
  const p = e.target.closest('[data-pos]');
  if (p) { tap(); detail(p.dataset.pos); }
});
on('#ep-actions', 'click', function (e) {
  const p = FOUND[OPEN_POS];
  if (!p) return;
  const b = e.target.closest('[data-act]');
  if (b) {
    tap();
    const a = actionsOf(p).filter(x => x.id === b.dataset.act)[0];
    ACT = a && !(ACT && ACT.a.id === a.id) ? { a: a, pos: OPEN_POS, frac: a.pick ? 0 : 1 } : null;
    drawActions(p);
    return;
  }
  const f = e.target.closest('[data-frac]');
  if (f && ACT && !ACT.sending) { tap(); ACT.frac = Number(f.dataset.frac); ACT.plan = null; ACT.armed = false; ACT.err = ''; drawPanel(); return; }
  if (e.target.closest('#ep-check')) { tap(); check(); return; }
  if (e.target.closest('#ep-go')) { tap(); confirm(); }
});
on('#ep-finder', 'click', function () {
  if (!OPEN_POS) return;
  const url = FINDER + OPEN_POS;
  if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openLink) Telegram.WebApp.openLink(url);
  else window.open(url, '_blank', 'noopener');
});
function openForHome(){
  FOUND = {};
  KNOWN = '';
  AGAIN = null;
  OPENED = true; OPENING++;
  SEQ++;                                // a scan of the wallet before this one stops here
  const h = kept('home:' + me());
  // a price was missing when this was kept, or positions are kept without any
  // worth: the ten minutes do not hold, it is read now (#135 review 4)
  if (h ? h.low || (h.n > 0 && !(h.total > 0)) : Object.keys(kept('pos:' + me()) || {}).length > 0) delete HOMED[me()];
  homeLine(h ? h.n : 0, h ? h.total : 0, h ? h.rewards : 0, h ? h.rows : [], h && h.est, h);
  scanHome();
}
document.addEventListener('frontier:wallet', openForHome);
document.addEventListener('frontier:locked', function () { FOUND = {}; KNOWN = ''; AGAIN = null; OPENED = false; OPENING++; SEQ++; });
// A watched address has no PIN: it can be open before this file has run, and
// its event is gone by then. A wallet with a key opens only at its PIN, later
// than this, and is never read before (#135 review 4)
if (S.SAVED && S.SAVED.watch && S.SAVED.addr && S.SAVED.addr === me()) openForHome();
// balances and prices move on their own schedule; redraw what is on screen so
// dollar values follow them (the list holds token keys, not frozen prices)
document.addEventListener('frontier:tx', () => draw());
document.addEventListener('frontier:refresh', () => { if (me()) scan(false, !earnOn()); });
setInterval(function () {
  const e = document.getElementById('st-earn');
  if (Object.keys(FOUND).length && e && e.classList.contains('on')) draw();
  // a token still without a price is asked about again (askPrice spaces it)
  Object.values(FOUND).forEach(p => p.holds.concat(p.rewards).forEach(x => { if (unitUsd(x.key) === null) askPrice(x.key).catch(() => {}); }));
}, 15000);

export { scan, FOUND };
