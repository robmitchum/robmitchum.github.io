// PhishCrit footnotes (notes/phishcrit-design.md): instead of a list at the end of
// the post, each note is shown inline, handwritten, at the end of the paragraph
// that holds its marker. Markers are asterisks: *, **, *** …
// Works on the GFM footnote HTML the default Markdown processor emits.

const NOTE_END = /<\/(p|li|h[2-6]|figcaption|blockquote)>/;

export function inlineFootnotes(html: string): string {
  const sec = html.match(/<section[^>]*data-footnotes[^>]*>[\s\S]*?<\/section>/);
  if (!sec) return html;
  const defs = new Map<string, string>();
  for (const m of sec[0].matchAll(/<li id="([^"]+)">([\s\S]*?)<\/li>/g)) {
    const body = m[2]
      .replace(/<a [^>]*data-footnote-backref[^>]*>[\s\S]*?<\/a>/g, '')
      .replace(/<\/p>\s*<p>/g, ' ')
      .replace(/<\/?p>/g, '')
      .trim();
    defs.set(m[1], body);
  }
  let out = html.replace(sec[0], '');

  const REF = /<sup><a href="#([^"]+)" id="([^"]+)" data-footnote-ref[^>]*>[^<]*<\/a><\/sup>/;
  let n = 0;
  let result = '';
  let pending: string[] = [];
  while (out.length) {
    const r = out.match(REF);
    const e = out.match(NOTE_END);
    const ri = r?.index ?? Infinity, ei = e?.index ?? Infinity;
    if (ri === Infinity && ei === Infinity) { result += out; break; }
    if (ri < ei) {
      const [all, id, refId] = r!;
      const marks = '*'.repeat(++n);
      result += out.slice(0, ri) + `<sup class="fn"><a href="#${id}" id="${refId}" class="fn-ref" aria-label="Footnote ${n}">${marks}</a></sup>`;
      pending.push(`<span class="sn" id="${id}"><span class="sn-mark" aria-hidden="true">${marks}</span> ${defs.get(id) ?? ''}</span>`);
      out = out.slice(ri + all.length);
    } else {
      result += out.slice(0, ei) + pending.join('') + e![0];
      pending = [];
      out = out.slice(ei + e![0].length);
    }
  }
  return result + pending.join('');
}
