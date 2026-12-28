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
  ok('Terra 60 s late, Tron on time: not believed, asked again', d.C.setSkew(60, d.C.deviceNow(), 2) === true && d.C.now() === d.chain());
  d.wait(25);
  ok('nor at the second read, further behind', d.C.setSkew(85, d.C.deviceNow(), 2) === true && d.C.now() === d.chain());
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
  ok(n + ' cases, both networks, a device slow and fast: words, button and last check agree, the limit itself included', !bad.length, bad.slice(0, 5).join(' | '));
}

report();
