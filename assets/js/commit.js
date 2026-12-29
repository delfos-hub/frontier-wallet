/* The LUNC a seller's balance already backs, counted as the offers service
   counts it when it admits an offer (widgets, admitOffer): on both pairs, what
   is left of each live offer and each buyer still waiting for an answer.

   The public book alone does not say it: an offer whose rest is below its
   smallest part leaves the book while its LUNC stay committed (#146 review).
   So every offer of this wallet known here counts - from the book, from the ones
   signed on this device, from the buyers' takes - until it is known to be over.
   An offer counts with its whole size less what was answered: a buyer who takes
   a part, or goes away, moves nothing, whichever list was read first. What was
   answered has left the balance, so the balance is read after the takes. */
const PAIRS = new Map(), SEEN = new Map(), LAST = new Map();
const seenOf = (pair, me) => { const k = pair + '|' + me; if (!SEEN.has(k)) SEEN.set(k, new Map()); return SEEN.get(k); };
const big = v => { try { return BigInt(v); } catch (e) { return 0n; } };

// pair: 'gram' or 'tron'; { offers, takes: the paths, signed: wallet -> { id: signed text } }
export const pairOf = (pair, routes) => { PAIRS.set(pair, routes); };
// cancelled from here: nothing is left of it but the buyers already waiting
export const offerOver = (pair, me, id) => { seenOf(pair, me).set(id, { off: true }); };

async function countPair({ pair, me, book, takes, now, api, balance, tax, again }){
  const R = PAIRS.get(pair), seen = seenOf(pair, me), own = new Map(), list = Array.isArray(takes) ? takes : [];
  for (const o of book) {
    if (o.maker !== me || Number(o.expires) <= now) continue;
    own.set(o.id, big(o.total_lunc));
    seen.set(o.id, { total: o.total_lunc, expires: o.expires });
  }
  for (const [id, text] of Object.entries((R && R.signed(me)) || {})) {
    if (seen.has(id)) continue;
    try { const p = JSON.parse(text); seen.set(id, { total: p.total_lunc, expires: p.expires }); } catch (e) {}
  }
  for (const t of list) if (t.status === 'pending' && t.offer_id && !seen.has(t.offer_id)) seen.set(t.offer_id, {});
  for (const [id, s] of seen) {
    if (own.has(id) || s.off || (s.expires && Number(s.expires) <= now)) continue;
    if (!s.asked || again) {
      let o = null;
      try { o = await api(R.offers + '/' + encodeURIComponent(id)); }
      catch (e) {
        if (e && e.status === 404) { s.off = true; continue; }        // signed, never published
        if (!s.total) return null;                                    // an offer of an unknown size: no answer
      }
      if (o) {
        const left = big(o.remaining_lunc), min = big(o.min_lunc), st = o.maker_stats || {};
        Object.assign(s, { total: o.total_lunc, expires: o.expires, asked: true });
        // open, with enough left, and still not listed: cancelled - unless the
        // seller is hidden for unanswered buyers, or short of LUNC just now
        if (!o.live && left >= min && !(Number(st.unanswered) >= 3) && balance * (10000n - tax) / 10000n >= min) { s.off = true; continue; }
        if (Number(s.expires) <= now) continue;
      }
    }
    own.set(id, big(s.total));
  }
  let sum = 0n;
  const sold = id => list.reduce((a, t) => (t.offer_id === id && t.status === 'locked' ? a + big(t.lunc) : a), 0n);
  for (const [id, total] of own) { const left = total - sold(id); if (left > 0n) sum += left; }
  // buyers waiting on an offer that is over
  for (const t of list) if (t.status === 'pending' && !own.has(t.offer_id)) sum += big(t.lunc);
  return sum;
}
// the other pairs' lists; a pair that this service does not have counts for nothing
export const readOthers = (pair, me, api) => Promise.all([...PAIRS].filter(([k]) => k !== pair).map(async ([k, R]) => {
  try {
    const [b, t] = await Promise.all([api(R.offers), api(R.takes + '?maker=' + encodeURIComponent(me))]);
    return { pair: k, book: b.offers || [], takes: t.takes || [] };
  } catch (e) { return { pair: k, none: !!e && e.status === 404 }; }
}));
/* All of it, or null when it cannot be told. `others`: what readOthers gave, or
   nothing to keep the last count of the other pairs. */
export async function committed({ pair, me, book, takes, others, now, api, balance, tax, again }){
  const args = { me, now, api, balance, tax, again };
  const own = await countPair(Object.assign({ pair, book, takes }, args));
  if (own === null) return null;
  LAST.set(pair + '|' + me, own);
  let sum = own;
  for (const [k] of PAIRS) {
    if (k === pair) continue;
    const o = (others || []).find(x => x.pair === k), key = k + '|' + me;
    let n = null;
    if (o && o.none) n = 0n; else if (o && o.book) n = await countPair(Object.assign({}, args, { pair: k, book: o.book, takes: o.takes }));
    if (n === null) n = LAST.has(key) ? LAST.get(key) : null;
    if (n === null) return null;
    LAST.set(key, n); sum += n;
  }
  return sum;
}
