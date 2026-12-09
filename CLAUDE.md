# CLAUDE.md — Unpacked (unpacked.fyi)

Read this before doing anything. Technical facts only — verified against codebase September 2026.

For current feature state see BUILD.md. For roadmap see PLAN.md.

---

## What This Project Is

A web platform where users type any question and receive a complete, visual, opinionated article in 2–3 minutes. Every article picks a winner. After generation, three AI models independently fact-check every claim. Users put their name on articles and will eventually earn affiliate revenue from product recommendations.

**URL:** https://unpacked.fyi | **Repo:** `git@github.com:collymonsterr/articleai.git` (branch `main`) | **Name:** Unpacked (unpacked.fyi)

---

## Getting Started — Fresh Clone

```bash
git clone git@github.com:collymonsterr/articleai.git
cd articleai
npm install
cp .env.example .env.local   # then fill in real values
npm run dev                  # http://localhost:3000
```

Node 22 (what this is developed against; no `engines` field is pinned). npm — a `package-lock.json` is committed, so use `npm ci` for a reproducible install.

**Every key and its purpose is documented in `.env.example`.** The five you cannot run the pipeline without: `ANTHROPIC_API_KEY`, `GOOGLE_GEMINI_API_KEY`, `BRAVE_SEARCH_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`. Everything else degrades quietly — a missing `SERPAPI_KEY` drops trend charts, a missing `OPENAI_API_KEY` skips fact-check arbitration.

**Database:** point `.env.local` at the existing Supabase project. ⚠️ **You cannot recreate the schema from this repo** — `lib/schema.sql` describes 9 columns on `articles`; the live table has about 50, and there are 11 tables in total (`articles`, `profiles`, `founding_applications`, `article_feedback`, `api_usage_log`, `upgrade_waitlist`, `share_credits_log`, `saved_articles`, `rate_limits`, `article_views`, `article_votes`). The `scripts/*.sql` files are the incremental migrations that got it there, but nothing records which ones ran. To stand up an independent database, take a `pg_dump` from the live Supabase project rather than trusting `lib/schema.sql`.

`next.config.ts` loads `.env.local` manually when not on Vercel, because Claude Code sets an empty `ANTHROPIC_API_KEY` in the shell that would otherwise win.

---

## Running, Checking and Deploying

| Command | What it does |
|---------|--------------|
| `npm run dev` | Dev server on :3000 (Turbopack) |
| `npm run build` | Production build — **the real gate; run before every commit** |
| `npm run lint` | ESLint |
| `npx tsc --noEmit` | Type check without emitting |

**There is no automated test suite** — no Jest, Vitest or Playwright, and no `test` script. "Tested" in this repo means: `npx tsc --noEmit` clean, `npm run build` succeeds, and the changed path exercised for real. Treat that as a known gap, not a standard to copy.

Exercising things for real:
- `scripts/*.ts` are one-off diagnostics — run with `npx tsx scripts/<name>.ts`. They import `./load-env` for `.env.local`; do not add a `dotenv` import, it is not a dependency. (`scripts/full-schema-comparison.ts` reads a gitignored `test-outputs/` directory and will not run on a fresh clone.)
- The pipeline is slow and costs money per run (~$0.01 cheap mode, ~$0.03–0.12 standard). Prefer calling one stage directly in a scratch script over generating whole articles in a loop.
- `/api/cron/daily-article?force=1` with an admin session runs the entire pipeline end to end and publishes. It is the best single smoke test.

**Deployment:** pushing to `main` auto-deploys to production on Vercel. There is no staging branch and no CI — the build on Vercel is the first gate after your local one. Env var changes in Vercel only take effect on the **next** deployment, so a change there needs a redeploy.

---

## Repository Layout

```
app/            Next.js App Router — pages and API routes
  api/          61 route handlers (articles CRUD, admin, stripe, cron, …)
  article/      article page + full-document editor
  category/     12 category pages
  admin/        admin dashboard
components/     React components (107 files); ui/ and homepage/ subfolders
lib/            All pipeline and business logic (56 files) — the heart of the app
  data-sources/ Polymarket, Yahoo Finance, Google Trends
types/          article.ts — ArticleRow, ArticleContent, section union types
hooks/          useAdminMode and friends
scripts/        One-off diagnostics and SQL migrations (not part of the build)
docs/           Generated reference + drafts. NOT canonical — code wins.
public/         Static assets
```

Path alias: `@/` → repo root (e.g. `@/lib/claude`).

Where things live: **article generation is all in `lib/`** — start at `lib/write-pipeline.ts` to see the orchestration, then follow the stage files. Rendering lives in `components/` and is driven by the section-type union in `types/article.ts`.

---

## Editorial Voice

Every article must have an opinion. Banned phrases: "it depends," "both are excellent," "ultimately," plus 50+ forbidden AI phrases defined in `lib/editorial-rules.ts`. The platform is Wirecutter meets The Verge — editorial, warm, opinionated. Frame as a publishing platform, not an AI tool.

Two audiences: **Creators** (generate articles, share, eventually earn affiliate revenue) and **Organic readers** (arrive via shared links on Reddit, social, etc.).

---

## The Founder

Colin — solo non-developer, Dubai-based, using Claude Code as primary dev tool. All prompts must be explicit: exact UI elements, exact behaviour, exact colours and sizes, fallback logic. Vague prompts lead to broken implementations.

---

## CRITICAL: Development Workflow

**Use investigate-plan-approve-code for any significant change.**

1. **Investigate** — read and show the current relevant code first
2. **Plan** — write out exactly what you intend to change and why
3. **Approve** — wait for founder confirmation before touching anything
4. **Code** — only then implement

Applies to: anything touching the generation flow, homepage layout, article page structure, or any multi-component change. Small cosmetic tweaks (copy, colour, single-component) can go direct.

**Never assume something is implemented without verifying it in the code first.**

---

## Tech Stack (verified)

- **Framework:** Next.js 16.2.0, App Router, Turbopack, React 19.2.4, TypeScript 5.9
- **Hosting:** Vercel Pro, auto-deploy from GitHub
- **Database:** Supabase PostgreSQL — https://obyywahmmkrpsimjbdua.supabase.co
- **Auth:** Google OAuth via Supabase Auth (no email/password)
- **Storage:** Supabase Storage (bucket: article-images)
- **CSS:** Tailwind CSS 4 | **Charts:** Recharts 3.8 | **PDF:** jspdf 4.2
- **Drag-and-drop:** @dnd-kit (admin reorder)
- **AI SDKs:** @anthropic-ai/sdk 0.80, @google/generative-ai, openai

