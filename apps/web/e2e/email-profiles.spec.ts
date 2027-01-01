import { expect, test, type Page } from '@playwright/test'
import { EmailProver } from '@opidex/email-proof'
import { loadProvingPoints } from '@opidex/email-proof/points'
import { OpidexClient } from '@opidex/protocol'

// Every claim makes a real proof in the browser.
const PROOF_TIMEOUT = 90_000
test.describe.configure({ timeout: 240_000 })

/** Starts a claim, sends its message from the localnet mailbox and proves it. */
async function claim(page: Page, password: string, start = 'Is this yours? Claim it') {
  await page.getByRole('button', { name: start }).click()
  await send(page, password)
  await expect(page.getByLabel('Original of the message')).toHaveValue(/^DKIM-Signature: /)
  await page.getByRole('button', { name: 'Prove and claim' }).click()
}

async function send(page: Page, password: string) {
  await page.getByLabel('Localnet mailbox password').fill(password)
  await page.getByRole('button', { name: 'Send from localnet mailbox' }).click()
}

const claimed = (page: Page) =>
  expect(page.getByRole('status').filter({ hasText: 'Your profile holds this email account for the next year' })).toBeVisible({
    timeout: PROOF_TIMEOUT,
  })

test('create an unclaimed email profile, then claim two emails and make one public', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Localnet wallet').selectOption('2')
  const profile = page.getByRole('article', { name: 'Profile found' })
  const find = async (email: string) => {
    await page.getByLabel('Email account').fill(email)
    await page.getByRole('button', { name: 'Find profile' }).click()
    await expect(profile).toContainText(email)
  }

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
  expect(requests.some((body) => body.includes('proof'))).toBe(true)
  expect(requests.some((body) => /dkim/i.test(body))).toBe(false)
  await expect(profile).toContainText('Claimed, owner hidden · 0 complaints')
  await expect(profile).toContainText('Your profile holds this email account')

  await find('alex@work.example')
  await claim(page, 'mock-alex-work')
  await claimed(page)
  const mine = page.getByRole('article', { name: 'Claimed email' })
  await expect(mine).toHaveCount(2)
  await mine.nth(1).getByRole('button', { name: 'Make public' }).click()
  await page.getByRole('button', { name: 'Show my handle permanently' }).click()
  await expect(profile).toContainText('Claimed by @alex_r')

  // After a reload the page has not looked for claims yet, but it must still warn the public owner.
  await page.reload()
  await page.getByLabel('Localnet wallet').selectOption('2')
  await find('alex@example.com')
  await expect(page.getByRole('button', { name: 'Claim or renew' })).toBeVisible()
  await find('alex@work.example')
  await expect(profile).toContainText('Renewing hides your handle')
  await claim(page, 'mock-alex-work', 'Renew for a year')
  await claimed(page)
  await expect(profile).toContainText('Claimed, owner hidden')

  // Breaking only the refresh after a release must not report the release as failed.
  await page.route('**/api/v1/emails/lookup', (route) => route.abort())
  await mine.nth(1).getByRole('button', { name: 'Release' }).click()
  await expect(page.getByRole('alert')).toContainText('Email account released. Its profile is unclaimed again. This page could not update')
  await page.unroute('**/api/v1/emails/lookup')
  await find('alex@work.example')
  await expect(profile).toContainText('Unclaimed')

  // A reload forgets the typed emails, but the wallet still finds the other claim.
  await page.reload()
  await page.getByLabel('Localnet wallet').selectOption('2')
  await page.getByRole('button', { name: 'Show the ones I claimed' }).click()
  await expect(mine).toHaveCount(1)
  await expect(page.getByText('alex@example.com', { exact: true })).toHaveCount(0)

  await mine.getByRole('button', { name: 'Release' }).click()
  await expect(mine).toHaveCount(0)
  await find('alex@example.com')
  await expect(profile).toContainText('Unclaimed · 0 complaints')
})

test('a complaint about an email account creates its unclaimed profile', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Localnet wallet').selectOption('3')
  await page.getByLabel('Choose a handle').fill('taylor')
  await page.getByRole('button', { name: 'Register profile' }).click()
  await expect(page.getByText('Signed in as @taylor')).toBeVisible()

  await page.getByLabel('Email account').fill('sam@example.com')
  await page.getByRole('button', { name: 'Find profile' }).click()
  const profile = page.getByRole('article', { name: 'Profile found' })
  await expect(profile).toContainText('No profile yet')
  await page.getByLabel('Transaction ID').fill('pi_mock_sam_001')
  await page.getByLabel('Title').fill('Fence never built')
  await page.getByLabel('What went wrong?').fill('Sam took the deposit and stopped answering.')
  await page.getByRole('button', { name: 'Publish permanently' }).click()
  await expect(page.getByRole('status')).toHaveText('Your complaint is published.')
  await expect(profile).toContainText('Unclaimed · 1 complaint')

  await claim(page, 'mock-sam')
  await claimed(page)
  await expect(profile).toContainText('Claimed, owner hidden · 1 complaint')
  await expect(page.getByRole('article').filter({ hasText: 'Fence never built' })).toContainText('@taylor · paid $420.00')

  // Two published profiles of one owner show their complaints together.
  const find = async (email: string) => {
    await page.getByLabel('Email account').fill(email)
    await page.getByRole('button', { name: 'Find profile' }).click()
    await expect(profile).toContainText(email)
  }
  await find('hello@northwind.example')
  // Only the claim is under way here, so the complaint form must not say that it is publishing.
  let resume = () => {}
  const held = new Promise<void>((resolve) => { resume = resolve })
  await page.route('**/api/v1/emails/claim', async (route) => { await held; await route.continue() })
  await claim(page, 'mock-northwind')
  await expect(page.getByRole('button', { name: 'Publish permanently' })).toBeDisabled()
  await expect(page.getByRole('button', { name: /Northwind Movers/ })).toBeDisabled()
  resume()
  await claimed(page)
  const mine = page.getByRole('article', { name: 'Claimed email' })
  await expect(mine).toHaveCount(2)
  for (const email of ['sam@example.com', 'hello@northwind.example']) {
    await mine.filter({ hasText: email }).getByRole('button', { name: 'Make public' }).click()
    await page.getByRole('button', { name: 'Show my handle permanently' }).click()
    await expect(mine.filter({ hasText: email })).toContainText('Shown under your handle')
  }
  await expect(profile).toContainText('This owner shows 2 email profiles, with 1 complaint in total')

  // Someone else proves control of the same mailbox while this page is open.
  await find('sam@example.com')
  await claim(page, 'mock-sam', 'Renew for a year')
  await claimed(page)
  await expect(profile).toContainText('Claimed, owner hidden')
  await expect(profile).toContainText('Your profile holds this email account')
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
    await client.claimEmail(draft, message, (text, about) => prover.prove(text, about))
  } finally {
    await prover.stop()
  }
  await find('sam@example.com')
  await expect(page.getByRole('button', { name: 'Claim or renew' })).toBeVisible()
  await expect(profile).not.toContainText('Your profile holds this email account')
  await mine.filter({ hasText: 'sam@example.com' }).getByRole('button', { name: 'Make public' }).click()
  await page.getByRole('button', { name: 'Show my handle permanently' }).click()
  await expect(page.getByRole('alert')).toHaveText('Another profile holds this email account now.')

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
