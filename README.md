# Scholia

**Notes, Essays & Poetry** — *Writing by Haseeb Sheikh.*

Live site: **[scholia.unsent-letters.workers.dev](https://scholia.unsent-letters.workers.dev/)**

Scholia is a fast, static editorial publishing platform modeled on classic print periodicals and *The Public Domain Review*, built on a **$0 / zero-credit-card** architecture with browser-based content authoring, offline static full-text search, collapsible footnotes, and double-opt-in reader email reminders.

---

## Key Features

- **Editorial Typography & Layout:** Centered `658px` reading column flanked by generous desktop margins (`282px` side tracks), collapsing cleanly for mobile viewports (`<= 1024px` and `<= 720px`). Paired **Alegreya** serif prose and **Open Sans** metadata with ochre dotted accents and preserved verse line breaks for poetry.
- **Collapsible Endnotes:** Standard Markdown footnotes (`[^1]`) compile via a custom `rehype` plugin into an expandable `<details class="essay-footnotes">` section with smooth scroll and return arrows (`↩`).
- **Breakout Illustrations:** Modular `<Figure />` component supporting normal, wide (`820px`), and full (`992px`) archival plates with captions, source attributions, and `#img-N` margin anchors.
- **Discovery & Archive Structure:** Organized collections for **Essays** (`/essays`) and **Notes** (`/notes`), automatic **Subjects** and **Tags** archives with post counts, an **A–Z Index** (`/archive-index`), 4-column related reading grids, and an **RSS 2.0** feed (`/rss.xml`).
- **Instant Client-Side Search:** Built-in full-text search modal powered by **Pagefind**, indexed statically at build time (`dist/pagefind/`) with keyboard shortcuts (`/` or `Ctrl/Cmd + K`).
- **No-Code Browser Authoring:** Configured for **Pages CMS** (`.pages.yml`) with a hardened **Sveltia CMS** fallback at `/admin/`.
- **Double-Opt-In Reading Reminders & Alerts:** Readers can schedule a one-time email reminder with a personal reading note or subscribe to new posts via a **Google Apps Script + Google Sheets + Gmail** backend.

---

## Architecture & Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Static Site Generator** | [Astro](https://astro.build/) + MDX + `remark-gfm` + `@astrojs/rss` | Compiles Markdown/MDX collections into static HTML & RSS |
| **Search Engine** | [Pagefind](https://pagefind.app/) | Static WebAssembly search index generated at build time |
| **Hosting & CDN** | Cloudflare Workers Static Assets | Global edge delivery, automatic Git builds, and custom HTTP headers |
| **Content Authoring** | [Pages CMS](https://pagescms.org/) + Sveltia CMS (`/admin/`) | Browser-based Markdown & media management committed to GitHub |
| **Reminders & Alerts** | Google Apps Script + Google Sheets + Gmail (`MailApp`) | Serverless double-opt-in confirmation, hourly scheduler, and broadcasts |

---

## Security Controls

- **HTTP Security Headers (`public/_headers`):** Enforces `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and `Cross-Origin-Resource-Policy`, with isolated `no-referrer` and `noindex` policies on `/admin/*`.
- **Subresource Integrity (SRI):** `/admin/` pins `@sveltia/cms@5.17.1` with a verified `sha384` integrity hash.
- **Schema URL Validation:** Zod content schemas (`src/content.config.ts`) and `<Figure />` restrict URLs to `http(s)://` or safe relative paths.
- **Hardened Apps Script Backend (`backend/google-apps-script/Code.gs`):**
  - `LockService` concurrency locking on POST, GET, and scheduled runs.
  - Strict origin allowlist (`ALLOWED_SITE_ORIGINS`) blocking third-party phishing link injection.
  - Spreadsheet formula-injection sanitization (`=`, `+`, `-`, `@`, tab, CR).
  - Canonicalized Gmail rate-limiting with SHA-256 hashed keys (`ScriptProperties`), 24h resend cooldowns, and global hourly/daily quota caps.
  - Enumeration-resistant responses, UUID v4 token validation, 7-day unverified token expiry, and a scanner-safe two-step confirmation gate (`?confirm=1`) preventing email security crawlers from auto-mutating state.

---

## Project Structure

```text
├── .pages.yml                              # Pages CMS schema for Essays, Notes & Media
├── astro.config.mjs                        # Astro, MDX, remark-gfm & collapsible footnotes config
├── public/
│   ├── _headers                            # Cloudflare HTTP security & CSP headers
│   ├── admin/                              # SRI-pinned Sveltia CMS fallback (/admin/)
│   └── favicon.svg
├── src/
│   ├── assets/images/                      # Optimized images & illustrations
│   ├── components/                         # Header, Footer, Figure, ReminderWidget, SearchOverlay, RelatedGrid
│   ├── content/
│   │   ├── essays/                         # Long-form essays
│   │   └── notes/                          # Notes, poems & marginalia
│   ├── layouts/                            # BaseLayout & EssayLayout
│   ├── lib/entries.ts                      # Collection queries, taxonomy counters & relatedness scoring
│   ├── pages/                              # Index, Essays, Notes, Subjects, Tags, A–Z Index, About, RSS
│   ├── plugins/                            # rehype-collapsible-footnotes.mjs
│   ├── site.config.ts                      # Site metadata & navigation links
│   └── styles/editorial.css                # Editorial design system & responsive styles
└── backend/
    └── google-apps-script/Code.gs          # Hardened Google Apps Script Web App backend
```

---

## Local Development

```bash
npm install
cp .env.example .env
npm run dev
```

- **Production build + Pagefind indexing:**
  ```bash
  npm run build
  ```
- **Preview production build locally (including Pagefind search):**
  ```bash
  npm run preview
  ```

For full day-to-day publishing, email moderation, and deployment instructions, see [`MANAGEMENT.md`](MANAGEMENT.md).
