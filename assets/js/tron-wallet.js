/* The buyer's Tron wallet for the USDT <-> LUNC swap: it pays the USDT.

   Two ways in, one shape out ({ kind, name, address, sign(tx) }):
   - TronLink, injected in the page (the browser extension, or the TronLink
     app's own browser): asked for its account, then for each signature.
   - WalletConnect, for every other case (the Telegram mini app, a phone
     browser, another Tron wallet): a session over Reown's relay, opened
     with a QR code or a link. The client is loaded only when picked.

   The wallet only signs: the transaction is built and checked by this
   wallet (tron-tx.js), and a wallet on the other Tron network is refused
   before anything is signed. Nothing here sees the Terra key. */

// The CAIP-2 id of each network, as in @tronweb3/walletconnect-tron (Nile
// 0xcd8690dc, Shasta 0x94a9059e). WalletConnect's own chain table swaps the
// two testnets; the TronLink app follows the TRON packages (asked for
// 0x94a9059e it shows "Shasta Testnet"). A list, so a network could take more.
const CHAINS = { testnet: ['tron:0xcd8690dc'], mainnet: ['tron:0x2b6653dc'] };     // Nile, Tron mainnet
const METHODS = ['tron_signTransaction', 'tron_signMessage'];

let CURRENT = null;                     // the connected wallet, or null
const listeners = new Set();
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const changed = () => listeners.forEach(fn => { try { fn(CURRENT); } catch (e) {} });
export const current = () => CURRENT;

/* ---------- TronLink ---------- */
export const hasTronLink = () => typeof window !== 'undefined' && !!(window.tronLink || window.tronWeb);
// the network a TronLink is on, from its node's address
function tronLinkNet(tw){
  const host = String((tw && tw.fullNode && tw.fullNode.host) || '').toLowerCase();
  if (!host) return '';
  if (/nile/.test(host)) return 'testnet';
  if (/shasta/.test(host)) return 'shasta';
  return 'mainnet';
}
const tlAddress = () => window.tronWeb && window.tronWeb.defaultAddress && window.tronWeb.defaultAddress.base58;
// onWait(text): what the page shows while TronLink waits for the person
export async function connectTronLink(netName, onWait = () => {}){
  if (!hasTronLink()) throw new Error('TronLink was not found in this browser. Install the TronLink extension, or open Frontier in the TronLink app, or use WalletConnect.');
  if (window.tronLink && window.tronLink.request) {
    // a locked TronLink answers without opening anything (no window to
    // unlock it from a page): the person is told to open it, and the
    // connection goes on by itself once it is unlocked
    const ask = window.tronLink.request({ method: 'tron_requestAccounts' });
    const r = await Promise.race([ask, new Promise(res => setTimeout(() => res({ code: 'slow' }), 1500))]);
    if (r && r.code === 4001) throw new Error('Connection refused in TronLink.');
  }
  const until = Date.now() + 120000;
  let told = false, asked = false;
  while (!tlAddress() && Date.now() < until) {
    if (!told) { told = true; onWait('TronLink is locked: click the TronLink icon in the browser toolbar and enter your password. Frontier connects as soon as it is unlocked.'); }
    await new Promise(r => setTimeout(r, 500));
    // unlocked now but this site not connected yet: ask once more, which
    // opens TronLink's own connect window (the first ask went unanswered)
    if (!asked && !tlAddress() && window.tronLink && window.tronLink.ready && window.tronLink.request) {
      asked = true;
      onWait('Confirm the connection in TronLink.');
      try { const r = await window.tronLink.request({ method: 'tron_requestAccounts' }); if (r && r.code === 4001) throw new Error('Connection refused in TronLink.'); }
      catch (e) { onWait(''); throw e; }
    }
  }
  onWait('');
  const tw = window.tronWeb;
  const address = tlAddress();
  if (!address) throw new Error('TronLink stayed locked. Unlock it (its icon in the browser toolbar) and press TronLink again.');
  const on = tronLinkNet(tw);
  if (on && on !== netName) throw new Error('TronLink is on ' + (on === 'testnet' ? 'Nile' : on) + '. Switch it to ' + (netName === 'testnet' ? 'Nile testnet' : 'Tron mainnet') + ' and connect again.');
  CURRENT = {
    kind: 'tronlink', name: 'TronLink', address: address,
    async sign(tx){
      const w = window.tronWeb;
      if (!w || !w.defaultAddress || w.defaultAddress.base58 !== address) throw new Error('TronLink switched account. Connect again.');
      const n = tronLinkNet(w);
      if (n && n !== netName) throw new Error('TronLink switched network. Switch it back to ' + (netName === 'testnet' ? 'Nile' : 'mainnet') + '.');
      return w.trx.sign(tx);
    }
  };
  changed();
  return CURRENT;
}

