/* The time the swaps go by (counter-audit E05-10). Every limit of a deal is
   set by the chains and the offers service, and a device's clock may be off by
   two minutes before Frontier refuses to act (gram.js, CLOCK_TOL). Read as it
   is, such a clock offered a button after its limit or took it away too early.
   So the difference last read against the latest Terra block (chainSkew) is
   taken out of the time here, for the buttons, the countdowns and the checks.

   No block is ahead of the real time. So every block read, of Terra or of Tron,
   gives a time that is certainly past, and so does that time plus what has gone
   by since. The latest of these (FLOOR) is kept for as long as the page is open,
   on the page's own timer, which does not move when the device's clock is set: a
   later read of a node that is late, or none at all, never takes it back (#140
   review 2). `most`, the device less that time, is the most this device can be
   fast:
     - under zero, the device is slow for certain: used at once;
     - a few seconds are the blocks' own rhythm: left alone;
     - above, it is a fast device or chains that are late, and the second must
       never make a limit look further away than it is. Used only once shown: two
       chains say the same (audit E12, B02: twenty seconds can be all there is to
       act in), or, with Terra alone, a second read twenty seconds later finds the
       same difference (a stopped chain falls further behind). It stays shown
       until the device's clock is set, or the device slept.
   Chains that contradict each other show nothing: no limit is moved away.

   When the clock and the page's timer no longer agree, the device slept, or its
   clock was set (#140 review 3). A clock that went forward by itself says nothing:
   after a sleep the difference is the one known before, after a clock set forward it
   is larger. One that went back was set back by that much. So the most the device
   can be fast is still known (CAP), and it stands for as long as the reads say
   otherwise: a node that is late by the same each time never makes it larger (#140
   review 4). It ends when a read finds that difference again, or when both chains
   say another one twice. Until a read, or two of them twenty seconds apart, have
   settled it, nothing is claimed close to a limit either (unsure).

   Until a first read has settled it, what lies within two minutes of a limit is
   not decided here: the screens say that the time is being checked (doubt),
   instead of a button that comes or goes. */
export const SKEW_MIN = 15, SKEW_MAX = 120, SKEW_AGAIN = 20;
const SAME = 15;            // two chains agree on a device within this many seconds
// the device's clock less the page's timer: moves only when the clock is set, or
// when the timer stood still while the device slept
const drift = () => { const d = Date.now(); return (d - (typeof performance !== 'undefined' ? performance.now() : 0)) / 1000; };
const still = (a, b) => Math.abs(a - b) <= 2;
// FLOOR: the latest time known to be past, less the page's timer.
// SHOWN: the drift when a fast device was last shown to be one.
// SEEN: a difference Terra alone gave, waiting for its second read.
// LAST: the drift at the last read. BROKE: it moved and no read has settled it yet.
// CAP: since it moved, the most this device can be fast by what was known before.
let LAST = null, BROKE = false, CAP = null, SKEW = 0, FLOOR = null, SHOWN = null, SEEN = null, SETTLED = false;
export const deviceNow = () => Math.floor(Date.now() / 1000);
export const now = () => deviceNow() - SKEW;
// s = device - block, in seconds. Answers whether another read is needed soon.
// other = device - the latest Tron block, null when it could not be read.
export function setSkew(s, at = deviceNow(), other = null){
  const [skew, known, again] = weigh(s, at, Number.isFinite(other) ? other : null);
  SKEW = skew; SETTLED = known;
  return !!again;
}
// the time could not be read: the device's own is all there is. Nothing is
// signed on it (clockProblem), so nothing more is held back either
export function noSkew(){ SETTLED = true; }
export const doubt = limit => !SETTLED && Math.abs(Number(limit) - now()) <= SKEW_MAX + SKEW_MIN;       // and the blocks' own rhythm
export const UNSURE_TEXT = 'this device slept, or its clock was changed, and the time left is not certain yet. Nothing was signed; try again in half a minute.';
// for the last check of a claim: true when the time is not known well enough for
// this limit, since the device slept or its clock was set, even a moment ago
export const unsure = limit => (BROKE || (LAST !== null && !still(LAST, drift()))) && Math.abs(Number(limit) - now()) <= SKEW_MAX + SKEW_MIN;
// [the correction, whether the time is settled, whether to read again soon]
function weigh(s, at, tron){
  if (!Number.isFinite(s)) { SEEN = SHOWN = null; return [0, true]; }
  const d = drift(), terra = d - s;
  if (LAST !== null && !still(LAST, d)) {
    CAP = (CAP === null ? SKEW : CAP) + Math.min(0, Math.round(d - LAST));
    BROKE = true; SEEN = SHOWN = null;
  }
  LAST = d;
  // a block more than two minutes ahead may be the node's fault as well: not kept
  for (const x of [s, tron]) if (x !== null && x >= -SKEW_MAX) FLOOR = FLOOR === null ? d - x : Math.max(FLOOR, d - x);
  if (FLOOR === null) return [0, true];
  const most = Math.round(d - FLOOR);
  if (CAP !== null) {
    const kept = Math.min(most, CAP), agree = tron !== null && Math.abs(tron - s) <= SAME;
    if (Math.abs(s) > SKEW_MAX) { SEEN = null; return [kept, !BROKE, true]; }
    // found again. The time slept is added to what is known, as the timer missed it
    if (Math.abs(most - CAP) <= 10) {
      BROKE = false; CAP = SEEN = null; FLOOR = Math.max(FLOOR, d - kept);
      if (kept >= SKEW_MIN) SHOWN = d;
      return [kept, true];
    }
    const best = tron === null ? terra : Math.max(terra, d - tron);
    if (!SEEN || FLOOR - SEEN.floor > 10 || best < FLOOR - 10 || (agree && !SEEN.agree)) {
      SEEN = { at, floor: FLOOR, agree };
      return [kept, !BROKE, true];
    }
    if (at - SEEN.at < SKEW_AGAIN) return [kept, !BROKE, true];
    BROKE = false;
    if (!agree) return [kept, true];
    CAP = SEEN = null;                                 // both chains, twice: the clock was set
  }
  // so far off that nothing is signed (clockProblem)
  if (Math.abs(s) > SKEW_MAX) { SEEN = null; return [Math.min(most, 0), true]; }
  if (most < SKEW_MIN) { SEEN = null; return [Math.min(most, 0), true]; }
  if (tron !== null && Math.abs(tron - s) <= SAME) SHOWN = d;
  if (SHOWN !== null) { SEEN = null; return [most, true]; }
  // a contradiction, now or with what was read before: the device's own time
  if (tron !== null) { SEEN = null; return [0, true, true]; }
  if (terra < FLOOR - 10) return [0, SETTLED, true];
  if (!SEEN) { SEEN = { at }; return [0, false, true]; }
  if (at - SEEN.at < SKEW_AGAIN) return [0, false, true];
  SEEN = null; SHOWN = d;
  return [most, true];
}
