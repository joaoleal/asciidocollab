import { defineConfig } from '@playwright/test';

/**
 * Recordings for the project website's videos: NOT tests and not part of any gate. Runs
 * `e2e/demo/site/*.video.ts` one clip at a time against the isolated stack (`scripts/e2e-stack-up.sh`,
 * a production build of the web app), and writes each clip's footage and timeline under
 * `site/video/build/public/`. `site/video/editor` turns those into the finished clips.
 *
 * It runs from `apps/web` with the stack up, `NEXT_PUBLIC_API_URL=http://localhost:4100`,
 * `ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT=4120`, `ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN=e2e-git-token` and
 * `MAILPIT_URL=http://localhost:8126`: `pnpm exec playwright test -c playwright.site-video.config.ts [clip]`.
 */
export default defineConfig({
  testDir: './e2e/demo/site',
  testMatch: '**/*.video.ts',
  outputDir: '../../site/video/build/test-output',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  use: {
    // No device preset: its scale factor cannot go with the recorded windows' `viewport: null`.
    baseURL: process.env.SITE_VIDEO_BASE_URL ?? 'http://localhost:3100',
    viewport: { width: 1280, height: 800 },
    launchOptions: {
      ignoreDefaultArgs: ['--hide-scrollbars'],
      // The DevTools screencast ignores an emulated scale factor and captures at 1x. A recorded window
      // takes the browser's own size and scale instead (`viewport: null` in `Clip.addActor`).
      args: ['--force-device-scale-factor=2', '--window-size=1280,800'],
    },
    // A step that cannot find its target stops the recording at once.
    actionTimeout: 15_000,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
});
