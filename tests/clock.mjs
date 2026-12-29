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
  let chain = 1000000, slept = 0;
  const D = class extends Date { static now(){ return (chain + off) * 1000; } };
  const C = new Function('Date', 'performance', file('clock.js').replace(/^export /mg, '') + '\nreturn { now, deviceNow, setSkew, noSkew, doubt, unsure, UNSURE_TEXT, alone, ALONE_TEXT, heldText, sawBlock, passed, newRef, setRef, REF_WAIT, REF_TEXT, pageTimer, refless, refLate };')(D, { now: () => (chain - slept) * 1000 });
  return { C, D, timer: { now: () => (chain - slept) * 1000 }, at: s => { chain = 1000000 + s; }, wait: s => { chain += s; }, sleep: s => { chain += s; slept += s; }, set: to => { off = to; }, chain: () => chain, read: (block = chain) => C.setSkew(C.deviceNow() - block, C.deviceNow()) };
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
  d = device(-60); d.read(); d.set(0); d.read(); d.wait(21); d.read();
  ok('the device put right by its owner, Terra alone: it could have slept with a late node, so no limit looks further away', d.C.now() - d.chain() === 60, String(d.C.now() - d.chain()));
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
  d = device(-60); read(d, 0, 0); d.set(0); read(d, 0, null); d.wait(21); read(d, 0, null);
  ok('put right by its owner while Tron is silent: the safe side is kept', late(d) === 60, String(late(d)));
  read(d, 0, 0); d.wait(21); read(d, 0, 0);
  ok('...also when both chains say so twice: they can be late alike (#140 review 5)', late(d) === 60, String(late(d)));
  // #140 review 2: one late read, the other chain silent, does not take back what is known
  for (const [name, second] of [['both chains, then Tron silent', 0], ['Terra alone, as GRAM on mainnet', null]]) for (const [left, need] of [[160, 138], [1810, 1788]]) {
    d = device(-60); const stop = d.chain() + left;
    read(d, 0, second); d.wait(22); read(d, 20, null);
    ok(name + ': 60 s slow, Terra 20 s late 22 s later: ' + need + ' s left, not ' + (need + 20), stop - d.C.now() === need, String(stop - d.C.now()));
  }
  // ...nor a node further and further behind, for a device slow, on time or fast
  const far = [];
  for (const off of [-120, -60, -20, -5, 0, 5, 60, 100]) for (const first of [0, null]) {
    d = device(off); read(d, 0, first);
    for (let i = 1; i <= 40; i++) { d.wait(22); read(d, Math.min(i * 15, 119 - off), null); if (late(d) < 0) far.push([off, first, i, late(d)].join('/')); }
  }
  ok('Terra later and later for a quarter of an hour, Tron silent: no limit moves away', !far.length, far.slice(0, 5).join(' | '));
  // the clock set by hand, or a device that slept (its timer stood still)
  for (const [from, to] of [[60, 0], [0, 60], [-60, 30], [100, 40]]) {
    d = device(from); read(d, 0, 0); d.set(to); read(d, 0, 0); const once = late(d); d.wait(21); read(d, 0, 0);
    ok('the clock set from ' + from + ' to ' + to + ' s off: never late, and right when it was only put right', once >= 0 && late(d) >= 0 && (from < to || to > 0 || late(d) === 0), once + ' ' + late(d));
    d = device(from); read(d, 0, 0); d.set(to); read(d, 50, null);
    ok('...and never late with a Terra node 50 s behind, Tron silent', late(d) >= 0, String(late(d)));
  }
  d = device(60); read(d, 0, 0); d.sleep(3000); read(d, 60, null);
  ok('a device that slept, then a late node: its sleep is not taken for a fast clock', late(d) >= 0, String(late(d)));
  d.wait(5); read(d, 0, 0); d.wait(21); read(d, 0, 0);
  ok('...and not taken for a fast one again on this page: its own time, the safe side', late(d) === 60 && !d.C.unsure(d.chain() + 100), String(late(d)));
  // #140 review 3: the timer stood still while the device slept. The next read
  // settles it when it finds the difference known before, else a second one does
  for (const [name, second] of [['both chains', 0], ['Terra alone', null]]) for (const slept of [3, 20, 600, 7200]) {
    d = device(-60); read(d, 0, second); d.wait(2); d.sleep(slept);
    const lim = d.chain() + 100;
    ok(name + ', a slow device slept ' + slept + ' s: before any read, a limit near is not certain, one far is', d.C.unsure(lim) && !d.C.unsure(lim + 200) && late(d) === 0);
    read(d, 20, null);
    ok('...a late node next: not certain, and no limit further away', (slept < 10 || (d.C.unsure(lim) && d.C.doubt(lim))) && late(d) >= 0, String(late(d)));
    d.wait(3); read(d, 4, null);
    ok('...a node on time: certain again at once, and right', !d.C.unsure(lim) && !d.C.doubt(lim) && late(d) === 0, String(late(d)));
  }
  // #140 review 4: a node late by the same each time settles nothing, however often it is read
  const lag = [];
  for (const off of [-119, -60, -20, 0, 20, 60]) for (const second of [0, null]) for (const slept of [5, 20, 300, 7200]) for (const behind of [12, 20, 45, 60]) {
    if (off + behind > 119) continue;
    d = device(off); read(d, 0, second); d.wait(22); read(d, 0, second); d.wait(2); d.sleep(slept);
    for (let i = 0; i < 12; i++) { read(d, behind, null); if (late(d) < 0) lag.push([off, second, slept, behind, i, late(d)].join('/')); d.wait(i % 3 ? 22 : 301); }
    read(d, 2, null); const back = late(d);
    if (back < 0 || (off <= 0 && back !== 0)) lag.push(['caught up', off, second, slept, behind, back].join('/'));
  }
  ok('after a sleep, twelve reads of a node always as late: no limit moves away, and all is right once it has caught up', !lag.length, lag.slice(0, 6).join(' | '));
  // #140 review 5: the clock put right during the sleep, and both chains late alike
  const both = [];
  for (const off of [-100, -60, -20, 0, 20, 60, 100]) for (const sync of [false, true]) for (const slept of [3, 10, 20, 80, 3600]) for (const [t, u] of [[20, null], [20, 20], [22, 17], [17, 22], [45, 40], [60, 60], [5, 60], [60, 5], [0, 0]]) {
    if (sync && off < 0 ? false : off + t > 119) continue;
    // a sleep as long as the clock was fast, to two seconds: put right, it shows no jump at all, nothing here can tell
    if (sync && Math.abs(slept - off) <= 2) continue;
    d = device(off); read(d, 0, null); d.wait(22); read(d, 0, null); d.wait(2); d.sleep(slept); if (sync) d.set(0);
    for (let i = 0; i < 6; i++) { read(d, t, u); if (late(d) < -10 || (late(d) < 0 && Math.min(t, u === null ? 999 : u) > 10)) both.push([off, sync, slept, t, u, i, late(d)].join('/')); d.wait(30); }
    read(d, 0, null); if (late(d) < 0) both.push(['fresh', off, sync, slept, t, u, late(d)].join('/'));
  }
  ok('a sleep, its clock put right or not, then one or two late chains, read six times: no limit moves away', !both.length, both.length + ' ' + both.slice(0, 6).join(' | '));
  // slept or set, any device, any two nodes late at once: never late while it says it is certain
  const wrong = []; let seenN = 0;
  for (const off of [-119, -60, -20, 0, 20, 60, 119]) for (const [how, to] of [['slept', off], ['set', -90], ['set', -40], ['set', 0], ['set', 40], ['set', 90]]) for (const t of [0, 10, 20, 40, 60]) for (const u of [0, 10, 30, 60, null]) {
    d = device(off); read(d, 0, 0); d.wait(5);
    if (how === 'slept') d.sleep(40); else d.set(to);
    if (Math.abs(to + t) > 120) continue;
    const lim = d.chain() + 100; read(d, t, u); seenN++;
    if (late(d) < 0 && !d.C.unsure(lim)) wrong.push([off, how, to, t, u, late(d)].join('/'));
  }
  ok(seenN + ' first reads after a sleep or a new clock: none says it is certain while a limit looks further away', !wrong.length, wrong.slice(0, 6).join(' | '));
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

