import { test, expect } from '@playwright/test'

// Prerequisites: frontend test server on localhost:5199 (started via webServer config)
// VITE_SUPABASE_URL is empty → dev bypass active → HUD loads directly without login.

const URL = 'http://localhost:5199'

test.describe('HUD — initial load', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL)
    await page.waitForLoadState('networkidle')
  })

  test('shows JARVIS title in the header', async ({ page }) => {
    await expect(page.getByText('JARVIS', { exact: true }).first()).toBeVisible()
  })

  test('shows AI AGENT MODULE subtitle', async ({ page }) => {
    await expect(page.getByText('AI AGENT MODULE')).toBeVisible()
  })

  test('renders the left panel with MCP TOOLS section', async ({ page }) => {
    await expect(page.getByText('MCP TOOLS')).toBeVisible()
  })

  test('renders the right panel with ROUTING DECISIONS section', async ({ page }) => {
    await expect(page.getByText('ROUTING DECISIONS')).toBeVisible()
  })

  test('renders ACTIVE TOOL CALLS section in the right panel', async ({ page }) => {
    await expect(page.getByText('ACTIVE TOOL CALLS')).toBeVisible()
  })

  test('renders TASK QUEUE section', async ({ page }) => {
    await expect(page.getByText('TASK QUEUE')).toBeVisible()
  })

  test('renders COST TRACKER section', async ({ page }) => {
    await expect(page.getByText('COST TRACKER')).toBeVisible()
  })

  test('shows CONVERSATION TRANSCRIPT label in center panel', async ({ page }) => {
    await expect(page.getByText('CONVERSATION TRANSCRIPT')).toBeVisible()
  })

  test('shows TEXT COMMAND label for the chat input area', async ({ page }) => {
    await expect(page.getByText('TEXT COMMAND')).toBeVisible()
  })

  test('shows STANDBY system state on initial load', async ({ page }) => {
    await expect(page.getByText('STANDBY')).toBeVisible()
  })

  test('clock displays current time', async ({ page }) => {
    const timePattern = /\d{2}:\d{2}:\d{2}/
    const timeEl = page.locator('div').filter({ hasText: timePattern }).first()
    await expect(timeEl).toBeVisible()
  })
})

test.describe('HUD — chat input', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL)
    await page.waitForLoadState('networkidle')
  })

  test('chat text input is present and accepts text', async ({ page }) => {
    const input = page.locator('input[placeholder="Type a command..."]')
    await expect(input).toBeVisible()
    await input.fill('test message')
    await expect(input).toHaveValue('test message')
  })

  test('SEND button is disabled when input is empty', async ({ page }) => {
    const sendBtn = page.getByRole('button', { name: 'SEND' })
    await expect(sendBtn).toBeDisabled()
  })

  test('file attachment button is visible', async ({ page }) => {
    const attachBtn = page.locator('button[title="Attach file"]')
    await expect(attachBtn).toBeVisible()
  })

  test('mic button is visible', async ({ page }) => {
    const micBtn = page.locator('button').filter({ hasText: '🎤' })
    await expect(micBtn).toBeVisible()
  })

  test('VOICE STATUS label is visible', async ({ page }) => {
    await expect(page.getByText(/VOICE STATUS/)).toBeVisible()
  })
})

test.describe('HUD — task queue', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL)
    await page.waitForLoadState('networkidle')
  })

  test('ADD TASK button opens input and adds a task', async ({ page }) => {
    await page.getByRole('button', { name: '+ ADD TASK' }).click()
    const input = page.locator('input[placeholder="Task description..."]')
    await expect(input).toBeVisible()
    await input.fill('Check API status')
    await input.press('Enter')
    await expect(page.getByText('Check API status')).toBeVisible()
  })

  test('Escape key closes the task input', async ({ page }) => {
    await page.getByRole('button', { name: '+ ADD TASK' }).click()
    const input = page.locator('input[placeholder="Task description..."]')
    await expect(input).toBeVisible()
    await input.press('Escape')
    await expect(input).not.toBeVisible()
  })

  test('multiple tasks can be added', async ({ page }) => {
    await page.getByRole('button', { name: '+ ADD TASK' }).click()
    const input = page.locator('input[placeholder="Task description..."]')
    await input.fill('First task')
    await input.press('Enter')

    await page.getByRole('button', { name: '+ ADD TASK' }).click()
    const input2 = page.locator('input[placeholder="Task description..."]')
    await input2.fill('Second task')
    await input2.press('Enter')

    await expect(page.getByText('First task')).toBeVisible()
    await expect(page.getByText('Second task')).toBeVisible()
  })
})

test.describe('HUD — stat boxes', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL)
    await page.waitForLoadState('networkidle')
  })

  test('shows API LATENCY stat box', async ({ page }) => {
    await expect(page.getByText('API LATENCY')).toBeVisible()
  })

  test('shows CONTEXT stat box', async ({ page }) => {
    await expect(page.getByText('CONTEXT')).toBeVisible()
  })

  test('shows UPTIME stat box', async ({ page }) => {
    await expect(page.getByText('UPTIME')).toBeVisible()
  })

  test('shows REQUESTS stat box', async ({ page }) => {
    await expect(page.getByText('REQUESTS')).toBeVisible()
  })
})
