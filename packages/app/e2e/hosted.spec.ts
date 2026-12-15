import { expect, test } from '@playwright/test'
import { launch, signIn } from './launch.ts'
import { LECTURES, makePdf } from './pdf.ts'

test('hosted sign-in validation, Settings account controls, and short-credit guard', async () => {
  const { app, page } = await launch({ fakeCredits: 0 })
  try {
    await expect(page.getByRole('heading', { name: 'Welcome to Lectern' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      'https://lectern.stegra05.com/privacy/',
    )

    // Invalid invite shows inline error.
    await page.getByLabel('Email address').fill('student@tum.de')
    await page.getByLabel('Pilot invite code').fill('INVALID')
    await page.getByRole('button', { name: 'Send sign-in code' }).click()
    await expect(page.getByRole('alert')).toContainText('This invite code is not valid')

    // Valid invite advances to 6-digit code step; wrong code stays on code step.
    await page.getByLabel('Pilot invite code').fill('LECTERN-TEST')
    await page.getByRole('button', { name: 'Send sign-in code' }).click()
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
    await page.getByLabel('6-digit code').fill('000000')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toContainText('That code is wrong or expired.')

    // Valid code enters the app.
    await page.getByLabel('6-digit code').fill('123456')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Start your first course' })).toBeVisible()

    // With 0 credits remaining, adding a lecture disables "Make my cards" with a clear fix.
    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Name of the new course').fill('Entrepreneurship')
    await page.keyboard.press('Enter')
    const [name, slides] = Object.entries(LECTURES)[0]!
    await page
      .getByLabel('Lecture PDFs', { exact: true })
      .setInputFiles([{ name, mimeType: 'application/pdf', buffer: await makePdf(slides) }])
    await expect(page.getByRole('heading', { name: 'I am aiming for' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Make my cards' })).toBeDisabled()
    await expect(page.getByRole('region', { name: 'Status' })).toContainText(
      'Not enough credits left for this build.',
    )

    // Settings displays email, credits, privacy link, sign out, and two-step Delete account.
    await page.getByRole('button', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
    await expect(page.getByText('student@tum.de')).toBeVisible()
    await expect(page.getByText('0 credits of 500 left')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      'https://lectern.stegra05.com/privacy/',
    )

    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('heading', { name: 'Welcome to Lectern' })).toBeVisible()

    await signIn(page, 'student@tum.de', 'LECTERN-TEST', '123456')
    await expect(page.getByRole('heading', { name: 'Courses' })).toBeVisible()
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Delete account' }).click()
    await expect(page.getByRole('group', { name: 'Delete your Lectern account?' })).toBeVisible()
    await page.getByRole('button', { name: 'Keep account' }).click()
    await expect(page.getByRole('group', { name: 'Delete your Lectern account?' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Delete account' }).click()
    await page.getByRole('button', { name: 'Delete account permanently' }).click()
    await expect(page.getByRole('heading', { name: 'Welcome to Lectern' })).toBeVisible()
  } finally {
    await app.close()
  }
})
