import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getAllArchiveEntries } from '../lib/entries';
import { SITE } from '../site.config';

export async function GET(context: APIContext) {
  const entries = await getAllArchiveEntries();

  return rss({
    title: SITE.title,
    description: SITE.description,
    site: context.site || SITE.url,
    items: entries.map((item) => ({
      title: item.entry.data.title,
      pubDate: item.entry.data.publishedAt,
      description: item.entry.data.deck,
      link: item.url,
      categories: [...item.entry.data.subjects, ...item.entry.data.tags],
    })),
    customData: `<language>${SITE.language}</language>`,
  });
}
