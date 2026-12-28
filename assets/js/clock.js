/* The time the swaps go by (counter-audit E05-10). Every limit of a deal is
   set by the chains and the offers service, and a device's clock may be off by
   two minutes before Frontier refuses to act (gram.js, CLOCK_TOL). Read as it
   is, such a clock offered a button after its limit or took it away too early.
   So the difference last read against the latest Terra block (chainSkew) is
   taken out of the time here, for the buttons, the countdowns and the checks.

   A block ahead of the device can only mean a slow device: used at once. A
   block behind it can also be a chain that stopped, which must never make a
   limit look further away than it is: used only once a second read, twenty
   seconds later or more, finds the same difference (a stopped chain falls
   further behind). A few seconds are the blocks' own rhythm: left alone.

   Twenty seconds can be all there is to act in (audit E12, B02): when another
   chain, Tron, says the same of this device, it is the device, and the first
   read is believed; of the two differences the smaller one, so a limit is never
   taken for further away than it is. And until a first read has settled it, what
   lies within two minutes of a limit is not decided here: the screens say that
   the time is being checked (doubt), instead of a button that comes or goes. */
export const SKEW_MIN = 15, SKEW_MAX = 120, SKEW_AGAIN = 20;
const SAME = 15;            // two chains agree on a device within this many seconds
let SKEW = 0, SEEN = null, SETTLED = false;
export const deviceNow = () => Math.floor(Date.now() / 1000);
export const now = () => deviceNow() - SKEW;
// s = device - block, in seconds. Answers whether another read is needed.
// other = device - the latest Tron block, when it was read.
export function setSkew(s, at = deviceNow(), other = null){
  const again = weigh(s, at, other);
  SETTLED = !again;
  return again;
}
// the time could not be read: the device's own is all there is. Nothing is
// signed on it (clockProblem), so nothing more is held back either
export function noSkew(){ SETTLED = true; }
export const doubt = limit => !SETTLED && Math.abs(Number(limit) - now()) <= SKEW_MAX + SKEW_MIN;       // and the blocks' own rhythm
function weigh(s, at, other){
  if (!Number.isFinite(s) || Math.abs(s) > SKEW_MAX || Math.abs(s) < SKEW_MIN) { SKEW = 0; SEEN = null; return false; }
  if (s < 0) { SKEW = s; SEEN = null; return false; }
  if (Number.isFinite(other) && other !== null && other >= SKEW_MIN && Math.abs(other - s) <= SAME) { SKEW = Math.min(s, other); SEEN = null; return false; }
  if (!SEEN || Math.abs(SEEN.s - s) > 10) { SKEW = 0; SEEN = { s, at }; return true; }
  if (at - SEEN.at < SKEW_AGAIN) return !SKEW;
  SKEW = s;
  return false;
}
