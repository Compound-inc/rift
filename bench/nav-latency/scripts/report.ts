/**
 * Aggregates raw benchmark runs into results/summary.json, results/summary.md
 * and a self-contained results/report.html (charts + table view).
 *
 *   bun run scripts/report.ts results/raw/<main>.json [results/raw/<zero-compressed>.json]
 *
 * The optional second file is a run with ZERO_WEBSOCKET_COMPRESSION on; its
 * Zero sessions are reported as extra modes (`zero+deflate`, `zero-eager+deflate`).
 */
import { readFileSync, writeFileSync } from 'node:fs'

type Nav = { threadId: string; dwell: number; ms: number; kind: 'first' | 'revisit' }
type Bytes = { http: number; httpDecoded: number; ws: number; requests: number; wsExtensions: string[] }
type Session = {
  mode: string
  profile: string
  rep: number
  error?: string
  coldSidebarMs: number
  navs: Nav[]
  renameLocalMs: number | null
  renameRemoteMs: number | null
  warmReloadThreadMs: number
  coldDeepLinkMs: number
  eagerDoneMs: number | null
  eagerCountAtFirstNav: number
  bytesCold: Bytes
  bytesAfterNavs: Bytes
}
type Profile = { name: string; label: string; rttMs: number }

const files = process.argv.slice(2)
if (files.length === 0) throw new Error('usage: report.ts <main.json> [zero-compressed.json]')
const main = JSON.parse(readFileSync(files[0], 'utf8')) as { profiles: Profile[]; results: Session[] }
const sessions: Session[] = [...main.results]
if (files[1]) {
  const extra = JSON.parse(readFileSync(files[1], 'utf8')) as { results: Session[] }
  for (const s of extra.results) if (s.mode.startsWith('zero')) sessions.push({ ...s, mode: `${s.mode}+deflate` })
}
const failed = sessions.filter((s) => s.error)
const ok = sessions.filter((s) => !s.error)

const MODE_ORDER = ['zero', 'zero-eager', 'fetch', 'hover', 'eager', 'zero+deflate', 'zero-eager+deflate']
const MODE_LABEL: Record<string, string> = {
  zero: 'Zero (as Rift ships it: hover preload)',
  'zero-eager': 'Zero + preload every sidebar thread',
  fetch: 'Plain fetch, no prefetch',
  hover: 'Router hover preload (TanStack intent)',
  eager: 'Hover + prefetch all + persisted cache',
  'zero+deflate': 'Zero, WebSocket compression on',
  'zero-eager+deflate': 'Zero eager, WebSocket compression on',
}
const modes = MODE_ORDER.filter((m) => ok.some((s) => s.mode === m))
const profiles = main.profiles.filter((p) => ok.some((s) => s.profile === p.name))

const quantile = (xs: number[], q: number) => {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const i = (s.length - 1) * q
  const lo = Math.floor(i)
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo)
}
const median = (xs: number[]) => quantile(xs, 0.5)
const r = (x: number | null) => (x == null ? null : Math.round(x))

