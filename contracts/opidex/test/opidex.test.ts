import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  attestationDomain,
  attestationTypes,
  emailCommitment,
  emailOwnerHash,
  emailReleaseLock,
  EmailProofType,
  encodeCurrency,
  entityIdFor,
  opidexAbi,
  paymentKeyFor,
  ProofType,
  type Payment,
} from '@opidex/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  createTestClient,
  http,
  publicActions,
  walletActions,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { startAnvil, type RunningNode } from '../../../scripts/localnet/processes.ts'
import { compileOpidex, readCommittedAbiModule, renderAbiModule } from '../scripts/compile.ts'

const compiled = compileOpidex()
const attestor = privateKeyToAccount(generatePrivateKey())
const impostor = privateKeyToAccount(generatePrivateKey())
const entityId = entityIdFor('mock', 'acct_1')
const ARWEAVE_ID: Hex = `0x${'ab'.repeat(32)}`
const CONTENT_HASH: Hex = `0x${'cd'.repeat(32)}`

let anvil: RunningNode
let chain: ReturnType<typeof connect>
let chainId: number
let reviewer: Address
let other: Address
let contract: Address

function connect(url: string) {
  return createTestClient({ mode: 'anvil', transport: http(url), pollingInterval: 20 })
    .extend(publicActions)
    .extend(walletActions)
}

before(async () => {
  anvil = await startAnvil()
  chain = connect(anvil.url)
  chainId = await chain.getChainId()
  ;[reviewer, other] = (await chain.getAddresses()) as [Address, Address]
})
after(() => anvil.stop())

beforeEach(async () => {
  const hash = await chain.deployContract({ ...compiled, args: [attestor.address], account: reviewer, chain: null })
  contract = (await chain.waitForTransactionReceipt({ hash })).contractAddress!
})

async function register(account: Address, handle: string) {
  const { request } = await chain.simulateContract({
    address: contract, abi: opidexAbi, account, functionName: 'registerProfile', args: [handle],
  })
  await chain.waitForTransactionReceipt({ hash: await chain.writeContract({ ...request, chain: null }) })
}

async function openEntity(name = 'Northwind Movers', signer = attestor) {
  const signature = await signer.signTypedData({
    domain: attestationDomain(chainId, contract),
    types: attestationTypes, primaryType: 'EntityProfile', message: { entityId, name },
  })
  const { request } = await chain.simulateContract({
    address: contract, abi: opidexAbi, account: other, functionName: 'openEntity', args: [entityId, name, signature],
  })
  await chain.waitForTransactionReceipt({ hash: await chain.writeContract({ ...request, chain: null }) })
}

async function payment(overrides: Partial<Payment> = {}): Promise<Payment> {
  const { timestamp } = await chain.getBlock()
  return {
    paymentKey: paymentKeyFor('mock', 'pi_1'),
    entityId,
    reviewer,
    amount: 128000n,
    currency: encodeCurrency('USD'),
    paidAt: 1_700_000_000n,
    proofType: ProofType.MockTransaction,
    expiresAt: timestamp + 900n,
    ...overrides,
  }
}

const sign = (message: Payment, signer = attestor, verifyingContract = contract) =>
  signer.signTypedData({
    domain: attestationDomain(chainId, verifyingContract), types: attestationTypes, primaryType: 'Payment', message,
  })

async function submit(
  message: Payment,
  { signature, account = reviewer, content = CONTENT_HASH }: { signature?: Hex; account?: Address; content?: Hex } = {},
) {
  const { request } = await chain.simulateContract({
    address: contract,
    abi: opidexAbi,
    account,
    functionName: 'submitReview',
    args: [message, signature ?? (await sign(message)), ARWEAVE_ID, content],
  })
  await chain.waitForTransactionReceipt({ hash: await chain.writeContract({ ...request, chain: null }) })
}