---

## AI Pipeline — 8 Stages

Every article flows through these stages in order. File paths and models verified against code.

**Model IDs live in one place — `lib/models.ts`.** All active inference calls import `MODELS` (`haiku` = `claude-haiku-5-5`, `sonnet` = `claude-sonnet-5`, `geminiFlash` = `gemini-2.5-flash`, `gptMini` = `gpt-4o-mini` for fact-check only, `gptImage` = `gpt-image-1`). Change a model there and every stage updates at once. (May 2026: Sonnet bumped 4→5; fact-check review Haiku bumped 4.0→4.5; OpenAI removed from image selection.)

### Stage 1: Planning → `lib/claude.ts` → `planArticle()`
- **Model:** Claude Haiku 4.5 (`claude-haiku-4-5-20251001`)
- Classifies article type (14 types), decides structure, produces `forbidden_components`
- Generates research manifest: `brave_queries`, `reddit_queries`, `live_data_queries`
- Generates `hero_image_subject` for image search
- Opinion elements: controversial_take, misunderstanding, prediction, winner_and_loser
- 400+ line system prompt with all type definitions and rules

### Stage 2: Research → `lib/research-orchestrator.ts` → `executeResearch()`
- Runs in parallel: Brave web search + Reddit search + Twitter/X search + live data queries
- **Brave:** `lib/brave-research.ts` — 4–10 searches, `sanitizeSnippet()` prevents JSON failures, optional per-query `freshness` (pd/pw/pm)
- **Reddit:** `executeRedditQueries()` — Brave site:reddit.com searches (discovery) + **Reddit native comment fetching** (`lib/reddit-comments.ts` → `fetchTopComments()`, public `.json`, no key) for the top ~6 threads. Haiku (`summariseRedditFindings()`) then SELECTS the single best real comment per thread by index (rejects sarcasm/jokes/questions/off-topic), and that verbatim comment becomes the card quote (`snippet`) with a `comment_url` permalink. Falls back to the Brave fragment per-thread if comments don't load. On by default; disable with `REDDIT_NATIVE_API=off`.
- **Twitter/X:** `executeTwitterQueries()` — via Brave site:x.com searches; filters by canonical `x.com/{handle}/status/{id}` URL pattern, snippet ≥50 chars, max 8 findings; stored as `twitter_findings` (top-level JSONB column). Haiku sentiment paragraph stored as `twitter_summary` (TEXT column). NO Twitter SDK, NO API key required.
- **Live data:** `executeLiveDataQueries()` — Polymarket + Yahoo Finance + Google Trends (all parallel)
- Entity card extraction from research findings
- **Synthesis:** Haiku call (`buildSynthesis()`) — runs in parallel with `summariseTwitterFindings()` (also Haiku)

### Stage 3: Blueprint → `lib/blueprint.ts` → `generateBlueprint()`
- **Model:** Gemini 2.5 Flash (temp 0.2, thinkingBudget: 0)
- Produces: thesis, winner, section skeleton, evidence requirements, word budgets
- Big statement placement rules (3–5, never consecutive)
- Visual density rules, chart data integrity rules
- Fallback: `buildFallbackBlueprint()` if Gemini fails

### Stage 4: Writing → `lib/gemini-writer.ts` → `writeWithGemini()`
- **Default model:** Gemini 2.5 Flash (temp 0.3, maxOutputTokens: 65536)
- **Fallback writer: Claude Haiku 5.5.** `writeWithSonnet()` only runs when Gemini fails or the reader asked for a deep dive, so only `length: 'deep'` is worth Sonnet money — everything else writes on Haiku, 20x cheaper. Verified: Haiku produces a full 13-section buyer guide (product cards, comparison table, charts, verdict) in ~24s. Nov 2026: Gemini's credits ran dry and every article silently fell through to Sonnet 5, which became 95% of all LLM spend.
- 3 retries with JSON validation before Sonnet fallback
- `validateArticleSchema()` checks structure
- `formatLiveDataForPrompt()` injects live data
- Concurrency limiter: `GEMINI_MAX_CONCURRENT=3` (in-memory — serverless caveat)
- **Cost:** ~$0.02–0.03 default, ~$0.08–0.12 Sonnet

### Stage 5: Editorial Pass → `lib/editorial-pass.ts` → `runEditorialPass()`
- **Primary:** Claude Sonnet (`MODELS.sonnet` = `claude-sonnet-5`)
- **Fallback:** Gemini Flash
- 15 editorial checks, rewrites weak sections via `applyEditorRewrites()`
- Rewrite threshold: prompt says ≤80, code applies at ≤80 (aligned April 2026)
- If both models fail, returns score 85 (never blocks pipeline)
- Rules: `lib/editorial-rules.ts` — `FORBIDDEN_PHRASES` (50+), `FILLER_PATTERNS` (20), `TONE_DESCRIPTIONS` (10 codes)

### Stage 6: Images → `lib/images.ts` + `lib/image-router.ts`
- **Google Images is the primary source for every request** — it searches the open web, so it has real photos of specific/named/new subjects that stock libraries lack. Stock is the fallback, not the default.
- `routeImageRequest()` returns an ordered source list per image type:
  - Hero, news/product style: `google → brave`
  - Hero, everything else: `google → pexels → unsplash → brave`
  - Product images: `google → brave`
  - Editorial sections: `google → brave` for news/breaking, else `google → pexels → unsplash → brave`
- `generateHeroQuery()` — Haiku-powered smart query
- **Vision check** (`lib/image-selector.ts` → `selectRelevantImages()`) — Haiku vision judges candidates against the article title and the subject, and returns only the ones that show it. **If it rejects all of them, no image is used** — no image beats a wrong one, and the renderers hide empty slots. Only an unavailable model falls back to the top candidate. Hero, section and every product-gallery image go through it.
- **Rehosting** (`lib/image-storage.ts`) — chosen images are copied into Supabase Storage. **Never publish a hotlinked image**: if the copy fails, the next accepted image is tried (`chooseAndRehost()` in `lib/images.ts`).
- **Never search with a section heading.** Headings ("What to Watch Next") have no photographable subject; that was the main source of wrong images found in the Dec 2026 audit. Extra images for news articles come from named plan entities only.
- `resolveHeroCandidates()` — tries sources in priority order
- `enrichArticleWithImages()` — product images + editorial sections
- Filtering: REJECTED_PATTERNS, SMALL_IMAGE_PATTERNS, TEXT_IMAGE_PATTERNS, PREFERRED_HOSTNAMES
- Stock integrations: `lib/pexels.ts`, `lib/unsplash.ts` (graceful fallback if the key is missing)
- `lib/imagen.ts` — `gpt-image-1` generation, emergency hero fallback only

