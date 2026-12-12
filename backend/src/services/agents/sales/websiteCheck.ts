// Guards against a wrong-entity website: OpenKvK almost never has a website on
// file, so seeder.ts resolves one via a Tavily search by company name, which
// sometimes lands on an unrelated site ("MenTor" -> a US city, "Itch Reclame"
// -> itch.io). If the scraped page never mentions the company, qualifying it
// would score somebody else's business.

// Words that carry no identity: legal forms, articles/prepositions and generic
// business nouns. They are dropped from the registered name before matching, so
// "Claassen & Company Search and Selection B.V." is confirmed by "Claassen".
const LEGAL_FORMS = new Set(['b', 'v', 'bv', 'nv', 'vof', 'cv', 'bvba', 'gmbh', 'ltd', 'llc', 'inc', 'sa', 'sarl'])

const GENERIC_WORDS = new Set([
  ...LEGAL_FORMS,
  'holding', 'holdings', 'stichting', 'vereniging', 'foundation', 'group', 'groep',
  'the', 'de', 'het', 'een', 'van', 'der', 'den', 'and', 'en', 'of', 'for', 'voor', 'in', 'at', 'ook',
  'company', 'companies', 'consulting', 'consultancy', 'consult', 'advies', 'adviesbureau', 'management',
  'services', 'service', 'solutions', 'recruitment', 'staffing', 'training', 'trainingen', 'coaching',
  'events', 'event', 'studio', 'design', 'agency', 'bureau', 'projecten', 'international', 'online',
  'digital', 'media', 'marketing', 'reclame', 'creative', 'creatieve', 'search', 'selection', 'partners',
  // Dutch business descriptors: they describe what the company does, not who it is,
  // and an English-language site rarely repeats them (found as false negatives in a
  // real batch: Aegee, Merkbaar, Ontwerpstudio Element, Volta, F-Act, CMC Rescue HR).
  'congres', 'congressen', 'beurzen', 'europese', 'europees',
  'reclamemaker', 'reclamemakers', 'reclamebureau',
  'ontwerpstudio', 'ontwerpbureau', 'ontwerper', 'ontwerpers',
  'bedrijfstraining', 'bedrijfstrainingen', 'bedrijfsvoering',
  'hr', 'solution', 'freelance',
])

// Shortest glued form worth comparing without spaces ("beforcc" vs "be for cc");
// shorter ones would match inside unrelated words.
const MIN_COMPACT_LENGTH = 6

function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// Name words without the legal form ("BeForCC B.V." -> ["beforcc"]).
function nameTokens(companyName: string): string[] {
  return normalize(companyName).split(' ').filter(token => token && !LEGAL_FORMS.has(token))
}

// Distinctive words only; when every word is generic, the whole name is the identity.
function coreTokens(nameWords: string[]): string[] {
  const core = nameWords.filter(token => !GENERIC_WORDS.has(token))
  return core.length > 0 ? core : nameWords
}

function containsWord(paddedText: string, word: string): boolean {
  return paddedText.includes(` ${word} `)
}

/**
 * True when the page text mentions the company: every distinctive word of the
 * registered name appears as a whole word (case/diacritic-insensitive), or the
 * name written glued together (or split) matches the text without spaces.
 */
export function isWebsiteConfirmed(companyName: string, siteText: string): boolean {
  const nameWords = nameTokens(companyName)
  const tokens = coreTokens(nameWords)
  const text = normalize(siteText)
  if (tokens.length === 0 || text.length === 0) return false

  const padded = ` ${text} `
  if (tokens.every(token => containsWord(padded, token))) return true

  // Glued/split spelling ("BeForCC" vs "Be For CC"): compare the full name, spaces removed.
  const compactName = nameWords.join('')
  return compactName.length >= MIN_COMPACT_LENGTH && text.replace(/ /g, '').includes(compactName)
}
