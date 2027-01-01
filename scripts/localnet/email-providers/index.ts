import { gmail } from './gmail.ts'
import type { EmailProvider } from './provider.ts'

const EMAIL_PROVIDERS: readonly EmailProvider[] = [gmail]

export function emailProviderFor(domain: string): EmailProvider {
  const provider = EMAIL_PROVIDERS.find(({ domains }) => domains.includes(domain))
  if (!provider) throw new Error(`No mail provider for ${domain} yet. Supported: ${EMAIL_PROVIDERS.map(({ name }) => name).join(', ')}`)
  return provider
}
