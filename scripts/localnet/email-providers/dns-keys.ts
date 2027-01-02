import { createPublicKey } from 'node:crypto'
import { resolveTxt } from 'node:dns/promises'
import type { SigningKey } from '@opidex/protocol'

type LookUpTxt = (name: string) => Promise<string[][]>

/** Reads the signing keys that a mail provider publishes. Withdrawn keys and keys of other sizes are left out. */
export async function readSigningKeys(domain: string, keyNames: readonly string[], lookUp: LookUpTxt = resolveTxt): Promise<SigningKey[]> {
  const found = await Promise.all(
    keyNames.map(async (keyName): Promise<SigningKey[]> => {
      let records: string[][]
      try {
        records = await lookUp(`${keyName}._domainkey.${domain}`)
      } catch (error) {
        if (['ENOTFOUND', 'ENODATA'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
        throw error
      }
      return records.flatMap((parts) => {
        const key = /(?:^|;)\s*p=([^;]*)/.exec(parts.join(''))?.[1]?.replace(/\s/g, '')
        if (!key) return []
        const { n } = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }).export({ format: 'jwk' })
        const modulus = Buffer.from(n ?? '', 'base64url')
        return modulus.length === 256 ? [{ domain, modulus: `0x${modulus.toString('hex')}` as const }] : []
      })
    }),
  )
  const keys = found.flat()
  if (!keys.length) throw new Error(`Found no usable signing key for ${domain} in DNS`)
  return keys
}
