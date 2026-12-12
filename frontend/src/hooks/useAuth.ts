import { useEffect, useState } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase, supabaseConfigured } from '../lib/supabase'

const ALLOWED_EMAIL = 'marcelopereira2511@gmail.com'

export interface AuthState {
  session: Session | null
  user: User | null
  loading: boolean
}

export function useAuth(): AuthState {
  const [session, setSession] = useState<Session | null>(null)
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(supabaseConfigured)

  useEffect(() => {
    if (!supabaseConfigured) return

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      const newUser = newSession?.user ?? null

      if (newUser && newUser.email !== ALLOWED_EMAIL) {
        supabase.auth.signOut()
        setSession(null)
        setUser(null)
      } else {
        setSession(newSession)
        setUser(newUser)
      }

      setLoading(false)
    })

    return () => listener.subscription.unsubscribe()
  }, [])

  return { session, user, loading }
}
