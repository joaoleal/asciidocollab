import { renderAttributesOf } from '../../src/lib/render-attributes';

describe('renderAttributesOf', () => {
  it('lists every option and custom attribute as the renderer receives it, without the soft-default marker', () => {
    expect(renderAttributesOf({ doctype: 'book', sectnums: true, imagesdir: 'images', customAttributes: { Print: 'yes' } })).toEqual(
      new Map([['doctype', 'book'], ['sectnums', ''], ['imagesdir', 'images'], ['print', 'yes']]),
    );
  });

  it('sets nothing for a configuration the current schema rejects', () => {
    expect(renderAttributesOf({ doctype: 42 }).size).toBe(0);
  });
});
