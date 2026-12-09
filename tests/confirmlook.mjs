/* How a signature's second press and the staking note look (Nans, Dec 2).

   The armed button used to turn red, which reads as "something is wrong";
   it keeps its own colours now and breathes instead. The staking note is a
   note, not a warning: an "i", centred on its text.

       node tests/confirmlook.mjs
*/
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const read = f => fs.readFileSync(path.resolve(f), 'utf8');
const stake = read('assets/js/stake.js'), gov = read('assets/js/gov.js'), css = read('assets/css/app.css');

group('the second press');
for (const [name, src] of [['staking', stake], ['governance', gov]]) {
  ok(name + ': the armed button is marked armed, never danger',
    /btn\.textContent = 'Press again to sign';\s*btn\.classList\.add\('armed'\);/.test(src) && !/classList\.(add|remove)\('danger'\)/.test(src));
}
ok('armed keeps the button\'s colours: no background of its own, a ring that breathes',
  /\.btn\.solid\.armed\{box-shadow:[^}]*animation:armed-pulse/.test(css) && !/\.btn\.solid\.armed\{[^}]*background/.test(css));
ok('and stands still for reduced motion', /@media \(prefers-reduced-motion:reduce\)\{\.btn\.solid\.armed\{animation:none\}\}/.test(css));

