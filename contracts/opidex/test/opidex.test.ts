import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  attestationDomain,
  attestationTypes,
  emailCommitment,
  emailOwnerHash,
  emailReleaseLock,
  encodeCurrency,
  entityIdFor,
  environmentSalt,
  opidexAbi,
  paymentKeyFor,
  ProofType,
  recordDomain,
  reportTypes,
  SEALED_REPORT_BYTES,
  type EmailClaim,
  type Payment,
  type SealedReport,
} from '@opidex/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  concat,
  createTestClient,
  encodeDeployData,
  http,
  keccak256,
  publicActions,
  toFunctionSelector,
  walletActions,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type Hex,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { startAnvil, type RunningNode } from '../../../scripts/localnet/processes.ts'
import { compileExactVerifier, compileOpidex, readCommittedAbiModule, renderAbiModule } from '../scripts/compile.ts'

const compiled = compileOpidex()
const compiledVerifier = compileExactVerifier()
const KEY_ROOT: Hex = `0x0${'6'.repeat(63)}`
const ENVIRONMENT = environmentSalt('test')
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
let verifier: Address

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

async function deploy(compiledContract: { abi: Abi; bytecode: Hex }, args: unknown[] = []): Promise<Address> {
  const hash = await chain.deployContract({ ...compiledContract, args, account: reviewer, chain: null })
  return (await chain.waitForTransactionReceipt({ hash })).contractAddress!
}

beforeEach(async () => {
  verifier ??= await deploy(compiledVerifier)
  contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, ENVIRONMENT])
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
const BLINDED: Hex = `0x00${'b1'.repeat(31)}`
const LINK_LIFETIME = 365 * 24 * 60 * 60

type RelayedWrite =
  | { functionName: 'openEmailProfile'; args: [Hex, Hex] }
  | { functionName: 'claimEmail'; args: [EmailClaim, Hex, Hex] }
  | { functionName: 'releaseEmail'; args: [Hex, Hex, Hex] }
  | { functionName: 'publishEmailLink'; args: [Hex, Hex, Hex] }
  | { functionName: 'reportTransaction'; args: [Hex, number, boolean, Hex, Hex] }

async function write(call: RelayedWrite, account = other) {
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
  const anchorBlock = (await chain.getBlockNumber({ cacheTime: 0 })) - 1n
  return { emailId, commitment: commitmentFor(reviewer), claimNumber: 1n, anchorBlock, blindedEmail: BLINDED, ...overrides }
}

const bind = ({ emailId: id, blindedEmail }: EmailClaim, signer = attestor) =>
  signer.signTypedData({
    domain: attestationDomain(chainId, contract), types: attestationTypes, primaryType: 'EmailBinding',
    message: { emailId: id, blindedEmail },
  })

const codeOf = ({ emailId: id, commitment, claimNumber, anchorBlock }: EmailClaim) =>
  chain.readContract({
    address: contract, abi: opidexAbi, functionName: 'claimCode', args: [id, commitment, claimNumber, anchorBlock],
  })

/** What ExactVerifier accepts for a claim. */
const proofOf = async (claim: EmailClaim, root = KEY_ROOT) =>
  keccak256(concat([root, claim.blindedEmail, await codeOf(claim)]))

const claimEmail = async (claim: EmailClaim, { signature, proof }: { signature?: Hex; proof?: Hex } = {}) =>
  write({ functionName: 'claimEmail', args: [claim, signature ?? (await bind(claim)), proof ?? (await proofOf(claim))] })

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
  assert.equal(profile.publicOwner, zeroAddress)
  const logs = await chain.getLogs({ address: contract, fromBlock: 0n })
  assert.ok(logs.length > 0)
  assert.ok(!JSON.stringify(logs.map(({ data, topics }) => [data, topics])).includes(reviewer.slice(2).toLowerCase()))
})

test('a claim needs a proof about this claim, this email and the registered keys', async () => {
  const valid = await emailClaim()
  const [signature, proof] = [await bind(valid), await proofOf(valid)]
  // An email for one claim cannot be used for another, so a thief who sees it gains nothing.
  await assert.rejects(claimEmail({ ...valid, commitment: commitmentFor(other) }, { signature, proof }), revertsWith('InvalidEmailProof'))
  await assert.rejects(
    claimEmail({ ...valid, anchorBlock: valid.anchorBlock - 1n }, { signature, proof }), revertsWith('InvalidEmailProof'),
  )
  await assert.rejects(claimEmail(valid, { proof: await proofOf(valid, zeroHash) }), revertsWith('InvalidEmailProof'))
  await assert.rejects(claimEmail(valid, { proof: '0x' }), revertsWith('InvalidEmailProof'))
  await claimEmail(valid, { signature, proof })
})

test('only the attestor says which email profile a blinded email belongs to', async () => {
  const valid = await emailClaim()
  const signature = await bind(valid)
  await assert.rejects(claimEmail(valid, { signature: await bind(valid, impostor) }), revertsWith('InvalidAttestation'))
  for (const change of [{ emailId: `0x${'e2'.repeat(32)}` }, { blindedEmail: `0x00${'b2'.repeat(31)}` }] as const) {
    await assert.rejects(claimEmail({ ...valid, ...change }, { signature }), revertsWith('InvalidAttestation'))
  }
  await assert.rejects(claimEmail(await emailClaim({ emailId: zeroHash })), revertsWith('InvalidEmailProfile'))
  await assert.rejects(claimEmail(await emailClaim({ commitment: zeroHash })), revertsWith('InvalidEmailClaim'))
  await assert.rejects(claimEmail(await emailClaim({ claimNumber: 2n })), revertsWith('WrongClaimNumber'))
})

