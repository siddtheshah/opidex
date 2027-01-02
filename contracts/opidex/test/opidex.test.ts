import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  attestationDomain,
  attestationTypes,
  encodeCurrency,
  entityIdFor,
  environmentSalt,
  opidexAbi,
  paymentKeyFor,
  ProfileKind,
  ProofType,
  recordDomain,
  reportTypes,
  SEALED_REPORT_BYTES,
  ticketTypes,
  type EmailClaim,
  type ReviewTicket,
  type SealedReport,
  type VolumeStatement,
} from '@opidex/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  concat,
  createTestClient,
  encodeDeployData,
  http,
  keccak256,
  pad,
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
const FEE_BPS = 500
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
/** Writes the reviews of emails that the other two hold. */
let critic: Address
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
  ;[reviewer, other, critic] = (await chain.getAddresses()) as [Address, Address, Address]
})
after(() => anvil.stop())

async function deploy(compiledContract: { abi: Abi; bytecode: Hex }, args: unknown[] = []): Promise<Address> {
  const hash = await chain.deployContract({ ...compiledContract, args, account: reviewer, chain: null })
  return (await chain.waitForTransactionReceipt({ hash })).contractAddress!
}

beforeEach(async () => {
  verifier ??= await deploy(compiledVerifier)
  contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, ENVIRONMENT, FEE_BPS])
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

/** The email that pays in these tests. */
const payerId: Hex = `0x${'e9'.repeat(32)}`

/** The ticket of a payment from the reviewer's email to the business, which `allowReviews` reports. */
const ticket = (overrides: Partial<ReviewTicket> = {}): ReviewTicket => ({
  id: paymentKeyFor('mock', 'pi_1'),
  reportId: report.reportId,
  payerId,
  payeeId: entityId,
  amount: 100000n,
  currency: encodeCurrency('USD'),
  proofType: ProofType.MockTransaction,
  ...overrides,
})

const sign = (message: ReviewTicket, signer = attestor, environment = ENVIRONMENT) =>
  signer.signTypedData({ domain: recordDomain(environment), types: ticketTypes, primaryType: 'ReviewTicket', message })

