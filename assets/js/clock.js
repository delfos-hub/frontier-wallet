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

   Twenty seconds can be all there is to act in (audit E12, B02), so the latest
   block of a second chain, Tron, is read with it. No block is ahead of the real
   time, so the device is never faster than the smaller of the two differences:
   that is as far as a limit may be moved away, whatever one chain says alone.
     - both say the same: it is the device, and the first read is believed. It
       still holds when Tron cannot be read the next time (#140 review);
     - they contradict each other (a node that serves old blocks, even one that
       keeps advancing): no limit is moved away;
     - Tron was never read: Terra alone decides, with its second read.
   Until a first read has settled it, what lies within two minutes of a limit is
   not decided here: the screens say that the time is being checked (doubt),
   instead of a button that comes or goes. */
export const SKEW_MIN = 15, SKEW_MAX = 120, SKEW_AGAIN = 20;
const SAME = 15;            // two chains agree on a device within this many seconds
const BOUND_FOR = 900;      // how long what Tron said still counts while it cannot be read
// SEEN: a difference Terra alone gave, waiting for its second read.
// BOUND: the last read of both chains: { most: the smaller difference, terra, both: they agreed, at }
let SKEW = 0, SEEN = null, BOUND = null, SETTLED = false;
export const deviceNow = () => Math.floor(Date.now() / 1000);
export const now = () => deviceNow() - SKEW;
// s = device - block, in seconds. Answers whether another read is needed soon.
// other = device - the latest Tron block, null when it could not be read.
export function setSkew(s, at = deviceNow(), other = null){
  const [skew, known] = weigh(s, at, Number.isFinite(other) ? other : null);
  SKEW = skew; SETTLED = known;
  // a contradiction is settled on the safe side, and read again soon all the same
  return !known || (!!BOUND && !BOUND.both && BOUND.most >= SKEW_MIN);
}
// the time could not be read: the device's own is all there is. Nothing is
// signed on it (clockProblem), so nothing more is held back either
export function noSkew(){ SETTLED = true; }
export const doubt = limit => !SETTLED && Math.abs(Number(limit) - now()) <= SKEW_MAX + SKEW_MIN;       // and the blocks' own rhythm
// [the correction, whether the time is settled]
function weigh(s, at, tron){
  if (!Number.isFinite(s) || Math.abs(s) > SKEW_MAX) { SEEN = BOUND = null; return [0, true]; }
  let most = s;
  if (tron !== null) {
    most = Math.min(s, tron);
    BOUND = { most, terra: s, both: Math.abs(tron - s) <= SAME, at };
  } else if (BOUND) {
    const old = BOUND, age = at - old.at;
    if (age < 0 || age > BOUND_FOR || s < old.terra - SAME || (old.terra <= -SKEW_MIN && s > old.terra + SAME)) {
      // too old, or this device was set anew: Terra decides again. What both
      // chains said counts as its first read
      BOUND = null;
      if (old.both && age > BOUND_FOR) SEEN = { s: old.most, at: old.at };
    } else most = Math.min(s, old.most);
  }
  // a slow device is certain, and a difference this small is the blocks' own
  if (most < SKEW_MIN) { SEEN = null; return [most <= -SKEW_MIN ? most : 0, true]; }
  if (BOUND) { SEEN = null; return [BOUND.both ? most : 0, true]; }
  if (!SEEN || Math.abs(SEEN.s - s) > 10) { SEEN = { s, at }; return [0, false]; }
  if (at - SEEN.at < SKEW_AGAIN) return [SKEW, SKEW !== 0];
  return [s, true];
}
