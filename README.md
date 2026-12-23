# Scholia

**Notes, Essays & Poetry** — *Writing by Haseeb Sheikh.*

**Live:** [scholia.unsent-letters.workers.dev](https://scholia.unsent-letters.workers.dev/)

Scholia is a static editorial publishing platform built with **Astro**, **Pagefind**, **Cloudflare Workers Static Assets**, **Pages CMS**, and a hardened **Google Apps Script** reminder & subscription service. It pairs classic print typography with responsive mobile reading, collapsible endnotes, static full-text search, and double-opt-in reader notifications.

---

## Features

- **Editorial Typography & Responsive Grid:** Centered `658px` reading column with generous desktop margins (`282px` side tracks) and responsive single-column mobile layout (`<= 1024px` and `<= 720px`). Uses **Alegreya** serif for long-form prose and preserved verse line breaks alongside **Open Sans** for navigation and metadata.
- **Collapsible Endnotes:** Standard Markdown footnotes (`[^1]`) compile via a custom `rehype` plugin into an expandable `<details class="essay-footnotes">` drawer with smooth anchor scrolling and return (`↩`) links.
- **Breakout Plates & Figures:** Markdown images appear at the essay location as centered wide figures. Add a visible caption with the Markdown image title; alt text remains independent. Uploaded media is stored in `public/images/`; modular `<Figure />` components remain available for source links and custom widths.
- **Collections & Discovery:** Dedicated **Essays** (`/essays`) and **Notes & Poems** (`/notes`) collections, **Subjects** and **Tags** archives with post counts, an **A–Z Index** (`/archive-index`), 4-column related reading grids, and `/rss.xml`.
- **Static Full-Text Search:** Client-side search modal powered by **Pagefind**, indexed at build time into `dist/pagefind/` (`/` or `Ctrl/Cmd + K`).
- **Browser Authoring:** Configured for **Pages CMS** (`.pages.yml`) with an SRI-pinned **Sveltia CMS** editor at `/admin/`.
- **Reader Reminders & Email Updates:** Double-opt-in reading reminders (with custom dates and personal notes) and post-alert subscriptions backed by **Google Apps Script + Google Sheets**.

---

## Architecture

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Static Site Generator** | Astro + MDX + `remark-gfm` + `@astrojs/rss` | Compiles Markdown/MDX collections into static HTML and RSS |
| **Search Index** | Pagefind | Static WebAssembly full-text search generated at build time |
| **Edge Hosting** | Cloudflare Workers Static Assets | Global CDN, automated Git deployments, and HTTP security headers |
| **Content Management** | Pages CMS + Sveltia CMS (`/admin/`) | Browser-based Markdown and media publishing committed to GitHub |
| **Notifications Backend** | Google Apps Script + Google Sheets (`MailApp`) | Serverless double-opt-in confirmation, hourly scheduler, and broadcasts |

---

## Security Architecture

- **HTTP Security Headers (`public/_headers`):** Enforces `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and `Cross-Origin-Resource-Policy`, with isolated `no-referrer` and `noindex, nofollow` policies on `/admin/*`.
- **Subresource Integrity (SRI):** `/admin/` pins `@sveltia/cms@5.17.1` with a verified `sha384` integrity digest.
- **Schema Validation:** Zod content schemas (`src/content.config.ts`) and `<Figure />` restrict URLs to `http(s)://` or safe relative paths.
- **Hardened Apps Script Backend (`backend/google-apps-script/Code.gs`):**
  - `LockService` concurrency locking across POST, GET, and scheduled runs.
  - Strict origin allowlist (`ALLOWED_SITE_ORIGINS`) blocking third-party link injection.
  - Spreadsheet formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).
  - Canonicalized rate limiting with SHA-256 hashed email keys (`ScriptProperties`), 24h resend cooldowns, and hourly/daily caps.
  - Enumeration-resistant responses, UUID v4 token validation, 7-day pending token expiry, and a two-step confirmation gate (`?confirm=1`) preventing automated email scanners from mutating state.

---

## Project Structure

```text
├── .pages.yml                              # Pages CMS schema for Essays, Notes & Media
├── astro.config.mjs                        # Astro, MDX, remark-gfm & collapsible footnotes config
├── public/
│   ├── _headers                            # Cloudflare HTTP security & CSP headers
│   ├── admin/                              # SRI-pinned Sveltia CMS editor (/admin/)
│   └── favicon.svg
├── src/
│   ├── assets/images/                      # Optimized images & illustrations
│   ├── components/                         # Header, Footer, Figure, ReminderWidget, SearchOverlay, RelatedGrid
│   ├── content/
│   │   ├── essays/                         # Long-form essays
│   │   └── notes/                          # Notes, poems & reflections
│   ├── layouts/                            # BaseLayout & EssayLayout
│   ├── lib/entries.ts                      # Collection queries, taxonomy counters & relatedness scoring
│   ├── pages/                              # Index, Essays, Notes, Subjects, Tags, A–Z Index, About, 404, RSS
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

- **Production build + Pagefind index:**
  ```bash
  npm run build
  ```
- **Preview production build locally:**
  ```bash
  npm run preview
  ```

Operational and publishing instructions are documented in [`MANAGEMENT.md`](MANAGEMENT.md).
