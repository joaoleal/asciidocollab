import { SaxesParser } from 'saxes';
import type { SaxesAttributeNS, SaxesTagNS } from 'saxes';
import type { SvgValidator, SvgVerdict } from '@asciidocollab/domain';

/** Deepest element nesting an SVG may have unless configured otherwise. */
export const SVG_MAX_DEPTH_DEFAULT = 64;

/** Most elements an SVG may have unless configured otherwise. */
export const SVG_MAX_ELEMENTS_DEFAULT = 50_000;

/** How many reasons one refusal names at most; the first few are enough to fix the file. */
const MAX_REASONS = 10;

/** How much of an offending value a reason quotes. */
const QUOTE_MAX = 60;

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

/**
 * Namespaces of editor metadata (Inkscape, Sodipodi, RDF licences) that drawing programs write and browsers
 * ignore. Their elements and attributes are kept, though event handlers on them are still refused.
 */
const METADATA_NAMESPACES: ReadonlySet<string> = new Set([
  'http://www.inkscape.org/namespaces/inkscape',
  'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd',
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  'http://creativecommons.org/ns#',
  'http://purl.org/dc/elements/1.1/',
]);

/** Drawing, structure, paint-server, filter and animation elements of SVG that cannot run or load anything. */
const ALLOWED_ELEMENTS: ReadonlySet<string> = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata', 'style', 'switch',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath',
  'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting',
  'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
  'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting',
  'feSpotLight', 'feTile', 'feTurbulence',
  'animate', 'animateTransform', 'animateMotion', 'mpath', 'set',
]);

/** SVG elements refused by name, with the reason each is given. */
const REFUSED_ELEMENTS: ReadonlyMap<string, string> = new Map([
  ['script', 'a script element'],
  ['foreignObject', 'a foreignObject element, which embeds HTML'],
  ['a', 'a link element (a)'],
]);

/**
 * Animation elements, whose `attributeName` must not name a link, the base links resolve against, or an event
 * handler.
 */
const ANIMATION_ELEMENTS: ReadonlySet<string> = new Set(['animate', 'animateTransform', 'animateMotion', 'set']);

/** Geometry, presentation, paint, text, filter and animation attributes, without a namespace. */
const ALLOWED_ATTRIBUTES: ReadonlySet<string> = new Set([
  // core and structure
  'id', 'class', 'style', 'lang', 'role', 'tabindex', 'focusable', 'version', 'baseProfile', 'viewBox', 'preserveAspectRatio',
  'x', 'y', 'width', 'height', 'transform', 'transform-origin', 'requiredFeatures', 'requiredExtensions', 'systemLanguage',
  // shapes
  'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'd', 'pathLength',
  // presentation
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'color', 'display', 'visibility', 'overflow',
  'clip', 'clip-path', 'clip-rule', 'mask', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'paint-order',
  'vector-effect', 'shape-rendering', 'text-rendering', 'image-rendering', 'color-interpolation',
  'color-interpolation-filters', 'color-rendering', 'mix-blend-mode', 'isolation', 'stop-color', 'stop-opacity',
  'flood-color', 'flood-opacity', 'lighting-color', 'enable-background',
  // text
  'font', 'font-family', 'font-size', 'font-size-adjust', 'font-stretch', 'font-style', 'font-variant', 'font-weight',
  'text-anchor', 'dominant-baseline', 'alignment-baseline', 'baseline-shift', 'letter-spacing', 'word-spacing',
  'text-decoration', 'writing-mode', 'direction', 'unicode-bidi', 'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust',
  'startOffset', 'method', 'spacing', 'side',
  // paint servers, clipping, markers
  'offset', 'gradientUnits', 'gradientTransform', 'spreadMethod', 'fx', 'fy', 'fr', 'patternUnits',
  'patternContentUnits', 'patternTransform', 'clipPathUnits', 'maskUnits', 'maskContentUnits', 'markerWidth',
  'markerHeight', 'markerUnits', 'refX', 'refY', 'orient',
  // filters
  'filterUnits', 'primitiveUnits', 'in', 'in2', 'result', 'stdDeviation', 'mode', 'type', 'values', 'operator', 'k1',
  'k2', 'k3', 'k4', 'order', 'kernelMatrix', 'divisor', 'bias', 'targetX', 'targetY', 'edgeMode', 'preserveAlpha',
  'surfaceScale', 'diffuseConstant', 'specularConstant', 'specularExponent', 'kernelUnitLength', 'scale',
  'xChannelSelector', 'yChannelSelector', 'radius', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles', 'azimuth',
  'elevation', 'z', 'pointsAtX', 'pointsAtY', 'pointsAtZ', 'limitingConeAngle', 'tableValues', 'slope', 'intercept',
  'amplitude', 'exponent',
  // animation
  'attributeName', 'attributeType', 'begin', 'dur', 'end', 'min', 'max', 'restart', 'repeatCount', 'repeatDur',
  'calcMode', 'keyTimes', 'keySplines', 'keyPoints', 'from', 'to', 'by', 'additive', 'accumulate', 'path',
]);

