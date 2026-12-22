# Scholia — Zero-Cost Editorial Essay & Notes Platform

An independent editorial essay and study-notes publishing platform modeled on the typography, 658px reading measure, breakout illustrations, and collapsible endnotes of *The Public Domain Review*.

**Strict Zero-Card Stack:**
- **Static Site Generator:** [Astro](https://astro.build/) (TypeScript, Content Collections, Markdown + MDX, `remark-gfm` footnotes, `@astrojs/rss`)
- **Client-Side Search:** [Pagefind](https://pagefind.app/) (indexed statically at build time into `dist/pagefind/`)
- **Hosting & CDN:** Cloudflare Pages (`*.pages.dev`, free SSL, unlimited static bandwidth, no credit card; do **not** enable R2)
- **Browser Upload CMS:** [Pages CMS](https://pagescms.org/) (`.pages.yml`) + self-hosted [Sveltia CMS](https://github.com/sveltia/sveltia-cms) fallback at `/admin/`
- **Email Reminders & Subscriptions:** Google Apps Script + Google Sheets + Gmail (`MailApp`) using your free `@gmail.com` account (100 recipients/day free quota, zero custom domain needed)

---

## 1. Local Development

```bash
npm install
cp .env.example .env
npm run dev
```

- **Build production site + Pagefind search index:**
  ```bash
  npm run build
  ```
- **Preview built site locally (with working Pagefind search):**
  ```bash
  npm run preview
  ```

---

## 2. Setting Up User Email Reminders (Google Apps Script + Sheets)

The reminder and subscription backend lives in [`backend/google-apps-script/Code.gs`](backend/google-apps-script/Code.gs).

1. Open [Google Sheets](https://sheets.google.com/) and create a new spreadsheet (e.g., `Editorial Archive Reminders`).
2. Open **Extensions → Apps Script**.
3. Replace the default contents of `Code.gs` with the full contents of [`backend/google-apps-script/Code.gs`](backend/google-apps-script/Code.gs) and click **Save**.
4. In the toolbar function dropdown, select **`setupSheets`** and click **Run**. Grant permissions when prompted. This automatically creates the `Reminders` and `Subscribers` tabs with formatted header rows.
5. Click **Deploy → New deployment**:
   - **Select type:** Web app
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
6. Click **Deploy** and copy the resulting **Web app URL** (ending in `/exec`).
7. **Set up the hourly reminder trigger:**
   - In Apps Script, click the **Triggers** icon (clock) in the left sidebar → **+ Add Trigger**.
   - **Choose which function to run:** `processDueReminders`
   - **Select event source:** `Time-driven`
   - **Select type of time based trigger:** `Hour timer` → `Every hour`
   - Click **Save**.
8. Paste your `/exec` URL into `.env` (`PUBLIC_REMINDER_ENDPOINT=https://script.google.com/macros/s/.../exec`) for local testing, and into Cloudflare Pages Environment Variables for production.

> **Important:** Whenever you edit `Code.gs` in the future, you must deploy a **New version** (**Deploy → Manage deployments → Edit icon → Version: New version → Deploy**) for changes to take effect on the live `/exec` URL.

### Sending a New Essay Broadcast
When you publish a new essay and want to alert verified subscribers in the `Subscribers` tab:
1. Open your Apps Script project.
2. Add a temporary wrapper or run `sendNewEssayBroadcast("Essay Title", "https://your-site.pages.dev/essays/slug", "One-sentence summary")` from the editor.
3. Each `VERIFIED` subscriber receives a clean email with a 1-click unsubscribe link, automatically pausing if the daily 100-email Gmail quota reserve is reached.

---

## 3. Uploading Essays & Notes from Any Browser (No Coding)

### Option A: Pages CMS (Recommended)
1. Push this repository to GitHub (public or private).
2. Sign in at [app.pagescms.org](https://app.pagescms.org/) with your GitHub account (no credit card).
3. Select this repository — Pages CMS automatically reads [`.pages.yml`](.pages.yml).
4. Click **Essays** or **Study Notes** → **New entry**, write in Markdown (using `[^1]` for collapsible footnotes), drag-and-drop images into `src/assets/images/`, and click **Save**. Pages CMS commits directly to GitHub and triggers an automatic rebuild.

### Option B: Self-Hosted Sveltia CMS (`/admin/`)
1. Edit [`public/admin/config.yml`](public/admin/config.yml) and replace `YOUR_GITHUB_USERNAME/YOUR_REPO_NAME` with your repository slug.
2. Visit `https://your-site.pages.dev/admin/` and sign in with a GitHub Fine-Grained Personal Access Token (scoped to **Contents: Read and write** on this repository).

---

## 4. Deploying to Cloudflare Pages (Free, No Credit Card)

1. Push this repository to GitHub.
2. Log in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) (skip any R2 or billing prompts).
3. Go to **Workers & Pages → Create → Pages → Connect to Git**.
4. Select your repository and use these build settings:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
5. Under **Environment variables**, add:
   - `PUBLIC_REMINDER_ENDPOINT` = your Google Apps Script Web App `/exec` URL
   - (Optional) `SITE_URL` = `https://your-project.pages.dev`
6. Click **Save and Deploy**. Every new essay saved via Pages CMS will rebuild and deploy automatically in under a minute.
