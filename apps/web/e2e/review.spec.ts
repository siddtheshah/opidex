import { expect, test } from '@playwright/test'

test('register, then submit a review with a mocked transaction ID', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Northwind Movers/ }).click()
  await expect(page.getByText('Register an account above')).toBeVisible()

  await page.getByLabel('Choose a handle').fill('casey')
  await page.getByRole('button', { name: 'Register account' }).click()
  await expect(page.getByText('Signed in as @casey')).toBeVisible()

  const submit = async (transactionId: string) => {
    await page.getByLabel('Transaction ID').fill(transactionId)
    await page.getByLabel('Title').fill('Never arrived')
    await page.getByLabel('What went wrong?').fill('Paid the deposit. The crew did not show up.')
    await page.getByRole('button', { name: 'Publish permanently' }).click()
  }

  await submit('pi_invented')
  await expect(page.getByRole('alert')).toHaveText('No payment matches this transaction ID')

  await submit('pi_mock_northwind_001')
  await expect(page.getByRole('status')).toHaveText('Your complaint is published.')
  const review = page.getByRole('article')
  await expect(review).toContainText('Never arrived')
  await expect(review).toContainText('@casey · paid $1,280.00 on Nov 14, 2026 · Mocked payment')
  await expect(page.getByText('Unofficial profile · 1 complaint')).toBeVisible()

  await submit('pi_mock_northwind_001')
  await expect(page.getByRole('alert')).toHaveText('This transaction already has a review')
  await expect(page.getByRole('article')).toHaveCount(1)
})