### Stage 7: Fact-Check → `lib/fact-check.ts` → `runTripleFactCheck()`
- **Stage 1:** Gemini + Google Search grounding + claim extraction (`stage1GeminiVerification()`, thinkingBudget: 0)
- **Stage 2:** Haiku credibility review (`stage2HaikuReview()` — uses `MODELS.haiku` = `claude-haiku-4-5-20251001`)
- **Stage 3:** GPT-4o-mini arbitration (`stage3Arbitration()` — conditional, only when stages disagree)
- `applyCorrections()` modifies article, `buildAudit()` creates trail, `determineFinalVerdict()` for consensus
- Runs async after article delivered

### Stage 8: Social Content → `lib/social-content.ts` → `generateSocialContent()`
- **Model:** Gemini Flash (~$0.001/article)
- Generates: X thread, LinkedIn post, Reddit summary, image cards
- `saveSocialContent()` saves to DB
- Runs async after article delivered

### Thinking is disabled by default → `lib/anthropic-client.ts`
- **Haiku 5.5 and Sonnet 5 run thinking by default, and thinking tokens come out of `max_tokens`.** Every ceiling in this repo was calibrated against Haiku 4.5, which does not think, so the model bump truncated short calls mid-JSON — the 200-token daily topic picker spent 131 tokens thinking and failed to parse.
- `createAnthropic()` therefore sets `thinking: { type: 'disabled' }` on every request unless the caller passes its own. Every Anthropic call here is structured extraction (classify, summarise, pick, emit JSON), not reasoning, so this costs no quality.
- **The three raw-`fetch` call sites set the flag themselves** — `lib/fact-check.ts` stage 2, `lib/data-sources/polymarket.ts`, `app/api/articles/[id]/featured/route.ts`. They bypass the SDK wrapper, so a new one must do the same.
- If you raise a `max_tokens` or add a call site, remember the ceiling covers thinking too.

### Anthropic → Gemini fallback → `lib/anthropic-client.ts`
- **Always construct Anthropic clients with `createAnthropic()`, never `new Anthropic()`.**
- When a `messages.create()` call fails because of the Anthropic *account* (empty credit balance, quota, rejected key — `classifyProviderError()` in `lib/provider-errors.ts`), the same request is replayed on Gemini Flash and returned in Anthropic's response shape. Callers don't change.
- Ordinary errors (timeouts, overload, bad requests) rethrow untouched. Requests carrying images (vision selection) rethrow — `lib/image-selector.ts` already degrades to `candidates[0]`.
- Not covered: `lib/fact-check.ts` stage 2 and `lib/data-sources/polymarket.ts` call the API with raw `fetch`; both already degrade without blocking the article.
- Cost caveat: fallback calls are logged under the requested Anthropic model's pricing, so the admin Costs tab and the cron budget guard *overstate* spend during an outage — the safe direction.
- Look for `[anthropic-fallback]` in Vercel logs to see when it's active.

### Pipeline Orchestration → `lib/write-pipeline.ts` → `runWritePipeline()`
- Phase 1: Blueprint
- Phase 2: Write + hero image (parallel)
- Phase 3: Editorial pass + product images (parallel)
- Phase 4: Fact-check + social content (async, after delivery)
- Timing data persisted to `generation_options.timings`

---

## Article Classification — 14 Types (verified)

Defined in `lib/article-types.ts`:

buyer_guide, comparison, explainer, decision_guide, how_to, roundup, ranked_list, myth_buster, timeline_article, visual_list, news_analysis, trend_analysis, breaking_news, deep_dive

Each type has: requiredComponents, allowedComponents, forbiddenComponents, lengthRange, tone, verdictRequired, verdictStyle. Helpers: `getArticleTypeLabel()`, `isComponentAllowed()`, `getForbiddenComponents()`.

---

## 12 Categories (verified as top-level DB column)

Tech, Finance, Health, Travel, Home, Entertainment, Science, Business, Automotive, Culture, News, AI

---

## Live Data Sources (all built)

| Source | File | Requires | Notes |
|--------|------|----------|-------|
| Polymarket | `lib/data-sources/polymarket.ts` | Free API | 3-stage: fetch → blocklist → Haiku LLM selection. Uses `claude-haiku-4-5-20251001`. |
| Yahoo Finance | `lib/data-sources/yahoo-finance.ts` | Free API | 5-symbol limit, sparklines from 1-month daily close. In-memory 5-min cache |
| Google Trends | `lib/data-sources/google-trends.ts` | `SERPAPI_KEY` | 12-month timeline, trend direction: rising/declining/stable/peaking |

---

## Sign-In Gate (built)

- Generation starts for all users, research runs immediately
- Anonymous users see research preview (`components/ResearchPreview.tsx`) while waiting
- Sign-in gate (`components/SignInGate.tsx`) overlays with Google OAuth (redirect-based, NOT popup)
- Article pauses at `awaiting_auth` status until sign-in
- Authenticated users: full pipeline runs
- Generation state preserved via DB (not localStorage)

---

## Known Problems — Read Before You Trust Anything Here

Full list in BUILD.md § Known Bugs. These are the ones that will bite a newcomer:

### 1. The daily automated article has NEVER run in production ⚠️ open
`vercel.json` schedules `/api/cron/daily-article`, and Vercel does invoke it on time — but the route returns **401** every time. Vercel only attaches `Authorization: Bearer <CRON_SECRET>` when a `CRON_SECRET` env var *exists* on the project, and it does not. Exactly one article in the database has ever carried `source: 'daily_cron'`, and that was a local test run.
**Fix:** add `CRON_SECRET` in Vercel → Settings → Environment Variables (Production), then redeploy. No code change can fix it — without the variable there is no header to authenticate. Verified still outstanding 11 Oct 2026.

### 2. Google Analytics is blocked by our own CSP ⚠️ open
`next.config.ts` `script-src` omits `googletagmanager.com`, so the GA tag is refused on every page load and has collected nothing since the CSP shipped. PostHog is unaffected (reverse-proxied via `/ingest`). Fix widens the CSP — a deliberate call.

