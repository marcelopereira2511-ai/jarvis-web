/// <reference types="vite/client" />

import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined
const supabasePublishableKey = import.meta.env.VITE_PUBLISHABLE_KEY as string | undefined

export const supabaseConfigured = !!(supabaseUrl && supabasePublishableKey)

export const supabase = supabaseConfigured
  ? createClient(supabaseUrl!, supabasePublishableKey!)
  : (null as unknown as ReturnType<typeof createClient>)
