// PhishCrit helpers shared by the post, front, archive and tour templates.
// Formats follow notes/phishcrit-design.md (locked 2026-11-29).
import type { CollectionEntry } from 'astro:content';
import { slugify } from './content';

type Post = CollectionEntry<'phishcrit'>;

// Until the email-sending service is chosen, the signup box hands people to
// Substack's own subscribe page (the address isn't passed along; they re-type it).
// Set this to the new service's form endpoint (POST, field "email") in Phase 6.
export const SUBSCRIBE_ACTION: string | null = null;
export const SUBSTACK_SUBSCRIBE = 'https://phishcrit.substack.com/subscribe';

/** "Fall 1998" → "Fall ’98"; "Island Tour 1998" → "Island Tour ’98"; "Side Projects" stays. */
export const tourTag = (tour: string) => {
  const m = tour.match(/^(.*) (\d{4})$/);
  return m ? `${m[1]} ’${m[2].slice(2)}` : tour;
};
export const tourHref = (tour: string) => `/phishcrit/tours/${slugify(tour)}/`;
export const tourYear = (tour: string) => tour.match(/(\d{4})$/)?.[1] ?? 'Misc.';

/** 10/31/98 */
export const shortDate = (d: Date) =>
  `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${String(d.getUTCFullYear()).slice(2)}`;

/** "10/31/98 – Las Vegas, NV – Thomas & Mack Center" (as on Substack) */
export const showLine = (p: Post['data']) =>
  p.showLine ?? [p.showDate && shortDate(p.showDate), p.city, p.venue].filter(Boolean).join(' – ');

/** Side projects: the project name and the show info, for separate lines.
 *  { artist: "Oysterhead", line: "5/4/00 – New Orleans, LA – Saenger Theatre" } */
export const showInfo = (p: Post['data']) => {
  const line = showLine(p);
  const artist = p.artist;
  return artist && line.startsWith(`${artist}: `) ? { artist, line: line.slice(artist.length + 2) } : { artist: undefined, line };
};
/** Non-Phish "tours" that sit outside the run of Phish tours. */
export const NON_TOURS = ['Side Projects', 'Essays'];

export const longDate = (d: Date) =>
  d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

const pad = (n: number) => String(n).padStart(2, '0');
export const isoDay = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** relisten.net/phish/YYYY/MM/DD unless the post overrides it. */
export const relistenUrl = (p: Post['data']) =>
  p.relisten ?? (p.showDate ? `https://relisten.net/phish/${p.showDate.getUTCFullYear()}/${pad(p.showDate.getUTCMonth() + 1)}/${pad(p.showDate.getUTCDate())}` : null);

/** Normalise set names from the export: "1" / "Set 1" / "I" → "Set 1"; "E" / "Encore" → "Encore". */
const ROMAN: Record<string, string> = { I: '1', II: '2', III: '3', IV: '4' };
export const setLabel = (raw: string) => {
  const s = raw.trim().replace(/^set\s*/i, '');
  const enc = s.match(/^e(?:ncore)?\s*(\d+)?$/i);
  if (enc) return enc[1] ? `Encore ${enc[1]}` : 'Encore';
  if (/^\d+$/.test(s)) return `Set ${s}`;
  if (ROMAN[s.toUpperCase()]) return `Set ${ROMAN[s.toUpperCase()]}`;
  return raw.trim();
};
/** "Set 3" → "Set III" for the cassette label. */
export const setRoman = (label: string) => {
  const n = label.match(/^Set (\d)$/)?.[1];
  return n ? `Set ${['', 'I', 'II', 'III', 'IV'][Number(n)]}` : label;
};
type SetEntry = { set: string; text?: string; songs?: string[] };
const SEG = /\s*(->|>)\s*$/;
/** The handwritten setlist line: Rob's own text, or songs joined (", " / " > " / " -> "). */
export const songLine = (s: SetEntry) =>
  s.text ?? (s.songs ?? []).map((x, i, all) => {
    const seg = x.match(SEG)?.[1];
    const name = x.replace(SEG, '');
    return i === all.length - 1 ? name : name + (seg ? ` ${seg} ` : ', ');
  }).join('');

// Titles with commas in them, so a written setlist line can be split into songs.
const COMMA_SONGS = ['My Friend, My Friend', "I'm Blue, I'm Lonesome", 'Hello, Hello', 'Yeah, Yeah, Yeah', 'Rock and Roll, Part Two'];
/** Song titles from a set (search, player fallback). Segue marks dropped. */
export function setSongs(s: SetEntry): string[] {
  if (s.songs) return s.songs.map((x) => x.replace(SEG, ''));
  let t = s.text ?? '';
  COMMA_SONGS.forEach((c, i) => (t = t.split(c).join(`\u0000${i}\u0000`)));
  return t.split(/\s*(?:,|->|>)\s*/).filter(Boolean)
    .map((x) => x.replace(/\u0000(\d+)\u0000/g, (_m, i) => COMMA_SONGS[Number(i)]).trim());
}

/** Flat data the client-side archive search, On this date, etc. need. */
export const postSummary = (p: Post) => ({
  href: `/phishcrit/${p.id}/`,
  title: p.data.title,
  line: showInfo(p.data).line,
  artist: showInfo(p.data).artist ?? null,
  date: p.data.showDate ? isoDay(p.data.showDate) : null,
  tour: p.data.tour ?? null,
  tag: p.data.tour ? tourTag(p.data.tour) : null,
  tourHref: p.data.tour ? tourHref(p.data.tour) : null,
  songs: (p.data.setlist ?? []).flatMap(setSongs).join(' | '),
});

/** Tours grouped by year, in show order, for the archive boxes. */
export function toursByYear(posts: Post[]) {
  const seen = new Map<string, string[]>();
  for (const p of posts) {
    const t = p.data.tour;
    if (!t) continue;
    const y = tourYear(t);
    const list = seen.get(y) ?? [];
    if (!list.includes(t)) list.push(t);
    seen.set(y, list);
  }
  return [...seen.entries()]
    .sort(([a], [b]) => (a === 'Misc.' ? 1 : b === 'Misc.' ? -1 : a.localeCompare(b)))
    .map(([year, tours]) => ({ year, tours }));
}

/** Ordered list of all tours (show order), for prev/next on tour pages. */
export const tourOrder = (posts: Post[]) => [...new Set(posts.map((p) => p.data.tour).filter(Boolean))] as string[];
/** Phish tours only, in show order — for prev/next links between tour pages. */
export const phishTourOrder = (posts: Post[]) => tourOrder(posts).filter((t) => !NON_TOURS.includes(t));
