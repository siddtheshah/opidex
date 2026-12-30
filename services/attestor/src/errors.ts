export type AttestorErrorCode =
  | 'INVALID_REQUEST'
  | 'TRANSACTION_NOT_FOUND'
  | 'TRANSACTION_NOT_SETTLED'
  | 'ENTITY_NOT_FOUND'
  | 'ENTITY_MISMATCH'
  | 'INVALID_ATTESTATION'

export class AttestorError extends Error {
  readonly code: AttestorErrorCode
  constructor(code: AttestorErrorCode, message: string) {
    super(message)
    this.name = 'AttestorError'
    this.code = code
  }
}
