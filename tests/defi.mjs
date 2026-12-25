/* What the DeFi contracts answer, read the way the Earn screen reads it.

   Every fixture below is an answer a mainnet contract gave on 29 Oct 2026
   (defi-discover.mjs), trimmed to the fields that matter. defi-parse.js has
   no imports, so it is loaded as it ships. */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { ok, group } from './harness.mjs';

const SRC = path.resolve(process.argv[2] || 'assets/js');
const P = await import(pathToFileURL(path.join(SRC, 'defi-parse.js')).href);
const GRDX_REWARD = 'terra1mm8tdp40r2slzwqxk8jsz66ayc4zp69muxeateq37x2xquttzsaqy7275a';

group('how an asset is named');
{
  ok('garuda cw20', P.assetKey({ cw20: 'terra1abc' }) === 'cw20:terra1abc');
  ok('garuda native', P.assetKey({ native: 'uluna' }) === 'native:uluna');
  ok('terraswap token', P.assetKey({ token: { contract_addr: 'terra1abc' } }) === 'cw20:terra1abc');
  ok('terraport dynamic', P.assetKey({ asset_type: 'native', address: 'uluna' }) === 'native:uluna');
  ok('nothing is nothing', P.assetKey(null) === '');
}

group('a Garuda farm');
{
  const f = P.farm(
    { lp_token: 'terra1mq7w3f0y7z82rys2md5hqtanylm9mlpnvmdtrjvnlv3mu880qacs08rhsl', start_time: 1788256800, end_time: 1819360800, unstake_duration: 0 },
    { staked_amount: '149419837191' },
    { rewards: [{ asset: { cw20: GRDX_REWARD }, pending_rewards: '1264918472', claimed_rewards: '4293903844' }] },
    { unstakes: [] });
  ok('the LP it takes', f.lp.indexOf('terra1mq7w') === 0);
  ok('what is staked', f.staked === '149419837191', f.staked);
  ok('pending, not claimed', f.rewards.length === 1 && f.rewards[0].raw === '1264918472', JSON.stringify(f.rewards));
  ok('the reward token', f.rewards[0].key === 'cw20:' + GRDX_REWARD);
  ok('when it ends', f.endsAt === 1819360800);
  ok('claimed so far', f.claimed[0].raw === '4293903844');
  const noClaim = P.farm({}, { staked_amount: '1' }, { rewards: [{ asset: { cw20: 'x' }, pending_rewards: '5' }] }, null);
  ok('claimed never borrows the pending figure', !noClaim.claimed.length, JSON.stringify(noClaim.claimed));
  const empty = P.farm({}, { staked_amount: '0' }, { rewards: [{ asset: { cw20: 'x' }, pending_rewards: '0' }] }, null);
  ok('an empty farm is empty', empty.staked === '0' && !empty.rewards.length);
}

group('a Garuda pool');
{
  const p = P.pool({ lp_tokens: '1000', share_of_pool: '0.0123', asset1_amount: '5000000', asset2_amount: '9000000' },
                   { asset1: { native: 'uluna' }, asset2: { cw20: 'terra1tok' } });
  ok('LP and share', p.lp === '1000' && Math.abs(p.share - 0.0123) < 1e-9);
  ok('both sides, named', p.sides[0].key === 'native:uluna' && p.sides[1].key === 'cw20:terra1tok' && p.sides[1].raw === '9000000');
}

group('Garuda token staking');
{
  const s = P.tokenStake(
    { config: { factory_contract: 'terra1f', token_contract: 'terra1wsmy4llflw9mc9qfysge5nnmpk5vfcrvc3hevrmaxzlr0qsyvh4q5yuhwd', apr: '0.3' } },
    { stake: { staker: 'me', amount: '1003500000000', pending_reward: '0', staked_at: '1773107424147013916' } },
    { reward: '12433471917' },
    { unstake: [] });
  ok('token', s.token === 'cw20:terra1wsmy4llflw9mc9qfysge5nnmpk5vfcrvc3hevrmaxzlr0qsyvh4q5yuhwd');
  ok('staked', s.staked === '1003500000000');
  ok('the reward query wins over the stale field', s.reward === '12433471917', s.reward);
  ok('APR as a fraction', s.apr === 0.3);
}

