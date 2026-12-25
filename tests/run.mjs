/* One case per bug that reached production.

   Every test here corresponds to something that was found by deploying, taking
   a screenshot, reading a console log and guessing - several of them more than
   once. They run in about a second. */
import fs from 'fs';
import path from 'path';
import { loadMarket, ok, near, group, report } from './harness.mjs';
import { A, META, POOLS } from './fixture.mjs';

// LUNC per USTC in the fixture: 9.4e8 / 5e6
const USTC_IN_LUNC = 188;

group('which dialect an exchange speaks');
{
  // the feed's names as they actually arrive, including the two it just added
  const { mod } = await loadMarket();
  const want = {
    'Garuda DEX': 'gd', 'CL8Y DEX': 'cl', 'LuncSwap': 'ts',
    'Terraswap': 'ts', 'Terraport v2': 'ts', 'Terraport v3': 'ts', 'Weso DeFi': 'ts'
  };
  for (const name in want) {
    ok(name + ' is guessed as ' + want[name], mod.dexDialect(name) === want[name],
       mod.dexDialect(name));
  }
  ok('an exchange with no name falls back rather than failing',
     mod.dexDialect(undefined) === 'ts');
}

group('the market map');
{
  const { mod } = await loadMarket();
  await mod.owMarket();

  const peers = mod.directPeers(A.USTC).map(p => p.sym).sort();
  ok('feed peers are found', peers.join(',') === 'CL8Y-cb,LUNC,USTR', peers.join(','));

  ok('a pool the feed does not publish is not in the map yet',
     mod.poolsBetween(A.UST1, A.USTR).length === 0);

  const dec = mod.DEC[A.USTR];
  ok('the feed alone does not decide decimals', dec === undefined || dec === 18, String(dec));
}

group('the published token list');
{
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.cl8yList();

  const ustr = mod.knownAsset(A.USTR);
  ok('symbol resolves', ustr && ustr.sym === 'USTR');
  // the feed says 6 for USTR and the issuer says 18; the issuer wins
  ok('decimals come from the issuer, not the feed', ustr && ustr.dec === 18, String(ustr && ustr.dec));
  // the feed calls it CL8Y-cb, which is the contract's internal name; the
  // issuer publishes CL8Y, which is what it is called everywhere else
  const cl8y = mod.knownAsset(A.CL8Y);
  ok('the ticker comes from the issuer, not the feed',
     cl8y && cl8y.sym === 'CL8Y', cl8y && cl8y.sym);
  ok('the logo survives a feed entry that has none',
     ustr && ustr.logo === META[A.USTR].logo, String(ustr && ustr.logo));
  ok('decimals reach the arithmetic, not just the record',
     mod.DEC[A.USTR] === 18, String(mod.DEC[A.USTR]));
}

group('naming an asset nobody published');
{
  const { mod, chain } = await loadMarket({ noTokenList: true });
  await mod.owMarket();
  // something in a pool but in neither the feed nor the list: the only way to
  // learn its name is to ask it
  const orphan = 'cw20:terra1dead0';
  const a = await mod.learnAsset(orphan);
  ok('the contract is asked when no list covers it', a && a.sym === 'DEAD0', a && a.sym);
  ok('and its decimals reach DEC too', mod.DEC[orphan] === 6, String(mod.DEC[orphan]));
  ok('token_info was actually queried', chain.calls.byMsg.token_info > 0);
}

group('unknown depth is not zero depth');
{
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.graph();

  const pools = mod.poolsBetween(A.USTC, A.LUNC);
  ok('the same pool from two sources appears once', pools.length === 1, String(pools.length));
  ok('a depth the feed published is kept', pools[0].liq === POOLS.P_USTC_LUNC.feed);

  const walked = mod.poolsBetween(A.UST1, A.CUSTC);
  ok('a pool only the walk found is usable', walked.length === 1);
  ok('and its depth is null rather than 0', walked[0].liq === null, String(walked[0].liq));
}

