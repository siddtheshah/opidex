import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { normalizeEmail } from '@opidex/protocol'
import { runEmailTest } from './email-test.ts'
import { connectMailbox, MAIL_PROVIDERS, readSigningKeys } from './real-mail.ts'

const directory = fileURLToPath(new URL('../../.localnet/email-test', import.meta.url))

// Installed before startup, so an early signal still runs the exit hooks that stop both nodes.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(1))

let saved = false
try {
  const { OPIDEX_TEST_EMAIL, OPIDEX_TEST_EMAIL_PASSWORD } = process.env
  if (!OPIDEX_TEST_EMAIL || !OPIDEX_TEST_EMAIL_PASSWORD) {
    throw new Error('Copy .env.email.example to .env.email, and fill in the mailbox and its app password')
  }
  const email = normalizeEmail(OPIDEX_TEST_EMAIL)
  const domain = email.split('@')[1]!
  const provider = MAIL_PROVIDERS[domain]
  if (!provider) throw new Error(`This test supports ${Object.keys(MAIL_PROVIDERS).join(', ')}, not ${domain}`)

  const signingKeys = await readSigningKeys(domain, provider.selectors)
  console.log(`✓ Read ${signingKeys.length} signing key${signingKeys.length === 1 ? '' : 's'} of ${domain} from DNS`)
  await runEmailTest({
    email,
    signingKeys,
    // Google shows app passwords in groups of four, and the spaces are not part of them.
    sendSigned: connectMailbox({ email, password: OPIDEX_TEST_EMAIL_PASSWORD.replace(/\s/g, '') }, provider, console.log),
    arweaveDirectory: `${directory}/arweave`,
    saveMessage: async (message) => {
      await mkdir(directory, { recursive: true })
      await writeFile(`${directory}/message.eml`, message)
      saved = true
    },
    log: console.log,
  })
  console.log('\nThe real email test passed.')
} catch (error) {
  console.error(`\n✗ ${(error as Error).message}`)
  if (saved) console.error('\nThe message is in .localnet/email-test/message.eml. It contains your email, so git ignores it.')
  process.exitCode = 1
}