group('Terraport dynamic staking');
{
  const d = P.dynamicStake(
    { stake_assets: [{ asset: { asset_type: 'cw20', address: 'terra1ex0h' }, weight: '1' }], unlock_period_seconds: 1209600 },
    { user: 'me', staked_assets: [], pending_rewards: [[{ asset_type: 'native', address: 'uluna' }, '0'], [{ asset_type: 'native', address: 'uusd' }, '0']] });
  ok('nothing staked reads as nothing', !d.staked.length && !d.rewards.length);
  ok('the token it takes', d.stakeKeys[0] === 'cw20:terra1ex0h');
  ok('14 days to unlock', d.unlockSeconds === 1209600);
  const live = P.dynamicStake({}, { staked_assets: [[{ asset_type: 'cw20', address: 'terra1ex0h' }, '5000000']],
    pending_rewards: [[{ asset_type: 'native', address: 'uluna' }, '42']] });
  ok('a stake in pairs is read', live.staked[0].raw === '5000000' && live.rewards[0].key === 'native:uluna');
}

group('Terraport: unstaked and waiting to be withdrawn');
{
  // the real answer for an address that unstaked 282,943 TERRA on 13 Oct
  const d = P.dynamicStake({ unlock_period_seconds: 1209600 }, {
    staked_assets: [], pending_rewards: [[{ asset_type: 'native', address: 'uluna' }, '0']],
    total_rewards_withdrawn: [[{ asset_type: 'native', address: 'uluna' }, '246616874642'], [{ asset_type: 'native', address: 'uusd' }, '0']],
    pending_unstakes: [{ asset: { asset_type: 'cw20', address: 'terra1ex0h' }, amount: '282943314837',
                         unlock_time: 1793141533, time_remaining: 0, is_unlocked: true }] });
  ok('the unstake is there', d.unstakes.length === 1 && d.unstakes[0].raw === '282943314837');
  ok('and ready', d.unstakes[0].ready === true && d.unstakes[0].key === 'cw20:terra1ex0h');
  ok('earned so far, zeros dropped', d.withdrawn.length === 1 && d.withdrawn[0].raw === '246616874642');
}

group('Juris staking');
{
  const j = P.jurisStake({ bonded: '0', tiered: [
    { owner: 'me', id: '158', amount: '21854512466771', release: 1824087289, tier: 'gold', materialized: false },
    { owner: 'me', id: '1646', amount: '58646024935651', release: 1852999388, tier: 'gold', materialized: false }],
    released: [], voting_power: '96600636' });
  ok('two locks', j.locks.length === 2);
  ok('amount and release', j.locks[1].raw === '58646024935651' && j.locks[1].release === 1852999388);
  ok('tier', j.locks[0].tier === 'gold');
}

