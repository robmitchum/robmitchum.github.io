// The chart page: show rows a page at a time, and re-rank them when a list toggle changes.
import { openAlbumFromHash } from './toggles';
import { pick, rescore, type FilterData, type Kind, type Ranked, type Region } from './rescore';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function el(tag: string, cls = '', text?: string, attrs: Record<string, string> = {}) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

// Same markup as ChartRow.astro + Breakdown.astro, without the last-update extras.
function buildRow(r: Ranked, d: FilterData, n: number) {
  const [artist, title, slug, , listen, buy, store] = r.album;
  const grp = el('div', `grp${r.pos % 10 === 0 ? ' ten' : ''}${r.pos === 1 ? ' one' : ''}`, undefined,
    { role: 'rowgroup', 'data-pos': String(r.pos), id: `album-${slug}` });
  const row = el('div', 'row', undefined, { role: 'row' });
  const pos = el('span', 'n', undefined, { role: 'cell' });
  pos.append(el('span', 'b', '', { 'aria-hidden': 'true' }), String(r.pos));
  const ttl = el('span', 'ttl', undefined, { role: 'cell' });
  const btn = el('button', 'open-btn', undefined, { type: 'button', 'aria-expanded': 'false', 'aria-controls': `b-${slug}` });
  btn.append(el('span', 't nc', title), el('span', 'a nc', artist));
  const meta = [plural(r.lists, 'list'), r.top10s && plural(r.top10s, 'top 10'), r.no1s && plural(r.no1s, 'No. 1')].filter(Boolean).join(' · ');
  const pills = el('span', 'pills');
  for (const [label, href, aria] of [['Buy', buy, `Buy ${title} by ${artist} at ${store}`], ['Listen', listen, `Listen to ${title} by ${artist}`]]) {
    const a = el('a', 'pill', `${label} `, { href, 'aria-label': aria });
    a.append(el('span', '', '↗', { 'aria-hidden': 'true' }));
    pills.append(a);
  }
  ttl.append(btn, el('span', 'meta', meta), pills);
  const cell = (cls: string, text: string) => el('span', `c ${cls}`, text, { role: 'cell' });
  row.append(pos, cell('li', String(r.lists)), ttl, cell('tt', String(r.top10s)), cell('o', String(r.no1s)), cell('sc tnum', r.score.toFixed(1)));

  const bd = el('div', 'breakdown', undefined, { id: `b-${slug}` });
  bd.hidden = true;
  const chips = el('span', 'chips');
  for (const [p, rank] of r.on) {
    const pub = d.pubs[p];
    const chip = el(pub.url ? 'a' : 'span', `chip${rank <= 10 ? ' hi' : ''}`, pub.name, pub.url ? { href: pub.url } : {});
    chip.append(el('b', '', String(rank)));
    chips.append(chip);
  }
  bd.append(el('span', 'kick', `On ${r.lists} of ${n} lists`), chips);
  grp.append(row, bd);
  return grp;
}

