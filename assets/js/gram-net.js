/* The GRAM <-> LUNC swap's own network settings.

   The rest of the wallet is columbus-5 only. The swap runs on mainnet
   (columbus-5 + TON) and keeps its testnet entry for testers, so it carries its own { chain, lcd } and
   hands it to tx.js; nothing outside the swap screen imports this file.
   Mainnet is a second entry here once the contracts are audited and deployed.
*/
const NETS = {
  testnet: {
    name: 'testnet',
    chain: 'rebel-2',
    claim_gas_max: 400000,          // the buyer's own claim of the LUNC: gas ceiling
    // Hexxagon's rebel-2 node: lcd.luncblaze.com answered 502 from 17 Dec 2026
    lcd: 'https://lcd.terra-classic.hexxagon.dev',
    // offers Worker (delfos-hub/widgets offers-worker), Delfos Hub account
    worker: 'https://htlc-offers-testnet.delfoshub-team.workers.dev',
    // contracts/htlc-swap on rebel-2, instantiated with no admin
    htlc: 'terra16zz7rtpkwurte9srfznaa3ctj35xk8k3rgvpm2n7e6s4lr0sssrssxd34z',
    // contracts/htlc-swap-ton build: a TON lock is trusted only with this code
    tonCodeHash: '39D4C6CCA7AEC5DBEA9FD5BBC5B28CD0BADB04B8E99822FC241075B9FC58172C',
    // the lock's compiled code (contracts/htlc-swap-ton/build/htlc.json), checked against tonCodeHash
    tonCode: 'te6ccgECDwEAAvsAART/APSkE/S88sgLAQIBIAIDAgFIBAUCRvLXLCMbYwtM4wLXLCOTKzOs4wLXLCNjextcMZSED/Lw4PI/DA0B4ND4kZEw4CDHAJF/jhMg10nCH5gg1wsfwADDAJFw4sMA4o4oMO1E0NMH0/8x+gAx+gAx0x8x0/8x1DH0BDHRIJTAAcMAkjB/4vLgbeDXLCNjextc4wLXLCMbYwtMk/LAbuDXLCOTKzOsMZPywG7g8j8GAgEgCAkB/jDtRNDTB9P/+gD6ANMf0//U9ATRB/LQZfgjIIECWKAku5qCCAk6gKAjvsMAkjBw4vLgZyDQ+kj6SPpI0QL6RDCSMHCX+kQwwADDAOKX+kQwwADDAJIwcOLy4GwkwgCOEPgnbxBTVKCCCvrwgKC+wwCRcOLy4GjIz4QGFsv/UAQHAB76Alj6Assfy//M9ADJ7VQCAUgKCwAPvjZkEFfXhAQATbXrvaiaGmDmOn/mP0AGP0AGOmPmOn/mOoY+gJokDdJGDhwaGn/6MABFtEHdqJoaYPp//0AfQBpj+n/6noCGOjofSR9JH0kaIgiogHAB/u1E0NMH0//6APoA0x/T/9T0BDHRB9cL/ybAATcG8uBm+CMiufLgaSXIy//PUPkCJbry4Gv4ACTIy/8mzwv/ycjPjxgABI0HwAAAAAAAAAAAAAAAAAAAAAAAAAAAGh0bGMtY2xhaW2DPFnHPC2HMyXL7AFRzJgjIy//JyM+EChgOANow7UTQ0wfT//oA+gDTH9P/1PQE0SfAAZI3f5cnwAA4B8MA4vLgZvgjI77y4Gr4ACDIz4QOF8v/UAX6AlAD+gLLH8v/EswS9ADJ7VTQ+kgx+kj6SDHRggiYloBy+wLIz4UI+lJwzwtuyYEAgvsAAMTL/1j6AgH6AhLLH8v/FMwS9ADJ7VQC0PpI+kj6SNHIz4UIE/pSUAT6AnDPC2rJc/sAIcIAjhHIz4UI+lIB+gJwzwtqyXP7AJFb4oIImJaAcvsCyM+FCPpScM8LbsmBAIL7AA==',
    tonChain: '-3',                 // TON Connect: '-3' testnet, '-239' mainnet
    // the testnet relayer's public address (a Cloudflare Tunnel on the relayer
    // server); the Buy tab still lets testers point to another one
    relayer: 'https://relayer-testnet.delfos-hub.net',
    tonConnectScript: 'vendor/tonconnect-ui-3.0.2.min.js',
    // back to the wallet from the TON wallet after paying (audit round 3, D2)
    twaReturnUrl: 'https://t.me/Frontier_WalletBot/gramtest',
    tonApi: 'https://testnet.toncenter.com/api/v2',
    // The swap rules this wallet trades under on this network (audit round 3,
    // B3). The offers Worker publishes its own copy in /offers; a Worker whose
    // rules differ is refused, never followed, since these numbers decide where
    // fees go and how much time each side has. Only the burn tax may move (a
    // chain parameter), between min_tax_bps and max_tax_bps: a floor too, or a
    // Worker saying 0 would let a seller lock too little LUNC for the buyer to
    // receive after the burn tax (review of #20). Must match the Worker's config.
    policy: {
      tip_address: 'kQDv5WLiT79cdIQjT9KE1BWeyomLMz7H8iRnW5_ef7LkgU7j',
      min_tip: '5000000',
      fee_bps: 0,
      answer_window_sec: 900,
      t_terra_sec: 1200,
      terra_gap_sec: 900,
      min_terra_left_sec: 900,
      min_ton_left_sec: 3300,
      report_slack_sec: 300,          // the Worker takes an answer while the lock has min_terra_left - this left
      min_tax_bps: 50,
      max_tax_bps: 100,
      min_deal: null,                 // nanoGRAM per deal; null = no limit
      max_deal: null,
      max_open_takes_per_taker: 3     // buys one address may have waiting for an answer
    },
    tonExplorer: 'https://testnet.tonviewer.com/',
    terraExplorer: 'https://finder.terraclassic.community/rebel-2/tx/',
    // USDT on Tron for LUNC (tron-swap.js), Tron's Nile testnet. The same
    // offers Worker (/tron/...) and the same Terra HTLC; the relayer claims
    // both sides. Pinned as the TON rules are (audit round 3, B3): the
    // Worker's /tron/policy must name exactly these, or nothing is answered.
    // A network without a `tron` entry shows the Tron card as coming soon.
    tron: {
      api: 'https://nile.trongrid.io',
      htlc: 'TKeWhoPXSVtkcbYNGVevhk2zuQ72qj7j1j',        // contracts/htlc-tron HtlcTron, deployed on Nile 10 Dec 2026 (fee never blocks the seller, widgets#87)
      // the first deploy (23 Nov 2026): purchases saved before each one kept its
      // contract were made there, and are followed and refunded there
      htlc_before: 'TXynruvCEcaBPK8YSdXhLPs1kZbAtYAJh1',
      usdt: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',        // the test USDT-TRC20 the e2e runs use
      fee_to: 'TKsU8iuie9RWvysdNEmPbXH4c5L9ozzJLp',      // the testnet treasury
      relayer: 'TG8HLGQcipX7tYXf5hDFf2oCazjFahTrBp',     // the testnet relayer's Tron address
      fee_bps: 30,                                        // the Delfos fee: 0.3%
      min_fee: '1000000',                                 // at least 1 USDT
      explorer: 'https://nile.tronscan.org/#/transaction/',
      // WalletConnect (Reown project "Frontier Wallet", team Delfos): how a
      // buyer pays from a Tron wallet that is not injected in the page.
      // Public by design; the project only accepts Frontier's own domains.
      walletconnect: '4a449b5a97773098e9d23113386add22'
    }
  }
};

