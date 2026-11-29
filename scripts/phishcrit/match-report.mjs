#!/usr/bin/env node
// How many header-setlist songs find their track on Relisten (and so become clickable).
// Runs in the "PhishCrit migration (enrich)" Action (needs open internet); writes
// scripts/phishcrit/match-report.md. Same matcher as the post page: src/lib/song-match.js.

import fs from 'node:fs';
import path from 'node:path';
import { tokenizeSet, matchSongs } from '../../src/lib/song-match.js';

const DIR = 'src/content/phishcrit';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (src, key) => src.match(new RegExp(`^${key}: "?([^"\\n]*)"?$`, 'm'))?.[1];

function frontSets(src) {
  const fm = src.split('\n---\n')[0];
  const block = fm.split(/^setlist:\s*$/m)[1];
  if (!block) return [];
  const sets = [];
  for (const line of block.split('\n')) {
    if (/^\S/.test(line)) break; // next top-level key
    const t = line.match(/^\s+text: (".*")\s*$/);
    if (t) sets.push(tokenizeSet(JSON.parse(t[1])).map((x) => x.song));
  }
  return sets;
}

async function relisten(date) {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(`https://api.relisten.net/api/v2/artists/phish/shows/${date}`, {
      headers: { 'User-Agent': 'robmitchum.com PhishCrit archive (setlist check; https://robmitchum.com/phishcrit/)', Accept: 'application/json' },
    });
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) { await sleep(2000 * (i + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const show = await res.json();
    const src = [...(show.sources ?? [])].sort((a, b) => (b.is_soundboard ? 1 : 0) - (a.is_soundboard ? 1 : 0) || (b.avg_rating ?? 0) - (a.avg_rating ?? 0))[0];
    if (!src) return null;
    const tracks = [];
    (src.sets ?? []).forEach((set, si) => (set.tracks ?? []).forEach((t) => t.mp3_url && tracks.push({ title: t.title, setIndex: si })));
    return tracks;
  }
  throw new Error('Relisten kept failing');
}

let total = 0, hit = 0;
const perfect = [], partial = [], none = [], skipped = [];
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.md')).sort()) {
  const slug = f.replace(/\.md$/, '');
  const src = fs.readFileSync(path.join(DIR, f), 'utf8');
  if (get(src, 'artist')) { skipped.push(`${slug} (side project)`); continue; }
  const date = get(src, 'relisten')?.match(/\/phish\/(\d{4})\/(\d{2})\/(\d{2})/)?.slice(1).join('-') ?? get(src, 'showDate');
  const sets = frontSets(src);
  if (!date || !sets.length) { skipped.push(`${slug} (no show date or setlist)`); continue; }
  let tracks;
  try { tracks = await relisten(date); } catch (e) {
    none.push(`${slug} (${date}): ${e.message}`);
    if (none.length >= 5 && !perfect.length && !partial.length) { none.push('(stopped: Relisten refused the first requests)'); break; }
    continue;
  }
  await sleep(200);
  const n = sets.flat().length;
  total += n;
  if (!tracks) { none.push(`${slug} (${date}): not on Relisten`); continue; }
  const m = matchSongs(sets, tracks);
  const misses = sets.flatMap((s, i) => s.filter((_x, k) => m[i][k] < 0));
  hit += n - misses.length;
  if (!misses.length) perfect.push(slug);
  else partial.push(`${slug} (${date}): ${n - misses.length}/${n} — not matched: ${misses.join(' · ')}`);
}

const pct = total ? ((hit / total) * 100).toFixed(1) : '0';
const out = [
  `# Setlist → Relisten match report (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`, '',
  `${hit} of ${total} setlist songs (${pct}%) match a Relisten track and are clickable in the post header.`,
  `${perfect.length} posts match completely; ${partial.length} partly; ${none.length} not at all; ${skipped.length} skipped.`, '',
  `## Partly matched (${partial.length})`, '', 'Unmatched songs stay plain text. Often a title difference or a jam Relisten names differently; add a rule to songKey() in src/lib/song-match.js if a pattern repeats.', '',
  ...partial.map((x) => `- ${x}`), '',
  `## No Relisten match (${none.length})`, '', ...none.map((x) => `- ${x}`), '',
  `## Skipped (${skipped.length})`, '', ...skipped.map((x) => `- ${x}`), '',
];
fs.writeFileSync('scripts/phishcrit/match-report.md', out.join('\n'));
console.log(out.slice(0, 5).join('\n'));
