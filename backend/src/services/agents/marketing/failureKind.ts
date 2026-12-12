/**
 * A short, safe label for why a request or a source's fetch failed: the HTTP status of the response
 * (HTTP_503), else the error's own code (ECONNABORTED...), else its type (TypeError). Never the
 * message, the response body or the stack, which can carry URLs, payloads or paths.
 */
export function failureKind(err: unknown): string {
  if (typeof err !== 'object' || err === null) return 'UnknownError'
  const candidate = err as { code?: unknown; response?: { status?: unknown }; name?: unknown }
  if (typeof candidate.response?.status === 'number') return `HTTP_${candidate.response.status}`
  if (typeof candidate.code === 'string' && candidate.code !== '') return candidate.code
  return typeof candidate.name === 'string' && candidate.name !== '' ? candidate.name : 'Error'
}
