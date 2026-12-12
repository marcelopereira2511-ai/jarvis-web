/** An expected, client-facing failure: routes/pipeline turns it into `{ error, code, details? }`
 *  with `status`. Anything else thrown is an unexpected 500. Messages must never carry
 *  profile-document content (they are returned to the client verbatim). */
export class PipelineError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'PipelineError'
  }
}