### 3. `lib/schema.sql` is three versions behind the real database
9 columns vs ~50 live, 1 table vs 11. Do not use it to provision a database. See § Getting Started.

### 4. No automated tests
No test framework, no CI. `npm run build` + `npx tsc --noEmit` is the entire safety net.

### Writes to `articles` are expensive — batch them ⚠️
Postgres cannot update one column in place; an UPDATE rewrites the **whole row** (MVCC). The average `articles` row is **~97KB** (`research_findings` alone is ~33KB), so incrementing `view_count` from 41 to 42 wrote 97KB of heap plus WAL. Across 11,502 views that is **~1.1GB of disk writes to maintain an integer** — which depleted the project's Supabase **Disk IO budget** (alert, Nov 2026) and left the instance unresponsive: `upstream request timeout` on inserts, 2.9-minute API responses.

`app/api/articles/[id]/view/route.ts` now writes the counter only every 10th view (and on the first 9, so new articles don't sit on zero), while `article_views` still gets one small append-only row per view, so analytics stay exact. `view_count` may trail the true figure by up to 9.

**Before adding any per-request write to `articles`, remember you are rewriting ~97KB.** Put hot counters in a narrow table instead.

### Hot API routes must be cached and time-bounded too
The page-level rules above only covered server components. These routes are hit on **every page view** and were reading the database raw:

| Route | Called from | Was | Now |
|---|---|---|---|
| `/api/categories/active` | **Navbar — every page** | no timeout, no server cache | `unstable_cache` 1h + 4s timeout, falls back to all categories |
| `/api/articles/recent` | **RelatedArticles — every article page** | selected `article`+`plan`+`chips` for 100 rows (~10MB of TOAST per call) | projected card shape, cached 5m, 4s timeout; `?full=1` keeps the wide payload for admin |
| `/api/articles/search` | Navbar autocomplete, fires per keystroke | no timeout | `abortSignal(dbSignal())` on all three queries, `maxDuration` 10 |

A slow database turned the first two into multi-minute hanging functions (2.9 minutes observed). Same rule as pages: **cache the query, bound the wait, degrade instead of hanging.**

### A hanging query can fail the BUILD, not just a request
`/creators` and `/sitemap.xml` are generated at build time. With the database unresponsive (3 Nov 2026) each took three 60-second attempts and then failed the whole deployment — so a database problem became an inability to ship fixes for it.

Both are now wrapped in `withTimeout`. Note `abortSignal(dbSignal())` **was not sufficient on its own** for the sitemap: it did not release the call, and only the `withTimeout` race did. Treat `abortSignal` as the polite cancel and `withTimeout` as the guarantee — statically generated pages need both.

**Verified: a full `npm run build` completes against a completely unresponsive database.** Keep it that way.

### The Verified badge must key off `checks_performed`, never the object ⚠️ fixed Nov 2026
When the fact-check provider is down, `stage1GeminiVerification()` still returns a
result — `{ checks_performed: 0, issues_found: false, issues: [] }` — and the
pipeline stores it. Three separate places then treated that as proof of a check:

- `lib/article-card.ts` — `!!row.fact_check` (a truthy object) and
  `!!row.fact_check_probe` (the projection arrives as the **string `"0"`**,
  also truthy). Both now go through `performedChecks()`.
- `components/ArticleView.tsx` — badged on `status === 'verified' || fact_check`.
  Now gated on `checks_performed > 0`.
- `components/ui/FactCheckBar.tsx` — the green bar and `FactCheckBadge` both
  rendered whenever `issues_found` was false, which it is when nothing ran.
  Both now bail when `totalClaims < 1`.

`runTripleFactCheck()` also recorded `stages_run: 2` unconditionally, which is
what made the badge read **"Triple-Verified"** over an empty audit; it now reports
0 when stage 1 extracted no claims.

32 of 293 published articles were carrying a false green shield. **"Verified" is
the platform's core credibility claim — any new surface that renders it must test
that checks actually ran, not that a fact-check object exists.**

### SERVERLESS: In-memory state won't persist across invocations
- Gemini concurrency limiter in `lib/gemini-writer.ts` — in-memory
- Duplicate call guard in `lib/api-usage.ts` — in-memory (5-min window)
- Yahoo Finance cache in `lib/data-sources/yahoo-finance.ts` — in-memory (5-min)
- These work within a single serverless instance but don't coordinate across instances

### Previously Missing — Now Built
- ~~**Account deletion**~~ — built April 2026 (`POST /api/profile/delete` + settings UI)
- ~~**Sign-in gate terms acceptance**~~ — built April 2026 (terms line below Google sign-in button)

---

## Database — Key Columns on Articles Table

- `visibility` — private / unlisted / published (default: published for logged-in, unlisted for anonymous)
- `status` — generating / awaiting_auth / complete / verified / error
- `article_type` — one of 14 types
- `category` — one of 12 categories (top-level column)
- `is_featured`, `featured_position` — Featured section control
- `card_summary` — punchy one-liner for hero card, editable in admin
- `is_trending`, `trending_set_at` — Trending Today section (manual admin toggle)
- `view_count` — Most Popular section
- `hidden_from_homepage` — hides from homepage grid; article still accessible via URL
- `sort_order` — manual admin reorder
- `generation_options` JSONB — length, tone, visual density, timings
- `forbidden_components` — in plan JSON, passed to writing prompt
- `fact_check` JSONB, `verified_at` — fact-check results
- `parent_article_id`, `root_article_id` — refine/fork lineage
- `user_id`, `user_name`, `user_avatar` — creator attribution
- `research_preview` JSONB — shown during sign-in gate
- `entity_cards` JSONB — structured research entities
- `twitter_findings` JSONB — array of `{ id, author_handle, snippet, url }` from Brave site:x.com searches
- `twitter_summary` TEXT — Haiku-generated paragraph summarising X conversation
- `blueprint` JSONB — section skeleton from blueprint phase
- `social_content` JSONB — generated social posts

---

## localStorage Keys

- `pendingArticleId` — article being generated; recovery on refresh/tab switch
- `recentArticles` — up to 10 recently visited articles
- `unpacked_votes_[articleId]` — vote state per article
- `unpacked_session_id` — anonymous session for voting
- `unpacked_visibility_nudge_[articleId]` — one-time visibility pill pulse animation

---

## Key Files (verified to exist)

### Pipeline
- `lib/claude.ts` — Haiku planning + Sonnet premium/fallback + `refineArticle()`
- `lib/research-orchestrator.ts` — parallel research + entity cards + synthesis
- `lib/brave-research.ts` — Brave Search queries + `sanitizeSnippet()`
- `lib/blueprint.ts` — Gemini blueprint generation
- `lib/gemini-writer.ts` — Gemini Flash writing + `refineWithGemini()`
- `lib/editorial-pass.ts` — Sonnet/Gemini editorial scoring and rewriting
- `lib/editorial-rules.ts` — forbidden phrases, filler patterns, tone descriptions
- `lib/write-pipeline.ts` — orchestrates all phases with timing
- `lib/fact-check.ts` — triple fact-check pipeline
- `lib/social-content.ts` — social content generation
- `lib/images.ts` — hero + product image fetching
- `lib/image-router.ts` — source routing by image type
- `lib/pexels.ts` — Pexels API integration
- `lib/article-types.ts` — 14 type definitions with component rules
- `lib/models.ts` — **single source of truth for active model IDs**
- `lib/google-images.ts` — Google image search (primary image source)
- `lib/image-selector.ts` — Haiku vision check; returns only images that show the subject (or none)
- `lib/image-storage.ts` — rehosts chosen images into Supabase Storage
- `lib/imagen.ts` — `gpt-image-1` emergency hero generation
- `lib/unsplash.ts` — Unsplash stock fallback
- `lib/reddit-comments.ts` — Reddit native top-comment fetching
- `lib/daily-topic.ts` — rotating 14-beat calendar for the daily cron
- `lib/stripe-config.ts` — Stripe instance, price IDs, tier limits
- `lib/url-prefetch.ts` — URL detection, content fetching (tweets/Reddit/articles), context injection

### Live Data
- `lib/data-sources/polymarket.ts` — prediction market odds
- `lib/data-sources/yahoo-finance.ts` — stock quotes + sparklines
- `lib/data-sources/google-trends.ts` — search interest trends

### Pages
- `app/page.tsx` — homepage (server component)
- `app/article/[slug]/page.tsx` — article page (server, JSON-LD injection)
- `app/article/[slug]/ArticlePageClient.tsx` — article rendering + polling
- `app/article/[slug]/edit/page.tsx` — full-document editor (server, owner/admin gate)
- `app/article/[slug]/edit/EditFullClient.tsx` — Google Docs–style editor: write/reorder modes, auto-resize textareas, dnd-kit reorder, Cmd+S save
- `app/admin/page.tsx` — admin dashboard (4 tabs: overview, articles, costs, feedback)
- `app/plan/page.tsx` — plan mode interactive editorial brief
- `app/terms/page.tsx` — Terms of Service (static)
- `app/privacy/page.tsx` — Privacy Policy (static, GDPR-compliant)
- `app/copyright/page.tsx` — Copyright Policy (static)
- `app/pricing/page.tsx` — pricing page (3 tiers, waitlist for paid)
- `app/founding-creators/page.tsx` — Founding Creators application
- `app/category/[slug]/page.tsx` — 12 category pages with SEO

### Components
- `components/SearchForm.tsx` — homepage search/generate form
- `components/ArticleGenerating.tsx` — loading messages and progress
- `components/ArticleOptions.tsx` — generation options: length, tone, visual density
- `components/SignInGate.tsx` — modal overlay with Google OAuth
- `components/ResearchPreview.tsx` — research findings during sign-in
- `components/ui/ArticleVoting.tsx` — voting (helpful/not_helpful + convinced/not_convinced)
- `components/ui/FactCheckBar.tsx` — fact-check bar + expandable claims panel + verified badge
- `components/EditorCoPilot.tsx` — Editor tab: research findings, selection, rewrite controls
- `components/editor/FindingCard.tsx` — individual research finding with source link + checkbox
- `components/SharePanel.tsx` — 4-tab social content panel (Twitter, LinkedIn, Reddit, Image Cards)

### API Routes (61 total)
- `app/api/articles/create/route.ts` — main generation flow
- `app/api/articles/plan-preview/route.ts` — plan mode: planning + research + angle generation
- `app/api/articles/search/route.ts` — navbar autocomplete
- `app/api/articles/[id]/edit-full/route.ts` — patches article JSONB from full-document editor (no AI call); owner/admin gate; whitelisted fields per section type; tags modified sections with `edited: true`
- `app/api/improve-prompt/route.ts` — Haiku-powered query improvement suggestions
- `app/api/cron/daily-article/route.ts` — **Vercel Cron** auto-article. **Requires `CRON_SECRET` to be set in Vercel (Production), or every scheduled run 401s** — Vercel sends no `Authorization` header unless that env var exists. This silently blocked the feature from Jun–Sep 2026. Auth: `CRON_SECRET` bearer or admin session. Picks a topical subject (`lib/daily-topic.ts`, beat varies by day + `slot`, where `slot` is derived from the UTC hour — `>= 12` is the afternoon run, not a query param). **Topic discovery uses Brave's NEWS index** (`braveNewsSearch()`), not web search: web search ranks evergreen SEO listicles above real events, which is how "cushcore, the snuggly decor trend" got published. Beat phrases are written as events ("announced", "launched", "study finds"), `NON_STORY_PATTERNS` drops listicles/landing pages/release calendars, undated results are rejected, and no single outlet may supply more than 2 headlines. **The picker may return `null` — "nothing worth publishing today" is a valid outcome** and the cron simply skips. Dry-run topic quality without generating anything: `npx tsx scripts/preview-daily-topics.ts [Beat] [--headlines]` → full pipeline → publishes (admin-attributed). Two schedules in `vercel.json`: `0 6 * * *` (daily, slot 0) + `0 14 * * 1,3,5` (Mon/Wed/Fri, slot 1) ≈ **~10 articles/week** with a category spread. **Cheap mode** (`length: 'quick'` + `cheap: true` → editorial pass on Gemini not Sonnet) keeps it ~$5/mo. Guards: skip if an auto-article ran in the last 5h; hard **weekly cap of 12**; **monthly $ budget** (`DAILY_ARTICLE_MONTHLY_BUDGET`, default $5 — sums this month's `total_cost` + a flat search estimate); `?force=1` bypasses all guards for manual admin runs.

