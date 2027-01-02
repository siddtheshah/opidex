import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { inspect } from 'node:util'
import { ChainRelay } from '@opidex/attestor'
import { EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import { opidexAbi, type EmailClaimDraft, type ProfileTotal } from '@opidex/protocol'
import { BaseError, ContractFunctionRevertedError, createPublicClient, createTestClient, decodeFunctionData, http, publicActions, type Address, type Hex } from 'viem'
import { claimLocally, sendClaim } from './claim.ts'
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

const sendFrom = (email: string, draft: EmailClaimDraft) => sendClaim(localnet, { ...draft, email })

const claimEmail = (address: Address, email: string) => claimLocally(localnet, address, email, prove)

const emailIdOf = async (email: string) => (await localnet.client.lookUpEmail(email)).emailId

const heldBy = async (address: Address) => (await localnet.client.getClaimedProfile(address))!.emails.map(({ id }) => id)

const revertsWith = (...names: string[]) => (error: unknown) => {
  const revert = error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionRevertedError)
  assert.ok(names.includes((revert as ContractFunctionRevertedError).data!.errorName), String(error))
  return true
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
  const submit = (address: Address, change: Partial<EmailClaimDraft> = {}, sent = proof) =>
    client.claimEmail(address, { ...draft, ...change }, '', async () => sent)

  // Whoever sees this proof cannot use it for their own profile, or for another email account.
  const sam = await client.prepareEmailClaim(casey, 'sam@example.com')
  await assert.rejects(submit(jordan), revertsWith('InvalidEmailProof'))
  await assert.rejects(submit(casey, sam), revertsWith('InvalidEmailProof'))
  await assert.rejects(submit(casey, { signature: sam.signature }), revertsWith('InvalidAttestation'))
  const altered = `${proof.slice(0, 2000)}${proof[2000] === '0' ? '1' : '0'}${proof.slice(2001)}` as Hex
  for (const invalid of [altered, '0x', `0x${'00'.repeat(9536)}`] as const) {
    await assert.rejects(submit(casey, {}, invalid), revertsWith('InvalidEmailProof'))
  }

  await submit(casey)
  const claimed = await client.getEmailProfile(created.id)
  assert.equal(claimed?.claim?.owner.handle, 'casey')
  await assert.rejects(submit(casey), revertsWith('WrongClaimNumber'))
  await assert.rejects(client.releaseEmail(jordan, created.id), revertsWith('WrongEmailOwner'))
})

test('one profile holds several emails, and any of them leads to it', async () => {
  const { client } = localnet
  // This email account has no profile yet, so claiming it creates one.
  await claimEmail(casey, 'alex@work.example')
  const ids = [await emailIdOf('alex@example.com'), await emailIdOf('alex@work.example')]
  assert.deepEqual(await heldBy(casey), ids)
  for (const id of ids) assert.equal((await client.getEmailProfile(id))?.claim?.owner.address, casey)
  assert.deepEqual(await heldBy(jordan), [])
  assert.equal(await client.getClaimedProfile((await client.localAddresses())[8]!), null)
})

test('a profile cannot review a payment between two of its own emails', async () => {
  const { client } = localnet
  const own = { address: casey, email: 'alex@work.example', transactionId: 'pi_mock_alex_self', payerEmail: 'alex@example.com', ...complaint }
  await assert.rejects(client.submitEmailReview(own), { message: 'You cannot review a payment between two emails of your own profile' })
  assert.deepEqual(await client.listReports(), [])
})

test('the mailbox decides: a new proof moves an email account to another profile', async () => {
  const { client } = localnet
  const emailId = await emailIdOf('alex@example.com')
  await claimEmail(jordan, 'alex@example.com')
  assert.deepEqual(await heldBy(jordan), [emailId])
  assert.deepEqual(await heldBy(casey), [await emailIdOf('alex@work.example')])
  await assert.rejects(client.releaseEmail(casey, emailId), revertsWith('WrongEmailOwner'))
  await client.releaseEmail(jordan, emailId)
  assert.equal((await client.getEmailProfile(emailId))?.claim, null)
  await assert.rejects(client.releaseEmail(jordan, emailId), revertsWith('EmailNotClaimed'))
})

test('simultaneous claims of one email leave one owner, and the loser learns why', async () => {
  const { client } = localnet
  const email = 'hello@northwind.example'
  const proven: [Address, EmailClaimDraft, Hex][] = []
  for (const address of [casey, taylor]) {
    const draft = await client.prepareEmailClaim(address, email)
    proven.push([address, draft, await prove(await sendFrom(email, draft), draft)])
  }
  const results = await Promise.allSettled(
    proven.map(([address, draft, proof]) => client.claimEmail(address, draft, '', async () => proof)),
  )
  const failures = results.filter((result) => result.status === 'rejected')
  assert.equal(failures.length, 1)
  assert.ok(revertsWith('WrongClaimNumber')(failures[0]!.reason))
  const emailId = await emailIdOf(email)
  const held = await Promise.all([casey, taylor].map(heldBy))
  assert.equal(held.flat().filter((id) => id === emailId).length, 1)
})

