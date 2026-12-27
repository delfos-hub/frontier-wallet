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
   further behind). A few seconds are the blocks' own rhythm: left alone. */
export const SKEW_MIN = 15, SKEW_MAX = 120, SKEW_AGAIN = 20;
let SKEW = 0, SEEN = null;
export const deviceNow = () => Math.floor(Date.now() / 1000);
export const now = () => deviceNow() - SKEW;
// s = device - block, in seconds. Answers whether another read is needed.
export function setSkew(s, at = deviceNow()){
  if (!Number.isFinite(s) || Math.abs(s) > SKEW_MAX || Math.abs(s) < SKEW_MIN) { SKEW = 0; SEEN = null; return false; }
  if (s < 0) { SKEW = s; SEEN = null; return false; }
  if (!SEEN || Math.abs(SEEN.s - s) > 10) { SKEW = 0; SEEN = { s, at }; return true; }
  if (at - SEEN.at < SKEW_AGAIN) return !SKEW;
  SKEW = s;
  return false;
}