async function submit(
  message = ticket(),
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

const currentWeek = async () => Number((await chain.getBlock()).timestamp / 604_800n)

/** Reports the payment, with two years left to review it, and gives the email that paid to a registered profile. */
async function allowReviews(owner = reviewer) {
  await register(owner, owner === critic ? 'critic' : 'casey_01')
  const message = { ...report, deadlineWeek: (await currentWeek()) + 104 }
  await submitReport(message, await signReport(message))
  await claimEmail(await emailClaim({ emailId: payerId }), { owner })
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

test('whoever holds the email that paid publishes one review against an entity', async () => {
  await allowReviews()
  await openEntity()
  await submit()

  const read = { address: contract, abi: opidexAbi } as const
  const [review] = await chain.readContract({ ...read, functionName: 'listReviews', args: [entityId, 0n, 10n] })
  assert.equal(review?.reviewer, reviewer)
  assert.equal(review?.ticketId, ticket().id)
  assert.equal(review?.amount, 100000n)
  assert.equal(review?.deadlineWeek, (await currentWeek()) + 104)
  assert.equal(review?.arweaveTxId, ARWEAVE_ID)
  assert.equal(review?.contentHash, CONTENT_HASH)
  const entity = await chain.readContract({ ...read, functionName: 'getEntity', args: [entityId] })
  assert.equal(entity.reviewCount, 1n)
  const [event] = await chain.getContractEvents({ ...read, eventName: 'ReviewSubmitted', fromBlock: 0n, strict: true })
  assert.equal(event?.args.reportId, report.reportId)
})

test('the first review puts a profile in the index, and totals keep currencies and kinds of proof apart', async () => {
  await allowReviews()
  await openEntity()
  assert.deepEqual(await indexed(), [], 'a profile without reviews is not listed')
  await submit(ticket({ amount: 100n }))
  await submit(ticket({ amount: 50n, id: paymentKeyFor('mock', 'pi_2') }))
  await submit(ticket({ amount: 7n, id: paymentKeyFor('mock', 'pi_3'), currency: encodeCurrency('EUR') }))
  await submit(ticket({ amount: 3n, id: paymentKeyFor('mock', 'pi_4'), proofType: ProofType.StripeReceipt }))
  assert.deepEqual(await indexed(), [{
    id: entityId, kind: ProfileKind.Business, name: 'Northwind Movers', holder: zeroAddress,
    totals: [
      { currency: encodeCurrency('USD'), proofType: ProofType.MockTransaction, reviewCount: 2n, reviewed: 150n, volume: 0n },
      { currency: encodeCurrency('EUR'), proofType: ProofType.MockTransaction, reviewCount: 1n, reviewed: 7n, volume: 0n },
      { currency: encodeCurrency('USD'), proofType: ProofType.StripeReceipt, reviewCount: 1n, reviewed: 3n, volume: 0n },
    ],
  }])
})

test('the index lists an email beside the profiles that count its reviews, and names who holds it', async () => {
  await registerBoth()
  await allowReviews(critic)
  await openEntity()
  await submit(ticket(), { account: critic })
  await openEmail()
  await reviewEmail(2)
  // Claiming an email without reviews adds nothing.
  await claimEmail(await emailClaim({ emailId: secondEmail }), { owner: other })
  const summary = async () =>
    (await indexed()).map(({ id, kind, name, holder, totals }) => [id, kind, name, holder, totals.length])
  const business = [entityId, ProfileKind.Business, 'Northwind Movers', zeroAddress, 1]
  assert.deepEqual(await summary(), [business, [emailId, ProfileKind.Email, '', zeroAddress, 1]])

  await claimEmail(await emailClaim())
  const casey = [ownerId(reviewer), ProfileKind.Registered, 'casey_01', zeroAddress, 1]
  assert.deepEqual(await summary(), [business, [emailId, ProfileKind.Email, '', reviewer, 1], casey])
  await releaseEmail(reviewer)
  // The next review is in another currency, and counts only for the email.
  await reviewEmail(3)
  assert.deepEqual(await summary(), [business, [emailId, ProfileKind.Email, '', zeroAddress, 2], casey])
  await claimEmail(await emailClaim({ claimNumber: 2n }))
  assert.deepEqual((await summary())[2], [...casey.slice(0, 4), 2])
  await heldEmails(reviewer)

  const page = (offset: bigint, limit: bigint) =>
    chain.readContract({ address: contract, abi: opidexAbi, functionName: 'listProfiles', args: [offset, limit] })
  assert.deepEqual((await page(1n, 1n)).map(({ id }) => id), [emailId])
  assert.deepEqual(await page(3n, 5n), [])
  assert.equal(await chain.readContract({ address: contract, abi: opidexAbi, functionName: 'profileCount' }), 3n)
})

test('a payment cannot be reviewed twice, even after a correction or by the next holder of the email', async () => {
  await allowReviews()
  await openEntity()
  await submit()
  await assert.rejects(submit(), revertsWith('PaymentAlreadyReviewed'))
  // A corrected payment has another report, but the same ticket ID.
  const corrected = { ...report, reportId: `0x${'a2'.repeat(32)}`, deadlineWeek: (await currentWeek()) + 1 } as const
  await submitReport(corrected, await signReport(corrected))
  await assert.rejects(submit(ticket({ reportId: corrected.reportId, amount: 90000n })), revertsWith('PaymentAlreadyReviewed'))
  await register(other, 'jordan')
  await claimEmail(await emailClaim({ emailId: payerId, claimNumber: 2n }), { owner: other })
  await assert.rejects(submit(ticket(), { account: other }), revertsWith('PaymentAlreadyReviewed'))
})

test('a ticket is accepted only as the attestor signed it, in this environment', async () => {
  await allowReviews()
  await openEntity()
  const valid = ticket()
  await assert.rejects(submit(valid, { signature: await sign(valid, impostor) }), revertsWith('InvalidAttestation'))
  await assert.rejects(submit(valid, { signature: '0x1234' }), revertsWith('InvalidAttestation'))
  const elsewhere = await sign(valid, attestor, environmentSalt('production'))
  await assert.rejects(submit(valid, { signature: elsewhere }), revertsWith('InvalidAttestation'))

  const signature = await sign(valid)
  const altered: Partial<ReviewTicket>[] = [
    { id: paymentKeyFor('mock', 'pi_other') },
    { reportId: `0x${'a2'.repeat(32)}` },
    { payerId: emailId },
    { payeeId: emailId },
    { amount: 1n },
    { currency: encodeCurrency('EUR') },
    { proofType: ProofType.StripeReceipt },
  ]
  for (const change of altered) {
    await assert.rejects(submit({ ...valid, ...change }, { signature }), revertsWith('InvalidAttestation'))
  }
})

test('a review needs a report whose deadline has not passed', async () => {
  await allowReviews()
  await openEntity()
  const closing = { ...report, reportId: `0x${'a2'.repeat(32)}`, deadlineWeek: (await currentWeek()) + 1 } as const
  const late = ticket({ reportId: closing.reportId })
  await assert.rejects(submit(late), revertsWith('NotReported'))
  await submitReport(closing, await signReport(closing))
  const snapshot = await chain.snapshot()
  try {
    const deadline = BigInt(closing.deadlineWeek) * 604_800n
    await chain.setNextBlockTimestamp({ timestamp: deadline })
    await chain.mine({ blocks: 1 })
    await assert.rejects(submit(late), revertsWith('ReviewsClosed'))
  } finally {
    await chain.revert({ id: snapshot })
  }
  await submit(late)
})

test('only a profile that holds the email that paid now can review', async () => {
  await allowReviews()
  await openEntity()
  await assert.rejects(submit(ticket(), { account: other }), revertsWith('PayerEmailNotHeld'))
  await register(other, 'jordan')
  await assert.rejects(submit(ticket(), { account: other }), revertsWith('PayerEmailNotHeld'))
  await releaseEmail(reviewer, payerId)
  await assert.rejects(submit(), revertsWith('PayerEmailNotHeld'))
  await claimEmail(await emailClaim({ emailId: payerId, claimNumber: 2n }))
  const snapshot = await chain.snapshot()
  try {
    await expireLinks()
    await assert.rejects(submit(), revertsWith('PayerEmailNotHeld'))
  } finally {
    await chain.revert({ id: snapshot })
  }
  await submit()
})

test('a payment between two emails of one profile cannot be reviewed', async () => {
  await allowReviews()
  await claimEmail(await emailClaim())
  const own = ticket({ payeeId: emailId })
  await assert.rejects(submit(own), revertsWith('SelfReview'))
  // Once someone else proves control of the email that was paid, it is a payment between two profiles.
  await register(other, 'jordan')
  await claimEmail(await emailClaim({ claimNumber: 2n }), { owner: other })
  await submit(own)
})

test('a review needs an open profile, a rounded amount and content', async () => {
  await allowReviews()
  await assert.rejects(submit(), revertsWith('UnknownEntity'))
  await openEntity()
  for (const amount of [0n, 11n, 128000n, 100001n]) {
    await assert.rejects(submit(ticket({ amount })), revertsWith('InvalidTicket'))
  }
  await assert.rejects(submit(ticket({ id: zeroHash })), revertsWith('InvalidTicket'))
  await assert.rejects(submit(ticket(), { content: zeroHash }), revertsWith('InvalidContent'))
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
  await allowReviews()
  await openEntity()
  await submit()
  const page = (offset: bigint, limit: bigint) =>
    chain.readContract({
      address: contract, abi: opidexAbi, functionName: 'listReviews', args: [entityId, offset, limit],
    })
  assert.equal((await page(0n, 50n)).length, 1)
  assert.equal((await page(1n, 50n)).length, 0)
  assert.equal((await page(0n, 0n)).length, 0)
})

const emailId: Hex = `0x${'e1'.repeat(32)}`
const BLINDED: Hex = `0x00${'b1'.repeat(31)}`
const LINK_LIFETIME = 365 * 24 * 60 * 60

type RelayedWrite =
  | { functionName: 'openEmailProfile'; args: [Hex, Hex] }
  | { functionName: 'claimEmail'; args: [EmailClaim, Hex, Hex] }
  | { functionName: 'releaseEmail'; args: [Hex] }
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

const secondEmail: Hex = `0x${'e2'.repeat(32)}`

async function emailClaim(overrides: Partial<EmailClaim> = {}): Promise<EmailClaim> {
  const anchorBlock = (await chain.getBlockNumber({ cacheTime: 0 })) - 1n
  return { emailId, claimNumber: 1n, anchorBlock, blindedEmail: BLINDED, ...overrides }
}

const bind = ({ emailId: id, blindedEmail }: EmailClaim, signer = attestor) =>
  signer.signTypedData({
    domain: attestationDomain(chainId, contract), types: attestationTypes, primaryType: 'EmailBinding',
    message: { emailId: id, blindedEmail },
  })

const codeOf = ({ emailId: id, claimNumber, anchorBlock }: EmailClaim, owner = reviewer) =>
  chain.readContract({
    address: contract, abi: opidexAbi, functionName: 'claimCode', args: [id, owner, claimNumber, anchorBlock],
  })

/** What ExactVerifier accepts for a claim. */
const proofOf = async (claim: EmailClaim, { owner = reviewer, root = KEY_ROOT } = {}) =>
  keccak256(concat([root, claim.blindedEmail, await codeOf(claim, owner)]))

const claimEmail = async (claim: EmailClaim, { owner = reviewer, signature, proof }: { owner?: Address; signature?: Hex; proof?: Hex } = {}) =>
  write({ functionName: 'claimEmail', args: [claim, signature ?? (await bind(claim)), proof ?? (await proofOf(claim, { owner }))] }, owner)

const releaseEmail = (owner: Address, id = emailId) => write({ functionName: 'releaseEmail', args: [id] }, owner)

const emailProfile = (id = emailId) =>
  chain.readContract({ address: contract, abi: opidexAbi, functionName: 'getEmailProfile', args: [id] })

const ownerId = (owner: Address) => pad(owner).toLowerCase() as Hex

const indexed = () =>
  chain.readContract({ address: contract, abi: opidexAbi, functionName: 'listProfiles', args: [0n, 100n] })

/**
 * The emails of a profile, each with its counted reviews and whether the profile still holds it. It also checks that the
 * profile's totals in the index are exactly the sum of those reviews.
 */
async function heldEmails(owner: Address) {
  const read = { address: contract, abi: opidexAbi } as const
  const held = await chain.readContract({ ...read, functionName: 'listHeldEmails', args: [owner, 0n, 10n] })
  const expected: Record<string, { count: bigint; amount: bigint }> = {}
  for (const { id, reviewCount } of held) {
    for (const { currency, proofType, amount } of await chain.readContract({ ...read, functionName: 'listReviews', args: [id, 0n, reviewCount] })) {
      const total = (expected[`${currency} ${proofType}`] ??= { count: 0n, amount: 0n })
      total.count += 1n
      total.amount += amount
    }
  }
  const totals = (await indexed()).find(({ id }) => id === ownerId(owner))?.totals ?? []
  assert.deepEqual(
    Object.fromEntries(
      totals
        .filter(({ reviewCount }) => reviewCount > 0n)
        .map(({ currency, proofType, reviewCount, reviewed }) => [`${currency} ${proofType}`, { count: reviewCount, amount: reviewed }]),
    ),
    expected,
  )
  return held.map(({ id, reviewCount, linkExpiresAt }) => [id, reviewCount, linkExpiresAt > 0n])
}

const registerBoth = async () => {
  await register(reviewer, 'casey_01')
  await register(other, 'jordan')
}

/** Publishes the nth review of this test, about an email. Each has another amount, and every third one is in euros. */
const reviewEmail = async (n: number, id = emailId) =>
  submit(
    ticket({ payeeId: id, id: paymentKeyFor('mock', `pi_${n}`), amount: BigInt(n) * 100n, currency: encodeCurrency(n % 3 ? 'USD' : 'EUR') }),
    { account: critic },
  )

async function expireLinks() {
  await chain.increaseTime({ seconds: LINK_LIFETIME + 1 })
  await chain.mine({ blocks: 1 })
}

test('anyone can open an unclaimed email profile once, with an attested ID', async () => {
  assert.equal((await emailProfile()).openedAt, 0n)
  await assert.rejects(openEmail(emailId, impostor), revertsWith('InvalidAttestation'))
  await assert.rejects(openEmail(zeroHash), revertsWith('InvalidEmailProfile'))
  await openEmail()
  const profile = await emailProfile()
  assert.ok(profile.openedAt > 0n)
  assert.deepEqual([profile.owner, profile.claimCount], [zeroAddress, 0n])
  await assert.rejects(openEmail(), revertsWith('EmailProfileExists'))
})

test('a registered profile collects several emails, each with the reviews it already had', async () => {
  const claim = await emailClaim()
  await assert.rejects(claimEmail(claim), revertsWith('NotRegistered'))
  await registerBoth()
  await allowReviews(critic)
  await openEmail()
  await reviewEmail(1)
  await claimEmail(await emailClaim())
  // The second email has no profile yet, so claiming it opens one.
  await claimEmail(await emailClaim({ emailId: secondEmail }))
  await reviewEmail(2, secondEmail)
  await reviewEmail(3, secondEmail)
  assert.deepEqual(await heldEmails(reviewer), [[emailId, 1n, true], [secondEmail, 2n, true]])
  assert.deepEqual(await heldEmails(other), [])
  for (const id of [emailId, secondEmail]) assert.equal((await emailProfile(id)).owner, reviewer)

  // Renewing adds nothing twice.
  await claimEmail(await emailClaim({ claimNumber: 2n }))
  assert.deepEqual(await heldEmails(reviewer), [[emailId, 1n, true], [secondEmail, 2n, true]])
  const page = (offset: bigint, limit: bigint) =>
    chain.readContract({ address: contract, abi: opidexAbi, functionName: 'listHeldEmails', args: [reviewer, offset, limit] })
  assert.deepEqual((await page(1n, 1n)).map(({ id }) => id), [secondEmail])
  assert.deepEqual(await page(2n, 5n), [])
})

test('a claim needs a proof about this claim, this email and the registered keys', async () => {
  await registerBoth()
  const valid = await emailClaim()
  const [signature, proof] = [await bind(valid), await proofOf(valid)]
  // Only the address that the email names can use it. A thief who sees it gains nothing, and nobody can add an email
  // to someone else's profile.
  await assert.rejects(claimEmail(valid, { owner: other, signature, proof }), revertsWith('InvalidEmailProof'))
  await assert.rejects(
    claimEmail({ ...valid, anchorBlock: valid.anchorBlock - 1n }, { signature, proof }), revertsWith('InvalidEmailProof'),
  )
  await assert.rejects(claimEmail(valid, { proof: await proofOf(valid, { root: zeroHash }) }), revertsWith('InvalidEmailProof'))
  await assert.rejects(claimEmail(valid, { proof: '0x' }), revertsWith('InvalidEmailProof'))
  await claimEmail(valid, { signature, proof })
})

test('only the attestor says which email profile a blinded email belongs to', async () => {
  await register(reviewer, 'casey_01')
  const valid = await emailClaim()
  const signature = await bind(valid)
  await assert.rejects(claimEmail(valid, { signature: await bind(valid, impostor) }), revertsWith('InvalidAttestation'))
  for (const change of [{ emailId: `0x${'e2'.repeat(32)}` }, { blindedEmail: `0x00${'b2'.repeat(31)}` }] as const) {
    await assert.rejects(claimEmail({ ...valid, ...change }, { signature }), revertsWith('InvalidAttestation'))
  }
  await assert.rejects(claimEmail(await emailClaim({ emailId: zeroHash })), revertsWith('InvalidEmailProfile'))
  await assert.rejects(claimEmail(await emailClaim({ claimNumber: 2n })), revertsWith('WrongClaimNumber'))
})

test('a claim code fits one proof field, differs between contracts and stops working after 256 blocks', async () => {
  await register(reviewer, 'casey_01')
  const claim = await emailClaim()
  const code = await codeOf(claim)
  assert.match(code, /^0x00/)
  const first = contract
  contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, ENVIRONMENT, FEE_BPS])
  assert.notEqual(await codeOf(claim), code)
  contract = first

  const [signature, proof] = [await bind(claim), await proofOf(claim)]
  await assert.rejects(codeOf({ ...claim, anchorBlock: claim.anchorBlock + 1000n }), revertsWith('ClaimCodeExpired'))
  await chain.mine({ blocks: 257 })
  await assert.rejects(claimEmail(claim, { signature, proof }), revertsWith('ClaimCodeExpired'))
})

