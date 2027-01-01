# Scholia — Site Management & Publishing Guide

Operational reference for writing, publishing, customizing, and maintaining **Scholia**.

---

## 1. Control Center

| Purpose | Location | Account |
| :--- | :--- | :--- |
| **Write, Edit & Delete Posts** (Main CMS) | [app.pagescms.org](https://app.pagescms.org/) | GitHub (`haseeb-sheikh1`) |
| **Fallback Editor** | [scholia.unsent-letters.workers.dev/admin/](https://scholia.unsent-letters.workers.dev/admin/) | GitHub Fine-Grained PAT |
| **Reminders & Subscribers Sheet** | [sheets.google.com](https://sheets.google.com/) → **Scholia Reminders** | Dedicated site Gmail |
| **Hosting, Builds & Live Domain** | [dash.cloudflare.com](https://dash.cloudflare.com/) → **Workers & Pages → scholia** | Cloudflare account |
| **Source Repository** | [github.com/haseeb-sheikh1/scholia](https://github.com/haseeb-sheikh1/scholia) | GitHub (`haseeb-sheikh1`) |

---

## 2. How to Publish Your First Essay or Note (Step by Step)

You never need to touch code to publish. Everything happens in your browser via **Pages CMS**:

### Step 1: Open Pages CMS
1. Go to **[app.pagescms.org](https://app.pagescms.org/)** and click **Sign in with GitHub**.
2. Click your repository: **`haseeb-sheikh1/scholia`**.
3. On the left sidebar you will see:
   - **Essays** (`src/content/essays`) — long-form pieces
   - **Study Notes** (`src/content/notes`) — shorter notes, poems, marginalia, or quick reflections
   - **Media** (`public/images`) — uploaded illustrations and images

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
- **Images:** Use the editor's image button to upload or choose an image. To add a visible caption, switch to **Source** and use Markdown image-title syntax:
  `![optional alt text](/images/photo.jpg "Caption text")`.
  The text in quotes is the visible caption; the optional text in brackets is alt text and is not shown as a caption.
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

### Removing a Post
Open the entry in Pages CMS and click the **`...` menu → Delete**. Keep at least one published Essay or Note live so the homepage always has content to display.

---

## 3. Managing Email Reminders & New-Post Alerts

Your email backend lives in your **`Scholia Reminders`** Google Sheet (under your dedicated site Google account).

### Viewing & Moderating Reminders (`Reminders` Tab)
Each row tracks one reader's reminder:
- `PENDING_VERIFY`: Reader submitted the form, waiting for confirmation.
- `SCHEDULED`: Confirmed; scheduled to send on `remind_at`.
- `SENT`: Reminder delivered (with `sent_at` timestamp).
- `CANCELLED` / `EXPIRED`: Cancelled or timed out after 7 days.
- To manually cancel a reminder, change its `status` cell to `CANCELLED`.

### Viewing Subscribers (`Subscribers` Tab)
- Only rows with `status = VERIFIED` receive broadcasts.
- Readers who unsubscribe change to `UNSUBSCRIBED`.

### Sending a "New Post" Broadcast to Subscribers
Whenever you publish a new piece and want to notify verified subscribers:
1. Open your **`Scholia Reminders`** Google Sheet → **Extensions → Apps Script** *(in an isolated Chrome profile signed into only your dedicated site Gmail)*.
2. Add or update a helper at the bottom of `Code.gs`:
   ```javascript
   function sendLatestIssue() {
     sendNewEssayBroadcast(
       'Your Title Here',
       'https://scholia.unsent-letters.workers.dev/essays/your-slug/',
       'A brief one-sentence summary.'
     );
   }
   ```
3. Save (`Ctrl + S`), select **`sendLatestIssue`** in the toolbar dropdown, and click **Run**.
4. **Daily Limit:** Free Gmail allows **100 recipients/day**; the script pauses automatically if remaining daily quota drops to `5`.

### Publishing Email or Apps Script Changes
The checked-in `backend/google-apps-script/Code.gs` does not sync automatically with the live Google Apps Script project. Copy the updated file into the Apps Script editor opened from your `Scholia Reminders` sheet, save it, then publish a new version:
- **Deploy → Manage deployments → Edit (pencil icon) → Version: `New version` → Deploy**.

Website status-message changes also need to be pushed to GitHub so Cloudflare can rebuild the site.

### Literary Submissions

The public submission form uses the same free Google Apps Script web app as reminders and email updates. In Cloudflare, set the build variable `PUBLIC_REMINDER_ENDPOINT` to the deployed Apps Script `/exec` URL. `PUBLIC_SUBMISSION_ENDPOINT` is optional; when set it overrides the shared endpoint. The form cannot receive public submissions until an Apps Script web app is deployed and the Cloudflare build includes its URL.

When changing `backend/google-apps-script/Code.gs`, paste it into the Apps Script project attached to the Scholia sheet, then use **Deploy → Manage deployments → Edit → New version → Deploy**. Confirm the web app executes as the site account and is accessible to anyone. The script creates the `Literary Submissions` tab with headers on its first valid submission. It stores submissions as pending; publication is always a separate editorial decision. Submission limits are two per email address and 30 total per day.

The submission privacy notice is at `/privacy`. Non-published submissions should be removed within 12 months. A removal request can be sent through the form using the same email address, choosing “Other,” setting the title to “Removal request,” and identifying the work in the writing field.

The hourly `processDueReminders` trigger also removes non-published submission rows after 12 months. Keep that trigger enabled. Review access to the sheet and remove access for anyone who no longer moderates submissions.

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
npm run check        # Astro and TypeScript diagnostics
npm run build        # Production output and Pagefind index
npm audit --omit=dev # Production dependency advisories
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
- **Google Apps Script shows "Sorry, unable to open the file at present":** Multiple Google accounts are signed into one Chrome profile (`authuser=N`). Use a dedicated Chrome profile or Incognito window (`Ctrl + Shift + N`) signed into only your site Gmail account.
- **Search shows "Index is generated at build time" during local `npm run dev`:** Pagefind only indexes built HTML—run `npm run build` then `npm run preview` to test search locally.
