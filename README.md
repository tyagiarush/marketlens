# MarketLens — Markets, Explained Clearly.

A free, fast, editorial-first Indian stock market news and financial education website built with **Astro**, **HTML/CSS/vanilla JavaScript**, **Markdown + JSON**, **GitHub Actions**, and **Cloudflare Pages**.

Designed for a solo operator dedicating 1–2 hours daily with a **₹0 starting budget**.

---

## 1. Architecture & Free-Tier Stack

| Layer | Technology | Free Tier Notes |
| --- | --- | --- |
| Framework | [Astro](https://astro.build) (`output: 'static'`) | 100% free open-source static site generator |
| UI & Styling | Semantic HTML, CSS variables, Vanilla JS, `@fontsource/inter` | Zero client framework bloat; fast on 3G/4G mobile connections |
| Content Storage | Markdown (`src/content/`) & JSON (`src/data/`) | Stored directly in Git; no database hosting costs |
| Scheduled Ingestion | GitHub Actions (`.github/workflows/update-feeds.yml`) | 2,000 free minutes/month on private repos; unlimited on public repos |
| Hosting & CDN | Cloudflare Pages | Unlimited bandwidth, free SSL, global edge caching |
| Search | Build-time `search-index.json` + Vanilla JS | Zero Algolia/database fees |
| Analytics & SEO | Google Analytics 4 + Google Search Console + `@astrojs/sitemap` | Free |
| Monetization | Google AdSense (disabled until approved) | Zero upfront cost |

---

## 2. Project Structure

```text
marketlens/
├── .github/workflows/
│   ├── ci.yml                  # Read-only CI verification on pushes and pull requests
│   └── update-feeds.yml        # Scheduled 4h RSS auto-publishing + smart commit workflow
├── .node-version               # Pins Node.js 22 for GitHub Actions and Cloudflare Pages
├── public/
│   ├── icons/                  # Minimalist M-lens favicon & logo SVGs
│   ├── images/
│   │   ├── photos/             # Verified CC/PD editorial photographs (Wikimedia Commons)
│   │   ├── articles/           # Subject-specific original editorial SVG illustrations
│   │   └── *.svg               # Dedicated category banners, hero & fallback graphics
│   └── _headers                # Cloudflare Pages security & cache headers
├── scripts/
│   ├── disclosures/
│   │   ├── disclosure-sources.json
│   │   ├── fetch-disclosures.mjs # Official corporate disclosure portal/RSS sync
│   │   └── review-disclosures.mjs# Editorial verification CLI for disclosures
│   ├── editorial/
│   │   ├── freshness.mjs       # Strict rolling 72-hour UTC freshness & validation logic
│   │   ├── generate-article.mjs# Deterministic multi-section & Key Takeaways writer
│   │   └── quality-gate.mjs    # 300–900w body, primary evidence, and repetition gate
│   ├── fetch-news/
│   │   ├── sources.json          # Permitted official & discovery RSS/JSON feeds
│   │   ├── atomic-publish.mjs  # 5-stage staged validation & rollback publisher
│   │   ├── categorize.mjs        # Region-aware multi-category & tag classifier
│   │   ├── dedupe.mjs            # URL canonicalization & title similarity deduper
│   │   ├── fetch-feeds.mjs       # Autonomous RSS/JSON ingestion, filtering & publishing
│   │   ├── filter-content.mjs    # Prohibits stock prices, tips & non-financial TTB notices
│   │   └── review.mjs            # Optional CLI to review held items in review-queue.json
│   ├── media/
│   │   ├── fetch-remote.mjs      # HTTPS host-allowlisted image verifier & downloader
│   │   ├── generate-svg.mjs      # Subject-specific editorial-v2 local SVG generator
│   │   ├── library.mjs           # Image library sync, signature & placeholder detector
│   │   └── select-image.mjs      # Batch-unique & region/institution-compatible selector
│   ├── research/
│   │   ├── pdf.mjs               # Local unpdf extractor for whitelisted official PDFs
│   │   ├── research.mjs          # Whitelisted primary HTML/PDF research & cross-ref
│   │   ├── robots.mjs            # robots.txt compliance manager
│   │   └── trusted-domains.json  # Official regulator & central-bank whitelist
│   └── validate-content/
│       ├── validate.mjs          # Comprehensive pre-build schema, image & policy gate
│       └── verify-browser-images.mjs # Headless Chromium/Edge desktop+mobile DOM verifier
├── src/
│   ├── components/               # Header, Footer, MarketPulse, OfficialDisclosures, etc.
│   ├── config/site.ts            # Central site & monetization config
│   ├── content/
│   │   ├── articles/             # Optional starter sample Markdown templates (noindex)
│   │   └── learn/                # Evergreen beginner financial explainers
│   ├── data/
│   │   ├── published-news.json   # Verified published articles (max 200 archive; 72h live display)
│   │   ├── image-library.json    # Curated photo & original SVG catalog + usage counts
│   │   ├── editorial-media.json  # Curated open-license photo & category asset registry
│   │   ├── company-disclosures.json
│   │   ├── monetization.config.json
│   │   ├── news-raw.json
│   │   ├── feed-health.json
│   │   ├── feed-status.json
│   │   └── review-queue.json     # Held items lacking 300w evidence or suitable visuals
│   ├── layouts/                  # BaseLayout & ArticleLayout
│   ├── pages/                    # Homepage, Latest, Companies (/stocks), Category, Article, Learn, Search, Legal
│   ├── styles/global.css       # White/navy editorial design + dark mode
│   └── utils/                  # Categories, IST date formatting, SEO JSON-LD, content queries
└── tests/                      # Unit tests (pipeline) & build/link/a11y verification
```

---

## 3. Local Development Commands

```bash
# Install dependencies
npm install

# Run local dev server (http://localhost:4321)
npm run dev

# Run autonomous staged ingestion, research, quality gating, and image assignment
npm run publish:safe

# Direct ingestion run (RSS/JSON -> primary research -> published-news.json & review-queue.json)
npm run fetch:news

# Sync official institutional disclosures into src/data/company-disclosures.json
npm run fetch:disclosures

# Inspect held items in review-queue.json
npm run review -- --list

# Review & verify official corporate/regulatory disclosures
npm run review:disclosures -- --list

# Validate frontmatter, images, and JSON schemas
npm run validate

# Build production static site (dist/)
npm run build

# Run automated tests (run after npm run build)
npm test
```

---

## 4. Autonomous Cloud News Pipeline & 72-Hour Freshness

1. **Atomic Collection, Quality Gate & Publishing:** Every 4 hours (`0 */4 * * *`), GitHub Actions runs `npm run publish:safe`, which stages temporary JSON files, fetches official RSS/JSON/PDF releases, synthesizes 300–900 word reports with 3–5 `Summary: Key Takeaways`, enforces curated photography / original `editorial-v2` SVG visuals (never publishing generic dark-blue placeholders), validates everything via `npm run validate`, and promotes atomically. Sparse or failed-image items are held safely in `src/data/review-queue.json`.
2. **Strict Rolling 72-Hour Freshness:** Every current-news surface (Homepage, Latest News + pagination, Category hubs, Search index, Related Stories, Companies, Market Pulse, and RSS) filters strictly by original `publishedAt <= 72h` in UTC (displayed in IST). Archived article URLs remain accessible with an Archived Report notice.
3. **4-Hour Freshness Rebuild Guarantee:** Whenever changes push to `main`, Cloudflare Pages rebuilds automatically. When zero new articles arrive, `update-feeds.yml` can invoke a configured `CLOUDFLARE_DEPLOY_HOOK_URL` repository secret so expired >72-hour stories are still pruned from static HTML on schedule (~180 runs/month, within Cloudflare's 500-builds/month free cap).
4. **Validation & Test Gate:** Before committing updates, GitHub Actions runs `npm run validate`, `npm run build`, and `npm test` (including headless browser DOM visibility checks).
5. **Sample Templates:** Set `MARKETLENS_SHOW_SAMPLES=false` in Cloudflare Pages environment variables so only real automated stories and original `MarketLens Learn` guides are served.

---

## 5. Scope: News, Corporate Disclosures & Education Only

MarketLens is strictly a financial news, corporate disclosure, and investor education publication operating on a **₹0 budget**:
- **No Stock Prices or Index Tickers:** MarketLens intentionally does not display live or delayed stock prices, index values, stock charts, or top gainers/losers.
- **Qualitative Market Pulse:** The homepage highlights qualitative business, policy, and corporate news developments without numerical price feeds.
- **Official Disclosures:** Verified links to primary RBI, SEBI, NSE, BSE, and company investor-relations filings are managed via `npm run fetch:disclosures` and `npm run review:disclosures`.

---

## 6. Deployment Guide (Public GitHub + Cloudflare Pages)

1. **Create a Public GitHub Repository:**
   - Install Git locally if not already installed, then run:
     ```bash
     git init -b main
     git add .
     git commit -m "Initial MarketLens automated news build"
     git remote add origin https://github.com/<your-username>/marketlens.git
     git push -u origin main
     ```
   - Make the repository **Public** (for standard GitHub-hosted runner usage without private-repo minute caps).
   - In GitHub → **Settings → Actions → General → Workflow permissions**, ensure workflows can run (`update-feeds.yml` already scopes `permissions: contents: write` strictly to its publish job, while `ci.yml` uses `contents: read`).
2. **Test the Workflow Manually First:**
   - Open GitHub → **Actions → Update MarketLens Feeds → Run workflow** (`workflow_dispatch`).
   - Inspect the job summary and logs to verify live RSS reachability and commit behavior.
3. **Connect Cloudflare Pages (Free):**
   - Log in to [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → Create → Pages → Connect to Git**.
   - Authorize Cloudflare and select your public `marketlens` repository (`main` production branch).
   - **Framework preset:** `Astro` (or `None`)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Environment variables (Production & Preview):**
     - `NODE_VERSION` = `22` (also pinned in `.node-version`)
     - `SITE_URL` = `https://<your-project>.pages.dev` (update to your custom domain once connected)
     - `MARKETLENS_SHOW_SAMPLES` = `false`
     - `ASTRO_TELEMETRY_DISABLED` = `1`
4. **Custom Domain & HTTPS Verification:**
   - In Cloudflare Pages → **Custom domains → Set up a custom domain**.
   - Point your domain's nameservers to Cloudflare (free DNS + automatic SSL/HTTPS).
   - Update `SITE_URL` in Cloudflare Pages environment variables so canonical URLs, `/rss.xml`, `/sitemap-index.xml`, and `/robots.txt` reflect your live HTTPS domain.
   - Verify after deployment: homepage (`/`), `/latest`, `/stocks`, `/category/rbi`, `/rss.xml`, `/sitemap-index.xml`, `/robots.txt`, and `/search`.

---

## 7. Free-Tier Limits & Operational Considerations

- **Cloudflare Pages Free Plan (500 Builds/Month):** Unlimited bandwidth and requests are included, **but builds are capped at 500/month**. With `cron: '0 */4 * * *'` (max 6 runs/day = ~180 runs/month) plus smart commit-avoidance (skipping commits when no new stories arrive), builds stay safely below 500/month. Avoid changing the schedule to hourly (`720/month`), which would exhaust the free build quota.
- **GitHub Actions (Public Repositories):** Standard GitHub-hosted Ubuntu runners have free usage on public repositories, subject to GitHub API rate limits, concurrent job limits, and **cron schedule delays** (scheduled `cron` jobs on GitHub Actions can be delayed by 10–60 minutes during peak UTC hours).
- **RSS Publisher Availability:** External news publishers may occasionally rate-limit or block GitHub-hosted cloud IPs; failed feeds are logged in `src/data/feed-status.json` while other feeds continue processing.
- **Domain Costs:** Using `*.pages.dev` is ₹0. A custom domain (`.in` / `.com`) carries standard annual registrar renewal costs.
- **Maintenance:** Review `Actions` summaries periodically to disable persistently broken RSS feeds or adjust categories.

### Verifying & Recovering Deployments (Cloudflare Pages + GitHub)
- **Verify Latest Production Build:** In Cloudflare Dashboard → **Workers & Pages → marketlens → Deployments**, confirm the latest production build shows **Success** and matches the newest validated commit SHA on `main`.
- **Disable Unnecessary Preview Builds:** In Cloudflare Pages → **Settings → Builds & deployments → Configure Preview deployments**, set Preview deployments to **None** or custom non-PR branches only if you want all 500 monthly builds reserved for production `main`.
- **Instant Rollback:** If a bad deployment occurs, select the previous green deployment in Cloudflare Pages → **... → Rollback to this deployment**.
- **Manual Recovery Run:** In GitHub → **Actions → Update MarketLens Feeds → Run workflow** (`workflow_dispatch`), trigger a manual ingestion & validation run after resolving feed or code issues.
- **Branch Protection:** Protect `main` in GitHub Repository **Settings → Branches** (require pull request checks via `MarketLens CI` while keeping GitHub Actions bot pushes scoped solely to `update-feeds.yml`).

---

## 7. Configuring Google Analytics, Search Console & AdSense

### Google Search Console
1. Add your domain property in [Google Search Console](https://search.google.com/search-console).
2. Copy the HTML tag verification token and set `PUBLIC_GSC_VERIFICATION` in Cloudflare Pages environment variables (or `src/data/monetization.config.json`).
3. Submit `https://yourdomain.com/sitemap-index.xml`.

### Google Analytics 4
1. Create a free GA4 property and copy your Measurement ID (`G-XXXXXXXXXX`).
2. Set `PUBLIC_GA_MEASUREMENT_ID` in Cloudflare Pages environment variables (or `src/data/monetization.config.json`).

### Google AdSense (Only After Approval)
1. Apply for AdSense only after you have published **20–30+ original, high-quality articles**, verified all legal pages (`About`, `Contact`, `Privacy Policy`, `Disclaimer`, `Editorial Policy`, `Terms`), and connected your custom domain.
2. Before approval, leave `adsense.enabled` as `false` (you may set `showPlaceholders: false` in `src/data/monetization.config.json` before submitting for review so visitors do not see empty dashed boxes).
3. Once approved:
   - Set `PUBLIC_ADSENSE_PUBLISHER_ID=ca-pub-XXXXXXXXXXXXXXXX` and `PUBLIC_ADSENSE_ENABLED=true` (or update `src/data/monetization.config.json`).
   - Add your generated AdSense unit slot IDs in `src/data/monetization.config.json`.
   - Create and place `public/ads.txt` with your publisher line as instructed by AdSense.
