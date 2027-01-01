import { defineCollection } from 'astro:content';
import { z, type ZodType } from 'astro/zod';
import type { ImageMetadata } from 'astro';
import { glob } from 'astro/loaders';

const httpUrlSchema = z
  .string()
  .refine((val) => /^https?:\/\//i.test(val.trim()), {
    message: 'URL must start with http:// or https://',
  });

const safeCoverPathSchema = z
  .string()
  .refine(
    (val) => /^(?:\.\.?\/|\/|https:\/\/)/i.test(val.trim()),
    { message: 'Cover path must be relative or https://' },
  );

const publicCoverPathSchema = z
  .string()
  .refine((val) => /^\/images\/.+/i.test(val.trim()), {
    message: 'Public cover image path must start with /images/',
  });

const entrySchema = <TImage extends ZodType>({ image }: { image: () => TImage }) =>
  z.object({
    title: z.string(),
    subtitle: z.string().optional(),
    author: z.string().default('Haseeb Sheikh'),
    authorBio: z.string().optional(),
    publishedAt: z.coerce.date(),
    deck: z.string(),
    coverImage: (z.union([publicCoverPathSchema, image(), safeCoverPathSchema]) as ZodType<string | ImageMetadata>).optional(),
    coverAlt: z.string().optional(),
    subjects: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    indexLetter: z
      .string()
      .max(1)
      .transform((v) => v.toUpperCase())
      .optional(),
    indexTerm: z.string().optional(),
    sources: z
      .array(
        z.object({
          title: z.string(),
          year: z.string().optional(),
          url: httpUrlSchema.optional(),
          kind: z.string().optional(),
        }),
      )
      .default([]),
    furtherReading: z
      .array(
        z.object({
          title: z.string(),
          author: z.string().optional(),
          url: httpUrlSchema.optional(),
        }),
      )
      .default([]),
    draft: z.boolean().default(false),
    featured: z.boolean().default(false),
  });

const essays = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/essays' }),
  schema: entrySchema,
});

const notes = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/notes' }),
  schema: entrySchema,
});

const letters = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/letters' }),
  schema: ({ image }) => entrySchema({ image }).extend({ deck: z.string().default('') }),
});

export const collections = { essays, notes, letters };