group('the staking note');
ok('an "i" (dot above, line below), not an exclamation mark', /class="warn note"[^>]*><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"\/><path d="M12 11v5"\/><path d="M12 7\.5h\.01"\/><\/svg>/.test(stake));
ok('centred on its text, with a round dot', /\.warn\.note\{align-items:center\}/.test(css) && css.includes('.warn.note svg{margin-top:0;stroke-linecap:round;stroke-width:2}'));
group('#93 review: the ring under the pointer, reduced motion');
{
  // The cascade for one armed button with the pointer over it: every rule
  // whose selector is a single compound one (.btn.solid.armed, .btn:hover,
  // :not(...)) is matched against the button, and the one with the highest
  // specificity, then the latest, gives box-shadow. Reduced motion: no
  // animation covers it. Media blocks are all taken as true (a desktop with
  // hover), keyframes are skipped.
  const rules = [];
  (function walk(text){
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const head = text.slice(i, open).replace(/\/\*[\s\S]*?\*\//g, '').trim();
      let d = 1, j = open + 1;
      for (; j < text.length && d; j++) { if (text[j] === '{') d++; else if (text[j] === '}') d--; }
      const body = text.slice(open + 1, j - 1);
      if (/^@keyframes/.test(head)) {} else if (/^@/.test(head)) walk(body);
      else rules.push({ sel: head, body, n: rules.length });
      i = j;
    }
  })(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  const el = { cls: new Set(['btn', 'solid', 'armed']), hover: true, disabled: false };
  const simple = x => {
    if (x[0] === '.') return el.cls.has(x.slice(1));
    if (x === ':hover') return el.hover;
    if (x === ':disabled') return el.disabled;
    if (x === 'button') return true;
    return null;
  };
  // [matches, specificity] of one compound selector, or null when it is not one
  const compound = sel => {
    if (/[\s>+~]/.test(sel.trim())) return null;
    const parts = sel.trim().match(/:not\([^)]*\)|\.[\w-]+|:[\w-]+|#[\w-]+|^[a-z]+/g) || [];
    if (parts.join('') !== sel.trim()) return null;
    let spec = 0, hit = true;
    for (const p of parts) {
      if (p.startsWith(':not(')) { const r = simple(p.slice(5, -1)); if (r === null) return null; hit = hit && !r; spec += p.slice(5, -1).startsWith('.') || p.slice(5, -1).startsWith(':') ? 10 : 1; continue; }
      if (p[0] === '#') { hit = false; spec += 100; continue; }
      const r = simple(p); if (r === null) return null;
      hit = hit && r; spec += p[0] === '.' || p[0] === ':' ? 10 : 1;
    }
    return [hit, spec];
  };
  let win = null;
  for (const r of rules) {
    const m = /(?:^|;)\s*box-shadow:([^;]+)/.exec(r.body);
    if (!m) continue;
    for (const one of r.sel.split(',')) {
      const c = compound(one);
      if (!c || !c[0]) continue;
      if (!win || c[1] > win.spec || (c[1] === win.spec && r.n > win.n)) win = { spec: c[1], n: r.n, v: m[1].trim(), sel: one.trim() };
    }
  }
  const armed = /\.btn\.solid\.armed\{box-shadow:([^;]+);/.exec(css)[1];
  ok('with the pointer over the armed button, box-shadow is still the armed ring', win && win.v === armed, win && win.sel + ' -> ' + win.v);
  ok('the hover glow is for buttons that are not armed', /\.btn\.solid:not\(:disabled\):not\(\.armed\):hover\{box-shadow/.test(css));
}

group('#93 review: each vote confirmation holds on its own');
{
  const lift = (src, head) => { const i = src.indexOf(head); let d = 0;
    for (let j = src.indexOf('{', i); j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) return src.slice(i, j + 1); } };
  const mk = () => {
    let t = 0; const q = [];
    const C = { setTimeout: (f, ms) => q.push({ at: t + ms, f }), advance(ms){ t += ms; q.sort((a, b) => a.at - b.at); while (q.length && q[0].at <= t) q.shift().f(); } };
    const btn = label => ({ textContent: label, disabled: false, cls: new Set(), classList: null });
    const B = l => { const b = btn(l); b.classList = { add: x => b.cls.add(x), remove: x => b.cls.delete(x), toggle(){} , contains: x => b.cls.has(x) }; return b; };
    const sent = [];
    const out = { innerHTML: '' }, memo = { value: '', disabled: false };
    const G = new Function('setTimeout', 'sent', 'out', 'memoEl', `
      let FLOW = null;
      const $ = s => s === '#gov-out' ? out : s === '#gov-memo' ? memoEl : null;
      const document = { querySelectorAll: () => [] };
      const flowValid = () => true, addrOf = () => 'a', buzz = () => {}, esc = x => x, S = {};
      const LABEL = { yes: 'Yes', no: 'No' };
      const sendVote = async (...a) => { sent.push(a); return { hash: 'H', wait: async () => null }; };
      ${lift(gov, 'function disarm(f)')}
      ${lift(gov, 'async function confirm(btn, f, opt)')}
      // what review() resets when another option is picked
      function pick(f, opt){ ${(/\n  (f\.opt = opt;[^\n]*)/.exec(gov) || [])[1]} }
      return { confirm, disarm, pick, set: f => { FLOW = f; }, flow: () => FLOW };`)(C.setTimeout, sent, out, memo);
    return { C, B, G, sent, memo };
  };
  const press = 'Press again to sign';
  {
    const E = mk(), f = { id: 7, addr: 'a' }; E.G.set(f);
    E.G.pick(f, 'yes'); const yes = E.B('Vote Yes');
    E.G.confirm(yes, f, 'yes');
    ok('Yes armed: prompt and ring', yes.textContent === press && yes.cls.has('armed'));
    E.C.advance(3000);
    E.G.pick(f, 'no'); const no = E.B('Vote No');     // review() draws a new button
    E.G.confirm(no, f, 'no');
    ok('No armed before the Yes timer ends', no.textContent === press && no.cls.has('armed'));
    E.C.advance(5000);                                  // the Yes timer fires (8 s after Yes)
    ok('the Yes timer does not undo the No confirmation', no.textContent === press && no.cls.has('armed') && f.armed === true);
    E.G.confirm(no, f, 'no'); await new Promise(r => setTimeout(r, 0));
    ok('so the next press signs, once', E.sent.length === 1 && E.sent[0][2] === 'no', String(E.sent.length));
  }
  {
    const E = mk(), f = { id: 7, addr: 'a' }; E.G.set(f);
    E.G.pick(f, 'no'); const no = E.B('Vote No');
    E.G.confirm(no, f, 'no');
    E.C.advance(8000);
    ok('a confirmation that times out: label back, no ring', no.textContent === 'Vote No' && !no.cls.has('armed') && !f.armed);
  }
  {
    // the comment changed after arming (a 257-byte memo): the memo handler disarms
    const E = mk(), f = { id: 7, addr: 'a', opt: 'no', ready: true, memo: '' }; E.G.set(f);
    const no = E.B('Vote No');
    E.G.pick(f, 'no'); f.ready = true;
    E.G.confirm(no, f, 'no');
    const h = /memoBox\.addEventListener\('input', \(\) => \{([\s\S]*?)\n  \}\);/.exec(gov)[1];
    const memoBox = { value: 'x'.repeat(257), _t: 0 };
    const counter = { textContent: '', classList: { toggle(){} } };
    new Function('memoBox', '$', 'FLOW', 'MEMO_MAX', 'setTimeout', 'clearTimeout', 'review', 'disarm', h)(
      memoBox, s => s === '#gov-memo-n' ? counter : s === '#gov-go' ? no : null, f, 256, () => 0, () => {}, () => {}, E.G.disarm);
    ok('a memo over the limit after arming: the button is disabled', no.disabled === true);
    ok('and its prompt and ring go at once', no.textContent === 'Vote No' && !no.cls.has('armed') && !f.armed, no.textContent);
    E.C.advance(8000);
    ok('still nothing to sign after eight seconds', no.textContent === 'Vote No' && !no.cls.has('armed'));
  }
}

group('#93 review: the memo cleared after going over the limit');
{
  const h = /memoBox\.addEventListener\('input', \(\) => \{([\s\S]*?)\n  \}\);/.exec(gov)[1];
  const btn = { textContent: 'Press again to sign', disabled: false, cls: new Set(['armed']) };
  btn.classList = { add: x => btn.cls.add(x), remove: x => btn.cls.delete(x) };
  const f = { opt: 'yes', ready: true, sent: false, memo: '', armed: true, arm: { btn, label: 'Vote Yes' } };
  const counter = { textContent: '', classList: { toggle(){} } };
  const timers = [], reviews = [];
  const disarm = new Function('f', (/function disarm\(f\)\{([\s\S]*?)\n\}/.exec(gov) || [])[1]);
  const run = v => new Function('memoBox', '$', 'FLOW', 'MEMO_MAX', 'setTimeout', 'clearTimeout', 'review', 'disarm', h)(
    { value: v }, s => s === '#gov-memo-n' ? counter : s === '#gov-go' ? btn : null, f, 256,
    (fn, ms) => timers.push(fn), () => {}, o => { reviews.push(o); f.ready = true; btn.disabled = false; }, disarm);
  run('x'.repeat(257));
  ok('257 bytes after arming an empty-memo vote: disabled, not armed', btn.disabled === true && !btn.cls.has('armed') && timers.length === 0);
  run('');
  ok('cleared again: the vote is estimated again', timers.length === 1);
  timers.shift()();
  ok('and the button is usable without picking the option again', reviews.join() === 'yes' && btn.disabled === false && f.ready === true);
}

group('#93 review: the wallet name keeps its style in the picker');
ok('the muted monospace rule is for the address line only', /\.wl-mid > span\{font-size:11\.5px;color:var\(--muted\);font-family:ui-monospace,monospace\}/.test(css) && !/\.wl-mid span\{/.test(css));
ok('the name is a span inside <b>, which keeps 14 px and the text colour', /\.wl-mid b\{font-size:14px;color:var\(--text\)/.test(css) &&
  /'<span class="wl-mid"><b><span data-no-i18n>' \+ esc\(w\.name\)/.test(read('assets/js/wallets.js')));

group('the wallet list: each address can be copied');
{
  const wl = read('assets/js/wallets.js');
  ok('a copy button beside each address, carrying the full address', /class="wl-copy" data-copy="' \+ esc\(w\.addr\) \+ '"/.test(wl));
  ok('it copies without opening the wallet', /const cp = e\.target\.closest\('\[data-copy\]'\);[\s\S]{0,80}e\.stopPropagation\(\);[\s\S]{0,200}navigator\.clipboard\.writeText\(cp\.dataset\.copy\)[\s\S]{0,300}return;/.test(wl));
  ok('and is styled', /\.wl-copy\{/.test(css));
}

report();