// Mainnet: the agreed launch parameters (team chat 25-26 Oct 2026, audit
// round 3 E). Not selectable until every REPLACE_ value is filled at deploy
// time (ready: true then); the Worker's env.mainnet in offers-worker/
// wrangler.jsonc must carry the same numbers, and the relayer checks the tip
// address and minimum tip against that Worker when it starts.
NETS.mainnet = {
  name: 'mainnet',
  ready: true,
  chain: 'columbus-5',
  // the buyer's own claim: the first mainnet claim used 382k gas and paid
  // 14.1 LUNC (the relayer's), the wallet estimated 13.3; 800k x 28.325 = 22.66
  claim_gas_max: 800000,
  lcd: 'https://terra-classic-lcd.publicnode.com',
  // a second, independent node: the seller's lock is read from both before
  // the buyer's secret leaves the device (audit round 4, B3)
  lcd2: 'https://lcd.terra-classic.hexxagon.io',
  // offers Worker htlc-offers-mainnet, Delfos Hub account (widgets#55)
  worker: 'https://htlc-offers-mainnet.delfoshub-team.workers.dev',
  // htlc-swap code 11746, instantiated on columbus-5 with no admin
  // instantiated 4 Nov 2026 (tx 4DEA0CAC...4C75), code hash 4b1b645e...cfae = artifacts/htlc_swap.wasm
  htlc: 'terra1hddx7gvnxmtefp2jc93qvrcuy9t54x8wlcecu59q0p057jms47dq3r6ywm',
  tonCodeHash: NETS.testnet.tonCodeHash,
  tonCode: NETS.testnet.tonCode,
  tonChain: '-239',
  relayer: 'https://relayer.delfos-hub.net',
  tonConnectScript: NETS.testnet.tonConnectScript,
  // no Mini App return on mainnet: the swap runs in Frontier Web, where TON
  // Connect comes back by itself (R4-B1; the bot becomes a plain bot)
  twaReturnUrl: '',
  // where the mainnet swap is offered: Frontier Web's own addresses only, never
  // the Mini App's, which is being retired (a deal's secret stays with the
  // address it was started on)
  origins: ['https://wallet.delfos-hub.net', 'https://frontier-web-26s.pages.dev',
    'https://frontier-gram-test-e3v.pages.dev', 'http://localhost:8080', 'http://127.0.0.1:8080'],
  tonApi: 'https://toncenter.com/api/v2',
  tonExplorer: 'https://tonviewer.com/',
  terraExplorer: 'https://finder.terraclassic.community/columbus-5/tx/',
  policy: {
    tip_address: 'EQCJoQe2ZL8tMvcT4LUNzVYana45p1kFDr8upKfiN5qWyJjX',   // TON treasury multisig, 2-of-3 (Joker, Pablo, Nans)
    min_tip: '50000000',              // 0.05 GRAM
    fee_bps: 30,                      // 0.3%
    answer_window_sec: 1800,
    t_terra_sec: 21600,               // the seller's LUNC lock: 6 h
    terra_gap_sec: 86400,             // 24 h between the two locks
    min_terra_left_sec: 18000,        // 5 h the buyer keeps to claim
    min_ton_left_sec: 106800,         // window + 5 h + 24 h + 10 min
    report_slack_sec: 1800,           // an answer is taken while the lock has 5 h - 30 min left (audit E3)
    min_tax_bps: 150,                 // columbus-5 burn tax 0.015 (read 2026-10-28)
    max_tax_bps: 300,                 // a rise above 3% stops trading until an update
    min_deal: '5000000000',           // 5 GRAM
    max_deal: '500000000000',         // 500 GRAM
    max_open_takes_per_taker: 3
  },
  // USDT on Tron for LUNC, as on testnet above; the Worker's env.mainnet has the same values
  tron: {
    // the team-only trial (widgets#89): shown only on a device that opened the wallet
    // with ?usdt-trial=1 (0 ends it). Everyone else sees what they saw before. The
    // offers service holds the list of who may trade; this line goes at the opening
    trial: true,
    api: 'https://api.trongrid.io',
    htlc: 'REPLACE_WITH_MAINNET_HTLC_TRON',             // contracts/htlc-tron HtlcTron, the only mainnet deploy
    usdt: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',        // Tether USDT-TRC20
    fee_to: 'TJeNqksD561khcbyc6n9G25mxdSEF5PDDE',      // the Tron treasury multisig, 2-of-3 (Joker, Pablo, Nans)
    relayer: 'TUEYM4BebamtNDtHwBTnnfgY1V9JXn3jTu',
    fee_bps: 30,                                        // 0.3%
    min_fee: '1000000',                                 // at least 1 USDT
    explorer: 'https://tronscan.org/#/transaction/',
    walletconnect: NETS.testnet.tron.walletconnect
  }
};