### Presentation
- `lib/article-card.ts` — `ArticleCardData` + `toArticleCard()` + shared `TYPE_LABELS`/`typeLabel()`
- `lib/featured-rotation.ts` — automatic Featured selection: eligible pool + 6-hourly rotation
- `lib/seo-canonical.ts` — slug redirects, noindex set, debris patterns

### Other
- `lib/api-usage.ts` — cost logging + duplicate guard
- `lib/structured-data.ts` — JSON-LD: Article, Person, ClaimReview, Review, BreadcrumbList
- `lib/internal-links.ts` — client-side internal link injection

---

## Homepage Structure

`app/page.tsx` is a server component that detects sign-in state server-side (`isAuthenticatedVisitor()`) and renders **one of two homepages**:

- **Signed out → `MarketingHomepage`** — sells the product: hero, marketing sections, Featured, Explore by Topic, Recent Articles.
- **Signed in → `SearchHomepage`** — puts the tool first: search, TrustStrip, Featured, Trending Today, Most Popular, Explore by Topic, Recent Articles.

Shared furniture, in order:

1. **PendingArticleRecovery** — recovers in-progress articles
2. **Navbar** (no search on homepage) — menu order: About, Pricing, Creators, Explore
3. **HomepageHero** — headline: "Ask Anything. Get the Best Answer on the Internet." (amber accent), subline about 3-minute articles, search form, example chips
4. **TrustStrip** — 3-column layout: "Real opinions. Clear verdict." (Reddit/X/Expert reviews) | "Triple fact-checked" (Gemini/Claude/Grok) | "Live data. Not training data." (Polymarket/Yahoo Finance/Google Trends)
5. **Featured** — 1 hero card left (2fr) + 2×2 small cards right (3fr), 540px height. The five articles are picked **on the server from the clock** (`lib/featured-rotation.ts`) and change every 6 hours with no admin action — see § Featured Rotation
6. **Trending Today** — exactly 3 dark-style cards (manual admin toggle, pool-based)
7. **Most Popular** — top 4 by `view_count` with rank badges
8. **RecentArticlesGrid** — 3 per row with category filter pills
9. **Footer**

