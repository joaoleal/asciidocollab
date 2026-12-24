import { SessionEncryption } from '../../src/services/session-encryption';

// 32 zero bytes in base64
const VALID_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
// Different 32-byte base64 key for cross-key tests
const OTHER_KEY = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';
// 16 bytes (too short)
const SHORT_KEY = 'AAAAAAAAAAAAAAAAAAAAAA==';
// 33 bytes (too long)
const LONG_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/**
 * Changes the first byte of a hex text. Flipping it always changes it; writing a fixed value would change
 * nothing whenever the random byte already had that value.
 */
function withFirstByteFlipped(hex: string): string {
  const flipped = Number.parseInt(hex.slice(0, 2), 16) ^ 0xFF;
  return flipped.toString(16).padStart(2, '0') + hex.slice(2);
}

describe('Session Encryption', () => {
  test('encrypts and decrypts text with provided key', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const text = 'hello world';
    const encrypted = encryption.encrypt(text);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(text);
  });

  test('encrypts and decrypts text with generated key when empty', () => {
    const encryption = new SessionEncryption({ encryptionKey: '' });
    const text = 'test data';
    const encrypted = encryption.encrypt(text);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(text);
  });

  test('encrypted output has correct format (iv:tag:ciphertext)', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const encrypted = encryption.encrypt('test');
    const parts = encrypted.split(':');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[2]).toMatch(/^[0-9a-f]+$/);
  });

  test('throws when key decodes to fewer than 32 bytes', () => {
    const encryption = new SessionEncryption({ encryptionKey: SHORT_KEY });
    expect(() => encryption.encrypt('test')).toThrow(
      'Encryption key must be a base64-encoded 32-byte string (e.g. openssl rand -base64 32)',
    );
  });

  test('throws when key decodes to more than 32 bytes', () => {
    const encryption = new SessionEncryption({ encryptionKey: LONG_KEY });
    expect(() => encryption.encrypt('test')).toThrow(
      'Encryption key must be a base64-encoded 32-byte string (e.g. openssl rand -base64 32)',
    );
  });

  test('different encryptions produce different ciphertext', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const text = 'same text';
    const encrypted1 = encryption.encrypt(text);
    const encrypted2 = encryption.encrypt(text);
    expect(encrypted1).not.toBe(encrypted2);
  });

  test('decrypt fails with wrong key', () => {
    const encryption1 = new SessionEncryption({ encryptionKey: VALID_KEY });
    const encrypted = encryption1.encrypt('test');

    const encryption2 = new SessionEncryption({ encryptionKey: OTHER_KEY });
    expect(() => encryption2.decrypt(encrypted)).toThrow();
  });

  test.each([
    ['IV', 0],
    ['tag', 1],
    ['ciphertext', 2],
  ])('decrypt fails with tampered %s', (_what, index) => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const parts = encryption.encrypt('test').split(':');
    parts[index] = withFirstByteFlipped(parts[index]);
    expect(() => encryption.decrypt(parts.join(':'))).toThrow();
  });

  test('decrypt fails with invalid format (missing parts)', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    expect(() => encryption.decrypt('invalid')).toThrow();
  });

  test('decrypt fails with empty string', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    expect(() => encryption.decrypt('')).toThrow();
  });

  test('encrypts empty string', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const encrypted = encryption.encrypt('');
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe('');
  });

  test('encrypts long text', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const text = 'a'.repeat(10_000);
    const encrypted = encryption.encrypt(text);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(text);
  });

  test('encrypts special characters', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const text = '!@#$%^&*()_+-=[]{}|;:,.<>?';
    const encrypted = encryption.encrypt(text);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(text);
  });

  test('encrypts unicode', () => {
    const encryption = new SessionEncryption({ encryptionKey: VALID_KEY });
    const text = 'こんにちは世界';
    const encrypted = encryption.encrypt(text);
    const decrypted = encryption.decrypt(encrypted);
    expect(decrypted).toBe(text);
  });

  // Issue: Buffer.from silently strips leading/trailing whitespace in base64 strings.
  // A key copied from a terminal with a trailing newline would decode to exactly 32 bytes,
  // pass the length check, and be silently accepted — but the operator intended a different key.
  test('throws when encryption key has a trailing space (silently strips to 32 bytes)', () => {
    // VALID_KEY + trailing space → Buffer.from strips the space, still 32 bytes
    const keyWithTrailingSpace = `${VALID_KEY} `;
    const encryption = new SessionEncryption({ encryptionKey: keyWithTrailingSpace });
    expect(() => encryption.encrypt('test')).toThrow(
      'Encryption key must be a base64-encoded 32-byte string',
    );
  });

  test('throws when encryption key has a trailing newline', () => {
    // A key pasted from a terminal often has a trailing newline
    const keyWithNewline = `${VALID_KEY}\n`;
    const encryption = new SessionEncryption({ encryptionKey: keyWithNewline });
    expect(() => encryption.encrypt('test')).toThrow(
      'Encryption key must be a base64-encoded 32-byte string',
    );
  });
});
