import { availableParallelism } from 'node:os';
import { defineConfig, devices } from '@playwright/test';
import { availableBytes } from '../../scripts/lib/machine-memory.cjs';
import { projectsOfPart } from './playwright-parts';
import { suiteWorkerCount } from './playwright-workers';

const WEB_URL = process.env.NEXT_PUBLIC_WEB_URL ?? 'http://localhost:3000';

// ─── Spec groups, named once ─────────────────────────────────────────────────
// `testDir: './e2e'` means the default `chromium` project claims EVERY spec under e2e/ that its
// `testIgnore` does not remove. So for each spec that belongs somewhere else, the same list has to
// appear TWICE — once as the owning project's `testMatch`, once as a `chromium` `testIgnore` entry —
// and the two are only in agreement while someone keeps them in agreement. They twice were not:
// naming pdf-parity's specs file by file left the render-equivalence suite running here as well as
// under its own config, and then left 13 print-fidelity spec files plus internal-link-targets doing
// the same (153 tests, executed a second time inside `chromium` at a 45 s budget against a live app
// stack they make no use of, contending with the collab/preview suites the worker cap protects).
//
// Both escapes are the same defect, not two: a list duplicated by hand drifts the moment a file is
// added. Declaring each group ONCE here and spreading it into both places makes the two structurally
// identical rather than coincidentally equal — a spec added to a group below is routed and excluded
// in one edit. The two stack-free suites are matched BY DIRECTORY for the same reason: a fourteenth
// print-fidelity spec must be covered without anyone remembering this file exists.
const SETUP_SPEC = '**/auth-first-run.spec.ts';

// The specs that open or close registration, or that need it closed, serialized into their own project
// below. The setting belongs to the whole stack, so two of them at once change it under each other: a
// `/register` that must redirect to `/login` stays put while another spec has registration open.
const REGISTRATION_SPECS = [
  '**/email-verification-gate.spec.ts',
  '**/open-registration-toggle.spec.ts',
  '**/self-registration.spec.ts',
  '**/auth-session.spec.ts',
];

// Run under their own stack-free configs (playwright.pdf-parity.config.ts,
// playwright.render-equivalence.config.ts): they drive the wasm engine / render worker + shims
// directly and must not depend on the `setup` project or a live web server.
//
// The 45 s budget here was not merely generous-in-the-wrong-place. render-equivalence's
// web-format-reference.spec.ts BUILDS A DOCKER IMAGE in `beforeAll`, and a `beforeAll` is bounded by
// the per-test timeout — a cold reference build cannot finish inside 45 s, so that gate's only
// possible outcomes here were "passes because the image was already cached" or "times out". Their
// own configs declare what they actually need (240 s, `workers: 1`, no stack).
const STACK_FREE_SUITES = ['**/pdf-parity/**', '**/render-equivalence/**'];

// Run by scripts/ci/docker.sh against the production images (playwright.production-images.config.ts).
const PRODUCTION_IMAGE_SPECS = ['**/production-images/**'];

// The heavy in-browser PDF specs: each spins up a tens-of-MiB wasm engine, so running them alongside
// the rest under the shared worker cap thrashes the box and the large same-origin blob fetch aborts.
// They stay against the live stack, just serialized into their own project below.
const PDF_ENGINE_SPECS = [
  '**/pdf-preview-responsive.spec.ts',
  '**/pdf-image-embed.spec.ts',
  // Exports a real PDF, waiting on an include the test holds back.
  '**/pdf-export-includes.spec.ts',
  // Exports a real PDF per assertion, so it boots the same engine — and additionally shares one
  // administrator drop folder across its tests, which only a single worker can be trusted with.
  // Left in the default project it failed all three retries under gate load while passing alone,
  // which is precisely the starvation the `chromium-pdf` project exists to prevent.
  '**/pdf-extensions.spec.ts',
];

