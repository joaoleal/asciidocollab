import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SVG_MAX_DEPTH_DEFAULT, SVG_MAX_ELEMENTS_DEFAULT, StrictSvgValidator } from '../../src/services/svg-validator';

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'uploads', 'svg');

/** Reads one SVG fixture. */
function fixture(name: string): Buffer {
  return readFileSync(path.join(FIXTURES, name));
}

const validator = new StrictSvgValidator({ maxBytes: 1024 * 1024, maxDepth: SVG_MAX_DEPTH_DEFAULT, maxElements: SVG_MAX_ELEMENTS_DEFAULT });

/** The reasons a fixture is refused for, failing the test when it is taken as safe. */
function reasonsFor(name: string, checker = validator): string {
  const verdict = checker.validate(fixture(name));
  if (verdict.safe) throw new Error(`${name} was taken as safe`);
  return verdict.reasons.join(' | ');
}

describe('StrictSvgValidator', () => {
  it('keeps the defaults of 64 levels and 50,000 elements', () => {
    expect(SVG_MAX_DEPTH_DEFAULT).toBe(64);
    expect(SVG_MAX_ELEMENTS_DEFAULT).toBe(50_000);
  });

  it('takes a drawing with gradients, filters, styles, same-file links and an opacity animation as safe', () => {
    expect(validator.validate(fixture('safe-drawing.svg'))).toEqual({ safe: true });
  });

  it('takes the attributes icon tools write for screen readers as safe', () => {
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" role="img" focusable="false" aria-label="Save" viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>';
    expect(validator.validate(Buffer.from(icon))).toEqual({ safe: true });
  });

  it('takes a drawing exactly as deep as allowed as safe', () => {
    expect(validator.validate(fixture('depth-at-limit.svg'))).toEqual({ safe: true });
  });

  it('never changes the bytes it checks', () => {
    const bytes = fixture('script.svg');
    const copy = Buffer.from(bytes);
    validator.validate(bytes);
    expect(bytes.equals(copy)).toBe(true);
  });

  it.each([
    ['script.svg', /script element/],
    ['foreign-object.svg', /foreignObject element/],
    ['event-handler.svg', /event handler attribute \(onload\)/],
    ['external-url.svg', /url\(\) that leaves the file/],
    ['external-css-url.svg', /url\(\) that leaves the file/],
    ['css-import.svg', /@import/],
    ['nested-style.svg', /element inside a style element/],
    ['external-use.svg', /link that leaves the file/],
    ['encoded-javascript-link.svg', /link that leaves the file \(javascript:alert\(1\)\)/],
    ['link-changing-animation.svg', /animation that changes a link/],
    ['entities.svg', /document type declaration/],
    ['external-entity.svg', /document type declaration/],
    ['undefined-entity.svg', /not well-formed XML/],
    ['not-well-formed.svg', /not well-formed XML/],
    ['html-root.svg', /root element is not svg/],
    ['stylesheet-instruction.svg', /processing instruction/],
    ['escaped-css.svg', /escaped character in CSS/],
    ['iframe-element.svg', /element outside the drawing subset \(iframe\)/],
    ['depth-bomb.svg', /deeper than 64 levels/],
  ])('refuses %s, saying why', (name, reason) => {
    expect(reasonsFor(name)).toMatch(reason);
  });

  it.each([
    ['css-image-set-string.svg', /CSS image that loads from outside the file \(https:\/\/evil\.example\/a\.png\)/],
    ['css-webkit-image-set-attribute.svg', /CSS image that loads from outside the file \(pixel\.png\)/],
    ['css-image-string.svg', /CSS image that loads from outside the file \(https:\/\/evil\.example\/a\.png\)/],
    ['css-cross-fade-string.svg', /CSS image that loads from outside the file \(https:\/\/evil\.example\/a\.png\)/],
    ['css-src-string.svg', /CSS image that loads from outside the file \(https:\/\/evil\.example\/a\.png\)/],
    ['css-image-set-uppercase.svg', /CSS image that loads from outside the file \(\/\/evil\.example\/a\.png\)/],
    ['css-image-set-unclosed.svg', /CSS image function that is not closed/],
    ['css-image-set-variable.svg', /CSS image built from var\(\)/],
    ['css-image-set-custom-function.svg', /CSS image built from --beacon\(\)/],
  ])('refuses a CSS image function that names a file by a plain string or a value from elsewhere: %s', (name, reason) => {
    expect(reasonsFor(name)).toMatch(reason);
  });

  it('takes CSS image functions that name same-file ids, and image-like text outside them, as safe', () => {
    expect(validator.validate(fixture('css-same-file-images.svg'))).toEqual({ safe: true });
  });

  it('takes same-file links and animations under any prefix bound to the XLink namespace as safe', () => {
    expect(validator.validate(fixture('custom-prefix-same-file.svg'))).toEqual({ safe: true });
  });

  it.each([
    ['custom-prefix-link-set.svg', /animation that changes a link/],
    ['custom-prefix-link-animate.svg', /animation that changes a link/],
    ['base-changing-animation.svg', /animation that changes a link/],
    ['unbound-prefix-animation.svg', /animation of an attribute whose prefix is not declared \(u:href\)/],
    ['custom-prefix-external-use.svg', /link that leaves the file \(https:\/\/evil\.example\/sprite\.svg#icon\)/],
    ['custom-prefix-external-image.svg', /link that leaves the file \(https:\/\/evil\.example\/pixel\.png\)/],
  ])('reads the XLink namespace under any prefix: refuses %s', (name, reason) => {
    expect(reasonsFor(name)).toMatch(reason);
  });

  it('names both the script and the javascript link of one file', () => {
    const reasons = reasonsFor('script-and-javascript-link.svg');
    expect(reasons).toMatch(/script element/);
    expect(reasons).toMatch(/link that leaves the file \(javascript:alert\(2\)\)/);
  });

  it('refuses a file with more elements than allowed, without walking the rest', () => {
    const small = new StrictSvgValidator({ maxBytes: 1024 * 1024, maxDepth: 64, maxElements: 1000 });
    expect(reasonsFor('element-bomb.svg', small)).toMatch(/more than 1000 elements/);
  });

  it('refuses a file larger than the upload limit before parsing it', () => {
    const tiny = new StrictSvgValidator({ maxBytes: 10, maxDepth: 64, maxElements: 1000 });
    expect(reasonsFor('safe-drawing.svg', tiny)).toMatch(/larger than 10 bytes/);
  });

  it('refuses bytes that are not UTF-8 text', () => {
    const verdict = validator.validate(Buffer.from([0x3C, 0x73, 0x76, 0x67, 0xFF, 0xFE]));
    expect(verdict).toEqual({ safe: false, reasons: [expect.stringMatching(/not UTF-8 text/)] });
  });
});
