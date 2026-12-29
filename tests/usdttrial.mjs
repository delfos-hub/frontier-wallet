/* The mainnet settings of the USDT pair and its team-only trial (widgets#89):
   who sees the pair, and that the trial line changes nothing else. */
import fs from 'fs';
import path from 'path';
import { ok, group, report } from './harness.mjs';

const src = fs.readFileSync(path.join(path.resolve(process.argv[2] || 'assets/js'), 'gram-net.js'), 'utf8').replace(/export \{[^}]*\};\s*$/, '');
const store = init => { const m = new Map(Object.entries(init || {})); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, m }; };
const open = (search, local = store(), session = store()) => new Function('location', 'localStorage', 'sessionStorage', src + '\nreturn { GRAM_NET, NETS };')({ search, hostname: 'wallet.delfos-hub.net' }, local, session);

group('the USDT pair on mainnet, team-only trial');
{
  const t = open('').NETS.mainnet.tron, n = open('').NETS.testnet.tron;
  ok('the same settings as on testnet are there', Object.keys(n).every(k => k === 'htlc_before' || t[k] !== undefined), Object.keys(n).filter(k => t[k] === undefined).join());
  ok('Tether, the treasury and the relayer of mainnet', t.usdt === 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' && t.fee_to === 'TJeNqksD561khcbyc6n9G25mxdSEF5PDDE' && t.relayer === 'TUEYM4BebamtNDtHwBTnnfgY1V9JXn3jTu' && t.fee_bps === 30 && t.min_fee === '1000000');
  ok('nothing of testnet but the WalletConnect project', ['api', 'htlc', 'usdt', 'fee_to', 'relayer', 'explorer'].every(k => t[k] !== n[k]));
  // written here a second time, from contracts/htlc-tron/deployments/mainnet.json of
  // delfos-hub/widgets, once the deployment is verified. Until then this is red (widgets#89)
  const HTLC = 'NOT_DEPLOYED_YET';
  ok('the contract is the verified deployment', /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(HTLC) && t.htlc === HTLC, t.htlc + ' / ' + HTLC);
  ok('...and none of the other addresses', ![t.usdt, t.fee_to, t.relayer, n.htlc, n.usdt, 'TJs4QLC3pxiEQ9VWHii9A2zjEshZATfFaH'].concat(n.htlc_before || []).includes(t.htlc));
}
{
  const plain = open('');
  ok('on mainnet nobody sees the pair without the trial link', plain.GRAM_NET.name === 'mainnet' && !plain.GRAM_NET.tron);
  ok('...and GRAM is as it was', Object.keys(plain.NETS.mainnet).filter(k => k !== 'tron').every(k => plain.GRAM_NET[k] === plain.NETS.mainnet[k]));
  ok('...while the page "Claim it yourself" still knows the pair', !!plain.NETS.mainnet.tron);
  const dev = store(), first = open('?usdt-trial=1', dev);
  ok('with the link the pair is there', !!first.GRAM_NET.tron && first.GRAM_NET === first.NETS.mainnet);
  ok('...and on the next visits too', !!open('', dev).GRAM_NET.tron);
  ok('...until it is ended', !open('?usdt-trial=0', dev).GRAM_NET.tron && !open('', dev).GRAM_NET.tron);
  for (const q of ['?usdt-trial=2', '?usdt-trial=', '?usdt-trial=true', '?labs=1']) ok(q + ' does not open it', !open(q).GRAM_NET.tron);
  ok('a device without storage does not show it', !open('?usdt-trial=1', { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() {} }).GRAM_NET.tron);
  ok('testnet is not touched', !!open('?gramnet=testnet').GRAM_NET.tron);
  const off = src.replace(/^    trial: true,\n/m, ''), o = new Function('location', 'localStorage', 'sessionStorage', off + '\nreturn { GRAM_NET };')({ search: '', hostname: 'wallet.delfos-hub.net' }, store(), store());
  ok('the opening: without the trial line everyone has it', off !== src && !!o.GRAM_NET.tron);
}
report();
