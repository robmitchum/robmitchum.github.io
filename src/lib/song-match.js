// Shared by the post page (browser: clickable setlist songs → cassette player) and
// scripts/phishcrit/match-report.mjs (Node: how many songs find their Relisten track).
// Plain JS so both can import it.

// Titles with commas in them, so a written setlist line can be split into songs.
export const COMMA_SONGS = ['My Friend, My Friend', "I'm Blue, I'm Lonesome", 'Hello, Hello', 'Yeah, Yeah, Yeah', 'Rock and Roll, Part Two'];

/** Split a written setlist line into songs, keeping the separators exactly as written.
 *  "Mike's Song -> Frankie Says > Weekapaug" → [{ song: "Mike's Song", sep: " -> " }, …] */
export function tokenizeSet(text) {
  let t = text ?? '';
  COMMA_SONGS.forEach((c, i) => (t = t.split(c).join(`\u0000${i}\u0000`)));
  const out = [];
  const re = /(\s*(?:,|->|>)\s*)/g;
  let last = 0, m;
  while ((m = re.exec(t))) {
    out.push({ song: t.slice(last, m.index), sep: m[1] });
    last = m.index + m[1].length;
  }
  out.push({ song: t.slice(last), sep: '' });
  const restore = (x) => x.replace(/\u0000(\d+)\u0000/g, (_m, i) => COMMA_SONGS[Number(i)]);
  return out.map((x) => ({ song: restore(x.song).trim(), sep: x.sep })).filter((x) => x.song);
}

// Abbreviations phish.in uses in combined track titles ("HYHU > Bike > HYHU").
const ABBR = { hyhu: 'hold your head up', tmwsiy: 'man who stepped into yesterday', yem: 'you enjoy myself', dwd: 'down with disease', asz: 'also sprach zarathustra', 'mike s': "mike s song", bbfcfm: 'big black furry creature from mars', bbfcm: 'big black furry creature from mars', soam: 'split open and melt', ctb: 'cars trucks buses', fyf: 'fuck your face', ' 2001': 'also sprach zarathustra' };

/** Loose title key: case, punctuation, "&"/"and", "thru"/"through", a leading "The" and
 *  bracketed notes don't matter. */
export function songKey(s) {
  return String(s).toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[’‘`]/g, "'")
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\bthru\b/g, 'through')
    .replace(/\bpt\.?\b/g, 'part')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/^\s*the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(.+)$/, (k) => ABBR[k] ?? k);
}

const same = (a, b) => {
  const x = songKey(a), y = songKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // "Also Sprach Zarathustra" vs "Also Sprach Zarathustra (2001)", "Jam" variants, etc.
  const short = x.length < y.length ? x : y, long = x.length < y.length ? y : x;
  return short.length >= 5 && (long.startsWith(short + ' ') || long.endsWith(' ' + short));
};

/** Match setlist songs to Relisten tracks, in order.
 *  sets: [[song, song, …], …] (the header's sets, in order)
 *  tracks: [{ title, setIndex }] (Relisten, in order; setIndex = 0-based set number)
 *  Returns, for each set, an array of track indexes (or -1 when there's no confident match).
 *  Songs are matched within their own set first, moving forward only, so repeats
 *  (Mike's … Weekapaug, Tweezer … Tweezer Reprise) land on the right track. */
export function matchSongs(sets, tracks) {
  // A track titled "HYHU > Bike > HYHU" stands for three songs: expand it into one entry
  // per part, each pointing at the same track.
  tracks = tracks.flatMap((t, i) => String(t.title).split(/\s*-?>\s*/).filter(Boolean).map((title) => ({ title, setIndex: t.setIndex, real: i })));
  const bySet = new Map();
  tracks.forEach((t, i) => { if (!bySet.has(t.setIndex)) bySet.set(t.setIndex, []); bySet.get(t.setIndex).push(i); });
  const setIdx = [...bySet.keys()].sort((a, b) => a - b);
  const sameShape = setIdx.length === sets.length;
  let globalNext = 0;
  const result = sets.map((songs, si) => {
    const pool = sameShape ? bySet.get(setIdx[si]) : tracks.map((_t, i) => i).filter((i) => i >= globalNext);
    let p = 0;
    return songs.map((song) => {
      // look a few tracks ahead (soundchecks, unlisted jams, tease tracks)
      for (let k = p; k < Math.min(pool.length, p + 6); k++) {
        if (same(song, tracks[pool[k]].title)) { p = k + 1; globalNext = pool[k] + 1; return pool[k]; }
      }
      return -1;
    });
  });
  // Sandwiches: "Hold Your Head Up > Bike > Hold Your Head Up" is often one or two tracks,
  // with Bike inside. A song left unmatched between two matched songs that sit on the same
  // or consecutive tracks plays the track it's inside.
  for (const row of result) {
    row.forEach((ti, k) => {
      if (ti >= 0) return;
      let p = k - 1; while (p >= 0 && row[p] < 0) p--;
      let n = k + 1; while (n < row.length && row[n] < 0) n++;
      if (p >= 0 && n < row.length && row[n] - row[p] <= 1 && row[n] >= row[p]) row[k] = row[p];
    });
  }
  // back from expanded entries to real track indexes
  return result.map((row) => row.map((i) => (i >= 0 ? tracks[i].real : -1)));
}
