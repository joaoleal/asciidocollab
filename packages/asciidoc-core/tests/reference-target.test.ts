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

/** The path a reader takes a target back as: attribute-free, decoded once, from the current folder. */
function readBack(target: string): string {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // A target that does not decode is read as it is.
  }
  return decoded.startsWith('./') ? decoded.slice(2) : decoded;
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
    expect(referenceTargetFor('../images/logo@2x.png', 'block-image')).toEqual({ ok: true, target: '../images/logo@2x.png' });
    expect(referenceTargetFor('my-photo_1 (big).png', 'inline-image')).toEqual({ ok: true, target: 'my-photo_1 (big).png' });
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
    expect(referenceTargetFor('(draft).adoc', 'xref-macro')).toEqual({ ok: true, target: './(draft).adoc' });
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

  it('writes a cross reference whose name cannot start one from the current folder, which an escape cannot start either', () => {
    expect(referenceTargetFor('-intro.adoc', 'xref-macro')).toEqual({ ok: true, target: './-intro.adoc' });
    expect(referenceTargetFor('(draft).adoc', 'xref-angle')).toEqual({ ok: true, target: './(draft).adoc' });
    expect(referenceTargetFor("'quoted'.adoc", 'xref-macro')).toEqual({ ok: true, target: './%27quoted%27.adoc' });
    expect(referenceTargetFor('-intro.adoc', 'include')).toEqual({ ok: true, target: '-intro.adoc' });
    expect(referenceTargetFor('sub/-intro.adoc', 'xref-macro')).toEqual({ ok: true, target: 'sub/-intro.adoc' });
  });

  it.each([
    ["John's photo.png", 'John%27s photo.png'],
    ['logo@2x.png', 'logo%402x.png'],
    ['*bold*.png', '%2Abold%2A.png'],
    ['#marked#.png', '%23marked%23.png'],
    ['`code`.png', '%60code%60.png'],
    ['a++b.png', 'a%2B%2Bb.png'],
    ['a<=b.png', 'a%3C=b.png'],
    ['R&D.png', 'R%26D.png'],
    ['wait....png', 'wait%2E%2E%2E.png'],
    ['a--b.png', 'a%2D-b.png'],
    ['(C) 2026.png', '%28C) 2026.png'],
    ['draft _v2_.png', 'draft %5Fv2%5F.png'],
    ['a__b.png', 'a%5F%5Fb.png'],
    ["50% John's.png", '50%25 John%27s.png'],
  ])('escapes in an inline image what the substitutions before macros would change: %s', (path, target) => {
    expect(referenceTargetFor(path, 'inline-image')).toEqual({ ok: true, target });
    // A block image's target is copied into the HTML as it is, so only `<` of these needs an escape there.
    expect(referenceTargetFor(path, 'block-image')).toEqual({ ok: true, target: path === 'a<=b.png' ? 'a%3C=b.png' : path });
  });

  it.each([
    ['the "best" shot.png', 'the %22best%22 shot.png'],
    ['a<b>.png', 'a%3Cb%3E.png'],
    ['50% "x".png', '50%25 %22x%22.png'],
  ])('escapes in a block image what would end the HTML attribute or tag it is copied into: %s', (path, target) => {
    expect(referenceTargetFor(path, 'block-image')).toEqual({ ok: true, target });
    expect(referenceTargetFor(path, 'include')).toEqual({ ok: true, target: path });
  });

  const fromCurrentFolder: ReadonlyArray<[string, ReferenceForm, string]> = [
    ['fig:1.png', 'block-image', './fig:1.png'],
    ['fig:1.png', 'inline-image', './fig:1.png'],
    ['Note: x.png', 'block-image', './Note: x.png'],
    ['ch:one.adoc', 'include', './ch:one.adoc'],
    ['ch:one.adoc', 'xref-macro', './ch:one.adoc'],
    ['ch:one.adoc', 'xref-angle', './ch:one.adoc'],
    ['été:1.png', 'block-image', './été:1.png'],
    ['a:1.png', 'block-image', './a:1.png'],
    ['fig:"1".png', 'block-image', './fig:%221%22.png'],
  ];
  it.each(fromCurrentFolder)('writes %s in a %s from the current folder, so it is not read as a URL', (path, form, target) => {
    expect(referenceTargetFor(path, form)).toEqual({ ok: true, target });
  });

  const noScheme: ReadonlyArray<[string, ReferenceForm]> = [
    ['1fig:1.png', 'block-image'],
    ['images/fig:1.png', 'block-image'],
    ['../ch:one.adoc', 'include'],
    ['C-3PO.png', 'block-image'],
  ];
  it.each(noScheme)('leaves %s in a %s as it is, since no scheme starts it', (path, form) => {
    expect(referenceTargetFor(path, form)).toEqual({ ok: true, target: path });
  });

  it('escapes in a cross reference what the substitutions before macros would change', () => {
    expect(referenceTargetFor("John's notes.adoc", 'xref-macro')).toEqual({ ok: true, target: 'John%27s notes.adoc' });
    expect(referenceTargetFor('a--b.adoc', 'xref-angle')).toEqual({ ok: true, target: 'a%2D-b.adoc' });
    expect(referenceTargetFor("John's notes.adoc", 'include')).toEqual({ ok: true, target: "John's notes.adoc" });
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
    '-intro.adoc',
    "John's (C) wait... a--b @x _y_ *z*.adoc",
    'ch:one.adoc',
    'the "best" <shot>.adoc',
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
