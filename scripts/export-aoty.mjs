#!/usr/bin/env node
// Albums of the Year: turn one year's Google Sheet into src/data/aoty/<year>.json.
//
//   npm run aoty -- 2025 --download        fetch the sheet tab as CSV (the sheet must be
//                                          shared "anyone with the link can view")
//   npm run aoty -- 2025 path/to/file.csv  use a CSV you downloaded (File → Download → CSV)
//
// The tab is read by header name: the first column is "Artist - Title", every column
// whose header matches an abbreviation in src/data/aoty/publications/<year>.json is a
// list, and the stats columns on the right (AVG, CONS SCORE, # Lists, …) are ignored —
// the site recomputes them. Optional LISTEN, BUY and COVER columns (filled in the sheet by
// scripts/sheets/aoty-links.gs, or by hand) hold the album's links; LINK CHECK is ignored. A header the script doesn't recognize stops it, so a new
// list can't be dropped by accident: add the outlet to the publications file first.
//
// Short lists (under 50 albums) live on their own tab and in their own file,
// src/data/aoty/<year>-short.json; the chart's list filters add them in. --download picks
// them up when years.json gives the year a "shortTab"; with files, add --short <file>.
// Their publications have "kind": "short" in the publications file.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(root, 'src/data/aoty');

const args = process.argv.slice(2);
const shortAt = args.indexOf('--short');
const shortFile = shortAt < 0 ? null : args.splice(shortAt, 2)[1];
const [yearArg, source] = args;
const year = Number(yearArg);
if (!year || !source) {
  console.error('Usage: npm run aoty -- <year> --download | <file.csv> [--short <file.csv>]');
  process.exit(1);
}

const years = JSON.parse(readFileSync(resolve(dataDir, 'years.json'), 'utf8'));
const meta = years.find((y) => y.year === year);
if (!meta) fail(`${year} isn't in src/data/aoty/years.json. Add it (sheetId, tab) first.`);
const allPubs = JSON.parse(readFileSync(resolve(dataDir, `publications/${year}.json`), 'utf8'));
const pubs = allPubs.filter((p) => p.kind !== 'short');
const byAbbr = new Map(pubs.map((p) => [norm(p.abbr), p]));

// Columns that hold stats, ids or notes rather than a publication's list.
const IGNORE = new Set(['AVG', 'AVERAGE', 'WT-AVG', 'WTAVG', 'WT AVG', 'CONS SCORE', 'CONS', 'CONSENSUS',
  '# LISTS', '#LISTS', 'LISTS', 'TOP 10S', 'TOP10S', 'TOP 10', '#1S', '# 1S', 'NO. 1S', 'ID', 'GENRE', 'NOTES',
  'LINK CHECK', '']);

const rows = await readTab(source, meta.tab);

const header = rows[0].map((h) => String(h ?? '').trim());
const cols = []; // [columnIndex, publication]
const unknown = [];
// Optional link columns: a URL here beats anything the links script finds.
const listenCol = header.findIndex((h) => h.toUpperCase() === 'LISTEN');
const buyCol = header.findIndex((h) => h.toUpperCase() === 'BUY');
const coverCol = header.findIndex((h) => h.toUpperCase() === 'COVER');
header.forEach((h, i) => {
  if (i === 0 || i === listenCol || i === buyCol || i === coverCol) return;
  // CONS is both Consequence's abbreviation and a stats heading in some years: a known
  // publication wins.
  const p = byAbbr.get(norm(h));
  if (p) cols.push([i, p]);
  else if (!IGNORE.has(h.toUpperCase())) unknown.push(h);
});
if (unknown.length) {
  fail(`Unrecognized column header(s): ${unknown.join(', ')}.\n` +
    `Add them to src/data/aoty/publications/${year}.json (abbr, name, url), or to IGNORE in this script if they aren't lists.`);
}
const missing = pubs.filter((p) => !cols.some(([, c]) => c === p));
if (missing.length) fail(`No column for: ${missing.map((p) => p.abbr).join(', ')} (in publications/${year}.json but not the sheet).`);

const albums = [];
const seen = new Map();
const problems = [];
for (let r = 1; r < rows.length; r++) {
  const cell = String(rows[r][0] ?? '').trim();
  if (!cell) continue;
  const split = splitAlbum(cell);
  if (!split) { problems.push(`row ${r + 1}: "${cell}" has no " - " between artist and title`); continue; }
  const ranks = cols.map(([i]) => {
    const v = String(rows[r][i] ?? '').trim();
    if (!v) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 1) { problems.push(`row ${r + 1} (${cell}), ${header[i]}: "${v}" isn't a rank`); return null; }
    return n;
  });
  if (!ranks.some((x) => x !== null)) continue; // a row with no list placements
  const key = cell.toLowerCase();
  if (seen.has(key)) problems.push(`row ${r + 1}: "${cell}" repeats row ${seen.get(key)}`);
  seen.set(key, r + 1);
  const album = { artist: split[0], title: split[1], ranks };
  for (const [col, field] of [[listenCol, 'listen'], [buyCol, 'buy'], [coverCol, 'cover']]) {
    if (col < 0) continue;
    const v = String(rows[r][col] ?? '').trim();
    if (!v) continue;
    if (!/^https?:\/\//.test(v)) problems.push(`row ${r + 1} (${cell}), ${header[col]}: "${v}" isn't a link`);
    else album[field] = v;
  }
  albums.push(album);
}
if (problems.length) fail(`Fix these in the sheet (or the CSV) and run again:\n  ${problems.join('\n  ')}`);

