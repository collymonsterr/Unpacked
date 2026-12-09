import type { PlanEntity, ArticleContent, ArticleType, ImageDensity, ProductCard, ImageSection, ImageAttribution } from '@/types/article'
import { routeImageRequest, filterImageCandidates, isUnusableImageHost, type ImageCandidate, type ImageSource } from '@/lib/image-router'
import { searchPexels } from '@/lib/pexels'
import { searchUnsplash } from '@/lib/unsplash'
import { searchGoogleImages } from '@/lib/google-images'
import { selectRelevantImages } from '@/lib/image-selector'
import { rehostImage, type RehostKind } from '@/lib/image-storage'
import { withTimeout, dbSignal, DB_TIMEOUT_MS } from '@/lib/db-timeout'
import { MODELS } from '@/lib/models'

interface BraveImageResult {
  properties: { url: string }
  thumbnail: { src: string; width?: number; height?: number }
  title?: string
  width?: number
  height?: number
}

const REJECTED_PATTERNS = /\.svg|\.gif|favicon|icon|logo|pixel|tracking|badge|sprite|placeholder|avatar|profile|thumbs\.redditmedia|external-preview\.redd\.it|preview\.redd\.it|ytimg\.com|youtube\.com\/vi|i\.ytimg|img\.youtube|maxresdefault|hqdefault|mqdefault|sddefault|banner|screenshot|webpage|thumbnail|clipart|cartoon|illustration|vector|stock|watermark|shutterstock|istockphoto|gettyimages|dreamstime|depositphotos|123rf|fotolia|alamy/i

const SMALL_IMAGE_PATTERNS = /\/thumb\/|\/small\/|\/s\/|_thumb\.|_small\.|_icon\.|_mini\.|\/64\/|\/96\/|\/128\/|\/150\/|\/100x|\/120x|\/150x|\/160x|\/200x|w_150|w_200|h_150|h_200|size=small|size=thumb/i

// Reject images that are likely infographics, charts with text, or text-heavy images
const TEXT_IMAGE_PATTERNS = /infographic|chart|diagram|template|checklist|worksheet|printable|slide|presentation|powerpoint|canva\.com|venngage|piktochart|visme|lucidchart/i

// Official/reputable product image sources — these get priority
const PREFERRED_HOSTNAMES = new Set([
  'images-na.ssl-images-amazon.com', 'm.media-amazon.com',
  'store.storeimages.cdn-apple.com', 'image-us.samsung.com',
  'pisces.bbystatic.com', // Best Buy
  'i5.walmartimages.com',
  'cdn.shopify.com',
  'static.bhphoto.com',
  'images.unsplash.com', // Unsplash — high quality stock
  'plus.unsplash.com',
])

function filterAndRankBraveResults(results: BraveImageResult[], allowDuplicateHosts = false): BraveImageResult[] {
  const seen = new Set<string>()
  const preferred: BraveImageResult[] = []
  const others: BraveImageResult[] = []

  for (const r of results) {
    const url = r.properties?.url
    if (!url) continue
    if (isUnusableImageHost(url)) continue
    if (REJECTED_PATTERNS.test(url)) continue
    if (SMALL_IMAGE_PATTERNS.test(url)) continue
    if (TEXT_IMAGE_PATTERNS.test(url)) continue
    if (url.length < 30) continue

    // Skip tiny images based on metadata
    if (r.width && r.width < 400) continue
    if (r.height && r.height < 300) continue

    // Skip images with comparison/infographic titles
    const title = (r.title || '').toLowerCase()
    if (title.includes(' vs ') || title.includes('comparison') || title.includes('infographic')) continue

    // Deduplicate by hostname (unless allowing duplicates for product searches)
    let hostname: string
    try {
      hostname = new URL(url).hostname
      if (!allowDuplicateHosts) {
        if (seen.has(hostname)) continue
      }
      // Always deduplicate exact URLs
      if (seen.has(url)) continue
      seen.add(hostname)
      seen.add(url)
    } catch {
      continue
    }

    // Sort into preferred vs others
    if (PREFERRED_HOSTNAMES.has(hostname)) {
      preferred.push(r)
    } else {
      others.push(r)
    }
  }

  // Preferred sources first, then the rest
  return [...preferred, ...others]
}

