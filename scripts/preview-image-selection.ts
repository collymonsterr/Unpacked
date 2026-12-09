/**
 * Replay image searches from the Dec 2026 image audit and show, side by side,
 * what the OLD code published (top search result, always) and what the NEW
 * check accepts (only images that show the subject — or nothing).
 *
 * Costs about 1 cent: one SerpAPI search and one Haiku vision call per case.
 * Writes no article and copies nothing to storage.
 *
 *   npx tsx scripts/preview-image-selection.ts
 *   open test-outputs/image-selection.html
 */
import './load-env'
import * as fs from 'fs'
import * as path from 'path'
import { searchGoogleImages } from '../lib/google-images'
import { filterImageCandidates } from '../lib/image-router'
import { selectRelevantImages } from '../lib/image-selector'

interface Case {
  articleTitle: string
  /** The query the live article used. */
  query: string
  /** Why it is here. */
  note: string
}

const CASES: Case[] = [
  // Heading-based searches — removed from the pipeline, replayed to show the check catches them too.
  { articleTitle: 'Will Starlink\'s Qualcomm Mobile Deal Actually Work?', query: 'Why It Could Work editorial', note: 'old heading search' },
  { articleTitle: 'Kimi Antonelli\'s F1 Title: Is He the Real Deal?', query: 'The Case Against Him editorial photography', note: 'old heading search' },
  { articleTitle: 'Is Novartis\'s Pelacarsen Exit a Real Blow to Lp(a) Drugs?', query: 'What to Watch Next editorial photography', note: 'old heading search' },
  // Searches that still happen — the check must keep the right images.
  { articleTitle: 'Will Starlink\'s Qualcomm Mobile Deal Actually Work?', query: 'Starlink satellite dish', note: 'hero (live showed a DirecTV dish)' },
  { articleTitle: 'Is Meta\'s Conductor Acquisition Worth It for AI Coding?', query: 'AI developer coding interface multi-agent', note: 'section (live showed another company\'s product)' },
  { articleTitle: 'ET Product of the Year 2026 Home Appliance: Worth Buying?', query: 'ET Product of the Year 2026 home appliance winner', note: 'product (live showed an advert)' },
  { articleTitle: 'Kimi Antonelli\'s F1 Title: Is He the Real Deal?', query: 'Kimi Antonelli Mercedes F1 car race', note: 'hero (live was fine — must stay fine)' },
  { articleTitle: 'The Best Beginner Electronic Drum Sets (2026)', query: 'Roland TD-07KV electronic drum kit', note: 'product (live was fine — must stay fine)' },
]

function esc(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}

async function main() {
  if (!process.env.SERPAPI_KEY || !process.env.ANTHROPIC_API_KEY) {
    console.error('Needs SERPAPI_KEY and ANTHROPIC_API_KEY in .env.local')
    process.exit(1)
  }

  const rows: string[] = []
  for (const c of CASES) {
    const found = filterImageCandidates(await searchGoogleImages(c.query, { count: 10 }), 'editorial_section')
    const oldPick = found[0]
    const accepted = await selectRelevantImages(found, c.query, { articleTitle: c.articleTitle, max: 3 })
    console.log(`${c.query} -> ${found.length} found, ${accepted.length} accepted`)

    const img = (u: string | undefined) =>
      u ? `<img src="${esc(u)}" style="width:200px;height:125px;object-fit:cover">` : '<div style="width:200px;height:125px;background:#eee;display:flex;align-items:center;justify-content:center;color:#888">no image</div>'
    rows.push(`<tr>
      <td style="width:260px"><b>${esc(c.articleTitle)}</b><br>search: ${esc(c.query)}<br><i>${esc(c.note)}</i></td>
      <td>${img(oldPick?.thumbnail || oldPick?.url)}</td>
      <td>${accepted.length ? accepted.map(a => img(a.thumbnail || a.url)).join(' ') : img(undefined)}</td>
    </tr>`)
  }

  const html = `<!doctype html><meta charset="utf-8"><title>Image selection: old vs new</title>
<body style="font:13px sans-serif;margin:16px">
<table cellpadding="6" border="1" style="border-collapse:collapse">
<tr><th>Case</th><th>Old: top result, always</th><th>New: accepted by the check</th></tr>
${rows.join('\n')}
</table></body>`
  const out = path.resolve(process.cwd(), 'test-outputs/image-selection.html')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, html)
  console.log(`\nWrote ${out}`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
