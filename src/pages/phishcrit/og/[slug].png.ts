// Share card for each post: /phishcrit/og/<slug>.png (built with the site; see lib/og-card.ts).
import type { APIRoute } from 'astro';
import { phishcritPosts } from '../../../lib/content';
import { showInfo, tourTag } from '../../../lib/phishcrit';
import { postCard } from '../../../lib/og-card';

export async function getStaticPaths() {
  return (await phishcritPosts()).map((post) => ({ params: { slug: post.id }, props: { post } }));
}

export const GET: APIRoute = async ({ props }) => {
  const p = (props as any).post.data;
  const { artist, line } = showInfo(p);
  const png = await postCard({ title: p.title, showLine: line || undefined, artist, tour: p.tour ? tourTag(p.tour) : undefined });
  return new Response(png, { headers: { 'Content-Type': 'image/png' } });
};
