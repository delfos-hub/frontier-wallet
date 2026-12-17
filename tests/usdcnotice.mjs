/* Audit C077 (13 Dec 2026): the Noble USDC notice gives no deadline to act on.
   It states the announced redemption-route schedule, with its source and time
   zone, says USDC.inj is a different token, and recommends no move. */
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
const at = html.indexOf('id="usdc-sunset"');
const box = html.slice(at, html.indexOf('</div>', at));
const text = box.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

group('audit C077: the Noble USDC notice');
ok('the notice is there', at > 0 && /Noble USDC/.test(text));
ok('no expired deadline: nothing about 30 November', !/30 November|November 30/i.test(text), text);
ok('no instruction to move by a date', !/\bmove it\b|\bbefore\b/i.test(text), text);
ok('the dates are labelled with their source (Circle, CCTP v1) and time zone', /Circle announced/.test(text) && /CCTP v1/.test(text) && /1 December 2026/.test(text) && /12 January 2027/.test(text) && /\(UTC\)/.test(text), text);
ok('USDC.inj is said to be a different token, not the same asset', /USDC\.inj\) is a different token, not the same asset/.test(text));
ok('no conversion is recommended: it depends on the routes, costs and limits', /depends on the routes, costs and limits/.test(text));
ok('the link is labelled as community discussion, not as a route', /Community discussion of the move/.test(text) && !/How the community moved theirs/.test(text));
report();