const revertsWith = (name: string) => (error: unknown) => {
  assert.ok(error instanceof BaseError)
  const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError)
  assert.equal((revert as ContractFunctionRevertedError | null)?.data?.errorName, name)
  return true
}

test('the committed ABI matches the contract source', () => {
  assert.equal(readCommittedAbiModule(), renderAbiModule(compiled.abi))
})

test('a registered customer publishes one review against an entity', async () => {
  await register(reviewer, 'casey_01')
  await openEntity()
  await submit(await payment())

  const read = { address: contract, abi: opidexAbi } as const
  const [review] = await chain.readContract({ ...read, functionName: 'listReviews', args: [entityId, 0n, 10n] })
  assert.equal(review?.reviewer, reviewer)
  assert.equal(review?.amount, 128000n)
  assert.equal(review?.arweaveTxId, ARWEAVE_ID)
  assert.equal(review?.contentHash, CONTENT_HASH)
  const entity = await chain.readContract({ ...read, functionName: 'getEntity', args: [entityId] })
  assert.equal(entity.reviewCount, 1n)
})

test('reviewed volume is kept separately per currency', async () => {
  await register(reviewer, 'casey_01')
  await openEntity()
  await submit(await payment({ amount: 100n }))
  await submit(await payment({ amount: 50n, paymentKey: paymentKeyFor('mock', 'pi_2') }))
  await submit(await payment({ amount: 7n, paymentKey: paymentKeyFor('mock', 'pi_3'), currency: encodeCurrency('EUR') }))
  const volume = (code: string) =>
    chain.readContract({
      address: contract, abi: opidexAbi, functionName: 'reviewedVolume', args: [entityId, encodeCurrency(code)],
    })
  assert.equal(await volume('USD'), 150n)
  assert.equal(await volume('EUR'), 7n)
})

test('a payment cannot be reviewed twice, even by another profile', async () => {
  await register(reviewer, 'casey_01')
  await register(other, 'jordan')
  await openEntity()
  await submit(await payment())
  await assert.rejects(submit(await payment()), revertsWith('PaymentAlreadyReviewed'))
  await assert.rejects(submit(await payment({ reviewer: other }), { account: other }), revertsWith('PaymentAlreadyReviewed'))
})

test('only a current attestation issued to the caller for this contract is accepted', async () => {
  await register(reviewer, 'casey_01')
  await register(other, 'jordan')
  await openEntity()
  const valid = await payment()

  await assert.rejects(submit(valid, { signature: await sign(valid, impostor) }), revertsWith('InvalidAttestation'))
  await assert.rejects(submit(valid, { signature: '0x1234' }), revertsWith('InvalidAttestation'))
  await assert.rejects(submit(valid, { signature: await sign(valid, attestor, other) }), revertsWith('InvalidAttestation'))
  await assert.rejects(submit(valid, { account: other }), revertsWith('WrongReviewer'))
  await assert.rejects(submit(await payment({ expiresAt: 1n })), revertsWith('AttestationExpired'))

  const signature = await sign(valid)
  const altered: Partial<Payment>[] = [
    { amount: 1n },
    { currency: encodeCurrency('EUR') },
    { paidAt: 1n },
    { proofType: ProofType.StripeReceipt },
    { paymentKey: paymentKeyFor('mock', 'pi_other') },
    { expiresAt: valid.expiresAt + 1n },
  ]
  for (const change of altered) {
    await assert.rejects(submit({ ...valid, ...change }, { signature }), revertsWith('InvalidAttestation'))
  }
})

test('a review needs a registered profile, an open profile, a payment and content', async () => {
  await assert.rejects(submit(await payment()), revertsWith('NotRegistered'))
  await register(reviewer, 'casey_01')
  await assert.rejects(submit(await payment()), revertsWith('UnknownEntity'))
  await openEntity()
  await assert.rejects(submit(await payment({ amount: 0n })), revertsWith('InvalidPayment'))
  await assert.rejects(submit(await payment(), { content: `0x${'00'.repeat(32)}` }), revertsWith('InvalidContent'))
})

