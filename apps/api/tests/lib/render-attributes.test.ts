import { renderAttributesOf } from '../../src/lib/render-attributes';

describe('renderAttributesOf', () => {
  it('lists every option and custom attribute as the renderer receives it, without the soft-default marker', () => {
    expect(renderAttributesOf({ doctype: 'book', sectnums: true, imagesdir: 'images', customAttributes: { Print: 'yes' } })).toEqual(
      new Map([['doctype', 'book'], ['sectnums', ''], ['imagesdir', 'images'], ['print', 'yes']]),
    );
  });

  it('sets only the images folder of a configuration the current schema rejects', () => {
    expect(renderAttributesOf({ doctype: 42, imagesdir: ' images ' })).toEqual(new Map([['imagesdir', 'images']]));
    expect(renderAttributesOf({ doctype: 42 }).size).toBe(0);
  });
});