test('the attestor, verifier, signing keys and fee are required at deployment', async () => {
  const reverts = (args: unknown[], name: string) =>
    assert.rejects(chain.call({ account: reviewer, data: encodeDeployData({ ...compiled, args }) }), (error: Error) => {
      assert.ok(error.message.includes(toFunctionSelector(`${name}()`)), error.message)
      return true
    })
  await reverts([zeroAddress, verifier, KEY_ROOT, ENVIRONMENT, FEE_BPS], 'InvalidAttestor')
  await reverts([attestor.address, other, KEY_ROOT, ENVIRONMENT, FEE_BPS], 'InvalidEmailVerifier')
  await reverts([attestor.address, verifier, zeroHash, ENVIRONMENT, FEE_BPS], 'InvalidEmailVerifier')
  await reverts([attestor.address, verifier, KEY_ROOT, zeroHash, FEE_BPS], 'InvalidEnvironment')
  for (const fee of [0, 10_001]) await reverts([attestor.address, verifier, KEY_ROOT, ENVIRONMENT, fee], 'InvalidVolumeFee')
})

test('a new proof of control moves an email with its reviews, and an old proof cannot bring it back', async () => {
  await registerBoth()
  await allowReviews(critic)
  const first = await emailClaim()
  const [signature, proof] = [await bind(first), await proofOf(first)]
  await claimEmail(first, { signature, proof })
  await reviewEmail(1)
  await claimEmail(await emailClaim({ claimNumber: 2n }), { owner: other })
  await reviewEmail(2)
  // The review from before the move counts for both, so nobody clears a record by moving emails around.
  assert.deepEqual(await heldEmails(reviewer), [[emailId, 1n, false]])
  assert.deepEqual(await heldEmails(other), [[emailId, 2n, true]])
  await assert.rejects(claimEmail(first, { signature, proof }), revertsWith('WrongClaimNumber'))
  await assert.rejects(claimEmail({ ...first, claimNumber: 3n }, { signature, proof }), revertsWith('InvalidEmailProof'))
  await assert.rejects(releaseEmail(reviewer), revertsWith('WrongEmailOwner'))

  await claimEmail(await emailClaim({ claimNumber: 3n }))
  assert.deepEqual(await heldEmails(reviewer), [[emailId, 2n, true]])
  assert.deepEqual(await heldEmails(other), [[emailId, 2n, false]])
})

