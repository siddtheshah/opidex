import { expect, test } from '@playwright/test'
import { claim, claimed, findProfile } from './claim.ts'

// Whoever complains has to claim the email that paid, and each claim makes a real proof in the browser.
test.describe.configure({ timeout: 180_000 })

test('register, then submit a review with a mocked transaction ID', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Northwind Movers/ }).click()
  await expect(page.getByText('Register a profile above')).toBeVisible()

  await page.getByLabel('Choose a handle').fill('casey')
  await page.getByRole('button', { name: 'Register profile' }).click()
  await expect(page.getByText('Signed in as @casey')).toBeVisible()

  const submit = async (transactionId: string) => {
    await page.getByLabel('Transaction ID').fill(transactionId)
    await page.getByLabel('Email you paid with').fill('alex@example.com')
    await page.getByLabel('Title').fill('Never arrived')
    await page.getByLabel('What went wrong?').fill('Paid the deposit. The crew did not show up.')
    await page.getByRole('button', { name: 'Publish permanently' }).click()
  }

  await submit('pi_invented')
  await expect(page.getByRole('alert')).toHaveText('No payment matches this transaction ID')

  await submit('pi_mock_northwind_001')
  await expect(page.getByRole('alert')).toHaveText('Claim the email account that paid before submitting a review')
  await page.getByRole('button', { name: 'All profiles' }).click()
  await findProfile(page, 'alex@example.com')
  await claim(page, 'mock-alex')
  await claimed(page)
  await page.getByRole('button', { name: /Northwind Movers/ }).click()

  await submit('pi_mock_northwind_001')
  await expect(page.getByRole('status')).toHaveText('Your complaint is published.')
  const review = page.getByRole('article')
  await expect(review).toContainText('Never arrived')
  await expect(review).toContainText(/@casey · paid about \$1,000 in the week of \w{3} \d{1,2}, \d{4} · Mocked payment/)
  await expect(page.getByText('Unofficial profile · 1 complaint · score 99.2% (mocked): about $1,000 in complaints, no counted sales')).toBeVisible()

  await submit('pi_mock_northwind_001')
  await expect(page.getByRole('alert')).toHaveText('This transaction already has a review')
  await expect(page.getByRole('article')).toHaveCount(1)

  // The list read the new totals from the contract. A search stays while a profile is open.
  await page.getByRole('button', { name: 'All profiles' }).click()
  const listed = page.getByRole('region', { name: 'Search profiles' }).getByRole('listitem')
  // Other tests share this localnet and leave registered profiles behind.
  await page.getByRole('combobox', { name: 'Kind' }).selectOption('Businesses')
  const northwind = 'Northwind Movers1 complaint · score 99.2% (mocked): about $1,000 in complaints, no counted sales'
  const brightline = 'Brightline Contracting0 complaints · score 57.7%: no counted sales'
  await expect(listed).toHaveText([brightline, northwind])
  await page.getByLabel('Sort by').selectOption('Worst score')
  await expect(listed).toHaveText([northwind, brightline])
  await page.getByRole('combobox', { name: 'Complaints', exact: true }).selectOption('None')
  await expect(listed).toHaveText([/Brightline Contracting/])
  await page.getByRole('combobox', { name: 'Complaints', exact: true }).selectOption('Any number')
  await page.getByLabel('Name or handle').fill('north')
  await expect(listed).toHaveCount(1)
  await listed.getByRole('button').click()
  await page.getByRole('button', { name: 'All profiles' }).click()
  await expect(page.getByLabel('Name or handle')).toHaveValue('north')
  await expect(listed).toHaveCount(1)
})

test('a published review is not reported as failed, and the wallet is locked meanwhile', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Localnet wallet').selectOption('1')
  await page.getByLabel('Choose a handle').fill('jordan')
  await page.getByRole('button', { name: 'Register profile' }).click()
  await expect(page.getByText('Signed in as @jordan')).toBeVisible()
  // The mailbox decides, so this takes the email over from the test above.
  await findProfile(page, 'alex@example.com')
  await claim(page, 'mock-alex')
  await claimed(page)
  await page.getByRole('button', { name: /Brightline Contracting/ }).click()

  // Hold the upload, so the form stays busy until the checks below are done.
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/reviews', async (route) => { await held; await route.continue() })
  // Listing local addresses happens only when the page refreshes, so this breaks nothing else.
  await page.route('http://127.0.0.1:18545/', async (route) => {
    if (route.request().postData()?.includes('eth_accounts')) await route.abort()
    else await route.continue()
  })

  await page.getByLabel('Transaction ID').fill('pi_mock_brightline_001')
  await page.getByLabel('Email you paid with').fill('alex@example.com')
  await page.getByLabel('Title').fill('Unfinished job')
  await page.getByLabel('What went wrong?').fill('The crew left halfway through.')
  await page.getByRole('button', { name: 'Publish permanently' }).click()
  await expect(page.getByLabel('Localnet wallet')).toBeDisabled()
  await expect(page.getByRole('button', { name: 'All profiles' })).toBeDisabled()
  release()

  await expect(page.getByRole('status')).toHaveText('Your complaint is published.')
  await expect(page.getByRole('alert')).toContainText('Your change went through, but this page could not update')
  await expect(page.getByRole('article')).toContainText('Unfinished job')
  await expect(page.getByLabel('Localnet wallet')).toBeEnabled()
})
