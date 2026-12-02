// Share card per chart year: /projects/aoty/og/<year>-<lists>.png (see lib/aoty-card.ts).
import type { APIRoute } from 'astro';
import { years, hasChart, loadYear } from '../../../../lib/aoty';
import { cardFile, renderAotyCard } from '../../../../lib/aoty-card';

export function getStaticPaths() {
  return years.filter((m) => hasChart(m.year)).map((m) => {
    const y = loadYear(m.year);
    return { params: { card: cardFile(y) }, props: { year: m.year } };
  });
}

export const GET: APIRoute = async ({ props }) => {
  const png = await renderAotyCard(loadYear((props as { year: number }).year));
  return new Response(png, { headers: { 'Content-Type': 'image/png' } });
};