group('Juris staking_v2 (Dec 2026): user_info has counts only, the locks come from positions');
{
  // user_info as the migrated contract answered it on 9 Dec 2026
  const u = { bonded: '0', units: ['0', '0', '0', '0', '80500537402422'], open_positions: 2, voting_power: '96600644' };
  const mine = [{ id: '158', owner: 'me', amount: '21854512466771', tier: 'gold', release: 1824087289 },
                { id: '1646', owner: 'me', amount: '58646024935651', tier: 'gold', release: 1852999388 }];
  const j = P.jurisStake(u, mine);
  ok('the two locks, from the positions list', j.locks.length === 2 && j.locks[0].raw === '21854512466771' && j.locks[1].release === 1852999388);
  ok('voting power still read', j.power === '96600644');
  ok('without positions: nothing invented', P.jurisStake(u).locks.length === 0);

  // positions_by_owner, read page by page (defi.js)
  const defi = fs.readFileSync(path.join(SRC, 'defi.js'), 'utf8');
  const body = defi.slice(defi.indexOf('const JURIS_PAGE ='), defi.indexOf('\n}\n', defi.indexOf('async function jurisPositions(')) + 3);
  class Silent extends Error {}
  const mk = (all, failAt) => {
    const asked = [];
    const q = async (c, msg) => { const m = msg.positions_by_owner; asked.push(m.start_after || '-');
      if (failAt !== undefined && asked.length === failAt) throw new Silent('busy');
      const mine = all.filter(p => p.owner === m.owner);
      const from = m.start_after ? mine.findIndex(p => p.id === m.start_after) + 1 : 0;
      return mine.slice(from, from + m.limit); };
    return { asked, walk: new Function('q', 'Silent', body + '\nreturn jurisPositions;')(q, Silent) };
  };
  const two = [{ id: '1', owner: 'me', amount: '7', tier: 'gold', release: 1 }, { id: '6001', owner: 'me', amount: '7', tier: 'gold', release: 1 },
               { id: '2', owner: 'other', amount: '5', tier: 'gold', release: 1 }];
  {
    const W = mk(two);
    const got = await W.walk('c', 'me', 2);
    const j = P.jurisStake({ bonded: '0', open_positions: 2, voting_power: '0' }, got);
    ok('positions far apart (ids 1 and 6001): both read, 14 units', j.locks.length === 2 && j.locks.reduce((a, l) => a + Number(l.raw), 0) === 14 && W.asked.length === 1);
  }
  {
    const many = Array.from({ length: 45 }, (_, i) => ({ id: String(100 + i), owner: 'me', amount: '1', tier: 'gold', release: 1 }));
    const W = mk(many);
    const got = await W.walk('c', 'me', 45);
    ok('more than a page: read page by page, start_after the last id', got.length === 45 && W.asked.join() === '-,129', W.asked.join());
  }
  {
    let threw = null;
    try { await mk(two).walk('c', 'me', 3); } catch (e) { threw = e; }
    ok('fewer positions than open_positions: not used (throws, the last complete result stays)', threw instanceof Silent);
  }
  {
    const many = Array.from({ length: 45 }, (_, i) => ({ id: String(100 + i), owner: 'me', amount: '1', tier: 'gold', release: 1 }));
    let threw = null;
    try { await mk(many, 2).walk('c', 'me', 45); } catch (e) { threw = e; }
    ok('a page that fails: throws, the last complete result stays', threw instanceof Silent);
  }
  ok('a read that throws Silent keeps what was known (readJob returns FAILED)', /if \(!\(e instanceof Silent\)\)[\s\S]{0,200}return FAILED;/.test(defi));
  ok('none open: nothing asked', (await mk(two).walk('c', 'me', 0)).length === 0);

  // rewards and the actions
  const rw = P.jurisRewards([{ denom: { native_token: { denom: 'uluna' } }, amount: '621186571' },
    { denom: { native_token: { denom: 'ibc/0BB9' } }, amount: '6993' }, { denom: { native_token: { denom: 'uusd' } }, amount: '1149879' },
    { denom: { native_token: { denom: 'ibc/F521' } }, amount: '0' }]);
  ok('v2 rewards from user_rewards: three coins, the zero dropped', rw.length === 3 && rw[0].key === 'native:uluna' && rw[0].raw === '621186571' && rw[2].key === 'native:uusd');
  ok('the reader marks every read: v2 true or false', /data: \{ released: j\.released, v2: v2 \}/.test(defi) && /const v2 = !!u && !Array\.isArray\(u\.tiered\);/.test(defi));
  // the actions, as the position page builds them
  const actionsOf = new Function('fmt', 'human', 'META', 'part', 'scaleRaw', 'amt', 'assetObj',
    defi.slice(defi.indexOf('function actionsOf(p){'), defi.indexOf('\n}\n', defi.indexOf('function actionsOf(p){')) + 3) + '\nreturn actionsOf;')(
    String, () => 0, {}, x => x, x => x, () => 0, x => x);
  const juris = data => ({ src: 'juris', contract: 'terra1rta0', holds: [], rewards: [{ key: 'native:uluna', raw: '621186571' }], data });
  const claims = p => actionsOf(p).filter(a => a.id === 'claim').map(a => JSON.stringify(a.steps()[0].msg));
  ok('a Juris position saved by an earlier version (no v2 field): no Claim', claims(juris({ released: '0' })).length === 0);
  ok('the refresh fails, the saved record stays: still no Claim', claims(juris({ released: '0' })).length === 0);
  ok('a read that confirms v1: Claim with withdraw_rewards is back', claims(juris({ released: '0', v2: false })).join() === '{"withdraw_rewards":{}}');
  ok('a v2 read: no Claim', claims(juris({ released: '0', v2: true })).length === 0);
  ok('Withdraw released also only for a confirmed v1', actionsOf(juris({ released: '5' })).every(a => a.id !== 'released') && actionsOf(juris({ released: '5', v2: false })).some(a => a.id === 'released'));
  ok('and Claim all only takes positions that have a claim action', /const a = actionsOf\(p\)\.filter\(a => a\.id === 'claim'\)\[0\];\s*return a \?/.test(defi));
}

