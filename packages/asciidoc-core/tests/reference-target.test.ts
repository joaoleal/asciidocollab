import { extractReferences } from '../src/extraction';
import {
  referenceFormOf,
  referenceTargetFor,
  unreferenceableNameReason,
  type ReferenceForm,
} from '../src/reference-target';

/** Writes `target` into a one-line document of the given form. */
function documentWith(form: ReferenceForm, target: string): string {
  switch (form) {
    case 'include': {
      return `include::${target}[]\n`;
    }
    case 'block-image': {
      return `image::${target}[]\n`;
    }
    case 'inline-image': {
      return `See image:${target}[] here.\n`;
    }
    case 'xref-macro': {
      return `See xref:${target}#intro[the intro].\n`;
    }
    case 'xref-angle': {
      return `See <<${target}#intro,the intro>>.\n`;
    }
  }
}

/** The path a reader takes a target back as: attribute-free, decoded once. */
function readBack(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

/** Writes `path` in `form`, then extracts it again the way every reader does. */
function roundTrip(path: string, form: ReferenceForm): string | null {
  const written = referenceTargetFor(path, form);
  if (!written.ok) return null;
  const references = extractReferences('file', documentWith(form, written.target))
    .filter((reference) => reference.kind !== 'attributeRef');
  if (references.length !== 1) return null;
  const [reference] = references;
  const target = reference.kind === 'xref' ? reference.target.slice(0, reference.target.indexOf('#')) : reference.target;
  return readBack(target);
}

const FORMS: readonly ReferenceForm[] = ['include', 'block-image', 'inline-image', 'xref-macro', 'xref-angle'];

describe('referenceTargetFor', () => {
  it('writes an ordinary path as it is, so plain Asciidoctor reads it the same', () => {
    for (const form of FORMS) {
      expect(referenceTargetFor('chapters/Übersicht (1).adoc', form)).toEqual({ ok: true, target: 'chapters/Übersicht (1).adoc' });
    }
    expect(referenceTargetFor('../images/logo@2x.png', 'inline-image')).toEqual({ ok: true, target: '../images/logo@2x.png' });
    expect(referenceTargetFor('50%.png', 'block-image')).toEqual({ ok: true, target: '50%.png' });
  });

  it('escapes a bracket, which ends the target of every macro', () => {
    expect(referenceTargetFor('notes[1].adoc', 'include')).toEqual({ ok: true, target: 'notes%5B1].adoc' });
    expect(referenceTargetFor('shot[1].png', 'inline-image')).toEqual({ ok: true, target: 'shot%5B1].png' });
  });

  it('escapes every percent sign once anything else is escaped, because a reader decodes all or none', () => {
    expect(referenceTargetFor('50% [draft].png', 'block-image')).toEqual({ ok: true, target: '50%25 %5Bdraft].png' });
  });

  it('escapes what only a cross reference cannot hold', () => {
    expect(referenceTargetFor('a#b.adoc', 'include')).toEqual({ ok: true, target: 'a#b.adoc' });
    expect(referenceTargetFor('a#b.adoc', 'xref-macro')).toEqual({ ok: true, target: 'a%23b.adoc' });
    expect(referenceTargetFor('a, b.adoc', 'xref-angle')).toEqual({ ok: true, target: 'a%2C b.adoc' });
    expect(referenceTargetFor('(draft).adoc', 'xref-macro')).toEqual({ ok: true, target: '%28draft).adoc' });
    expect(referenceTargetFor('(draft).adoc', 'include')).toEqual({ ok: true, target: '(draft).adoc' });
  });

  it('escapes an attribute reference in a name, and leaves a lone brace alone', () => {
    expect(referenceTargetFor('{version}.adoc', 'include')).toEqual({ ok: true, target: '%7Bversion}.adoc' });
    expect(referenceTargetFor('a{b.adoc', 'include')).toEqual({ ok: true, target: 'a{b.adoc' });
  });

  it('keeps inner whitespace and refuses it at either end, which every reader trims even when escaped', () => {
    expect(referenceTargetFor('notes .adoc', 'include')).toEqual({ ok: true, target: 'notes .adoc' });
    expect(referenceTargetFor('dir/notes ', 'include').ok).toBe(false);
    expect(referenceTargetFor(' notes.adoc', 'xref-macro').ok).toBe(false);
    expect(unreferenceableNameReason('notes ')).not.toBeNull();
  });

  it('escapes a colon that would turn an inline image into a block one', () => {
    expect(referenceTargetFor(':shot.png', 'inline-image')).toEqual({ ok: true, target: '%3Ashot.png' });
  });

  it('refuses a name holding an escape, with a reason a user can act on', () => {
    const result = referenceTargetFor('a%20b.png', 'block-image');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/%20/);
    expect(unreferenceableNameReason('a%20b.png')).not.toBeNull();
    expect(unreferenceableNameReason('50%.png')).toBeNull();
    expect(unreferenceableNameReason('a%zz.png')).toBeNull();
  });

  it.each([
    'notes[1].adoc',
    'a#b, c<d>.adoc',
    '50% [draft].adoc',
    '{version}/x.adoc',
    '(draft).adoc',
    ':x.adoc',
    'x .adoc',
    '../dir/a b[c] #1.adoc',
  ])('writes %s so that every form reads back the same path', (path) => {
    for (const form of FORMS) {
      expect(roundTrip(path, form)).toBe(path);
    }
  });
});

describe('referenceFormOf', () => {
  it('tells block from inline images and macro from angle cross references', () => {
    expect(referenceFormOf('include', 'include::a.adoc[]')).toBe('include');
    expect(referenceFormOf('image', 'image::a.png[]')).toBe('block-image');
    expect(referenceFormOf('image', 'image:a.png[]')).toBe('inline-image');
    expect(referenceFormOf('xref', '<<a.adoc#b>>')).toBe('xref-angle');
    expect(referenceFormOf('xref', 'xref:a.adoc#b[]')).toBe('xref-macro');
  });
});
