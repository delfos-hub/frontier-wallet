/* node tests/entry-browser.mjs (optional Playwright, FW_CHROME for a local Chromium).
   The way in, on the shipped page: a new wallet from the first press to Home,
   a phrase pasted and typed into its boxes, an address to watch. And that
   nothing typed there stays in the page once it is left. */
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
  } catch { console.log('  skip the way in: Playwright is not installed'); process.exit(0); }
}
const ONE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ME = 'terra1amdttz2937a3dytmxmkany53pp6ma6dy4vsllv';
const root = path.resolve('.'), base = 'http://localhost:3895';
const browser = await chromium.launch({ executablePath: process.env.FW_CHROME });
try {
  for (const [width, height] of [[320, 640], [390, 844], [1440, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base) {
        const file = path.resolve(root, '.' + url.pathname);
        if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
      }
      if (/\/balances\//.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ balances: [{ denom: 'uluna', amount: '14200000000000' }, { denom: 'uusd', amount: '5' }] }) });
      return route.abort();
    });
    const press = sel => page.evaluate(sel => document.querySelector(sel).click(), sel);
    const lit = sel => page.locator(sel).isVisible();
    const text = sel => page.locator(sel).textContent();
    const boxes = () => page.evaluate(() => [...document.querySelectorAll('#en-grid input')].map(x => x.value));
    const focus = () => page.evaluate(() => { const a = document.activeElement; return a.id || [...document.querySelectorAll('#en-grid input')].indexOf(a); });
    const go = to => page.evaluate(async to => (await import(performance.getEntriesByType('resource').map(r => r.name).find(n => /\/shell\.js/.test(n)))).go(to), to);
    const paste = t => page.evaluate(t => { const d = new DataTransfer(); d.setData('text', t); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, t);
    const box = i => page.locator('#en-grid input').nth(i);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && ![...document.querySelectorAll('.step.on *')].some(e => { const r = e.getBoundingClientRect(); return r.width > 1 && (r.right > innerWidth + 1 || r.left < -1); }));

    group('a new wallet, ' + width + ' px');
    await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#fw-splash', { state: 'detached' });
    ok('three ways in, no wallets to go back to', await page.locator('#st-welcome .en-way').count() === 3 && !await lit('#welcome-back'));
    await press('[data-go="setup"]');
    await page.locator('#p1').focus();
    await page.keyboard.type('12345678');
    ok('a weak PIN stays where it is, and says why', await lit('#pinbox1') && /easy to guess/.test(await text('#mtxt')));
    await page.fill('#p1', '');
    await page.keyboard.type('24681');
    ok('the digits are hidden', await page.evaluate(() => !document.querySelector('#pinrow1').textContent));
    await press('.en-show[data-for="p1"]');
    ok('and shown on request', await text('#pinrow1') === '24681');
    await page.locator('#p1').focus(); await page.keyboard.type('357');
    ok('eight digits: the same place asks for them again, typing goes on', !await lit('#pinbox1') && await lit('#pinbox2') && await focus() === 'p2');
    ok('hidden again', !await text('#pinrow2') && !await text('#pinrow1'));
    await page.keyboard.type('24681358');
    ok('a different one is refused', await page.locator('#btn-setup').isDisabled() && /do not match/.test(await text('#mmatch')));
    await page.waitForFunction(() => !document.querySelector('#p2').value);
    ok('the box is emptied, the reason stays', /do not match/.test(await text('#mmatch')));
    await press('#pin-again');
    ok('another PIN: from the start', await lit('#pinbox1') && await page.inputValue('#p1') === '');
    await page.keyboard.type('24681357'); await page.keyboard.type('24681357');
    ok('twice the same: Continue', !await page.locator('#btn-setup').isDisabled());
    await press('#btn-setup'); await page.waitForSelector('#st-seed.on');
    ok('the words are covered, Continue waits', await lit('#veil') && await page.locator('#btn-seed').isDisabled());
    await page.locator('#veil').press('Enter'); await page.locator('#chk').press(' ');
    ok('both work from a keyboard', !await lit('#veil') && !await page.locator('#btn-seed').isDisabled() && await page.locator('#chk').getAttribute('aria-checked') === 'true');
    const words = await page.evaluate(() => [...document.querySelectorAll('#seedgrid b')].map(b => b.textContent));
    await press('#btn-seed'); await page.waitForSelector('#st-verify.on');
    for (const i of [0, 1]) {
      const n = Number((await page.locator('.slot-n').nth(i).textContent()).replace(/\D/g, ''));
      await page.locator('#tray .chip[data-w="' + words[n - 1] + '"]').click();
      await page.locator('#slots .slot').nth(i).click();
    }
    await page.waitForSelector('#btn-verify:not([disabled])'); await press('#btn-verify');
    await page.waitForSelector('#st-home.on');
    ok('and Home', await lit('#st-home'));
    ok('the PIN is gone from the page', await page.inputValue('#p1') === '' && await page.inputValue('#p2') === '');

    group('a phrase, ' + width + ' px');
    await go('welcome'); await go('import');
    await page.waitForFunction(() => document.querySelectorAll('#en-grid input').length === 12);
    await box(0).focus(); await page.keyboard.type('orbt ');
    ok('a space goes to the next box', await focus() === 1);
    await page.waitForSelector('#en-fix button');
    ok('a word that is not in the list is marked, with what it may be', /Word 1 is not/.test(await text('#en-fix')) && await page.locator('#en-fix button').first().textContent() === 'orbit' && await page.locator('.en-w.bad').count() === 1);
    await page.locator('#en-fix button').first().click();
    ok('a press puts it right', (await boxes())[0] === 'orbit' && await page.locator('.en-w.bad').count() === 0);
    await box(1).focus(); await page.keyboard.type('rive');
    ok('a word being typed is not wrong yet, and is offered', await page.locator('.en-w.bad').count() === 0 && await page.locator('#en-fix button').first().textContent() === 'river');
    await page.keyboard.press('Enter');
    ok('Enter takes the only one', (await boxes())[1] === 'river' && await focus() === 2);
    await page.keyboard.press('Backspace');
    ok('Backspace in an empty box goes back', await focus() === 1);
    ok('how many are in', await text('#en-n') === '2 of 12 words' && await page.locator('#btn-words').isDisabled());
    await box(3).focus(); await page.keyboard.insertText('\u0444\u044b\u0432');
    ok('another keyboard layout is said', /in English/.test(await text('#imptxt')));
    await paste(ONE.split(' ').map((w, i) => (i + 1) + '. ' + w.toUpperCase()).join('\n'));
    ok('a numbered list pasted into any box fills all of them', (await boxes()).join(' ') === ONE);
    await page.waitForSelector('#btn-words:not([disabled])');
    ok('the phrase is said to be valid', /Valid phrase/.test(await text('#imptxt')));
    await page.fill('#imp', ONE.replace(/about$/, 'abandon'));
    await page.waitForFunction(() => /Checksum/.test(document.querySelector('#imptxt').textContent));
    ok('all words listed, the wrong order: no way on', await page.locator('#btn-words').isDisabled());
    await box(5).focus(); await paste(Array(24).fill('abandon').join(' '));
    ok('24 words make 24 boxes', (await boxes()).filter(Boolean).length === 24 && await fits());
    await press('#en-count [data-n="12"]');
    await page.evaluate(t => navigator.clipboard.writeText(t), ONE); await press('#en-paste');
    await page.waitForSelector('#btn-words:not([disabled])');
    ok('the Paste button', (await boxes()).join(' ') === ONE);
    await press('#en-veil');
    ok('the words can be hidden', await page.evaluate(() => getComputedStyle(document.querySelector('#en-grid input')).webkitTextSecurity === 'disc'));
    await press('#btn-words');
    ok('then the PIN, without the words on screen', await lit('#pinboxI') && !await lit('#en-grid') && await focus() === 'ip1');
    await page.waitForFunction(() => document.querySelector('#en-addr').textContent);
    ok('and whose wallet it is', await text('#en-addr') === ME.slice(0, 12) + '\u2026' + ME.slice(-6));
    await press('#st-import .back');
    ok('Back: nothing of it is left', await page.evaluate(() => !document.querySelector('#imp').value && ![...document.querySelectorAll('#en-grid input')].some(x => x.value) && !document.querySelector('#en-addr').textContent && !document.querySelector('#ip1').value));
    await go('import'); await box(0).focus(); await paste(ONE); await page.waitForSelector('#btn-words:not([disabled])'); await press('#btn-words');
    await page.keyboard.type('11111111');
    await page.waitForFunction(() => /too easy/.test(document.querySelector('#imptxt').textContent));
    ok('a weak PIN is refused here too', await page.locator('#btn-import').isDisabled());
    await page.fill('#ip1', ''); await page.keyboard.type('24681357');
    await page.waitForSelector('#btn-import:not([disabled])'); await press('#btn-import');
    await page.waitForSelector('#st-home.on');
    ok('restored, and the boxes are empty', await page.evaluate(() => !document.querySelector('#imp').value && ![...document.querySelectorAll('#en-grid input')].some(x => x.value)));

    group('an address, ' + width + ' px');
    await go('watch');
    await page.fill('#wa', ONE);
    ok('a recovery phrase does not stay in the field', await page.inputValue('#wa') === '' && /was cleared/.test(await text('#watxt')) && await page.locator('#btn-watch').isDisabled());
    await page.fill('#wa', ME);
    await page.waitForSelector('#wa-peek:not([hidden])');
    ok('what is on it, before it is added', /14,200,000 LUNC/.test(await text('#wa-lunc')) && /coins: 1$/.test(await text('#wa-more')));
    await page.fill('#wa', ME.slice(0, -1) + 'q');
    await page.waitForFunction(() => /Checksum/.test(document.querySelector('#watxt').textContent));
    ok('a wrong address: no way on, nothing shown', await page.locator('#btn-watch').isDisabled() && !await lit('#wa-peek'));

    group('every language, ' + width + ' px');
    const tight = [];
    for (const l of ['fr', 'it', 'es', 'tr', 'ru']) {
      await press('.lg-tile[data-lang="' + l + '"]');
      for (const s of ['welcome', 'setup', 'seed', 'verify', 'import', 'watch', 'unlock']) { await go(s); await page.waitForTimeout(40); if (!await fits()) tight.push(l + ' ' + s); }
    }
    ok('nothing runs out of the screen', !tight.length, tight.join());
    ok('no script error', errors.length === 0, errors.join('\n'));
    await context.close();
  }
} finally { await browser.close(); }
report();