test('simultaneous requests for different emails all succeed', async () => {
  const { client } = localnet
  const created = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => client.createEmailProfile(`person${n}@example.com`)))
  assert.equal(new Set(created.map(({ id }) => id)).size, 6)
  // Opening the same one again changes nothing, and does not block the ones after it.
  const [again, opened] = await Promise.all([client.createEmailProfile('person1@example.com'), client.createEmailProfile('person7@example.com')])
  assert.equal(again.id, created[0]!.id)
  assert.notEqual(opened.id, again.id)
})

test('a lost answer from the node is not a failure, and a real fault keeps the calldata out of its error', async (t) => {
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

  // Take the attestor's signature from a transaction, then undo that transaction.
  const chain = createTestClient({ mode: 'anvil', transport: http(deployment.rpcUrl) }).extend(publicActions)
  const snapshot = await chain.snapshot()
  const { id } = await client.createEmailProfile('person8@example.com')
  const [opened] = await chain.getContractEvents({
    address: deployment.contract, abi: opidexAbi, eventName: 'EmailProfileOpened', args: { emailId: id }, fromBlock: 0n,
  })
  const { input } = await chain.getTransaction({ hash: opened!.transactionHash })
  const signature = decodeFunctionData({ abi: opidexAbi, data: input }).args![1] as Hex
  await chain.revert({ id: snapshot })
  assert.equal(await client.getEmailProfile(id), null)

  await assert.rejects(relay.open(id, `0x${'cd'.repeat(65)}`), { code: 'INVALID_ATTESTATION' })
  await assert.rejects(relay.open(id, signature), (error: Error) => {
    assert.match(error.message, /^Relay failed: /)
    assert.ok(!inspect(error).includes(signature.slice(2)))
    return true
  })
  assert.equal(await client.getEmailProfile(id), null)
  mode = 'lose answer'
  // The transaction is mined only after its answer is lost.
  await chain.setAutomine(false)
  try {
    const opening = relay.open(id, signature)
    while ((await chain.getTxpoolStatus()).pending === 0) await delay(20)
    await delay(300)
    await chain.mine({ blocks: 1 })
    await opening
  } finally {
    await chain.setAutomine(true)
  }
  assert.ok(await client.getEmailProfile(id))
})

