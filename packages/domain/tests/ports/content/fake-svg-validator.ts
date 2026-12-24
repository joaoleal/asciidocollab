import type { SvgValidator, SvgVerdict } from '../../../src/ports/content/svg-validator';

/** Refuses an SVG holding `<script`, naming it, and takes every other file as safe; records what it checked. */
export class FakeSvgValidator implements SvgValidator {
  /** Every file checked, as UTF-8 text. */
  readonly checked: string[] = [];

  /** @inheritdoc */
  validate(bytes: Uint8Array): SvgVerdict {
    const text = Buffer.from(bytes).toString('utf8');
    this.checked.push(text);
    return text.includes('<script') ? { safe: false, reasons: ['a script element'] } : { safe: true };
  }
}
