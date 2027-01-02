import { expect, test } from '@playwright/test'
import { EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import { OpidexClient } from '@opidex/protocol'
import { claim, claimed, findProfile, PROOF_TIMEOUT, send } from './claim.ts'

// Every claim makes a real proof in the browser.
test.describe.configure({ timeout: 240_000 })

test('create an unclaimed email profile, then claim two emails for one profile', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Localnet wallet').selectOption('2')
  const profile = page.getByRole('article', { name: 'Profile found' })
  const find = (email: string) => findProfile(page, email)

  await find('alex@example.com')
  await expect(profile).toContainText('No profile yet')
  await expect(profile).toContainText('Register a profile above to claim this email account')
  await page.getByRole('button', { name: 'Create unclaimed profile' }).click()
  await expect(profile).toContainText('Unclaimed · 0 complaints')

  await page.getByLabel('Choose a handle').fill('alex_r')
  await page.getByRole('button', { name: 'Register profile' }).click()
  await expect(page.getByText('Signed in as @alex_r')).toBeVisible()

  await page.getByRole('button', { name: 'Is this yours? Claim it' }).click()
  await expect(page.getByLabel('Subject')).toHaveText(/^Opidex claim [0-9a-f]{62}$/)
  await page.getByRole('button', { name: 'Start again with a new message' }).click()
  await expect(page.getByLabel('Subject')).toHaveText(/^Opidex claim [0-9a-f]{62}$/)
  await send(page, 'guess')
  await expect(page.getByRole('alert')).toHaveText('Wrong password for this localnet mailbox')
  await send(page, 'mock-alex')
  const original = page.getByLabel('Original of the message')
  await expect(original).toHaveValue(/^DKIM-Signature: /)
  const message = await original.inputValue()
  await original.fill(message.replace('alex@example.com', 'sam@example.com'))
  await page.getByRole('button', { name: 'Prove and claim' }).click()
  await expect(page.getByRole('alert')).toContainText('sent from a different email account', { timeout: PROOF_TIMEOUT })
  await original.fill(message)
  // The message is private, so no request may carry it.
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.postData() ?? ''))
  await page.getByRole('button', { name: 'Prove and claim' }).click()
  await claimed(page)
  expect(requests.some((body) => body.includes('eth_sendTransaction'))).toBe(true)
  // As text, or as hex inside a transaction.
  expect(requests.some((body) => /dkim|444b494d/i.test(body))).toBe(false)
  await expect(profile).toContainText('Claimed by @alex_r · 0 complaints')
  await expect(profile).toContainText('Your profile holds this email account')

  // The second message comes from a file, as a download from a real mailbox would.
  await find('alex@work.example')
  await page.getByRole('button', { name: 'Is this yours? Claim it' }).click()
  await expect(page.getByLabel('Claim this email account')).toContainText('will find @alex_r')
  await send(page, 'mock-alex-work')
  await expect(original).toHaveValue(/^DKIM-Signature: /)
  const download = { name: 'message.eml', mimeType: 'message/rfc822', buffer: Buffer.from(await original.inputValue()) }
  await original.fill('')
  await page.getByLabel('Or choose the downloaded message').setInputFiles(download)
  await expect(original).toHaveValue(/^DKIM-Signature: /)
  await page.getByRole('button', { name: 'Prove and claim' }).click()
  await claimed(page)
  const mine = page.getByRole('article', { name: 'Claimed email' })
  await expect(mine).toHaveCount(2)
  await expect(profile).toContainText('This profile holds 2 email accounts')

  // Breaking only the refresh after a release must not report the release as failed.
  await page.route('**/api/v1/emails/lookup', (route) => route.abort())
  await mine.nth(1).getByRole('button', { name: 'Release' }).click()
  await expect(page.getByRole('alert')).toContainText('Email account released. Its complaints so far still count for your profile. This page could not update')
  await page.unroute('**/api/v1/emails/lookup')
  await find('alex@work.example')
  await expect(profile).toContainText('Unclaimed')

  // A reload forgets the typed emails, but not what the profile holds.
  await page.reload()
  await page.getByLabel('Localnet wallet').selectOption('2')
  await expect(mine).toHaveCount(1)
  await expect(page.getByText('alex@example.com', { exact: true })).toHaveCount(0)
  await find('alex@example.com')
  await expect(page.getByRole('button', { name: 'Renew for a year' })).toBeVisible()

  await mine.getByRole('button', { name: 'Release' }).click()
  await expect(mine).toHaveCount(0)
  await expect(profile).toContainText('Unclaimed · 0 complaints')
})

