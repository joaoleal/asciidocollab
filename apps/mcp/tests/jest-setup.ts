import { jest } from '@jest/globals';

// apps/mcp is native ESM ("type": "module"). Jest injects describe/it/expect as globals in ESM but not
// the `jest` object, so expose it for specs that use jest.fn() or fake timers.
(globalThis as typeof globalThis & { jest: typeof jest }).jest = jest;