test('releasing an email keeps its reviews so far on the profile, and later ones off it', async () => {
  await registerBoth()
  await allowReviews(critic)
  await assert.rejects(releaseEmail(reviewer), revertsWith('EmailNotClaimed'))
  await claimEmail(await emailClaim())
  await reviewEmail(1)
  await assert.rejects(releaseEmail(other), revertsWith('WrongEmailOwner'))
  await releaseEmail(reviewer)
  await assert.rejects(releaseEmail(reviewer), revertsWith('EmailNotClaimed'))
  await reviewEmail(2)
  const released = await emailProfile()
  assert.deepEqual([released.owner, released.claimCount, released.reviewCount], [zeroAddress, 1n, 2n])
  assert.deepEqual(await heldEmails(reviewer), [[emailId, 1n, false]])
})

test('an expired email leaves the profile until it is proven again', async () => {
  await registerBoth()
  await allowReviews(critic)
  await claimEmail(await emailClaim())
  await claimEmail(await emailClaim({ emailId: secondEmail }))
  await reviewEmail(1)
  await reviewEmail(2, secondEmail)
  const snapshot = await chain.snapshot()
  try {
    await expireLinks()
    const expired = await emailProfile()
    assert.deepEqual([expired.owner, expired.linkExpiresAt, expired.reviewCount], [zeroAddress, 0n, 1n])
    await assert.rejects(releaseEmail(reviewer), revertsWith('EmailNotClaimed'))
    assert.deepEqual(await heldEmails(reviewer), [[emailId, 1n, false], [secondEmail, 1n, false]])

    await claimEmail(await emailClaim({ emailId: payerId, claimNumber: 2n }), { owner: critic })
    // Reviews after the expiry do not count for the last owner, unless they prove control again.
    await reviewEmail(3)
    await reviewEmail(4)
    await reviewEmail(5, secondEmail)
    assert.deepEqual(await heldEmails(reviewer), [[emailId, 1n, false], [secondEmail, 1n, false]])
    await claimEmail(await emailClaim({ claimNumber: 2n }))
    await claimEmail(await emailClaim({ emailId: secondEmail, claimNumber: 2n }), { owner: other })
    assert.deepEqual(await heldEmails(reviewer), [[emailId, 3n, true], [secondEmail, 1n, false]])
    assert.deepEqual(await heldEmails(other), [[secondEmail, 2n, true]])
  } finally {
    await chain.revert({ id: snapshot })
  }
})

