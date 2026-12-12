import { useCallback, useLayoutEffect, useState } from 'react'

export type UiSize = 'S' | 'M' | 'L'

export const UI_SIZES: readonly UiSize[] = ['S', 'M', 'L']
export const DEFAULT_UI_SIZE: UiSize = 'M'

const STORAGE_KEY = 'jarvis_ui_scale'

// S = the base token sizes (never below 11 px), M = +12 %, L = +25 %.
const SCALE_FACTOR: Record<UiSize, number> = { S: 1, M: 1.12, L: 1.25 }

export function uiScaleFactor(size: UiSize): number {
  return SCALE_FACTOR[size]
}

function isUiSize(value: unknown): value is UiSize {
  return value === 'S' || value === 'M' || value === 'L'
}

function readStoredSize(): UiSize {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return isUiSize(stored) ? stored : DEFAULT_UI_SIZE
  } catch {
    // Private window, blocked site data: fall back to the default size.
    return DEFAULT_UI_SIZE
  }
}

function storeSize(size: UiSize): void {
  try {
    localStorage.setItem(STORAGE_KEY, size)
  } catch {
    // Not persisted; the choice still applies for this page view.
  }
}

/** UI size S / M / L: sets --ui-scale on <html> (the --fs-* tokens multiply by it) and remembers the choice. */
export function useUiScale(): { size: UiSize; setSize: (size: UiSize) => void } {
  const [size, setSizeState] = useState<UiSize>(readStoredSize)

  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(SCALE_FACTOR[size]))
  }, [size])

  const setSize = useCallback((next: UiSize) => {
    storeSize(next)
    setSizeState(next)
  }, [])

  return { size, setSize }
}
