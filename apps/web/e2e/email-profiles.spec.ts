import { expect, test } from '@playwright/test'
import { OpidexClient } from '@opidex/protocol'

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

  const claim = async (code: string) => {
    await page.getByLabel('the mocked mailbox code').fill(code)
    await page.getByRole('button', { name: 'Claim email account' }).click()
  }
  await claim('guess')
  await expect(page.getByRole('alert')).toHaveText('This does not prove that you control the email account')
  await claim('mock-alex')
  await expect(profile).toContainText('Claimed, owner hidden (mocked mailbox)')
  await expect(profile).toContainText('Your profile holds this email account')

  await find('alex@work.example')
  await claim('mock-alex-work')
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
  await page.getByLabel('the mocked mailbox code').fill('mock-alex-work')
  await page.getByRole('button', { name: 'Renew claim' }).click()
  await expect(profile).toContainText('Claimed, owner hidden')

  // Breaking only the refresh after a release must not report the release as failed.
  await page.route('**/api/v1/emails/lookup', (route) => route.abort())
  await mine.nth(1).getByRole('button', { name: 'Release' }).click()
  await expect(page.getByRole('alert')).toContainText('Email account released. Its profile is unclaimed again. This page could not update')
  await page.unroute('**/api/v1/emails/lookup')
  await find('alex@work.example')
  await claim('mock-alex-work')
  await expect(mine).toHaveCount(2)

  // A reload forgets the typed emails, but the wallet still finds both emails.
  await page.reload()
  await page.getByLabel('Localnet wallet').selectOption('2')
  await page.getByRole('button', { name: 'Show the ones I claimed' }).click()
  await expect(mine).toHaveCount(2)
  await expect(page.getByText('alex@example.com', { exact: true })).toHaveCount(0)

  await mine.nth(0).getByRole('button', { name: 'Release' }).click()
  await expect(mine).toHaveCount(1)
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

  await page.getByLabel('the mocked mailbox code').fill('mock-sam')
  await page.getByRole('button', { name: 'Claim email account' }).click()
  await expect(profile).toContainText('Claimed, owner hidden (mocked mailbox) · 1 complaint')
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
  await page.getByLabel('the mocked mailbox code').fill('mock-northwind')
  await page.getByRole('button', { name: 'Claim email account' }).click()
  await expect(page.getByRole('button', { name: 'Publish permanently' })).toBeDisabled()
  await expect(page.getByRole('button', { name: /Northwind Movers/ })).toBeDisabled()
  resume()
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
  await page.getByLabel('the mocked mailbox code').fill('mock-sam')
  await page.getByRole('button', { name: 'Renew claim' }).click()
  await expect(profile).toContainText('Claimed, owner hidden')
  await expect(profile).toContainText('Your profile holds this email account')
  const client = await OpidexClient.connect(new URL('/api', page.url()).href)
  const other = (await client.localAddresses())[5]!
  await client.registerProfile(other, 'other_owner')
  await client.claimEmail(other, 'sam@example.com', 'mock-sam')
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