const statement = async (overrides: Partial<VolumeStatement> = {}): Promise<VolumeStatement> => ({
  emailId, currency: encodeCurrency('USD'), proofType: ProofType.MockTransaction, amount: 9000n, weiPerUnit: 1000n,
  expiresAt: (await chain.getBlock()).timestamp + 3600n, ...overrides,
})

async function payForVolume(
  message: VolumeStatement, { owner = reviewer, signer = attestor, fee }: { owner?: Address; signer?: typeof attestor; fee?: bigint } = {},
) {
  const signature = await signer.signTypedData({
    domain: attestationDomain(chainId, contract), types: attestationTypes, primaryType: 'VolumeStatement', message,
  })
  const call = { address: contract, abi: opidexAbi } as const
  const value = fee ?? (await chain.readContract({ ...call, functionName: 'volumeFee', args: [message] }))
  const { request } = await chain.simulateContract({
    ...call, account: owner, functionName: 'payForVolume', args: [message, signature], value,
  })
  await chain.waitForTransactionReceipt({ hash: await chain.writeContract({ ...request, chain: null }) })
}

const volumeOf = async (id: Hex) =>
  (await indexed()).find((profile) => profile.id === id)?.totals.reduce((sum, { volume }) => sum + volume, 0n)

test('sales count only for a burned fee, and only the part that is new costs anything', async () => {
  await register(reviewer, 'casey_01')
  await claimEmail(await emailClaim())
  const address = await chain.readContract({ address: contract, abi: opidexAbi, functionName: 'BURN_ADDRESS' })
  const burned = async (action: Promise<void>, before: bigint) => {
    await action
    return (await chain.getBalance({ address })) - before
  }
  // 5% of 9,000 units at 1,000 wei. A seller without complaints joins the index this way.
  assert.equal(await burned(payForVolume(await statement()), await chain.getBalance({ address })), 450_000n)
  assert.deepEqual((await indexed()).map(({ id, holder }) => [id, holder]), [[emailId, reviewer], [ownerId(reviewer), zeroAddress]])
  await assert.rejects(payForVolume(await statement()), revertsWith('VolumeNotHigher'))
  await assert.rejects(payForVolume(await statement({ amount: 8000n })), revertsWith('VolumeNotHigher'))
  // The smallest fee is one wei, not nothing.
  const next = await statement({ amount: 9001n, weiPerUnit: 1n })
  for (const fee of [0n, 2n]) await assert.rejects(payForVolume(next, { fee }), revertsWith('WrongFee'))
  assert.equal(await burned(payForVolume(next), await chain.getBalance({ address })), 1n)
  assert.deepEqual([await volumeOf(emailId), await volumeOf(ownerId(reviewer))], [9001n, 9001n])
  assert.equal(await chain.getBalance({ address: contract }), 0n)
})