type Cell = Record<string, unknown>
const summary: Record<string, Record<string, Cell>> = {}
for (const p of profiles) {
  summary[p.name] = {}
  for (const m of modes) {
    const ss = ok.filter((s) => s.profile === p.name && s.mode === m)
    if (ss.length === 0) continue
    const navs = ss.flatMap((s) => s.navs)
    const first = navs.filter((n) => n.kind === 'first')
    const byDwell = (d: number) => first.filter((n) => n.dwell === d).map((n) => n.ms)
    const remote = ss.map((s) => s.renameRemoteMs)
    summary[p.name][m] = {
      sessions: ss.length,
      firstNavs: first.length,
      dwell0: { p50: r(median(byDwell(0))), p95: r(quantile(byDwell(0), 0.95)) },
      dwell150: { p50: r(median(byDwell(150))), p95: r(quantile(byDwell(150), 0.95)) },
      dwell400: { p50: r(median(byDwell(400))), p95: r(quantile(byDwell(400), 0.95)) },
      firstUnder100Pct: Math.round((100 * first.filter((n) => n.ms < 100).length) / Math.max(1, first.length)),
      revisit: {
        p50: r(median(navs.filter((n) => n.kind === 'revisit').map((n) => n.ms))),
        p95: r(quantile(navs.filter((n) => n.kind === 'revisit').map((n) => n.ms), 0.95)),
      },
      coldSidebar: r(median(ss.map((s) => s.coldSidebarMs))),
      coldDeepLink: r(median(ss.map((s) => s.coldDeepLinkMs))),
      warmReload: r(median(ss.map((s) => s.warmReloadThreadMs))),
      renameLocal: r(median(ss.map((s) => s.renameLocalMs).filter((x): x is number => x != null))),
      renameRemote: remote.every((x) => x == null) ? null : r(median(remote.filter((x): x is number => x != null))),
      renameRemoteNever: remote.filter((x) => x == null).length,
      eagerDone: r(median(ss.map((s) => s.eagerDoneMs).filter((x): x is number => x != null))),
      kbWire: r(median(ss.map((s) => (s.bytesAfterNavs.http + s.bytesAfterNavs.ws) / 1024))),
      kbPayload: r(median(ss.map((s) => (s.bytesAfterNavs.httpDecoded + s.bytesAfterNavs.ws) / 1024))),
      kbWs: r(median(ss.map((s) => s.bytesAfterNavs.ws / 1024))),
      requests: r(median(ss.map((s) => s.bytesAfterNavs.requests))),
      wsCompression: [...new Set(ss.flatMap((s) => s.bytesAfterNavs.wsExtensions))].join(', ') || 'n/a',
    }
  }
}

const outDir = new URL('../results/', import.meta.url).pathname
writeFileSync(`${outDir}summary.json`, JSON.stringify({ files, failed: failed.length, summary }, null, 2))

// ---- Markdown summary ------------------------------------------------------
const fmt = (x: unknown) => (x == null ? '—' : String(x))
const md: string[] = [
  '# Navigation latency: Zero vs prefetching',
  '',
  `Sources: ${files.map((f) => '`' + f.split('/').pop() + '`').join(', ')}. ` +
    `${ok.length} sessions, ${failed.length} failed. Times are medians in ms (p95 in brackets).`,
  '',
]
for (const p of profiles) {
  md.push(`## ${p.label}`, '', '| Mode | No hover | Hover 150 | Hover 400 | First visits <100 ms | Revisit | Cold sidebar | Deep link (new browser) | Reload | Rename (other client) | Payload KB |', '|---|---|---|---|---|---|---|---|---|---|---|')
  for (const m of modes) {
    const c = summary[p.name][m] as Record<string, any>
    if (!c) continue
    const remote = c.renameRemote == null ? 'never' : `${c.renameRemote}${c.renameRemoteNever ? ` (${c.renameRemoteNever} never)` : ''}`
    md.push(
      `| ${MODE_LABEL[m]} | ${fmt(c.dwell0.p50)} (${fmt(c.dwell0.p95)}) | ${fmt(c.dwell150.p50)} (${fmt(c.dwell150.p95)}) | ${fmt(c.dwell400.p50)} (${fmt(c.dwell400.p95)}) | ${c.firstUnder100Pct}% | ${fmt(c.revisit.p50)} | ${fmt(c.coldSidebar)} | ${fmt(c.coldDeepLink)} | ${fmt(c.warmReload)} | ${remote} | ${fmt(c.kbPayload)} |`,
    )
  }
  md.push('')
}
writeFileSync(`${outDir}summary.md`, md.join('\n'))