test('a one-sided review creates an unclaimed profile, and claiming the profile keeps its reviews', async () => {
  const { client, deployment } = localnet
  const sam = 'sam@example.com'
  await claimEmail(casey, 'alex@example.com')
  const review = { address: casey, email: sam, payerEmail: 'alex@example.com', ...complaint }
  await assert.rejects(client.submitEmailReview({ ...review, transactionId: 'pi_mock_northwind_001' }), {
    code: 'ENTITY_MISMATCH',
  })
  await assert.rejects(client.submitEmailReview({ ...review, title: '   ', transactionId: 'pi_mock_sam_001' }), {
    message: 'Review title is required',
  })
  assert.equal((await client.lookUpEmail(sam)).profile, null, 'a refused review must not create a profile')
  assert.deepEqual(await client.listReports(), [], 'a refused review must not report the payment')

  const { arweaveTxId } = await client.submitEmailReview({ ...review, transactionId: 'pi_mock_sam_001' })
  const { emailId, profile } = await client.lookUpEmail(sam)
  assert.deepEqual([profile?.claim, profile?.reviewCount], [null, 1])
  // One profile per page, so that this covers several pages.
  const index = async () =>
    (await client.listProfiles(1)).map(({ id, name, reviewCount, totals }) => [name ?? id, reviewCount, amountsOf(totals)])
  const amountsOf = (totals: ProfileTotal[]) => totals.map(({ reviewed, volume, currency }) => `${reviewed}/${volume} ${currency}`).join()
  assert.deepEqual(await index(), [[emailId, 1, '40000/0 USD']])
  const stored = await (await fetch(`${deployment.arweaveUrl}/${arweaveTxId}`)).text()
  assert.ok(!stored.includes('sam'))

  // Jordan already holds one email. Absorbing this one adds its review to the same profile.
  await claimEmail(jordan, 'alex@example.com')
  await claimEmail(jordan, sam)
  const held = [await emailIdOf('alex@example.com'), emailId]
  const profileOf = async (address: Address) => {
    const { reviewCount, emails } = (await client.getClaimedProfile(address))!
    return { reviewCount, emails: emails.map(({ id }) => id) }
  }
  assert.deepEqual(await profileOf(jordan), { reviewCount: 1, emails: held })
  // The payment names a tagged spelling of the same email. The review lands on the same profile.
  await claimEmail(taylor, 'hello@northwind.example')
  await client.submitEmailReview({ ...review, address: taylor, payerEmail: 'hello@northwind.example', transactionId: 'pi_mock_sam_002' })
  const authors = async (address: Address) => (await client.listProfileReviews(address)).map(({ handle }) => handle)
  assert.deepEqual(await authors(jordan), ['casey', 'taylor'])

  // Moving the email on takes its reviews along, and does not clear the profile that had it.
  await claimEmail(taylor, sam)
  assert.deepEqual(await authors(taylor), ['casey', 'taylor'])
  await client.releaseEmail(jordan, held[0]!)
  assert.deepEqual(await profileOf(jordan), { reviewCount: 2, emails: [] })
  assert.deepEqual(await authors(jordan), ['casey', 'taylor'])
  // The email itself is listed only while nobody holds it.
  const both = [['jordan', 2, '60000/0 USD'], ['taylor', 2, '60000/0 USD']]
  assert.deepEqual(await index(), both)
  await client.releaseEmail(taylor, emailId)
  assert.deepEqual(await index(), [[emailId, 2, '60000/0 USD'], ...both])
  assert.equal((await client.listProfiles())[1]?.id, jordan)
  await claimEmail(taylor, sam)
  assert.deepEqual(await index(), both)

  // Taylor pays to count all sales of that email, which reports the one without a complaint. Jordan gets nothing from it.
  const sales = ['pi_mock_sam_001', 'pi_mock_sam_002', 'pi_mock_sam_003', 'pi_mock_sam_003']
  const reported = (await client.listReports()).length
  await assert.rejects(client.quoteVolume('alex@example.com', ['pi_mock_sam_001']), { code: 'NOT_THE_PAYEE' })
  await assert.rejects(client.quoteVolume(sam, ['pi_mock_sam_003', 'pi_invented']), { code: 'TRANSACTION_NOT_FOUND' })
  assert.equal((await client.listReports()).length, reported, 'a refused request must not report payments')
  const [quote, ...others] = await client.quoteVolume(sam, sales)
  assert.equal(others.length, 0)
  // $1,500 at 5% is $75, which is 0.03 ETH at the localnet price.
  assert.deepEqual([quote?.amount, quote?.currency, quote?.fee], [150000n, 'USD', 30_000_000_000_000_000n])
  assert.equal((await client.listReports()).length, reported + 1)
  await assert.rejects(client.payForVolume(jordan, quote!), revertsWith('WrongEmailOwner'))
  await client.payForVolume(taylor, quote!)
  assert.deepEqual(await index(), [both[0], ['taylor', 2, '60000/150000 USD']])
  assert.deepEqual(await client.quoteVolume(sam, sales), [], 'nothing is left to count')
})

test('a report leads to the profiles that hold its emails now', async () => {
  const { client } = localnet
  const report = await client.reportTransaction({ transactionId: 'pi_mock_sam_001', party: { email: 'alex@example.com' } })
  assert.equal((await client.getEmailProfile(report.payerId))?.claim, null)
  await claimEmail(casey, 'alex@example.com')
  assert.equal((await client.getEmailProfile(report.payerId))?.claim?.owner.handle, 'casey')
  assert.equal((await client.getEmailProfile(report.payeeId))?.claim?.owner.handle, 'taylor')
})

test('no transaction names an email, and the relay keeps whoever creates a profile out of it', async () => {
  const { client, deployment } = localnet
  const chain = createPublicClient({ transport: http(deployment.rpcUrl) })
  const relay = (await client.localAddresses())[9]!.toLowerCase()
  const events = await Promise.all((['EmailProfileOpened', 'EmailClaimed'] as const).map((eventName) =>
    chain.getContractEvents({ address: deployment.contract, abi: opidexAbi, eventName, fromBlock: 0n }),
  ))
  assert.ok(events.every((found) => found.length > 0))
  for (const { transactionHash } of events.flat()) {
    const { input } = await chain.getTransaction({ hash: transactionHash })
    assert.ok(!Buffer.from(input.slice(2), 'hex').toString('latin1').includes('example'))
  }
  const claims = new Set(events[1]!.map(({ transactionHash }) => transactionHash))
  for (const { transactionHash } of events[0]!.filter((opened) => !claims.has(opened.transactionHash))) {
    assert.equal((await chain.getTransaction({ hash: transactionHash })).from.toLowerCase(), relay)
  }
})

test('a message for a claim stops working when it is too old', async () => {
  const { client, deployment } = localnet
  const draft = await client.prepareEmailClaim(casey, 'sam@example.com')
  await createTestClient({ mode: 'anvil', transport: http(deployment.rpcUrl) }).mine({ blocks: 257 })
  await assert.rejects(client.claimEmail(casey, draft, '', async () => '0x'), revertsWith('ClaimCodeExpired'))
})