test('a complaint about an email account creates its unclaimed profile', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Localnet wallet').selectOption('3')
  await page.getByLabel('Choose a handle').fill('taylor')
  await page.getByRole('button', { name: 'Register profile' }).click()
  await expect(page.getByText('Signed in as @taylor')).toBeVisible()

  const profile = page.getByRole('article', { name: 'Profile found' })
  const find = (email: string) => findProfile(page, email)
  // Only whoever holds the email that paid can complain.
  await find('alex@example.com')
  await claim(page, 'mock-alex')
  await claimed(page)

  await find('sam@example.com')
  await expect(profile).toContainText('No profile yet')
  await page.getByLabel('Transaction ID').fill('pi_mock_sam_001')
  await page.getByLabel('Email you paid with').fill('alex@example.com')
  await page.getByLabel('Title').fill('Fence never built')
  await page.getByLabel('What went wrong?').fill('Sam took the deposit and stopped answering.')
  await page.getByRole('button', { name: 'Publish permanently' }).click()
  await expect(page.getByRole('status')).toHaveText('Your complaint is published.')
  await expect(profile).toContainText('Unclaimed · 1 complaint')
  const listed = page.getByRole('region', { name: 'Search profiles' }).getByRole('listitem')
  await expect(listed.filter({ hasText: 'Email profile' })).toContainText('1 complaint · about $400 in complaints (mocked), no counted sales')

  await claim(page, 'mock-sam')
  await claimed(page)
  await expect(profile).toContainText('Claimed by @taylor · 1 complaint')
  await expect(page.getByRole('article').filter({ hasText: 'Fence never built' })).toContainText('@taylor · paid about $400 in the week of')

  // The profile now stands in the list for its email, and opens with the same complaints.
  await expect(listed.filter({ hasText: 'Email profile' })).toHaveCount(0)
  await listed.filter({ hasText: '@taylor' }).getByRole('button').click()
  await expect(page.getByText('Registered profile · 1 complaint')).toBeVisible()
  await expect(page.getByRole('article')).toContainText('Fence never built')
  await page.getByRole('button', { name: 'All profiles' }).click()

  // Paying the fee on all sales puts the complaint in proportion.
  await find('sam@example.com')
  await page.getByLabel('Transaction IDs of all your sales so far').fill('pi_mock_sam_001, pi_mock_sam_002\npi_mock_sam_003')
  await page.getByRole('button', { name: 'Work out the fee' }).click()
  await expect(profile).toContainText('About $1,500 in sales (mocked), for a fee of 0.03 ETH')
  await page.getByRole('button', { name: 'Pay and count' }).click()
  await expect(page.getByRole('status')).toHaveText('These sales now count towards your complaint rate.')
  const taylor = listed.filter({ hasText: '@taylor' })
  await expect(taylor).toContainText('1 complaint · 26.7% complaint rate: about $400 of $1,500 in sales (mocked)')
  await expect(listed.first()).toContainText('@taylor')
  await page.getByRole('combobox', { name: 'Complaint rate', exact: true }).selectOption('5% or less')
  await expect(listed).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Complaint rate', exact: true }).selectOption('30% or less')
  await expect(listed).toHaveCount(1)
  await page.getByRole('combobox', { name: 'Complaint rate', exact: true }).selectOption('Any rate')

  // Another email of the same profile leads to the same complaints.
  await find('hello@northwind.example')
  // Only the claim is under way here, so the complaint form must not say that it is publishing.
  let resume = () => {}
  const held = new Promise<void>((resolve) => { resume = resolve })
  await page.route('**/email-proof/points/g1*', async (route) => { await held; await route.continue() })
  await claim(page, 'mock-northwind')
  await expect(page.getByRole('button', { name: 'Publish permanently' })).toBeDisabled()
  await expect(page.getByRole('button', { name: /Northwind Movers/ })).toBeDisabled()
  resume()
  await claimed(page)
  const mine = page.getByRole('article', { name: 'Claimed email' })
  await expect(mine).toHaveCount(3)
  await expect(profile).toContainText('Claimed by @taylor · 1 complaint')
  await expect(profile).toContainText('This profile holds 3 email accounts')
  await expect(page.getByRole('article').filter({ hasText: 'Fence never built' })).toBeVisible()

  // Someone else proves control of the same mailbox while this page is open.
  await find('sam@example.com')
  const client = await OpidexClient.connect(new URL('/api', page.url()).href)
  const other = (await client.localAddresses())[5]!
  await client.registerProfile(other, 'other_owner')
  const draft = await client.prepareEmailClaim(other, 'sam@example.com')
  const sent = await page.request.post('/mail/send', {
    data: { from: draft.email, password: 'mock-sam', subject: draft.subject },
  })
  const { message } = (await sent.json()) as { message: string }
  const prover = await EmailProver.start(client.deployment.signingKeys, await loadProvingPoints())
  try {
    await client.claimEmail(other, draft, message, (text, about) => prover.prove(text, about))
  } finally {
    await prover.stop()
  }
  await mine.filter({ hasText: 'sam@example.com' }).getByRole('button', { name: 'Release' }).click()
  await expect(page.getByRole('alert')).toHaveText('Another profile holds this email account now.')
  await find('sam@example.com')
  await expect(profile).toContainText('Claimed by @other_owner · 1 complaint')
  await expect(profile).not.toContainText('Your profile holds this email account')
  // The complaint from before the move still counts for the profile that lost the email.
  await find('hello@northwind.example')
  await expect(profile).toContainText('Claimed by @taylor · 1 complaint')
  await find('sam@example.com')

  // A slow refresh after a complaint must not replace a newer lookup.
  let refreshed = () => {}
  const slow = new Promise<void>((resolve) => { refreshed = resolve })
  let samLookups = 0
  await page.route('**/api/v1/emails/lookup', async (route) => {
    // The first lookup belongs to the submission, and the second one refreshes the page.
    if (route.request().postData()?.includes('sam@') && ++samLookups === 2) await slow
    await route.continue()
  })
  await page.getByLabel('Transaction ID').fill('pi_mock_sam_002')
  await page.getByLabel('Email you paid with').fill('hello@northwind.example')
  await page.getByLabel('Title').fill('Gate never built')
  await page.getByLabel('What went wrong?').fill('The same thing happened again.')
  await page.getByRole('button', { name: 'Publish permanently' }).click()
  await expect.poll(() => samLookups).toBe(2)
  await find('hello@northwind.example')
  const answered = page.waitForResponse('**/api/v1/emails/lookup')
  refreshed()
  await answered
  await page.waitForTimeout(500)
  await expect(profile).toContainText('hello@northwind.example')
})