// ---- HTML report -------------------------------------------------------------
const data = { profiles: profiles.map((p) => ({ name: p.name, label: p.label, rtt: p.rttMs })), modes, labels: MODE_LABEL, summary }
const STANDALONE_STYLE = `<style>
:root{color-scheme:light;--page:#f9f9f9;--surface:#ffffff;--ink:#191919;--ink2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--border:rgba(11,11,11,.10);
--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--s5:#ee7fac;--s6:#008a17;--s7:#6a4ce2}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);
--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;--s5:#e24d8b;--s6:#0aac23;--s7:#9887ef}}
:root[data-theme="dark"]{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);
--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;--s5:#e24d8b;--s6:#0aac23;--s7:#9887ef}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 8px}
.sub{color:var(--ink2);margin:0 0 16px;max-width:820px}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;margin:8px 0 16px;color:var(--ink2);font-size:13px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:12px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 12px 6px;position:relative}
.card h3{font-size:13px;margin:0;font-weight:600}.card p{margin:0 0 4px;color:var(--ink2);font-size:12px}
svg{display:block;width:100%;height:auto;overflow:visible}
.legend svg,.tip svg{display:inline-block;width:auto;flex:none}
.tick{fill:var(--ink2);font-size:10px;font-variant-numeric:tabular-nums}
.tip{position:absolute;pointer-events:none;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:6px 8px;font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,.12);display:none;z-index:2;min-width:180px}
.tip .row{display:flex;align-items:center;gap:6px;white-space:nowrap}.tip b{font-variant-numeric:tabular-nums;min-width:48px;text-align:right}.tip .n{color:var(--ink2)}
table{border-collapse:collapse;width:100%;font-size:12px;background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden}
th,td{padding:6px 8px;border-bottom:1px solid var(--grid);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
th:first-child,td:first-child{text-align:left}th{color:var(--ink2);font-weight:600}
.tablewrap{overflow-x:auto}
#bytes svg{max-width:760px}
details summary{cursor:pointer;color:var(--ink2);margin:8px 0}
</style>`
/**
 * Inline variant for chat/thread embeds: no page background or outer chrome, and
 * colors come from the host theme's tokens instead of the standalone palette.
 */
