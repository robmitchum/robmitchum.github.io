#!/usr/bin/env node
// PhishCrit migration, step 1: Substack export → Markdown posts.
//
//   node scripts/phishcrit/convert.mjs --export "<export folder>" [--only slug,slug] [--out src/content/phishcrit]
//
// <export folder> is the unzipped Substack export (posts.csv + posts/*.html). It stays
// OUTSIDE the repo: the export also holds the subscriber list and per-post open/click
// files with email addresses, and the repo is public. Only posts.csv and posts/*.html
// are read.
//
// For each published post this writes <slug>.md with frontmatter the templates use:
// show line + date (from the Substack subtitle), the setlist lines exactly as Rob
// wrote them, listen links, and the essay as Markdown. Images stay on Substack's
// servers for now; step 2 (enrich.mjs, run by the GitHub Action) copies them into
// public/phishcrit/images/ and adds tour names from phish.net.
// A report of anything odd goes to scripts/phishcrit/convert-report.md.

import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { moveLeadImages } from './lead-images.mjs';

// ---------- args ----------
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]);
  return acc;
}, []));
const EXPORT = args.export;
if (!EXPORT) { console.error('Usage: convert.mjs --export <folder> [--only a,b] [--out dir]'); process.exit(1); }
const OUT = args.out ?? 'src/content/phishcrit';
const ONLY = args.only ? new Set(String(args.only).split(',').map((s) => s.trim())) : null;
const SITE_BASE = '/phishcrit/';
const OVR = fs.existsSync('scripts/phishcrit/overrides.json') ? JSON.parse(fs.readFileSync('scripts/phishcrit/overrides.json', 'utf8')) : {};
const SKIP = new Set(OVR.skip ?? []);
const SIDE = new RegExp(`\\b(${(OVR.sideProjects ?? []).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');

// ---------- posts.csv ----------
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const posts = parseCSV(fs.readFileSync(path.join(EXPORT, 'posts.csv'), 'utf8'))
  .filter((r) => r.is_published === 'true')
  .map((r) => ({ ...r, slug: r.post_id.replace(/^\d+\./, '') }))
  .filter((r) => !SKIP.has(r.slug))
  .filter((r) => !ONLY || ONLY.has(r.slug) || ONLY.has(r.post_id));

// ---------- subtitle → show fields ----------
const STATE = /^([A-Z]{2}|[A-Z]{3}|D\.C\.|Japan|Mexico|Canada|Netherlands|Germany|France|Italy|Spain|England|Scotland|Denmark|Sweden|Switzerland|Austria|Czech Republic|Belgium)$/;
const fullYear = (y) => { const n = Number(y); return n < 100 ? (n >= 80 ? 1900 + n : 2000 + n) : n; };
function parseSubtitle(sub) {
  const out = { raw: sub };
  if (!sub) return out;
  // "6/17/94 — Milwaukee, WI" (dash after the date) and "Noblesville IN" (no comma before the state)
  const norm = sub.replace(/^([^,]*?\d{1,2}\/\d{1,2}\/\d{2,4})\s+[—–-]\s+/, '$1, ')
    .replace(/(^|,\s*)([A-Z][A-Za-z. ]+?) ([A-Z]{2})(?=,|$)/g, '$1$2, $3');
  const parts = norm.split(/,\s*/);
  const di = parts.findIndex((p) => /\d{1,2}\/\d{1,2}/.test(p));
  if (di < 0) return out;
  const dm = parts[di].match(/(\d{1,2})\/(\d{1,2})(?:[^/]*?\/(\d{2,4}))?/) ;
  // "10/17-18/98", "4/1 & 4/2/96", "5/15 - 5/19/00": first date, year from the end of the token.
  const year = parts[di].match(/\/(\d{2,4})\s*$/)?.[1] ?? dm[3];
  if (year) out.showDate = `${fullYear(year)}-${dm[1].padStart(2, '0')}-${dm[2].padStart(2, '0')}`;
  out.dateText = parts[di].trim();
  out.multi = /[-–&]/.test(parts[di]);
  if (di > 0) out.artist = parts.slice(0, di).join(', ');
  const rest = parts.slice(di + 1);
  const si = rest.findIndex((p, i) => i > 0 && STATE.test(p.trim()));
  if (si > 0) {
    out.city = `${rest[si - 1].trim()}, ${rest[si].trim()}`;
    out.venue = [...rest.slice(0, si - 1), ...rest.slice(si + 1)].join(', ').trim() || undefined;
  } else if (rest.length) {
    out.place = rest.join(', ');
  }
  return out;
}
function formatShowLine(s) {
  if (!s.dateText) return s.raw || undefined;
  const bits = [s.dateText, s.city ?? s.place, s.venue].filter(Boolean);
  return (s.artist ? `${s.artist}: ` : '') + bits.join(' – ');
}

// ---------- HTML helpers ----------
const text = (el) => (el?.textContent ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const attrs = (el) => { try { return JSON.parse(el.getAttribute('data-attrs') || '{}'); } catch { return {}; } };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SET_RE = /^(SET\s*\d+|SET\s*[IV]+|ENCORE\s*\d*|E\d?|SOUNDCHECK|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s*:\s*(.+)$/i;
const LISTEN_RE = /^(listen|watch)\b/i;
const NOTE_RE = /^(\*+)\s*[-–—:]?\s+/;

function rewriteHref(href) {
  if (!href) return href;
  const m = href.match(/^https?:\/\/phishcrit\.substack\.com\/p\/([^/?#]+)/);
  if (m) return `${SITE_BASE}${m[1]}/`;
  if (/^https?:\/\/phishcrit\.substack\.com\/subscribe/.test(href)) return `${SITE_BASE}#subscribe`;
  if (/^https?:\/\/phishcrit\.substack\.com\/archive/.test(href)) return `${SITE_BASE}archive/`;
  if (/^https?:\/\/phishcrit\.substack\.com\/?(\?.*)?$/.test(href)) return SITE_BASE;
  return href;
}

