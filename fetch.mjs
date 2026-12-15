import fs from 'node:fs';
import { XMLParser } from 'fast-xml-parser';
const MAXAGE = 48 * 36e5, PER = 40;
const px = new XMLParser({ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', trimValues: true});
const arr = x => x == null ? [] : Array.isArray(x) ? x : [x];
const txt = x => x == null ? '' : typeof x === 'object' ? String(x['#text'] ?? '') : String(x);
const ENT = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
const dec = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  try { return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)); } catch { return ' '; }
});
const tags = h => String(h || '').replace(/<[^>]*>/g, ' ');
const strip = h => dec(tags(dec(tags(h)))).replace(/\s+/g, ' ').trim();
const BADIMG = /pixel|spacer|blank|1x1|feedburner|doubleclick|emoji|gravatar|avatar|logo|sprite|\.gif(\?|$)|data:image/i;
const fixImg = (u, base) => { try { u = new URL(String(u || '').trim(), base).href.replace(/^http:\/\//i, 'https://'); } catch { return ''; } return /^https:\/\//i.test(u) ? u : ''; };
function pickImg(html, base){
  for (const m of String(html || '').matchAll(/<img\b[^>]*>/gi)){
    const t = m[0], src = (/data-(?:lazy-)?(?:src|original)=["']([^"']+)/i.exec(t) || [])[1] || (/\bsrcset=["']\s*([^\s"',]+)/i.exec(t) || [])[1] || (/\bsrc=["']([^"']+)/i.exec(t) || [])[1];
    if (!src || BADIMG.test(src)) continue;
    const w = +(/\bwidth=["']?(\d+)/i.exec(t) || [])[1]; if (w && w < 80) continue;
    const u = fixImg(src, base); if (u) return u;
  }
  return '';
}
export function parseFeed(xml){
  const j = px.parse(String(xml).replace(/^\uFEFF/, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''));
  const items = [...arr(j?.rss?.channel?.item), ...arr(j?.['rdf:RDF']?.item), ...arr(j?.feed?.entry)];
  if (!items.length) throw new Error('flux vide');
  return items.map(n => {
    let link = '';
    const ls = arr(n.link);
    const l0 = ls.find(l => typeof l === 'object' && (!l['@_rel'] || l['@_rel'] === 'alternate') && l['@_href']) || ls.find(l => typeof l === 'object' && l['@_href']);
    link = l0 ? l0['@_href'] : txt(ls.find(l => typeof l !== 'object') ?? (ls[0] && ls[0]['#text'])) || txt(n.guid);
    const enc = txt(n['content:encoded'] ?? n.content), desc = txt(n.description) || txt(n.summary) || enc;
    let img = '';
    for (const e of arr(n.enclosure)) if (/image/i.test(e['@_type'] || '') || /\.(jpe?g|png|webp)/i.test(e['@_url'] || '')){ img = e['@_url']; break; }
    const med = [...arr(n['media:content']), ...arr(n['media:thumbnail']), ...arr(n['media:group']?.['media:content']), ...arr(n['media:group']?.['media:thumbnail'])];
    if (!img) for (const e of med) if (e['@_url'] && (!e['@_medium'] || e['@_medium'] === 'image') && !/video/i.test(e['@_type'] || '')){ img = e['@_url']; break; }
    if (img) img = fixImg(img, link);
    if (!img) for (const h of [enc, txt(n.description), txt(n.summary)]){ img = pickImg(h, link); if (img) break; }
    const d = Date.parse(txt(n.pubDate) || txt(n.published) || txt(n.updated) || txt(n['dc:date']) || txt(n.date));
    return {title: strip(txt(n.title)), link: String(link).trim(), date: isNaN(d) ? 0 : d, desc: strip(desc).slice(0, 300), mt: strip(enc).slice(0, 600), img};
  });
}
function decode(buf, ct){
  let cs = (/charset=["']?([\w-]+)/i.exec(ct || '') || [])[1];
  if (!cs) cs = (/encoding=["']([\w-]+)/i.exec(Buffer.from(buf).subarray(0, 300).toString('latin1')) || [])[1];
  try { return new TextDecoder(cs || 'utf-8').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}
async function grab(url){
  let err;
  for (let k = 0; k < 2; k++){
    try {
      const r = await fetch(url, {redirect: 'follow', signal: AbortSignal.timeout(12000), headers: {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', 'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8'}});
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const now = Date.now(), all = parseFeed(decode(new Uint8Array(await r.arrayBuffer()), r.headers.get('content-type')))
        .filter(i => i.title && /^https?:\/\//i.test(i.link));
      const dated = all.filter(i => i.date >= now - MAXAGE).sort((a, b) => b.date - a.date).slice(0, PER);
      return [...dated, ...all.filter(i => !i.date).slice(0, 5)];
    } catch (e) { err = e; }
  }
  throw err;
}
if (process.argv[1] && process.argv[1].endsWith('fetch.mjs')){
  const urls = JSON.parse(fs.readFileSync(process.env.SOURCES || 'sources.json', 'utf8')), feeds = {};
  let i = 0, ok = 0;
  await Promise.all(Array.from({length: 40}, async () => {
    while (i < urls.length){ const u = urls[i++]; try { feeds[u] = await grab(u); ok++; } catch { feeds[u] = null; } }
  }));
  console.log(ok + ' / ' + urls.length + ' flux lus');
  if (ok < urls.length * 0.2){ console.error('trop d’échecs : on garde la version précédente'); process.exit(1); }
  fs.mkdirSync('site', {recursive: true});
  fs.writeFileSync('site/feeds.json', JSON.stringify({t: Date.now(), ok, total: urls.length, feeds}));
}
