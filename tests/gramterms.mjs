/* The Terms of Use the swap is offered under.

   Accepted once per address and version, before the first offer or buy; a
   new version (or the draft marker coming off) asks again. termsAccepted()
   is lifted from the shipped gram.js; the page and the sheet are checked
   in the shipped files. */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group, report } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const ROOT = path.resolve(SRC, '..', '..');
const { TERMS } = await import(pathToFileURL(path.join(SRC, 'gram-net.js')).href);
const src = fs.readFileSync(path.join(SRC, 'gram.js'), 'utf8');
function lift(s, header){
  const i = s.indexOf(header);
  let d = 0;
  for (let k = s.indexOf('{', i); k < s.length; k++) {
    if (s[k] === '{') d += 1;
    else if (s[k] === '}') { d -= 1; if (!d) return s.slice(i, k + 1); }
  }
  throw new Error('not found: ' + header);
}
const store = {};
const localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
let me = 'terra1alice';
const make = terms => new Function('TERMS', 'localStorage', 'addrOf',
  "const termsKey = () => 'fw:gram:terms:' + addrOf();\n" + lift(src, 'function termsAccepted(){') + '\nreturn termsAccepted;')(terms, localStorage, () => me);

group('accepting the Terms of Use');
const accepted = make(TERMS);
ok('not accepted on a fresh wallet', accepted() === false);
store['fw:gram:terms:terra1alice'] = TERMS.version;
ok('accepted once this version is stored for this address', accepted() === true);
me = 'terra1bob';
ok('another address on the same device has to accept for itself', accepted() === false);
me = 'terra1alice';
ok('a new version asks again', make(Object.assign({}, TERMS, { version: '1.3' }))() === false);
ok('users see version 1.2', TERMS.label === '1.2');
ok('accepting 1.1 does not count for 1.2 (the USDT pair is new)', TERMS.version !== '1.1');
ok('accepting the testnet draft (id 1.0) does not count for this text', TERMS.version !== '1.0');

const html2 = () => fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
group('the page and the sheet');
const page = fs.readFileSync(path.join(ROOT, TERMS.url), 'utf8');
ok('terms.html ships with the wallet', page.length > 5000);
ok('it shows the same version', page.includes('Version ' + TERMS.label));
ok('no reviewers\u2019 notes, draft marks or [TBD] left in the public page', !/For reviewers|remove before publishing|\[TBD|\(draft\)/i.test(page));
ok('the fee is shown as the service fee, with its recipient', /'<div><span>Service fee<\/span>/.test(src) && /Fee goes to/.test(src) && !/Relayer fee/.test(src));
ok('all twelve sections are there', (page.match(/<h2/g) || []).length === 12);
ok('support contacts are in the page', page.includes('https://t.me/DelfosHub') && page.includes('mailto:delfoshub.team@gmail.com'));
ok('compensation is reviewed case by case, not automatic', /case-by-case/.test(page) && /does not automatically establish an entitlement/.test(page) && !/accepts responsibility for losses/.test(page));
ok('compensation is paid from the treasury through its multisig', /treasury through its multisig/.test(page));
ok('the version date is filled in (set on the day the USDT pair opens)', /^\d{4}-\d{2}-\d{2}$/.test(TERMS.date) && !/DATE_1_2/.test(page), TERMS.date);

group('1.2: the USDT pair');
ok('both pairs are named', /for GRAM or for USDT/.test(page) && /\(the USDT pair\)/.test(page));
ok('the USDT lock time is in the table', /Buyer’s USDT lock<\/td>\s*<td>About 31 hours/.test(page));
ok('the USDT service fee: 0.3%, at least 1 USDT', /Service fee, USDT pair[\s\S]{0,80}Buyer, in USDT[\s\S]{0,60}0\.3%[\s\S]{0,40}minimum of 1 USDT/.test(page));
ok('the agreed sentence: the TRX network fee does not come back', /the USDT and the service fee come back; the TRX network fee\s+does not, as it pays for the refund/.test(page));
ok('the issuer freeze risk is stated', /USDT issuer controls/.test(page) && /freeze/.test(page));
ok('Get my USDT back is described', /"Get my USDT back"/.test(page));
ok('launch range 100 to 500 USDT', /each USDT swap must be between 100 and 500 USDT/.test(page));
ok('1.1 stays available and the page links to it', fs.existsSync(path.join(ROOT, 'terms-1.1.html')) && page.includes('href="terms-1.1.html"'));
ok('the sheet mentions the TRX network fee', html2().includes('TRX network fee is not returned'));
ok('the sheet says USDT comes back on its own', /USDT automatically, GRAM when you ask for it in Frontier/.test(html2()) && /which it sends on its own/.test(html2()));
ok('a refund sent by the buyer costs TRX energy on top: in the sheet and in section 5',
  /If you send the refund yourself from your Tron wallet, that wallet also pays its energy in TRX/.test(html2()) &&
  /that wallet also pays the\s+refund transaction’s energy in TRX, in addition to the network fee\s+already paid/.test(page));
// what the USDT pair does since widgets #90-#95 and frontier #101
ok('the relayer refunds every expired USDT lock, answered or not', /the relayer\s+refunds every expired USDT lock recorded by the offers service, including\s+when the seller never answered/.test(page) && /on the USDT pair, for every USDT lock recorded by the offers\s+service, whether the seller answered or not/.test(page));
ok('a USDT buy is registered before any Tron signature, and not paid otherwise', /registers each buy with the offers service/.test(page) && /stops before anything is paid/.test(page));
ok('unpaid registrations count toward the 3 waiting acceptances', /a registered buy that has not been\s+paid counts toward that limit/.test(page));
ok('the seller and the relayer act on a confirmed Tron block', /confirmed \(solidified\) Tron\s+block/.test(page));
ok('the USDT pair can be paused; open swaps go on', /Pause of the USDT pair/.test(page) && /buys already registered or locked continue to payment or refund/.test(page));
ok('a frozen recipient still receives; a frozen contract or a USDT pause blocks claims and refunds', /still receives its payout/.test(page) && /freezes the swap contract\s+or pauses USDT, no claim or refund can be made/.test(page) && !/A claim to a frozen address fails/.test(page));
ok('a failed fee transfer never blocks the seller', /the seller is still paid and the fee stays in the contract/.test(page));
ok('the network fee depends on whether the receivers hold USDT, and a rise is shown first', /already hold USDT, and shown before signing; if it rises before the\s+buyer signs, the new amount is shown again first/.test(page));
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
ok('the sheet, its accept button and the link are in index.html', ['id="gx-terms"', 'id="gx-terms-ok"', 'id="gx-terms-link"', 'id="gx-terms-full"'].every(x => html.includes(x)));
ok('both the offer and the buy wait for the terms', (src.match(/await needTerms\(\)/g) || []).length === 2);

report();