test('profiles need an attested name and open once', async () => {
  await assert.rejects(openEntity('Northwind Movers', impostor), revertsWith('InvalidAttestation'))
  await assert.rejects(openEntity(''), revertsWith('InvalidEntity'))
  await openEntity()
  await assert.rejects(openEntity(), revertsWith('EntityExists'))
})

test('handles are unique, permanent and limited to a safe alphabet', async () => {
  for (const handle of ['ab', 'a'.repeat(33), 'Casey', 'casey!', 'cаsey']) {
    await assert.rejects(register(reviewer, handle), revertsWith('InvalidHandle'))
  }
  await register(reviewer, 'casey_01')
  await assert.rejects(register(reviewer, 'second'), revertsWith('AlreadyRegistered'))
  await assert.rejects(register(other, 'casey_01'), revertsWith('HandleTaken'))
})

test('lists return partial and empty pages at the end', async () => {
  await register(reviewer, 'casey_01')
  await openEntity()
  await submit(await payment())
  const page = (offset: bigint, limit: bigint) =>
    chain.readContract({
      address: contract, abi: opidexAbi, functionName: 'listReviews', args: [entityId, offset, limit],
    })
  assert.equal((await page(0n, 50n)).length, 1)
  assert.equal((await page(1n, 50n)).length, 0)
  assert.equal((await page(0n, 0n)).length, 0)
})

const emailId: Hex = `0x${'e1'.repeat(32)}`
const SALT: Hex = `0x${'5a'.repeat(32)}`
const RELEASE_KEY: Hex = `0x${'7e'.repeat(32)}`
const RELEASE_LOCK = emailReleaseLock(RELEASE_KEY)
const LINK_LIFETIME = 365 * 24 * 60 * 60

type EmailWrite =
  | { functionName: 'openEmailProfile'; args: [Hex, Hex] }
  | { functionName: 'claimEmail'; args: [EmailClaim, Hex] }
  | { functionName: 'releaseEmail'; args: [Hex, Hex, Hex] }
  | { functionName: 'publishEmailLink'; args: [Hex, Hex, Hex] }

interface EmailClaim {
  emailId: Hex
  commitment: Hex
  claimNumber: bigint
  proofType: number
  expiresAt: bigint
}

async function write(call: EmailWrite, account = other) {
  const { request } = await chain.simulateContract({ address: contract, abi: opidexAbi, account, ...call } as never)
  await chain.waitForTransactionReceipt({ hash: await chain.writeContract({ ...(request as object), chain: null } as never) })
}

async function openEmail(id = emailId, signer = attestor) {
  const signature = await signer.signTypedData({
    domain: attestationDomain(chainId, contract), types: attestationTypes, primaryType: 'EmailProfile', message: { emailId: id },
  })
  await write({ functionName: 'openEmailProfile', args: [id, signature] })
}

const commitmentFor = (owner: Address, id = emailId) => emailCommitment(id, emailOwnerHash(owner, SALT), RELEASE_LOCK)

async function emailClaim(overrides: Partial<EmailClaim> = {}): Promise<EmailClaim> {
  const { timestamp } = await chain.getBlock()
  return {
    emailId, commitment: commitmentFor(reviewer), claimNumber: 1n, proofType: EmailProofType.MockMailbox,
    expiresAt: timestamp + 900n, ...overrides,
  }
}

const signClaim = (message: EmailClaim, signer = attestor) =>
  signer.signTypedData({
    domain: attestationDomain(chainId, contract), types: attestationTypes, primaryType: 'EmailClaim', message,
  })

const claimEmail = async (claim: EmailClaim, signature?: Hex) =>
  write({ functionName: 'claimEmail', args: [claim, signature ?? (await signClaim(claim))] })

const emailProfile = (id = emailId) =>
  chain.readContract({ address: contract, abi: opidexAbi, functionName: 'getEmailProfile', args: [id] })

