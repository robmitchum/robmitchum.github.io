// Every list and album for one year, fetched by the chart's list toggles on first use.
import type { APIRoute } from 'astro';
import { years, hasChart, filtersFor, filterData } from '../../../../lib/aoty';

export function getStaticPaths() {
  return years.filter((y) => hasChart(y.year) && (filtersFor(y.year).region || filtersFor(y.year).kind))
    .map((y) => ({ params: { year: String(y.year) } }));
}
export const GET: APIRoute = ({ params }) =>
  new Response(JSON.stringify(filterData(Number(params.year))), { headers: { 'Content-Type': 'application/json' } });
