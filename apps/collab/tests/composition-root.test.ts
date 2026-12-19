import { DatabasePasswordMissingError } from '@asciidocollab/infrastructure';
import { startScramOnlyPostgres } from '@asciidocollab/testing';
import { compositionRoot } from '../src/composition-root.js';

/** Puts an environment variable back as it was, absent included. */
function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

describe('collab composition root', () => {
  it('refuses to start when the database asks for a password the URL does not give', async () => {
    const postgres = await startScramOnlyPostgres();
    const previous = { url: process.env.ASCIIDOCOLLAB_DATABASE_URL, password: process.env.PGPASSWORD };
    process.env.ASCIIDOCOLLAB_DATABASE_URL = postgres.url;
    delete process.env.PGPASSWORD;
    try {
      await expect(compositionRoot()).rejects.toBeInstanceOf(DatabasePasswordMissingError);
    } finally {
      restore('ASCIIDOCOLLAB_DATABASE_URL', previous.url);
      restore('PGPASSWORD', previous.password);
      await postgres.close();
    }
  });
});
