#!/usr/bin/env node
// PhishCrit: move a post's lead image(s) out from under the header and player.
//
// On Substack most posts open with an image (Phishbill, ticket stub, poster).
// On the site that image sits awkwardly between the cassette player and the essay,
// so it moves to after the 2nd paragraph — or, if that paragraph ends in a footnote
// or isn't followed by another plain paragraph, to the next break between two plain
// paragraphs. If there's no such break, the image stays put and the post is reported.
//
// Used by convert.mjs, and runnable on posts already converted:
//   node scripts/phishcrit/lead-images.mjs [src/content/phishcrit]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const isFigure = (b) => /^<figure[\s>]/.test(b.trim());
const isFootnoteDef = (b) => /^\[\^\d+\]:/.test(b.trim());
// A "plain" paragraph: ordinary prose, not HTML (images, embeds, tweets, audio),
// a heading, quote, list, table, rule or footnote definition.
const isPara = (b) => {
  const t = b.trim();
  return !!t && !/^(<|#|>|[-*+] |\d+\. |\||---|\[\^\d+\]:)/.test(t);
};
const hasFootnote = (b) => /\[\^\d+\]/.test(b);

/** Returns { md, moved, stuck } for a post body (Markdown, no frontmatter). */
export function moveLeadImages(body, minParas = 2) {
  const blocks = body.trim().split(/\n{2,}/);
  let lead = 0;
  while (lead < blocks.length && isFigure(blocks[lead])) lead++;
  if (!lead) return { md: body, moved: 0, stuck: false };
  const figures = blocks.slice(0, lead);
  const rest = blocks.slice(lead);
  let paras = 0, at = -1;
  for (let i = 0; i < rest.length - 1; i++) {
    if (isFootnoteDef(rest[i])) break;
    if (!isPara(rest[i])) continue;
    paras++;
    if (paras >= minParas && !hasFootnote(rest[i]) && isPara(rest[i + 1]) && !isFootnoteDef(rest[i + 1])) { at = i; break; }
  }
  if (at < 0) return { md: body, moved: 0, stuck: true };
  const out = [...rest.slice(0, at + 1), ...figures, ...rest.slice(at + 1)];
  return { md: out.join('\n\n') + '\n', moved: figures.length, stuck: false };
}

/** Same, for a whole .md file with frontmatter. */
export function moveInFile(src) {
  const m = src.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/);
  if (!m) return { src, moved: 0, stuck: false };
  const r = moveLeadImages(m[2]);
  return { src: m[1] + r.md, moved: r.moved, stuck: r.stuck };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? 'src/content/phishcrit';
  let moved = 0; const stuck = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const file = path.join(dir, f);
    const before = fs.readFileSync(file, 'utf8');
    const r = moveInFile(before);
    if (r.moved) { fs.writeFileSync(file, r.src); moved++; }
    if (r.stuck) stuck.push(f);
  }
  console.log(`Moved lead images in ${moved} post(s).${stuck.length ? ` Left at the top (no plain paragraph break): ${stuck.join(', ')}` : ''}`);
}
