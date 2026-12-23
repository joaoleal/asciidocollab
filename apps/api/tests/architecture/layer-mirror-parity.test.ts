import * as core from '@asciidocollab/asciidoc-core';
import {
  REVIEW_BODY_MAX_LEN as DOMAIN_REVIEW_BODY_MAX_LEN,
  REVIEW_ITEM_KINDS as DOMAIN_REVIEW_ITEM_KINDS,
  REVIEW_ITEM_STATUSES as DOMAIN_REVIEW_ITEM_STATUSES,
  ANCHOR_STATES as DOMAIN_ANCHOR_STATES,
  DEFAULT_KEY_BINDINGS,
  gitRemoteUrlCarriesCredentials,
  DISPLAY_NAME_MAX_CHARACTERS as DOMAIN_DISPLAY_NAME_MAX_CHARACTERS,
  hasHiddenCharacters,
} from '@asciidocollab/domain';
import {
  REVIEW_BODY_MAX_LEN as SHARED_REVIEW_BODY_MAX_LEN,
  REVIEW_ITEM_KINDS as SHARED_REVIEW_ITEM_KINDS,
  REVIEW_ITEM_STATUSES as SHARED_REVIEW_ITEM_STATUSES,
  ANCHOR_STATES as SHARED_ANCHOR_STATES,
  DEFAULT_EDITOR_KEY_COMBOS,
  remoteUrlCarriesCredentials,
  DISPLAY_NAME_MAX_CHARACTERS as SHARED_DISPLAY_NAME_MAX_CHARACTERS,
  displayNameHasHiddenCharacters,
} from '@asciidocollab/shared';

/**
 * `@asciidocollab/shared` is a LEAF in `onion.config.json` — it may not import the domain, so the review
 * enums and the body-length limit exist as independent declarations on each side (see the comments in
 * `packages/shared/src/review/constants.ts` and `enums.ts`). Mirroring buys the layering at the cost of
 * a drift risk, and that risk needs a test somewhere that can see BOTH sides.
 *
 * That somewhere is here. `apps/api` is the layer permitted to import domain, shared and asciidoc-core
 * at once, and it is the process that enforces the limit at the HTTP boundary while the domain enforces
 * it in the use case — so a drift between the two would show up as a request the API accepts and the
 * domain then rejects. Neither package can host this check: importing the other is exactly what the
 * architecture guard forbids.
 */
describe('cross-layer mirror parity', () => {
  // The collab server relays only names the API would accept, so a drift would hide a member's caret.
  test('the display-name rules agree between shared and domain', () => {
    expect(SHARED_DISPLAY_NAME_MAX_CHARACTERS).toBe(DOMAIN_DISPLAY_NAME_MAX_CHARACTERS);
    for (const name of ['Ada', 'Ada 👩‍💻', 'می‌خواهم', '\u202EadA', 'A\u200Bda', '\uFEFFAda', 'Ada\u0007', 'Ada\u2028', 'Ada\u2066']) {
      expect(displayNameHasHiddenCharacters(name)).toBe(hasHiddenCharacters(name));
    }
  });

  test('the review body limit agrees between shared and domain', () => {
    expect(SHARED_REVIEW_BODY_MAX_LEN).toBe(DOMAIN_REVIEW_BODY_MAX_LEN);
  });

  test('the review enum value sets agree between shared and domain', () => {
    expect([...SHARED_REVIEW_ITEM_KINDS]).toEqual([...DOMAIN_REVIEW_ITEM_KINDS]);
    expect([...SHARED_REVIEW_ITEM_STATUSES]).toEqual([...DOMAIN_REVIEW_ITEM_STATUSES]);
    expect([...SHARED_ANCHOR_STATES]).toEqual([...DOMAIN_ANCHOR_STATES]);
  });

  test('the editor shortcut defaults agree between shared and domain', () => {
    // The browser binds these before the server answers, and the server merges the author's own combos
    // over the domain's copy. A drift would give the author a shortcut that worked until the fetch
    // landed and then silently changed under them — or one the settings page could never reset,
    // because "default" would mean two different keys on the two sides.
    const domainEditorCombos = Object.fromEntries(
      Object.entries(DEFAULT_KEY_BINDINGS)
        .filter(([, definition]) => definition.namespace === 'editor')
        .map(([action, definition]) => [action, definition.defaultCombo]),
    );
    expect({ ...DEFAULT_EDITOR_KEY_COMBOS }).toEqual(domainEditorCombos);
  });

  test.each([
    'https://octocat:ghp_secret@github.com/acme/handbook.git',
    'https://jsmith@bitbucket.org/workspace/repo.git',
    'HTTP://dev:secret@localhost/handbook.git',
    'https://github.com/acme/hand@book.git',
    'https://github.com/acme/handbook.git',
    'git@github.com:acme/handbook.git',
    'https://github.com?user@x',
  ])('the browser and the server agree whether %p carries a user name or password', (remoteUrl) => {
    // The browser holds the submit back on its copy; a drift would let it send what the server refuses,
    // or hold back what the server would take.
    expect(remoteUrlCarriesCredentials(remoteUrl)).toBe(gitRemoteUrlCarriesCredentials(remoteUrl));
  });

  test('asciidoc-core stays the zero-dependency leaf the layering assumes', () => {
    // Not a style preference: `shared` and `domain` both re-export this package's structural types, so
    // a dependency added here would be pulled into every layer above — including the browser bundle.
    const manifest = require('@asciidocollab/asciidoc-core/package.json') as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(manifest.dependencies ?? {}).toEqual({});
    expect(manifest.peerDependencies ?? {}).toEqual({});
    // And it really is the module the other layers re-export from, not an empty shim.
    expect(typeof core.substitutePathAttributes).toBe('function');
  });
});
