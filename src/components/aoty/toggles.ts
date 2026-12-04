// Open/close buttons for list breakdowns and publication top 10s (aria-controls).
export function wireToggles(root: ParentNode = document) {
  root.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('button.open-btn[aria-controls]');
    if (!btn) return;
    const panel = document.getElementById(btn.getAttribute('aria-controls')!);
    if (!panel) return;
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });
}

// Open the album row named in the URL hash (#album-<slug>, from Search): unhide it,
// open its list breakdown, scroll to it and flash it. Returns the row, or null.
export function openAlbumFromHash(beforeOpen?: (row: HTMLElement) => void) {
  const m = location.hash.match(/^#(album-[\w-]+)$/);
  const row = m ? document.getElementById(m[1]) : null;
  if (!row || !row.matches('[data-pos]')) return null;
  beforeOpen?.(row);
  row.hidden = false;
  const btn = row.querySelector<HTMLButtonElement>('button.open-btn[aria-controls]');
  const panel = btn && document.getElementById(btn.getAttribute('aria-controls')!);
  if (btn && panel) { btn.setAttribute('aria-expanded', 'true'); panel.hidden = false; }
  row.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  btn?.focus({ preventScroll: true });
  row.classList.remove('found');
  void row.offsetWidth; // restart the flash
  row.classList.add('found');
  return row;
}
