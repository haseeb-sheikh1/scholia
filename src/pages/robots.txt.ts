import type { APIContext } from 'astro';
import { SITE } from '../site.config';

export function GET({ site }: APIContext): Response {
  const origin = site || new URL(SITE.url);
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin/',
    'Disallow: /confirm/',
    '',
    `Sitemap: ${new URL('/sitemap.xml', origin).href}`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
