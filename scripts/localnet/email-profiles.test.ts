import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { after, before, test } from 'node:test'
import { inspect } from 'node:util'
import { ChainRelay } from '@opidex/attestor'
import { EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import { OpidexClient, opidexAbi, type EmailClaimDraft, type EmailProfile } from '@opidex/protocol'
import { createPublicClient, createTestClient, http, type Address, type Hex } from 'viem'
import { freePort, startLocalnet, type Localnet } from './stack.ts'

let localnet: Localnet
let prover: EmailProver
let directory: string
let casey: Address
let jordan: Address
let taylor: Address
const complaint = { title: 'Never arrived', body: 'Paid the deposit. The crew did not show up — no refund offered.' }

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'opidex-emails-'))
  localnet = await startLocalnet({
    rpcPort: 0, arweavePort: await freePort(), attestorPort: 0, mailPort: 0, arweaveDirectory: join(directory, 'arweave'),
  })
  const { client, deployment } = localnet
  prover = await EmailProver.start(deployment.signingKeys, await loadProvingPoints())
  ;[, casey, jordan, taylor] = (await client.localAddresses()) as [Address, Address, Address, Address]
  await Promise.all([client.registerProfile(casey, 'casey'), client.registerProfile(jordan, 'jordan'), client.registerProfile(taylor, 'taylor')])
})
after(async () => {
  await prover?.stop()
  await localnet?.stop()
  await rm(directory, { recursive: true, force: true })
})

const prove = (message: string, draft: EmailClaimDraft) => prover.prove(message, draft)

/** Sends the message for a claim from its mailbox. */
async function sendFrom(email: string, { subject }: EmailClaimDraft): Promise<string> {
  const { password } = localnet.mailboxes.find((mailbox) => mailbox.email === email)!
  return (await localnet.mail.send({ from: email, password, subject }))!
}

async function claimEmail(address: Address, email: string): Promise<EmailProfile> {
  const draft = await localnet.client.prepareEmailClaim(address, email)
  return localnet.client.claimEmail(draft, await sendFrom(email, draft), prove)
}

test('a stranger creates an email profile, and only the mailbox owner can claim it', async () => {
  const { client, mail } = localnet
  const alex = 'alex@example.com'
  assert.equal((await client.lookUpEmail(alex)).profile, null)
  const created = await client.createEmailProfile(alex)
  assert.equal(created.claim, null)
  assert.equal((await client.createEmailProfile('Alex+shop@example.com')).id, created.id)
  assert.equal((await client.getEntity(created.id))?.name, '')

  const draft = await client.prepareEmailClaim(casey, alex)
  assert.equal(await mail.send({ from: alex, password: 'guess', subject: draft.subject }), null)
  const proof = await prove(await sendFrom(alex, draft), draft)
  const submit = (change: Partial<EmailClaimDraft>, sent = proof) => client.claimEmail({ ...draft, ...change }, '', async () => sent)

  // Whoever sees this proof cannot use it for their own profile, or for another email account.
  const thief = await client.prepareEmailClaim(jordan, alex)
  const sam = await client.prepareEmailClaim(jordan, 'sam@example.com')
  await assert.rejects(submit(thief), { code: 'EMAIL_NOT_VERIFIED' })
  await assert.rejects(submit(sam), { code: 'EMAIL_NOT_VERIFIED' })
  await assert.rejects(submit({ signature: sam.signature }), { code: 'INVALID_ATTESTATION' })
  const altered = `${proof.slice(0, 2000)}${proof[2000] === '0' ? '1' : '0'}${proof.slice(2001)}` as Hex
  for (const invalid of [altered, '0x', `0x${'00'.repeat(9536)}`] as const) {
    await assert.rejects(submit({}, invalid), { code: 'EMAIL_NOT_VERIFIED' })
  }

  const claimed = await submit({})
  assert.equal(claimed.id, created.id)
  assert.equal(claimed.claim?.publicOwner, null)
  await assert.rejects(submit({}), { code: 'CLAIM_CONFLICT' })
  await assert.rejects(client.releaseEmail(jordan, created.id), { code: 'WRONG_EMAIL_OWNER' })
})