// The specs that read or write the EDITOR PREFERENCES, serialized into their own project below.
//
// Those preferences (`scrollSyncEnabled`, `softWrap`, `previewStyle`) are stored per ACCOUNT, and
// every spec in this suite signs in as the same test administrator — so they are shared mutable state
// between spec FILES, which the default project runs three at a time. Seeding a value before opening
// the page and restoring it afterwards (`e2e/helpers/editor-preferences.ts`) is necessary but not
// sufficient on its own: between one file's seed and its page reading the value back at mount there
// are seconds of project/file setup, and another file clicking the Print style or the scroll-sync
// toggle inside that window changes what the first one mounts under. That is not hypothetical — a
// leaked `scrollSyncEnabled: true` is what made `project-preview.spec.ts`'s "off by default"
// assertion fail on CI, and stickily: every retry re-read the same leaked value.
//
// One worker over the whole group is what actually removes it, because the hazard is two of THESE
// files overlapping, not these files overlapping the rest of the suite. The group therefore runs
// alongside `chromium` rather than after it; only its own members are serialized. `preview-
// adaptive-delay.spec.ts` also picks a style and belongs to this group by that rule, but it is a
// timing spec first — it stays in `chromium-timing`, which runs alone and, under CI, strictly after
// this project (see `chromium-pdf`'s dependencies).
const PREFERENCE_SPECS = [
  '**/project-preview.spec.ts',
  '**/print-preview.spec.ts',
  '**/print-preview-scrollbar.spec.ts',
  '**/print-preview-theme.spec.ts',
  '**/preview-no-horizontal-overflow.spec.ts',
  '**/preview-morph-preservation.spec.ts',
  '**/editor-line-wrap.spec.ts',
  '**/git-gitignore.spec.ts',
];

// The specs that change the instance's agent setting. It is one value for the whole stack, so a spec
// turning agents off (or back to what it found) while another is mid-flow refuses the other's agent and
// fails it. Same remedy as the preferences: one worker over the group, alongside `chromium`.
const AGENT_SETTING_SPECS = [
  '**/agent-connect.spec.ts',
  '**/agent-edits.spec.ts',
  '**/agent-files.spec.ts',
  '**/agent-mcp.spec.ts',
  '**/agent-oversight.spec.ts',
  '**/agent-policy.spec.ts',
  '**/agent-presence.spec.ts',
  '**/agent-requests.spec.ts',
  '**/agent-suggestions.spec.ts',
  '**/agent-visibility.spec.ts',
];

// The preview TIMING specs, for the same reason and in their own project below: they measure how
// long a refresh takes, so sharing the box with two other browser workers measures contention and
// reports it as the preview being slow.
const PREVIEW_TIMING_SPECS = [
  '**/preview-adaptive-delay.spec.ts',
  '**/preview-refresh-guarantee.spec.ts',
  '**/preview-file-switch.spec.ts',
];