test('a volume statement counts only as signed, in time, and for the profile that holds the email', async () => {
  await registerBoth()
  await claimEmail(await emailClaim())
  await assert.rejects(payForVolume(await statement(), { signer: impostor }), revertsWith('InvalidAttestation'))
  await assert.rejects(payForVolume(await statement(), { owner: other }), revertsWith('WrongEmailOwner'))
  await assert.rejects(payForVolume(await statement({ emailId: secondEmail })), revertsWith('WrongEmailOwner'))
  await assert.rejects(payForVolume(await statement({ weiPerUnit: 0n }), { fee: 0n }), revertsWith('InvalidVolume'))
  await assert.rejects(
    payForVolume(await statement({ expiresAt: (await chain.getBlock()).timestamp })), revertsWith('VolumeStatementExpired'),
  )
  assert.deepEqual(await indexed(), [])
})

test('paid volume moves with its email, while complaints stay behind as well', async () => {
  await registerBoth()
  await allowReviews(critic)
  await claimEmail(await emailClaim())
  await claimEmail(await emailClaim({ emailId: secondEmail }))
  await reviewEmail(1)
  await payForVolume(await statement())
  await payForVolume(await statement({ emailId: secondEmail, amount: 500n, currency: encodeCurrency('EUR') }))
  const volumes = async () => [await volumeOf(ownerId(reviewer)), await volumeOf(ownerId(other))]
  assert.deepEqual(await volumes(), [9500n, undefined])

  // One fee must not count for two profiles.
  await claimEmail(await emailClaim({ claimNumber: 2n }), { owner: other })
  assert.deepEqual(await volumes(), [500n, 9000n])
  await releaseEmail(other)
  assert.deepEqual(await volumes(), [500n, 0n])
  assert.equal(await volumeOf(emailId), 9000n)
  for (const owner of [reviewer, other]) await heldEmails(owner)
  // Getting it back costs nothing more.
  await claimEmail(await emailClaim({ claimNumber: 3n }))
  await claimEmail(await emailClaim({ claimNumber: 4n }))
  assert.deepEqual(await volumes(), [9500n, 0n])
  await heldEmails(reviewer)

  // A review after the expiry ends the link, and takes the volume along.
  const snapshot = await chain.snapshot()
  try {
    await expireLinks()
    await claimEmail(await emailClaim({ emailId: payerId, claimNumber: 2n }), { owner: critic })
    await reviewEmail(2)
    assert.deepEqual(await volumes(), [500n, 0n])
    await heldEmails(reviewer)
  } finally {
    await chain.revert({ id: snapshot })
  }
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
    contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, ENVIRONMENT, FEE_BPS])
    await submitReport(recorded!.args, recorded!.args.signature)
    assert.deepEqual((await reportEvents()).map(({ args }) => args), [recorded!.args])
  } finally {
    chain = firstChain
    verifier = firstVerifier
    await mirror.stop()
  }
  contract = await deploy(compiled, [attestor.address, verifier, KEY_ROOT, environmentSalt('production'), FEE_BPS])
  await assert.rejects(submitReport(report, recorded!.args.signature), revertsWith('InvalidAttestation'))
})
