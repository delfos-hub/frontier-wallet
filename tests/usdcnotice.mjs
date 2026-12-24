/* Audit C077 (13 Dec 2026), #106 review: the Noble USDC notice gives no
   deadline and no date. Circle's CCTP v1 migration guide exempts Noble from
   the 1 Dec 2026 depositForBurn shutdown, and 12 Jan 2027 ends burn
   replacement: neither is a pause of Noble redemptions, so the notice states
   none. It says USDC.inj is a different token and recommends no move. */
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
ok('no unsourced Noble dates: neither 1 December 2026 nor 12 January 2027', !/December 2026|January 2027|\b2027\b/.test(text), text);
ok('no claim that Noble redemptions are paused or suspended', !/\bpaused?\b|\bsuspend/i.test(text), text);
ok('USDC.inj is said to be a different token, not the same asset', /USDC\.inj is a different token, not the same asset/.test(text));
ok('no conversion is recommended: it depends on the routes, costs and limits', /depends on the routes, costs and limits/.test(text));
ok('the community move is attributed to its proposal, and the link is labelled as discussion', /under Prop 12226/.test(text) && /Community discussion of the move/.test(text));
report();
