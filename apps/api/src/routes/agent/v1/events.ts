import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { ProjectId } from '@asciidocollab/domain';
import type { AgentStreamAccess, AgentStreamEvent, ProjectEvent } from '@asciidocollab/domain';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import type { AgentStreamEventName, AgentStreamEventPayloads } from '@asciidocollab/shared';
import { flushFastifyHeadersToRaw } from '../../../lib/flush-fastify-headers';
import { recheckGate } from '../../../lib/recheck-gate';
import { refusalProblem, sendAgentProblem } from '../../../plugins/agent-problem-details';
import { toDomainEvent } from '../../../plugins/project-event-publisher';
import { PROBLEM_RESPONSES, UUID, agentReadRequest, problemResponse, sendAgentError } from './agent-http';

/** How long an agent waits before reconnecting, announced with `retry:`. */
export const AGENT_STREAM_RETRY_MS = 5000;

/** One event as the stream writes it: an SSE name and its JSON payload. */
type WireEvent = { [Name in AgentStreamEventName]: { name: Name; data: AgentStreamEventPayloads[Name] } }[AgentStreamEventName];

/**
 * Converts a filtered event to its wire payload; text a person wrote is marked untrusted.
 *
 * @param event - The event the use case let through.
 * @returns The SSE name and payload.
 */
function toWire(event: AgentStreamEvent): WireEvent {
  switch (event.name) {
    case 'file-changed': {
      return { name: event.name, data: { fileId: event.fileId, path: event.path, version: null, by: null } };
    }
    case 'review-changed': {
      return { name: event.name, data: { fileId: event.fileId } };
    }
    case 'proposal-changed': {
      return {
        name: event.name,
        data: {
          proposalId: event.proposalId,
          suggestionIds: [...event.suggestionIds],
          reason: event.reason === null ? null : { untrusted: true, text: event.reason },
        },
      };
    }
    case 'pending-action-changed': {
      return { name: event.name, data: { pendingActionId: event.pendingActionId, state: event.state } };
    }
    case 'request': {
      return {
        name: event.name,
        data: {
          reviewItemId: event.threadId,
          from: { displayName: event.from.displayName, kind: event.from.kind },
          text: { untrusted: true, text: event.text },
        },
      };
    }
  }
}

/**
 * The agent event stream: server-sent events for one granted project. The route only writes: the
 * use cases open and register the stream (within the grant's cap), filter each event and re-check
 * access periodically; every revocation trigger on this server closes the stream through the registry,
 * which writes `access-revoked` before the response ends. The stream ends at its deadline (two hours
 * at most, never past the grant's expiry) and the agent reconnects.
 *
 * @param app - The agent scope the route joins.
 */