export default defineConfig({
  testDir: './e2e',
  // Per-test budget. Kept generous so a COLD first render — the AsciiDoc→HTML web worker and Yjs
  // sync warming up on the first preview/editor mount after the stack starts — has room to complete
  // within a single attempt under gate load, rather than tripping the deadline and surfacing as a
  // flaky retry. Steady-state tests finish in a few seconds; only cold starts approach this.
  timeout: 45_000,
  // Whole-run ceiling, and the reason it exists: the per-test `timeout` above bounds a test that
  // hangs, not a RUN that stops making progress. A worker wedged between tests, a stack that stops
  // answering, a retry storm — none of those trip a per-test deadline, and a run in that state used
  // to sit until the CI job was killed.
  //
  // A green run takes ~10 minutes. The headroom over that is for a RED one: the serialized
  // `chromium-timing` phase is not overlapped with anything, and its eleven long-budget tests are the
  // slowest way this suite can legitimately fail. Sized so a run that fails honestly still reaches the
  // end and reports which assertion failed — a ceiling that truncates a real failure into "timed out"
  // is worse than no ceiling, because it looks like a hang and hides a result.
  //
  // Set BELOW the e2e job's `timeout-minutes` deliberately. Playwright stopping itself prints what
  // was still running and leaves the HTML report for the workflow to upload; the runner killing the
  // job produces neither. The gap between the two is what keeps that diagnostic.
  globalTimeout: 45 * 60 * 1000,
  // A retry is there for its trace, not to turn a failure green: a test that passes only on a retry fails
  // the run. Letting it pass once nearly hid a real sign-out bug.
  retries: process.env.CI ? 2 : 0,
  failOnFlakyTests: true,
  // Cap concurrency for the isolated stack: every collab-backed test opens Yjs sync session(s) against
  // a SINGLE test collaboration server, and collab pair-tests use two browser contexts each. The
  // Playwright default (one worker per CPU core) over-subscribes that server on a many-core machine, so
  // its Yjs sync lags and content-dependent assertions race an empty pre-sync document — surfacing as
  // intermittent failures in the heavy collab+preview specs (preview render, file-restore, outline).
  // 3 keeps the collab server within sync budget under gate load — 4 still let the post-navigation
  // re-sync lag past even the generous per-spec waits (observed as retried "preview render" / restore
  // flakes) — while staying reasonably fast. The cap is applied UNCONDITIONALLY (not only under CI): a
  // bare local `npx playwright test` must not oversubscribe either.
  //
  // Below the cap, the machine decides: the browsers share it with the whole stack, and on CI's
  // 4-core runner three workers made typing 10-20× slower than on a desktop, so the two-browser
  // specs ran out of time. See `playwright-workers.ts`. Override with PLAYWRIGHT_WORKERS when you
  // know the run won't contend (e.g. a single spec).
  workers: suiteWorkerCount({
    cores: availableParallelism(),
    // What the machine has left, or the container or scope this runs in when that is less.
    freeBytes: availableBytes(),
    requested: process.env.PLAYWRIGHT_WORKERS,
  }),
  // `line` for readable console output everywhere; in CI also emit the self-contained HTML report
  // (traces/screenshots are copied into playwright-report/) that the workflow uploads as an artifact
  // for debugging failures. `open: 'never'` so a failing CI run doesn't try to launch a browser.
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : [['line']],
  use: {
    baseURL: WEB_URL,
    trace: 'on-first-retry',
  },
  // E2E_PART picks one of the two parts CI runs on separate machines; the whole suite without it.
  projects: projectsOfPart([
    // Phase 1: First-run test must run before any other test creates users.
    // auth-first-run.spec.ts checks isConfigured() and registers the first admin
    // user (TEST_USER) on an empty database. All other projects depend on this so
    // they start with a known-good user in the database.
    {
      name: 'setup',
      testMatch: SETUP_SPEC,
    },

    // Phase 2a: the specs that open, close or depend on open registration, one at a time. It is a single
    // setting for the whole stack (see REGISTRATION_SPECS above), so `workers: 1` / `fullyParallel: false`
    // is what keeps one of them from closing registration, or opening it, in the middle of another. They
    // still run alongside `chromium`, where nothing depends on the setting.
    {
      name: 'chromium-registration',
      use: { ...devices['Desktop Chrome'] },
      testMatch: REGISTRATION_SPECS,
      workers: 1,
      fullyParallel: false,
      dependencies: ['setup'],
    },

    // Phase 2c: All remaining tests. None depends on open registration, so they are safe to run
    // concurrently with chromium-registration.
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      // Every entry is a group declared at the top of this file, spread rather than retyped: the
      // project that OWNS each group below reads from the same constant, so the two cannot disagree.
      // The stack-free suites are excluded outright; the engine and timing groups are only moved to
      // their own serialized projects — still run, just not here.
      testIgnore: [
        SETUP_SPEC,
        ...REGISTRATION_SPECS,
        ...STACK_FREE_SUITES,
        ...PRODUCTION_IMAGE_SPECS,
        ...PDF_ENGINE_SPECS,
        ...PREVIEW_TIMING_SPECS,
        ...PREFERENCE_SPECS,
        ...AGENT_SETTING_SPECS,
      ],
      dependencies: ['setup'],
    },

    // Phase 2c-bis: the specs that depend on the account's editor preferences, one at a time.
    //
    // `workers: 1` / `fullyParallel: false` is the whole point: these files share one account's
    // preferences (see PREFERENCE_SPECS above), so only one of them may be in flight at a time. They
    // still run CONCURRENTLY with `chromium` — no spec outside this group touches those preferences,
    // so there is nothing to serialize against out there, and the phase costs no extra wall clock
    // beyond its own members no longer sharing three workers.
    {
      name: 'chromium-prefs',
      use: { ...devices['Desktop Chrome'] },
      testMatch: PREFERENCE_SPECS,
      workers: 1,
      fullyParallel: false,
      dependencies: ['setup'],
    },

    // Phase 2c-ter: the specs that change the instance's agent setting, one at a time (see
    // AGENT_SETTING_SPECS above). No other spec reads that setting, so the group runs alongside `chromium`.
    {
      name: 'chromium-agents',
      use: { ...devices['Desktop Chrome'] },
      testMatch: AGENT_SETTING_SPECS,
      workers: 1,
      fullyParallel: false,
      dependencies: ['setup'],
    },

    // Phase 2d: The heavy in-browser PDF preview spec, run one-at-a-time. It boots a fresh wasm engine
    // (tens of MiB compiled + a warm Ruby VM), so this project pins `workers: 1` / `fullyParallel:
    // false` to keep only ONE engine alive at a time — concurrent engines starve each other and abort
    // the engine-blob fetch. It still exercises the real app stack (it depends on `setup`); only the
    // concurrency is capped for this project, not for the whole suite.
    {
      name: 'chromium-pdf',
      use: { ...devices['Desktop Chrome'] },
      testMatch: PDF_ENGINE_SPECS,
      workers: 1,
      fullyParallel: false,
      // Under the gate (CI=1) this project runs AFTER `chromium`, not concurrently with it. `workers:
      // 1` keeps only one wasm engine alive WITHIN this project, but nothing stopped the whole project
      // from overlapping the 3-worker `chromium` project — so a tens-of-MiB engine rendering a PDF
      // export competed with the preview/editor suite for the same cores. Under peak gate load that
      // mutual starvation surfaced as retried timeouts on BOTH sides: the export's `download` event
      // (here) and, over in `chromium`, cold preview renders and editor mounts (preview-conditionals,
      // rename-suggestion-timing). Serializing the two phases removes the contention at its source
      // rather than widening timeouts around it. Locally (CI unset) the dependency stays light so a
      // single `npx playwright test pdf-extensions.spec.ts` does not drag the whole `chromium` suite in
      // first — the box is not contended there, which is the only reason the overlap was ever safe.
      // `chromium-prefs` is in the chain too, and not for contention: `preview-adaptive-delay.spec.ts`
      // (in `chromium-timing`, below) selects the Print style, which is stored on the same shared
      // account those specs depend on. Ordering the two phases is what keeps them from overlapping.
      // `chromium-agents` is there for the same contention: without it the agent specs could still be
      // running when the timing phase, which needs the machine to itself, begins.
      dependencies: process.env.CI ? ['chromium', 'chromium-prefs', 'chromium-agents', 'chromium-registration'] : ['setup'],
    },

    // Phase 2e: the preview TIMING specs, run last and alone.
    //
    // These three measure elapsed milliseconds — how soon a refresh lands after the last keystroke,
    // how far apart repeated refreshes of one document fall, how long a file switch takes to show
    // content — and compare them against fixed targets or other figures from the same run. Each already says in its own header that it must not share the box; what none of them
    // had was anything making that true. `test.describe.configure({ mode: 'serial' })` orders the
    // tests WITHIN a file and does nothing about the two other spec files running beside it, so under
    // the 3-worker `chromium` project they measured contention and attributed it to the preview.
    //
    // On a developer machine that is harmless — there are cores to spare, which is why these pass
    // locally and always have. On CI's two-core runner it is not: a 15,000-line render that competes
    // for a core takes wildly different times from one sample to the next, and the spread check reads
    // that as a queued render. Serializing the phase removes the contention rather than widening the
    // budgets around it — the same reasoning, and the same mechanism, as `chromium-pdf` above.
    //
    // NOT a relaxation: every target, baseline and allowance is untouched. This only gives the
    // measurement the conditions it documents as its premise.
    {
      name: 'chromium-timing',
      use: { ...devices['Desktop Chrome'] },
      testMatch: PREVIEW_TIMING_SPECS,
      workers: 1,
      fullyParallel: false,
      // One retry here, not the suite's two. These eleven tests carry the largest per-test budgets in
      // the suite (300s, 300s, 180s per describe), and as a serial phase every attempt is paid in
      // full rather than divided across three workers: a worst case of ~43 minutes per attempt, which
      // at three attempts would run past the whole-run `globalTimeout` and replace the assertion that
      // failed with a bare "timed out" — losing the diagnostic that timeout exists to preserve.
      //
      // Retries were also worth more when this ran inside `chromium`, where a failure was as likely to
      // be a contended box as a real regression. Serialized, that reason is gone; one retry still
      // records a trace without paying for a third pass over a test that is failing for real.
      retries: process.env.CI ? 1 : 0,
      // Last in the chain under CI: `chromium-pdf` already runs after `chromium`, so depending on it
      // leaves nothing else in flight by the time these start.
      //
      // The non-CI branch is for a BARE `npx playwright test preview-file-switch.spec.ts`, so it does
      // not drag the whole suite in first. Note it does NOT apply to `scripts/ci/e2e-local.sh`, which
      // deliberately exports CI=1 to match the gate's retry policy — the local gate takes the same
      // serialized path CI does, which is what makes it a rehearsal rather than a different run.
      dependencies: process.env.CI ? ['chromium-pdf'] : ['setup'],
    },
  ], process.env.E2E_PART),
});