test('anyone can open an unclaimed email profile once, with an attested ID', async () => {
  assert.equal((await emailProfile()).openedAt, 0n)
  await assert.rejects(openEmail(emailId, impostor), revertsWith('InvalidAttestation'))
  await assert.rejects(openEmail(zeroHash), revertsWith('InvalidEmailProfile'))
  await openEmail()
  const profile = await emailProfile()
  assert.ok(profile.openedAt > 0n)
  assert.deepEqual([profile.commitment, profile.claimCount, profile.publicOwner], [zeroHash, 0n, zeroAddress])
  await assert.rejects(openEmail(), revertsWith('EmailProfileExists'))
})

test('claiming opens a missing profile, and never shows the owner', async () => {
  const claim = await emailClaim()
  await claimEmail(claim)
  const profile = await emailProfile()
  assert.equal(profile.commitment, commitmentFor(reviewer))
  assert.equal(profile.proofType, EmailProofType.MockMailbox)
  assert.equal(profile.publicOwner, zeroAddress)
  const logs = await chain.getLogs({ address: contract, fromBlock: 0n })
  assert.ok(logs.length > 0)
  assert.ok(!JSON.stringify(logs.map(({ data, topics }) => [data, topics])).includes(reviewer.slice(2).toLowerCase()))
})

test('only a current, unaltered claim attestation is accepted', async () => {
  const valid = await emailClaim()
  await assert.rejects(claimEmail(valid, await signClaim(valid, impostor)), revertsWith('InvalidAttestation'))
  await assert.rejects(claimEmail(await emailClaim({ expiresAt: 1n })), revertsWith('AttestationExpired'))
  await assert.rejects(claimEmail(await emailClaim({ commitment: zeroHash })), revertsWith('InvalidEmailClaim'))
  await assert.rejects(claimEmail(await emailClaim({ proofType: 0 })), revertsWith('InvalidEmailClaim'))
  await assert.rejects(claimEmail(await emailClaim({ claimNumber: 2n })), revertsWith('WrongClaimNumber'))
  await assert.rejects(claimEmail(await emailClaim({ emailId: zeroHash })), revertsWith('InvalidEmailProfile'))
  const signature = await signClaim(valid)
  const altered: Partial<EmailClaim>[] = [
    { emailId: `0x${'e2'.repeat(32)}` },
    { commitment: commitmentFor(other) },
    { proofType: EmailProofType.SignedMessage },
    { expiresAt: valid.expiresAt + 1n },
  ]
  for (const change of altered) {
    await assert.rejects(claimEmail({ ...valid, ...change }, signature), revertsWith('InvalidAttestation'))
  }
})

test('a new proof of control replaces the claim, and an old attestation cannot bring it back', async () => {
  const first = await emailClaim()
  const signature = await signClaim(first)
  await claimEmail(first, signature)
  await register(reviewer, 'casey_01')
  await write({ functionName: 'publishEmailLink', args: [emailId, SALT, RELEASE_LOCK] }, reviewer)
  await claimEmail(await emailClaim({ commitment: commitmentFor(other), claimNumber: 2n }))
  const profile = await emailProfile()
  assert.deepEqual([profile.commitment, profile.publicOwner], [commitmentFor(other), zeroAddress])
  await assert.rejects(claimEmail(first, signature), revertsWith('WrongClaimNumber'))
  await assert.rejects(
    write({ functionName: 'releaseEmail', args: [emailId, emailOwnerHash(reviewer, SALT), RELEASE_KEY] }), revertsWith('WrongEmailOwner'),
  )
})