export async function agentEventsRoutes(app: FastifyInstance): Promise<void> {
  // A stream never ends by itself, so without this a shutdown would wait for every agent to leave.
  const openStreams = new Set<ServerResponse>();
  app.addHook('preClose', async () => {
    for (const stream of openStreams) {
      stream.once('finish', () => stream.socket?.destroy());
      stream.end();
    }
  });

  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/events',
    {
      config: { agentFamily: 'events' },
      schema: {
        summary: 'Stream the events of one granted project',
        description:
          'Server-sent events: `file-changed`, `review-changed`, `proposal-changed`, `pending-action-changed`, `request` and ' +
          '`access-revoked` (sent before the stream closes). The stream announces `retry:` and closes after two hours at ' +
          'most; reconnect to keep receiving events. A grant holds a limited number of open streams (429 past it).',
        params: { type: 'object', required: ['projectId'], properties: { projectId: UUID } },
        response: {
          200: { description: 'An event stream.', content: { 'text/event-stream': { schema: { type: 'string' } } } },
          ...PROBLEM_RESPONSES,
          429: problemResponse('Rate limited, or the grant already holds its most open streams.'),
        },
      },
    },
    async (request, reply) => {
      const agent = request.server.agent;
      const { principal, context } = agentReadRequest(request);
      const projectId = ProjectId.create(request.params.projectId);
      const raw = reply.raw;
      let ended = false;
      const timers: { nextCheck?: NodeJS.Timeout; expiry?: NodeJS.Timeout } = {};
      let unsubscribe: (() => void) | null = null;

      const write = (event: WireEvent): void => {
        if (!ended) raw.write(`event: ${event.name}\ndata: ${JSON.stringify(event.data)}\n\n`);
      };
      const end = (): void => {
        if (ended) return;
        ended = true;
        clearTimeout(timers.nextCheck);
        clearTimeout(timers.expiry);
        unsubscribe?.();
        raw.end();
      };
      const close = (reason: AgentRefusalReason): void => {
        write({ name: 'access-revoked', data: { reason } });
        end();
      };

      const token = request.agentAuth?.token;
      if (token === undefined) throw new Error('agent route reached without agent authentication');
      const opened = await agent.openStream.execute({ principal, projectId, streamId: randomUUID(), token, close, context });
      if (!opened.success) {
        const { refusal } = opened.error;
        if (refusal.reason === 'limit') {
          return sendAgentProblem(reply.header('retry-after', String(AGENT_STREAM_RETRY_MS / 1000)), {
            ...refusalProblem(refusal),
            status: 429,
            title: 'Too many open streams',
          });
        }
        return sendAgentError(reply, opened.error);
      }
      const { entry, deadline } = opened.value;
      let access: AgentStreamAccess | null = opened.value.access;
      const leave = (): void => {
        agent.streams.unregister(entry.id);
        end();
      };
      // An agent that left while its access was checked has closed the connection already, and no `close` follows.
      if (raw.destroyed) {
        leave();
        return reply;
      }

      // Events are filtered one after another, so they reach the agent in publication order.
      let queue = Promise.resolve();
      const deliver = (event: ProjectEvent): void => {
        queue = queue
          .then(async () => {
            if (access === null || ended) return;
            const filtered = await agent.authorizeStreamEvent.execute(access, projectId, event);
            if (filtered !== null) write(toWire(filtered));
          })
          .catch((error: unknown) => {
            request.log.warn({ err: error }, 'an agent stream event could not be delivered');
          });
      };
      // While a re-check is pending or has failed, nobody knows what the agent may still receive, so what is
      // published meanwhile waits for a re-check that confirms its access. After a few failures in a row the
      // stream just ends: the agent connects again and is then authorized afresh.
      const gate = recheckGate<ProjectEvent>({
        check: async () => {
          if (ended) return false;
          access = await agent.recheckStream.execute({ entry, principal, context });
          return access !== null;
        },
        deliver,
        end: leave,
        failed: (error, ending) => {
          request.log.warn({ err: error, ending }, 'an agent stream re-check failed');
        },
      });

      reply.header('content-type', 'text/event-stream');
      reply.header('cache-control', 'no-store');
      reply.header('connection', 'keep-alive');
      reply.header('x-accel-buffering', 'no');
      reply.header('agent-content-trust', 'untrusted');
      flushFastifyHeadersToRaw(reply);
      raw.flushHeaders();
      openStreams.add(raw);
      raw.write(`retry: ${AGENT_STREAM_RETRY_MS}\n\n`);

      unsubscribe = request.server.fileTreeEventBus.subscribe(projectId.value, (published) => {
        const event = toDomainEvent(published);
        if (event === null) return;
        const accessChanged = event.type === 'agents-changed' && event.accessChangedGrantId === entry.grantId.value;
        if (event.type === 'agent-policy-changed' || accessChanged) void gate.recheck();
        else gate.send(event);
      });

      const period = request.server.config.agent.streams.recheckPeriodMs;
      const tick = (): void => {
        timers.nextCheck = setTimeout(() => {
          if (!ended) raw.write(': keepalive\n\n');
          void gate.recheck().then(() => {
            if (!ended) tick();
          });
        }, period).unref();
      };
      tick();
      const remaining = Math.max(0, deadline.getTime() - agent.clock.now().getTime());
      timers.expiry = setTimeout(() => {
        // At the deadline a stream whose access has ended is told so; any other one just ends.
        void gate.recheck().then(leave);
      }, remaining).unref();

      request.raw.on('close', () => {
        agent.streams.unregister(entry.id);
        openStreams.delete(raw);
        end();
      });

      await new Promise<void>((resolve) => {
        if (ended) resolve();
        else raw.on('close', resolve).on('finish', resolve);
      });
      return reply;
    },
  );
}