export function wireChart() {
  const chart = document.querySelector<HTMLElement>('[data-chart]');
  if (!chart) return;
  const step = Number(chart.dataset.page);
  const next = document.querySelector<HTMLAnchorElement>('[data-next]')!;
  const full = document.querySelector<HTMLElement>('[data-full]')!;
  const count = document.querySelector('[data-chart-count]')!;
  const legend = document.querySelector<HTMLElement>('[data-legend]')!;
  const head = chart.querySelector<HTMLElement>('.hd')!;
  const built = {
    rows: [...chart.querySelectorAll<HTMLElement>('[data-pos]')],
    legend: [...legend.childNodes],
    head,
    noprev: chart.classList.contains('noprev'),
  };
  const params = new URLSearchParams(location.search);

  let shown = 0;
  let total = built.rows.length;
  let filtered: { ranked: Ranked[]; d: FilterData; n: number } | null = null;
  const rows = () => [...chart.querySelectorAll<HTMLElement>('[data-pos]')];

  function show(n: number) {
    shown = Math.min(Math.max(n, step), total);
    if (filtered) {
      const have = rows().length;
      chart!.append(...filtered.ranked.slice(have, shown).map((r) => buildRow(r, filtered!.d, filtered!.n)));
    }
    rows().forEach((r, i) => { r.hidden = i >= shown; });
    count.textContent = `Showing 1–${shown} of ${total}`;
    // As built, the last page leads on to the full list; a filtered chart runs to its own end.
    next.hidden = !!filtered && shown >= total;
    next.textContent = shown < total ? `Next ${Math.min(step, total - shown)}` : 'Keep going: the full list';
    full.hidden = !!filtered;
  }
  function saveUrl() {
    for (const [k, v] of [['show', shown > step ? String(shown) : '']]) v ? params.set(k, v) : params.delete(k);
    const q = params.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }

  next.addEventListener('click', (e) => {
    if (shown >= total) return;
    e.preventDefault();
    const from = shown;
    show(shown + step);
    saveUrl();
    rows()[from]?.querySelector<HTMLElement>('button')?.focus();
  });

  // --- List toggles ---
  const form = document.querySelector<HTMLFormElement>('[data-filters]');
  const status = form?.querySelector<HTMLElement>('[data-filter-status]');
  const statusBuilt = status?.textContent ?? '';
  let data: Promise<FilterData> | null = null;
  let turn = 0;
  const value = (name: string, none: string) => form?.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? none;
  const set = (name: string, v: string | null) => {
    const input = [...(form?.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`) ?? [])].find((i) => i.value === v);
    if (input) input.checked = true;
  };
  const asBuilt = () => value('region', 'all') === 'all' && value('lists', 'classic') === 'classic';

  function restore() {
    filtered = null;
    total = built.rows.length;
    chart!.classList.toggle('noprev', built.noprev);
    chart!.replaceChildren(built.head, ...built.rows);
    legend.replaceChildren(...built.legend);
    status!.textContent = statusBuilt;
  }

  async function apply(want: number) {
    const mine = ++turn;
    const region = value('region', 'all') as Region;
    const kind = value('lists', 'classic') as Kind;
    region === 'all' ? params.delete('region') : params.set('region', region);
    kind === 'classic' ? params.delete('lists') : params.set('lists', kind);
    if (asBuilt()) { chart!.classList.remove('busy'); restore(); show(want); saveUrl(); return; }
    chart!.classList.add('busy');
    let d: FilterData;
    try {
      data ??= fetch(form!.dataset.src!).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); });
      d = await data;
    } catch {
      data = null;
      if (mine !== turn) return;
      chart!.classList.remove('busy');
      form!.reset();
      params.delete('region'); params.delete('lists');
      restore(); show(want);
      status!.textContent = 'Couldn’t load the other lists. Try again.';
      return;
    }
    if (mine !== turn) return; // a newer choice is already on its way
    const chosen = pick(d.pubs, region, kind);
    const ranked = rescore(d, chosen);
    filtered = { ranked, d, n: chosen.length };
    total = ranked.length;
    // Last update, Greatest Gainer and Sleeper tags belong to the standard chart only.
    const hd = built.head.cloneNode(true) as HTMLElement;
    if (!built.noprev) hd.children[1].remove();
    chart!.classList.add('noprev');
    chart!.classList.remove('busy');
    chart!.replaceChildren(hd);
    const misses = [
      kind !== 'short' && '75 for each Classic list missed',
      kind !== 'classic' && 'a short list’s length plus 25 for each one missed',
    ].filter(Boolean).join(', ');
    legend.replaceChildren(el('span', '', 'Click an album to see every list it made'));
    const how = el('span', '', `Score: average position across these ${chosen.length} lists, ${misses}. Lower is better.`);
    how.style.fontStyle = 'italic';
    legend.append(how);
    status!.textContent = `${plural(chosen.length, 'list')}, ${plural(ranked.length, 'album')}`;
    show(want);
    saveUrl();
  }

  const want = Number(params.get('show')) || step;
  if (form) {
    form.hidden = false;
    form.reset(); // browsers restore old radio choices on reload; the URL decides instead
    set('region', params.get('region'));
    set('lists', params.get('lists'));
    form.addEventListener('change', () => { void apply(step); });
    form.addEventListener('submit', (e) => e.preventDefault());
  }

  // Search links here as #album-<slug>, by its rank on the standard chart: go back to that
  // chart, page far enough down to reach the row, then open it.
  const jump = () => {
    if (!/^#album-/.test(location.hash)) return false;
    if (form && !asBuilt()) { form.reset(); void apply(step); }
    return !!openAlbumFromHash((row) => {
      const i = built.rows.indexOf(row);
      if (i >= shown) show(Math.ceil((i + 1) / step) * step);
    });
  };
  show(want);
  if (!jump() && form && !asBuilt()) void apply(want);
  addEventListener('hashchange', jump);
}
