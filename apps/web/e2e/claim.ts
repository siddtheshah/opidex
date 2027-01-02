import { expect, type Page } from '@playwright/test'

export const PROOF_TIMEOUT = 90_000

export async function findProfile(page: Page, email: string) {
  await page.getByLabel('Email account').fill(email)
  await page.getByRole('button', { name: 'Find profile' }).click()
  await expect(page.getByRole('article', { name: 'Profile found' })).toContainText(email)
}

/** Starts a claim, sends its message from the localnet mailbox and proves it. */
export async function claim(page: Page, password: string, start = 'Is this yours? Claim it') {
  await page.getByRole('button', { name: start }).click()
  await send(page, password)
  await expect(page.getByLabel('Original of the message')).toHaveValue(/^DKIM-Signature: /)
  await page.getByRole('button', { name: 'Prove and claim' }).click()
}

export async function send(page: Page, password: string) {
  await page.getByLabel('Localnet mailbox password').fill(password)
  await page.getByRole('button', { name: 'Send from localnet mailbox' }).click()
}

export const claimed = (page: Page) =>
  expect(page.getByRole('status').filter({ hasText: 'Your profile holds this email account and its complaints for the next year' })).toBeVisible({
    timeout: PROOF_TIMEOUT,
  })
