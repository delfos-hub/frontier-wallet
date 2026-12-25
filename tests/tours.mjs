/* First visits are per screen and device. No account data is needed. */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { group, ok } from './harness.mjs';
import { parse, translator } from './minidom.mjs';

const src = path.resolve(process.argv[2] || 'assets/js');
const html = fs.readFileSync(path.resolve(src, '../../index.html'), 'utf8');
const { TOURS, preferences } = await import(pathToFileURL(path.join(src, 'tours.js')));
const { LANGS, DICT } = await import(pathToFileURL(path.join(src, 'i18n-dict.js')));
const pages = Object.keys(TOURS);

group('page tutorials');
const onboarding = ['welcome', 'setup', 'seed', 'verify', 'import', 'watch', 'watching', 'unlock', 'done'];
const sections = [...html.matchAll(/<section class="step\b[^"]*" id="st-([\w-]+)"/g)].map(m => m[1]);
ok('every wallet page, excluding setup, recovery and unlock, has a tutorial',
   sections.filter(id => !onboarding.includes(id)).sort().join() === [...pages].sort().join());
ok('each tutorial has a sequence of controls, titles and explanations',
   Object.values(TOURS).every(steps => steps.length > 1 && steps.every(step =>
     step.length === 3 && step.every(s => typeof s === 'string' && s.trim()))));

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v),
} });
try {
  const first = preferences();
  ok('private and unknown screens cannot be recorded',
     [...onboarding, 'unknown', '__proto__', 'constructor'].every(id => !first.offer(id)) && !storage.size);
  ok('offer once on each page', first.offer('home') && !first.offer('home') && first.offer('send'));
  ok('only the preference and known page names are stored',
     storage.size === 1 && storage.get('fw:tours') === JSON.stringify({ off: false, seen: ['home', 'send'] }));
  const again = preferences();
  ok('leaving the invitation alone also counts as a first visit',
     !again.offer('home') && !again.offer('send') && again.offer('receive'));
  again.enable(false);
  const off = preferences();
  ok('off survives a reload and covers unvisited pages too', !off.enabled && pages.every(id => !off.offer(id)));
  off.enable(true);
  const replay = preferences();
  ok('turning tutorials back on resets every page', replay.enabled && pages.every(id => replay.offer(id) && !replay.offer(id)));

  storage.set('fw:tours', '{');
  ok('invalid stored data falls back to first visit', preferences().offer('home'));
  storage.set('fw:tours', '{"seen":["home","seed","other",42,"home"],"off":"false"}');
  const filtered = preferences();
  ok('only known page names survive the next save', !filtered.offer('home') && filtered.offer('swap') &&
    JSON.parse(storage.get('fw:tours')).seen.join() === 'home,swap');

  Object.defineProperty(globalThis, 'localStorage', { get(){ throw Error('unavailable'); } });
  const session = preferences();
  ok('a blocked store still allows one visit per page in memory', session.offer('home') && !session.offer('home'));
  session.enable(false);
  ok('off works in memory too', !session.enabled && !session.offer('swap'));
} finally {
  if (original) Object.defineProperty(globalThis, 'localStorage', original);
  else delete globalThis.localStorage;
}

group('tutorial translations');
const translate = await translator(src);
const texts = [...new Set(Object.values(TOURS).flat().flatMap(([, title, text]) => [title, text]))];
const copy = parse(html.match(/<template id="tour-invite">[\s\S]*?<\/dialog>/)[0] +
  html.match(/<button [^>]*id="set-tours"[\s\S]*?<\/button>/)[0] +
  '<div data-i18n-scope="tour">' + [...texts, 'Done', 'Off', 'Step 2 of 4',
    'Show a tutorial on the first visit to each page.', 'Turn back on to see each tutorial again.']
    .map(t => '<p>' + t + '</p>').join('') + '</div>');
const english = copy.all();
for (const { code } of LANGS.slice(1)) {
  const dict = DICT[code];
  const actual = translate(copy, code).all();
  const missing = english.filter((t, i) => actual[i] !== (t === 'Step 2 of 4'
    ? dict['tour|Step {a} of {b}']?.replace('{a}', '2').replace('{b}', '4') : dict['tour|' + t] || dict[t]));
  ok(code + ' translates every step, choice and progress label', !missing.length, missing.join(', '));
}
ok('switching back to English restores all labels', translate(copy, 'en').all().join() === english.join());
