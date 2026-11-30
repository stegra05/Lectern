import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './launch.ts'
import { LATER, LECTURES, makePdf } from './pdf.ts'

let launched: Launched

test.beforeAll(async () => {
  launched = await test.step('launch the app', () => launch({ delayMs: 80 }))
})

test.afterAll(async () => {
  await launched.app.close()
})

test('from creating a course to its cards in Anki, search, and a lecture added later', async () => {
  const { page } = launched

  await test.step('first run: the key', async () => {
    await expect(page.getByRole('heading', { name: 'Welcome to Lectern' })).toBeVisible()
    await page.getByPlaceholder('sk-...').fill('sk-offline-test')
    await page.getByRole('button', { name: 'Continue' }).click()
  })

  await test.step('courses: create one', async () => {
    await expect(page.getByRole('heading', { name: 'Start your first course' })).toBeVisible()
    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Name of the new course').fill('Entrepreneurship')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('navigation', { name: 'Location' })).toContainText(
      'Entrepreneurship',
    )
  })

  await test.step('a folder: its lectures land on the workspace and junk stays out', async () => {
    const folder = test.info().outputPath('Entrepreneurship')
    const [first, second] = Object.entries(LECTURES)
    await mkdir(join(folder, 'Week 2'), { recursive: true })
    await mkdir(join(folder, '.venv'), { recursive: true })
    await writeFile(join(folder, first![0]), await makePdf(first![1]))
    await writeFile(join(folder, 'Week 2', second![0]), await makePdf(second![1]))
    await writeFile(join(folder, 'Week 3.pdf'), await makePdf([['Extra lecture', 'Topic.']]))
    await writeFile(join(folder, '.venv', 'ignored.pdf'), await makePdf([['Ignored']]))
    await writeFile(join(folder, '.DS_Store'), '')
    await page.getByLabel('Folder of lecture PDFs').setInputFiles(folder)
    await expect(page.getByRole('img', { name: /Lecture 01 Introduction, 4 slides/ })).toBeVisible()
    await expect(page.getByRole('img', { name: /Lecture 02 Effectuation, 4 slides/ })).toBeVisible()
    await expect(page.getByRole('img', { name: /Lecture 03 Week 3, 1 slide/ })).toBeVisible()
    const panel = page.getByRole('complementary')
    const note = panel.getByText(/About \d+ cards?\./)
    const cards = async (): Promise<number> =>
      Number(/About (\d+) card/.exec((await note.textContent()) ?? '')?.[1])
    await expect(note).toBeVisible()
    const good = await cards()
    await page.getByRole('button', { name: 'a pass' }).click()
    await expect.poll(cards).not.toBe(good)
    const pass = await cards()
    await page.getByRole('button', { name: 'a top grade' }).click()
    await expect.poll(cards).not.toBe(pass)
    expect(pass).toBeLessThan(good)
    expect(await cards()).toBeGreaterThan(good)

    await panel.getByText('Lecture files').click()
    await panel.getByRole('button', { name: 'Take Week 3 out of the course' }).click()
    await expect(page.getByRole('img', { name: /Lecture 03/ })).toHaveCount(0)
  })

  await test.step('the run: the engine’s four phases', async () => {
    await page.getByRole('button', { name: 'Make my cards' }).click()
    const phases = page.getByRole('list', { name: 'What Lectern is doing' })
    await expect(phases.getByRole('listitem')).toHaveCount(4)
  })

  await test.step('the result and instant course-wide search', async () => {
    const status = page.getByRole('region', { name: 'Status' })
    await expect(status).toContainText(/\d+ cards/, { timeout: 60_000 })
    await expect(status).toContainText('2 lectures')

    const search = page.getByLabel('Search cards')
    await search.fill('afford to lose')
    await expect(page.getByRole('region', { name: 'Search results' })).toContainText(
      'Affordable loss',
    )
    await search.fill('')
  })

  await test.step('lecture outline, unsaved draft survival, edit, write, remove', async () => {
    await page.getByRole('button', { name: /^(Open|Go to) lecture 02/ }).click()
    const panel = page.getByRole('complementary')
    await expect(panel).toContainText('Effectuation')
    await page.getByRole('button', { name: /^Affordable loss, \d+ cards?$/ }).click()
    await expect(panel.getByRole('heading', { name: 'Affordable loss' })).toBeVisible()

    const rows = panel.getByRole('listitem')
    const before = await rows.count()

    await panel
      .getByRole('button', { name: /^Edit the card:/ })
      .first()
      .click()
    await panel.getByLabel('Extra line, optional').fill('A draft I have not saved.')
    await page
      .getByRole('button', { name: /, \d+ cards?$/ })
      .filter({ hasNotText: 'Affordable loss' })
      .first()
      .click()
    await expect(panel.getByRole('heading', { name: 'Edit this card' })).toHaveCount(0)
    await page.getByRole('button', { name: /^Affordable loss, \d+ cards?$/ }).click()
    await expect(panel.getByLabel('Extra line, optional')).toHaveValue('A draft I have not saved.')
    await panel.getByRole('button', { name: 'Cancel' }).click()

    await panel
      .getByRole('button', { name: /^Edit the card:/ })
      .first()
      .click()
    const question = panel.getByLabel('Question')
    await question.fill(`What ${'really '.repeat(20)}counts?`)
    await expect(panel).toContainText('22 of 20 words')
    await panel.getByRole('button', { name: 'Save card' }).click()
    await expect(panel.getByRole('alert')).toHaveText('It has 22 words. The limit is 20.')
    await question.fill('What decides how much to put into a venture?')
    await panel.getByRole('button', { name: 'Save card' }).click()
    await expect(panel).toContainText('What decides how much to put into a venture?')
    await expect(rows).toHaveCount(before)

    await panel.getByRole('button', { name: 'Add your own card' }).click()
    await panel.getByLabel('Question').fill('Why does a small loss matter to a founder?')
    await panel.getByLabel('Answer').fill('It keeps the venture ==alive for the next try==.')
    await expect(panel.getByLabel('Card preview')).toContainText('alive for the next try')
    await panel.getByRole('button', { name: 'Add card' }).click()
    await expect(rows).toHaveCount(before + 1)

    await panel.getByRole('button', { name: /^Edit the card: What decides/ }).click()
    await panel.getByRole('button', { name: 'Remove card' }).click()
    await panel.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(rows).toHaveCount(before)
  })

  const status = page.getByRole('region', { name: 'Status' })
  const drop = async (lectures: Record<string, string[][]>) => {
    const files = await Promise.all(
      Object.entries(lectures).map(async ([name, slides]) => ({
        name,
        base64: (await makePdf(slides)).toString('base64'),
      })),
    )
    const dataTransfer = await page.evaluateHandle((dropped) => {
      const transfer = new DataTransfer()
      for (const { name, base64 } of dropped) {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
        transfer.items.add(new File([bytes], name, { type: 'application/pdf' }))
      }
      return transfer
    }, files)
    await page.dispatchEvent('.course-screen', 'drop', { dataTransfer })
  }
  let first = 0

  await test.step('send to Anki, edit and remove synced to Anki', async () => {
    await page.getByRole('button', { name: 'Whole course' }).click()
    const send = status.getByRole('button', { name: /^Send \d+ cards to Anki$/ })
    first = Number(/\d+/.exec((await send.textContent())!)![0])
    await send.click()
    await expect(status).toContainText(`${first} cards are in Anki, in 2 subdecks`)
    expect(await launched.notes()).toHaveLength(first)

    await page.getByRole('button', { name: /Open lecture 02/ }).click()
    const panel = page.getByRole('complementary')
    await panel
      .getByRole('button', { name: /^Edit the card:/ })
      .first()
      .click()
    await expect(panel).toContainText('This card is in Anki. Saving changes it there too')
    await panel
      .getByLabel('Extra line, optional')
      .fill('Sarasvathy calls this effectual reasoning.')
    await panel.getByRole('button', { name: 'Save card' }).click()
    await expect(panel.getByRole('heading', { name: 'Edit this card' })).toHaveCount(0)

    await panel
      .getByRole('button', { name: /^Edit the card:/ })
      .last()
      .click()
    await panel.getByRole('button', { name: 'Remove card' }).click()
    await expect(panel).toContainText('Remove it here and in Anki, with its progress?')
    await panel.getByRole('button', { name: 'Remove', exact: true }).click()
    first -= 1
    await page.getByRole('button', { name: 'Whole course' }).click()
    await expect(status).toContainText(`${first} cards are in Anki, in 2 subdecks`)
  })

  await test.step('settings, lecture added later, goal change, delete course', async () => {
    await page.getByRole('button', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { name: 'Your OpenAI key' })).toBeVisible()
    await page.getByRole('button', { name: 'Entrepreneurship' }).click()

    await drop(LATER)
    await expect(page.getByRole('img', { name: /Lecture 03 Lean startup, 3 slides/ })).toBeVisible()
    await page.getByRole('button', { name: 'Make cards for 1 new lecture' }).click()
    const send = status.getByRole('button', { name: /^Send \d+ cards? to Anki$/ })
    await expect(send).toBeVisible({ timeout: 60_000 })
    const later = Number(/\d+/.exec((await send.textContent())!)![0])
    await send.click()
    await expect(status).toContainText(`${first + later} cards are in Anki, in 3 subdecks`)

    const panel = page.getByRole('complementary')
    const courseFile = join(launched.courses, 'entrepreneurship', 'course.json')
    await status.getByRole('button', { name: 'Details' }).click()
    await panel.getByRole('button', { name: 'a pass' }).click()
    await expect
      .poll(async () => (JSON.parse(await readFile(courseFile, 'utf8')) as { goal: string }).goal)
      .toBe('pass')

    const notes = (await launched.notes()).length
    await panel.getByRole('button', { name: 'Delete course' }).click()
    await panel.getByRole('button', { name: 'Delete Entrepreneurship' }).click()
    await expect(page.getByRole('heading', { name: 'Start your first course' })).toBeVisible()
    expect(await readdir(launched.courses)).toEqual([])
    expect(await launched.notes()).toHaveLength(notes)
  })
})
