import { PreviewHtml5Converter } from '@/workers/preview-html5-converter';
import { projectPathOfImageSource } from '@/lib/asciidoc/image-source';

/** The stand-in engine's node factories, exposed by the mock below. */
interface FakeEngine {
  makeBlock: (attributes: Record<string, string>, documentAttributes: Record<string, string>) => FakeNode;
  makeInline: (target: string, type: string, documentAttributes: Record<string, string>) => FakeNode;
}

/** What a test reads back from a stand-in node after a conversion. */
interface FakeNode {
  attributes: Record<string, string>;
  target?: string;
}

// The engine's own HTML converter writes an image address as Asciidoctor's `webPath` does: the
// `imagesdir` in effect (the node's own, else the document's) joined in front, spaces as `%20`, and
// nothing else escaped. The nodes answer `getAttribute` with the same node-then-document fallback.
jest.mock('asciidoctor', () => {
  class Node {
    constructor(
      public attributes: Record<string, string>,
      private readonly documentAttributes: Record<string, string>,
    ) {}

    getAttribute(name: string, fallback: unknown = null, inherit: unknown = null): unknown {
      const own = this.attributes[name];
      if (own !== undefined) return own;
      const inherited = inherit ? this.documentAttributes[name] : undefined;
      return inherited ?? fallback;
    }

    hasAttribute(name: string): boolean {
      return name in this.attributes;
    }

    setAttribute(name: string, value: string): boolean {
      this.attributes[name] = value;
      return true;
    }

    removeAttribute(name: string): unknown {
      const value = this.attributes[name];
      delete this.attributes[name];
      return value;
    }
  }
  class Block extends Node {}
  class Inline extends Node {
    constructor(
      public target: string,
      public type: string,
      documentAttributes: Record<string, string>,
    ) {
      super({}, documentAttributes);
    }
  }
  const address = (node: Node, target: unknown): string => {
    const directory = node.getAttribute('imagesdir', null, true);
    const joined = typeof directory === 'string' && directory !== '' ? `${directory}/${String(target)}` : String(target);
    return joined.replaceAll(' ', '%20');
  };
  class Html5Converter {
    async convert_image(node: Block): Promise<string> {
      return `<img src="${address(node, node.getAttribute('target'))}">`;
    }

    async convert_inline_image(node: Inline): Promise<string> {
      return `<img src="${address(node, node.target)}">`;
    }
  }
  return {
    __esModule: true,
    Block,
    Inline,
    Html5Converter,
    makeBlock: (attributes: Record<string, string>, documentAttributes: Record<string, string>) =>
      new Block(attributes, documentAttributes),
    makeInline: (target: string, type: string, documentAttributes: Record<string, string>) =>
      new Inline(target, type, documentAttributes),
  };
});

const engine = jest.requireMock<FakeEngine>('asciidoctor');

/** The address in an `<img>` the converter wrote. */
function sourceOf(html: string): string {
  return /src="([^"]*)"/.exec(html)?.[1] ?? '';
}

describe('PreviewHtml5Converter', () => {
  const converter = new PreviewHtml5Converter('html5');

  it.each([
    // Real Asciidoctor.js 4.0.8 writes these same addresses through this converter.
    ['50% off%20.png', 'pics/50%25%20off%2520.png', null],
    ['50% off .png', 'pics/50%25%20off%20.png', 'pics/50% off .png'],
    ['x%zz%20y.png', 'pics/x%25zz%2520y.png', null],
    ['a b.png', 'pics/a%20b.png', 'pics/a b.png'],
    ['a%20b.png', 'pics/a%20b.png', 'pics/a b.png'],
    // A quote or an angle bracket would end the `src` attribute or the tag the engine copies the target into.
    ['the "best" shot.png', 'pics/the%20%22best%22%20shot.png', 'pics/the "best" shot.png'],
    ['a<b>.png', 'pics/a%3Cb%3E.png', 'pics/a<b>.png'],
    ['50% "x".png', 'pics/50%25%20%22x%22.png', 'pics/50% "x".png'],
  ])('writes block image %s as %s, which reads back as %s', async (target, source, path) => {
    const node = engine.makeBlock({ target }, { imagesdir: 'pics' });
    const html = await converter.convert_image(node);
    expect(sourceOf(html)).toBe(source);
    expect(projectPathOfImageSource(sourceOf(html))).toBe(path);
    expect(node.attributes).toEqual({ target });
  });

  it("puts back the block's own imagesdir after converting", async () => {
    const node = engine.makeBlock({ target: '50% off%20.png', imagesdir: 'own' }, { imagesdir: 'pics' });
    expect(sourceOf(await converter.convert_image(node))).toBe('own/50%25%20off%2520.png');
    expect(node.attributes).toEqual({ target: '50% off%20.png', imagesdir: 'own' });
  });

  it('writes an inline image the same way and puts its target back', async () => {
    const node = engine.makeInline('50% off%20.png', 'image', { imagesdir: '50% pics' });
    const html = await converter.convert_inline_image(node);
    expect(sourceOf(html)).toBe('50%25%20pics/50%25%20off%2520.png');
    expect(projectPathOfImageSource(sourceOf(html))).toBeNull();
    expect(node.target).toBe('50% off%20.png');
    expect(node.attributes).toEqual({});
  });

  it('leaves an icon to the engine', async () => {
    const node = engine.makeInline('50% off%20', 'icon', {});
    expect(sourceOf(await converter.convert_inline_image(node))).toBe('50%%20off%20');
  });
});
