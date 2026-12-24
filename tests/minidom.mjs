/* A page small enough for the tests: HTML drawn by a real module, parsed into
   nodes that i18n.js can walk. Enough for whole, balanced markup; not a browser. */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

const VOID = new Set(['br', 'img', 'input', 'hr', 'path', 'circle', 'rect', 'use']);
const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
export function parse(html){
  const mk = (tag, attrs, parent) => ({ tag, attrs, parentElement: parent, kids: [],
    matches(sel){ return sel.split(',').some(x => { x = x.trim();
      if (x[0] === '[') return x.slice(1, -1) in this.attrs;
      if (x[0] === '.') return (this.attrs.class || '').split(/\s+/).includes(x.slice(1));
      return x === this.tag; }); },
    closest(sel){ for (let e = this; e; e = e.parentElement) if (e.matches(sel)) return e; return null; },
    hasAttribute(n){ return n in this.attrs; }, getAttribute(n){ return n in this.attrs ? this.attrs[n] : null; }, setAttribute(n, v){ this.attrs[n] = String(v); } });
  const root = mk('body', {}, null), texts = [];
  let at = root;
  for (const m of html.matchAll(/<\/([\w-]+)>|<([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (m[1]) { if (at.tag === m[1] && at.parentElement) at = at.parentElement; }
    else if (m[2]) {
      const attrs = {};
      for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = unesc(a[2] || '');
      const e = mk(m[2], attrs, at); at.kids.push(e);
      if (!m[4] && !VOID.has(m[2])) at = e;
    } else if (m[5].trim()) { const t = { nodeValue: unesc(m[5]), parentElement: at }; at.kids.push(t); texts.push(t); }
  }
  return { root, texts, has: s => texts.some(t => t.nodeValue.trim() === s), all: () => texts.map(t => t.nodeValue.trim()) };
}
// the translator of i18n.js, over the texts of a parsed page
export async function translator(dir){
  const { DICT } = await import(pathToFileURL(path.join(dir, 'i18n-dict.js')).href);
  const src = fs.readFileSync(path.join(dir, 'i18n.js'), 'utf8');
  const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const env = new Function('DICT', `let LANG = 'en', PATS = [];
    const SKIP = ${JSON.stringify(src.match(/const SKIP = '([^']+)'/)[1])};
    const ORIG = new WeakMap(), WROTE = new WeakMap();
    ${cut('const scopeOf = k =>', 'function doPh(')}
    ${cut('function doText(n){', 'function doKeyed(')}
    return { set: l => { LANG = l; buildPats(); }, doText };`)(DICT);
  return (page, lang) => { env.set(lang); page.texts.forEach(env.doText); return page; };
}