group('#148 review: GRAM, a button drawn before the limit and pressed at it');
{
  const g = file('gram.js'), lift = h => { const i = g.indexOf(h); return g.slice(i, g.indexOf('\n}', i) + 2); };
  for (const [margin, left, opens] of [[3600, 1801, true], [3600, 1800, false], [3600, 1700, false], [300, 151, true], [300, 150, false]]) {
    let sheets = 0, drawn = 0, why = '';
    const env = { now: () => 1000, CLAIM_MARGIN: margin, CLAIM_FEE_MAX: 1, human: String, NET: { htlc: 'h' }, addrOf: () => 'me', drawBuys: () => { drawn++; }, lateClaimText: (b, t) => 'LATE ' + t, say: () => {}, buzz: () => {}, drawTakes: () => {}, load: () => {},
      buys: () => ({ x: { terraLockId: 7, terraTimeout: 1000 + left, secret: 's', lunc: '1' } }), consent: async () => { sheets++; throw new Error('cancelled'); } };
    const M = new Function(...Object.keys(env), lift('function selfClaimOpen(') + lift('async function selfClaim(id)') + '\nreturn selfClaim;')(...Object.values(env));
    try { await M('x'); } catch (e) { why = e.message; }
    ok('margin ' + margin + ', ' + left + ' s left: ' + (opens ? 'the sheet opens' : 'no sheet, no PIN: the list is drawn again and it says why'), opens ? sheets === 1 : !sheets && drawn === 1 && why === 'LATE ' + (1000 + left), sheets + ' ' + drawn + ' ' + why);
  }
}

group('#138 review: GRAM, the button, its words and the last check go by one clock');
{
  const g = file('gram.js');
  const lift = h => { const i = g.indexOf(h); return g.slice(i, g.indexOf('\n}', i) + 2); };
  const last = /if \((Number\(l\.timeout\) - now\(\) <= CLAIM_MARGIN \/ 2)\) throw/.exec(g);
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
      if (got.some(x => x !== (over > 0))) bad.push([name, off, margin / 2 + over, got.join('/')].join(' '));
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
    if (/CHECKING|<button/.test(c) || /watch-only/.test(c) !== (over > 0) || !/GRAM comes back/.test(c)) wrong.push(off + '/' + over + ' ' + c);
  }
  ok(m + ' watch-only cases, mainnet, around 1800 s: the time is asked for and said to be checked, then the guidance is there, without a button', !wrong.length && asked > 0, wrong.slice(0, 3).join(' | '));
  ok(n + ' cases, both networks, a device slow and fast: words, button and last check agree, the limit itself included', !bad.length, bad.slice(0, 5).join(' | '));
}

