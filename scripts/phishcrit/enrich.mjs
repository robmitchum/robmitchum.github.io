#!/usr/bin/env node
// PhishCrit migration, step 2 (runs in the GitHub Action, which has open internet):
//   1. Tour names from phish.net for posts that don't have one yet
//      (needs the PHISHNET_API_KEY repo secret). Side-project posts → "Side Projects".
//   2. Copies images still on Substack's servers into public/phishcrit/images/<slug>/,
//      resized to at most 1456px wide, and points the posts at the copies.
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
const MAX_W = 1456;
const overrides = fs.existsSync('scripts/phishcrit/tours.json') ? JSON.parse(fs.readFileSync('scripts/phishcrit/tours.json', 'utf8')) : {};
const report = { tours: new Map(), toursFailed: [], images: 0, imagesFailed: [], audio: [], notes: [] };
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
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const img = sharp(buf, { animated: true });
  const meta = await img.metadata();
  let fmt = meta.format === 'jpeg' ? 'jpg' : meta.format;
  let out;
  if (fmt === 'gif' || (meta.pages ?? 1) > 1) { out = buf; fmt = 'gif'; }
  else {
    const pipe = (meta.width ?? 0) > MAX_W ? img.resize({ width: MAX_W }) : img;
    if (fmt === 'png') out = await pipe.png({ compressionLevel: 9, palette: (meta.channels ?? 3) <= 3 && !meta.hasAlpha ? false : undefined }).toBuffer();
    else if (fmt === 'webp') out = await pipe.webp({ quality: 82 }).toBuffer();
    else { out = await pipe.jpeg({ quality: 82, mozjpeg: true }).toBuffer(); fmt = 'jpg'; }
  }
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
out.push(`## Tours`, '', report.tours.size ? 'phish.net name → name on the site (fix any in scripts/phishcrit/tours.json):' : 'No new tour names this run.', '');
for (const [raw, t] of [...report.tours].sort()) out.push(`- ${raw} → **${t}**`);
if (report.toursFailed.length) out.push('', 'Not filled in:', ...report.toursFailed.map((x) => `- ${x}`));
out.push('', `## Images`, '', `${report.images} image(s) copied into ${IMG_DIR}.`);
if (report.imagesFailed.length) out.push('', 'Failed (still on Substack):', ...report.imagesFailed.map((x) => `- ${x}`));
if (report.audio.length) out.push('', '## Audio', '', ...report.audio.map((x) => `- ${x}`));
fs.writeFileSync('scripts/phishcrit/enrich-report.md', out.join('\n') + '\n');
console.log(out.join('\n'));