/* ---------- WalletConnect ---------- */
let WC = null, WC_LOADING = null;
const WC_FLAG = 'fw:tron:wc';
async function client(projectId){
  if (WC) return WC;
  if (!WC_LOADING) WC_LOADING = (async () => {
    const { SignClient } = await import('../../vendor/walletconnect-sign.mjs');
    WC = await SignClient.init({
      projectId: projectId,
      metadata: { name: 'Frontier Wallet', description: 'Terra Classic wallet: USDT on Tron for LUNC',
        url: location.origin, icons: [location.origin + '/favicon.ico'] }
    });
    WC.on('session_delete', () => { if (CURRENT && CURRENT.kind === 'walletconnect') { CURRENT = null; changed(); } });
    WC.on('session_expire', () => { if (CURRENT && CURRENT.kind === 'walletconnect') { CURRENT = null; changed(); } });
    return WC;
  })().catch(e => { WC_LOADING = null; throw e; });
  return WC_LOADING;
}
function fromSession(c, session, netName){
  const accs = (session.namespaces.tron && session.namespaces.tron.accounts) || [];
  let chain = null, acc = null;
  for (const ch of CHAINS[netName] || []) { acc = accs.find(a => a.indexOf(ch + ':') === 0); if (acc) { chain = ch; break; } }
  if (!acc) { console.warn('[tron-wc] no ' + netName + ' account in the session:', accs); return null; }
  console.info('[tron-wc] connected on', chain);
  const address = acc.slice(chain.length + 1);
  const v1 = session.sessionProperties && session.sessionProperties.tron_method_version === 'v1';
  const name = (session.peer && session.peer.metadata && session.peer.metadata.name) || 'Tron wallet';
  return {
    kind: 'walletconnect', name: name, address: address, topic: session.topic,
    async sign(tx){
      // the two parameter shapes Tron wallets take (as @tronweb3/walletconnect-tron);
      // a wallet that refuses one as invalid parameters is asked once with the other
      const flat = { address: address, transaction: tx }, nested = { address: address, transaction: { transaction: tx } };
      const ask = params => c.request({ topic: session.topic, chainId: chain, request: { method: 'tron_signTransaction', params: params } });
      let r;
      try { r = await ask(v1 ? flat : nested); }
      catch (e) {
        if (!/invalid method param/i.test((e && e.message) || '')) throw e;
        console.warn('[tron-wc] the wallet refused the', v1 ? 'v1' : 'nested', 'parameters; trying the other shape');
        r = await ask(v1 ? nested : flat);
      }
      return r && r.result ? r.result : r;
    }
  };
}
// a session made earlier on this device, if still alive
export async function restoreWalletConnect(projectId, netName){
  if (!projectId) return null;
  // only where a session was opened here before: no relay connection for nobody
  try { if (localStorage.getItem(WC_FLAG) !== netName) return null; } catch (e) { return null; }
  const c = await client(projectId);
  const s = c.session.getAll().filter(x => x.expiry * 1000 > Date.now()).pop();
  const w = s && fromSession(c, s, netName);
  if (w) { CURRENT = w; changed(); }
  return w;
}
// pairing: onUri(uri) shows the QR code and link; resolves once the wallet approves
export async function connectWalletConnect(projectId, netName, onUri){
  if (!projectId) throw new Error('WalletConnect is not set up for this network.');
  const c = await client(projectId);
  const { uri, approval } = await c.connect({ optionalNamespaces: { tron: { chains: CHAINS[netName], methods: METHODS, events: [] } } });
  if (uri) onUri(uri);
  const session = await approval();
  const w = fromSession(c, session, netName);
  if (!w) {
    try { await c.disconnect({ topic: session.topic, reason: { code: 6000, message: 'wrong network' } }); } catch (e) {}
    throw new Error('The wallet connected without a ' + (netName === 'testnet' ? 'Nile testnet' : 'Tron mainnet') + ' account. Switch its network and connect again.');
  }
  CURRENT = w;
  try { localStorage.setItem(WC_FLAG, netName); } catch (e) {}
  changed();
  return w;
}

export async function disconnect(){
  const w = CURRENT;
  CURRENT = null;
  changed();
  if (w && w.kind === 'walletconnect') { try { localStorage.removeItem(WC_FLAG); } catch (e) {} }
  if (w && w.kind === 'walletconnect' && WC) { try { await WC.disconnect({ topic: w.topic, reason: { code: 6000, message: 'disconnected' } }); } catch (e) {} }
}