group('GRDX staking');
{
  const g = P.grdxStake({ token_address: 'terra16hzl' }, null);
  ok('refused means nothing staked', g.staked === '0' && g.token === 'cw20:terra16hzl');
  ok('an amount in an object is found', P.grdxStake({}, { amount: '77' }).staked === '77');
  ok('a list is summed', P.grdxStake({}, [{ amount: '2' }, { amount: '3' }]).staked === '5');
}

group('the sweep over every staking contract');
{
  const src = fs.readFileSync(path.join(SRC, 'defi.js'), 'utf8');
  const i = src.indexOf('function sweepDue(');
  const sweepDue = new Function(src.slice(i, src.indexOf('\n', i)) + '\nreturn sweepDue;')();
  ok('the first scan of an address sweeps', sweepDue({}, false) === true && sweepDue(null, false) === true);
  ok('a later scan does not', sweepDue({ swept: Date.now() - 86400000 }, false) === false);
  ok('Scan again always does', sweepDue({ swept: Date.now() }, true) === true);
  ok('defi.js asks sweepDue before sweeping', /let sweep = sweepDue\(was, full\);/.test(src) && /if \(sweep\) \{/.test(src));
}

group('Garuda order book');
{
  const o = P.orders({ orders: [{ id: 100, owner: 'me', offer_asset: { cw20: 'terra1wsmy' }, offer_amount: '25514445715',
                                  ask_asset: { native: 'uluna' }, ask_amount: '1000' }] });
  ok('an open order', o.length === 1 && o[0].id === '100' && o[0].give.raw === '25514445715' && o[0].get.key === 'native:uluna');
  // Garuda's own answer for order #100 on columbus-5 (30 Oct 2026): cancelled,
  // with the unsold part in remaining_offer
  const real = { id: 100, owner: 'terra1jhtm', offer_asset: { cw20: 'terra1wsmy' }, offer_amount: '25514445715',
    remaining_offer: '4544135712', ask_asset: { native: 'uluna' }, min_receive: '87893320273',
    filled_offer_amount: '20970310003', filled_receive_amount: '72022756963', status: 'cancelled',
    created_at: 1780071074, deadline: null, filled_at: null };
  ok('a cancelled order is not a position', P.orders({ orders: [real] }).length === 0);
  ok('a filled or expired one neither', P.orders({ orders: [Object.assign({}, real, { status: 'filled' }), Object.assign({}, real, { status: 'Expired' })] }).length === 0);
  const open = P.orders({ orders: [Object.assign({}, real, { status: 'open' })] });
  ok('an open one counts what is left to sell (remaining_offer), not the whole order',
    open.length === 1 && open[0].give.raw === '4544135712', open[0] && open[0].give.raw);
  ok('a partly filled open order is still open', P.orders({ orders: [Object.assign({}, real, { status: 'partially_filled' })] }).length === 1);
}