Deduplicates article chains via `root_article_id`.

### Listing cards ship a projected shape, not whole rows

**Never pass an `ArticleRow` to a listing component.** Every card renders from `ArticleCardData` (`lib/article-card.ts`), resolved on the server by `toArticleCard()`.

The homepage query selects scalars plus `plan->>category` and `fact_check->>checks_performed` projections — it does **not** select `plan`, `fact_check` or `suggestion_chips` whole. `article` is still fetched (reading time needs the section text) but never leaves the server.

This matters because anything a client component receives is serialised into the RSC payload embedded in the initial HTML. The 200 full rows the homepage used to pass measured **5.77 MB**; the rendered homepage HTML is now **441 KB**.

Card components (`FeaturedSection`, `TrendingSection`, `PopularSection`, `RecentArticlesGrid`) share `typeLabel()` and `TYPE_LABELS` from `lib/article-card.ts` — do not re-declare a local label map.

---

## Database Access Rules — `lib/db-timeout.ts`

Added after the 14–15 Oct 2026 outages, when Postgres stopped answering while
PostgREST stayed up. Queries hung rather than failing, no page had a timeout, and
each request held a serverless function for the full 300s `maxDuration`. Crawlers
walking `/category/*` piled up stuck functions, so a slow database read as a dead site.

**Three rules. Breaking any one of them reintroduces the outage.**

### 1. Every page-path Supabase call is time-bounded
Use `withTimeout(work, DB_TIMEOUT_MS, label, fallback)` and `.abortSignal(dbSignal())`.
`DB_TIMEOUT_MS` is 4s for data, `AUTH_TIMEOUT_MS` 3s for `auth.getUser()`. A page must
never wait on the database longer than a reader would. Render degraded, stay up.

### 2. Listing queries never select `article`, `plan` or `fact_check` whole
Project the scalars out in SQL (`title:article->>title`,
`short_answer:article->executive_summary->>short_answer`, …) and build cards with
`toArticleCardFromProjection()`. Selecting `article` meant every homepage render
pulled every article's full body out of Postgres.

Consequence to know: `readingTime` is 0 from a projection, because it is computed
from the full body. Cards hide "x min read" when it is 0. Restoring it needs a stored
`reading_time` column — see the follow-up note in `scripts/add-performance-indexes.sql`.

### 3. Listing and detail reads go through `unstable_cache`
Homepage 60s, category 120s, article row 300s, sitemap 3600s. A traffic burst or a
crawler sweep then collapses onto one database read per window.

**Inside a cached function, throw on `error` — never return `null` or `[]`.**
`unstable_cache` stores whatever you return, so a failed query returned as empty
poisons the cache with a 404 (or an empty category) for the whole revalidate window.
This was a real bug caught in testing.

Pages also set `export const maxDuration = 20`, so nothing can pin a function for
five minutes. API routes keep their own longer limits — the generation pipeline
legitimately needs 300s.

**A database stall must not look like deleted content.** `app/article/[slug]/page.tsx`
returns `null` (→ 404) only when the article genuinely is not there; a timeout throws,
which surfaces as 5xx — the transient signal crawlers retry instead of de-indexing.

Verified against a genuinely dead database: homepage 200 in 4.1s, category 200 in
4.7s, article 5xx in 9.7s, about 200 in 4.5s. Before: all hung until the 300s kill.

**Re-verified 8 Nov 2026, during a second total Postgres stall** (PostgREST
answering in 150ms, every query hanging past 30s). Article pages were returning
**504 at exactly 20s** — their `maxDuration`. The article row was already cached
and wrapped, but three reads on the same path were not, and one of them ran on
every single article: the creator `profiles` lookup, which had **neither a
timeout nor an abort signal**. The two `auth.getUser()` calls on the private
gate, and the internal-link query (`abortSignal` but no `withTimeout`, the same
combination that failed to release the sitemap), had the same gap.

With all four bounded, article pages serve **200 in ~4.7s with the database
still dead** — fully rendered from the `unstable_cache` entry, just without the
author bio. The lesson is that one unbounded call is enough to pin the whole
function: `withTimeout` has to cover *every* read on the path, not the obvious
one. When adding any read to a page, bound it at the call site.

---

## Featured Rotation — `lib/featured-rotation.ts`

Featured used to be a manual `is_featured` toggle plus a client-side random hero.
The four small cards were always the four newest picks, so the block looked
identical for days at a time and only changed if someone opened the admin
dashboard. Readers saw the same five articles visit after visit.