/** A link inside the same file: `#` and an XML name. */
const SAME_FILE_LINK = /^#[A-Za-z_][\w.:-]*$/;

/** CSS white space. */
const CSS_SPACE = new Set([' ', '\t', '\n', '\r', '\f']);

/**
 * Reads the target of every CSS `url(…)` in a text, quoted or not, scanning by hand so no pattern can be
 * driven into catastrophic backtracking by a crafted file.
 *
 * @param css - A style sheet or an attribute value.
 * @returns The targets in order, or null when a `url(` is not closed the way CSS reads it.
 */
function cssUrlTargets(css: string): string[] | null {
  const lower = css.toLowerCase();
  const targets: string[] = [];
  let from = lower.indexOf('url(');
  while (from !== -1) {
    let at = from + 4;
    while (CSS_SPACE.has(css[at] ?? '')) at += 1;
    const mark = css[at] === '"' || css[at] === "'" ? css[at] : null;
    let end: number;
    if (mark === null) {
      end = at;
      while (end < css.length && css[end] !== ')' && !CSS_SPACE.has(css[end])) end += 1;
      targets.push(css.slice(at, end));
    } else {
      end = css.indexOf(mark, at + 1);
      if (end === -1) return null;
      targets.push(css.slice(at + 1, end));
      end += 1;
    }
    while (CSS_SPACE.has(css[end] ?? '')) end += 1;
    if (css[end] !== ')') return null;
    from = lower.indexOf('url(', end + 1);
  }
  return targets;
}

/** CSS functions that load an image named by a plain string as readily as by `url()`. */
const CSS_IMAGE_FUNCTIONS: ReadonlySet<string> = new Set([
  'image', 'image-set', '-webkit-image-set', 'cross-fade', '-webkit-cross-fade', 'src',
]);

/** CSS functions that put a value written elsewhere (a custom property, an attribute) in their place. */
const CSS_SUBSTITUTION_FUNCTIONS: ReadonlySet<string> = new Set(['var', 'attr', 'env', 'if', 'inherit']);

/** What CSS image functions are given: their plain strings and the substitution functions inside them. */
interface CssImageArguments {
  strings: string[];
  substitutions: string[];
}

/** A character that continues a CSS identifier. */
const CSS_NAME_CHAR = /[\w-]/;

/** CSS line breaks, which end a string that is not closed. */
const CSS_LINE_BREAK = new Set(['\n', '\r', '\f']);

/**
 * Reads what every CSS image function (`image-set("…")` and the like) is given, tokenizing by hand as CSS
 * does: comments are skipped, and a function name inside a string or a comment is not a function. A string
 * inside such a function names a file to load, and a substitution function can bring one in from a custom
 * property, so the caller refuses both unless the string is a same-file `#id`.
 *
 * @param css - A style sheet or an attribute value.
 * @returns The strings and substitution functions found, or null when an image function or a string inside
 *   one is not closed.
 */
function cssImageArguments(css: string): CssImageArguments | null {
  const found: CssImageArguments = { strings: [], substitutions: [] };
  let depth = 0;
  let at = 0;
  while (at < css.length) {
    const char = css[at];
    if (css.startsWith('/*', at)) {
      const end = css.indexOf('*/', at + 2);
      if (end === -1) break;
      at = end + 2;
    } else if (char === '"' || char === "'") {
      let end = at + 1;
      while (end < css.length && css[end] !== char && !CSS_LINE_BREAK.has(css[end])) end += 1;
      const closed = css[end] === char;
      if (depth > 0) {
        if (!closed) return null;
        found.strings.push(css.slice(at + 1, end));
      }
      at = end + 1;
    } else if (CSS_NAME_CHAR.test(char) && !CSS_NAME_CHAR.test(css[at - 1] ?? '')) {
      let end = at;
      while (end < css.length && CSS_NAME_CHAR.test(css[end])) end += 1;
      const name = css.slice(at, end).toLowerCase();
      at = end;
      if (css[end] !== '(') continue;
      at = end + 1;
      let inner = at;
      while (CSS_SPACE.has(css[inner] ?? '')) inner += 1;
      if (name === 'url' && css[inner] !== '"' && css[inner] !== "'") {
        // An unquoted url() is one token up to its `)`, quotes included; its target is checked on its own.
        const close = css.indexOf(')', inner);
        at = close === -1 ? css.length : close + 1;
        continue;
      }
      if (depth > 0 && (CSS_SUBSTITUTION_FUNCTIONS.has(name) || name.startsWith('--'))) found.substitutions.push(name);
      if (depth > 0 || CSS_IMAGE_FUNCTIONS.has(name)) depth += 1;
    } else {
      if (char === '(' && depth > 0) depth += 1;
      if (char === ')' && depth > 0) depth -= 1;
      at += 1;
    }
  }
  return depth > 0 ? null : found;
}

