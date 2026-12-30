import { getCollection, type CollectionEntry } from 'astro:content';
import type { ImageMetadata } from 'astro';

export type EssayEntry = CollectionEntry<'essays'>;
export type NoteEntry = CollectionEntry<'notes'>;
export type LetterEntry = CollectionEntry<'letters'>;
export type ArchiveEntry =
  | { kind: 'essays'; label: 'Essay'; entry: EssayEntry; url: string }
  | { kind: 'notes'; label: 'Poem'; entry: NoteEntry; url: string }
  | { kind: 'letters'; label: 'Letter'; entry: LetterEntry; url: string };

export function formatTermLabel(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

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

export async function getPublishedLetters(): Promise<LetterEntry[]> {
  const items = await getCollection('letters', ({ data }) => !data.draft);
  return items.sort(
    (a, b) => b.data.publishedAt.getTime() - a.data.publishedAt.getTime(),
  );
}

export async function getAllArchiveEntries(): Promise<ArchiveEntry[]> {
  const [essays, notes, letters] = await Promise.all([
    getPublishedEssays(),
    getPublishedNotes(),
    getPublishedLetters(),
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
      label: 'Poem' as const,
      entry,
      url: `/notes/${entry.id}`,
    })),
    ...letters.map((entry) => ({
      kind: 'letters' as const,
      label: 'Letter' as const,
      entry,
      url: `/letters/${entry.id}`,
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

export interface SubjectCard {
  name: string;
  slug: string;
  count: number;
  image: string | ImageMetadata;
  imageAlt: string;
  subtitle: string;
}

const SUBJECT_CURATION: Record<
  string,
  { image: string; imageAlt: string; subtitle: string; order: number }
> = {
  poetry: {
    image: '/images/Bust_of_Homer_from_the_Naples_Museum_(3611954630).jpg',
    imageAlt: 'Marble bust of Homer, Naples National Archaeological Museum',
    subtitle: '“Poetry is the shadow cast by our streetlamps on the sky.”',
    order: 1,
  },
  philosophy: {
    image: "/images/A_Scholar_in_His_Study_('Faust')_MET_DP814791.jpg",
    imageAlt: "Rembrandt, A Scholar in His Study ('Faust')",
    subtitle: '“Philosophy begins in wonder, and stays where questions outlast ease.”',
    order: 2,
  },
  books: {
    image:
      '/images/Friedrich_Nietzsche_-_Die_Geburt_der_Tragödie_aus_dem_Geiste_der_Musk._Leipzig,_E._W._Fritzsch,_1872_-_title_page.jpg',
    imageAlt: "Title page of Nietzsche's The Birth of Tragedy (1872)",
    subtitle: '“A room without books is like a body without a soul.”',
    order: 3,
  },
  love: {
    image: '/images/1920px-Odilon_Redon_-_Closed_Eyes_-_Google_Art_Project.jpg',
    imageAlt: 'Odilon Redon, Closed Eyes (1890)',
    subtitle: '“Love is not consolation. It is light.”',
    order: 4,
  },
  notes: {
    image:
      "/images/Writing_and_drawing_made_easy,_amusing_and_instructive_-_containing_the_whole_alphabet_in_all_the_characters_now_us'd,_both_in_printing_and_penmanship_-_each_illustrated_by_emblematic_devices_and_(14750686952).jpg",
    imageAlt: '18th-century penmanship and calligraphy plate',
    subtitle: '“Brief observations caught on the wing before the hour moves on.”',
    order: 5,
  },
  review: {
    image: '/images/Dionysus_from_Apollo_Temple,_330_BC,_AM_Delphi,_201373.jpg',
    imageAlt: 'Marble head of Dionysus from the Temple of Apollo at Delphi',
    subtitle: '“An honest reckoning with the pages and thinkers left open.”',
    order: 6,
  },
  thoughts: {
    image:
      '/images/Friedrich,_Caspar_David_-_Wanderer_über_dem_Nebelmeer.jpg',
    imageAlt: 'Caspar David Friedrich, Wanderer above the Sea of Fog',
    subtitle: '“Fragments gathered mid-walk, before they settle into certainty.”',
    order: 7,
  },
};

function formatSubjectTitle(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function buildSubjectCards(entries: ArchiveEntry[]): SubjectCard[] {
  const counts = Array.from(buildTaxonomyCounts(entries, 'subjects').values());

  return counts
    .sort((a, b) => {
      const orderA = SUBJECT_CURATION[a.slug]?.order ?? 999;
      const orderB = SUBJECT_CURATION[b.slug]?.order ?? 999;
      if (orderA !== orderB) return orderA - orderB;
      return b.count - a.count || a.name.localeCompare(b.name);
    })
    .map((term) => {
      const curated = SUBJECT_CURATION[term.slug];
      const fallbackEntry = entries.find(
        (item) =>
          item.entry.data.coverImage &&
          item.entry.data.subjects.some((s) => slugifyTerm(s) === term.slug),
      );
      const image =
        curated?.image ||
        fallbackEntry?.entry.data.coverImage ||
        '/images/Bust_of_Homer_from_the_Naples_Museum_(3611954630).jpg';
      const imageAlt =
        curated?.imageAlt ||
        fallbackEntry?.entry.data.coverAlt ||
        formatSubjectTitle(term.name);
      const subtitle =
        curated?.subtitle ||
        `Essays, poems, and reflections filed under ${term.name.trim().toLowerCase()}.`;

      return {
        name: formatSubjectTitle(term.name),
        slug: term.slug,
        count: term.count,
        image,
        imageAlt,
        subtitle,
      };
    });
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
        counts.set(slug, { name: formatTermLabel(raw), slug, count: 1 });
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

export interface ArchivePlate {
  src: string | ImageMetadata;
  alt: string;
  caption: string;
  entryTitle: string;
  entryUrl: string;
  entryLabel: 'Essay' | 'Poem' | 'Letter';
}

const INLINE_IMAGE_RE =
  /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"([^"]*)")?\s*\)/g;

function cleanPlateCaption(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export async function getAllArchivePlates(): Promise<ArchivePlate[]> {
  const entries = await getAllArchiveEntries();
  const seen = new Set<string>();
  const plates: ArchivePlate[] = [];

  for (const item of entries) {
    const { title, coverImage, coverAlt } = item.entry.data;
    if (coverImage) {
      const key =
        typeof coverImage === 'string' ? coverImage.trim() : coverImage.src;
      if (key && !seen.has(key)) {
        seen.add(key);
        plates.push({
          src: coverImage,
          alt: coverAlt || title,
          caption: coverAlt || '',
          entryTitle: title,
          entryUrl: item.url,
          entryLabel: item.label,
        });
      }
    }

    const body = item.entry.body || '';
    for (const match of body.matchAll(INLINE_IMAGE_RE)) {
      const alt = cleanPlateCaption(match[1] || '');
      const url = (match[2] || match[3] || '').trim();
      const caption = cleanPlateCaption(match[4] || '');
      if (!url || seen.has(url)) continue;
      seen.add(url);
      plates.push({
        src: url,
        alt: alt || caption || title,
        caption: caption || alt,
        entryTitle: title,
        entryUrl: item.url,
        entryLabel: item.label,
      });
    }
  }

  return plates;
}
