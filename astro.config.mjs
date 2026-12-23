import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import remarkGfm from 'remark-gfm';
import rehypeCollapsibleFootnotes from './src/plugins/rehype-collapsible-footnotes.mjs';
import rehypeEditorialFigures from './src/plugins/rehype-editorial-figures.mjs';
import { SITE } from './src/site.config';

export default defineConfig({
  site: process.env.SITE_URL || SITE.url,
  output: 'static',
  integrations: [mdx()],
  markdown: {
    remarkPlugins: [remarkGfm],
    rehypePlugins: [rehypeCollapsibleFootnotes, rehypeEditorialFigures],
    shikiConfig: {
      theme: 'github-light',
    },
  },
});
