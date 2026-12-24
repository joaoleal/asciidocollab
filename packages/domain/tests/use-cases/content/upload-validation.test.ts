import { SETTING_MAX_UPLOAD_SIZE_BYTES } from '../../../src/constants';
import { UnsupportedMediaTypeError } from '../../../src/errors/content/unsupported-media-type';
import { UploadTooLargeError } from '../../../src/errors/content/upload-too-large';
import { UploadValidation } from '../../../src/use-cases/content/upload-validation';
import { InMemorySystemSettingRepository } from '../../ports/admin/in-memory-system-setting.repository';
import { FakeMediaTypeSniffer } from '../../ports/content/fake-media-type-sniffer';
import { FakeSvgValidator } from '../../ports/content/fake-svg-validator';

describe('UploadValidation', () => {
  let settings: InMemorySystemSettingRepository;
  let sniffer: FakeMediaTypeSniffer;
  let svgValidator: FakeSvgValidator;
  let validation: UploadValidation;

  beforeEach(() => {
    settings = new InMemorySystemSettingRepository();
    sniffer = new FakeMediaTypeSniffer();
    svgValidator = new FakeSvgValidator();
    validation = new UploadValidation({ sniffer, svgValidator, settings, defaultMaxBytes: 100 });
  });

  it('accepts an allowed type whose bytes match, within the limit', async () => {
    expect(await validation.check('image/png', Buffer.alloc(100), null)).toEqual({ success: true, value: undefined });
  });

  it('refuses a file over the limit before looking at its content', async () => {
    const result = await validation.check('image/png', Buffer.alloc(101), null);
    expect(result).toEqual({ success: false, error: new UploadTooLargeError(100) });
    expect(sniffer.asked).toEqual([]);
  });

  it('uses the limit the administrator set over the configured default', async () => {
    await settings.set(SETTING_MAX_UPLOAD_SIZE_BYTES, '10');
    expect(await validation.limitBytes()).toBe(10);
    const result = await validation.check('image/png', Buffer.alloc(11), null);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toEqual(new UploadTooLargeError(10));
  });

  it.each(['', 'nonsense', '0', '-5'])('falls back to the configured limit when the stored one is %j', async (stored) => {
    await settings.set(SETTING_MAX_UPLOAD_SIZE_BYTES, stored);
    expect(await validation.limitBytes()).toBe(100);
  });

  it('refuses a type that is not accepted at all, naming it', async () => {
    const result = await validation.check('text/html', Buffer.from('<p>'), null);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UnsupportedMediaTypeError);
      expect(result.error.message).toContain('text/html');
    }
  });

  it('refuses bytes that are not what their type says', async () => {
    sniffer.refuseType('image/png');
    const result = await validation.check('image/png', Buffer.from('<html>'), null);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(UnsupportedMediaTypeError);
      expect(result.error).toHaveProperty('reasons', ['its content is not image/png']);
    }
  });

  it('checks an SVG against the safe subset and passes on every reason', async () => {
    const result = await validation.check('image/svg+xml', Buffer.from('<svg><script>x</script></svg>'), null);
    expect(result).toEqual({ success: false, error: new UnsupportedMediaTypeError(['a script element']) });
    expect(svgValidator.checked).toHaveLength(1);
  });

  it.each(['logo.svg', 'images/LOGO.SVG', 'logo.svgz'])('checks %s as an SVG whatever type it is sent as', async (path) => {
    const result = await validation.check('application/octet-stream', Buffer.from('<svg><script>x</script></svg>'), path);
    expect(result.success).toBe(false);
  });

  it('never runs the SVG check on another type', async () => {
    await validation.check('image/png', Buffer.from('<script'), null);
    expect(svgValidator.checked).toEqual([]);
  });

  it('reads the declared type without its parameters and case', async () => {
    const result = await validation.check('IMAGE/SVG+XML; charset=utf-8', Buffer.from('<svg/>'), null);
    expect(result.success).toBe(true);
    expect(svgValidator.checked).toHaveLength(1);
  });
});
