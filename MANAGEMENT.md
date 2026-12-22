# Scholia — Owner's Handbook & Site Management Guide

Welcome to your complete guide for writing, publishing, customizing, and maintaining **Scholia**—built on a **$0 / zero-credit-card** stack.

---

## 1. Your 4 Bookmarks (Control Center)

| Purpose | Link | Account to Use |
| :--- | :--- | :--- |
| **Write, Edit & Delete Posts** (Main CMS) | [app.pagescms.org](https://app.pagescms.org/) | GitHub (`haseeb-sheikh1`) |
| **Fallback Self-Hosted Editor** | `https://<your-live-domain>/admin/` | GitHub Fine-Grained PAT |
| **View Readers, Reminders & Subscribers** | [sheets.google.com](https://sheets.google.com/) → **Scholia Reminders** | Gmail (`paperphilo4@gmail.com`) |
| **Hosting, Builds & Live Domain** | [dash.cloudflare.com](https://dash.cloudflare.com/) → **Workers & Pages → scholia** | Cloudflare account |
| **Code & File Backup** | [github.com/haseeb-sheikh1/scholia](https://github.com/haseeb-sheikh1/scholia) | GitHub (`haseeb-sheikh1`) |

---

## 2. How to Publish Your First Essay or Note (Step by Step)

You never need to touch code to publish. Everything happens in your browser via **Pages CMS**:

### Step 1: Open Pages CMS
1. Go to **[app.pagescms.org](https://app.pagescms.org/)** and click **Sign in with GitHub**.
2. Click your repository: **`haseeb-sheikh1/scholia`**.
3. On the left sidebar you will see:
   - **Essays** (`src/content/essays`) — long-form pieces
   - **Study Notes** (`src/content/notes`) — shorter notes, poems, marginalia, or quick reflections
   - **Media** (`src/assets/images`) — uploaded illustrations and images

### Step 2: Create Your Post
1. Click **Essays** (or **Study Notes**) → **Add an entry**.
2. Fill in the fields:
   - **Title** *(Required)*: Main headline.
   - **Subtitle** *(Optional)*: Italic subheading shown right under the title.
   - **Author**: Your name (e.g., `Haseeb Sheikh`).
   - **Author Bio** *(Optional)*: One-line bio shown at the bottom of the essay.
   - **Published Date** *(Required)*: Publication date (`YYYY-MM-DD`).
   - **Standfirst / Deck** *(Required)*: 1–2 sentence summary shown below the byline and on homepage cards.
   - **Cover Illustration & Cover Alt Text** *(Optional)*: Upload or choose an image for homepage/related cards.
   - **Subjects**: Broad categories (e.g., `Poetry`, `Philosophy`, `History`, `Personal Notes`).
   - **Tags**: Specific keywords (e.g., `Memory`, `Letters`, `Urdu Poetry`, `Solitude`).
   - **Index Letter (A-Z)** *(Optional)*: Single capital letter (`A`–`Z`). If left blank, the site automatically uses the first letter of `Index Term` or `Title`.
   - **Index Term** *(Optional)*: How this piece appears in the A–Z directory (`/archive-index`).
   - **Public Domain Works & Primary Sources / Further Reading** *(Optional)*: Reference lists shown below the essay.
   - **Feature on Homepage**: Toggle **ON** to feature this piece at the top of the home page.
   - **Draft (Hide from Build)**: Toggle **ON** to save work-in-progress to GitHub without publishing it live yet; turn **OFF** when ready to publish.

### Step 3: Write the Body (Formatting, Poems, Blockquotes, Images & Footnotes)
- **Headings:** Start a line with `## Section Title` (gets a subtle gold dotted underline) or `### Subsection`.
- **Quotes & Poems:** Start lines with `> ` for italic gold-bordered blockquotes. For poetry line breaks inside a stanza, add **two spaces** at the end of a line before pressing Enter (or wrap a stanza in standard Markdown lines).
- **Images:** Drag and drop any `.jpg`, `.png`, `.webp`, or `.svg` image directly into the editor (keep images under ~1–2 MB and use WebP/JPG so your GitHub repo stays fast and lightweight).
- **Collapsible Footnotes:**
  - In your paragraph, type `[^1]` where you want the superscript number.
  - At the very bottom of the body, add:
    ```markdown
    [^1]: Your footnote explanation or source citation here.
    ```
  - When published, readers see a collapsed **Notes** drawer that opens automatically when they click `1`.

### Step 4: Save & Go Live
1. Click **Save** in Pages CMS.
2. Pages CMS commits the `.md` file to GitHub.
3. Cloudflare detects the new commit, runs `npm run build` (including the **Pagefind** search index and **RSS** feed), and updates your live site in **~60 seconds**.

### Removing the 2 Sample Posts
When you are ready to remove the placeholder examples:
- In Pages CMS, open **Essays** → `The Combinatory Wheel and the Universal Calculus` → click the **`...` menu → Delete**.
- Open **Study Notes** → `John Locke and the Method of Commonplacing` → click **`...` → Delete**.
*(Keep at least 1 published Essay or Note live so the homepage always has content to display.)*

---

## 3. Managing Email Reminders & New-Essay Alerts

Your email backend lives in your **`Scholia Reminders`** Google Sheet (`paperphilo4@gmail.com`).

### Viewing & Moderating Reminders (`Reminders` Tab)
Each row tracks one reader's reminder:
- `PENDING_VERIFY`: Reader submitted the form, waiting for them to click the confirmation link in their email.
- `SCHEDULED`: Verified! Will be emailed automatically on `remind_at`.
- `SENT`: Reminder delivered (with `sent_at` timestamp).
- `CANCELLED`: Reader clicked Cancel.
- To manually cancel a reminder, change its `status` cell to `CANCELLED`.

### Viewing Subscribers (`Subscribers` Tab)
- Only rows with `status = VERIFIED` are active subscribers.
- Readers who click unsubscribe change to `UNSUBSCRIBED`.

### Sending a "New Essay" Email to Subscribers
Whenever you publish a new essay and want to notify your verified subscribers:
1. Open your **`Scholia Reminders`** Google Sheet → **Extensions → Apps Script** *(use a single-account or Incognito Chrome window signed into `paperphilo4@gmail.com` if you have multiple Google accounts)*.
2. Scroll to the bottom of `Code.gs` and temporarily add a small runner function (or edit a reusable one):
   ```javascript
   function sendLatestIssue() {
     sendNewEssayBroadcast(
       'Your Essay Title Here',
       'https://your-live-domain/essays/your-essay-slug/',
       'A brief one-sentence summary of the essay.'
     );
   }
   ```
3. Save (`Ctrl + S`), pick **`sendLatestIssue`** in the toolbar dropdown, and click **Run**.
4. **Daily Limit Reminder:** Free Gmail allows **100 recipients/day**. The script automatically pauses if the remaining daily quota drops to `5` or below.

### Important Rule If You Edit `Code.gs`
If you ever change anything inside Google Apps Script, you must publish a new version for the live web endpoint (`/exec`) to update:
- **Deploy → Manage deployments → Edit (pencil icon) → Version: `New version` → Deploy**.

---

## 4. Customizing the Design, Name & Navigation

All design and configuration files live in `c:\projects\Newsletter` (and GitHub):

| File | What You Can Change Inside |
| :--- | :--- |
| [src/site.config.ts](src/site.config.ts) | Site `title`, `tagline`, `description`, live `url`, default `author`, `licenseNotice`, `supportLabel` button text, and `navLinks` menu items. |
| [src/styles/editorial.css](src/styles/editorial.css) | Colors (`--color-bg`, `--color-ink`, `--color-navy`, `--color-ochre`), fonts (`--font-serif`, `--font-sans`), and reading column width (`--measure: 658px`). |
| [src/components/Header.astro](src/components/Header.astro) | Top bar layout, Search button, RSS link, and navigation bar. |
| [src/components/Footer.astro](src/components/Footer.astro) | Footer description, collection links, and subscription box. |
| [src/layouts/EssayLayout.astro](src/layouts/EssayLayout.astro) | Article page structure, metadata blocks, and footnote auto-open behavior. |
| [public/favicon.svg](public/favicon.svg) | Browser tab icon (`S` crest). |

### Pushing Code / UI Changes Manually from Windows
If you edit code files locally on your computer:
```powershell
cd c:\projects\Newsletter
npm run build        # Optional: test locally for errors before pushing
git add .
git commit -m "Describe your change"
git push
```
Wait ~60 seconds for Cloudflare to rebuild automatically.

---

## 5. Free-Tier Safety Checklist (Staying $0 Forever)

- **Cloudflare:** Never add a credit card, never enable **R2** or paid add-ons, and stay on your `*.workers.dev` or `*.pages.dev` URL (unless you intentionally choose to buy a `.com`/`.org` domain from a registrar).
- **GitHub:** Keep images compressed (WebP/JPG/SVG) so your total repository stays comfortably below **1 GB** (max 100 MB per file).
- **Google Apps Script:** Stay within **100 email recipients/day** (already enforced automatically by `Code.gs`).

---

## 6. Quick Troubleshooting

- **"No URLs enabled" / site unreachable:** Cloudflare → **Workers & Pages → `scholia` → Domains** → toggle **Production** `workers.dev` ON.
- **Email form says "Reminder backend not yet configured":** Cloudflare → **Settings → Variables and secrets (Build)** → ensure `PUBLIC_REMINDER_ENDPOINT` is set to your exact Google Apps Script `/exec` URL, then trigger a **Retry build** under **Deployments**.
- **Google Apps Script shows "Sorry, unable to open the file at present":** You have multiple Gmail accounts signed into one Chrome profile (`authuser=5`). Open an **Incognito** window (`Ctrl + Shift + N`) signed into **only** `paperphilo4@gmail.com`.
- **Search shows "Index is generated at build time" during local `npm run dev`:** Pagefind only indexes built HTML—run `npm run build` then `npm run preview` to test search locally.
