import { defineConfig, devices } from '@playwright/test'

const workers = process.env.SANGAM_E2E_WORKERS

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: workers ? Number(workers) : '50%',
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'list',
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'chromium-narrow',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } },
    },
    {
      name: 'chromium-touch-mobile',
      testMatch:
        /(?:mcp-setup|mcp-workspace|chat-memory|chat-profile|chat-task|feature-workflows|ui-bugfixes|source-change-recheck|project-assignments|projects|capture-projects-screenshots|everyday-workflow|crisp-ui|html-javascript|chat-publications|activity-token|motion|workspace-organizer|pdf-reader|create-to-write|workspace-evidence|review-inbox|revision-history|right-rail-and-published-evidence|workspace-agent|file-tree)\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } },
    },
    {
      name: 'webkit-mobile-evidence',
      testMatch:
        /(?:mcp-setup|mcp-workspace|feature-workflows|ui-bugfixes|workspace-evidence|create-to-write|revision-history|html-javascript|file-tree)\.spec\.ts/,
      use: { ...devices['iPhone 13'] },
    },
    {
      name: 'webkit-mobile-pdf',
      testMatch: /pdf-reader\.spec\.ts/,
      use: { ...devices['iPhone 13'] },
    },
    {
      name: 'webkit-mobile-projects',
      testMatch: /(?:projects|project-assignments)\.spec\.ts$/,
      use: { ...devices['iPhone 13'] },
    },
    {
      name: 'webkit-mobile-editorial',
      testMatch: /(?:chat-memory|chat-profile|chat-task|review-inbox)\.spec\.ts/,
      use: { ...devices['iPhone 13'] },
    },
  ],
})
