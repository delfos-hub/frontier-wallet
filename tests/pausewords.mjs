// The pause texts of assets/js/gram.js as shipped (pausedMsg, pairNotice), for
// the tests of the screens that use them. say(sel, text, bad) is the caller's.
import fs from 'fs';
import path from 'path';
export function pauseWords(say = () => {}, dir = 'assets/js'){
  const src = fs.readFileSync(path.resolve(dir, 'gram.js'), 'utf8');
  const i = src.indexOf('const PAUSED_MSG ='), j = src.indexOf('\n}', src.indexOf('function pairNotice(')) + 2;
  return new Function('say', src.slice(i, j) + '\nreturn { pausedMsg, pairNotice };')(say);
}
