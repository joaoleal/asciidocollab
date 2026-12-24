import { Server, type Extension } from '@hocuspocus/server';
import * as Y from 'yjs';
import { AgentGrantId, FileNodeId, ProjectId, UserId, YjsStateId } from '@asciidocollab/domain';
import type { LiveDocumentKey } from '@asciidocollab/domain';
import { packRelativePositionPair } from '@asciidocollab/shared';
import { describeLiveDocumentGatewayContract } from '../../../packages/domain/tests/ports/live/live-document-gateway.contract';
import { liveContractFixtures } from '../../../packages/domain/tests/ports/live/live-contract-fixtures';
import { offsetOfPosition } from '../src/anchor-positions';
import { LIVE_ATTRIBUTION_CONTEXT_KEY, YjsLiveDocumentGateway, roomNameOf } from '../src/yjs-live-document-gateway';

/** A collab server whose saved states live in a map, with the gateway over it. */
function gatewayWorld() {
  const states = new Map<string, Uint8Array>();
  const loads: string[] = [];
  const origins: unknown[] = [];
  const extension: Extension = {
    async onLoadDocument({ documentName, document }) {
      loads.push(documentName);
      const state = states.get(documentName);
      if (state !== undefined) Y.applyUpdate(document, state);
      document.on('afterTransaction', (transaction: Y.Transaction) => {
        if (transaction.changed.size > 0) origins.push(transaction.origin);
      });
    },
    async onStoreDocument({ documentName, document }) {
      states.set(documentName, Y.encodeStateAsUpdate(document));
    },
  };
  const server = new Server({ port: 0, extensions: [extension] });
  const yjsStateStore = {
    load: async (projectId: ProjectId, yjsStateId: YjsStateId) => {
      const state = states.get(`${projectId.value}/${yjsStateId.value}`);
      return state === undefined ? null : Buffer.from(state);
    },
  };
  const gateway = new YjsLiveDocumentGateway(server.hocuspocus, yjsStateStore);
  return {
    server,
    gateway,
    states,
    loads,
    origins,
    seed(document: LiveDocumentKey, text: string) {
      const saved = new Y.Doc();
      saved.getText('codemirror').insert(0, text);
      states.set(roomNameOf(document), Y.encodeStateAsUpdate(saved));
      saved.destroy();
    },
  };
}

describeLiveDocumentGatewayContract(liveContractFixtures({ ProjectId, YjsStateId, UserId, AgentGrantId, FileNodeId }), async () => {
  const world = gatewayWorld();
  return {
    gateway: world.gateway,
    seed: async (document, text) => world.seed(document, text),
    close: () => world.server.destroy(),
  };
});

describe('YjsLiveDocumentGateway', () => {
  const document: LiveDocumentKey = {
    projectId: ProjectId.create('770e8400-e29b-41d4-a716-446655440003'),
    yjsStateId: YjsStateId.create('11111111-e29b-41d4-a716-446655440111'),
  };
  const attribution = { userId: UserId.create('550e8400-e29b-41d4-a716-446655440001'), grantId: null, agentName: null };

  it('reads a dormant room from its saved state without loading it', async () => {
    const world = gatewayWorld();
    try {
      world.seed(document, 'saved text');
      expect(await world.gateway.transact(document, null, (live) => live.text())).toBe('saved text');
      expect(world.loads).toEqual([]);
      expect(await world.gateway.isLoaded(document)).toBe(false);
    } finally {
      await world.server.destroy();
    }
  });

  it('loads a room that was never saved to read it', async () => {
    const world = gatewayWorld();
    try {
      expect(await world.gateway.transact(document, null, (live) => live.text())).toBe('');
      expect(world.loads).toEqual([roomNameOf(document)]);
    } finally {
      await world.server.destroy();
    }
  });

  it('reads a loaded room from the live document', async () => {
    const world = gatewayWorld();
    const editor = await world.server.hocuspocus.openDirectConnection(roomNameOf(document));
    try {
      await editor.transact((live) => live.getText('codemirror').insert(0, 'typed, not saved'));
      expect(await world.gateway.isLoaded(document)).toBe(true);
      expect(await world.gateway.transact(document, null, (live) => live.text())).toBe('typed, not saved');
    } finally {
      await editor.disconnect();
      await world.server.destroy();
    }
  });

  it('lands a write as one transaction carrying the attribution, and saves the room', async () => {
    const world = gatewayWorld();
    try {
      world.seed(document, 'a b c');
      await world.gateway.transact(document, attribution, (live) => {
        live.replace({ from: 4, to: 5 }, 'C');
        live.replace({ from: 0, to: 1 }, 'A');
      });
      expect(world.origins).toHaveLength(1);
      expect(world.origins[0]).toMatchObject({ source: 'local', context: { [LIVE_ATTRIBUTION_CONTEXT_KEY]: attribution } });
      const saved = new Y.Doc();
      Y.applyUpdate(saved, world.states.get(roomNameOf(document)) ?? new Uint8Array());
      expect(saved.getText('codemirror').toString()).toBe('A b C');
    } finally {
      await world.server.destroy();
    }
  });

  it('resolves no position that names another part of the document, and adds nothing to it', async () => {
    const world = gatewayWorld();
    const editor = await world.server.hocuspocus.openDirectConnection(roomNameOf(document));
    try {
      await editor.transact((live) => live.getText('codemirror').insert(0, 'text'));
      const live = world.server.hocuspocus.documents.get(roomNameOf(document));
      if (live === undefined) throw new Error('not loaded');
      const names = [...live.share.keys()];
      const crafted = Array.from({ length: 20 }, (_, index) => {
        const position = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(new Y.Doc().getText(`made-up-${index}`), 0));
        return packRelativePositionPair(position, position);
      });
      expect(await world.gateway.transact(document, null, (text) => crafted.map((anchor) => text.resolve(anchor)))).toEqual(crafted.map(() => null));
      expect([...live.share.keys()]).toEqual(names);
      expect(await world.gateway.transact(document, null, (text) => text.resolve(text.anchorFor({ from: 0, to: 4 })))).toEqual({ from: 0, to: 4 });
    } finally {
      await editor.disconnect();
      await world.server.destroy();
    }
  });

  it('resolves no position that names nothing at all, and never throws over one', async () => {
    const world = gatewayWorld();
    try {
      world.seed(document, 'text');
      // An unknown position kind decodes into one with neither a character, a part nor a name.
      const nowhere = new Uint8Array([9]);
      const inText = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(new Y.Doc().getText('codemirror'), 0));
      const crafted = [packRelativePositionPair(nowhere, nowhere), packRelativePositionPair(inText, nowhere), packRelativePositionPair(nowhere, inText)];
      expect(await world.gateway.transact(document, null, (text) => crafted.map((anchor) => text.resolve(anchor)))).toEqual([null, null, null]);
    } finally {
      await world.server.destroy();
    }
  });

  it('shows no cursor for a browser whose position names nothing at all', () => {
    const live = new Y.Doc();
    expect(offsetOfPosition(new Y.RelativePosition(null, null, null), live)).toBeNull();
    expect(offsetOfPosition(Y.createRelativePositionFromJSON({ item: { client: 'who', clock: {} } }), live)).toBeNull();
  });

  it('passes on what the write throws', async () => {
    const world = gatewayWorld();
    try {
      await expect(
        world.gateway.transact(document, attribution, () => {
          throw new Error('refused');
        }),
      ).rejects.toThrow('refused');
    } finally {
      await world.server.destroy();
    }
  });
});