const EMBED_STYLE = STANDALONE_STYLE.replace(/:root\{color-scheme:light[\s\S]*?--s7:#6a4ce2\}/, ':root{--page:transparent;--surface:var(--card);--ink:var(--foreground);--ink2:var(--muted-foreground);--grid:var(--border);--axis:var(--border);--border:var(--border);--s1:var(--chart-1);--s2:var(--chart-2);--s3:var(--chart-3);--s4:var(--chart-4);--s5:var(--chart-5);--s6:var(--chart-6);--s7:var(--chart-1)}')
  .replace(/@media \(prefers-color-scheme:dark\)[\s\S]*?--s7:#9887ef\}\}/, '')
  .replace(/:root\[data-theme="dark"\][\s\S]*?--s7:#9887ef\}/, '')
  .replace('body{margin:0;background:var(--page);', 'body{margin:0;')
  .replace('.wrap{max-width:1180px;margin:0 auto;padding:24px 16px 48px}', '.wrap{padding:0}')
  .replace('grid-template-columns:repeat(auto-fill,minmax(340px,1fr))', 'grid-template-columns:repeat(auto-fill,minmax(300px,1fr))')
const page = (STYLE: string, pageData: typeof data) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Navigation Latency Benchmark</title>
${STYLE}</head>
<body><div class="wrap">
<h1>Navigation latency: Zero vs prefetching</h1>
<p class="sub">Click-to-content time for the same chat UI and dataset, through injected network latency (Toxiproxy outside TLS + HTTP/2). Lower is better; y-axes are logarithmic. Hover a chart for exact values; every value is also in the table below.</p>
<div class="legend" id="legend"></div>
<div class="grid" id="charts"></div>
<h2>Data moved per session (cold load + 24 first visits + 8 revisits)</h2>
<p class="sub">Application payload (decompressed HTTP bodies + WebSocket frames), median across sessions on the cross-region profile.</p>
<div class="card" id="bytes"></div>
<h2>Table view</h2>
<div id="tables"></div>
</div>
<div class="tip" id="tip"></div>
<script>
const DATA = ${JSON.stringify(pageData)};
const COLORS = ['var(--s1)','var(--s2)','var(--s3)','var(--s4)','var(--s5)','var(--s6)','var(--s7)'];
const color = (m) => COLORS[DATA.modes.indexOf(m) % COLORS.length];
// Secondary encoding: Zero family solid, request/response family dashed.
const dash = (m) => m.startsWith('zero') ? '' : '5 3';
const el = (tag, attrs = {}, parent) => { const ns = ['svg','path','line','text','circle','rect','g'].includes(tag) ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml';
  const n = document.createElementNS(ns, tag); for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, v); if (parent) parent.appendChild(n); return n; };
const fmtMs = (v) => v == null ? 'never' : v >= 10000 ? (v/1000).toFixed(0)+' s' : v >= 1000 ? (v/1000).toFixed(1)+' s' : Math.round(v)+' ms';

// Legend: line keys mirror the marks.
const legend = document.getElementById('legend');
for (const m of DATA.modes) { const s = document.createElement('span'); const k = el('svg',{width:22,height:10},s); el('line',{x1:1,x2:21,y1:5,y2:5,stroke:color(m),'stroke-width':2,'stroke-dasharray':dash(m),'stroke-linecap':'round'},k);
  s.appendChild(document.createTextNode(DATA.labels[m])); legend.appendChild(s); }

const PANELS = [
  { title: 'Click without hovering first', sub: 'First visit, pointer lands and clicks at once', get: c => c.dwell0.p50 },
  { title: 'Hover 150 ms, then click', sub: 'First visit, a quick human click', get: c => c.dwell150.p50 },
  { title: 'Hover 400 ms, then click', sub: 'First visit, a deliberate click', get: c => c.dwell400.p50 },
  { title: 'First visits under 100 ms', sub: 'Share of all first visits that felt instant', get: c => c.firstUnder100Pct, pct: true },
  { title: 'Revisit an opened thread', sub: 'Already loaded earlier in the session', get: c => c.revisit.p50 },
  { title: 'Cold load: sidebar visible', sub: 'Fresh browser, from navigation start', get: c => c.coldSidebar },
  { title: 'Deep link in a fresh browser', sub: 'Open /t/:id with no cache', get: c => c.coldDeepLink },
  { title: 'Reload an opened thread', sub: 'Same browser, warm caches', get: c => c.warmReload },
  { title: 'Rename seen on another device', sub: 'Gaps mean the change never showed (20 s cap)', get: c => c.renameRemote },
];

const tip = document.getElementById('tip');
function showTip(card, x, y, title, rows) {
  tip.replaceChildren(); const h = document.createElement('div'); h.className='n'; h.textContent = title; tip.appendChild(h);
  for (const [m, v] of rows) { const row = document.createElement('div'); row.className='row'; const k = el('svg',{width:14,height:8},row);
    el('line',{x1:1,x2:13,y1:4,y2:4,stroke:color(m),'stroke-width':2,'stroke-dasharray':dash(m)},k);
    const b = document.createElement('b'); b.textContent = v; row.appendChild(b); const n = document.createElement('span'); n.className='n'; n.textContent = DATA.labels[m]; row.appendChild(n); tip.appendChild(row); }
  tip.style.display='block'; const r = tip.getBoundingClientRect();
  tip.style.left = Math.min(window.scrollX + x + 14, window.scrollX + document.documentElement.clientWidth - r.width - 8) + 'px'; tip.style.top = (window.scrollY + y + 14) + 'px';
}

function lineChart(panel) {
  const card = document.createElement('div'); card.className='card'; document.getElementById('charts').appendChild(card);
  const h = document.createElement('h3'); h.textContent = panel.title; card.appendChild(h);
  const p = document.createElement('p'); p.textContent = panel.sub; card.appendChild(p);
  const W = 340, H = 210, L = 40, R = 10, T = 10, B = 34;
  const svg = el('svg',{viewBox:\`0 0 \${W} \${H}\`,role:'img','aria-label':panel.title},card);
  const xs = DATA.profiles.map((_, i) => DATA.profiles.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (DATA.profiles.length - 1));
  const vals = DATA.modes.map(m => DATA.profiles.map(pr => { const c = DATA.summary[pr.name][m]; return c ? panel.get(c) : null; }));
  let y;
  if (panel.pct) {
    y = (v) => T + (1 - v / 100) * (H - T - B);
    for (const t of [0,25,50,75,100]) { el('line',{x1:L,x2:W-R,y1:y(t),y2:y(t),stroke:'var(--grid)','stroke-width':1},svg); el('text',{x:L-6,y:y(t)+3,'text-anchor':'end',class:'tick'},svg).textContent = t+'%'; }
  } else {
    const all = vals.flat().filter(v => v != null && v > 0); const lo = Math.max(5, Math.min(...all) * 0.8), hi = Math.max(...all) * 1.25;
    const ll = Math.log10(lo), lh = Math.log10(hi); y = (v) => T + (1 - (Math.log10(Math.max(v, lo)) - ll) / (lh - ll)) * (H - T - B);
    const decades = lh - ll; const TICKS = decades < 0.8 ? [10,15,20,30,40,60,80] : decades < 1.6 ? [5,10,20,50,100,200,500,1000,2000,5000,10000,20000] : [10,30,100,300,1000,3000,10000,30000];
    for (const t of TICKS) if (t >= lo && t <= hi) { el('line',{x1:L,x2:W-R,y1:y(t),y2:y(t),stroke:'var(--grid)','stroke-width':1},svg); el('text',{x:L-6,y:y(t)+3,'text-anchor':'end',class:'tick'},svg).textContent = t >= 1000 ? (t/1000)+'s' : t; }
    if (100 >= lo && 100 <= hi) el('text',{x:W-R,y:y(100)-4,'text-anchor':'end',class:'tick'},svg).textContent = 'instant threshold';
  }
  el('line',{x1:L,x2:W-R,y1:H-B,y2:H-B,stroke:'var(--axis)','stroke-width':1},svg);
  DATA.profiles.forEach((pr, i) => { el('text',{x:xs[i],y:H-B+14,'text-anchor':'middle',class:'tick'},svg).textContent = pr.rtt + ' ms'; });
  el('text',{x:(L+W-R)/2,y:H-4,'text-anchor':'middle',class:'tick'},svg).textContent = 'round-trip time (4G and 3G also cap bandwidth + CPU)';
  DATA.modes.forEach((m, mi) => {
    let d = '', pen = false;
    vals[mi].forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + xs[i] + ' ' + y(v); pen = true; });
    el('path',{d,fill:'none',stroke:color(m),'stroke-width':2,'stroke-linejoin':'round','stroke-linecap':'round','stroke-dasharray':dash(m)},svg);
    vals[mi].forEach((v, i) => { if (v != null) el('circle',{cx:xs[i],cy:y(v),r:4,fill:color(m),stroke:'var(--surface)','stroke-width':2},svg); });
  });
  const cross = el('line',{y1:T,y2:H-B,stroke:'var(--axis)','stroke-width':1,visibility:'hidden'},svg);
  const hit = el('rect',{x:L-12,y:0,width:W-L-R+24,height:H,fill:'transparent',tabindex:0},svg);
  const show = (i, cx, cy) => { cross.setAttribute('x1',xs[i]); cross.setAttribute('x2',xs[i]); cross.setAttribute('visibility','visible');
    const rows = DATA.modes.map((m, mi) => [m, vals[mi][i] == null ? (panel.pct ? '—' : 'never') : panel.pct ? vals[mi][i] + '%' : fmtMs(vals[mi][i])]);
    showTip(card, cx, cy, panel.title + ' · ' + DATA.profiles[i].label, rows); };
  const nearest = (ev) => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
    let best = 0; xs.forEach((x, i) => { if (Math.abs(x - loc.x) < Math.abs(xs[best] - loc.x)) best = i; }); return best; };
  hit.addEventListener('pointermove', (ev) => show(nearest(ev), ev.clientX, ev.clientY));
  hit.addEventListener('pointerleave', () => { tip.style.display='none'; cross.setAttribute('visibility','hidden'); });
  let focusIdx = 0;
  hit.addEventListener('focus', () => { const r = svg.getBoundingClientRect(); show(focusIdx, r.left + r.width/2, r.top + 20); });
  hit.addEventListener('keydown', (ev) => { if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { focusIdx = (focusIdx + (ev.key === 'ArrowRight' ? 1 : DATA.profiles.length - 1)) % DATA.profiles.length; const r = svg.getBoundingClientRect(); show(focusIdx, r.left + r.width/2, r.top + 20); } });
  hit.addEventListener('blur', () => { tip.style.display='none'; cross.setAttribute('visibility','hidden'); });
}
PANELS.forEach(lineChart);

// Bytes: horizontal bars, one per mode, value at the tip.
(function bytes() {
  const card = document.getElementById('bytes');
  const prof = DATA.profiles.find(p => p.name === 'continental') ?? DATA.profiles[0];
  const rows = DATA.modes.map(m => [m, DATA.summary[prof.name][m]]).filter(([, c]) => c);
  const W = 720, rowH = 30, L = 270, R = 90, H = rows.length * rowH + 8;
  const svg = el('svg',{viewBox:\`0 0 \${W} \${H}\`,role:'img','aria-label':'Data moved per session'},card);
  const max = Math.max(...rows.map(([, c]) => c.kbPayload));
  rows.forEach(([m, c], i) => {
    const yy = 4 + i * rowH, w = Math.max(2, (c.kbPayload / max) * (W - L - R));
    el('text',{x:L-8,y:yy+rowH/2+4,'text-anchor':'end',style:'fill:var(--ink);font-size:12px'},svg).textContent = DATA.labels[m];
    const bar = el('path',{d:\`M\${L} \${yy+5}h\${w-4}a4 4 0 0 1 4 4v\${rowH-18}a4 4 0 0 1 -4 4h-\${w-4}z\`,fill:color(m)},svg);
    el('text',{x:L+w+6,y:yy+rowH/2+4,style:'fill:var(--ink2);font-size:12px;font-variant-numeric:tabular-nums'},svg).textContent = (c.kbPayload/1024).toFixed(1) + ' MB · ' + c.requests + ' req';
    const hitR = el('rect',{x:0,y:yy,width:W,height:rowH,fill:'transparent',tabindex:0},svg);
    const s = (ev) => showTip(card, ev.clientX ?? 0, ev.clientY ?? 0, 'Per session · ' + prof.label, [[m, (c.kbPayload/1024).toFixed(2) + ' MB payload, ' + (c.kbWire/1024).toFixed(2) + ' MB on the wire (WS counted uncompressed)']]);
    hitR.addEventListener('pointermove', s); hitR.addEventListener('pointerleave', () => tip.style.display='none');
    hitR.addEventListener('focus', () => { const r = hitR.getBoundingClientRect(); s({clientX:r.left+L, clientY:r.top}); }); hitR.addEventListener('blur', () => tip.style.display='none');
  });
})();

// Table view: everything, per profile.
(function tables() {
  const root = document.getElementById('tables');
  const cols = [['No hover', c => fmtMs(c.dwell0.p50) + ' / ' + fmtMs(c.dwell0.p95)], ['Hover 150', c => fmtMs(c.dwell150.p50) + ' / ' + fmtMs(c.dwell150.p95)], ['Hover 400', c => fmtMs(c.dwell400.p50) + ' / ' + fmtMs(c.dwell400.p95)],
    ['<100 ms', c => c.firstUnder100Pct + '%'], ['Revisit', c => fmtMs(c.revisit.p50)], ['Cold sidebar', c => fmtMs(c.coldSidebar)], ['Deep link', c => fmtMs(c.coldDeepLink)], ['Reload', c => fmtMs(c.warmReload)],
    ['Rename local', c => fmtMs(c.renameLocal)], ['Rename remote', c => c.renameRemote == null ? 'never' : fmtMs(c.renameRemote) + (c.renameRemoteNever ? ' (' + c.renameRemoteNever + '× never)' : '')], ['Payload', c => (c.kbPayload/1024).toFixed(1) + ' MB']];
  DATA.profiles.forEach((pr, i) => {
    const det = document.createElement('details'); if (i === 2) det.open = true; const sum = document.createElement('summary'); sum.textContent = pr.label + ' (median / p95)'; det.appendChild(sum);
    const wrap = document.createElement('div'); wrap.className='tablewrap'; const t = document.createElement('table'); const hr = t.insertRow(); const th0 = document.createElement('th'); th0.textContent='Mode'; hr.appendChild(th0);
    cols.forEach(([n]) => { const th = document.createElement('th'); th.textContent = n; hr.appendChild(th); });
    DATA.modes.forEach(m => { const c = DATA.summary[pr.name][m]; if (!c) return; const tr = t.insertRow(); tr.insertCell().textContent = DATA.labels[m]; cols.forEach(([, f]) => { tr.insertCell().textContent = f(c); }); });
    wrap.appendChild(t); det.appendChild(wrap); root.appendChild(det);
  });
})();
</script></body></html>`
writeFileSync(`${outDir}report.html`, page(STANDALONE_STYLE, data))
// The host theme has six chart colors, so the embed keeps the five core modes.
writeFileSync(`${outDir}report-embed.html`, page(EMBED_STYLE, { ...data, modes: modes.filter((m) => !m.includes('+deflate')) }))
console.log(`report: ${ok.length} sessions (${failed.length} failed) → results/report.html, summary.md, summary.json`)
for (const f of failed) console.log(`  failed: ${f.profile} ${f.mode} rep${f.rep}: ${String(f.error).slice(0, 160)}`)