function filterAndRankImageUrls(results: BraveImageResult[], allowDuplicateHosts = false): string[] {
  return filterAndRankBraveResults(results, allowDuplicateHosts).map(r => r.properties.url)
}

/** Brave results as ImageCandidates, carrying Brave's own thumbnail for the vision check. */
function braveToCandidates(results: BraveImageResult[], alt: string): ImageCandidate[] {
  return results.map(r => ({
    url: r.properties.url,
    thumbnail: r.thumbnail?.src || r.properties.url,
    source: 'brave' as const,
    alt: r.title || alt,
    width: 0, // Brave doesn't reliably return dimensions
    height: 0,
  }))
}

/**
 * Let the vision model keep only the candidates that really show `subject`,
 * then copy them into our storage. Returns up to `max` stable URLs.
 *
 * Two rules from the Dec 2026 image audit:
 * - If the model rejects every candidate, return nothing. No image beats a
 *   wrong image; the renderers already hide empty image slots.
 * - Never publish a link to someone else's server. If a chosen image can't be
 *   copied, try the next accepted one. Hotlinked images were the main source
 *   of broken pictures on live articles.
 */
async function chooseAndRehost(
  candidates: ImageCandidate[],
  subject: string,
  opts: { articleTitle?: string; max: number; articleId?: string; kind: RehostKind },
): Promise<Array<{ url: string; sourceUrl: string; candidate: ImageCandidate }>> {
  if (candidates.length === 0) return []
  // Ask for a few spares so a failed copy doesn't cost the slot.
  const accepted = await selectRelevantImages(candidates, subject, {
    articleTitle: opts.articleTitle,
    max: opts.max + 2,
    articleId: opts.articleId,
  })

  const out: Array<{ url: string; sourceUrl: string; candidate: ImageCandidate }> = []
  for (const c of accepted) {
    if (out.length >= opts.max) break
    if (!opts.articleId) {
      // No article to file it under (never the case in the pipeline): keep the source.
      out.push({ url: c.url, sourceUrl: c.url, candidate: c })
      continue
    }
    const rehosted = await rehostImage(c.url, opts.articleId, opts.kind)
    if (rehosted) out.push({ url: rehosted, sourceUrl: c.url, candidate: c })
    else console.warn(`[images] Could not copy ${c.url.slice(0, 60)} — trying next accepted image`)
  }
  return out
}

async function searchBraveImages(query: string, count = 20): Promise<BraveImageResult[]> {
  const apiKey = process.env.BRAVE_SEARCH_API_KEY
  if (!apiKey) return []

  try {
    const url = new URL('https://api.search.brave.com/res/v1/images/search')
    url.searchParams.set('q', query)
    url.searchParams.set('count', String(count))
    url.searchParams.set('safesearch', 'strict')

    const res = await fetch(url.toString(), {
      headers: {
        'Accept': 'application/json',
        'X-Subscription-Token': apiKey,
      },
    })
    if (!res.ok) return []

    const data = await res.json()
    return data.results ?? []
  } catch {
    return []
  }
}

async function fetchProductImages(
  searchQuery: string,
  maxImages: number,
  subject: string,
  articleTitle: string,
  articleId?: string,
): Promise<string[]> {
  const candidates: ImageCandidate[] = []
  const seen = new Set<string>()
  const add = (c: ImageCandidate) => {
    if (c.url && !seen.has(c.url)) { seen.add(c.url); candidates.push(c) }
  }

  // Google Images first — best index for specific, named products.
  const googleCandidates = await searchGoogleImages(searchQuery, { count: 10 })
  for (const c of filterImageCandidates(googleCandidates, 'product')) add(c)

  // Supplement with Brave if Google didn't return a healthy pool.
  if (candidates.length < 6) {
    const braveResults = filterAndRankBraveResults(await searchBraveImages(searchQuery, 20), true)
    for (const c of braveToCandidates(braveResults, searchQuery)) add(c)
  }

  // Every product image is checked against the product, not just the first.
  const chosen = await chooseAndRehost(candidates, subject, {
    articleTitle, max: maxImages, articleId, kind: 'product',
  })
  return chosen.map(c => c.url)
}

