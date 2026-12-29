/* node tests/dealwin-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   The deal window and the notifications on a real page, for the seller and the
   buyer of USDT on Tron: the shipped modules, a published test phrase, a stand-in
   offers service, no other request. SHOTS=dir writes pictures, SHOT_LANG picks the language. */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { group, ok, report } from './harness.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch {
  try {
    const global = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    ({ chromium } = createRequire(path.join(global, 'noop.js'))('playwright'));
  } catch { console.log('  skip deal window: Playwright is not installed'); process.exit(0); }
}
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const root = path.resolve('.'), base = 'http://localhost:3892', WORKER = 'https://htlc-offers-testnet.delfoshub-team.workers.dev';
const SHOTS = process.env.SHOTS, FONTS = process.env.FONTS;
const now = () => Math.floor(Date.now() / 1000);
const TA = 'TT1WRksH1E8BmvbxV84hn5gBVAdAKYYRcF', H = c => c.repeat(64);
const terms = over => Object.assign({ hash: H('a'), amount: '250000000', fee: '1000000', network_fee: '13960000', timeout: now() + 7200, taker_ref: H('c'),
  recipient: TA, refund_to: TA, fee_to: TA, relayer: TA }, over);
const LANG = process.env.SHOT_LANG || 'ru';
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
try {
  for (const [width, height] of [[320, 640], [390, 844], [1440, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    let takes = [], solid = 1;            // solid: what the Tron lock says (1 open)
    const byId = {};
    await page.route('**/*', route => {
      // the chain's time: a refund is offered only once a block proves the lock is over (#140 review 6)
      if (/blocks\/latest$/.test(new URL(route.request().url()).pathname)) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ block: { header: { time: new Date().toISOString() } } }) });
      const url = new URL(route.request().url());
      if (url.origin === base) {
        const file = path.resolve(root, '.' + url.pathname);
        if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
      }
      const json = o => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
      if (url.origin === WORKER) {
        if (url.pathname === '/tron/takes' && url.searchParams.get('maker')) return json({ takes, stats: {} });
        if (url.pathname === '/tron/takes') return json({ buys: [] });
        const m = /^\/tron\/takes\/(\w+)$/.exec(url.pathname);
        if (m && byId[m[1]]) return json(byId[m[1]]);
        if (url.pathname === '/tron/offers') return json({ offers: [] });
      }
      // the lock's state as the shipped reader decodes it; 0: Tron does not answer
      if (/triggerconstantcontract/.test(url.pathname) && solid) return json({ result: { result: true }, constant_result: [String(solid).padStart(64, '0')] });
      return route.abort();
    });
    const lit = sel => page.locator(sel).isVisible();
    const press = sel => page.evaluate(sel => document.querySelector(sel).click(), sel);
    const text = sel => page.evaluate(sel => document.querySelector(sel).innerText.trim(), sel);
    const shot = async name => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, width + '-' + name + '.png') }); } };
    const fits = () => page.evaluate(() => {
      const w = document.querySelector('#dw-in').getBoundingClientRect();
      const out = [...document.querySelectorAll('#dw-in *')].filter(e => e.getClientRects().length && !e.closest('svg')).filter(e => { const r = e.getBoundingClientRect(); return r.left < w.left - 1 || r.right > w.right + 1; });
      return w.left >= 0 && w.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth && !out.length;
    });

    group('the deal window, ' + width + ' px');
    await page.addInitScript(l => localStorage.setItem('fw:lang', l), LANG);
    await page.goto(base + '/index.html?gramnet=testnet&labs=1', { waitUntil: 'domcontentloaded' });
    if (FONTS) await page.addStyleTag({ content: fs.readFileSync(FONTS, 'utf8') });
    await page.waitForSelector('#fw-splash', { state: 'detached' });
    await page.evaluate(async () => (await import('./assets/js/shell.js')).go('import'));
    await page.fill('#imp', ONE); await page.fill('#ip1', '24681357');
    await page.waitForSelector('#btn-import:not([disabled])');
    await press('#btn-import');
    await page.waitForSelector('#st-home.on');
    const me = await 'terra1amdttz2937a3dytmxmkany53pp6ma6dy4vsllv';      // the published phrase's address

    // ---- the seller: a buyer has paid
    const sale = { lock_id: H('1'), status: 'pending', created: now() - 60, lunc: '6840000000000', usdt: '250000000', hash: H('a'), offer_id: 'o1', taker_terra: me, terms: terms() };
    takes = [sale];
    await page.waitForSelector('#nt-card:not([hidden])', { timeout: 25000 });
    ok('a buyer paid: a notification on top, the screen under it free', /250 USDT/.test(await text('#nt-title')) &&
      await page.evaluate(() => { const r = document.querySelector('#nt-in').getBoundingClientRect(); return r.top < 60 && r.left >= 0 && r.right <= innerWidth && !document.elementFromPoint(innerWidth / 2, innerHeight - 200).closest('#nt-card'); }));
    ok('and a strip at the bottom with the time left', await lit('#dw-pill') && /^\d+:\d\d/.test(await text('#dw-pill b')));
    await shot('1-toast');
    // #136 review: a second buyer's card waits in the queue; opening the first
    // must show the first, and the second only as a line of the window
    const other = Object.assign({}, sale, { lock_id: H('3'), created: now() - 300, usdt: '325000000', terms: terms({ amount: '325000000' }) });
    takes = [sale, other];
    await page.waitForFunction(() => /\b2\b/.test(document.querySelector('#dw-pill>span').textContent), null, { timeout: 25000 });
    await press('#nt-btns .btn');
    await page.waitForSelector('#dw:not([hidden])');
    await page.waitForTimeout(900);
    const covered = () => page.evaluate(() => [...document.querySelectorAll('#dw .dw-side b, #dw-act, #dw-min, #dw-x')].filter(e => e.getClientRects().length).filter(e => {
      e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !t || !(e === t || e.contains(t)); }).map(e => e.id || e.textContent));
    ok('two buyers: the window shows the one that was opened', /250/.test(await text('.dw-side.get')) && !/325/.test(await text('#dw-body')));
    ok('nothing lies over its amounts and buttons', !await lit('#nt-card') && !(await covered()).length, (await covered()).join());
    ok('the other one is a line of the window', await lit('#dw-more') && await fits());
    await shot('2c-two');
    await press('#dw-more');
    ok('which opens it', /325/.test(await text('.dw-side.get')) && await lit('#dw-more'));
    await press('#dw-more');
    if (width === 390) {
      // three sales (#136 review 3): the line leads to every one of them
      takes = [sale, other, Object.assign({}, sale, { lock_id: H('4'), created: now() - 200, usdt: '400000000', terms: terms({ amount: '400000000' }) })];
      await page.waitForFunction(() => /\b2\b/.test(document.querySelector('#dw-more>span').textContent), null, { timeout: 25000 });
      const seen = [];
      for (let i = 0; i < 6; i++) { await press('#dw-more'); seen.push((await text('.dw-side.get b'))); }
      ok('three sales: six presses go round all three, twice', ['250', '325', '400'].every(x => seen.filter(y => y === x).length === 2) && seen.every((x, i) => !i || x !== seen[i - 1]), seen.join());
      while (!/250/.test(await text('.dw-side.get'))) await press('#dw-more');
    }
    takes = [sale];
    await page.waitForFunction(() => document.querySelector('#dw-more').hidden, null, { timeout: 25000 });
    ok('Open: the deal\'s window, over the same screen', await lit('#st-home') && !await lit('#dw-pill') && !await lit('#nt-card'));
    await page.waitForSelector('#dw-act:not([disabled])');
    ok('nothing runs out of the window', await fits());
    ok('the window covers the whole page, the rail\'s place too', await page.evaluate(() => { const r = document.querySelector('#dw').getBoundingClientRect(); return r.left <= 0 && Math.round(r.right) >= document.documentElement.clientWidth; }));
    ok('the line between two steps ends at their marks', await page.evaluate(() => [...document.querySelectorAll('.dw-steps li')].slice(1).every((li, k) => {
      const box = li.getBoundingClientRect(), c = getComputedStyle(li, '::before'), end = box.right - parseFloat(c.right), from = end - parseFloat(c.width);
      const here = li.querySelector('i').getBoundingClientRect(), prev = document.querySelectorAll('.dw-steps li')[k].querySelector('i').getBoundingClientRect();
      return Math.abs(end - here.left) < 1.5 && Math.abs(from - prev.right) < 1.5;
    })));
    ok('both amounts, four steps, the time and one button', /6\D?840\D?000/.test(await text('#dw-body')) && await page.locator('.dw-steps li').count() === 4 && await lit('.dw-timer') && await lit('#dw-act'));
    await shot('2-seller');
    if (SHOTS) {
      await page.evaluate(async () => {
        const src = performance.getEntriesByType('resource').map(r => r.name).find(n => /\/gram\.js/.test(n));
        (await import(src)).consent('Confirm the deal', [['Buyer locked', '250 USDT ✓ checked on Tron'], ['You lock', '6 944 163 LUNC (incl. burn tax)'], ['Buyer receives', '6 840 000 LUNC'], ['Buyer', 'terra1amdttz2937a3dytmxmkany53pp6ma6dy4vsllv'],
          ['If unclaimed', 'it comes back to you after that, less the 1.5% burn tax the network takes on the way out'], ['Network fee', 'about 5.2 LUNC']], '{}', () => {}, 'A transaction: it locks your LUNC on rebel-2 for this buyer, then signs your answer.').catch(() => {});
      });
      await shot('2b-pin');
      await press('#gx-sheet-x');
    }
    // every text of the window has its translation, in every language
    const said = () => page.evaluate(() => {
      const out = [], w = document.createTreeWalker(document.querySelector('#dw-in'), NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue.trim() && !n.parentElement.closest('[data-no-i18n]')) out.push(n.nodeValue.trim());
      return out; });
    const checkLangs = async what => {
      await page.evaluate(() => document.querySelector('#set-lang').click());
      const all = {}, tight = [];
      for (const l of ['en', 'fr', 'it', 'es', 'tr', 'ru']) { await press('.lg-tile[data-lang="' + l + '"]'); await page.waitForTimeout(60); all[l] = await said(); if (!await fits()) tight.push(l); }
      const same = /^(LUNC|USDT|T\w+….+|[\d\s:.,]+|.*\d{1,2}:\d\d.*)$/;
      const left = Object.keys(all).filter(l => l !== 'en').flatMap(l => all.en.filter((t, i) => !same.test(t) && all[l][i] === t).map(t => l + ': ' + t));
      ok(what + ': translated in all languages', all.en.length > 5 && !left.length, left.join('\n'));
      ok(what + ': fits in each of them', !tight.length, tight.join());
      await page.waitForTimeout(300);
    };
    if (width === 390) await checkLangs('the seller\'s window');
    await page.keyboard.press('Escape');
    ok('Escape closes it to the strip', !await lit('#dw') && await lit('#dw-pill'));
    await press('#dw-pill');
    ok('the strip opens it again', await lit('#dw'));
    await press('#dw-min');
    if (width === 1440) {
      // Receive is a window over Home here: the deal and the PIN go over it
      await page.evaluate(async () => (await import(performance.getEntriesByType('resource').map(r => r.name).find(n => /\/shell\.js/.test(n)))).go('receive'));
      await page.waitForSelector('#st-receive.as-modal');
      await page.evaluate(k => document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: k }, cancelable: true })), 'sell:' + H('1'));
      ok('over Receive: every amount and button can be reached', await lit('#dw') && !(await covered()).length, (await covered()).join());
      for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
      ok('Tab stays in the deal', await page.evaluate(() => !!document.activeElement.closest('#dw')));
      await page.keyboard.press('Escape');
      ok('Escape closes the deal only', !await lit('#dw') && await lit('#st-receive'));
      await page.keyboard.press('Escape');
    }

    // ---- the buyer, stage by stage
    takes = []; const id = H('2');
    await page.waitForFunction(() => document.querySelector('#dw-pill').hidden, null, { timeout: 25000 });
    const put = (stage, over = {}) => page.evaluate(([k, id, b]) => { localStorage.setItem(k, JSON.stringify({ [id]: b })); document.dispatchEvent(new CustomEvent('frontier:lang')); },
      ['fw:tron:buys:testnet:' + me, id, Object.assign({ created: now() - 90, sentAt: now() - 90, stage, offerId: 'o1', lunc: '6840000000000', usdt: '250000000', fee: '1000000', hash: H('a'), secret: H('e'), terms: terms(over.terms) }, over, { terms: terms(over.terms) })]);
    byId[id] = { status: 'pending', taker_terra: me, created: now() - 80 };
    await put('announced');
    await page.evaluate(id => document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: 'buy:' + id }, cancelable: true })), id);
    ok('waiting for the seller: 251 USDT with the fee, three steps, no button but Hide', /251/.test(await text('#dw-body')) && await page.locator('.dw-steps li').count() === 3 && !await lit('#dw-act') && await fits());
    await shot('3-buyer');
    if (width === 390) await checkLangs('waiting for the seller');
    const LOCKED = { stage: 'claiming', terraLockId: 5, terraTimeout: now() + 3000, since: now() };
    await put('claiming', LOCKED);
    ok('the seller confirmed: the third step', await page.locator('.dw-steps li.ok').count() === 2 && await fits());
    ok('time enough: the relayer claims, no button', !await lit('#dw-act'));
    await put('claiming', Object.assign({}, LOCKED, { terraTimeout: now() + 290 }));
    ok('under the margin: the claim by hand, at once (#136 review)', await lit('#dw-act') && await fits());
    // #136 review 3: a claim with 45 seconds left, and another purchase waiting for its seller
    await page.evaluate(([k, a, b, x, y]) => { localStorage.setItem(k, JSON.stringify({ [b]: y, [a]: x })); document.dispatchEvent(new CustomEvent('frontier:lang')); },
      ['fw:tron:buys:testnet:' + me, id, H('5'),
        Object.assign({ created: now() - 90, sentAt: now() - 90, offerId: 'o1', lunc: '6840000000000', usdt: '250000000', fee: '1000000', hash: H('a'), secret: H('e'), terms: terms() }, LOCKED, { terraTimeout: now() + 195, relay: 'held' }),
        { created: now() - 60, sentAt: now() - 60, stage: 'announced', offerId: 'o1', lunc: '1000000000000', usdt: '30000000', fee: '1000000', hash: H('b'), secret: H('f'), terms: terms({ amount: '30000000' }) }]);
    await press('#dw-min');
    ok('the strip is about the claim, with its time', await lit('#dw-pill.ask') && /^0:[0-4]\d$/.test(await text('#dw-pill b')), await text('#dw-pill'));
    await press('#dw-pill');
    ok('and opens it, with the button', /251/.test(await text('.dw-side')) && await lit('#dw-act'));
    await page.evaluate(k => document.dispatchEvent(new CustomEvent('frontier:deal-open', { detail: { key: k }, cancelable: true })), 'buy:' + H('5'));
    ok('the other purchase open: its window says a deal needs you', /31/.test(await text('.dw-side')) && await lit('#dw-more'));
    await press('#dw-more');
    ok('one press leads to the claim', /251/.test(await text('.dw-side')) && await lit('#dw-act'));
    await put('done', { sellerPaid: true });
    ok('done: green, all steps, one button', await page.locator('.dw-in.t-ok .dw-steps li.ok').count() === 3 && await fits() && !await lit('#dw-act'));
    await shot('4-done');
    if (width === 390) await checkLangs('done');
    await put('unanswered');
    ok('no answer: yellow, the sum that comes back', /251/.test(await text('.dw-in.t-warn .dw-back')) && await fits());
    await shot('5-back');
    if (width === 390) await checkLangs('the USDT coming back');
    await put('unanswered', { terms: { timeout: now() - 60 }, refundable: true, lookedAt: now() });
    ok('the lock over: a button to get it back', await lit('#dw-act') && await fits());
    await press('#dw-min');
    ok('closed: the strip keeps the refund', await lit('#dw-pill.ask'));
    await press('#dw-pill');
    await press('#dw-act');
    ok('which leads to the review on the swap screen', !await lit('#dw') && await lit('#st-tron') && await page.locator('#tr-buys .tr-refund-cancel').count() === 1);
    const over = await page.evaluate(() => { const d = document.querySelector('#tr-buys .tr-review').closest('.gx-deal'), r = e => e.getBoundingClientRect(), t = r(d.querySelector('.gx-l')), v = r(d.querySelector('.tr-review')), c = r(d); return { under: v.top >= t.bottom - 1, wide: v.width > c.width * .85, text: t.width > c.width * .5, inside: v.right <= c.right && v.left >= c.left }; });
    ok('the review is under the deal, over the whole card, never over its text', over.under && over.wide && over.text && over.inside, JSON.stringify(over));
    await page.locator('#tr-buys').scrollIntoViewIfNeeded(); await shot('6-refund-review');
    await press('#tr-buys .tr-refund-cancel');
    await press('#tr-buys .gx-deal');
    ok('a press on the card opens the window', await lit('#dw'));
    // ---- a lock hides everything
    await page.evaluate(() => document.querySelector('#btn-lock').click());
    await page.waitForSelector('#st-unlock.on');
    ok('locked: no window, no strip, no notification', !await lit('#dw') && !await lit('#dw-pill') && !await lit('#nt-card'));
    ok('no script error', errors.length === 0, errors.join('\n'));
    await context.close();
  }
} finally { await browser.close(); }
report();