// linkColumns: the sheet manages links (scripts/sheets/aoty-links.gs), so the links script
// only downloads covers.
const out = { year, pubs: cols.map(([, p]) => p.abbr), linkColumns: listenCol >= 0, albums };
const path = resolve(dataDir, `${year}.json`);
writeFileSync(path, JSON.stringify(out, null, 0).replace(/\},\{"artist"/g, '},\n{"artist"') + '\n');
const nl = albums.filter((a) => a.listen).length; const nb = albums.filter((a) => a.buy).length;
console.log(`Wrote ${path}: ${albums.length} albums on ${cols.length} lists${nl || nb ? `; ${nl} Listen and ${nb} Buy links from the sheet` : ''}.`);

if (shortFile || (source === '--download' && meta.shortTab)) {
  const shortRows = await readTab(shortFile ?? source, meta.shortTab);
  exportShort(shortRows, allPubs.filter((p) => p.kind === 'short'), albums);
}

// ---------------------------------------------------------------------------

async function readTab(src, tab) {
  if (src === '--download') {
    const url = `https://docs.google.com/spreadsheets/d/${meta.sheetId}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(tab)}`;
    console.log(`Downloading ${tab} tab of the ${year} sheet…`);
    const res = await fetch(url);
    if (!res.ok) fail(`Download failed (${res.status}). Is the sheet shared "anyone with the link"?`);
    return parseCsv(await res.text());
  }
  const text = readFileSync(src, 'utf8');
  // A Sheets API values response ({ "values": [[…]] }), as saved by the Sheets connector,
  // or a plain CSV.
  return text.trimStart().startsWith('{') ? JSON.parse(text).values : parseCsv(text);
}

// The Short Lists tab: album in the first column, "ON CLASSIC?" ignored, then one column per list.
function exportShort(tabRows, shortPubs, classic) {
  const head = tabRows[0].map((h) => String(h ?? '').trim());
  const shortCols = []; const bad = []; const issues = [];
  head.forEach((h, i) => {
    if (i === 0 || !h || h.toUpperCase() === 'ON CLASSIC?') return;
    const p = shortPubs.find((x) => norm(x.abbr) === norm(h));
    if (p) shortCols.push([i, p]); else bad.push(h);
  });
  if (bad.length) fail(`Short lists: unrecognized column(s) ${bad.join(', ')}. Add them to publications/${year}.json with "kind": "short".`);
  const gone = shortPubs.filter((p) => !shortCols.some(([, c]) => c === p));
  if (gone.length) fail(`Short lists: no column for ${gone.map((p) => p.abbr).join(', ')}.`);
  // Albums are matched to Classic ignoring case; Classic's spelling is the one shown.
  const known = new Map(classic.map((a) => [`${a.artist} - ${a.title}`.toLowerCase(), a]));
  const seenShort = new Set(); const list = [];
  for (let r = 1; r < tabRows.length; r++) {
    const cell = String(tabRows[r][0] ?? '').trim();
    if (!cell) continue;
    const split = splitAlbum(cell);
    if (!split) { issues.push(`row ${r + 1}: "${cell}" has no " - " between artist and title`); continue; }
    const ranks = shortCols.map(([i]) => {
      const v = String(tabRows[r][i] ?? '').trim();
      if (!v) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 1) { issues.push(`row ${r + 1} (${cell}), ${head[i]}: "${v}" isn't a rank`); return null; }
      return n;
    });
    if (!ranks.some((x) => x !== null)) continue;
    const key = cell.toLowerCase();
    if (seenShort.has(key)) issues.push(`row ${r + 1}: "${cell}" is on the tab twice`);
    seenShort.add(key);
    const match = known.get(key);
    list.push({ artist: match?.artist ?? split[0], title: match?.title ?? split[1], ranks });
  }
  if (issues.length) fail(`Short lists: fix these in the sheet and run again:\n  ${issues.join('\n  ')}`);
  const shortPath = resolve(dataDir, `${year}-short.json`);
  writeFileSync(shortPath, JSON.stringify({ year, pubs: shortCols.map(([, p]) => p.abbr), albums: list }).replace(/\},\{"artist"/g, '},\n{"artist"') + '\n');
  const fresh = list.filter((a) => !known.has(`${a.artist} - ${a.title}`.toLowerCase())).length;
  console.log(`Wrote ${shortPath}: ${list.length} albums on ${shortCols.length} short lists (${fresh} not on Classic).`);
}


function fail(msg) { console.error(msg); process.exit(1); }
function norm(s) { return String(s).trim().toUpperCase(); }

// "Artist - Title". Splits at the first " - "; an artist with " - " in the name would need
// an override, but none so far. Also accepts en/em dashes.
function splitAlbum(s) {
  const m = s.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? [m[1].trim(), m[2].trim()] : null;
}

function parseCsv(text) {
  const out = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); out.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); out.push(row); }
  return out;
}