/**
 * Checks the attribute an animation element changes, reading its prefix as the browser does: against the
 * namespaces in scope, so any prefix bound to XLink counts, not only `xlink:`.
 *
 * @param attributeName - The `attributeName` value as written.
 * @param resolve - Reads a prefix against the animation element's in-scope namespaces.
 * @param findings - Where a refusal is recorded.
 */
function checkAnimatedAttribute(
  attributeName: string,
  resolve: (prefix: string) => string | undefined,
  findings: Findings,
): void {
  const written = attributeName.trim();
  const colon = written.indexOf(':');
  const prefix = colon === -1 ? '' : written.slice(0, colon);
  const local = written.slice(colon + 1);
  const uri = prefix === '' ? '' : resolve(prefix);
  if (uri === undefined) {
    findings.add(`an animation of an attribute whose prefix is not declared (${quote(written)})`);
    return;
  }
  const link = /^href$/i.test(local) && (uri === '' || uri === XLINK_NS);
  const base = uri === XML_NS && /^base$/i.test(local);
  if (link || base || /^on/i.test(local)) findings.add('an animation that changes a link or an event handler');
}

/** Limits of one validator: the upload limit and the size of the tree. */
export interface SvgLimits {
  /** Largest file, in bytes: the instance's upload limit. */
  readonly maxBytes: number;
  /** Deepest element nesting, the root counting as one. */
  readonly maxDepth: number;
  /** Most elements in the file. */
  readonly maxElements: number;
}

/** Thrown inside the parse to stop at a limit or an error; never escapes `validate`. */
class StopWalking extends Error {}

/**
 * Cuts a value for quoting in a reason.
 *
 * @param value - An attribute value or link.
 * @returns At most {@link QUOTE_MAX} characters, with an ellipsis when cut.
 */
function quote(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > QUOTE_MAX ? `${trimmed.slice(0, QUOTE_MAX)}…` : trimmed;
}

/** Collects the reasons of one file, each once. */
class Findings {
  readonly reasons: string[] = [];

  /** Adds a reason unless it is known or enough are known. */
  add(reason: string): void {
    if (this.reasons.length < MAX_REASONS && !this.reasons.includes(reason)) this.reasons.push(reason);
  }

  /** Checks CSS, from a `style` element or any attribute, for anything that loads from outside or escapes the check. */
  checkCss(css: string): void {
    if (css.includes('\\')) this.add('an escaped character in CSS');
    if (/@import/i.test(css)) this.add('a CSS @import');
    if (/expression\s*\(|javascript:/i.test(css)) this.add('script in CSS');
    const targets = cssUrlTargets(css);
    if (targets === null) {
      this.add('a url() that leaves the file');
      return;
    }
    for (const target of targets) {
      if (!SAME_FILE_LINK.test(target.trim())) this.add(`a url() that leaves the file (${quote(target)})`);
    }
    const images = cssImageArguments(css);
    if (images === null) {
      this.add('a CSS image function that is not closed');
      return;
    }
    for (const target of images.strings) {
      if (!SAME_FILE_LINK.test(target.trim())) this.add(`a CSS image that loads from outside the file (${quote(target)})`);
    }
    for (const name of images.substitutions) this.add(`a CSS image built from ${name}()`);
  }
}

/**
 * Checks uploaded SVG against a safe subset without changing a byte: it parses the file as strict XML with
 * no document type declaration (so no entities beyond XML's own), within the upload limit, a depth and an
 * element count, and walks the elements and attributes against an allowlist of drawing elements and
 * presentation attributes. Anything that can run script, embed HTML, react to events, change a link by
 * animation, or load from outside the file (a link, a `url()` or a string in a CSS image function other than
 * a same-file `#id`) is refused with the reason.
 */
export class StrictSvgValidator implements SvgValidator {
  /**
   * @param limits - The upload limit, the deepest nesting and the most elements.
   */
  constructor(private readonly limits: SvgLimits) {}

