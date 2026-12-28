/* The time the swaps go by (assets/js/clock.js; counter-audit E05-10) and how
   a countdown is written (left() in gram.js; E05-12).

       node tests/clock.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const file = f => fs.readFileSync(path.resolve('assets/js', f), 'utf8');
// a device whose clock is `off` seconds away from the chain's
function device(off){
  let chain = 1000000;
  const D = class extends Date { static now(){ return (chain + off) * 1000; } };
  const C = new Function('Date', file('clock.js').replace(/^export /mg, '') + '\nreturn { now, deviceNow, setSkew, noSkew, doubt };')(D);
  return { C, at: s => { chain = 1000000 + s; }, wait: s => { chain += s; }, chain: () => chain, read: (block = chain) => C.setSkew(C.deviceNow() - block, C.deviceNow()) };
}

group('E05-10: the limits follow the chain, not a clock that is off');
{
  let d = device(0);
  d.read(d.chain() - 4);
  ok('a clock on time, a block 4 s old: left alone', d.C.now() === d.chain());
  for (const off of [-120, -40]) {
    d = device(off);
    ok(off + ' s: before any read, the device’s own time', d.C.now() === d.chain() + off);
    const again = d.read();
    ok(off + ' s: a slow device is put right by the first read', d.C.now() === d.chain() && again === false, String(d.C.now() - d.chain()));
    d.wait(600);
    ok(off + ' s: and stays right', d.C.now() === d.chain());
  }
  for (const off of [120, 40]) {
    d = device(off);
    ok(off + ' s: a fast device is not believed at the first read, and asks for a second', d.read() === true && d.C.now() === d.chain() + off);
    d.wait(5); d.read();
    ok(off + ' s: nor five seconds later', d.C.now() === d.chain() + off);
    d.wait(20);
    ok(off + ' s: the same difference 20 s on: put right', d.read() === false && d.C.now() === d.chain(), String(d.C.now() - d.chain()));
  }
  // a stopped chain looks like a fast device whose difference grows: a limit
  // must never look further away than it is
  d = device(0);
  const block = d.chain();
  let kept = true;
  for (let i = 0; i < 6; i++) { d.wait(25); d.read(block); kept = kept && d.C.now() === d.chain(); }
  ok('a chain that stopped does not slow the clock down', kept, String(d.C.now() - d.chain()));
  d = device(-60); d.read(); d.C.setSkew(0);
  ok('the device put right by its owner: the correction goes', d.C.now() === d.C.deviceNow());
  d = device(-300); d.read();
  ok('more than two minutes off: no correction, the wallet refuses to act instead', d.C.now() === d.C.deviceNow());
  d = device(-60); d.read(); d.C.setSkew(NaN);
  ok('a block with no time: no correction', d.C.now() === d.C.deviceNow());
}

group('audit E12, B02: another chain settles a fast device at the first read');
{
  for (const off of [120, 40, 15]) for (const lag of [0, 4, 12]) {
    const d = device(off), other = d.C.deviceNow() - (d.chain() - 2);
    const again = d.C.setSkew(d.C.deviceNow() - (d.chain() - lag), d.C.deviceNow(), other), gap = d.C.now() - d.chain();
    // 120 s off and a block some seconds old: past two minutes, the wallet refuses to act
    if (off + lag > 120) ok(off + ' s fast, a block ' + lag + ' s old: over two minutes, no correction', d.C.now() === d.C.deviceNow());
    else ok(off + ' s fast, a block ' + lag + ' s old: put right at once, never behind the chain by more than the blocks', again === false && gap <= 0 && gap >= -2, String(gap));
  }
  // Terra stopped, the device on time: Tron says so, and no limit moves away
  let d = device(0);
  ok('Terra 60 s late, Tron on time: the device is on time, nothing to check again', d.C.setSkew(60, d.C.deviceNow(), 2) === false && d.C.now() === d.chain());
  d.wait(25);
  ok('and still at the second read, further behind', d.C.setSkew(85, d.C.deviceNow(), 2) === false && d.C.now() === d.chain());
  d = device(120);
  ok('Tron not read: as before, the second read decides', d.C.setSkew(120, d.C.deviceNow(), null) === true && d.C.now() === d.C.deviceNow());
  // before the first read, close to a limit nothing is decided
  d = device(-60);
  ok('before any read, a limit within about two minutes is in doubt, one further is not', d.C.doubt(d.C.now() + 119) && d.C.doubt(d.C.now() - 119) && !d.C.doubt(d.C.now() + 136));
  d.read();
  ok('after it, none is', !d.C.doubt(d.C.now()));
  d = device(60); d.read();
  ok('a fast device not confirmed yet: still in doubt', d.C.doubt(d.C.now()));
  d.C.noSkew();
  ok('the time cannot be read: the device’s own, no doubt left on the screen', !d.C.doubt(d.C.now()));
}

group('#140 review: what Tron said is kept when it cannot be read, and a contradiction moves no limit away');
{
  // terra, tron: how old the block each one serves is, tron null when it does not answer
  const read = (d, terra, tron) => d.C.setSkew(d.C.deviceNow() - (d.chain() - terra), d.C.deviceNow(), tron === null ? null : d.C.deviceNow() - (d.chain() - tron));
  const late = d => d.C.now() - d.chain();          // under 0: a limit looks further away than it is
  // the case of the review: 60 s fast, 190 s left, Tron gone at the check before signing, 22 s later
  let d = device(60);
  const end = d.chain() + 190;
  read(d, 0, 0); d.wait(22);
  ok('Tron read, then not: 168 s left, as it is', read(d, 0, null) === false && end - d.C.now() === 168, String(end - d.C.now()));
  d.wait(5);
  ok('a read five seconds later, and one with an older block: still right', read(d, 9, null) === false && late(d) === 0, String(late(d)));
  d.wait(1000); read(d, 0, null);
  ok('Tron silent for a quarter of an hour: Terra says the same, so it still holds', late(d) === 0, String(late(d)));
  // then Terra stops while Tron is silent: the correction does not grow
  d = device(60); read(d, 0, 0); let worst = 0;
  for (let i = 1; i <= 8; i++) { d.wait(7); read(d, i * 7, null); worst = Math.min(worst, late(d)); }
  ok('Terra stops while Tron is silent: no limit moves away', worst >= 0, String(worst));
  // both agree all along; Tron silent all along (Terra alone: the second read decides)
  d = device(60); let right = true;
  for (let i = 0; i < 4; i++) { read(d, 0, 2); right = right && late(d) === 0; d.wait(22); }
  ok('both answer all along: right at every read', right);
  d = device(60);
  ok('Tron silent all along: not believed first, put right by the second read', read(d, 0, null) === true && late(d) === 60 && (d.wait(22), read(d, 0, null)) === false && late(d) === 0);
  // a node that keeps advancing, always 60 s behind; the device on time
  const seen = [];
  for (const tron of [[2, 2, 2], [2, null, null], [2, null, 2]]) {
    d = device(0);
    for (const t of tron) { read(d, 60, t); seen.push(late(d)); d.wait(22); }
  }
  ok('a Terra node always 60 s behind, Tron 2 s: never a second more to claim, also once Tron is silent', seen.every(x => x >= 0), seen.join());
  // 135 s left must not pass as 195 (the review's figures, at +25 s)
  d = device(0); const lim = d.chain() + 160;
  read(d, 60, 2); d.wait(25); read(d, 60, 2);
  ok('160 s left, 25 s later: 135 s, under the 150 s needed', lim - d.C.now() === 135, String(lim - d.C.now()));
  // the device is slow and the late node hides it
  d = device(-60); read(d, 60, 0);
  ok('a slow device behind a late Terra node: Tron shows it', late(d) === 0, String(late(d)));
  d = device(-60); read(d, 0, 0); d.C.setSkew(0, d.C.deviceNow(), null);
  ok('put right by its owner while Tron is silent: the correction goes', d.C.now() === d.C.deviceNow());
  // every pair of delays: with one of the two chains on time, a limit is never moved away
  const bad = []; let n = 0;
  for (const off of [-120, -60, -20, 0, 20, 60, 100]) for (const a of [0, 5, 20, 60, 100]) for (const b of [0, 5, 20, 60, 100]) {
    if (Math.min(a, b) > 0) continue;
    d = device(off);
    for (let i = 0; i < 4; i++) { read(d, a, b); n++; if (late(d) < 0 && Math.abs(off + a) <= 120) bad.push([off, a, b, late(d)].join('/')); d.wait(22); }
  }
  ok(n + ' reads, one chain on time and the other up to 100 s behind: no limit further away than it is', !bad.length, bad.slice(0, 6).join(' | '));
}

group('E05-12: the last minute is counted in seconds');
{
  const g = file('gram.js'), i = g.indexOf('function left(sec){');
  const left = new Function(g.slice(i, g.indexOf('\n}', i) + 2) + '\nreturn left;')();
  ok('61, 60: minutes', left(61) === '1 min' && left(60) === '1 min');
  ok('59 and 1: seconds, never "0 min"', left(59) === '59 s' && left(1) === '1 s' && left(0.5) === '1 s', left(59));
  ok('0: expired; an hour and a bit as before', left(0) === 'expired' && left(3700) === '1 h 1 min');
}

group('#138 review: GRAM, the button, its words and the last check go by one clock');
{
  const g = file('gram.js');
  const lift = h => { const i = g.indexOf(h); return g.slice(i, g.indexOf('\n}', i) + 2); };
  const last = /if \((Number\(l\.timeout\) - now\(\) < CLAIM_MARGIN \/ 2)\) throw/.exec(g);
  ok('the last check before signing is where this test reads it', !!last);
  const bad = []; let n = 0;
  for (const [name, margin] of [['testnet', 300], ['mainnet', 3600]]) for (const off of [-60, -119, 0, 60, 119]) {
    for (const over of [-61, -60, -30, -1, 0, 1, 30, 60, 61]) {
      const d = device(off); d.read(); d.wait(21); d.read();       // two blocks, 21 s apart
      const end = d.chain() + margin / 2 + over, b = { stage: 'claiming', terraTimeout: end, since: d.C.now() - 600 };
      const env = { now: d.C.now, CLAIM_MARGIN: margin, CHAIN_SKEW: off, canSign: () => true, esc: x => x, human: x => x, CLAIM_FEE_MAX: 1, BAL: null, NET: { chain: 'c' },
        inDoubt: t => d.C.doubt(t - margin / 2), TIME_TEXT: '', chainSkew: async () => 0 };
      const M = new Function(...Object.keys(env), lift('function selfClaimOpen(') + lift('function selfClaimBtn(') + '\nreturn { open: selfClaimOpen, btn: selfClaimBtn, last: l => !(' + last[1] + ') };')(...Object.values(env));
      n++;
      const got = [M.open(end), !!M.btn('x', b), M.last({ timeout: end })];
      if (got.some(x => x !== (over >= 0))) bad.push([name, off, margin / 2 + over, got.join('/')].join(' '));
    }
  }
  // a watch-only wallet has no button, but its guidance waits for the same time (#140 review)
  const wrong = []; let asked = 0, m = 0;
  for (const off of [-119, 0, 119]) for (const over of [-130, -1, 0, 130]) {
    const d = device(off), margin = 3600, end = d.chain() + margin / 2 + over, b = { stage: 'claiming', claimWhy: 'late', terraTimeout: end, since: d.chain() - 600, timeout: end + 86400 };
    const env = { now: d.C.now, CLAIM_MARGIN: margin, canSign: () => false, esc: x => x, human: x => x, CLAIM_FEE_MAX: 1, BAL: null, NET: { chain: 'c', name: 'mainnet' }, UNREAD: new Set(), UNREAD_TEXT: '', relayerUrl: () => '',
      inDoubt: t => d.C.doubt(t - margin / 2), TIME_TEXT: 'CHECKING', chainSkew: async () => { asked++; } };
    const from = g.indexOf('const watchClaimText = '), M = new Function(...Object.keys(env), g.slice(from, g.indexOf('// buys whose', from)) + ['function selfClaimOpen(', 'function lateClaimText(', 'function relayerDownText(', 'function problemOf(', 'function selfClaimBtn('].map(lift).join('') + '\nreturn b => problemOf("x", b) + selfClaimBtn("x", b);')(...Object.values(env));
    m++;
    const before = asked, first = d.C.doubt(end - margin / 2), a = M(b);
    if (first && !(/CHECKING/.test(a) && asked > before && !/watch-only|GRAM/.test(a))) wrong.push('first ' + off + '/' + over + ' ' + a);
    d.C.setSkew(off, d.C.deviceNow(), off);
    const c = M(b);
    if (/CHECKING|<button/.test(c) || /watch-only/.test(c) !== (over >= 0) || !/GRAM comes back/.test(c)) wrong.push(off + '/' + over + ' ' + c);
  }
  ok(m + ' watch-only cases, mainnet, around 1800 s: the time is asked for and said to be checked, then the guidance is there, without a button', !wrong.length && asked > 0, wrong.slice(0, 3).join(' | '));
  ok(n + ' cases, both networks, a device slow and fast: words, button and last check agree, the limit itself included', !bad.length, bad.slice(0, 5).join(' | '));
}

report();