test('one profile holds several email accounts, found again from its wallet alone', async () => {
  const { client, deployment, attestorUrl } = localnet
  // This email account has no profile yet, so claiming it creates one.
  const work = await claimEmail(casey, 'alex@work.example')
  const { emailId: home } = await client.lookUpEmail('alex@example.com')
  const freshDevice = new OpidexClient(deployment, attestorUrl)
  assert.deepEqual((await freshDevice.listClaimedEmails(casey)).map(({ id }) => id), [home, work.id])
  assert.deepEqual(await freshDevice.listClaimedEmails(jordan), [])

  await client.publishEmailLink(casey, work.id)
  assert.equal((await client.getEmailProfile(work.id))?.claim?.publicOwner?.handle, 'casey')
  assert.equal((await client.getEmailProfile(home))?.claim?.publicOwner, null)
})

test('the mailbox decides: a new proof moves an email account to another profile', async () => {
  const { client } = localnet
  const { emailId } = await client.lookUpEmail('alex@example.com')
  await claimEmail(jordan, 'alex@example.com')
  assert.deepEqual((await client.listClaimedEmails(jordan)).map(({ id }) => id), [emailId])
  await assert.rejects(client.releaseEmail(casey, emailId), { code: 'WRONG_EMAIL_OWNER' })
  await client.releaseEmail(jordan, emailId)
  assert.equal((await client.getEmailProfile(emailId))?.claim, null)
  await assert.rejects(client.releaseEmail(jordan, emailId), { code: 'EMAIL_NOT_CLAIMED' })
})

test('simultaneous claims of one email leave one owner, and the loser learns why', async () => {
  const { client } = localnet
  const email = 'hello@northwind.example'
  const proven: [EmailClaimDraft, Hex][] = []
  for (const draft of await Promise.all([casey, taylor].map((address) => client.prepareEmailClaim(address, email)))) {
    proven.push([draft, await prove(await sendFrom(email, draft), draft)])
  }
  const results = await Promise.allSettled(proven.map(([draft, proof]) => client.claimEmail(draft, '', async () => proof)))
  const failures = results.filter((result) => result.status === 'rejected')
  assert.deepEqual(failures.map(({ reason }) => reason.code), ['CLAIM_CONFLICT'])
  const owners = await Promise.all([casey, taylor].map((address) => client.listClaimedEmails(address)))
  const { emailId } = await client.lookUpEmail(email)
  assert.equal(owners.flat().filter(({ id }) => id === emailId).length, 1)
})

test('simultaneous requests for different emails all succeed', async () => {
  const { client } = localnet
  const created = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => client.createEmailProfile(`person${n}@example.com`)))
  assert.equal(new Set(created.map(({ id }) => id)).size, 6)
  // A refused request must not block the ones after it.
  const [refused, opened] = await Promise.allSettled([
    client.releaseEmail(jordan, created[0]!.id), client.createEmailProfile('person7@example.com'),
  ])
  assert.deepEqual([refused.status, opened.status], ['rejected', 'fulfilled'])
})

test('a lost answer from the node is not a failure, and a real fault keeps the release key out of its error', async (t) => {
  const { client, deployment } = localnet
  let mode: 'lose answer' | 'refuse' = 'refuse'
  const node = createServer(async (request, response) => {
    const body = await text(request)
    const sending = body.includes('eth_sendTransaction')
    if (sending && mode === 'refuse') {
      const error = { code: -32603, message: `cannot process ${body}` }
      return response.end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, error }))
    }
    const answer = await fetch(deployment.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    if (sending) return response.writeHead(400).end()
    response.end(await answer.text())
  }).listen(0, '127.0.0.1')
  await once(node, 'listening')
  t.after(() => { node.closeAllConnections(); node.close() })
  const relayAddress = (await client.localAddresses())[9]!
  const relay = new ChainRelay(`http://127.0.0.1:${(node.address() as AddressInfo).port}`, deployment.contract, relayAddress)

  // Capture what the client sends for a release, then pass it to the relay behind the faulty node.
  const { emailId: id } = await client.lookUpEmail('alex@work.example')
  let release: { ownerHash: Hex; releaseKey: Hex } | undefined
  const recorder = createServer(async (request, response) => {
    release = JSON.parse(await text(request))
    response.end('{}')
  }).listen(0, '127.0.0.1')
  await once(recorder, 'listening')
  t.after(() => { recorder.closeAllConnections(); recorder.close() })
  const recording = new OpidexClient(deployment, `http://127.0.0.1:${(recorder.address() as AddressInfo).port}`)
  await assert.rejects(recording.releaseEmail(casey, id), { message: 'The relay did not release this email' })
  const { ownerHash, releaseKey } = release!

  await assert.rejects(relay.release(id, ownerHash, releaseKey), (error: Error) => {
    assert.match(error.message, /^Relay failed: /)
    assert.ok(!inspect(error).includes(releaseKey.slice(2)))
    return true
  })
  assert.ok((await client.getEmailProfile(id))?.claim)
  mode = 'lose answer'
  await relay.release(id, ownerHash, releaseKey)
  assert.equal((await client.getEmailProfile(id))?.claim, null)
})