test('releasing or losing a claim keeps the profile and its reviews', async () => {
  await register(reviewer, 'casey_01')
  await claimEmail(await emailClaim())
  await submit(await payment({ entityId: emailId }))
  const ownerHash = emailOwnerHash(reviewer, SALT)
  await assert.rejects(
    write({ functionName: 'releaseEmail', args: [emailId, emailOwnerHash(other, SALT), RELEASE_KEY] }), revertsWith('WrongEmailOwner'),
  )
  await write({ functionName: 'releaseEmail', args: [emailId, ownerHash, RELEASE_KEY] })
  const released = await emailProfile()
  assert.deepEqual([released.commitment, released.claimCount, released.reviewCount], [zeroHash, 1n, 1n])
  await assert.rejects(write({ functionName: 'releaseEmail', args: [emailId, ownerHash, RELEASE_KEY] }), revertsWith('EmailNotClaimed'))

  await claimEmail(await emailClaim({ claimNumber: 2n }))
  assert.equal((await emailProfile()).reviewCount, 1n)
  const snapshot = await chain.snapshot()
  try {
    await chain.increaseTime({ seconds: LINK_LIFETIME + 1 })
    await chain.mine({ blocks: 1 })
    const expired = await emailProfile()
    assert.deepEqual([expired.commitment, expired.linkExpiresAt, expired.reviewCount], [zeroHash, 0n, 1n])
    await assert.rejects(
      write({ functionName: 'publishEmailLink', args: [emailId, SALT, RELEASE_LOCK] }, reviewer), revertsWith('EmailNotClaimed'),
    )
    await claimEmail(await emailClaim({ claimNumber: 3n }))
    assert.equal((await emailProfile()).commitment, commitmentFor(reviewer))
  } finally {
    await chain.revert({ id: snapshot })
  }
})

test('only the hidden owner can make a link public, and one profile can hold several', async () => {
  const second: Hex = `0x${'e2'.repeat(32)}`
  await claimEmail(await emailClaim())
  await claimEmail(await emailClaim({ emailId: second, commitment: commitmentFor(reviewer, second) }))
  const publish = (id: Hex, account: Address) => write({ functionName: 'publishEmailLink', args: [id, SALT, RELEASE_LOCK] }, account)
  await assert.rejects(publish(emailId, reviewer), revertsWith('NotRegistered'))
  await register(reviewer, 'casey_01')
  await register(other, 'jordan')
  await assert.rejects(publish(emailId, other), revertsWith('WrongEmailOwner'))
  await publish(emailId, reviewer)
  await publish(second, reviewer)
  const page = await chain.readContract({
    address: contract, abi: opidexAbi, functionName: 'listEmailProfiles', args: [0n, 10n],
  })
  assert.deepEqual(page.map(({ id, publicOwner }) => [id, publicOwner]), [[emailId, reviewer], [second, reviewer]])
})

test('what an owner publishes cannot be used to release their claim', async () => {
  await register(reviewer, 'casey_01')
  await claimEmail(await emailClaim())
  await write({ functionName: 'publishEmailLink', args: [emailId, SALT, RELEASE_LOCK] }, reviewer)
  const ownerHash = emailOwnerHash(reviewer, SALT)
  for (const shown of [SALT, RELEASE_LOCK, ownerHash, commitmentFor(reviewer), zeroHash]) {
    await assert.rejects(write({ functionName: 'releaseEmail', args: [emailId, ownerHash, shown] }), revertsWith('WrongEmailOwner'))
  }
  assert.equal((await emailProfile()).publicOwner, reviewer)
  await write({ functionName: 'releaseEmail', args: [emailId, ownerHash, RELEASE_KEY] })
  assert.equal((await emailProfile()).commitment, zeroHash)
})

test('businesses and email profiles stay in separate lists', async () => {
  await openEntity()
  await openEmail()
  const read = { address: contract, abi: opidexAbi, args: [0n, 10n] } as const
  const entities = await chain.readContract({ ...read, functionName: 'listEntities' })
  const emails = await chain.readContract({ ...read, functionName: 'listEmailProfiles' })
  assert.deepEqual([entities.map(({ id }) => id), emails.map(({ id }) => id)], [[entityId], [emailId]])
  assert.equal((await emailProfile(entityId)).openedAt, 0n)
})