function convertPost(row) {
  const warn = [];
  const file = path.join(EXPORT, 'posts', `${row.post_id}.html`);
  if (!fs.existsSync(file)) return { warn: ['no HTML file in export'] };
  const { document } = parseHTML(`<!doctype html><html><body><main>${fs.readFileSync(file, 'utf8')}</main></body></html>`);
  const main = document.querySelector('main');

  // Substack furniture
  main.querySelectorAll('p.button-wrapper, .subscription-widget-wrap-editor, .subscription-widget-wrap, .preamble').forEach((n) => n.remove());

  // ---- header: lead image(s), setlist lines, listen line (only near the top) ----
  const setlist = [];
  const listen = [];
  let phishin = null;
  const blocks = [...main.children];
  // The header runs from the top until the first prose paragraph. In it: lead images,
  // setlist lines (an all-italic paragraph that reads like a list, usually "SET 1: …",
  // but also "Hanover: …", "Sonic Sessions (5/15): …" or one unlabelled line) and
  // "Listen on …" lines (some multi-show posts have one per show).
  const allItalic = (el) => {
    const t = text(el);
    const it = [...el.querySelectorAll('em, i')].filter((e) => !e.parentElement.closest('em, i')).map(text).join(' ').replace(/\s+/g, ' ').trim();
    return t && it.replace(/\s/g, '') === t.replace(/\s/g, '');
  };
  const listy = (t) => (t.match(/,|\s->?\s|\s>\s/g) ?? []).length >= 1;
  for (const el of blocks.slice(0, 30)) {
    const t = text(el);
    if (el.tagName !== 'P') {
      if (el.querySelector?.('img') || el.matches?.('.captioned-image-container, figure, a.image-link')) continue; // lead image
      break;
    }
    if (!t && !el.querySelector('img,iframe')) { el.remove(); continue; }
    if (el.querySelector('img') && !t) continue;
    const m = t.match(SET_RE);
    const labelled = /^[^:]{1,60}:\s+\S/.test(t);
    if (m || (allItalic(el) && t.length < 1500 && (listy(t) || (setlist.length && labelled)))) {
      let label = '', body = t;
      if (m) { label = m[1]; body = m[2]; }
      else {
        const lm = t.match(/^([^:]{1,60}):\s+(.+)$/);
        if (lm && !/[,>]/.test(lm[1])) { label = lm[1]; body = lm[2]; }
      }
      setlist.push({ set: label.replace(/\s+/g, ' ').trim() || 'Set', text: body.trim() });
      el.remove();
      continue;
    }
    if (LISTEN_RE.test(t) && t.length < 140 && el.querySelector('a')) {
      for (const a of el.querySelectorAll('a')) {
        const href = a.getAttribute('href');
        if (/phish\.in\//.test(href)) { phishin ??= href; listen.push({ label: text(a) || 'phish.in', url: href }); }
        else listen.push({ label: /spotify/.test(href) ? 'Spotify' : /youtu/.test(href) ? 'YouTube' : text(a), url: href });
      }
      el.remove();
      continue;
    }
    break; // first prose paragraph: the essay starts here
  }
  // Posts with no setlist in the text get one from phish.net in enrich.mjs (listed in its report).

  // ---- footnotes: "* - note" paragraphs at the end, markers in the text ----
  const notes = new Map();
  const found = [];
  for (const p of [...main.querySelectorAll(':scope > p')].reverse()) {
    const t = text(p);
    const m = t.match(NOTE_RE);
    if (!m) { if (found.length) break; else continue; }
    p.querySelectorAll('a[href]').forEach((a) => a.setAttribute('href', rewriteHref(a.getAttribute('href'))));
    const html = p.innerHTML.replace(/^\s*(<[^>]+>)*\s*\*+\s*[-–—:]?\s+/, (all, tag) => tag ?? '');
    found.unshift({ n: m[1].length, html });
    p.remove();
  }
  // Labels should run *, **, ***…; if they don't (e.g. two notes both "*"), number them in order.
  if (found.some((f, i) => f.n !== i + 1)) {
    warn.push(`CHECK: footnote labels were ${found.map((f) => '*'.repeat(f.n)).join(' ')}; numbered them in order`);
    found.forEach((f, i) => (f.n = i + 1));
  }
  for (const f of found) notes.set(f.n, f.html);
  let noteCount = 0;
  if (notes.size) {
    const walker = document.createTreeWalker(main, 4 /* NodeFilter.SHOW_TEXT */);
    const textNodes = []; while (walker.nextNode()) textNodes.push(walker.currentNode);
    // Two passes: first the marker whose star count matches a note (its first occurrence),
    // then any leftover markers get the notes still unused, in order (flagged as a guess).
    // A leftover with no note to take is a stray asterisk and is dropped (flagged).
    const MARK = /(\S)(\*{1,6})(?=[\s.,;:!?)”’"'…–—\u00a0-]|$)/g; // "-" too: "threeish*-song"
    const MARK_START = /(^|\S)(\*{1,6})(?=[\s.,;:!?)”’"'…–—\u00a0-]|$)/g; // "-" too: "threeish*-song"
    const hits = []; // { tn, index, len, n }
    for (const tn of textNodes) {
      if (tn.parentNode?.closest?.('figcaption, a[href]')) continue;
      const re = new RegExp((tn.previousSibling ? MARK_START : MARK).source, 'g');
      const txt = tn.textContent;
      for (const m of txt.matchAll(re)) {
        const at = m.index + m[1].length;
        // Literal emphasis like "*special*" or "**that show**": an opening run of the same
        // length at a word start earlier in this text, with no other asterisk in between.
        const before = txt.slice(0, at);
        const open = before.lastIndexOf(m[2]);
        if (open >= 0 && (open === 0 || /[\s(“"'‘—–-]/.test(before[open - 1])) && /\S/.test(before[open + m[2].length] ?? '') && !before.slice(open + m[2].length).includes('*')) continue;
        hits.push({ tn, at, len: m[2].length, n: m[2].length });
      }
    }
    const used = new Set();
    const assign = new Map(); // hit → note number (or 0 = stray)
    for (const h of hits) if (notes.has(h.n) && !used.has(h.n)) { assign.set(h, h.n); used.add(h.n); }
    for (const h of hits) {
      if (assign.has(h)) continue;
      const k = [...notes.keys()].sort((a, b) => a - b).find((x) => !used.has(x));
      if (k !== undefined) { assign.set(h, k); used.add(k); warn.push(`CHECK: marker ${'*'.repeat(h.n)} had no note of its own; matched it to note ${'*'.repeat(k)}, please check`); }
      else { assign.set(h, 0); warn.push(`CHECK: stray marker ${'*'.repeat(h.n)} with no note left; removed`); }
    }
    // Apply right-to-left per text node so offsets stay valid.
    for (const tn of new Set(hits.map((h) => h.tn))) {
      let t = tn.textContent;
      for (const h of hits.filter((x) => x.tn === tn).sort((a, b) => b.at - a.at)) {
        const n = assign.get(h);
        t = t.slice(0, h.at) + (n ? `FNREF${n}FNEND` : '') + t.slice(h.at + h.len);
        if (n) noteCount++;
      }
      tn.textContent = t;
    }
    for (const n of notes.keys()) if (!used.has(n)) warn.push(`CHECK: footnote ${'*'.repeat(n)} has no marker in the text (left at the end)`);
  }

  // ---- section heads: a paragraph that is only bold text becomes ## ----
  for (const p of [...main.querySelectorAll(':scope > p')]) {
    const only = [...p.childNodes].filter((c) => !(c.nodeType === 3 && !c.textContent.trim()));
    if (only.length === 1 && /^(STRONG|B)$/.test(only[0].nodeName) && text(p).length < 90 && !/[.:]$/.test(text(p))) {
      const h = document.createElement('h2'); h.innerHTML = only[0].innerHTML; p.replaceWith(h);
    }
  }

  // ---- images ----
  // Newer posts wrap images in .captioned-image-container > figure; older ones are a bare
  // <a class="image-link">. Take every image and replace its outermost Substack wrapper.
  for (const im of [...main.querySelectorAll('img')]) {
    if (!im.isConnected || im.closest('[data-keep]')) continue;
    const box = im.closest('.captioned-image-container') || im.closest('figure') || im.closest('a.image-link') || im;
    const img = im;
    const a = attrs(img);
    const src = a.src || img.getAttribute('src');
    const cap = box.querySelector('figcaption');
    const linkEl = box.matches?.('a[href]:not(.image-link)') ? box : box.querySelector?.('a[href]:not(.image-link)');
    const link = linkEl?.getAttribute('href');
    const alt = a.alt || img.getAttribute('alt') || '';
    const w = a.width, h = a.height;
    const fig = document.createElement('div');
    fig.setAttribute('data-keep', '');
    fig.innerHTML = `<figure>${link ? `<a href="${esc(rewriteHref(link))}">` : ''}<img src="${esc(src)}" alt="${esc(alt)}"${w && h ? ` width="${w}" height="${h}"` : ''} loading="lazy" />${link ? '</a>' : ''}${cap && text(cap) ? `<figcaption>${cap.innerHTML}</figcaption>` : ''}</figure>`;
    box.replaceWith(fig);
  }

  // ---- embeds ----
  const keep = (html) => { const d = document.createElement('div'); d.setAttribute('data-keep', ''); d.innerHTML = html; return d; };
  for (const el of [...main.querySelectorAll('.youtube-wrap')]) {
    const id = attrs(el).videoId || el.querySelector('iframe')?.getAttribute('src')?.match(/embed\/([\w-]+)/)?.[1];
    const start = attrs(el).startTime;
    if (!id) { warn.push('YouTube embed without an id'); el.remove(); continue; }
    el.replaceWith(keep(`<div class="embed embed--video"><iframe src="https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ''}" title="YouTube video" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`));
  }
  for (const el of [...main.querySelectorAll('.soundcloud-wrap, .bandcamp-wrap, .vimeo-wrap, .spotify-wrap')]) {
    const a = attrs(el);
    const src = el.querySelector('iframe')?.getAttribute('src') || a.embed_url;
    const kind = el.className.split(/\s+/)[0].replace('-wrap', '');
    if (!src) { warn.push(`${kind} embed without a player URL; kept as a link`); el.replaceWith(keep(`<p><a href="${esc(a.url)}">${esc(a.title || a.url)}</a></p>`)); continue; }
    const h = kind === 'spotify' ? 352 : kind === 'bandcamp' ? 160 : kind === 'vimeo' ? null : 166;
    el.replaceWith(keep(h
      ? `<div class="embed embed--audio"><iframe src="${esc(src)}" title="${esc(a.title || kind)}" height="${h}" loading="lazy" allow="autoplay; encrypted-media"></iframe></div>`
      : `<div class="embed embed--video"><iframe src="${esc(src)}" title="${esc(a.title || kind)}" loading="lazy" allowfullscreen></iframe></div>`));
  }
  for (const el of [...main.querySelectorAll('.twitter-embed')]) {
    const a = attrs(el);
    const body = (a.full_text || '').replace(/<span class="tweet-fake-link">([^<]*)<\/span>/g, '$1');
    const photos = (a.photos || []).map((p) => `<img src="${esc(p.img_url)}" alt="" loading="lazy" />`).join('');
    const when = a.date ? new Date(a.date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
    el.replaceWith(keep(`<blockquote class="tweet"><p>${body}</p>${photos ? `<div class="tweet-photos">${photos}</div>` : ''}<p class="tweet-by">— ${esc(a.name || '')} (@${esc(a.username || '')}) · <a href="${esc(a.url)}">${esc(when)}</a></p></blockquote>`));
  }
  // Substack-hosted audio clips can't be played off Substack; Rob decided to drop them
  // (11/29) and check each one: the report quotes the text around it.
  for (const el of [...main.querySelectorAll('.native-audio-embed')]) {
    const prev = text(el.previousElementSibling).slice(-120);
    const next = text(el.nextElementSibling).slice(0, 120);
    warn.push(`CHECK: Substack audio clip removed. Text before: "…${prev}" / after: "${next}…"`);
    el.remove();
  }
  main.querySelectorAll('.embedded-post-wrap, .digest-post-embed, .poll-embed, .instagram, .tiktok-wrap').forEach((el) => {
    warn.push(`unhandled embed: ${el.className}`);
  });

  // ---- links ----
  const internal = [];
  for (const a of main.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    const next = rewriteHref(href);
    if (next !== href) { a.setAttribute('href', next); if (next.startsWith(SITE_BASE) && next !== `${SITE_BASE}#subscribe`) internal.push(next); }
  }

  // ---- HTML → Markdown ----
  const td = new TurndownService({ headingStyle: 'atx', emDelimiter: '*', bulletListMarker: '-', hr: '---' });
  td.keep((n) => n.nodeName === 'DIV' && n.hasAttribute?.('data-keep'));
  td.addRule('keep-unwrap', {
    filter: (n) => n.nodeName === 'DIV' && n.hasAttribute('data-keep'),
    replacement: (_c, n) => `\n\n${n.innerHTML}\n\n`,
  });
  td.addRule('sup', { filter: 'sup', replacement: (c) => `<sup>${c}</sup>` });
  td.addRule('strike', { filter: ['s', 'del', 'strike'], replacement: (c) => `~~${c}~~` });
  let md = td.turndown(main.innerHTML);
  // footnotes back in
  md = md.replace(/FNREF(\d+)FNEND/g, (_m, n) => `[^${n}]`);
  if (notes.size) {
    md += '\n\n' + [...notes.entries()].sort((a, b) => a[0] - b[0])
      .map(([n, html]) => `[^${n}]: ${td.turndown(html).replace(/\n+/g, ' ')}`).join('\n');
  }
  // Rob's "===" (or "=====") section breaks → a Markdown divider, styled as an ink squiggle.
  md = md.replace(/^\\?={3,}\s*$/gm, '---');
  md = md.replace(/^#{1,6} \*\*(.+?)\*\*\s*$/gm, '## $1') // bold-wrapped headings; essay headings are h2
    .replace(/^# /gm, '## ');
  md = md.replace(/\n{3,}/g, '\n\n').trim() + '\n';
  // Hand fixes from overrides.json ("edits": { slug: [[find, replace], …] }).
  for (const [find, repl] of OVR.edits?.[row.slug] ?? []) {
    if (md.includes(find)) md = md.replace(find, repl);
    else warn.push(`override edit not applied (text not found): ${find}`);
  }
  // Lead image(s) move from the top to after the 2nd plain paragraph (see lead-images.mjs).
  const lead = moveLeadImages(md);
  md = lead.md;
  if (lead.stuck) warn.push('lead image left at the top: no break between two plain paragraphs');
  return { md, setlist, listen, phishin, warn, noteCount, internal };
}

// ---------- frontmatter ----------
const y = (v) => (v === undefined || v === null ? undefined : JSON.stringify(v)); // JSON strings are valid YAML
function frontmatter(o) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || (Array.isArray(v) && !v.length)) continue;
    if (Array.isArray(v)) {
      lines.push(`${k}:`);
      for (const item of v) {
        const ent = Object.entries(item).filter(([, x]) => x !== undefined);
        lines.push(`  - ${ent[0][0]}: ${y(ent[0][1])}`);
        for (const [kk, vv] of ent.slice(1)) lines.push(`    ${kk}: ${y(vv)}`);
      }
    } else lines.push(`${k}: ${typeof v === 'string' ? y(v) : v}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

// ---------- run ----------
fs.mkdirSync(OUT, { recursive: true });
const report = [];
let n = 0;
for (const row of posts) {
  const show = parseSubtitle(row.subtitle);
  const res = convertPost(row);
  if (!res.md) { report.push({ slug: row.slug, warn: res.warn }); continue; }
  const fm = {
    title: row.title,
    subtitle: row.subtitle || undefined, // Substack's original, kept for reference
    published: row.post_date.slice(0, 10),
    showDate: show.showDate,
    showLine: formatShowLine(show),
    artist: show.artist,
    city: show.city,
    venue: show.venue,
    tour: (OVR.sideProjects?.length && SIDE.test(row.subtitle)) ? 'Side Projects' : undefined, // else filled by enrich.mjs (phish.net)
    setlist: res.setlist,
    listen: res.listen,
    relisten: undefined, // set per post in overrides.json when Relisten files the show under another date
    substackUrl: `https://phishcrit.substack.com/p/${row.slug}`,
  };
  Object.assign(fm, OVR.posts?.[row.slug] ?? {});
  if (row.subtitle && !show.showDate) res.warn.push(`couldn't read a show date from the subtitle "${row.subtitle}"`);
  if (show.dateText && !show.city && !show.place) res.warn.push(`couldn't split city/venue from "${row.subtitle}"`);
  if (show.multi) res.warn.push(`multi-night post (${show.dateText}); player uses the first night`);
  fs.writeFileSync(path.join(OUT, `${row.slug}.md`), frontmatter(fm) + res.md);
  report.push({ slug: row.slug, warn: res.warn, notes: res.noteCount, internal: res.internal });
  n++;
}
const tot = (k) => report.reduce((a, r) => a + (typeof r[k] === 'number' ? r[k] : r[k]?.length ?? 0), 0);
const flagged = report.filter((r) => r.warn.length);
const lines = [`# Convert report (${new Date().toISOString().slice(0, 10)})`, '',
  `${n} posts written to ${OUT}; ${SKIP.size} skipped by overrides.json (${[...SKIP].join(', ')}).`,
  `${tot('notes')} footnotes placed inline; ${tot('internal')} links between posts pointed at the new URLs.`, '',
  `## Needs a look (${flagged.length})`, '',
  flagged.length ? 'Lines starting CHECK are for Rob to decide; the rest are notes on what the converter did.' : 'Nothing flagged.', ''];
for (const r of flagged) lines.push(`- **${r.slug}**${r.warn.map((w) => `\n  - ${w}`).join('')}`);
fs.mkdirSync('scripts/phishcrit', { recursive: true });
fs.writeFileSync('scripts/phishcrit/convert-report.md', lines.join('\n') + '\n');
console.log(`${n} posts converted. Report: scripts/phishcrit/convert-report.md`);