  /**
   * Checks an SVG file.
   *
   * @param bytes - The whole file; never changed.
   * @returns Safe, or refused with up to ten reasons.
   */
  validate(bytes: Uint8Array): SvgVerdict {
    const { maxBytes } = this.limits;
    if (bytes.length > maxBytes) return { safe: false, reasons: [`it is larger than ${maxBytes} bytes`] };
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { safe: false, reasons: ['it is not UTF-8 text'] };
    }
    const findings = new Findings();
    this.walk(text.replace(/^\uFEFF/, ''), findings);
    return findings.reasons.length === 0 ? { safe: true } : { safe: false, reasons: findings.reasons };
  }

  /** Parses the text and records every finding; stops at a limit or a parse error. */
  private walk(text: string, findings: Findings): void {
    const { maxDepth, maxElements } = this.limits;
    const parser = new SaxesParser({ xmlns: true, position: false });
    let depth = 0;
    let elements = 0;
    let styleText: string | null = null;
    parser.on('error', (error: Error) => {
      findings.add(`it is not well-formed XML: ${quote(error.message)}`);
      throw new StopWalking();
    });
    parser.on('doctype', () => findings.add('a document type declaration'));
    parser.on('processinginstruction', ({ target }) => findings.add(`a processing instruction (${quote(target)})`));
    parser.on('opentag', (tag: SaxesTagNS) => {
      elements += 1;
      if (elements > maxElements) {
        findings.add(`more than ${maxElements} elements`);
        throw new StopWalking();
      }
      if (depth + 1 > maxDepth) {
        findings.add(`elements nested deeper than ${maxDepth} levels`);
        throw new StopWalking();
      }
      if (depth === 0 && (tag.uri !== SVG_NS || tag.local !== 'svg')) findings.add('the root element is not svg');
      this.checkElement(tag, (prefix) => parser.resolve(prefix), findings);
      // Its text would be read apart from the style around it, which a viewer reads as one.
      if (styleText !== null) {
        findings.add('an element inside a style element');
        throw new StopWalking();
      }
      if (tag.uri === SVG_NS && tag.local === 'style') styleText = '';
      depth += 1;
    });
    const collectStyle = (chunk: string): void => {
      if (styleText !== null) styleText += chunk;
    };
    parser.on('text', collectStyle);
    parser.on('cdata', collectStyle);
    parser.on('closetag', (tag: SaxesTagNS) => {
      depth -= 1;
      if (tag.uri === SVG_NS && tag.local === 'style' && styleText !== null) {
        findings.checkCss(styleText);
        styleText = null;
      }
    });
    try {
      parser.write(text).close();
    } catch (error) {
      if (!(error instanceof StopWalking)) throw error;
    }
  }

  /** Checks one element and its attributes; `resolve` reads a prefix against the element's in-scope namespaces. */
  private checkElement(tag: SaxesTagNS, resolve: (prefix: string) => string | undefined, findings: Findings): void {
    const metadata = METADATA_NAMESPACES.has(tag.uri);
    if (tag.uri === SVG_NS) {
      const refused = REFUSED_ELEMENTS.get(tag.local);
      if (refused !== undefined) findings.add(refused);
      else if (!ALLOWED_ELEMENTS.has(tag.local)) findings.add(`an element outside the drawing subset (${quote(tag.local)})`);
    } else if (!metadata) {
      findings.add(`an element outside the drawing subset (${quote(tag.name)})`);
    }
    for (const attribute of Object.values(tag.attributes)) this.checkAttribute(attribute, metadata, findings);
    const animated: SaxesAttributeNS | undefined =
      tag.uri === SVG_NS && ANIMATION_ELEMENTS.has(tag.local) ? tag.attributes.attributeName : undefined;
    if (animated !== undefined && animated.uri === '') checkAnimatedAttribute(animated.value, resolve, findings);
  }

  /** Checks one attribute of an element. */
  private checkAttribute(attribute: SaxesAttributeNS, metadata: boolean, findings: Findings): void {
    const { uri, local, name, value } = attribute;
    if (/^on/i.test(local)) {
      findings.add(`an event handler attribute (${quote(name)})`);
      return;
    }
    if (uri === XMLNS_NS || name === 'xmlns') return;
    if (uri === XML_NS && (local === 'space' || local === 'lang')) return;
    if (local === 'href' && (uri === '' || uri === XLINK_NS)) {
      if (!SAME_FILE_LINK.test(value.trim())) findings.add(`a link that leaves the file (${quote(value)})`);
      return;
    }
    if (metadata || METADATA_NAMESPACES.has(uri)) return;
    const known = uri === '' && (ALLOWED_ATTRIBUTES.has(local) || /^(?:aria|data)-[\w-]+$/.test(local));
    if (!known) {
      findings.add(`an attribute outside the drawing subset (${quote(name)})`);
      return;
    }
    findings.checkCss(value);
  }
}