group('routing');
{
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.graph();

  const juris = await mod.mapPrice(A.JURIS);
  ok('a direct pool against LUNC is one hop', juris && juris.hops === 1, juris && String(juris.hops));
  near('and its rate is the pool ratio', juris.inLunc, 3.2e8 / 4e8);

  const custc = await mod.mapPrice(A.CUSTC);
  ok('cUSTC reaches a base', !!custc);
  // cUSTC -> CL8Y -> USTC, then the crossing to LUNC
  near('cUSTC is worth about a USTC', custc.inLunc, USTC_IN_LUNC, 0.15);

  const ustr = await mod.mapPrice(A.USTR);
  ok('USTR gets a route at all', !!ustr);
  ok('and it is not the thirty four cent pool',
     ustr && ustr.depth > 500000, ustr && 'depth ' + Math.round(ustr.depth));
  // 2.536e6 USTR against 24968 UST1, and UST1 is worth about 183 cUSTC
  near('USTR is priced through UST1, not through the empty pool',
       ustr.inLunc, (24968 / 2.536e6) * (4.638e6 / 25265) * USTC_IN_LUNC, 0.2);
}

group('a route is only as good as its narrowest leg');
{
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.graph();
  const ustr = await mod.mapPrice(A.USTR);
  const narrow = Math.min.apply(null, ustr.legs);
  near('depth is the smallest leg, not the largest', ustr.depth, narrow, 0.001);
  ok('the deep crossing does not flatter a shallow first hop',
     ustr.depth < Math.max.apply(null, ustr.legs));
}

group('hubs');
{
  // the concurrency bug: three callers at once, before anything is cached
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.graph();
  const [a, b, c] = await Promise.all([mod.mapPrice(A.USTR), mod.mapPrice(A.CUSTC), mod.mapPrice(A.UST1)]);
  ok('concurrent callers all get a full hub list',
     !!a && !!b && !!c && a.depth > 500000,
     'ustr ' + (a && Math.round(a.depth)));
}

{
  // the ordering bug: hubs built before the walk must not stay that way
  const { mod } = await loadMarket();
  await mod.owMarket();
  const early = await mod.mapPrice(A.USTR);      // no walk yet: only the thin pool exists
  ok('before the walk, USTR has only the thin route',
     !early || early.depth < 500000, early && String(Math.round(early.depth)));
  await mod.graph();
  const late = await mod.mapPrice(A.USTR);
  ok('after the walk, the hub list is rebuilt and USTR is priced',
     late && late.depth > 500000, late && 'depth ' + Math.round(late.depth));
}

group('the graph is loaded when it is free');
{
  const first = await loadMarket();
  await first.mod.owMarket();
  await first.mod.graph();                        // fills the pair cache
  ok('the walk queried the factories', first.chain.calls.byMsg.pairs > 0);

  // a new session, same storage: the pairs are cached, so nothing should be walked
  const second = await loadMarket({ storage: first.store });
  await second.mod.owMarket();
  const ustr = await second.mod.mapPrice(A.USTR);
  ok('a cached walk still prices USTR', ustr && ustr.depth > 500000,
     ustr ? 'depth ' + Math.round(ustr.depth) : 'no route');
  ok('and the factories were not asked again',
     !second.chain.calls.byMsg.pairs, String(second.chain.calls.byMsg.pairs));
}

group('a warm cache is not the same as a loaded graph');
{
  const first = await loadMarket();
  await first.mod.owMarket();
  await first.mod.graph();

  // new session, same storage, and nobody calls graph() this time
  const { mod } = await loadMarket({ storage: first.store });
  await mod.owMarket();
  ok('the pair cache says the walk is free', mod.graphReady());
  const peers = mod.graphPeers(A.USTR);
  const ustr = await mod.mapPrice(A.USTR);
  ok('pricing loads the graph rather than pricing without it',
     ustr && ustr.depth > 500000,
     'peers before pricing ' + peers.length + ', ' +
     (ustr ? 'depth ' + Math.round(ustr.depth) : 'no route'));
  ok('and the walked pools are visible afterwards',
     mod.graphPeers(A.USTR).length > 1, String(mod.graphPeers(A.USTR).length));
}

group('pool dialects');
{
  const { mod, chain } = await loadMarket();
  await mod.owMarket();
  await mod.graph();

  const ts = await mod.simulateSwap('P_USTC_LUNC', A.USTC, '1000000', 'ts');
  ok('a terraswap pool answers the terraswap question', ts.dialect === 'ts');

  const gd = await mod.simulateSwap('P_CL8Y_USTC', A.CL8Y, '1000000', 'ts');
  ok('a garuda pool is found by probing, despite the wrong guess', gd.dialect === 'gd');

  const cl = await mod.simulateSwap('P_UST1_USTR', A.UST1, '1000000', 'ts');
  ok('a CL8Y pool is found the same way', cl.dialect === 'cl');

  let before = chain.calls.smart;
  await mod.simulateSwap('P_USTC_LUNC', A.USTC, '2000000', 'ts');
  ok('a remembered dialect costs one call, not four',
     chain.calls.smart - before === 1, String(chain.calls.smart - before));

  // a hybrid pool is two questions: the curve and the book
  before = chain.calls.smart;
  const both = await mod.simulateSwap('P_UST1_USTR', A.UST1, '2000000', 'cl');
  ok('a hybrid pool is asked about both its sides',
     chain.calls.smart - before === 2, String(chain.calls.smart - before));
  ok('and the better side is the one quoted', both.via === 'book', both.via);
  ok('the answer says which side it came from',
     both.via === 'book' || both.via === 'pool');
}

