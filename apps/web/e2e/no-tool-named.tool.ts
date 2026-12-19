import { unknownToolMessage } from './helpers/tools';

// What `playwright.tools.config.ts` runs when E2E_TOOL names no tool. It fails here and not in the
// config, because knip loads the config to read it and must be able to.
throw new Error(unknownToolMessage(process.env.E2E_TOOL));
