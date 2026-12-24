import fp from 'fastify-plugin';
import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';

async function corsPlugin(app: FastifyInstance): Promise<void> {
  const origins = app.config.api.corsOrigins?.split(',').map((o: string) => o.trim()) ?? [];

  await app.register(cors, {
    origin: origins.length > 0 ? origins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // A text save names the version it was made against, and the content routes answer the version of
    // the text they serve or saved, which a page on another origin reads only when it is exposed.
    allowedHeaders: ['Content-Type', 'Authorization', 'If-Text-Version'],
    exposedHeaders: ['Text-Version'],
  });
}

export const corsPluginWrapped = fp(corsPlugin, {
  name: 'cors-plugin',
});