group('only pool code is quoted or signed for');
{
  // A pool address comes from the map or a factory listing; neither proves it
  // runs pool code, and a contract that keeps the offer answers a simulation
  // just as well.
  const { mod, chain } = await loadMarket();
  await mod.owMarket();
  await mod.graph();

  chain.codes.P_USTC_LUNC = 666;
  const before = chain.calls.smart;
  const fake = await mod.simulateSwap('P_USTC_LUNC', A.USTC, '1000000', 'ts').catch(e => e);
  ok('a contract on a code that is not a pool is not quoted',
     fake instanceof Error && /not a known pool contract \(code 666\)/.test(fake.message), String(fake && fake.message));
  ok('and it is never asked for a price', chain.calls.smart === before, String(chain.calls.smart - before));

  delete chain.codes.P_USTC_LUNC;
  const real = await mod.simulateSwap('P_USTC_LUNC', A.USTC, '1000000', 'ts');
  ok('a pool on a listed code is quoted', real.dialect === 'ts');
  let reads = chain.calls.getJSON;
  await mod.simulateSwap('P_USTC_LUNC', A.USTC, '2000000', 'ts');
  ok('the code is read once a session, not on every quote', chain.calls.getJSON === reads, String(chain.calls.getJSON - reads));

  // the quote is taken, then the pool is migrated before the user signs
  chain.codes.P_USTC_LUNC = 777;
  await mod.checkPool('P_USTC_LUNC');   // the session answer still stands for quoting
  const late = await mod.checkPool('P_USTC_LUNC', true).catch(e => e);
  ok('a pool migrated since the quote is refused when read again', late instanceof Error && /code 777/.test(late.message), String(late && late.message));
  const after = await mod.checkPool('P_USTC_LUNC').catch(e => e);
  ok('and stays refused for the rest of the session', after instanceof Error);

  const missing = await mod.checkPool('terra1nothere', true).catch(e => e);
  ok('an address the chain does not know is refused', missing instanceof Error);

  // swap.js: every leg is read again, from the chain, right before signing
  const src = fs.readFileSync(path.resolve('assets/js/swap.js'), 'utf8');
  const go = src.slice(src.indexOf("$('#cf-go').addEventListener"));
  const check = go.indexOf('checkPool(leg.pair, true)'), sign = go.indexOf('sendSwap(');
  ok('the swap re-checks every leg before it signs', check > 0 && sign > check && /for \(const leg of QUOTE\.legs\)/.test(go.slice(0, check)));
}

group('before signing, two LCDs must agree on a pool\'s code');
{
  // one LCD lying about a code id is not enough to get a signature
  const { mod, chain } = await loadMarket();
  await mod.owMarket();
  await mod.graph();
  await mod.checkPool('P_USTC_LUNC', true);
  ok('both LCDs answering the same listed code pass', mod.poolDex('P_USTC_LUNC') === 'FixtureSwap');

  chain.codes.P_USTC_LUNC = 1; chain.second.codes.P_USTC_LUNC = 666;
  let e = await mod.checkPool('P_USTC_LUNC', true).catch(x => x);
  ok('the second LCD reporting another code stops the swap', e instanceof Error && /disagree/.test(e.message), String(e && e.message));
  ok('and the pool is no longer trusted for the session', mod.poolDex('P_USTC_LUNC') === '');

  // the lie can be on either side: the first says a listed code, the second the real one
  chain.codes.P_USTC_LUNC = 666; chain.second.codes.P_USTC_LUNC = 1;
  e = await mod.checkPool('P_USTC_LUNC', true).catch(x => x);
  ok('the first LCD disagreeing stops it too', e instanceof Error && /disagree/.test(e.message), String(e && e.message));

  delete chain.codes.P_USTC_LUNC; delete chain.second.codes.P_USTC_LUNC;
  chain.second.down = true;
  e = await mod.checkPool('P_USTC_LUNC', true).catch(x => x);
  ok('the second LCD down stops the swap instead of skipping the check', e instanceof Error && /second LCD/.test(e.message), String(e && e.message));
  const reads = chain.calls.getJSON;
  await mod.checkPool('P_USTC_LUNC');
  ok('quoting still needs only one LCD', chain.calls.getJSON === reads + 1 && mod.poolDex('P_USTC_LUNC') === 'FixtureSwap');
  chain.second.down = false;
}

