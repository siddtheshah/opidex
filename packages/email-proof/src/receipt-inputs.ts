import { hexToBytes, type Hex } from 'viem'
import { findKey, MAX_FIELD_VALUE, MAX_HEADER, signatureInputs, toBytes } from './inputs.ts'
import { HEAD, LINK_DOMAIN, type ReceiptDetails, type SignedReceipt } from './receipt.ts'
import type { FieldHash, KeyRegistry } from './registry.ts'

const NAME_FIELDS = 6
const FIELD_BYTES = 31
/** SHA-256 blocks in one body proof. */
export const PART_BLOCKS = 500

/** What a receipt proof is about. Others see only the blinded email and the commitment. */
export interface ReceiptStatement {
  /** Normalized. */
  email: string
  emailBlinding: Hex
  blindedEmail: Hex
  /** Random, and below the size of a field. It hides the details, which are easy to guess. */
  detailsBlinding: bigint
}

/** Commits to every detail of a payment or refund. Whoever knows them and the blinding can check it. */
export function commitReceipt(details: ReceiptDetails, blinding: bigint, hash: FieldHash): Promise<bigint> {
  const name = toBytes(details.sellerName.padEnd(NAME_FIELDS * FIELD_BYTES, '\0'))
  return hash([
    blinding,
    details.kind === 'payment' ? 1n : 2n,
    pack(toBytes(details.sellerId.padEnd(FIELD_BYTES, '\0'))),
    pack(toBytes(details.invoiceId)),
    BigInt(details.receiptNumber.replace('-', '')),
    details.amount,
    BigInt(details.date),
    ...Array.from({ length: NAME_FIELDS }, (_, index) => pack(name.subarray(index * FIELD_BYTES, (index + 1) * FIELD_BYTES))),
  ])
}

const pack = (bytes: Uint8Array) => bytes.reduce((packed, byte) => packed * 256n + BigInt(byte), 0n)

/** Lays out the headers and the start of the body. */
export async function receiptInputs(receipt: SignedReceipt, statement: ReceiptStatement, registry: KeyRegistry, commitment: bigint) {
  if (receipt.email !== statement.email) throw new Error('This receipt was sent to a different email account')
  if (receipt.header.length > MAX_HEADER || receipt.toField.length > MAX_FIELD_VALUE) {
    throw new Error('The signed part of this receipt is too long')
  }
  const key = await findKey(registry, LINK_DOMAIN, receipt)
  return {
    ...signatureInputs(receipt, key),
    from_index: receipt.fromIndex,
    to_index: receipt.toField.index,
    to_length: receipt.toField.length,
    email_index: receipt.emailIndex,
    email_length: receipt.email.length,
    subject_index: receipt.subjectIndex,
    signature_index: receipt.signatureIndex,
    body_hash_index: receipt.bodyHashIndex,
    head: [...toBytes(receipt.body.slice(0, HEAD))],
    email_blinding: [...hexToBytes(statement.emailBlinding)],
    details_blinding: String(statement.detailsBlinding),
    registry_root: String(registry.root),
    blinded_email: statement.blindedEmail,
    receipt_commitment: String(commitment),
  }
}

/** Splits the rest of the body, with its SHA-256 padding, into the blocks of each body proof. */
export function bodyParts(body: string): { blocks: number[][]; count: number }[] {
  const padded = new Uint8Array(Math.ceil((body.length + 9) / 64) * 64)
  padded.set(toBytes(body))
  padded[body.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setBigUint64(padded.length - 8, BigInt(body.length) * 8n)

  const parts = []
  for (let start = HEAD; start < padded.length; start += PART_BLOCKS * 64) {
    const count = Math.min(PART_BLOCKS, (padded.length - start) / 64)
    const blocks = Array.from({ length: PART_BLOCKS }, (_, block) =>
      Array.from({ length: 16 }, (_, word) => (block < count ? view.getUint32(start + block * 64 + word * 4) : 0)),
    )
    parts.push({ blocks, count })
  }
  return parts
}