// Mainnet once its entry is open. A tester can still use the test networks on
// their own device: open the wallet once with ?gramnet=testnet in its address
// (?gramnet=mainnet goes back). Outside a browser (tests) this is mainnet.
// The choice from a link lasts for that tab only (audit C2): a link must not
// move a wallet off mainnet for good, leaving its mainnet buys unwatched.
// On the test origins it is kept, as before, for testers.
const KEEP_NET_HOSTS = ['frontier-gram-test-e3v.pages.dev', 'localhost', '127.0.0.1'];
function pickNet(){
  try {
    const keep = KEEP_NET_HOSTS.includes(location.hostname);
    const where = keep ? localStorage : sessionStorage;
    const q = new URLSearchParams(location.search).get('gramnet');
    if (q === 'testnet' || q === 'mainnet') where.setItem('fw:gram:net', q);
    if (!keep) localStorage.removeItem('fw:gram:net');      // a choice kept from an older link
    if (where.getItem('fw:gram:net') === 'testnet') return NETS.testnet;
  } catch (e) { /* no browser here */ }
  return NETS.mainnet.ready ? NETS.mainnet : NETS.testnet;
}
function withTrial(net){
  if (!net.tron || !net.tron.trial) return net;
  try {
    const q = new URLSearchParams(location.search).get('usdt-trial');
    if (q === '1') localStorage.setItem('fw:usdt-trial', '1');
    if (q === '0') localStorage.removeItem('fw:usdt-trial');
    if (localStorage.getItem('fw:usdt-trial') === '1') return net;
  } catch (e) { /* no browser here, or no storage */ }
  return Object.assign({}, net, { tron: undefined });
}
const GRAM_NET = withTrial(pickNet());

// The Terms of Use the swap is offered under (terms.html). A new version id
// asks every user to accept again before their next offer or buy.
// 1.0: the text approved by the team on 28 Oct 2026, published 2 Nov 2026
// with the support contacts and the compensation claims procedure. The id is
// 1.0-final so that everyone who accepted the testnet draft accepts again;
// users see the label.
// 1.1: refunds pay the burn tax again, the wallet stays open until the LUNC
// arrives, the fallback claim and late answers described as they work (audit E).
const TERMS = { version: '1.1', label: '1.1', date: '2026-11-17', url: 'terms.html' };

export { GRAM_NET, NETS, TERMS };