/**
 * Gallery size per product card. Capped at 3: three checked photos of the
 * right product beat five where two are wrong, and every extra slot is another
 * chance for an off-topic result.
 */
function getImageCount(_articleType: ArticleType, productType?: string): number {
  if (productType === 'software') return 1
  if (productType === 'service') return 1
  return 3
}

/**
 * Shorten a long article title into a focused image search query.
 * Keeps the essential topic words (especially proper nouns and key subjects)
 * while stripping generic article framing words.
 */
function shortenTitle(title: string): string {
  // Remove generic subtitle suffixes (after colon/pipe) BUT only if the first
  // part is substantial enough on its own (> 20 chars). Otherwise keep the full title
  // because the key subject might be after the colon (e.g. "Holiday in Dubai: The Ultimate Itinerary")
  let short = title
  const colonIdx = title.search(/[:|]/)
  if (colonIdx > 20) {
    short = title.substring(0, colonIdx).trim()
  }

  // Remove generic article framing words (but keep proper nouns, numbers, product names)
  short = short
    .replace(/^(the |a |an |your |our )/i, '')
    .replace(/\b(complete|ultimate|comprehensive|definitive|real|actual|hidden|true)\b/gi, '')
    .replace(/\b(guide|review|comparison|roundup|breakdown|overview|recommendations?|analysis|assessment)\b/gi, '')
    // Strip trailing context phrases like "for large apartments and houses", "when traditional advice doesn't"
    .replace(/\b(for|when|that|if|in|on|at)\b\s+.{0,40}$/i, '')
    .replace(/[&]/g, 'and')
    .replace(/\s+/g, ' ')
    .replace(/^\W+/, '') // Remove leading non-word chars (dashes, etc.)
    .trim()

  // If still too long, take first 10 words
  const words = short.split(' ')
  if (words.length > 10) {
    short = words.slice(0, 10).join(' ')
  }

  // Safety: if we stripped too much, fall back to original title (first 10 words)
  if (short.length < 8) {
    short = title.replace(/\s+/g, ' ').trim().split(' ').slice(0, 10).join(' ')
  }

  return short
}

/**
 * Search for a high-quality thumbnail representing the article topic.
 * Shortens the title to get more relevant image results from Brave.
 *
 * Pass `excludeUrls` to avoid repeating images the user has already seen.
 * Each call with excludeUrls uses a different search angle to maximise variety.
 */
/**
 * Generate a hero image search query using Claude Haiku.
 * Smart, context-aware — replaces the old hardcoded keyword matching.
 * Falls back to shortenTitle() if the API call fails.
 */
async function generateHeroQuery(
  title: string,
  summary: string,
  articleId?: string
): Promise<string> {
  try {
    const { createAnthropic } = await import('@/lib/anthropic-client')
    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) return shortenTitle(title)

    const anthropic = createAnthropic({ apiKey, maxRetries: 2, timeout: 10_000 })
    const model = MODELS.haiku

    const message = await anthropic.messages.create({
      model,
      max_tokens: 50,
      messages: [{
        role: 'user',
        content: `You are helping find a hero image for an editorial article. Given the article title and summary, return a single search query of 3-5 words that would find a strong, relevant, editorial-quality photograph.

Rules:
- Return ONLY the search query, nothing else
- If the title contains a specific named product, tool, person, or brand, the search query MUST lead with that name. "OpenClaw AI developer" not "developer coding terminal". Specific names first, generic descriptions only as a last resort.
- Focus on the most visually concrete aspect of the topic
- For products: use the actual product or brand name
- For people: use the person's name + context
- For concepts: find the most visual representation
- Never return generic terms like "technology" or "business" alone

Title: ${title}
Summary: ${summary.slice(0, 200)}

Search query:`,
      }],
    })

    // Log the API call
    try {
      const { getSupabaseAdmin } = await import('@/lib/supabase')
      const db = getSupabaseAdmin()
      await db.from('api_usage_log').insert({
        call_type: 'hero_query',
        model,
        input_tokens: message.usage?.input_tokens ?? 0,
        output_tokens: message.usage?.output_tokens ?? 0,
        article_id: articleId ?? null,
      })
    } catch {
      // Non-critical
    }

    const query = message.content.find(b => b.type === 'text')?.text?.trim() ?? ''
    if (query.length >= 3 && query.length <= 60) {
      console.log(`[hero-query] Haiku generated: "${query}" for "${title.slice(0, 40)}..."`)
      return query
    }

    console.warn(`[hero-query] Haiku returned invalid query: "${query}" — falling back to title`)
    return shortenTitle(title)
  } catch (err) {
    console.warn(`[hero-query] Haiku failed: ${(err as Error).message} — falling back to title`)
    return shortenTitle(title)
  }
}

