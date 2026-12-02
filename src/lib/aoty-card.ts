// Albums of the Year share cards (1200×630 PNG): the year's current top 5 with covers, drawn at
// build time with satori + resvg (same approach as lib/og-card.ts). Served by
// src/pages/projects/aoty/og/[card].png.ts. The file name carries the list count
// (e.g. 2026-13.png) so a chart update gets a new URL and social sites fetch the new card.
import fs from 'node:fs';
import path from 'node:path';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import type { Year } from './aoty';

const font = (pkg: string, file: string) => fs.readFileSync(path.join(process.cwd(), 'node_modules/@fontsource', pkg, 'files', file));
type Font = { name: string; data: Buffer; weight: 400 | 500 | 700 | 800; style: 'normal' };
let fonts: Font[] | null = null;
const loadFonts = () => (fonts ??= [
  { name: 'Anton', data: font('anton', 'anton-latin-400-normal.woff'), weight: 400, style: 'normal' },
  { name: 'Anton', data: font('anton', 'anton-latin-ext-400-normal.woff'), weight: 400, style: 'normal' },
  ...([500, 700, 800] as const).flatMap((w) => ['latin', 'latin-ext'].map((s) => (
    { name: 'Sans', data: font('schibsted-grotesk', `schibsted-grotesk-${s}-${w}-normal.woff`), weight: w, style: 'normal' as const }))),
]);

const C = { paper: '#F4EFE3', ink: '#1B1B19', green: '#00703A', greenMid: '#7CC49A', yellow: '#FFC20E', mute: '#5B5A55' };
const svgURI = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const MONOGRAM = svgURI(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 76.5 56.5"><path d="M6 36V20a10 10 0 0 1 10-10" fill="none" stroke="${C.ink}" stroke-width="7" stroke-linecap="round"/><path d="M24 36V20a8 8 0 0 1 16 0v16M40 20a8 8 0 0 1 16 0v16" fill="none" stroke="${C.ink}" stroke-width="7" stroke-linecap="round"/><path d="M4 52 H54 A18 18 0 0 0 72 34 V10" fill="none" stroke="${C.yellow}" stroke-width="5" stroke-linecap="round"/></svg>`);

type Node = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({ type, props: { style, children, ...extra } });

/** Cover as a data URI from public/, or null (then a plain tile is drawn). */
function cover(src?: string) {
  if (!src || !src.startsWith('/')) return null;
  const file = path.join(process.cwd(), 'public', src);
  if (!fs.existsSync(file)) return null;
  const ext = path.extname(file).toLowerCase() === '.png' ? 'png' : 'jpeg';
  return `data:image/${ext};base64,${fs.readFileSync(file).toString('base64')}`;
}

/** Trim text that would run past two lines in a 200px column (rough, by characters). */
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

export const cardFile = (y: Year) => `${y.meta.year}-${y.pubs.length}`;
export const cardPath = (y: Year) => `/projects/aoty/og/${cardFile(y)}.png`;
export const cardAlt = (y: Year) => `The Consensus 200, ${y.meta.year}: the top 5 after ${y.pubs.length} year-end lists. ` +
  y.albums.slice(0, 5).map((a) => `${a.pos}. ${a.artist}, ${a.title}`).join('; ');

export async function renderAotyCard(y: Year) {
  const n = y.pubs.length;
  const final = y.meta.status === 'final';
  const top = y.albums.slice(0, 5);

  const strip = h('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 72, padding: '0 48px', borderBottom: `3px solid ${C.ink}` }, [
    h('div', { display: 'flex', alignItems: 'center', gap: 14 }, [
      h('img', {}, undefined, { src: MONOGRAM, width: 50, height: 37 }),
      h('span', { fontFamily: 'Sans', fontWeight: 800, fontSize: 26 }, 'robmitchum.com'),
    ]),
    h('span', { fontFamily: 'Sans', fontWeight: 800, fontSize: 20, letterSpacing: 2, textTransform: 'uppercase' }, 'Albums of the Year'),
  ]);

  const mast = h('div', { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', background: C.green, color: '#fff', padding: '18px 48px 16px' }, [
    h('span', { fontFamily: 'Anton', fontSize: 84, lineHeight: 1 }, `The Consensus 200 · ${y.meta.year}`),
    h('span', { fontFamily: 'Sans', fontWeight: 700, fontSize: 24, marginBottom: 8 }, final ? `Final · ${n} lists` : `Top 5 after ${n} lists`),
  ]);

  const cols = h('div', { display: 'flex', flex: 1, gap: 24, padding: '34px 48px 0' }, top.map((a) => {
    const img = cover(a.links.cover);
    return h('div', { display: 'flex', flexDirection: 'column', width: 202 }, [
      h('div', { display: 'flex', position: 'relative', width: 202, height: 202, border: `2px solid ${C.ink}`, background: C.greenMid }, [
        img ? h('img', { width: '100%', height: '100%', objectFit: 'cover' }, undefined, { src: img }) : null,
        h('div', { display: 'flex', position: 'absolute', left: -2, top: -2, background: C.ink, color: '#fff', fontFamily: 'Anton', fontSize: 40, lineHeight: 1, padding: '6px 12px 8px' }, String(a.pos)),
      ]),
      h('span', { fontFamily: 'Sans', fontWeight: 800, fontSize: 24, lineHeight: 1.12, marginTop: 12 }, clip(a.title, 34)),
      h('span', { fontFamily: 'Sans', fontWeight: 500, fontSize: 21, lineHeight: 1.15, marginTop: 4, color: C.mute }, clip(a.artist, 32)),
    ]);
  }));

  const root = h('div', { display: 'flex', flexDirection: 'column', width: 1200, height: 630, background: C.paper, color: C.ink }, [
    strip, mast, h('div', { display: 'flex', height: 8, background: C.ink }), cols,
  ]);

  const svg = await satori(root as any, { width: 1200, height: 630, fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
}
