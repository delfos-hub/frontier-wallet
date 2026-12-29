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

   When the clock and the page's timer no longer agree, the device slept, its clock
   was set, or both at once (#140 review 3 to 5). From then on this page never takes
   the device for a fast one again: a clock put right during a sleep and a late
   block look just like the difference known before, and two chains can be late by
   the same, as often as they are read. A slow device stays as slow as it was known
   to be, and slower if its clock went back (CAP). That is the safe side for a claim:
   a limit can look closer than it is, until the page is loaded again. A clock set
   back while the device slept can show nothing here: the two cancel out, or it made
   the device slow. Only a block read then tells, and one chain that is late by as
   much hides it. So the last check of a claim close to its limit wants a second
   chain read with the first, saying the same time to within fifteen seconds (ALONE;
   issue 141). Two chains can still be late alike, and then agree on a time that is
   past (issue 143). So every claim also wants a time that no block gives: the
   offers service's own clock, asked at that moment (REF), however far the limit
   looks: how far it looks is the very thing to check (#147 review). It never
   replaces the chains, and no majority decides: the latest of all the times read
   counts, those the service gave earlier in the same attempt included (#147 review
   2). Without a fresh answer the claim is held, except when by that latest time the
   limit is more than an hour away (REF_FAR) and two chains, read now, agree: the
   buyer's own claim is there for when the service does not answer, and must not
   depend on it with hours left.

   What is still assumed (#147 review 3; issue 143): some reading of the attempt is
   right. If the page's timer stands still in a short sleep, the device's clock goes
   back by as much in it, both chains serve late blocks and the service's second
   answer is late by as much too, nothing read shows the time that passed: in the
   review's simulation the claim was signed one second past the limit, by a sleep of
   two seconds. The limit is half of CLAIM_MARGIN, so the lock itself has not ended.
   Until a read finds CAP again, or two of them twenty seconds apart agree, nothing
   is claimed close to a limit either (unsure).

   Until a first read has settled it, what lies within two minutes of a limit is
   not decided here: the screens say that the time is being checked (doubt),
   instead of a button that comes or goes.

   A refund is the other way round (#140 review 6): the safe side there is that a
   limit looks further away than it is, never closer. So a refund never goes by
   now(), only by what a block has proven (passed): the latest block time read,
   plus what the page's timer has counted since. The device's clock has no part in
   it, and a timer that stood still in a sleep only makes it wait for a new block. */
export const SKEW_MIN = 15, SKEW_MAX = 120, SKEW_AGAIN = 20;
const SAME = 15;            // two chains agree on a device within this many seconds
// the device's clock less the page's timer: moves only when the clock is set, or
// when the timer stood still while the device slept
const timer = () => (typeof performance !== 'undefined' ? performance.now() : 0);
const drift = () => { const d = Date.now(); return (d - timer()) / 1000; };
const still = (a, b) => Math.abs(a - b) <= 2;
// FLOOR: the latest time known to be past, less the page's timer.
// SHOWN: the drift when a fast device was last shown to be one.
// SEEN: a difference Terra alone gave, waiting for its second read.
// LAST: the drift at the last read. BROKE: it moved and no read has settled it yet.
// CAP: since it moved, the most this device is taken to be fast: never over zero.
let LAST = null, BROKE = false, CAP = null, SKEW = 0, FLOOR = null, SHOWN = null, SEEN = null, SETTLED = false;
// ALONE: the last read had one chain only, or two that do not say the same time, or
// one more than two minutes from the device: weigh() may leave such a block out, and
// what it leaves out confirms nothing (#142 review 2).
let ALONE = true;
// PAST: the latest block time read, less the page's timer. FAR: one more than two
// minutes ahead of the device, not believed until a second one says the same.
let PAST = null, FAR = null;
export function sawBlock(t){
  if (!Number.isFinite(t)) return;
  const at = t - timer() / 1000;
  if (t - Date.now() / 1000 > SKEW_MAX) {
    const twice = FAR !== null && Math.abs(at - FAR) <= SAME;
    const least = twice ? Math.min(at, FAR) : null;
    FAR = at;
    if (least === null) return;
    PAST = PAST === null ? least : Math.max(PAST, least);
    return;
  }
  PAST = PAST === null ? at : Math.max(PAST, at);
}
// true once the chains' own time has reached this limit for certain (a millisecond
// is left for the sums)
export const passed = limit => PAST !== null && PAST + timer() / 1000 >= Number(limit) - 0.001;
export const deviceNow = () => Math.floor(Date.now() / 1000);
export const now = () => deviceNow() - SKEW;
// s = device - block, in seconds. Answers whether another read is needed soon.
// other = device - the latest Tron block, null when it could not be read.
export function setSkew(s, at = deviceNow(), other = null){
  const [skew, known, again] = weigh(s, at, Number.isFinite(other) ? other : null);
  SKEW = skew; SETTLED = known;
  ALONE = !Number.isFinite(s) || !Number.isFinite(other) || Math.abs(s - other) > SAME || Math.max(Math.abs(s), Math.abs(other)) > SKEW_MAX;
  return !!again;
}
// the time could not be read: the device's own is all there is. Nothing is
// signed on it (clockProblem), so nothing more is held back either
export function noSkew(){ SETTLED = true; }
export const doubt = limit => !SETTLED && Math.abs(Number(limit) - now()) <= SKEW_MAX + SKEW_MIN;       // and the blocks' own rhythm
export const UNSURE_TEXT = 'this device slept, or its clock was changed, and the time left is not certain yet.';
// for the last check of a claim: true when the time is not known well enough for
// this limit, since the device slept or its clock was set, even a moment ago
export const unsure = limit => (BROKE || (LAST !== null && !still(LAST, drift()))) && near(limit);
// REF: the latest it can be now by the offers service's clock. `t` is its time, in seconds, and `took` how long the answer took: it was
// read somewhere in between, so all of it counts against a claim. An answer that is
// slow, or behind a block already read, is not a time to go by, nor is one behind
// what the service itself said before (REF_LOW: that answer's time, nothing added).
// REF is kept from the first check of an attempt to its last (newRef starts one);
// Both move on by the page's timer or the device's clock, whichever counted more
// since: the timer stands still in a sleep.
// FRESH: the question asked last was answered.
let REF = null, REF_LOW = null, FRESH = false;
const mark = t => ({ timer: t - timer() / 1000, clock: t - Date.now() / 1000 });
const since = m => Math.max(m.timer + timer() / 1000, m.clock + Date.now() / 1000);
export function newRef(){ REF = REF_LOW = null; FRESH = false; }
export const REF_WAIT = 4, REF_FAR = 3600;
export function setRef(t, took){
  FRESH = false;
  if (!Number.isFinite(t) || !(took >= 0 && took <= REF_WAIT)) return;
  const at = t + took;
  if ((PAST !== null && at < PAST + timer() / 1000 - 1) || (REF_LOW && at < since(REF_LOW) - 1)) return;
  REF = mark(REF ? Math.max(since(REF), at) : at); REF_LOW = mark(REF_LOW ? Math.max(since(REF_LOW), t) : t);
  FRESH = true;
}
export const pageTimer = () => timer() / 1000;
// the latest it can be by all that is known: the page's own time, the service's, the blocks'
const latest = () => Math.max(now(), REF ? since(REF) : 0, PAST === null ? 0 : PAST + timer() / 1000);
export const refless = limit => !FRESH && (ALONE || Number(limit) - latest() <= REF_FAR);
export const refLate = limit => latest() >= Number(limit);
export const REF_TEXT = 'the time left could not be confirmed by the offers service.';
export const ALONE_TEXT = 'the time left could not be confirmed by a second chain.';
// what a claim that is held says: why, and how long there is to try again (#142
// review), as well as it can be told
export const heldText = (why, limit) => {
  const s = Math.floor(Number(limit) - latest()), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return why + ' Nothing was signed. ' + (s > 0 ? 'Try again now: about ' + (h ? h + ' h ' + m + ' min' : (m ? m + ' min ' : '') + (s % 60) + ' s') + ' left to claim.' : 'Try again now.');
};
// the same check: true when no second chain confirms the time, this close to the limit
export const alone = limit => ALONE && near(limit);
// by the latest time known: the service's too, once it answered (#147 review)
const near = limit => Math.abs(Number(limit) - latest()) <= SKEW_MAX + SKEW_MIN;
// [the correction, whether the time is settled, whether to read again soon]
function weigh(s, at, tron){
  if (!Number.isFinite(s)) { SEEN = SHOWN = null; return [0, true]; }
  const d = drift(), terra = d - s;
  if (LAST !== null && !still(LAST, d)) {
    CAP = Math.min(0, (CAP === null ? SKEW : CAP) + Math.min(0, Math.round(d - LAST)));
    BROKE = true; SEEN = SHOWN = null;
  }
  LAST = d;
  // a block more than two minutes ahead may be the node's fault as well: not kept
  for (const x of [s, tron]) if (x !== null && x >= -SKEW_MAX) FLOOR = FLOOR === null ? d - x : Math.max(FLOOR, d - x);
  if (FLOOR === null) return [0, true];
  const most = Math.round(d - FLOOR);
  if (CAP !== null) {
    const kept = Math.min(most, CAP);
    if (Math.abs(s) > SKEW_MAX) { SEEN = null; return [kept, !BROKE, true]; }
    // found again. The time slept is added to what is known, as the timer missed it
    if (Math.abs(most - CAP) <= 10) {
      BROKE = false; CAP = SEEN = null; FLOOR = Math.max(FLOOR, d - kept);
      return [kept, true];
    }
    const best = tron === null ? terra : Math.max(terra, d - tron);
    if (!SEEN || FLOOR - SEEN.floor > 10 || best < FLOOR - 10) {
      SEEN = { at, floor: FLOOR };
      return [kept, !BROKE, true];
    }
    if (at - SEEN.at < SKEW_AGAIN) return [kept, !BROKE, true];
    BROKE = false;
    return [kept, true];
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