test('a claim code fits one proof field, differs between contracts and stops working after 256 blocks', async () => {
  const claim = await emailClaim()
  const code = await codeOf(claim)
  assert.match(code, /^0x00/)
  const first = contract
  contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, ENVIRONMENT])
  assert.notEqual(await codeOf(claim), code)
  contract = first

  const [signature, proof] = [await bind(claim), await proofOf(claim)]
  await assert.rejects(codeOf({ ...claim, anchorBlock: claim.anchorBlock + 1000n }), revertsWith('ClaimCodeExpired'))
  await chain.mine({ blocks: 257 })
  await assert.rejects(claimEmail(claim, { signature, proof }), revertsWith('ClaimCodeExpired'))
})

test('the attestor, verifier and signing keys are required at deployment', async () => {
  const reverts = (args: unknown[], name: string) =>
    assert.rejects(chain.call({ account: reviewer, data: encodeDeployData({ ...compiled, args }) }), (error: Error) => {
      assert.ok(error.message.includes(toFunctionSelector(`${name}()`)), error.message)
      return true
    })
  await reverts([zeroAddress, verifier, KEY_ROOT, ENVIRONMENT], 'InvalidAttestor')
  await reverts([attestor.address, other, KEY_ROOT, ENVIRONMENT], 'InvalidEmailVerifier')
  await reverts([attestor.address, verifier, zeroHash, ENVIRONMENT], 'InvalidEmailVerifier')
  await reverts([attestor.address, verifier, KEY_ROOT, zeroHash], 'InvalidEnvironment')
})

test('a new proof of control replaces the claim, and an old email cannot bring it back', async () => {
  const first = await emailClaim()
  const [signature, proof] = [await bind(first), await proofOf(first)]
  await claimEmail(first, { signature, proof })
  await register(reviewer, 'casey_01')
  await write({ functionName: 'publishEmailLink', args: [emailId, SALT, RELEASE_LOCK] }, reviewer)
  await claimEmail(await emailClaim({ commitment: commitmentFor(other), claimNumber: 2n }))
  const profile = await emailProfile()
  assert.deepEqual([profile.commitment, profile.publicOwner], [commitmentFor(other), zeroAddress])
  await assert.rejects(claimEmail(first, { signature, proof }), revertsWith('WrongClaimNumber'))
  await assert.rejects(claimEmail({ ...first, claimNumber: 3n }, { signature, proof }), revertsWith('InvalidEmailProof'))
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

const report: SealedReport = {
  reportId: `0x${'a1'.repeat(32)}`, deadlineWeek: 2975, mocked: true, sealedReport: `0x${'5e'.repeat(SEALED_REPORT_BYTES)}`,
}

const signReport = (message: SealedReport, signer = attestor, environment = ENVIRONMENT) =>
  signer.signTypedData({ domain: recordDomain(environment), types: reportTypes, primaryType: 'TransactionReport', message })

const submitReport = ({ reportId, deadlineWeek, mocked, sealedReport }: SealedReport, signature: Hex, account = other) =>
  write({ functionName: 'reportTransaction', args: [reportId, deadlineWeek, mocked, sealedReport, signature] }, account)

const reportEvents = () =>
  chain.getContractEvents({ address: contract, abi: opidexAbi, eventName: 'TransactionReported', fromBlock: 0n, strict: true })

test('a report is recorded once, by any sender, with everything needed to replay it', async () => {
  const signature = await signReport(report)
  await submitReport(report, signature)
  await assert.rejects(submitReport(report, signature, reviewer), revertsWith('AlreadyReported'))
  assert.deepEqual((await reportEvents()).map(({ args }) => args), [{ ...report, signature }])
})

test('a report is accepted only as the attestor signed it', async () => {
  const signature = await signReport(report)
  const altered: Partial<SealedReport>[] = [
    { reportId: `0x${'a2'.repeat(32)}` }, { deadlineWeek: 2976 }, { mocked: false },
    { sealedReport: `0x${'5f'.repeat(SEALED_REPORT_BYTES)}` },
  ]
  for (const change of altered) {
    await assert.rejects(submitReport({ ...report, ...change }, signature), revertsWith('InvalidAttestation'))
  }
  await assert.rejects(submitReport(report, await signReport(report, impostor)), revertsWith('InvalidAttestation'))

  const invalid: Partial<SealedReport>[] = [
    { reportId: zeroHash }, { deadlineWeek: 0 }, { sealedReport: '0x' },
    { sealedReport: `0x${'5e'.repeat(SEALED_REPORT_BYTES + 1)}` },
  ]
  for (const change of invalid) {
    const message = { ...report, ...change }
    await assert.rejects(submitReport(message, await signReport(message)), revertsWith('InvalidReport'))
  }
  assert.equal((await reportEvents()).length, 0)
})

test('a report can be replayed on another chain, but not in another environment', async () => {
  await submitReport(report, await signReport(report))
  const [recorded] = await reportEvents()
  const firstChain = chain
  const firstVerifier = verifier
  const mirror = await startAnvil(0, chainId + 1)
  try {
    chain = connect(mirror.url)
    verifier = await deploy(compiledVerifier)
    contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, ENVIRONMENT])
    await submitReport(recorded!.args, recorded!.args.signature)
    assert.deepEqual((await reportEvents()).map(({ args }) => args), [recorded!.args])
  } finally {
    chain = firstChain
    verifier = firstVerifier
    await mirror.stop()
  }
  contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, environmentSalt('production')])
  await assert.rejects(submitReport(report, recorded!.args.signature), revertsWith('InvalidAttestation'))
})
