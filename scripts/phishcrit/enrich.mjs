#!/usr/bin/env node
// PhishCrit migration, step 2 (runs in the GitHub Action, which has open internet):
//   0. Setlists from phish.net for posts whose text has none (mostly 1994–mid-1995);
//      marked setlistSource: "phish.net" so they're never mistaken for Rob's own lines.
//   1. Tour names from phish.net for posts that don't have one yet
//      (needs the PHISHNET_API_KEY repo secret). Side-project posts → "Side Projects".
//   2. Copies images still on Substack's servers into public/phishcrit/images/<slug>/,
//      as WebP (animated GIFs → animated WebP), at most 1360px wide, and points the posts
//      at the copies. Old Substack storage that now answers 403 is fetched through
//      Substack's image CDN instead.
//   3. Tries to copy Substack-hosted audio clips into public/phishcrit/audio/.
// Safe to re-run: it only touches posts/images that still need it.
// Writes scripts/phishcrit/enrich-report.md.
//
// Tour naming: phish.net's names ("1998 Fall Tour") become "Fall 1998". To fix or
// rename one, add it to scripts/phishcrit/tours.json: { "<phish.net name>": "<our name>" }.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

const DIR = 'src/content/phishcrit';
const IMG_DIR = 'public/phishcrit/images';
const AUDIO_DIR = 'public/phishcrit/audio';
const KEY = process.env.PHISHNET_API_KEY;
const MAX_W = 1360; // 2× the 680px essay column
const overrides = fs.existsSync('scripts/phishcrit/tours.json') ? JSON.parse(fs.readFileSync('scripts/phishcrit/tours.json', 'utf8')) : {};
const report = { setlists: [], setlistsFailed: [], tours: new Map(), toursFailed: [], images: 0, imagesFailed: [], audio: [], notes: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- tours ----------
export function normaliseTour(raw) {
  if (overrides[raw]) return overrides[raw];
  if (/not part of a tour/i.test(raw)) return null;
  const year = raw.match(/\b(19|20)\d{2}\b/)?.[0];
  let name = raw.replace(/\(.*?\)/g, '').replace(/\b(19|20)\d{2}\b/, '').replace(/\btour\b/gi, '').replace(/\s+/g, ' ').trim();
  if (/nye|new year/i.test(name)) name = 'New Year’s Run';
  else if (/island/i.test(name)) name = 'Island Tour';
  else if (/europe/i.test(name)) name = `${/winter/i.test(name) ? 'Winter' : 'Summer'} Europe`;
  else if (/japan/i.test(name)) name = 'Summer Japan';
  if (!year) return name;
  return `${name} ${year}`;
}
async function phishnetShow(date) {
  const url = `https://api.phish.net/v5/shows/showdate/${date}.json?apikey=${KEY}`;
  for (let i = 0; i < 3; i++) {
    const res = await fetch(url);
    if (res.status === 429) { await sleep(2000 * (i + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    if (j.error) throw new Error(j.error_message || 'phish.net error');
    return (j.data || []).find((s) => String(s.artistid) === '1' || /^phish$/i.test(s.artist_name || '')) ?? null;
  }
  throw new Error('rate limited');
}

async function phishnetGet(pathname) {
  const url = `https://api.phish.net/v5/${pathname}.json?apikey=${KEY}`;
  for (let i = 0; i < 3; i++) {
    const res = await fetch(url);
    if (res.status === 429) { await sleep(2000 * (i + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    if (j.error) throw new Error(j.error_message || 'phish.net error');
    return j.data || [];
  }
  throw new Error('rate limited');
}
// phish.net rows → [{ set: "SET 1", text: "Song > Song, Song" }], in Rob's header style.
async function phishnetSetlist(date) {
  const rows = (await phishnetGet(`setlists/showdate/${date}`))
    .filter((x) => String(x.artistid) === '1' || /^phish$/i.test(x.artist_name || ''))
    .sort((a, b) => Number(a.position) - Number(b.position));
  const sets = [];
  for (const x of rows) {
    const key = String(x.set || '').toLowerCase();
    let cur = sets.at(-1);
    if (!cur || cur.key !== key) { cur = { key, songs: [] }; sets.push(cur); }
    cur.songs.push({ song: x.song, mark: (x.trans_mark || ', ').trim() });
  }
  const label = (k) => /^e(\d*)$/.test(k) ? `ENCORE${k.slice(1) ? ' ' + k.slice(1) : ''}` : /^\d+$/.test(k) ? `SET ${k}` : k.toUpperCase();
  return sets.map((st) => ({
    set: label(st.key),
    text: st.songs.map((x, i) => i === st.songs.length - 1 ? x.song : x.song + (x.mark === '>' ? ' > ' : x.mark === '->' ? ' -> ' : ', ')).join(''),
  }));
}

// ---------- frontmatter (the converter writes one key per line, JSON-quoted values) ----------
const fmGet = (src, key) => src.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1];
function fmSet(src, key, value) {
  const line = `${key}: ${JSON.stringify(value)}`;
  if (new RegExp(`^${key}: `, 'm').test(src)) return src.replace(new RegExp(`^${key}: .*$`, 'm'), line);
  // insert before setlist / listen / substackUrl, whichever comes first, else before closing ---
  const end = src.indexOf('\n---', 4);
  const before = ['setlist:', 'listen:', 'substackUrl:'].map((k) => src.indexOf(`\n${k}`)).filter((i) => i > 0 && i < end);
  const at = before.length ? Math.min(...before) : end;
  return src.slice(0, at) + `\n${line}` + src.slice(at);
}

// ---------- images ----------
const REMOTE = /(src=")(https:\/\/(?:substack-post-media\.s3\.amazonaws\.com|substackcdn\.com|bucketeer-[\w-]+\.s3\.amazonaws\.com|pbs\.substack\.com|cdn\.substack\.com)[^"]+)(")/g;
async function localImage(slug, url) {
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 10);
  fs.mkdirSync(path.join(IMG_DIR, slug), { recursive: true });
  const existing = fs.readdirSync(path.join(IMG_DIR, slug)).find((f) => f.startsWith(hash));
  if (existing) {
    const m = await sharp(path.join(IMG_DIR, slug, existing)).metadata();
    return { src: `/phishcrit/images/${slug}/${existing}`, w: m.width, h: m.height };
  }
  let res = await fetch(url);
  if (!res.ok && !url.startsWith('https://substackcdn.com/')) {
    // e.g. the old bucketeer-… bucket and pbs.substack.com are private now; the CDN still serves them.
    res = await fetch(`https://substackcdn.com/image/fetch/w_${MAX_W},c_limit,q_auto:good/${encodeURIComponent(url)}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const meta = await sharp(buf, { animated: true }).metadata();
  const animated = (meta.pages ?? 1) > 1;
  let img = sharp(buf, { animated });
  if ((meta.width ?? 0) > MAX_W) img = img.resize({ width: MAX_W });
  const out = await img.webp({ quality: animated ? 70 : 80, effort: 5 }).toBuffer();
  const fmt = 'webp';
  const file = `${hash}.${fmt}`;
  fs.writeFileSync(path.join(IMG_DIR, slug, file), out);
  const m = await sharp(out).metadata();
  return { src: `/phishcrit/images/${slug}/${file}`, w: m.width, h: m.pageHeight ?? m.height };
}

// ---------- audio ----------
const AUDIO = /src="(https:\/\/phishcrit\.substack\.com\/api\/v1\/audio\/upload\/([\w-]+)\/src)"/g;
async function localAudio(url, id) {
  const res = await fetch(url, { redirect: 'follow' });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !/audio|octet-stream/.test(type)) throw new Error(`HTTP ${res.status} ${type}`);
  const ext = /mp4|m4a|aac/.test(type) ? 'm4a' : 'mp3';
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  fs.writeFileSync(path.join(AUDIO_DIR, `${id}.${ext}`), Buffer.from(await res.arrayBuffer()));
  return `/phishcrit/audio/${id}.${ext}`;
}

// ---------- run ----------
if (!KEY) report.notes.push('PHISHNET_API_KEY is not set, so tour names were skipped. Add it under Settings → Secrets and variables → Actions.');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).sort();
for (const f of files) {
  const slug = f.replace(/\.md$/, '');
  const file = path.join(DIR, f);
  let src = fs.readFileSync(file, 'utf8');
  const before = src;

  // setlists
  if (!/^setlist:/m.test(src) && KEY) {
    const date = fmGet(src, 'showDate')?.replace(/"/g, '');
    if (date && !fmGet(src, 'artist')) {
      try {
        const sets = await phishnetSetlist(date);
        if (sets.length) {
          const block = ['setlistSource: "phish.net"', 'setlist:', ...sets.flatMap((x) => [`  - set: ${JSON.stringify(x.set)}`, `    text: ${JSON.stringify(x.text)}`])].join('\n');
          const end = src.indexOf('\n---', 4);
          const at = ['listen:', 'substackUrl:'].map((k) => src.indexOf(`\n${k}`)).filter((i) => i > 0 && i < end);
          const pos = at.length ? Math.min(...at) : end;
          src = src.slice(0, pos) + '\n' + block + src.slice(pos);
          report.setlists.push(`${slug} (${date})`);
        } else report.setlistsFailed.push(`${slug} (${date}): no setlist on phish.net`);
        await sleep(250);
      } catch (e) { report.setlistsFailed.push(`${slug} (${date}): ${e.message}`); }
    }
  }

  // tours
  if (!fmGet(src, 'tour')) {
    const date = fmGet(src, 'showDate')?.replace(/"/g, '');
    const artist = fmGet(src, 'artist');
    if (artist) src = fmSet(src, 'tour', 'Side Projects');
    else if (date && KEY) {
      try {
        const show = await phishnetShow(date);
        const raw = show?.tour_name ?? show?.tourname;
        const tour = raw ? normaliseTour(raw) : null;
        if (tour) { src = fmSet(src, 'tour', tour); report.tours.set(raw, tour); }
        else report.toursFailed.push(`${slug} (${date}): ${show ? `phish.net tour "${raw ?? '—'}"` : 'no Phish show on phish.net for this date'}`);
        await sleep(250);
      } catch (e) { report.toursFailed.push(`${slug} (${date}): ${e.message}`); }
    }
  }

  // images
  const hits = [...src.matchAll(REMOTE)];
  for (const [, , url] of hits) {
    try {
      const { src: local, w, h } = await localImage(slug, url);
      // swap the URL and the img's width/height
      src = src.replace(new RegExp(`<img src="${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"([^>]*)>`), (_m, rest) =>
        `<img src="${local}"${rest.replace(/\s(width|height)="[^"]*"/g, '').replace(/\s*\/?$/, '')}${w && h ? ` width="${w}" height="${h}"` : ''} />`);
      report.images++;
    } catch (e) { report.imagesFailed.push(`${slug}: ${url} (${e.message})`); }
  }

  // audio
  for (const [, url, id] of [...src.matchAll(AUDIO)]) {
    try { const local = await localAudio(url, id); src = src.replace(url, local); report.audio.push(`${slug}: copied`); }
    catch (e) { report.audio.push(`${slug}: could not copy Substack audio ${id} (${e.message}); still points at Substack`); }
  }

  if (src !== before) fs.writeFileSync(file, src);
}

const out = [`# Enrich report (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`, ''];
out.push(...report.notes.map((n) => `> ${n}`), '');
// Setlists and tours are summarised from the posts themselves, so the report stays
// complete however many times this runs; images/audio list only this run's work.
const all = files.map((f) => ({ slug: f.replace(/\.md$/, ''), src: fs.readFileSync(path.join(DIR, f), 'utf8') }));
const fromNet = all.filter((p) => /^setlistSource: "phish\.net"/m.test(p.src));
const noSet = all.filter((p) => !/^setlist:/m.test(p.src));
out.push(`## Setlists from phish.net`, '', `${fromNet.length} post(s) had no setlist in the text and use phish.net's (setlistSource: "phish.net"):`, '',
  ...fromNet.map((p) => `- ${p.slug} (${(fmGet(p.src, 'showDate') ?? '').replace(/"/g, '')})`));
if (noSet.length) out.push('', `No setlist at all (${noSet.length}):`, ...noSet.map((p) => `- ${p.slug}`));
if (report.setlistsFailed.length) out.push('', 'phish.net lookups that failed this run:', ...report.setlistsFailed.map((x) => `- ${x}`));
out.push('');
const tourCount = new Map();
for (const p of all) { const t = (fmGet(p.src, 'tour') ?? '(none)').replace(/"/g, ''); tourCount.set(t, (tourCount.get(t) ?? 0) + 1); }
out.push(`## Tours on the site`, '', ...[...tourCount].sort().map(([t, n]) => `- ${t}: ${n}`), '');
out.push(`## Tour names looked up this run`, '', report.tours.size ? 'phish.net name → name on the site (renames go in scripts/phishcrit/tours.json; one-offs in overrides.json):' : 'None.', '');
for (const [raw, t] of [...report.tours].sort()) out.push(`- ${raw} → **${t}**`);
if (report.toursFailed.length) out.push('', 'Not filled in:', ...report.toursFailed.map((x) => `- ${x}`));
out.push('', `## Images`, '', `${report.images} image(s) copied into ${IMG_DIR}.`);
if (report.imagesFailed.length) out.push('', 'Failed (still on Substack):', ...report.imagesFailed.map((x) => `- ${x}`));
if (report.audio.length) out.push('', '## Audio', '', ...report.audio.map((x) => `- ${x}`));
fs.writeFileSync('scripts/phishcrit/enrich-report.md', out.join('\n') + '\n');
console.log(out.join('\n'));