/**
 * Fetch candidates from a specific image source.
 * Converts Brave results into ImageCandidate format for unified handling.
 */
async function fetchFromSource(
  source: ImageSource,
  query: string,
  count: number,
): Promise<ImageCandidate[]> {
  switch (source) {
    case 'google':
      return searchGoogleImages(query, { count })
    case 'pexels':
      return searchPexels(query, { perPage: count, orientation: 'landscape' })
    case 'unsplash':
      return searchUnsplash(query, { perPage: count, orientation: 'landscape' })
    case 'brave': {
      const results = filterAndRankBraveResults(await searchBraveImages(query, 20))
      return braveToCandidates(results.slice(0, count), query)
    }
    default:
      return []
  }
}

/**
 * Routed hero image search — tries sources in priority order based on article type.
 * Returns ImageCandidates with attribution for Pexels/Unsplash.
 */
async function resolveHeroCandidates(
  title: string,
  articleType: ArticleType,
  excludeUrls?: string[],
  heroImageQuery?: string,
  summary?: string,
  articleId?: string,
  style?: 'editorial_photo' | 'news_photo' | 'product_photo' | 'abstract',
): Promise<ImageCandidate[]> {
  // Subject-led query from the planner (already name-led + de-metaphorized) —
  // the literal thing a human would type into Google Images.
  const baseQuery = heroImageQuery || await generateHeroQuery(title, summary ?? '', articleId)
  const isReplacing = excludeUrls && excludeUrls.length > 0

  // For replace requests, add a suffix for variety
  const suffixes = ['', 'photo', 'editorial', 'photography', 'image', 'press photo']
  const angleIndex = isReplacing ? (excludeUrls?.length ?? 0) % suffixes.length : 0
  const suffix = suffixes[angleIndex]
  const query = suffix ? `${baseQuery} ${suffix}` : baseQuery

  const excludeSet = new Set(excludeUrls ?? [])

  // Get source priority from the router (Google first)
  const sources = routeImageRequest({
    query,
    purpose: 'hero',
    articleType,
    style,
  })

  let candidates: ImageCandidate[] = []

  // Try sources in priority order until we have a healthy pool for selection.
  for (const source of sources) {
    if (candidates.length >= 8) break
    const needed = 8 - candidates.length
    const results = await fetchFromSource(source, query, needed + 2) // fetch extra to allow filtering
    const filtered = filterImageCandidates(results, 'hero')
      .filter(c => !excludeSet.has(c.url))
    candidates.push(...filtered)
    if (filtered.length > 0) {
      console.log(`[hero-images] ${source}: found ${filtered.length} candidates for "${query.slice(0, 40)}"`)
    }
  }

  return candidates
}

/**
 * Legacy-compatible resolveHeroImageUrls — returns just URLs.
 * Used by replace-thumbnail and other endpoints that don't need attribution.
 */
async function resolveHeroImageUrls(
  title: string,
  excludeUrls?: string[],
  heroImageQuery?: string,
  summary?: string,
  articleId?: string,
): Promise<string[]> {
  // Fall back to Brave-only for legacy callers (replace-thumbnail etc.)
  const apiKey = process.env.BRAVE_SEARCH_API_KEY
  if (!apiKey) return []

  const baseQuery = heroImageQuery || await generateHeroQuery(title, summary ?? '', articleId)
  const isReplacing = excludeUrls && excludeUrls.length > 0

  const suffixes = ['', 'photo', 'editorial', 'photography', 'image', 'press photo', 'high resolution', 'closeup']
  const angleIndex = isReplacing ? (excludeUrls?.length ?? 0) % suffixes.length : 0
  const suffix = suffixes[angleIndex]
  const query = suffix ? `${baseQuery} ${suffix}` : baseQuery

  const excludeSet = new Set(excludeUrls ?? [])

  try {
    const url = new URL('https://api.search.brave.com/res/v1/images/search')
    url.searchParams.set('q', query)
    url.searchParams.set('count', '20')
    url.searchParams.set('safesearch', 'strict')

    const res = await fetch(url.toString(), {
      headers: {
        'Accept': 'application/json',
        'X-Subscription-Token': apiKey,
      },
    })
    if (!res.ok) return []

    const data = await res.json()
    const results: BraveImageResult[] = data.results ?? []
    return filterAndRankImageUrls(results).filter((u) => !excludeSet.has(u))
  } catch {
    return []
  }
}