test('a one-sided review creates an unclaimed profile, and claiming the profile keeps its reviews', async () => {
  const { client, deployment } = localnet
  const sam = 'sam@example.com'
  const review = { address: casey, email: sam, ...complaint }
  await assert.rejects(client.submitEmailReview({ ...review, transactionId: 'pi_mock_northwind_001' }), {
    code: 'ENTITY_MISMATCH',
  })
  await assert.rejects(client.submitEmailReview({ ...review, title: '   ', transactionId: 'pi_mock_sam_001' }), {
    message: 'Review title is required',
  })
  assert.equal((await client.lookUpEmail(sam)).profile, null, 'a refused review must not create a profile')

  const { arweaveTxId } = await client.submitEmailReview({ ...review, transactionId: 'pi_mock_sam_001' })
  const { emailId, profile } = await client.lookUpEmail(sam)
  assert.deepEqual([profile?.claim, profile?.reviewCount], [null, 1])
  const stored = await (await fetch(`${deployment.arweaveUrl}/${arweaveTxId}`)).text()
  assert.ok(!stored.includes('sam'))

  // Whoever won the business email above gets two more. Only the two that they publish are shown as belonging together.
  const { emailId: business } = await client.lookUpEmail('hello@northwind.example')
  const owner = (await client.listClaimedEmails(casey)).some(({ id }) => id === business) ? casey : taylor
  const claimed = await claimEmail(owner, sam)
  assert.deepEqual([claimed.id, claimed.reviewCount], [emailId, 1])
  await claimEmail(owner, 'alex@example.com')
  // The payment names a tagged spelling of the same email. The review lands on the claimed profile.
  await client.submitEmailReview({ ...review, address: jordan, transactionId: 'pi_mock_sam_002' })
  assert.deepEqual((await client.listReviews(emailId)).map(({ handle }) => handle), ['casey', 'jordan'])
  await client.publishEmailLink(owner, emailId)
  await client.publishEmailLink(owner, business)
  const shown = (await client.listPublicEmails(owner)).map(({ id, reviewCount }) => [id, reviewCount])
  assert.deepEqual(shown.sort(), [[emailId, 2], [business, 0]].sort())

  await client.releaseEmail(owner, emailId)
  const released = await client.getEmailProfile(emailId)
  assert.deepEqual([released?.claim, released?.reviewCount], [null, 2])
})

test('relay transactions show neither the people nor the emails involved', async () => {
  const { deployment } = localnet
  const chain = createPublicClient({ transport: http(deployment.rpcUrl) })
  const claims = await chain.getContractEvents({
    address: deployment.contract, abi: opidexAbi, eventName: 'EmailClaimed', fromBlock: 0n,
  })
  assert.equal(claims.length, 6)
  for (const { transactionHash } of claims) {
    const { from, input } = await chain.getTransaction({ hash: transactionHash })
    for (const address of [casey, jordan, taylor]) {
      assert.notEqual(from.toLowerCase(), address.toLowerCase())
      assert.ok(!input.includes(address.slice(2).toLowerCase()))
    }
    assert.ok(!Buffer.from(input.slice(2), 'hex').toString('latin1').includes('example'))
  }
})

test('a message for a claim stops working when it is too old', async () => {
  const { client, deployment } = localnet
  const draft = await client.prepareEmailClaim(casey, 'sam@example.com')
  await createTestClient({ mode: 'anvil', transport: http(deployment.rpcUrl) }).mine({ blocks: 257 })
  await assert.rejects(client.claimEmail(draft, '', async () => '0x'), { code: 'CLAIM_EXPIRED' })
})