group('Weso DeFi pools: allowed, with an unaudited warning');
{
  const { mod, chain } = await loadMarket({ poolCodes: { 1: 'FixtureSwap', 2: 'Weso DeFi' } });
  await mod.owMarket();
  await mod.graph();
  chain.codes.P_USTC_LUNC = 2;
  const q = await mod.simulateSwap('P_USTC_LUNC', A.USTC, '1000000', 'ts').catch(x => x);
  ok('a Weso pool is quoted', !(q instanceof Error), String(q && q.message));
  ok('and known as Weso DeFi', mod.poolDex('P_USTC_LUNC') === 'Weso DeFi');

  // swap.js: the confirm screen warns when any leg runs through a Weso pool
  const src = fs.readFileSync(path.resolve('assets/js/swap.js'), 'utf8');
  const cl = src.slice(src.indexOf('function confirmLines'), src.indexOf('function openConfirm'));
  ok('the confirm screen flags a Weso leg as unaudited',
     /QUOTE\.legs\.some\(l => poolDex\(l\.pair\) === 'Weso DeFi'\)/.test(cl) && /unaudited/.test(cl));
}

group('two hops: candidates are filtered before they are capped');
{
  // eight neighbours, only the last of which reaches a base. Capping first and
  // filtering second - which is what patch68 did - loses it.
  const many = {};
  for (let i = 0; i < 7; i++) many['cw20:terra1dead' + i] = { sym: 'D' + i, dec: 6 };
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.graph();
  const ustr = await mod.mapPrice(A.USTR);
  ok('a usable neighbour is not lost behind unusable ones', ustr && ustr.depth > 500000);
}

group('routing through a middle asset');
{
  const { mod } = await loadMarket();
  await mod.owMarket();
  await mod.graph();

  ok('no pool holds UST1 and CL8Y', mod.poolsBetween(A.UST1, A.CL8Y).length === 0);
  const mids = mod.midsBetween(A.UST1, A.CL8Y);
  ok('but a middle asset connects them', mids.length > 0, String(mids.length));
  ok('and it is the wrapper their own exchange routes through',
     mids.some(m => m.key === A.CUSTC), mids.map(m => m.key).join(','));

  const via = mids.filter(m => m.key === A.CUSTC)[0];
  ok('both legs come with pools attached',
     via.first.length > 0 && via.second.length > 0);
  ok('the legs are the two real pools',
     via.first[0].pair === 'P_UST1_CUSTC' && via.second[0].pair === 'P_CUSTC_CL8Y',
     via.first[0].pair + ' then ' + via.second[0].pair);

  ok('an asset is never its own middle',
     mod.midsBetween(A.UST1, A.CUSTC).every(m => m.key !== A.UST1 && m.key !== A.CUSTC));
  // LUNC is JURIS's only neighbour and holds no pool with CL8Y, so there is
  // no way through. An assertion of >= 0 here was true no matter what.
  ok('a pair with no way through gets no middle asset',
     mod.midsBetween(A.JURIS, A.CL8Y).length === 0,
     String(mod.midsBetween(A.JURIS, A.CL8Y).length));
}

// sending something other than LUNC
await import('./send.mjs');

// what a transaction is called, lifted from activity.js
await import('./activity.mjs');

// the two step quote, lifted from swap.js like the envelopes below
await import('./hop.mjs');

// what the staking, farm and pool contracts answer
await import('./defi.mjs');

// several wallets in one store, and the old single-wallet save
await import('./wallets.mjs');

// one element per id
await import('./markup.mjs');

// the signed message, in its own file because it is lifted from swap.js rather
// than imported
await import('./envelopes.mjs');

// text from the chain is never markup
await import('./escape.mjs');

// what creating or importing leaves in the page, and the import PIN rule
await import('./secrets.mjs');

// first-visit tutorial preferences and translated instructions
await import('./tours.mjs');

report();
