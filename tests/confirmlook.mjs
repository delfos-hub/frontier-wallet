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
report();