export interface HeroImageResult {
  url: string | null
  attribution?: ImageAttribution | null
  /** The web address the hero was copied from — stored so later articles don't reuse it. */
  sourceUrl?: string | null
}

const HERO_REUSE_WINDOW_DAYS = 30

/**
 * Source URLs of heroes used in the last 30 days, so two articles don't share
 * the same photo (seen in the Dec 2026 audit: GPT-6 Cyber and Mistral carried
 * the identical stock shot). Reads `generation_options`, which is small, never
 * the wide `article` column. Bounded: on a slow database it returns [] and the
 * hero is chosen without the check.
 */
async function recentHeroSourceUrls(): Promise<string[]> {
  try {
    const { getSupabaseAdmin } = await import('@/lib/supabase')
    const db = getSupabaseAdmin()
    const since = new Date(Date.now() - HERO_REUSE_WINDOW_DAYS * 86_400_000).toISOString()
    const query = db.from('articles')
      .select('hero_source_url:generation_options->>hero_source_url')
      .gte('created_at', since)
      .not('generation_options->>hero_source_url', 'is', null)
      .limit(500)
      .abortSignal(dbSignal())
      .then(({ data }) =>
        ((data ?? []) as Array<{ hero_source_url: string | null }>)
          .map(r => r.hero_source_url)
          .filter((u): u is string => !!u),
      )
    return await withTimeout(query, DB_TIMEOUT_MS, 'recent hero source urls', [] as string[])
  } catch {
    return []
  }
}

/**
 * Fetch a single hero image using the routed pipeline.
 * Returns the URL and attribution (if from Pexels/Unsplash), or `url: null`
 * when nothing found genuinely shows the subject.
 */
export async function fetchHeroImage(
  title: string,
  articleType: ArticleType,
  excludeUrls?: string[],
  heroImageQuery?: string,
  summary?: string,
  articleId?: string,
  style?: 'editorial_photo' | 'news_photo' | 'product_photo' | 'abstract',
): Promise<HeroImageResult> {
  const recent = await recentHeroSourceUrls()
  const recentSet = new Set(recent)
  const candidates = (await resolveHeroCandidates(
    title, articleType, excludeUrls, heroImageQuery, summary, articleId, style,
  )).filter(c => !recentSet.has(c.url))
  if (candidates.length === 0) return { url: null }

  // The vision model keeps only candidates that show the article's subject;
  // if none do, the article gets no photo hero rather than a wrong one.
  const subject = heroImageQuery || shortenTitle(title)
  const [chosen] = await chooseAndRehost(candidates, subject, {
    articleTitle: title, max: 1, articleId, kind: 'hero',
  })
  if (!chosen) return { url: null }

  return {
    url: chosen.url,
    attribution: chosen.candidate.attribution ?? null,
    sourceUrl: chosen.sourceUrl,
  }
}

export async function fetchThumbnailImage(
  title: string,
  articleType: ArticleType,
  excludeUrls?: string[],
  heroImageQuery?: string,
  summary?: string,
  articleId?: string
): Promise<string | null> {
  // Use the routed pipeline
  const result = await fetchHeroImage(title, articleType, excludeUrls, heroImageQuery, summary, articleId)
  console.log('[thumbnail] Search result:', result.url ? `found (${result.attribution?.source_name ?? 'brave'})` : 'none')
  return result.url
}

/**
 * Fetch multiple thumbnail image candidates using the routed pipeline.
 * Returns up to `count` URLs after filtering and excluding seen URLs.
 */
