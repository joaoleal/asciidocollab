const eslint = require('@eslint/js');
const tseslint = require('typescript-eslint');
const jsdoc = require('eslint-plugin-jsdoc');
const unicorn = require('eslint-plugin-unicorn').default;
const nextPlugin = require('@next/eslint-plugin-next');
const redos = require('eslint-plugin-redos');
const security = require('eslint-plugin-security');
const globals = require('globals');

/**
 * The repository's own rules. `no-inline-config` refuses every comment that configures ESLint from
 * inside a file (`eslint-disable`, `eslint-disable-next-line`, `/* eslint rule: … *\/`, `/* global *\/`, …):
 * a rule that has to give way does so here, for the files that need it, with the reason beside it.
 * It asks ESLint itself which comments are directives, so it agrees with ESLint on every spelling.
 * Tested by `apps/web/tests/lint/no-inline-config-rule.test.ts`.
 */
const repositoryRules = {
  rules: {
    'no-inline-config': {
      meta: {
        type: 'problem',
        docs: { description: 'Refuse comments that configure ESLint from inside a file.' },
        schema: [],
        messages: {
          refused:
            'Configure ESLint in eslint.config.js, not in a comment: fix the cause, or scope the rule there to the files that need it and say why.',
        },
      },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getInlineConfigNodes()) {
              context.report({ loc: comment.loc, messageId: 'refused' });
            }
          },
        };
      },
    },
  },
};

