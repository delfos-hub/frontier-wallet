/* The dollar prices on the two swap screens (LUNC, and GRAM on TON), read once
   for both: switching between the screens asks for nothing, and a minute later
   they are read again. The price feed refuses a busy address for a while; the
   last prices then stay for a quarter of an hour, with the time they were read,
   which the screens show beside them. */
import { getJSON } from './chain.js';

const KEY = 'fw:swaprate', FRESH = 50 * 1000;
export const KEPT = 15 * 60 * 1000;
// a price read at `at` (a Date) can still be used: asked each time an amount is
// worked out from it, not only when the prices are read (#137 review)
export const rateOk = at => !!at && Date.now() - at.getTime() >= 0 && Date.now() - at.getTime() < KEPT;
let LAST = null, ASKING = null;
const good = r => !!r && r.lunc > 0 && Number.isFinite(r.at);
const age = r => Date.now() - r.at;
const within = (r, ms) => good(r) && age(r) >= 0 && age(r) < ms;

export function swapRates(){
  if (!LAST) try { LAST = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  if (within(LAST, FRESH)) return Promise.resolve(LAST);
  return ASKING || (ASKING = read().finally(() => { ASKING = null; }));
}
async function read(){
  try {
    const d = await getJSON('https://api.coingecko.com/api/v3/simple/price?ids=terra-luna,the-open-network&vs_currencies=usd', 8000, 2);
    const r = { lunc: Number(d['terra-luna'] && d['terra-luna'].usd) || null, gram: Number(d['the-open-network'] && d['the-open-network'].usd) || null, at: Date.now() };
    if (good(r)) { LAST = r; try { localStorage.setItem(KEY, JSON.stringify(r)); } catch (e) {} return r; }
  } catch (e) {}
  return within(LAST, KEPT) ? LAST : null;
}