group('#140 review 2: the last check before the secret is published, GRAM and USDT, from the reads to the signature');
{
  const g = file('gram.js'), tb = file('tron-buy.js'), TX = await import('../assets/js/tron-tx.js');
  const cut = (src, h) => { const i = src.indexOf(h); if (i < 0) throw new Error('not found: ' + h); return src.slice(i, src.indexOf('\n}', i) + 2); };
  const readers = ['async function readRef(', 'function heldBy(', 'async function tronSkew(', 'async function tonSkew(', 'function chainSkew(', 'async function readSkew(', 'async function blockSkew(', 'async function clockProblem('].map(h => cut(g, h)).join('\n') + '\n' + ['const TIME_UNREAD =', 'const clockHeld ='].map(h => g.slice(g.indexOf(h), g.indexOf('\n', g.indexOf(h)))).join('\n');
  // the device `off` seconds from the chains; `lag`: how old the block each one serves is, null when it does not answer
  // `asleep`: seconds of the time the sheet is open that the device sleeps, its timer stopped
  const attempt = async (coin, off, margin, left, tron, opened, last, asleep = 0, inFee = 0, retry = null, sync = null, twice = false, feeSync = null, feeLag = null) => {
    let pause = 22;
    const d = device(off), end = d.chain() + left, sent = [], asks = []; let lag = opened, said = '';
    const lock = { status: 'open', timeout: end, amount: '1', recipient: 'me' };
    const iso = age => new Date((d.chain() - age) * 1000).toISOString();
    const D = class extends Date { static now(){ return d.C.deviceNow() * 1000; } };
    const env = {
      ...d.C, Date: D, CLOCK_TOL: 120, document: { dispatchEvent(){} }, CustomEvent: class {},
      crypto: globalThis.crypto, NET: { worker: 'worker', lcd: 'lcd', htlc: 'h', chain: 'c', tonApi: 'ton', tron: tron ? { api: 'tron' } : undefined },
      getJSON: async () => { if (lag.terra === null) throw new Error('down'); return { block: { header: { time: iso(lag.terra) } } }; },
      // the second chain: Tron, or TON where there is no Tron to ask, for a claim in a GRAM deal
      // the offers service's clock (issue 143): `ref`, how far behind it is, null when it does not
      // answer; `took`, how long it takes; `kept`, an answer to another question
      fetch: async u => { if (/^worker\/time\?n=/.test(u)) { asks.push(end - d.chain()); if (lag.ref === null) throw new Error('down'); const at = d.chain() - (lag.ref || 0); d.wait(lag.took || 0); return { ok: !lag.status, json: async () => ({ n: lag.kept ? 'ab'.repeat(12) : u.split('n=')[1], time_ms: at * 1000 }) }; }
        if (lag.tron === null) throw new Error('down'); if (/getAddressInformation/.test(u)) { return { status: 200, json: async () => ({ result: { sync_utime: d.chain() - lag.tron } }) }; } return { json: async () => ({ block_header: { raw_data: { timestamp: (d.chain() - lag.tron) * 1000 } } }) }; },
      AbortController, setTimeout, clearTimeout,
      CLAIM_MARGIN: margin, CLAIM_FEE_MAX: 1000, human: String, amt: String, short: String, addrOf: () => 'me', canSign: () => true,
      terraLockRead: async () => lock, saveBuy(){}, watchBuys(){}, drawBuys(){}, claimLeft: () => 1, lateClaimText: () => '',
      buys: () => ({ x: { terraLockId: 1, secret: 's', lunc: '1', terraTimeout: end } }), buysOf: () => ({ x: { terraLockId: 1, secret: 's', lunc: '1', terraTimeout: end, stage: 'claiming', since: d.C.deviceNow() - 9999 } }),
      TX,
      say: (w, t) => { said = t; },
      // the check at the press is tested on its own below; here the last one before the signature is
      selfClaimOpen: () => true, lateClaimText: () => 'LATE',
      sendSwap: async (...a) => { if (inFee < 0) d.wait(-inFee); else d.sleep(inFee); if (feeSync !== null) d.set(feeSync); if (feeLag) lag = feeLag; const check = a[7]; if (check) await check(); sent.push(end - d.chain()); return { hash: 'H'.repeat(20), wait: async () => ({}) }; },
      consent: async (t, r, doc, act) => { d.wait(Math.max(2, pause - asleep)); d.sleep(asleep); if (sync !== null) d.set(sync); lag = last; try { await act('m', () => {}); } catch (e) { said = e.message; throw e; } },
    };
    let first = null;
    const own = coin === 'GRAM' ? cut(g, 'async function selfClaim(id)') : cut(tb, 'async function selfClaim(me, id, btn)');
    const M = new Function(...Object.keys(env), 'let CHAIN_SKEW = null, CHAIN_SKEW_AT = 0, CHAIN_SKEW_FOR = 300, CHAIN_READ = null;\n' + readers + '\n' + own + '\nreturn { chainSkew, selfClaim };')(...Object.values(env));
    await M.chainSkew();
    if (twice) { d.wait(22); await M.chainSkew(); }
    const go = async () => { said = ''; try { if (coin === 'GRAM') await M.selfClaim('x'); else await M.selfClaim('me', 'x', {}); } catch (e) {} };
    await go();
    if (!retry) return { sent, said, asks };
    // #140 review 4: tried again as the message says, on the same page. The button goes by claimLeft's rule
    first = { sent: sent.length, said };
    d.wait(30); lag = retry; await M.chainSkew();
    const button = end - d.C.now() >= margin / 2 && !d.C.doubt(end - margin / 2), real = end - d.chain();
    asleep = 0; pause = 2; last = retry; await go();
    return { sent, said, first, button, real };
  };
  const HELD = /too close|not certain yet|second chain|offers service/, ONE = /could not be confirmed by a second chain/;
  ok('selfClaimProblems still refuses under half the margin', TX.selfClaimProblems({ l: { status: 'open', timeout: 1149, recipient: 'me', amount: '1' }, b: { lunc: '1' }, me: 'me', now: 1000, claimMargin: 300, canSign: true }).some(x => /close|left|end|time/.test(x)));
  const now = { terra: 0, tron: 0 }, late = { terra: 20, tron: null }, both = { terra: 20, tron: 19 };
  // USDT is only there with Tron
  for (const [coin, tron] of [['GRAM', true], ['GRAM', false], ['USDT', true]]) for (const [net, margin] of [['testnet', 300], ['mainnet', 3600]]) {
    const need = margin / 2, name = coin + ', ' + net + ', ' + (tron ? 'Tron read' : 'TON read for the claim');
    let r = await attempt(coin, -60, margin, need + 10, tron, now, late);
    ok(name + ': ' + (need - 12) + ' s left, Terra late, a device 60 s slow: nothing is sent', !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 25, tron, now, both);
    ok(name + ': ' + (need + 3) + ' s left: the claim goes', r.sent.length === 1, JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 25, tron, now, late);
    ok(name + ': the same with no second chain: held, and it says why', !r.sent.length && ONE.test(r.said), JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 180, tron, now, late);
    ok(name + ': no second chain, ' + (need + 158) + ' s left: the claim goes', r.sent.length === 1, JSON.stringify(r));
    // issue 141: the sleep and the clock's change cancel out, and Terra is late by as much
    for (const [from, to] of [[20, 0], [60, 40], [0, -20], [-20, -40]]) for (const [slept, back] of [[20, 20]]) for (const seen of [true, false]) {
      const w = name + ', ' + from + ' s off then ' + to + ', asleep ' + slept + ' s, Terra ' + back + ' s late' + (seen ? '' : ', second chain never read');
      const first = seen ? now : { terra: 0, tron: null };
      r = await attempt(coin, from, margin, need + 32, tron, first, { terra: back, tron: null }, slept, 0, null, to, true);
      ok(w + ': ' + (need - 12) + ' s left, no second chain: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
      r = await attempt(coin, from, margin, need + 32, tron, first, { terra: back, tron: 2 }, slept, 0, null, to, true);
      ok(w + ', the second one read: nothing is sent either', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
      r = await attempt(coin, from, margin, need + 82, tron, first, { terra: back, tron: 2 }, slept, 0, null, to, true);
      ok(w + ', ' + (need + 38) + ' s left: the two do not agree, held, with the time left to try again', !r.sent.length && ONE.test(r.said) && /Try again now: about \d+ s left/.test(r.said), JSON.stringify(r));
      r = await attempt(coin, from, margin, need + 82, tron, first, { terra: 4, tron: 2 }, slept, 0, null, to, true);
      ok(w + ', and both chains on time: the claim goes', r.sent.length === 1, JSON.stringify(r));
      // #142 review: the second chain further behind than Terra
      for (const u of [40, 60, 90]) {
        r = await attempt(coin, from, margin, need + 32, tron, first, { terra: back, tron: u }, slept, 0, null, to, true);
        ok(w + ', the second one ' + u + ' s: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
      }
    }
    // #142 review: the same while the fee is worked out, both chains on time all along
    for (const [from, to] of [[20, 0], [60, 40], [0, -20]]) {
      r = await attempt(coin, from, margin, need + 52, tron, now, now, 0, 20, null, null, true, to);
      ok(name + ', ' + from + ' s off then ' + to + ', asleep 20 s while the fee is worked out, ' + (need - 12) + ' s left after it: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
      r = await attempt(coin, from, margin, need + 82, tron, now, now, 0, 20, null, null, true, to);
      ok(name + ', ...' + (need + 18) + ' s left after it: the claim goes', r.sent.length === 1, JSON.stringify(r));
    }
    // issue 143: both chains late from the first read on, and agreeing. No sleep, no change of the clock
    for (const [off, terra, other, left] of [[0, 20, 35, -12], [-10, 6, 4, -3], [0, 60, 60, -1], [0, 14, 14, -12], [-100, 30, 20, -5]]) {
      const l = { terra, tron: other }, w = name + ', issue 143: a device ' + off + ' s off, blocks ' + terra + ' and ' + other + ' s old, ' + (need + left) + ' s left';
      r = await attempt(coin, off, margin, need + left + 22, tron, l, l);
      ok(w + ': nothing is sent', !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
      r = await attempt(coin, off, margin, need + left + 22, tron, l, Object.assign({ ref: null }, l));
      ok(w + ', the service does not answer: held', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
      r = await attempt(coin, off, margin, need + left + 22, tron, l, Object.assign({ kept: true }, l));
      ok(w + ', an answer kept from before: held', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    }
    {
      const good = { terra: 2, tron: 1 };
      r = await attempt(coin, 0, margin, need + 50, tron, good, good);
      ok(name + ', issue 143: all on time, ' + (need + 28) + ' s left: the claim goes, the service asked before the fee and before the signature', r.sent.length === 1 && r.asks.length === 2, JSON.stringify(r));
      for (const [what, bad] of [['does not answer', { ref: null }], ['answers another question', { kept: true }], ['is behind the blocks', { ref: 30 }], ['takes 6 s', { took: 6 }], ['takes 4.5 s', { took: 4.5 }], ['answers with an error that carries the word and a time', { status: 500 }]]) {
        r = await attempt(coin, 0, margin, need + 70, tron, good, Object.assign({}, good, bad));
        ok(name + ', ...the service ' + what + ': held, and it says why', !r.sent.length && /could not be confirmed by the offers service\. Nothing was signed\. Try again now: about/.test(r.said), JSON.stringify(r));
      }
      // #147 review: how far the limit looks does not decide whether the service is asked. A
      // device 20 s slow and both chains 140 s late: 136 s and 135 s to go, as the page sees it
      const stale = { terra: 140, tron: 140 };
      for (const open of [18, 17]) {
        const w = name + ', #147 review: a device 20 s slow, both chains 140 s late, ' + (need + open - 22) + ' s left at the signature';
        r = await attempt(coin, -20, margin, need + open, tron, stale, stale);
        ok(w + ': the service is asked, nothing is sent', !r.sent.length && r.asks.length === 1 && /too close/.test(r.said), JSON.stringify(r));
        r = await attempt(coin, -20, margin, need + open, tron, stale, Object.assign({ ref: null }, stale));
        ok(w + ', the service does not answer: held', !r.sent.length && /offers service/.test(r.said), JSON.stringify(r));
      }
      const early = [];
      for (const off of [-119, -60, -20, 0]) for (const age of [0, 60, 120, 139]) for (let open = -10; open <= 21; open++) {
        if (age + off > 120) continue;
        const l = { terra: age, tron: age };
        r = await attempt(coin, off, margin, need + open, tron, l, l);
        if (r.sent.length) early.push([off, age, open].join('/'));
      }
      ok(name + ', ...every second around the limit, devices slow and chains late: never sent under it', !early.length, early.slice(0, 4).join(' | '));
      r = await attempt(coin, 0, margin, need + 3500, tron, good, Object.assign({ ref: null }, good));
      ok(name + ', ...no answer, under an hour to the limit: held', !r.sent.length && /offers service/.test(r.said), JSON.stringify(r));
      r = await attempt(coin, 0, margin, need + 3700, tron, good, Object.assign({ ref: null }, good));
      ok(name + ', ...no answer, more than an hour to the limit: asked twice, and the claim goes', r.sent.length === 1 && r.asks.length === 2, JSON.stringify(r));
      // #147 review 2: what the service said earlier in the attempt still counts at its end
      for (const [what, bad] of [['2 s behind', { ref: 2 }], ['silent', { ref: null }]]) {
        r = await attempt(coin, -10, margin, need + 23, tron, { terra: 6, tron: 4 }, { terra: 6, tron: 4 }, 0, 2, null, null, false, null, Object.assign({ terra: 6, tron: 4 }, bad));
        ok(name + ', #147 review 2: ' + (need + 1) + ' s left at the first check, the fee takes 2 s, the second answer is ' + what + ': nothing is sent', !r.sent.length && r.asks.length === 2 && HELD.test(r.said), JSON.stringify(r));
      }
      // the same awake: the fee worked out in two seconds the page counts
      for (const bad of [{ ref: 2 }, { ref: 3 }, { ref: null }]) {
        r = await attempt(coin, -10, margin, need + 23, tron, { terra: 6, tron: 4 }, { terra: 6, tron: 4 }, 0, -2, null, null, false, null, Object.assign({ terra: 6, tron: 4 }, bad));
        ok(name + ', ...the same awake, the second answer ' + (bad.ref === null ? 'missing' : bad.ref + ' s behind') + ': nothing is sent', !r.sent.length && r.asks.length === 2 && r.asks[1] === need - 1 && HELD.test(r.said), JSON.stringify(r));
      }
      r = await attempt(coin, -10, margin, need + 3621, tron, { terra: 6, tron: 4 }, { terra: 6, tron: 4 }, 0, 0, null, null, false, null, { terra: 6, tron: 4, ref: null });
      ok(name + ', ...' + (need + 3599) + ' s left by the first answer, more by the page, the second answer missing: held', !r.sent.length && /offers service/.test(r.said), JSON.stringify(r));
      // the way without the service wants two chains that agree, however far the limit looks
      for (const [what, other] of [['silent', null], ['on time', 0]]) {
        const far = { terra: 3620, tron: other, ref: null };
        r = await attempt(coin, -3620, margin, need + 21, tron, far, far);
        ok(name + ', ...the service down, the device and Terra 3,620 s behind, the second chain ' + what + ': nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
      }
      r = await attempt(coin, 0, margin, need + 9000, tron, good, { terra: 2, tron: null, ref: null });
      ok(name + ', ...hours left, the service down and one chain only: held', !r.sent.length && /offers service/.test(r.said), JSON.stringify(r));
      r = await attempt(coin, 0, margin, need + 3601 + 22, tron, good, Object.assign({}, good, { ref: null }));
      ok(name + ', ...the service down, ' + (need + 3601) + ' s left, two chains agree: the claim goes', r.sent.length === 1 && r.asks.length === 2, JSON.stringify(r));
      // a slow first answer and a quick second one are no contradiction
      r = await attempt(coin, 0, margin, need + 60, tron, good, Object.assign({ took: 3 }, good), 0, 0, null, null, false, null, good);
      ok(name + ', ...a first answer in 3 s, a second at once: the claim goes', r.sent.length === 1, JSON.stringify(r));
      r = await attempt(coin, 0, margin, need + 3700, tron, good, good);
      ok(name + ', ...answered, more than an hour to the limit: the claim goes', r.sent.length === 1 && r.asks.length === 2, JSON.stringify(r));
      r = await attempt(coin, 0, margin, need + 25, tron, good, Object.assign({ took: 3 }, good));
      ok(name + ', ...the time of its answer counts: 3 s left when asked, 3 s to answer: nothing is sent', !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
      r = await attempt(coin, 0, margin, need + 50, tron, good, good, 0, 0, null, null, false, null, { terra: 2, tron: 1, ref: null });
      ok(name + ', ...lost while the fee is worked out: held', !r.sent.length && /offers service/.test(r.said) && r.asks.length === 2, JSON.stringify(r));
      // the sleep of #142 with both chains late by as much: 20 s asleep, the clock set back by 20 s
      r = await attempt(coin, 20, margin, need + 10, tron, now, { terra: 20, tron: 35 }, 20, 0, null, 0, true);
      ok(name + ', ...the sleep hidden by the clock and by both chains: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    }
    // blocks a few seconds apart are no contradiction, more is one
    for (const [t, u] of [[0, 12], [12, 0], [6, 2]]) {
      r = await attempt(coin, 0, margin, need + 40, tron, now, { terra: t, tron: u });
      ok(name + ', awake, blocks ' + t + ' and ' + u + ' s old: the claim goes', r.sent.length === 1, JSON.stringify(r));
    }
    for (const [t, u] of [[0, 25], [25, 0]]) {
      r = await attempt(coin, 0, margin, need + 40, tron, now, { terra: t, tron: u });
      ok(name + ', awake, blocks ' + t + ' and ' + u + ' s old: held', !r.sent.length && ONE.test(r.said), JSON.stringify(r));
    }
    // #142 review 2: a device slower than two minutes. The block the time is not taken
    // from does not confirm it: Terra 12 s behind, the second chain on time
    for (const off of [-121, -125, -131]) {
      r = await attempt(coin, off, margin, need + 19, tron, { terra: 12, tron: 0 }, { terra: 12, tron: 0 });
      ok(name + ', a device ' + -off + ' s slow, Terra 12 s behind, ' + (need - 3) + ' s left: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    }
    for (const off of [-120, -119, 100]) {
      r = await attempt(coin, off, margin, need + 40, tron, { terra: 12, tron: 0 }, { terra: 12, tron: 0 });
      ok(name + ', ' + off + ' s off, ' + (need + 18) + ' s left: the claim goes', r.sent.length === 1, JSON.stringify(r));
      r = await attempt(coin, off, margin, need + 19, tron, { terra: 12, tron: 0 }, { terra: 12, tron: 0 });
      ok(name + ', ' + off + ' s off, ' + (need - 3) + ' s left: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    }
    const slow = [];
    for (let off = -150; off <= 150; off += 5) for (const t of [0, 5, 14]) for (const u of [0, 9]) for (const left of [need + 21, need + 12]) {
      r = await attempt(coin, off, margin, left, tron, { terra: t, tron: u }, { terra: t, tron: u });
      if (r.sent.length && !(t && u)) slow.push([off, t, u, left].join('/'));
    }
    ok(name + ': devices from 150 s slow to 150 s fast, one chain on time: never sent under the limit', !slow.length, slow.slice(0, 4).join(' | '));
    // Terra gone for the second read: tried again now, with the time there is
    r = await attempt(coin, 0, margin, need + 30, tron, now, now, 0, 0, null, null, false, null, { terra: null, tron: 0 });
    ok(name + ', Terra not answering after the fee, 8 s left: nothing is sent, and no minute to wait', !r.sent.length && /time could not be read\. Nothing was signed\. Try again now: about [78] s left/.test(r.said), JSON.stringify(r));
    const bad = [];
    for (const off of [-119, -60, -20, 0, 20, 60, 100]) for (const t of [0, 10, 20, 40]) for (const u of [0, 30, null]) for (const left of [need + 1, need + 10, need + 21]) {
      r = await attempt(coin, off, margin, left, tron, now, { terra: Math.min(t, 119 - off), tron: u });
      if (r.sent.length || !HELD.test(r.said)) bad.push([off, t, u, left, r.said].join('/'));
    }
    // #140 review 3: the same with the device asleep for 20 of the 22 seconds
    r = await attempt(coin, -60, margin, need + 10, tron, now, late, 20);
    ok(name + ', slept 20 s: ' + (need - 12) + ' s left, Terra late: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 25, tron, now, late, 20);
    ok(name + ', slept, ' + (need + 3) + ' s left, Terra late: held, and it says why', !r.sent.length && /slept.*not certain yet/.test(r.said), JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 25, tron, now, { terra: 2, tron: 2 }, 20);
    ok(name + ', slept, ' + (need + 3) + ' s left, a node on time: the claim goes', r.sent.length === 1, JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 400, tron, now, late, 20);
    ok(name + ', slept, ' + (need + 378) + ' s left, Terra late: the claim goes', r.sent.length === 1, JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 60, tron, now, now, 0, 45);
    ok(name + ', asleep while the fee is worked out, past the limit after it: nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    // #140 review 4: and the second try, half a minute later, Terra still 20 s behind
    r = await attempt(coin, -60, margin, need + 42, tron, now, late, 20, 0, late);
    ok(name + ', slept, tried again with ' + (need - 12) + ' s left, Terra as late: no button, nothing is sent', r.first.sent === 0 && /not certain yet/.test(r.first.said) && !r.button && !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 42, tron, now, late, 20, 0, { terra: 0, tron: null });
    ok(name + ', ...or caught up: refused too', !r.button && !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 60, tron, now, late, 20, 0, { terra: 0, tron: 0 });
    ok(name + ', ...with ' + (need + 6) + ' s left and a node on time: the second try goes', r.first.sent === 0 && r.button && r.sent.length === 1, JSON.stringify(r));
    r = await attempt(coin, -60, margin, need + 60, tron, now, late, 20, 0, both);
    ok(name + ', ...with ' + (need + 6) + ' s left and the node as late: it goes as well, the time is known', r.button && r.sent.length === 1, JSON.stringify(r));
    // #140 review 5: 20 s fast, its clock put right during 80 s of sleep, Terra 20 s late on waking
    r = await attempt(coin, 20, margin, need + 70 + 22, tron, now, late, 80, 0, null, 0, true);
    ok(name + ', a fast clock put right during the sleep, Terra late: ' + (need - 12) + ' s left, nothing is sent', !r.sent.length && HELD.test(r.said), JSON.stringify(r));
    r = await attempt(coin, 20, margin, need + 70 + 22, tron, now, { terra: 0, tron: null }, 80, 0, null, 0, true);
    ok(name + ', ...a node on time: refused too', !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
    // both chains late alike, at the first try and at the second
    for (const [t, u] of [[22, 17], [20, 20]]) {
      const two = { terra: t, tron: u };
      r = await attempt(coin, 0, margin, need + 42, tron, now, two, 20, 0, two);
      ok(name + ', slept, Terra ' + t + ' and Tron ' + u + ' s late twice: no button at ' + (need - 10) + ' s, nothing sent at ' + (need - 12), r.first.sent === 0 && !r.button && !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
      for (const ok1 of [{ terra: 0, tron: u }, { terra: t, tron: 0 }]) {
        r = await attempt(coin, 0, margin, need + 42, tron, now, two, 20, 0, ok1);
        ok(name + ', ...one of them caught up: refused too', !r.button && !r.sent.length && /too close/.test(r.said), JSON.stringify(r));
        r = await attempt(coin, 0, margin, need + 60, tron, now, two, 20, 0, ok1);
        ok(name + ', ...and with ' + (need + 6) + ' s left the two do not agree: held', r.button && !r.sent.length && ONE.test(r.said), JSON.stringify(r));
      }
      r = await attempt(coin, 0, margin, need + 60, tron, now, two, 20, 0, { terra: 2, tron: 0 });
      ok(name + ', ...both caught up, ' + (need + 6) + ' s left: it goes', r.button && r.sent.length === 1, JSON.stringify(r));
    }
    for (const off of [-119, -60, -20, 0, 20, 60, 100]) for (const t of [0, 10, 20, 40]) for (const u of [0, 30, null]) for (const left of [need + 1, need + 10, need + 21]) {
      r = await attempt(coin, off, margin, left, tron, now, { terra: Math.min(t, 119 - off), tron: u }, 20);
      if (r.sent.length || !HELD.test(r.said)) bad.push(['slept', off, t, u, left, r.said].join('/'));
    }
    ok(name + ': 504 pairs of reads, awake and slept, always under the limit at the signature: none is sent', !bad.length, bad.slice(0, 4).join(' | '));
  }
}

group('#140 review 6: a refund is offered and sent only once a block proves the lock is over, GRAM and USDT');
{
  const g = file('gram.js'), tb = file('tron-buy.js');
  const cut = (src, h) => { const i = src.indexOf(h); if (i < 0) throw new Error('not found: ' + h); return src.slice(i, src.indexOf('\n}', i) + 2); };
  const row = (src, h) => { const i = src.indexOf(h); if (i < 0) throw new Error('not found: ' + h); return src.slice(i, src.indexOf('\n', i)); };
  const gram = ['async function tronSkew(', 'async function tonSkew(', 'function chainSkew(', 'async function readSkew(', 'async function blockSkew(', 'function lockOver(', 'async function askTime(', 'async function tonTime(', 'async function provenOver(', 'function refundBtn(', 'function buyLine(', 'async function onRefund('].map(h => cut(g, h)).join('\n');
  const usdt = row(tb, 'const refundOver =') + '\n' + cut(tb, 'async function lockEnded(') + '\n' + cut(tb, 'async function refund(');
  // a purchase nobody answered. age: how old the block each chain serves is, null when it does not answer
  const deal = (off, tron, limit) => {
    const d = device(off), sent = [], said = [], drawn = [], asked = []; const age = { terra: 0, tron: 0, ton: null };
    const rec = { x: { stage: 'unanswered', timeout: limit(d), created: 0, terms: { timeout: limit(d), refund_to: 'T' } } };
    const w = { address: 'T', name: 'TronLink' };
    const env = {
      ...d.C, Date: d.D, performance: d.timer, document: { dispatchEvent(){ drawn.push(1); } }, CustomEvent: class {}, AbortController, setTimeout, clearTimeout,
      NET: { lcd: 'lcd', tonApi: 'ton', tron: tron ? { api: 'tron' } : undefined },
      getJSON: async () => { if (age.terra === null) throw new Error('down'); return { block: { header: { time: new Date((d.chain() - age.terra) * 1000).toISOString() } } }; },
      fetch: async u => { if (u === 'ton/sendBoc') { sent.push(d.chain()); return { json: async () => ({ ok: true }) }; } if (age.tron === null) throw new Error('down'); return { json: async () => ({ block_header: { raw_data: { timestamp: (d.chain() - age.tron) * 1000 } } }) }; },
      readLock: async (_, id) => { asked.push(id); if (age.each) return age.each(id); if (age.ton === null) throw new Error('down'); return { chainTime: d.chain() - age.ton }; },
      TIME_TEXT: 'CHECKING', POLICY: null, KEEP_OPEN: '', esc: String, left: s => s + ' s', refundMessage: String, short: String, buys: () => rec, buysOf: () => rec, addrOf: () => 'me',
      saveBuyOf: (me, id, x) => Object.assign(rec.x, x), drawBuys(){}, watchBuys(){}, say: (_, m) => { if (m) said.push(m); },
      TW: { current: () => w }, ASKED: new Map(), asking: () => false, alive: () => true, holdRefund: async () => ({ lost: () => false, release(){} }), endOf: async () => 'open', closing: () => null, OVER: [], LOCKED: '', ELSEWHERE: '', CONFIRMS: '', CLOSED: '', BACK_OR: () => 'closed',
      TX: { SIG: {}, encodeTerms: async () => '' }, htlcOf: () => 'h', REFUND_LIMIT: 1, refundAgain: () => ({}),
      call: async (_, o, keep) => { o.ready(0); sent.push(d.chain()); keep('tx', {}); },
    };
    const M = new Function(...Object.keys(env), 'let CHAIN_SKEW = null, CHAIN_SKEW_AT = 0, CHAIN_SKEW_FOR = 300, CHAIN_READ = null, PAST_ASKED = null, LOCKS = 0;\n' + row(g, 'const NOT_OVER =') + '\n' + row(g, 'const PENDING =') + '\n' + gram + '\n' + usdt
      + '\nreturn { lockOver, chainSkew, refundBtn, buyLine, onRefund, refundOver, refund, lockEnded };')(...Object.values(env));
    const btn = { dataset: { id: 'x' }, disabled: false };
    return { d, age, rec, asked, sent, said, drawn, M,
      shown: coin => (coin === 'GRAM' ? /<button/.test(M.refundBtn('x', rec.x)) : M.refundOver(rec.x)),
      // pressed whatever the screen shows: a list drawn before, a second window
      press: coin => (coin === 'GRAM' ? M.onRefund({ target: { closest: () => btn } }) : M.refund('me', 'x', btn, 'T')) };
  };
  // the steps of the review: the difference known, 300 s asleep, two reads 25 s apart; the lock ends `left` seconds after
  const slept = async (coin, off, tron, left, clock) => {
    const D = deal(off, tron, d => d.chain() + 25 + 300 + 25 + left), { d, M } = D;
    await M.chainSkew(true); d.wait(25); await M.chainSkew(true);
    d.sleep(300); if (clock !== null) d.set(clock);
    await M.chainSkew(true); d.wait(25); await M.chainSkew(true);
    return D;
  };
  for (const coin of ['GRAM', 'USDT']) for (const tron of [true, false]) {
    const early = [], missed = [];
    for (const off of [60, 100, 0, -60, -110]) for (const clock of [null, 0, 60, -60]) for (const left of [90, 30, 1, 0, -1, -60]) {
      const D = await slept(coin, off, tron, left, clock), shown = D.shown(coin), what = [off, clock, left].join('/');
      await D.press(coin);
      if (left > 0 && (shown || D.sent.length || !/not ended yet/.test(D.said.join()))) early.push(what + ' ' + shown + D.sent.length + D.said);
      if (left <= 0 && (!shown || D.sent.length !== 1 || D.rec.x.stage !== 'refunding')) missed.push(what + ' ' + shown + D.sent.length + D.said);
    }
    const name = coin + ', ' + (tron ? 'both chains read' : 'Terra alone');
    ok(name + ': 90, 30 and 1 s before the end: no button, and nothing reaches the wallet or TON', !early.length, early.slice(0, 4).join(' | '));
    ok(name + ': at the end, 1 and 60 s after: the button is there and the refund goes', !missed.length, missed.slice(0, 4).join(' | '));
  }
  // chains that are late, or silent, never open it early, and it opens once one of them has got there
  for (const coin of ['GRAM', 'USDT']) {
    const early = [], stuck = [];
    for (const off of [-119, -60, 0, 60, 119, 600, -600]) for (const terra of [0, 20, 90, null]) for (const tron of [0, 20, 90, null]) {
      const D = deal(off, true, d => d.chain() + 100), { d, age, M } = D, what = [off, terra, tron].join('/');
      Object.assign(age, { terra, tron });
      for (let i = 0; i < 12; i++) {
        try { await M.chainSkew(true); } catch (e) {}
        if (i === 4) d.sleep(7);
        await D.press(coin);
        if (D.sent.length && D.sent[0] < D.rec.x.terms.timeout) early.push(what);
        if (D.sent.length) break;
        d.wait(9);
      }
      if (!D.sent.length) { Object.assign(age, { terra: 0, tron: 0 }); d.wait(400); await D.press(coin); if (!D.sent.length) await D.press(coin); if (D.sent.length !== 1) stuck.push(what); }
    }
    ok(coin + ': a late or silent chain never opens a refund early', !early.length, early.slice(0, 4).join(' | '));
    ok(coin + ': and it goes once a chain has got there, whatever the device says', !stuck.length, stuck.slice(0, 4).join(' | '));
  }
  // what the screen says between the two, and who asks for the time
  {
    const D = await slept('GRAM', 60, false, 30, null), { d, M } = D;
    ok('30 s before, the page 30 s past it: the time is being checked, not "now"', /CHECKING/.test(M.buyLine(D.rec.x)) && !/now\./.test(M.buyLine(D.rec.x)), M.buyLine(D.rec.x));
    D.age.terra = null; d.sleep(40);
    ok('asleep past the end: no button before a new block', !D.shown('GRAM'));
    d.wait(10); D.age.terra = 0; D.drawn.length = 0; D.shown('GRAM'); await new Promise(r => setTimeout(r, 5));
    ok('...it is asked for by the screen itself, which is drawn again with the button', D.drawn.length > 0 && D.shown('GRAM') && /come back now/.test(M.buyLine(D.rec.x)));
  }
  {
    const D = deal(0, false, d => d.chain() - 5); D.age.terra = null; D.age.ton = 3;
    await D.press('GRAM');
    ok('GRAM, Terra not answering: TON\u2019s own time proves the end', D.sent.length === 1, D.said.join());
    const E = deal(0, false, d => d.chain() + 5); E.age.terra = null; E.age.ton = 3;
    await E.press('GRAM');
    ok('...and only the end', !E.sent.length && /not ended yet/.test(E.said.join()), E.said.join());
  }
  // #140 review 7: Terra down, several purchases past their end, one whose TON lock cannot be read
  const tick = () => new Promise(r => setTimeout(r, 2));
  for (const [how, fail] of [['its read fails', () => { throw new Error('down'); }], ['its read gives no time', () => ({ state: 'none' })]]) for (const newest of [true, false]) for (const extra of [false, true]) {
    const D = deal(0, false, d => d.chain() + 1e6), { d, M, age } = D, dead = extra ? ['A', 'C'] : ['A'];
    age.terra = null; age.each = id => (dead.includes(id) ? fail() : { chainTime: d.chain() - 3 });
    const over = { A: d.chain() - 10, C: d.chain() - 50, B: d.chain() - 100 }, list = (newest ? [...dead, 'B'] : ['B', ...dead]).map(id => [id, { stage: 'unanswered', timeout: over[id] }]);
    let at = null, most = 0;
    for (let i = 0; i < 7; i++) {
      const before = D.asked.length;
      // the home card and a sale ask as well, without a TON lock of their own
      if (extra) M.lockOver(over.A);
      const html = list.map(([id, b]) => M.refundBtn(id, b));
      await tick(); most = Math.max(most, D.asked.length - before);
      if (at === null && /<button/.test(html[list.findIndex(([id]) => id === 'B')])) at = i;
      d.wait(10);
    }
    ok(how + ', ' + (newest ? 'drawn first' : 'drawn last') + (extra ? ', another like it' : '') + ': the readable one gives the time, its button is there by the ' + (dead.length + 2) + 'th look, one read at a time',
      at !== null && at <= dead.length + 1 && most <= 1 && D.asked.includes('B'), at + ' ' + most + ' ' + D.asked);
  }
  {
    const D = deal(0, false, d => d.chain() - 10), { d, M, age } = D; age.terra = null; age.each = () => { throw new Error('down'); };
    const list = ['A', 'B', 'C'].map(id => [id, { stage: 'unanswered', timeout: d.chain() - 10 }]); let shown = false;
    for (let i = 0; i < 60; i++) { for (const [id, b] of list) shown = /<button/.test(M.refundBtn(id, b)) || shown; await tick(); d.wait(5); }
    const n = id => D.asked.filter(x => x === id).length;
    ok('no lock readable: no button, each one asked in turn, a read every ten seconds at most', !shown && D.asked.length <= 31 && Math.max(n('A'), n('B'), n('C')) - Math.min(n('A'), n('B'), n('C')) <= 1, D.asked.length + ' ' + D.asked);
    // two of them gone from the screens: no longer read
    const left = list.slice(0, 1); for (let i = 0; i < 14; i++) { M.refundBtn(...left[0]); await tick(); d.wait(10); }
    D.asked.length = 0; for (let i = 0; i < 3; i++) { M.refundBtn(...left[0]); await tick(); d.wait(10); }
    ok('a purchase no longer on a screen is not read', D.asked.length === 3 && D.asked.every(x => x === 'A'), D.asked.join());
  }
  {
    const d = device(0);
    d.C.sawBlock(d.chain() + 5000);
    ok('one block far ahead of the device proves nothing', !d.C.passed(d.chain() + 10) && !d.C.passed(d.chain() - 10));
    d.C.sawBlock(d.chain());
    ok('...a usual one does', d.C.passed(d.chain()) && !d.C.passed(d.chain() + 1));
  }
}

report();
