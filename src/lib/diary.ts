// Listening Diary data and stats. Source: src/data/diary/<year>.json (npm run diary).
import years from '../data/diary/years.json';

export interface Entry { date: string; artist: string; album: string; year: number | null; type: string; format: string | null }
export interface DiaryYear { year: number; fetched: string; entries: Entry[] }

const files = import.meta.glob<{ default: DiaryYear }>('../data/diary/2*.json', { eager: true });
export const diaryYears = years.map((y) => y.year).filter((y) => files[`../data/diary/${y}.json`]).sort((a, b) => b - a);
export const loadDiary = (year: number) => files[`../data/diary/${year}.json`].default;
export const sheetUrl = (year: number) => {
  const m = years.find((y) => y.year === year)!;
  return `https://docs.google.com/spreadsheets/d/${m.sheetId}/edit?usp=sharing`;
};

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const fmtDate = (iso: string, long = false) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${(long ? MONTHS_LONG : MONTHS)[m - 1]} ${d}`;
};
export const num = (n: number) => n.toLocaleString('en-US');
export const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

// Type groups used for the log filter and the counts.
export const typeGroup = (t: string) =>
  t === 'Album' ? 'album' : t === 'Live Show' ? 'live' : 'other'; // Playlist, Radio, DJ Mix …

export function stats(d: DiaryYear) {
  const e = d.entries;
  const last = e.at(-1)!.date;
  const isNew = (x: Entry) => x.year === d.year;
  const withYear = e.filter((x) => x.year);

  const byMonth = MONTHS.map(() => ({ total: 0, fresh: 0 }));
  const byDay = new Map<string, number>();
  for (const x of e) {
    const m = Number(x.date.slice(5, 7)) - 1;
    byMonth[m].total++;
    if (isNew(x)) byMonth[m].fresh++;
    byDay.set(x.date, (byDay.get(x.date) ?? 0) + 1);
  }
  const lastMonth = Number(last.slice(5, 7)) - 1;

  const decades = new Map<number, number>();
  for (const x of withYear) decades.set(Math.floor(x.year! / 10) * 10, (decades.get(Math.floor(x.year! / 10) * 10) ?? 0) + 1);
  const decadeList = [...decades].sort((a, b) => a[0] - b[0]);

  const artists = new Map<string, number>();
  for (const x of e) {
    if (x.artist === 'Various Artists') continue;
    const a = ARTIST_GROUPS[x.artist] ?? x.artist;
    artists.set(a, (artists.get(a) ?? 0) + 1);
  }
  const ranked = [...artists].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  // Up to TOP_ARTISTS rows, but never split a tie at the cutoff: drop the whole tied group.
  let cut = Math.min(TOP_ARTISTS, ranked.length);
  if (cut < ranked.length && ranked[cut][1] === ranked[cut - 1][1]) {
    const tied = ranked[cut][1];
    while (cut > 0 && ranked[cut - 1][1] === tied) cut--;
  }
  const topArtists = ranked.slice(0, cut);

  // Most-logged albums. Grateful Dead "Dave's Picks" releases are left out: they're
  // research for the 36FTVQ podcast (the page says so under the chart).
  // Same artist + title, ignoring case and a trailing "(…)" (so
  // discs and remasters of one release count together). Ties: most recently played first.
  const albums = new Map<string, { artist: string; album: string; n: number; last: string }>();
  for (const x of e) {
    if (isDavesPicks(x)) continue;
    const title = x.album.replace(/\s*\([^)]*\)\s*$/, '');
    const key = `${x.artist.toLowerCase()}|${title.toLowerCase()}`;
    const a = albums.get(key) ?? { artist: x.artist, album: title, n: 0, last: '' };
    a.n++;
    a.last = x.date;
    albums.set(key, a);
  }
  const topAlbums = [...albums.values()].filter((a) => a.n > 1)
    .sort((a, b) => b.n - a.n || b.last.localeCompare(a.last)).slice(0, 10);

  const formats = new Map<string, number>();
  for (const x of e) if (x.format) formats.set(x.format, (formats.get(x.format) ?? 0) + 1);
  const formatList = [...formats].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  // Longest run of consecutive days with at least one entry.
  const days = [...byDay.keys()].sort();
  let streak = 0, run = 0, prev = 0;
  for (const s of days) {
    const t = Date.parse(s) / 864e5;
    run = t - prev === 1 ? run + 1 : 1;
    streak = Math.max(streak, run);
    prev = t;
  }

  return {
    last,
    lastMonth,
    total: e.length,
    albums: e.filter((x) => x.type === 'Album').length,
    live: e.filter((x) => x.type === 'Live Show').length,
    artists: new Set(e.map((x) => x.artist)).size,
    fresh: e.filter(isNew).length,
    avgYear: withYear.length ? Math.round(withYear.reduce((s, x) => s + x.year!, 0) / withYear.length) : null,
    activeDays: byDay.size,
    streak,
    byMonth,
    byDay,
    decadeList,
    topArtists,
    topAlbums,
    formatList,
  };
}

// Artist names counted together in the most-logged artists chart: name in the sheet → name shown.
export const ARTIST_GROUPS: Record<string, string> = {
  'Neil Young': 'Neil Young (incl. Crazy Horse)',
  'Neil Young & Crazy Horse': 'Neil Young (incl. Crazy Horse)',
};
// Most rows in the artists chart (about the height of the albums chart). A tie at the cutoff is
// dropped whole, so the list can be shorter (11 as of Nov 2026).
export const TOP_ARTISTS = 14;

// Display names for the Format column.
export const FORMAT_NAMES: Record<string, string> = {
  Apple: 'Apple Music',
  LMA: 'Live Music Archive',
  LivePhish: 'LivePhish',
  'Digital File': 'Digital file',
};

export const isDavesPicks = (x: Entry) => /^dave'?s picks/i.test(x.album.replace(/’/g, "'"));
