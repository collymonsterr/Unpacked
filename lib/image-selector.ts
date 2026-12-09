/**
 * Vision-based image selection.
 *
 * Replicates the final step a human takes when sourcing an image: after
 * Google Images returns a grid of candidates, a person visually scans them,
 * keeps the ones that really show the subject, and walks away if none do.
 * We do the same with a vision model (Claude Haiku, `MODELS.haiku`), judging
 * each candidate against the article as well as the search words.
 *
 * Thumbnails (not full-res originals) are sent to the model — they're small,
 * fast, reliably fetchable (Google CDN), and cheaper to process.
 */

import type AnthropicSDK from '@anthropic-ai/sdk'
import type { ImageCandidate } from '@/lib/image-router'
import { MODELS } from '@/lib/models'

const HAIKU_MODEL = MODELS.haiku
const MAX_CANDIDATES = 10

/**
 * The model's verdict: the 1-based numbers of the candidates that genuinely
 * show the subject, best first. An empty list means "none of these are right".
 */
interface SelectionResult {
  matches: number[]
  reason?: string
}

function buildInstruction(
  subject: string,
  articleTitle: string | undefined,
  n: number,
  max: number,
): string {
  return `You are a strict senior photo editor at a serious publication, checking whether search results are usable in an article.

Article title: ${articleTitle || '(not given)'}
This image slot must show: ${subject}

Below are ${n} candidate images, numbered 1 to ${n}.

An image is ACCEPTABLE only if ALL of these are true:
- It clearly shows the subject above. If the subject names a specific product, model, person, team, place, building or company, the image must show THAT exact one, not a lookalike, a competitor, or a generic stand-in.
- A reader of this article would immediately see why it is there.
- It is a real photograph (or, for software, a screenshot of that exact software).
- It is not mostly text, an advert, a banner, a poster, a logo on its own, a meme, a collage, an infographic or a chart.
- It does not merely match a word in the subject (for example the word "honest" spelled out, or a random person for "the case against him").

Being off-topic is worse than having no image. If none are acceptable, say so.

Respond with ONLY a JSON object, no prose:
{"matches": [<up to ${max} acceptable image numbers, best first; [] if none>], "reason": "<short reason>"}`
}

function parseSelection(text: string, n: number): SelectionResult | null {
  if (!text) return null
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0]) as { matches?: unknown; index?: unknown; reason?: unknown }
    const reason = typeof parsed.reason === 'string' ? parsed.reason : undefined
    const raw = Array.isArray(parsed.matches)
      ? parsed.matches
      : parsed.index !== undefined ? [parsed.index] : null
    if (!raw) return null
    const seen = new Set<number>()
    const matches: number[] = []
    for (const v of raw) {
      const idx = Number(v)
      if (Number.isInteger(idx) && idx >= 1 && idx <= n && !seen.has(idx)) {
        seen.add(idx)
        matches.push(idx)
      }
    }
    return { matches, reason }
  } catch {
    return null
  }
}

async function logUsage(
  model: string,
  inputTokens: number,
  outputTokens: number,
  articleId?: string,
): Promise<void> {
  try {
    const { getSupabaseAdmin } = await import('@/lib/supabase')
    const db = getSupabaseAdmin()
    await db.from('api_usage_log').insert({
      call_type: 'image_selection',
      model,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      article_id: articleId ?? null,
    })
  } catch {
    // Non-critical.
  }
}

async function selectWithHaiku(
  thumbs: string[],
  subject: string,
  articleTitle: string | undefined,
  max: number,
  articleId?: string,
): Promise<SelectionResult | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return null

  // Vision requests don't fall back (the wrapper rethrows image-bearing calls and
  // the caller degrades to the first candidate) — wrapped for consistency.
  const { createAnthropic } = await import('@/lib/anthropic-client')
  const anthropic = createAnthropic({ apiKey, maxRetries: 1, timeout: 20_000 })

  const content: AnthropicSDK.MessageParam['content'] = [
    { type: 'text', text: buildInstruction(subject, articleTitle, thumbs.length, max) },
  ]
  thumbs.forEach((url, i) => {
    content.push({ type: 'text', text: `Image ${i + 1}:` })
    content.push({ type: 'image', source: { type: 'url', url } })
  })

  const message = await anthropic.messages.create({
    model: HAIKU_MODEL,
    max_tokens: 200,
    messages: [{ role: 'user', content }],
  })

  await logUsage(
    HAIKU_MODEL,
    message.usage?.input_tokens ?? 0,
    message.usage?.output_tokens ?? 0,
    articleId,
  )

  const text = message.content.find(b => b.type === 'text')?.text ?? ''
  return parseSelection(text, thumbs.length)
}

/**
 * Ask the vision model which candidates genuinely show `subject` and return
 * them best first, at most `max`.
 *
 * The model's "none of these" is final: it returns []. Showing no image is
 * better than showing a wrong one (Dec 2026 audit: the old code used the top
 * search result even after the model rejected it, which is how unrelated
 * stock photos reached live articles).
 *
 * Only when the model can't be asked at all (no key, API error, unparseable
 * reply) does it fall back to the single top-ranked candidate, so an Anthropic
 * outage degrades to the old behaviour instead of stripping every image.
 */
export async function selectRelevantImages(
  candidates: ImageCandidate[],
  subject: string,
  options: { articleTitle?: string; max?: number; articleId?: string } = {},
): Promise<ImageCandidate[]> {
  if (candidates.length === 0) return []
  const max = Math.max(1, options.max ?? 1)
  const pool = candidates.slice(0, MAX_CANDIDATES)
  const thumbs = pool.map(c => c.thumbnail || c.url)

  let result: SelectionResult | null = null
  try {
    result = await selectWithHaiku(thumbs, subject, options.articleTitle, max, options.articleId)
  } catch (err) {
    console.warn(`[image-selector] Selection failed: ${(err as Error).message}`)
  }

  if (!result) {
    console.warn(`[image-selector] No verdict for "${subject.slice(0, 40)}" — using top-ranked candidate`)
    return [pool[0]]
  }

  if (result.matches.length === 0) {
    console.log(
      `[image-selector] Rejected all ${pool.length} for "${subject.slice(0, 40)}"` +
      (result.reason ? ` — ${result.reason.slice(0, 80)}` : ''),
    )
    return []
  }

  const chosen = result.matches.slice(0, max).map(i => pool[i - 1])
  console.log(
    `[image-selector] Accepted #${result.matches.slice(0, max).join(',')}/${pool.length} for "${subject.slice(0, 40)}"` +
    (result.reason ? ` — ${result.reason.slice(0, 60)}` : ''),
  )
  return chosen
}