The selection is now a pure function of `(pool, now)`:

- **Eligible pool** = every article with `is_featured` **plus** everything
  published in the last 14 days (`FEATURED_FRESH_WINDOW_MS`). New articles reach
  the homepage without anyone toggling anything; hand-picks stay in forever.
- **Rotation** — a 5-article window walks through one seeded shuffle of that
  pool, advancing every `FEATURED_ROTATION_MS` (6 hours, four changes a day).
  Walking a window rather than reshuffling each time means **consecutive windows
  share no articles at all**, and a full sweep covers the pool before the order
  is drawn again.

Three properties to preserve if you touch this:

1. **Deterministic.** Same `(pool, now)` → same five articles, in every region
   and on every render. The homepage is server-rendered behind a 60s cache; a
   non-deterministic pick would reshuffle under readers and give crawlers
   different HTML on every hit.
2. **Server-side.** `FeaturedSection` is a plain server component that renders
   what it is handed — no `'use client'`, no hooks, no `localStorage`. The links
   are in the initial HTML, so crawlers see a rotating set of internal links and
   there is no empty 540px placeholder before hydration.
3. **Recent Articles excludes only `shownIds`, never the whole pool.** The pool
   now contains every recent article; filtering all of it out of the Recent grid
   would empty that grid.

Rotation is time-derived, not stored, so there is nothing to migrate and no
write load — it costs zero database queries. `selectFeatured([])` returns
`{ hero: null }` and the section renders nothing.

## The sitemap must never be published empty — `app/sitemap.ts`

A truncated sitemap is not a degraded sitemap, it is a **wrong** one: it tells
Google the site has 16 pages. `revalidate = 3600` then serves that as the truth
for an hour, and because the route is also generated at build time, a deploy
that lands during a database stall bakes it in.

That happened on 8 Nov 2026. The build-failure fix from 3 Nov used
`withTimeout(query, DB_TIMEOUT_MS, …, { data: [] })`, so a stalled Postgres
returned **zero articles** and the deploy published a 16-URL sitemap for a site
with 293 published articles. Search Console reported "Server error (5xx)" and
pages dropping out of the index — the 5xx from the same outage, compounded by a
sitemap that no longer mentioned the articles.

The rule now:

- **Runtime: throw.** Next keeps serving the last good sitemap and retries on
  the next revalidate, so Google never sees the truncated version.
- **Build time only** (`process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD`):
  return the static entries so the deploy still succeeds — that is what the
  3 Nov fix was for — and let the hourly revalidate fill the articles back in.
- The sitemap gets `SITEMAP_DB_TIMEOUT_MS` (15s), not the 4s reader budget. It
  is a crawler endpoint; nobody is watching a blank screen, and completeness
  beats speed.

This is the same trap as the `unstable_cache` rule above — **an empty result
returned instead of thrown gets cached as fact** — just with Google as the
victim rather than a reader.

## SEO Canonicalisation — `lib/seo-canonical.ts`

One indexable URL per search intent. Three mechanisms, all reversible by editing that one file — **nothing here deletes an article row**:

| Mechanism | Effect | Used for |
|-----------|--------|----------|
| `SLUG_REDIRECTS` | Permanent redirect; link equity moves to the keeper | True duplicates (21 entries) |
| `NOINDEX_SLUGS` | Live and linkable, dropped from sitemap, served `robots: noindex, follow` | Reachable but shouldn't compete in search |
| `DEBRIS_PATTERNS` | Filtered from every listing and the sitemap, blocked at slug generation | Pipeline/model test artefacts |

Keeper selection rules, so future entries stay consistent:
- **R1** — an explicit editorial decision wins.
- **R2** — a `-N`-suffixed slug always loses to its unsuffixed twin (the suffix only exists because `generateUniqueSlug()` hit a collision).
- **R3** — otherwise the higher `view_count` wins.

Wired into five places:
- `app/article/[slug]/page.tsx` — `permanentRedirect()` before any DB work (in-memory lookup, zero cost on the common path); canonical tag points at the keeper; `robots: noindex, follow` for unlisted/non-indexable
- `app/sitemap.ts` — `isIndexableSlug()` filter
- `app/page.tsx` — `isHiddenFromListings()` filter
- `app/category/[slug]/page.tsx` — `LISTING_EXCLUDED_SLUGS` excluded in SQL, so pagination stays even
- `lib/slug.ts` — `cleanSlug()` strips test markers so debris slugs are never minted

Note: `permanentRedirect()` emits **308**, which Google treats as equivalent to 301 for canonicalisation.

---

## Admin System

Admin = authenticated user email matches `NEXT_PUBLIC_ADMIN_EMAIL`.

4 tabs: Overview, Articles, Costs, Feedback.

Per-article controls: Featured toggle, Trending toggle, Hero pin (one at a time), Hide, Delete, Drag-to-reorder, Category change, Regenerate, Hero image refresh, `card_summary` edit, Backfill.

**Permission model:**
- Admin only: delete, pin, visibility, update-type, reorder, regenerate, featured/trending toggles
- Owner or admin: replace-thumbnail, replace-image, set-primary-image, regenerate-images
- Authenticated: refine (creates a fork)
- Public: view, record view, feedback, fact-check, export

---

## Design System

