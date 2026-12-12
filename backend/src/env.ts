import dotenv from 'dotenv'
import { resolve } from 'path'

// Load backend/.env first (may have empty values if keys are not filled in).
dotenv.config()

// Always also parse the root .env and fill in any missing or empty keys.
// This lets devs keep all real secrets in jarvis-web/.env while backend/.env
// acts as a template with empty placeholder values.
const rootResult = dotenv.config({ path: resolve(process.cwd(), '../.env') })
if (rootResult.parsed) {
  for (const [key, value] of Object.entries(rootResult.parsed)) {
    if (value && !process.env[key]) {
      process.env[key] = value
    }
  }
}

// ANTHROPIC_API_KEY is the legacy name — alias to OPENROUTER_API_KEY if needed.
if (!process.env.OPENROUTER_API_KEY && process.env.ANTHROPIC_API_KEY) {
  process.env.OPENROUTER_API_KEY = process.env.ANTHROPIC_API_KEY
}

const REQUIRED = [
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY',
]

for (const key of REQUIRED) {
  if (!process.env[key]) {
    console.warn(`[Jarvis] WARNING: ${key} not set`)
  }
}
