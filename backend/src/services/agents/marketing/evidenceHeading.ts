// Which section of a posting a quoted line sits in. Requirements are usually bullets under a heading
// ("Requirements:", "What you'll need") with no "required"/"must" in each line, so the heading is
// evidence too. A heading is a short line ending in ":" or a known heading phrase on its own.

export type HeadingKind = 'requirement' | 'optional' | 'break'

const MAX_HEADING_WORDS = 8
const MAX_BARE_HEADING_WORDS = 6

/** Checked first: "Preferred qualifications" is optional even though it contains "qualifications". */
const OPTIONAL_HEADING = /\b(preferred|nice[- ]to[- ]haves?|bonus(?: points)?|a plus|plus|desirable|ideally)\b/
const REQUIREMENT_HEADING =
  /\b(requirements?|must[- ]haves?|what you(?:'|’)?ll need|what you need|qualifications?|required|who you are|about you|your profile|what you(?:'|’)?ll bring|what you bring|you bring|you have)\b/
/** Another section: a quote under it is not a requirement just because a requirements section is further up. */
const BREAK_HEADING =
  /\b(what we offer|we offer|offer|benefits?|perks|responsibilit(?:y|ies)|what you(?:'|’)?ll do|what you(?:'|’)?ll get|what you get|about (?:us|the role|the company)|the role|how to apply|our process|compensation|why join)\b/

function normalize(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()
}

function classify(headingText: string): HeadingKind | null {
  if (OPTIONAL_HEADING.test(headingText)) return 'optional'
  if (REQUIREMENT_HEADING.test(headingText)) return 'requirement'
  if (BREAK_HEADING.test(headingText)) return 'break'
  return null
}

function stripDecoration(line: string): string {
  return line.replace(/^[\s#*_>•\-–—]+|[\s*_]+$/g, '')
}

type LineKind = { heading: false } | { heading: true; kind: HeadingKind | null }

/** Heading with a known kind, an unknown sub-heading ("Commercial experience:"), or not a heading at all. */
function readLine(rawLine: string): LineKind {
  const line = normalize(stripDecoration(rawLine))
  if (line === '' || line.endsWith('.')) return { heading: false }
  const words = line.replace(/:$/, '').split(' ').length
  if (line.endsWith(':')) return words <= MAX_HEADING_WORDS ? { heading: true, kind: classify(line) } : { heading: false }
  const kind = classify(line)
  return kind !== null && words <= MAX_BARE_HEADING_WORDS ? { heading: true, kind } : { heading: false }
}

/** Offsets of each normalized line in the lines joined by single spaces. */
function lineStarts(normalized: string[]): number[] {
  const starts: number[] = []
  let offset = 0
  for (const line of normalized) {
    starts.push(offset)
    offset += line.length + 1
  }
  return starts
}

/**
 * The kind of the nearest known heading above the quoted text, skipping unknown sub-headings, or
 * null when the quote is not found or no known heading precedes it. A heading earlier on the same
 * line counts ("Requirements: 5+ years of ...").
 */
export function nearestHeadingKind(description: string, evidence: string): HeadingKind | null {
  const lines = description.split(/\r?\n/)
  const normalized = lines.map(normalize)
  const at = normalized.join(' ').indexOf(normalize(evidence))
  if (at === -1) return null

  const starts = lineStarts(normalized)
  let index = starts.findIndex((start, i) => start <= at && (i === starts.length - 1 || at < starts[i + 1]))
  if (index === -1) index = 0

  const prefix = normalized[index].slice(0, Math.max(0, at - starts[index])).trim()
  const sameLine = prefix.endsWith(':') ? readLine(prefix) : { heading: false as const }
  if (sameLine.heading && sameLine.kind) return sameLine.kind

  for (let i = index - 1; i >= 0; i--) {
    const read = readLine(lines[i])
    if (read.heading && read.kind) return read.kind
  }
  return null
}
