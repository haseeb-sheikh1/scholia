import { getCollection, type CollectionEntry } from 'astro:content';

export type EssayEntry = CollectionEntry<'essays'>;
export type NoteEntry = CollectionEntry<'notes'>;
export type ArchiveEntry =
  | { kind: 'essays'; label: 'Essay'; entry: EssayEntry; url: string }
  | { kind: 'notes'; label: 'Note'; entry: NoteEntry; url: string };

export function slugifyTerm(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function formatEditorialDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export function formatShortEditorialDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export async function getPublishedEssays(): Promise<EssayEntry[]> {
  const items = await getCollection('essays', ({ data }) => !data.draft);
  return items.sort(
    (a, b) => b.data.publishedAt.getTime() - a.data.publishedAt.getTime(),
  );
}

export async function getPublishedNotes(): Promise<NoteEntry[]> {
  const items = await getCollection('notes', ({ data }) => !data.draft);
  return items.sort(
    (a, b) => b.data.publishedAt.getTime() - a.data.publishedAt.getTime(),
  );
}

export async function getAllArchiveEntries(): Promise<ArchiveEntry[]> {
  const [essays, notes] = await Promise.all([
    getPublishedEssays(),
    getPublishedNotes(),
  ]);

  const combined: ArchiveEntry[] = [
    ...essays.map((entry) => ({
      kind: 'essays' as const,
      label: 'Essay' as const,
      entry,
      url: `/essays/${entry.id}`,
    })),
    ...notes.map((entry) => ({
      kind: 'notes' as const,
      label: 'Note' as const,
      entry,
      url: `/notes/${entry.id}`,
    })),
  ];

  return combined.sort(
    (a, b) =>
      b.entry.data.publishedAt.getTime() - a.entry.data.publishedAt.getTime(),
  );
}

export interface TermCount {
  name: string;
  slug: string;
  count: number;
}

export function buildTaxonomyCounts(
  entries: ArchiveEntry[],
  field: 'subjects' | 'tags',
): Map<string, TermCount> {
  const counts = new Map<string, TermCount>();
  for (const item of entries) {
    const terms = item.entry.data[field] || [];
    for (const raw of terms) {
      const slug = slugifyTerm(raw);
      if (!slug) continue;
      const existing = counts.get(slug);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(slug, { name: raw, slug, count: 1 });
      }
    }
  }
  return counts;
}

export function getRelatedEntries(
  currentUrl: string,
  subjects: string[],
  tags: string[],
  allEntries: ArchiveEntry[],
  limit = 4,
): ArchiveEntry[] {
  const subjectSet = new Set(subjects.map(slugifyTerm));
  const tagSet = new Set(tags.map(slugifyTerm));

  const scored = allEntries
    .filter((item) => item.url !== currentUrl)
    .map((item) => {
      let score = 0;
      for (const s of item.entry.data.subjects) {
        if (subjectSet.has(slugifyTerm(s))) score += 3;
      }
      for (const t of item.entry.data.tags) {
        if (tagSet.has(slugifyTerm(t))) score += 2;
      }
      return { item, score };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (
        b.item.entry.data.publishedAt.getTime() -
        a.item.entry.data.publishedAt.getTime()
      );
    });

  return scored.slice(0, limit).map((s) => s.item);
}
