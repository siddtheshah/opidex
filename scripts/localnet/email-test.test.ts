import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { returnedMessage, signingKeyName } from './email-providers/app-password.ts'
import { readSigningKeys } from './email-providers/dns-keys.ts'
import { emailProviderFor } from './email-providers/index.ts'
import type { EmailProvider } from './email-providers/provider.ts'
import { runEmailTest } from './email-test.ts'
import { LocalMail } from './mail.ts'

const record = (bits: number) => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: bits })
  return { modulus: publicKey.export({ format: 'jwk' }).n!, text: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }
}

test('signing keys come from DNS, without withdrawn, short or missing ones', async () => {
  const [current, short] = [record(2048), record(1024)]
  const answers: Record<string, string[][]> = {
    // DNS splits long records into parts.
    current: [['v=DKIM1; k=rsa; p=' + current.text.slice(0, 200), current.text.slice(200)]],
    withdrawn: [['v=DKIM1; k=rsa; p=']],
    short: [[`v=DKIM1; p=${short.text}`]],
  }
  const lookUp = async (name: string) => {
    const answer = answers[name.replace('._domainkey.mail.example', '')]
    if (!answer) throw Object.assign(new Error('no such name'), { code: 'ENOTFOUND' })
    return answer
  }
  const modulus = `0x${Buffer.from(current.modulus, 'base64url').toString('hex')}`
  assert.deepEqual(await readSigningKeys('mail.example', ['withdrawn', 'current', 'short', 'missing'], lookUp), [{ domain: 'mail.example', modulus }])
  await assert.rejects(readSigningKeys('mail.example', ['withdrawn'], lookUp), /no usable signing key/)
  const offline = async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }) }
  await assert.rejects(readSigningKeys('mail.example', ['current'], offline), /offline/)
})

test('a failure notice gives back the message inside it', () => {
  const original = 'DKIM-Signature: v=1; d=mail.example\r\nFrom: burner@mail.example\r\nSubject: Opidex claim\r\n 00ff\r\n\r\nText\r\n'
  const notice = (type: string, text: string) => [
    'From: Mail Delivery Subsystem <mailer-daemon@mail.example>', 'Content-Type: multipart/report; boundary="outer"; report-type=delivery-status', '',
    '--outer', 'Content-Type: multipart/related; boundary="inner"', '', '--inner', 'Content-Type: text/plain', '', 'Not delivered', '--inner--',
    '--outer', 'Content-Type: message/delivery-status', '', 'Status: 5.1.10', '',
    '--outer', `Content-Type: ${type}`, 'Content-Description: original', '', text, '--outer--', '',
  ].join('\r\n')
  assert.equal(returnedMessage(notice('message/rfc822', original)), original)
  assert.equal(returnedMessage(notice('text/rfc822-headers; charset=us-ascii', original)), original)
  assert.equal(returnedMessage(original), null)
  assert.equal(signingKeyName('DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed;\r\n        d=mail.example; s=2026; h=from;\r\n b=s=x\r\nFrom: a\r\n\r\n'), '2026')
  assert.equal(signingKeyName('X-Google-DKIM-Signature: v=1; s=2026; b=x\r\nFrom: a\r\n\r\nDKIM-Signature: s=1'), null)
})

test('a provider is found by its domain', () => {
  assert.equal(emailProviderFor('gmail.com').name, 'Gmail')
  assert.throws(() => emailProviderFor('mail.example'), { message: 'No mail provider for mail.example yet. Supported: Gmail' })
})

test('the real email test claims a profile through any provider, and its output never names the email', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'opidex-email-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const account = { email: 'burner@mail.example', password: '' }
  const mail = await LocalMail.start([account])
  const provider: EmailProvider = {
    name: 'Local mail',
    domains: ['mail.example'],
    signingKeys: async () => mail.signingKeys,
    sendSigned: ({ email }, subject) => mail.sign(email, { subject }),
  }
  const lines: string[] = []
  const options = { account, arweaveDirectory: join(directory, 'arweave'), log: (line: string) => lines.push(line) }
  await runEmailTest({ ...options, provider })
  assert.match(lines.at(-2)!, /^✓ The contract accepted the proof/)
  assert.match(lines.at(-1)!, /^✓ Refused an altered message/)
  assert.ok(!lines.join().includes('burner'))
  const unsigned = async ({ email }: { email: string }, subject: string) => `From: ${email}\r\nSubject: ${subject}\r\n\r\nNot signed`
  await assert.rejects(runEmailTest({ ...options, provider: { ...provider, sendSigned: unsigned } }), /no signature from its mail provider/)
})
