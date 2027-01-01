export type AttestorErrorCode =
  | 'INVALID_REQUEST'
  | 'TRANSACTION_NOT_FOUND'
  | 'TRANSACTION_NOT_SETTLED'
  | 'ENTITY_NOT_FOUND'
  | 'ENTITY_MISMATCH'
  | 'SELF_PAYMENT'
  | 'INVALID_ATTESTATION'
  | 'EMAIL_NOT_VERIFIED'
  | 'CLAIM_CONFLICT'
  | 'CLAIM_EXPIRED'
  | 'EMAIL_NOT_CLAIMED'
  | 'WRONG_EMAIL_OWNER'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'INTERNAL_ERROR'
  | 'UNAVAILABLE'

/** A refusal by the attestor. The service throws it, HTTP carries it, and the client rethrows it. */
export class AttestorError extends Error {
  readonly code: AttestorErrorCode
  constructor(code: AttestorErrorCode, message: string) {
    super(message)
    this.name = 'AttestorError'
    this.code = code
  }
}
