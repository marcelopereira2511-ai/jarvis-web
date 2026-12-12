// Builds calibration-data/labeled.jsonl for the matcher harness. Usage (from backend/):
//   npm run build-labeled                       reads calibration-data/marks.json
//   npm run build-labeled -- --marks <file> --out <file>
// marks.json: { "yes": [{ "title": "...", "company": "..." }], "pending": [{ ... }] }; every other
// candidate in inbound-review-candidates.json is would_apply = no. Pending postings stay out of the
// file and are printed with the first ~800 characters of the description and their requirement lines.

import fs from 'fs'
import path from 'path'
import { toOpportunityRaw as himalayasRaw } from '../services/agents/marketing/adapters/himalayas'
import { toOpportunityRaw as jobicyRaw } from '../services/agents/marketing/adapters/jobicy'
import { buildLabeled, descriptionHead, requirementLines, type Candidate, type JobSource, type Marks } from '../services/agents/marketing/harness/build'
import { passesPrefilter, serializeLabeledItem } from '../services/agents/marketing/harness/labeled'

const CALIBRATION = path.resolve(__dirname, '../../../calibration-data')
const FIXTURES = path.resolve(__dirname, '../../tests/fixtures/inbound')

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T
}

function loadJobs(): Map<string, JobSource> {
  const jobs = new Map<string, JobSource>()
  for (const file of ['himalayas-search.json', 'himalayas-search-exclude-worldwide.json']) {
    for (const job of readJson<{ jobs: Parameters<typeof himalayasRaw>[0][] }>(path.join(FIXTURES, file)).jobs) {
      jobs.set(job.applicationLink, { opportunity: himalayasRaw(job) })
    }
  }
  for (const job of readJson<{ jobs: Parameters<typeof jobicyRaw>[0][] }>(path.join(FIXTURES, 'jobicy-europe.json')).jobs) {
    jobs.set(job.url, { opportunity: jobicyRaw(job), industries: job.jobIndustry })
  }
  return jobs
}

function argValue(flag: string, fallback: string): string {
  const index = process.argv.indexOf(flag)
  return index === -1 ? fallback : path.resolve(process.argv[index + 1] ?? '')
}

function main(): void {
  const marksFile = argValue('--marks', path.join(CALIBRATION, 'marks.json'))
  const outFile = argValue('--out', path.join(CALIBRATION, 'labeled.jsonl'))
  const candidates = readJson<Candidate[]>(path.join(CALIBRATION, 'inbound-review-candidates.json'))
  const { items, pending } = buildLabeled(candidates, loadJobs(), readJson<Marks>(marksFile))

  fs.writeFileSync(outFile, items.map(serializeLabeledItem).join('\n') + '\n')
  const yes = items.filter(item => item.label === 'yes').length
  const gate = (value: string) => items.filter(item => passesPrefilter(item) === value).length
  console.log(`wrote ${items.length} items to ${outFile}: ${yes} yes, ${items.length - yes} no; pending (left out) ${pending.length}`)
  console.log(`passes_prefilter: yes ${gate('yes')}, no ${gate('no')}, n/a ${gate('n/a')}`)
  for (const { candidate, opportunity } of pending) {
    console.log(`\n--- PENDING: ${candidate.title} (${candidate.company}) ---\n${descriptionHead(opportunity.description_raw)}`)
    console.log(`requirements:\n${requirementLines(opportunity.description_raw).map(line => `  - ${line}`).join('\n') || '  (none under a requirements heading)'}`)
  }
}

main()