export async function fetchMultipleThumbnailImages(
  title: string,
  articleType: ArticleType,
  excludeUrls?: string[],
  heroImageQuery?: string,
  count: number = 4,
  summary?: string,
  articleId?: string
): Promise<string[]> {
  const candidates = await resolveHeroCandidates(
    title, articleType, excludeUrls, heroImageQuery, summary, articleId,
  )
  console.log('[thumbnail-multi] Found', candidates.length, 'candidates, returning', Math.min(candidates.length, count))
  return candidates.slice(0, count).map(c => c.url)
}

/**
 * Returns a search hint based on product type to improve image relevance.
 * e.g. "motorcycle" for a physical product named "Kawasaki ZX-10R"
 */
function getProductTypeHint(productType?: string): string {
  switch (productType) {
    case 'software': return 'app screenshot logo'
    case 'service': return 'official website'
    case 'place': return 'photo'
    default: return 'official product photo'
  }
}

/**
 * Resolve a single editorial-section image: search via the router (Google
 * first), let the vision model check the results against the article, then
 * copy the winner to our storage. Returns a stable URL, or null when nothing
 * found genuinely shows the subject.
 */
async function resolveSectionImage(
  query: string,
  articleType: ArticleType,
  articleTitle: string,
  articleId?: string,
): Promise<string | null> {
  const sources = routeImageRequest({ query, purpose: 'editorial_section', articleType })
  const candidates: ImageCandidate[] = []
  for (const source of sources) {
    if (candidates.length >= 6) break
    const found = await fetchFromSource(source, query, 8)
    candidates.push(...filterImageCandidates(found, 'editorial_section'))
  }
  const [chosen] = await chooseAndRehost(candidates, query, {
    articleTitle, max: 1, articleId, kind: 'section',
  })
  return chosen?.url ?? null
}

