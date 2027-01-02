import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { normalizeEmail } from '@opidex/protocol'
import { runEmailTest } from './email-test.ts'
import { emailProviderFor } from './email-providers/index.ts'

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
  await runEmailTest({
    provider: emailProviderFor(email.split('@')[1]!),
    account: { email, password: OPIDEX_TEST_EMAIL_PASSWORD },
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
