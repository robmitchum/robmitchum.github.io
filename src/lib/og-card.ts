// Per-post share cards (1200×630 PNG), drawn at build time with satori (layout → SVG) and
// resvg (SVG → PNG). Served by src/pages/phishcrit/og/[slug].png.ts and used as og:image on
// each post. Same look as public/og-phishcrit.png: purple strip, notebook sheet, handwriting.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';

const font = (pkg: string, file: string) => fs.readFileSync(path.join(process.cwd(), 'node_modules/@fontsource', pkg, 'files', file));
let fonts: { name: string; data: Buffer; weight: 400 | 800; style: 'normal' }[] | null = null;
const loadFonts = () => (fonts ??= [
  { name: 'Hand', data: font('architects-daughter', 'architects-daughter-latin-400-normal.woff'), weight: 400, style: 'normal' },
  { name: 'Black', data: font('unifrakturmaguntia', 'unifrakturmaguntia-latin-400-normal.woff'), weight: 400, style: 'normal' },
  { name: 'Sans', data: font('schibsted-grotesk', 'schibsted-grotesk-latin-800-normal.woff'), weight: 800, style: 'normal' },
]);

const C = { paper: '#FBF6E8', sheet: '#FFFDF5', rule: '#B7CCE3', ink: '#1B1B19', purple: '#4B2367' };
const svgURI = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const MONOGRAM = svgURI('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 76.5 56.5"><path d="M6 36V20a10 10 0 0 1 10-10" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/><path d="M24 36V20a8 8 0 0 1 16 0v16M40 20a8 8 0 0 1 16 0v16" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/><path d="M4 52 H54 A18 18 0 0 0 72 34 V10" fill="none" stroke="#E2231A" stroke-width="5" stroke-linecap="round"/></svg>');
const SQUIGGLE = svgURI('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 8" preserveAspectRatio="none"><path d="M2 5 C 180 2, 420 6.5, 620 3.5 S 900 4.5, 998 2.5" fill="none" stroke="#1B1B19" stroke-width="2.6" stroke-linecap="round"/></svg>');

type Node = { type: string; props: { style?: Record<string, unknown>; children?: unknown; [k: string]: unknown } };
const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({ type, props: { style, children, ...extra } });

/** Architects Daughter has no real small caps in satori, so imitate them: capitals and digits
 *  at full size, lowercase letters as smaller capitals. wrap = let words wrap (titles); otherwise
 *  the text stays on one line (tags, show lines), sized by the caller to fit. */
function smallCaps(text: string, size: number, opts: { wrap?: boolean; extra?: Record<string, unknown> } = {}) {
  const runs = (w: string) => {
    const out: Node[] = [];
    for (const m of w.matchAll(/[a-z\u00df-\u00ff]+|[^a-z\u00df-\u00ff]+/g)) {
      const lower = /^[a-z\u00df-\u00ff]/.test(m[0]);
      out.push(h('span', { fontSize: lower ? size * 0.78 : size }, m[0].toUpperCase()));
    }
    return out;
  };
  const words = text.split(/\s+/).filter(Boolean);
  return h('div', { display: 'flex', flexWrap: opts.wrap ? 'wrap' : 'nowrap', alignItems: 'baseline', columnGap: size * 0.3, rowGap: size * 0.05, fontFamily: 'Hand', color: C.ink, letterSpacing: size * 0.02, ...(opts.extra ?? {}) },
    words.map((w) => h('div', { display: 'flex', alignItems: 'baseline', flexShrink: 0 }, runs(w))));
}
/** Font size so a one-line text fits the sheet (Architects Daughter small caps ≈ 0.5em per char). */
const fit = (text: string, max: number, width = 940) => Math.min(max, Math.floor(width / Math.max(1, text.length * 0.5)));

type Card = { title: string; showLine?: string; artist?: string; tour?: string };
// Bump when the design changes so cached cards are redrawn.
const CARD_VERSION = 1;
const CACHE = path.join(process.cwd(), 'node_modules/.cache/phishcrit-og');

/** Cached: each card is drawn once and kept in node_modules/.cache (the deploy workflow keeps
 *  that folder between builds), so builds only draw cards for new or changed posts. */
export async function postCard(o: Card) {
  const key = crypto.createHash('sha1').update(JSON.stringify([CARD_VERSION, o])).digest('hex').slice(0, 16);
  const file = path.join(CACHE, `${key}.png`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const png = await renderPostCard(o);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(file, png);
  return png;
}

export async function renderPostCard(o: Card) {
  const len = o.title.length;
  const titleSize = len <= 18 ? 92 : len <= 28 ? 78 : len <= 42 ? 64 : 54;
  const lineSize = Math.min(fit(o.showLine ?? '', 34), o.artist ? fit(o.artist, 34) : 34);

  const strip = h('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 76, padding: '0 56px', background: C.purple, color: '#fff' }, [
    h('div', { display: 'flex', alignItems: 'center', gap: 14 }, [
      h('img', { width: 46, height: 34 }, undefined, { src: MONOGRAM, width: 46, height: 34 }),
      h('span', { fontFamily: 'Sans', fontWeight: 800, fontSize: 24 }, 'robmitchum.com'),
    ]),
    h('span', { fontFamily: 'Black', fontSize: 52, lineHeight: 1, marginTop: 6 }, 'PhishCrit'),
  ]);

  const tag = o.tour
    ? h('div', { display: 'flex', alignSelf: 'flex-start', padding: '2px 14px 0 2px', borderBottom: `3px solid ${C.ink}`, borderRight: `3px solid ${C.ink}`, marginBottom: 22 }, [smallCaps(o.tour, fit(o.tour, 30, 600))])
    : null;

  const show = o.showLine
    ? h('div', { display: 'flex', flexDirection: 'column', alignSelf: 'flex-start', marginTop: 26 }, [
        ...(o.artist ? [smallCaps(o.artist, lineSize, { extra: { marginBottom: 6 } })] : []),
        smallCaps(o.showLine, lineSize),
        h('img', { width: '100%', height: 9, marginTop: 4 }, undefined, { src: SQUIGGLE, height: 9 }),
      ])
    : null;

  const sheet = h('div', {
    display: 'flex', flexDirection: 'column', position: 'absolute', left: 70, right: 70, top: 116, height: 620,
    padding: '46px 60px 0', background: C.sheet,
    backgroundImage: `repeating-linear-gradient(180deg, transparent 0px, transparent 42px, ${C.rule} 42px, ${C.rule} 44px)`,
    boxShadow: '0 12px 28px rgba(27,27,25,0.16)', transform: 'rotate(-0.8deg)',
  }, [tag, smallCaps(o.title, titleSize, { wrap: true, extra: { lineHeight: 1.05 } }), show].filter(Boolean));

  const root = h('div', { width: 1200, height: 630, display: 'flex', flexDirection: 'column', position: 'relative', background: C.paper, overflow: 'hidden' }, [strip, sheet]);
  const svg = await satori(root as any, { width: 1200, height: 630, fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
}