export async function enrichArticleWithImages(
  article: ArticleContent,
  entities: PlanEntity[],
  imageDensity?: ImageDensity,
  articleId?: string,
): Promise<ArticleContent> {
  const skipProductImages = imageDensity === 'none'
  const articleTitle = article.title ?? ''

  // Build entity -> search_query map
  const entityMap = new Map(entities.map((e) => [e.name.toLowerCase(), e.search_query]))

  // Find all product cards (skip if image_density is "none")
  const productCards = skipProductImages
    ? []
    : article.sections.filter((s): s is ProductCard => s.type === 'product_card')

  // Fetch images in parallel — image count varies per product type
  const imageResults = await Promise.all(
    productCards.map(async (card) => {
      const maxImages = getImageCount(article.article_type, card.product_type)
      const planQuery = entityMap.get(card.entity_name.toLowerCase())
      // What the photo must show, judged by the vision check.
      const subject = planQuery || card.entity_name
      // Build a search query that includes the product type for better relevance
      const typeHint = getProductTypeHint(card.product_type)
      const baseQuery = planQuery
        ? (typeHint && !planQuery.toLowerCase().includes(typeHint.toLowerCase())
          ? `${planQuery} ${typeHint}`
          : planQuery)
        : `${card.entity_name} ${typeHint || 'product photo'}`
      console.log(`[images] Searching for "${card.entity_name}": "${baseQuery}" (max: ${maxImages})`)
      let imageUrls = await fetchProductImages(baseQuery, maxImages, subject, articleTitle, articleId)
      // One retry with the bare name if nothing passed the check.
      if (imageUrls.length === 0 && baseQuery !== card.entity_name) {
        console.log(`[images] Retry for "${card.entity_name}" with the bare name`)
        imageUrls = await fetchProductImages(card.entity_name, maxImages, subject, articleTitle, articleId)
      }
      return { entity_name: card.entity_name, imageUrls }
    })
  )

  // Build name -> urls map
  const imageMap = new Map(imageResults.map((r) => [r.entity_name, r.imageUrls]))

  // Find all image_section entries and fetch their images in parallel.
  // These come from the writer, which is told to name a photographable subject.
  const imageSections = article.sections
    .map((s, idx) => ({ section: s, idx }))
    .filter((x): x is { section: ImageSection; idx: number } => x.section.type === 'image_section')

  const imageSectionResults = await Promise.all(
    imageSections.map(async ({ section, idx }) => {
      const enrichedImages = await Promise.all(
        section.images.map(async (img) => {
          // Skip images that already have a URL (e.g. user-uploaded) or have no search query
          if (!img.search_query || img.image_url) return img
          // Google-first search → vision check → copy to our storage.
          const imageUrl = await resolveSectionImage(
            img.search_query,
            article.article_type as ArticleType,
            articleTitle,
            articleId,
          )
          return { ...img, image_url: imageUrl }
        })
      )
      return { idx, enrichedImages }
    })
  )

  // Build index -> enriched images map
  const imageSectionMap = new Map(imageSectionResults.map((r) => [r.idx, r.enrichedImages]))

  // Merge image URLs into sections
  const enrichedSections = article.sections.map((section, idx) => {
    if (section.type === 'product_card') {
      const urls = imageMap.get(section.entity_name) ?? []
      return {
        ...section,
        image_url: urls[0] ?? null,
        image_urls: urls,
      }
    }
    if (section.type === 'image_section' && imageSectionMap.has(idx)) {
      return {
        ...section,
        images: imageSectionMap.get(idx)!,
      }
    }
    return section
  })

  // ── News/analysis: add photos of the people, companies and places named ──
  // These articles used to get 2–3 extra images searched by SECTION HEADING
  // ("What to Watch Next editorial photography"), which returned unrelated
  // stock photos — the single biggest source of wrong images in the Dec 2026
  // audit. Now an extra image is only searched for a named entity from the
  // plan, and only kept if the vision check confirms it shows that entity.
  // Product articles no longer get a title-based filler image at all.
  const isNewsArticle = ['news_analysis', 'breaking_news', 'trend_analysis', 'deep_dive'].includes(article.article_type)
  if (isNewsArticle) {
    const existingEditorial = enrichedSections.filter(s => s.type === 'image_section').length
    const minEditorial = article.article_type === 'breaking_news' ? 1 : 2
    const needed = Math.min(minEditorial - existingEditorial, entities.length)

    if (needed > 0) {
      const contentSections = enrichedSections
        .map((s, idx) => ({ s, idx }))
        .filter(x => x.s.type === 'content_section')

      // Pick sections evenly spread through the article
      const step = Math.max(1, Math.floor(contentSections.length / (needed + 1)))
      const slots: number[] = []
      for (let i = step; i < contentSections.length && slots.length < needed; i += step) {
        slots.push(contentSections[i].idx)
      }

      const picks = entities.filter(e => e.search_query || e.name).slice(0, slots.length)
      const injected = await Promise.all(
        picks.map(async (entity, n) => {
          const searchQuery = entity.search_query || entity.name
          const imageUrl = await resolveSectionImage(
            searchQuery,
            article.article_type as ArticleType,
            articleTitle,
            articleId,
          )
          if (!imageUrl) return null
          return {
            insertAfter: slots[n],
            section: {
              type: 'image_section' as const,
              heading: '',
              images: [{ search_query: searchQuery, caption: entity.name, image_url: imageUrl }],
              layout: 'single' as const,
            },
          }
        })
      )

      // Insert in reverse order so indices don't shift
      const valid = injected.filter(Boolean) as { insertAfter: number; section: typeof enrichedSections[0] }[]
      valid.sort((a, b) => b.insertAfter - a.insertAfter)
      for (const { insertAfter, section } of valid) {
        enrichedSections.splice(insertAfter + 1, 0, section as unknown as typeof enrichedSections[0])
        console.log(`[images] Injected entity image after section ${insertAfter}`)
      }
    }
  }

  // Logging
  const productCardsWithImages = enrichedSections
    .filter(s => s.type === 'product_card')
    .filter(s => ((s as unknown as ProductCard).image_urls?.length ?? 0) > 0)
  const editorialFilled = enrichedSections
    .filter((s): s is ImageSection => s.type === 'image_section')
    .filter(s => s.images.some(img => img.image_url)).length
  const totalProducts = enrichedSections.filter(s => s.type === 'product_card').length
  console.log(`[images] Article "${article.title?.slice(0, 40)}": ${productCardsWithImages.length}/${totalProducts} product cards with images, ${editorialFilled} editorial images`)

  return { ...article, sections: enrichedSections }
}