- **Background:** warm cream/off-white (#FAFAF8)
- **Primary accent:** orange/amber (#BA7517 amber, #993C1D category text)
- **Feel:** Wirecutter meets The Verge — editorial, warm, opinionated
- **Verdict box:** trophy SVG in amber, grey background (#f0efed), italic serif text
- **Verified badge:** green shield. Label: "Verified" — NOT "Fact-checked"
- **Big statements:** amber `#FAEEDA`, quote SVG, `#633806` text
- **Pull quotes:** left-border italic style (visually distinct from big statements)

---

## Environment Variables

`.env.example` is the authoritative list — it carries every variable with a note on what breaks without it. Summary:

```
ANTHROPIC_API_KEY              # Haiku planning + Sonnet premium/fallback + editorial
GOOGLE_GEMINI_API_KEY          # Gemini Flash writing + blueprint + fact-check + social
BRAVE_SEARCH_API_KEY           # Web research + image search (paid plan)
OPENAI_API_KEY                 # GPT-4o-mini fact-check arbitration
PEXELS_API_KEY                 # Pexels image search (hero editorial)
UNSPLASH_ACCESS_KEY            # Unsplash image search (hero fallback)
SERPAPI_KEY                    # Google Trends data
STRIPE_WEBHOOK_SECRET          # Webhook signing secret (from Stripe Dashboard)
STRIPE_PRICE_STANDARD          # Stripe price ID for Standard tier ($12/month)
STRIPE_PRICE_PRO               # Stripe price ID for Pro tier ($29/month)
NEXT_PUBLIC_SUPABASE_URL       # https://obyywahmmkrpsimjbdua.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY  # Public key
SUPABASE_SERVICE_ROLE_KEY      # Server-side only — never in client code
NEXT_PUBLIC_ADMIN_EMAIL        # Admin user's email
NEXT_PUBLIC_ADMIN_USER_ID      # Admin user's Supabase UUID (used in useAdminMode hook)
ADMIN_USER_ID                  # Server-side admin user ID (lib/auth-check.ts)
ADMIN_EMAIL                    # Server-side admin email (lib/auth-check.ts)
STRIPE_SECRET_KEY              # Stripe API key (checkout errors without it)
NEXT_PUBLIC_POSTHOG_KEY        # PostHog analytics — unset disables analytics silently
NEXT_PUBLIC_POSTHOG_HOST       # PostHog host (default https://us.i.posthog.com)
TWITTER_API_KEY                # RESERVED — documented in research-orchestrator but nothing reads it yet
GEMINI_MAX_CONCURRENT=3        # Concurrent generation limit (in-memory)
CRON_SECRET                    # Vercel Cron auth — sent as `Authorization: Bearer` to /api/cron/* (set in Vercel)
DAILY_ARTICLE_VISIBILITY       # Optional: 'unlisted' turns the daily auto-article into a review queue (default: published)
DAILY_ARTICLE_MONTHLY_BUDGET   # Optional: $ ceiling for daily auto-articles/month — cron skips once month-to-date est. spend hits it (default: 5)
REDDIT_NATIVE_API              # Optional: 'off' disables Reddit native comment fetching (default: on)
```

---

## Rate Limiting

- Create: 10/hour per user ID or IP | Refine: 20/hour | Plan preview: 20/hour per user
- Stored in Supabase `rate_limits` table (not in-memory — serverless safe)
- Tier-based article allowance: Free 3/month, Standard 15/month, Pro 60/month (checked in create route, admin bypasses)

---

## Cost Controls

- `api_usage_log` table logs every API call with token counts
- `MODEL_PRICING` in `lib/api-usage.ts` for per-model cost rates. **A missing entry silently costs a call at $0** — from Aug–Oct 2026 there was no `claude-haiku-4-5-*` row, so ~75% of Anthropic spend logged as free and the cron's monthly budget guard (which sums `articles.total_cost`) was blind to it. Resolution is exact match, then longest prefix, so dated IDs resolve; an unknown model now logs a warning. Add the price row whenever you bump a model in `lib/models.ts`.
- Duplicate call guard: same article ID + call type blocked within 5 minutes (in-memory)
- Query caching: checks for similar existing articles before generating
- Concurrency limiter: GEMINI_MAX_CONCURRENT=3 (in-memory)
- Fallback monitoring in admin Costs tab: Gemini vs Sonnet split, fallback rate %, amber alert when >5%

---

## Article Creation Flow (verified in `app/api/articles/create/route.ts`)

1. Rate limit check
2. Query cache check (similar existing articles)
3. Auth check (determines visibility default)
4. Background work via `after()`:
   - Plan article (Haiku)
   - Run research (parallel: Brave + Reddit + live data)
   - **If anonymous:** build research preview, pause at `awaiting_auth`
   - **If authenticated:** run full `runWritePipeline()`
5. Auto-cleanup: articles stuck in `generating` >10min → error, `awaiting_auth` >24h → expired
6. Profile preferences merged into generation options (location, currency, language)

---

## Mandatory Process Rules

### 1. Documentation Updates
When any feature ships, update BUILD.md immediately. When the plan changes, update PLAN.md. When a non-trivial decision is made, append it to DECISIONS.md. CLAUDE.md only changes when the tech stack, pipeline, or architecture changes. OVERVIEW.md and STRATEGY.md change only when product positioning or growth strategy shifts.

### 2. Session Start
At the start of every session, read CLAUDE.md, BUILD.md, PLAN.md, OVERVIEW.md, and STRATEGY.md before doing anything. Verify your understanding of the current state matches what's documented.

**The canonical doc set is exactly 8 files in the repo root:** CLAUDE.md, BUILD.md, PLAN.md, ROADMAP.md, DECISIONS.md, OVERVIEW.md, STRATEGY.md, README.md. (ROADMAP.md added Oct 2026 — the next big architectural change; PLAN.md stays the near-term backlog.) If you encounter any other markdown file in the root, flag it — it is either drift or a working draft that should be moved to `docs/drafts/` or deleted.

Outside the root: `docs/` holds generated reference material (e.g. `docs/WRITING-PROMPTS-REFERENCE.md`, a read-only extraction of every prompt in the pipeline) and `docs/drafts/` holds working briefs. Neither is canonical — if a fact in `docs/` disagrees with the code, the code wins.

### 3. Autonomous Execution
When the founder gives a clear, detailed brief: execute it fully without stopping to ask questions. When the brief is ambiguous or high-risk: use investigate-plan-approve-code.

### 4. Proactive Engineering
If you see a bug while working on something else, note it. Don't fix it silently (scope creep) but don't ignore it either. Flag it clearly: "Found while working on X: [bug description]. Want me to fix it?"

### 5. Deployment
Never push directly to main without confirmation. Always verify the build succeeds locally before committing. Test API routes with actual data when possible.

### 6. Code Quality
No placeholder implementations. No "TODO: implement later" unless explicitly agreed. No unused imports or dead code. Preserve existing patterns — don't refactor code you weren't asked to touch.

### 7. Page-Specific Fixes — Always Link
Whenever a fix or change targets a specific page (homepage, /about, /how-it-works, /pricing, /article/[slug], /admin, etc.), end the response with a direct live link to that page so the founder can click through and verify immediately. Format: `https://unpacked.fyi/<path>` on its own line at the end of the summary. For multi-page changes, list each affected page. For changes that aren't user-visible (pipeline internals, prompts, types) no link is needed.

---

See BUILD.md for current feature state. See PLAN.md for the forward build plan.
