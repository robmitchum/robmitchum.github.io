// Re-rank a year's albums for a chosen set of lists. No imports: runs in the browser (ListFilters).
// Same method as lib/aoty.ts and the sheet's All Lists tab: average position across the chosen
// lists, with a miss counting 75 (Classic lists) or the list's length + 25 (short lists).
export interface FilterPub { name: string; url?: string; us: boolean; short: boolean; miss: number }
// artist, title, slug, [pub, rank, pub, rank, …], listen URL, buy URL, store
export type FilterAlbum = [string, string, string, number[], string, string, string];
export interface FilterData { year: number; pubs: FilterPub[]; albums: FilterAlbum[] }
export type Region = 'all' | 'us' | 'non-us';
export type Kind = 'all' | 'classic' | 'short';
export interface Ranked { album: FilterAlbum; on: [number, number][]; lists: number; top10s: number; no1s: number; score: number; pos: number }

export function pick(pubs: FilterPub[], region: Region, kind: Kind) {
  return pubs.flatMap((p, i) =>
    (region === 'all' || p.us === (region === 'us')) && (kind === 'all' || p.short === (kind === 'short')) ? [i] : []);
}

export function rescore(d: FilterData, chosen: number[]): Ranked[] {
  const use = new Set(chosen);
  const allMissed = chosen.reduce((s, i) => s + d.pubs[i].miss, 0);
  const out: Ranked[] = [];
  for (const album of d.albums) {
    const on: [number, number][] = [];
    for (let i = 0; i < album[3].length; i += 2) if (use.has(album[3][i])) on.push([album[3][i], album[3][i + 1]]);
    if (!on.length) continue;
    const sum = on.reduce((s, [p, r]) => s + r - d.pubs[p].miss, allMissed);
    out.push({
      album, on: on.sort((a, b) => a[1] - b[1] || a[0] - b[0]), lists: on.length,
      top10s: on.filter((x) => x[1] <= 10).length, no1s: on.filter((x) => x[1] === 1).length,
      score: sum / chosen.length, pos: 0,
    });
  }
  out.sort((a, b) => a.score - b.score || b.lists - a.lists || b.top10s - a.top10s
    || a.album[0].localeCompare(b.album[0], 'en') || a.album[1].localeCompare(b.album[1], 'en'));
  out.forEach((r, i) => { r.pos = i + 1; });
  return out;
}
