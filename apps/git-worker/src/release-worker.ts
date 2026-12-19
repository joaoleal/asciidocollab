import pino from 'pino';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaGitWorkerPresence, verifyDatabaseCredentials } from '@asciidocollab/infrastructure';
import { createGitWorkerConfig } from './config/git-worker-config.js';
import { releaseWorker } from './worker-release.js';

// The operator's command for a git worker that will not come back; see `worker-release.ts`. It reads
// the same configuration as the worker, so it runs wherever the worker could:
//   docker compose -f docker/docker-compose.prod.yml run --rm git-worker node dist/release-worker.js <worker id>
const logger = pino();

async function main(): Promise<number> {
  const config = createGitWorkerConfig();
  config.validate({ allowed: 'strict' });
  const prisma = new PrismaClient({ adapter: new PrismaPg(config.get('databaseUrl')) });
  try {
    await verifyDatabaseCredentials(prisma);
    return await releaseWorker({
      args: process.argv.slice(2),
      store: new PrismaGitWorkerPresence(prisma),
      aliveWindowMs: config.get('staleHeartbeatAfterMs'),
      logger,
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    logger.error({ err: error }, 'The worker could not be released');
    process.exitCode = 1;
  },
);