module.exports = tseslint.config(
  // Design-sync working artifacts (also .gitignored): generated .jsx/CSS not part of any tsconfig
  // project, so linting them errors out. Keep in sync with the design-sync entries in .gitignore.
  { ignores: ['**/dist/**', '**/*.generated.ts', 'node_modules/**', '**/coverage/**', '**/*.js', '**/*.cjs', '**/*.mjs', '**/*.d.ts', '**/specs/**', '**/.next/**', '**/.next-dev/**', '**/next-env.d.ts', '**/public/vendor/**', '**/prisma.config.ts', '**/scripts/**', '.claude/**', '.specify/extensions/**', 'ds-bundle/**', '.ds-sync/**', '.design-sync/**'] },

  eslint.configs.recommended,

  // No file configures ESLint for itself. `noInlineConfig` makes such a comment inert, so it cannot
  // switch this rule off either, and the rule turns it into an error.
  {
    linterOptions: { noInlineConfig: true },
    plugins: { asciidocollab: repositoryRules },
    rules: { 'asciidocollab/no-inline-config': 'error' },
  },

  ...tseslint.configs.recommended,

  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    plugins: {
      '@next/next': nextPlugin,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      '@next/next/no-html-link-for-pages': 'off',
    },
  },

  jsdoc.configs['flat/recommended-typescript'],

  unicorn.configs['flat/recommended'],

  // ReDoS detection (recheck engine) — catches polynomial/exponential regex backtracking.
  // A pattern it cannot decide exactly is fuzzed, and by default a trial that runs past a wall-clock limit
  // counts as slow: on a busy machine that reported linear patterns at random. Without those limits only
  // the number of matching steps decides, so the verdict is the same on every run.
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    plugins: { redos },
    rules: {
      'redos/no-vulnerable': ['error', { attackTimeout: null, incubationTimeout: null, seedingTimeout: null }],
    },
  },

  // Security heuristics — high-signal subset only. The blunt heuristics below are disabled:
  // they lack taint tracking and fire on legitimate code (the filesystem store's own I/O, client
  // string compares, internally-built regexes). Semgrep's taint analysis covers real path-injection
  // with precision, and `redos` (recheck) is the authority on regex safety — so the weaker
  // `safe-regex`-based rules here are redundant.
  security.configs.recommended,
  {
    rules: {
      'security/detect-object-injection': 'off',
      'security/detect-non-literal-fs-filename': 'off',
      'security/detect-possible-timing-attacks': 'off',
      'security/detect-non-literal-regexp': 'off',
      'security/detect-unsafe-regex': 'off',
    },
  },

  {
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.json',
          './packages/asciidoc-core/tsconfig.eslint.json',
          './packages/primitives/tsconfig.eslint.json',
          './packages/domain/tsconfig.eslint.json',
          './packages/shared/tsconfig.eslint.json',
          './packages/db/tsconfig.json',
          './packages/infrastructure/tsconfig.eslint.json',
          './packages/testing/tsconfig.json',
          './apps/api/tsconfig.eslint.json',
          './apps/collab/tsconfig.eslint.json',
          './apps/git-worker/tsconfig.eslint.json',
          './apps/mcp/tsconfig.eslint.json',
          './apps/web/tsconfig.eslint.json',
        ],
        tsconfigRootDir: __dirname,
      },
    },
  },

  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-deprecated': 'error',
      'no-console': 'warn',

      'unicorn/filename-case': 'error',
      'unicorn/no-null': 'off',
      'unicorn/no-useless-undefined': 'off',
      'unicorn/prefer-module': 'off',
      'unicorn/prefer-node-protocol': 'off',
      'unicorn/prefer-top-level-await': 'off',
      'unicorn/no-array-callback-reference': 'off',
      'unicorn/no-process-exit': 'off',

      'jsdoc/require-jsdoc': ['error', {
        publicOnly: true,
        require: {
          ClassDeclaration: true,
          ClassExpression: true,
          MethodDefinition: true,
          FunctionDeclaration: true,
          FunctionExpression: false,
          ArrowFunctionExpression: false,
        },
        contexts: [
          'TSInterfaceDeclaration',
          'TSTypeAliasDeclaration',
          'TSMethodSignature',
          'TSPropertySignature',
          'TSEnumDeclaration',
        ],
      }],
      'jsdoc/require-param': ['error', { checkConstructors: true }],
      'jsdoc/require-hyphen-before-param-description': ['error', 'always'],
      'jsdoc/require-param-description': 'error',
      'jsdoc/require-returns-description': 'error',
      'jsdoc/require-throws': 'error',
      'jsdoc/sort-tags': ['error', {
        tagSequence: [
          { tags: ['param', 'returns', 'throws'] },
        ],
      }],
      'jsdoc/tag-lines': ['error', 'any', { startLines: 1 }],
      'jsdoc/require-description': 'error',
      // `abbreviations` keeps the rule from treating the period inside a Latin abbreviation as a
      // sentence terminator — without it, the auto-fixer capitalizes the word after "e.g."/"i.e."
      // ("e.g. Via a header"), corrupting mid-sentence prose.
      'jsdoc/require-description-complete-sentence': ['error', {
        abbreviations: ['e.g.', 'i.e.', 'etc.'],
      }],
      'jsdoc/no-blank-blocks': 'error',
      'jsdoc/informative-docs': ['error', {
        uselessWords: [
          'a', 'an', 'the', 'and', 'but', 'or', 'for', 'nor', 'so', 'yet',
          'interface', 'type', 'class', 'hook', 'function', 'method',
          'handler', 'component', 'helper', 'utility', 'service', 'manager',
          'object', 'result',
        ],
      }],
      'jsdoc/check-tag-names': ['error', { definedTags: ['invariant'] }],
      'jsdoc/no-types': 'error',
    },
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
    },
    settings: {
      jsdoc: {
        contexts: [
          'TSInterfaceDeclaration',
          'TSTypeAliasDeclaration',
          'TSMethodSignature',
          'TSPropertySignature',
        ],
        definedTags: ['invariant'],
      },
    },
  },

  {
    files: ['**/*.tsx'],
    rules: {
      'unicorn/prevent-abbreviations': ['error', {
        checkProperties: false,
        allowList: {
          props: true,
          ref: true,
        },
        replacements: {
          // "AsciiDoc" is a brand name, not an abbreviation of "AsciiDocument"
          doc: false,
        },
      }],
    },
  },

  {
    files: ['**/components/ui/**'],
    rules: {
      'unicorn/filename-case': 'off',
      'jsdoc/require-jsdoc': 'off',
    },
  },

  // One look and one behaviour for every control of the web app: buttons, dialogs, menus, selects and
  // tooltips come from `components/ui`, which fixes their sizes, cues and accessibility. Everything
  // here has a counterpart there; the message names it. There is no exception list, and none should be
  // added: extend the component in `components/ui` instead. Tested by
  // `apps/web/tests/lint/ui-consistency-rules.test.ts`.
  {
    files: ['apps/web/src/**/*.tsx', 'src/**/*.tsx'],
    ignores: ['**/components/ui/**'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: 'JSXOpeningElement[name.name="button"]',
          message:
            'Use Button or IconButton (@/components/ui/button), SegmentedControl for a choice between a few options, or Pressable for a whole row or card.',
        },
        {
          selector: 'JSXOpeningElement[name.name="select"]',
          message: 'Use Select (@/components/ui/select). An empty value is allowed for a "Not set" choice.',
        },
        {
          selector: 'JSXOpeningElement[name.name=/^(Button|IconButton)$/] > JSXAttribute[name.name=/^(className|style)$/]',
          message: 'A button takes its size and spacing from `size` and `layout`, so that all buttons match. Do not style it.',
        },
        {
          selector: 'JSXOpeningElement[name.name=/^(Button|IconButton)$/] > JSXAttribute[name.name="title"]',
          message: 'Use the `tooltip` prop: a native title is a second tooltip, and the keyboard never reaches it.',
        },
        {
          selector: 'JSXOpeningElement[name.name=/^(Button|IconButton)$/] > JSXAttribute[name.name="disabled"]',
          message: 'Use `disabledReason`, which disables the button and says why, or `busy` while its own action runs.',
        },
        {
          selector: 'JSXAttribute[name.name="role"][value.value=/^(alert)?dialog$/]',
          message: 'Use AppDialog (@/components/ui/app-dialog), the one dialog shell.',
        },
      ],
      'no-restricted-imports': ['error', {
        paths: [
          ...['@radix-ui/react-dialog', '@radix-ui/react-alert-dialog'].map((name) => ({
            name,
            message: 'Use AppDialog (@/components/ui/app-dialog), or ConfirmationDialog for a yes/no question.',
          })),
          { name: '@radix-ui/react-tooltip', message: 'Use the `tooltip` prop of a button, or Tooltip (@/components/ui/tooltip).' },
          { name: '@radix-ui/react-dropdown-menu', message: 'Use DropdownMenu (@/components/ui/dropdown-menu).' },
          { name: '@radix-ui/react-select', message: 'Use Select (@/components/ui/select).' },
        ],
      }],
    },
  },

  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/tests/**/*.ts', '**/e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-assertions': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      'jsdoc/require-jsdoc': 'off',
      'jsdoc/require-description-complete-sentence': 'off',
      'jsdoc/informative-docs': 'off',
      'jsdoc/require-throws': 'off',
      'jsdoc/no-blank-blocks': 'off',
      'jsdoc/require-description': 'off',
      // Test doubles/fixtures intentionally use throwaway regexes on tiny literal inputs.
      'redos/no-vulnerable': 'off',
    },
  },

  // No test is ever skipped, in any suite: a skipped test makes a green run say more than it checked.
  // A test prepares what it needs, or fails when it cannot (`requirePrerequisite` in the e2e helpers);
  // a tool that is no check belongs in apps/web/playwright.tools.config.ts. Tested by
  // `apps/web/tests/lint/no-skipped-tests-rule.test.ts`.
  {
    files: ['**/tests/**/*.{ts,tsx}', '**/e2e/**/*.ts', '**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...[
        'MemberExpression[object.name=/^(it|test|describe|testInfo)$/][property.name=/^(skip|fixme|todo|only)$/]',
        'MemberExpression[object.property.name=/^(describe|concurrent)$/][property.name=/^(skip|fixme|only)$/]',
        'MemberExpression[object.callee.property.name="info"][property.name=/^(skip|fixme)$/]',
        'CallExpression[callee.name=/^(xit|xtest|xdescribe|fdescribe)$/]',
      ].map((selector) => ({
        selector,
        message: 'No skipped or focused tests. Let the test prepare what it needs, and fail when it cannot.',
      }))],
    },
  },

  // `packages/testing` is the test harness itself — it has no runtime path into any service, and it
  // is loaded only by jest. `no-console` exists so that production code logs through `request.log` or
  // a pino instance; a harness has neither, and the one call here reports a retried testcontainer
  // start, which is precisely the kind of thing a test log has to say out loud. The rule is scoped
  // away from this package rather than silenced at the call site, because an inline disable would
  // also cover whatever the next edit puts beside it.
  {
    files: ['packages/testing/src/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // A `*.tool.ts` is a Playwright tool run by hand (`playwright.tools.config.ts`), not a check: what it
  // prints to the console is its output, the paths and values its user asked for.
  {
    files: ['apps/web/e2e/**/*.tool.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // The asciidoc-pdf engine integration test prints the source-map sample and alignment rows it
  // checks, so a failing run in CI shows the coordinates without a re-run.
  {
    files: ['packages/asciidoc-pdf/tests/integration/engine.integration.test.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // The browser has no server log and the web app no client-side logger, so a failure only the
  // browser sees is written to its console. Every module reports through this one file.
  {
    files: ['apps/web/src/lib/browser-console.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // The print-fidelity spec asserts what the preview SHOWS, which is `innerText`: `textContent` also
  // reads an element hidden with `display: none`, the very line the spec asserts is not shown.
  {
    files: ['apps/web/e2e/pdf-parity/print-fidelity/print-fidelity.spec.ts'],
    rules: {
      'unicorn/prefer-dom-node-text-content': 'off',
    },
  },

  // Patterns whose worst case is polynomial but whose input is one formula's or one diagram's SVG,
  // produced in the worker, or one diagram block's source. Each file holds those patterns and nothing
  // else (see its header), so the code that uses them stays under the check.
  {
    files: [
      'apps/web/src/workers/shims/bounded-svg-patterns.ts',
      'packages/asciidoc-pdf/src/pipeline/stages/bounded-diagram-patterns.ts',
    ],
    rules: {
      'redos/no-vulnerable': 'off',
    },
  },

  // Third boundary of the same kind as the two below: `T` is the success payload each git-worker RPC
  // declares, and there is no runtime schema to check an arbitrary `T` against. The worker and its
  // client share the envelope by construction, so the one `body.data as T` in this file stays.
  {
    files: ['packages/infrastructure/src/services/git-worker-envelope.ts'],
    rules: {
      '@typescript-eslint/consistent-type-assertions': 'off',
    },
  },

  // Import-boundary: the browser-only PDF leaf must stay inward-only. It may depend on the
  // shared asciidoc-core primitive and external libraries, but must NEVER reach outward into an
  // application/delivery package (web/api/collab) or any code under apps/ — app-specific wiring
  // (concrete assemblers, workers) is supplied by the app at its composition root, not imported
  // back into the environment-agnostic engine. Type-aware linting is owned by the package's own
  // tsconfig; here we only need syntactic import analysis, so the shared type-checked project set
  // (which does not list this package) is switched off to avoid a parse error.
  {
    files: ['packages/asciidoc-pdf/**/*.ts'],
    languageOptions: { parserOptions: { project: false } },
    rules: {
      '@typescript-eslint/no-deprecated': 'off',
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['@asciidocollab/web', '@asciidocollab/api', '@asciidocollab/collab'],
            message:
              'The browser-only asciidoc-pdf leaf must not depend on an application package; wire app-specific code in the app at its composition root instead.',
          },
          {
            group: ['**/apps/*', '**/apps/*/**'],
            message:
              'The browser-only asciidoc-pdf leaf must not import application/delivery code under apps/; wire app-specific code in the app at its composition root instead.',
          },
        ],
      }],
    },
  },

  // The typed wasm/WASI bridge adapter is the single, deliberately-contained boundary where the
  // untyped `@ruby/wasm-wasi` + `@bjorn3/browser_wasi_shim` interop is reconciled to the package's
  // narrow internal types. Those `as unknown as ConstructorParameters<…>` reconciliations cannot be
  // expressed cast-free (the libraries expose structurally-wider opaque descriptors), so the global
  // no-assertions rule is relaxed HERE ONLY — every other source file in the leaf stays cast-free.
  {
    files: ['packages/asciidoc-pdf/src/vm/wasi-bridge.ts'],
    rules: {
      '@typescript-eslint/consistent-type-assertions': 'off',
    },
  },

  // Same rationale, second boundary: pdf.js declares the annotation layer's `linkService` as the
  // concrete `PDFLinkService` from its bundled web viewer — a class this app cannot construct (the
  // viewer bundle requires a `globalThis.pdfjsLib`, and its `EventBus` is not exported from the
  // package entry) and does not need, because `AnnotationLayer` reads the copy taken in its
  // constructor rather than the `render()` parameter. Reconciling the preview's minimal service to
  // that declared type cannot be expressed cast-free, so the rule is relaxed HERE ONLY; the module
  // keeps its own implementation structurally checked via `satisfies PreviewLinkService`, and the
  // preview component that consumes it stays cast-free.
  {
    files: ['apps/web/src/lib/pdf-preview-link-service.ts'],
    rules: {
      '@typescript-eslint/consistent-type-assertions': 'off',
    },
  },

  // Import-boundary: the domain / application / infrastructure rings must never pull in the
  // browser-only PDF leaf. PDF rendering is a delivery-layer concern instantiated only inside the
  // web app; letting an inner ring import it would drag browser-only runtime into environment-
  // agnostic code and invert the inward-only dependency rule.
  {
    files: [
      'packages/domain/**/*.ts',
      'packages/shared/**/*.ts',
      'packages/infrastructure/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['@asciidocollab/asciidoc-pdf', '@asciidocollab/asciidoc-pdf/**'],
            message:
              'The domain/application/infrastructure rings must not import the browser-only asciidoc-pdf leaf; PDF rendering is wired only in the web app.',
          },
          {
            group: ['**/asciidoc-pdf/src/**'],
            message:
              'The domain/application/infrastructure rings must not import the browser-only asciidoc-pdf leaf; PDF rendering is wired only in the web app.',
          },
        ],
      }],
    },
  },
);
