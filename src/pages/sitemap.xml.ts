import type { APIContext } from 'astro';
import { buildTaxonomyCounts, getAllArchiveEntries } from '../lib/entries';
import { SITE } from '../site.config';

const staticPaths = [
  '/', '/essays/', '/notes/', '/letters/', '/subjects/', '/tags/',
  '/archive-index/', '/about/', '/plates/', '/submit/', '/privacy/',
];

function xml(value: string): string {
  return value.replace(/[<>&'\"]/g, (character) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;',
  })[character]!);
}

export async function GET({ site }: APIContext): Promise<Response> {
  const origin = site || new URL(SITE.url);
  const entries = await getAllArchiveEntries();
  const subjects = buildTaxonomyCounts(entries, 'subjects');
  const tags = buildTaxonomyCounts(entries, 'tags');
  const urls = [
    ...staticPaths.map((path) => `<url><loc>${xml(new URL(path, origin).href)}</loc></url>`),
    ...[...subjects.values()].map(({ slug }) => `<url><loc>${xml(new URL(`/subjects/${slug}/`, origin).href)}</loc></url>`),
    ...[...tags.values()].map(({ slug }) => `<url><loc>${xml(new URL(`/tags/${slug}/`, origin).href)}</loc></url>`),
    ...entries.map(({ url, entry }) =>
      `<url><loc>${xml(new URL(url, origin).href)}</loc><lastmod>${entry.data.publishedAt.toISOString().slice(0, 10)}</lastmod></url>`,
    ),
  ];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
}
