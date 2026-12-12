// Offline matcher harness. Usage (from backend/):
//   npm run harness -- --dry                       count + estimated cost, no model call
//   npm run harness -- --dry --compare             same, for flags off vs on
//   npm run harness -- --compare --confirm-spend   REAL run (calls the model, costs money)
// Options: --input <file> (default ../calibration-data/labeled.jsonl)  --variants off,shadow
//          --compare (= off,shadow; the capped variant is derived from shadow in code, no extra call)  --out <dir> (default ../calibration-data/reports)  --limit <n>
// A non-dry run refuses to start without --confirm-spend. A real run makes one call at a time, lets the
// SDK retry nothing (OPENROUTER_MAX_RETRIES=0; the matcher's own single re-ask on invalid output stays),
// and afterwards compares the real cost recorded in jarvis_usage (task_type matcher) with the estimate.

import fs from 'fs'
import path from 'path'
import { parseLabeledJsonl } from '../services/agents/marketing/harness/labeled'
import { COMPARE_VARIANTS, VARIANT_FLAGS, planRun, type RunnableVariant } from '../services/agents/marketing/harness/plan'
import { runHarness } from '../services/agents/marketing/harness/run'
import { buildReport, renderPlanText, renderReportMarkdown } from '../services/agents/marketing/harness/report'

const DEFAULT_INPUT = path.resolve(__dirname, '../../../calibration-data/labeled.jsonl')
const DEFAULT_OUT = path.resolve(__dirname, '../../../calibration-data/reports')
/** The tracked client records the real cost in the background, up to ~15 s after each call. */
const COST_SETTLE_MS = 25_000

interface Args {
  input: string
  out: string
  variants: RunnableVariant[]
  dry: boolean
  confirmSpend: boolean
  limit: number | null
}

function parseVariants(raw: string): RunnableVariant[] {
  const names = raw.split(',').map(s => s.trim()).filter(Boolean)
  const unknown = names.filter(name => !(name in VARIANT_FLAGS))
  if (unknown.length > 0 || names.length === 0) throw new Error(`unknown variant(s): ${unknown.join(', ') || '(none given)'}; valid: ${Object.keys(VARIANT_FLAGS).join(', ')}`)
  return names as RunnableVariant[]
}

function parseArgs(argv: string[]): Args {
  const args: Args = { input: DEFAULT_INPUT, out: DEFAULT_OUT, variants: ['off'], dry: false, confirmSpend: false, limit: null }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--dry') args.dry = true
    else if (flag === '--confirm-spend') args.confirmSpend = true
    else if (flag === '--compare') args.variants = COMPARE_VARIANTS
    else if (flag === '--variants') args.variants = parseVariants(argv[++i] ?? '')
    else if (flag === '--input') args.input = path.resolve(argv[++i] ?? '')
    else if (flag === '--out') args.out = path.resolve(argv[++i] ?? '')
    else if (flag === '--limit') args.limit = Number(argv[++i])
    else throw new Error(`unknown option ${flag}`)
  }
  if (args.limit !== null && (!Number.isInteger(args.limit) || args.limit < 1)) throw new Error('--limit needs a positive integer')
  return args
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
}

interface ActualCost {
  rows: number
  totalUsd: number
  unpricedRows: number
  inputTokens: number
  outputTokens: number
}

/** Real cost of the run: the matcher rows jarvis_usage recorded since `since`. */
async function readActualCost(since: Date): Promise<ActualCost> {
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL ?? '', process.env.SUPABASE_SECRET_KEY ?? '')
  const { data, error } = await client
    .from('jarvis_usage')
    .select('cost_usd, input_tokens, output_tokens')
    .eq('task_type', 'matcher')
    .gte('timestamp', since.toISOString())
  if (error) throw new Error(`could not read jarvis_usage: ${error.message}`)
  const rows = (data ?? []) as { cost_usd: number | null; input_tokens: number | null; output_tokens: number | null }[]
  return {
    rows: rows.length,
    totalUsd: Math.round(rows.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0) * 10000) / 10000,
    unpricedRows: rows.filter(row => row.cost_usd === null).length,
    inputTokens: rows.reduce((sum, row) => sum + (row.input_tokens ?? 0), 0),
    outputTokens: rows.reduce((sum, row) => sum + (row.output_tokens ?? 0), 0),
  }
}

async function realRun(args: Args, plan: ReturnType<typeof planRun>, items: ReturnType<typeof parseLabeledJsonl>, base: string): Promise<void> {
  await import('../env')
  process.env.OPENROUTER_MAX_RETRIES = '0'
  // Imported only now so the matcher's client is built with the retry cap above.
  const { scoreOpportunity } = await import('../services/agents/marketing/matcher')
  const startedAt = new Date()
  let calls = 0
  const runs = await runHarness(items, args.variants, async (opportunity, flags) => {
    calls += 1
    console.log(`call ${calls}: ${opportunity.title} (${opportunity.client.name ?? '-'}) shadow=${flags.missingMandatoryPrompt}`)
    return scoreOpportunity(opportunity, flags)
  })
  console.log(`finished ${calls} scorer calls; waiting ${COST_SETTLE_MS / 1000}s for the real costs to be recorded`)
  await new Promise(resolve => setTimeout(resolve, COST_SETTLE_MS))

  const actual = await readActualCost(startedAt)
  const report = { ...buildReport(runs, plan), actualCost: { ...actual, estimatedUsd: plan.estimatedCostUsd, perCallUsd: actual.rows ? Math.round((actual.totalUsd / actual.rows) * 10000) / 10000 : null, estimatedPerCallUsd: plan.costPerCallUsd } }
  fs.writeFileSync(`${base}.json`, JSON.stringify(report, null, 2))
  fs.writeFileSync(`${base}.md`, renderReportMarkdown(report))
  console.log(`real cost: $${actual.totalUsd} over ${actual.rows} recorded calls (estimate $${plan.estimatedCostUsd} for ${plan.modelCalls}); report written to ${base}.json and ${base}.md`)
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const all = parseLabeledJsonl(fs.readFileSync(args.input, 'utf8'))
  const items = args.limit ? all.slice(0, args.limit) : all
  const plan = planRun(items, args.variants)
  console.log(renderPlanText(plan))
  fs.mkdirSync(args.out, { recursive: true })
  const base = path.join(args.out, `${stamp(new Date())}-${args.dry ? 'dry' : 'run'}`)

  if (args.dry) {
    fs.writeFileSync(`${base}.json`, JSON.stringify({ plan }, null, 2))
    console.log(`dry run only, no model called. plan written to ${base}.json`)
    return
  }
  if (!args.confirmSpend) {
    throw new Error(`this run would make ${plan.modelCalls} model calls (about $${plan.estimatedCostUsd.toFixed(3)}); add --confirm-spend to proceed`)
  }
  await realRun(args, plan, items, base)
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
