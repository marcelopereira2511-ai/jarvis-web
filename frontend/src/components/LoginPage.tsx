import { useState } from 'react'
import { supabase } from '../lib/supabase'

export function LoginPage() {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleGoogleSignIn() {
    setLoading(true)
    setError(null)
    const { error: authError } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    })
    if (authError) {
      setError(authError.message)
      setLoading(false)
    }
  }

  return (
    <div style={{
      height: '100vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      background: '#050A14',
      fontFamily: 'monospace',
      color: '#00D4FF',
    }}>
      <div style={{
        border: '1px solid rgba(0, 212, 255, 0.3)',
        boxShadow: '0 0 30px rgba(0, 212, 255, 0.15)',
        padding: '48px 56px',
        background: 'rgba(0, 20, 40, 0.8)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '32px',
        minWidth: '360px',
      }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            fontSize: 'calc(28px * var(--ui-scale))',
            fontWeight: 700,
            letterSpacing: '6px',
            textShadow: '0 0 12px #00D4FF',
          }}>
            JARVIS
          </div>
          <div style={{
            fontSize: 'var(--fs-xs)',
            letterSpacing: '4px',
            color: 'var(--text-cyan-secondary)',
            marginTop: '6px',
          }}>
            AI AGENT MODEL
          </div>
        </div>

        <div style={{
          width: '100%',
          height: '1px',
          background: 'linear-gradient(90deg, transparent, rgba(0,212,255,0.4), transparent)',
        }} />

        <div style={{
          fontSize: 'var(--fs-xs)',
          letterSpacing: '2px',
          color: 'var(--text-secondary)',
        }}>
          AUTHENTICATION REQUIRED
        </div>

        <button
          onClick={handleGoogleSignIn}
          disabled={loading}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '12px 24px',
            background: 'transparent',
            border: '1px solid rgba(0, 212, 255, 0.5)',
            color: '#00D4FF',
            cursor: loading ? 'not-allowed' : 'pointer',
            fontFamily: 'monospace',
            fontSize: 'var(--fs-md)',
            letterSpacing: '2px',
            opacity: loading ? 0.6 : 1,
            transition: 'all 0.2s',
            width: '100%',
            justifyContent: 'center',
          }}
          onMouseEnter={e => {
            if (!loading) {
              (e.currentTarget as HTMLButtonElement).style.background = 'rgba(0, 212, 255, 0.1)'
              ;(e.currentTarget as HTMLButtonElement).style.boxShadow = '0 0 12px rgba(0, 212, 255, 0.3)'
            }
          }}
          onMouseLeave={e => {
            ;(e.currentTarget as HTMLButtonElement).style.background = 'transparent'
            ;(e.currentTarget as HTMLButtonElement).style.boxShadow = 'none'
          }}
        >
          <GoogleIcon />
          {loading ? 'CONNECTING...' : 'SIGN IN WITH GOOGLE'}
        </button>

        {error && (
          <div style={{
            fontSize: 'var(--fs-xs)',
            color: '#FF6680',
            textAlign: 'center',
            letterSpacing: '1px',
          }}>
            {error}
          </div>
        )}

        <div style={{
          fontSize: 'var(--fs-xs)',
          letterSpacing: '2px',
          color: 'var(--text-secondary)',
          marginTop: '8px',
        }}>
          ACCESS RESTRICTED
        </div>
      </div>
    </div>
  )
}

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
    </svg>
  )
}
