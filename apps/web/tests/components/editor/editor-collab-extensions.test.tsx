import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { collabExtensions, COLLAB_YTEXT_KEY } from '@/components/editor/editor-collab-extensions';

// The remote-caret widget embeds a DiceBear avatar; stub the generator so this suite stays in jsdom
// (real DiceBear needs structuredClone) and the avatar is queryable.
jest.mock('@/lib/avatar-svg', () => ({
  buildAvatarSvg: (avatarKey: string | null, name: string) => `<svg data-testid="stub-avatar" data-name="${name}"></svg>`,
}));

function mountCollabEditor(doc: Y.Doc, awareness: Awareness) {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    // B3: collab editor mounts with an EMPTY doc; content arrives via Yjs.
    state: EditorState.create({ doc: '', extensions: [collabExtensions(doc, awareness)] }),
    parent,
  });
  return view;
}

describe('collabExtensions', () => {
  test('mounts empty and is populated from the bound Y.Text("codemirror")', () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const view = mountCollabEditor(doc, awareness);

    expect(view.state.doc.toString()).toBe('');

    // A remote (Yjs-origin) insertion flows into the editor without REST seeding.
    doc.getText(COLLAB_YTEXT_KEY).insert(0, '= Hello from Yjs');
    expect(view.state.doc.toString()).toBe('= Hello from Yjs');

    view.destroy();
    awareness.destroy();
    doc.destroy();
  });

  test('local editor edits propagate into the shared Y.Text', () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const view = mountCollabEditor(doc, awareness);

    view.dispatch({ changes: { from: 0, insert: 'typed locally' } });
    expect(doc.getText(COLLAB_YTEXT_KEY).toString()).toBe('typed locally');

    view.destroy();
    awareness.destroy();
    doc.destroy();
  });

  test("draws a remote peer's caret with their avatar, then clears it when they leave", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const view = mountCollabEditor(doc, awareness);
    const ytext = doc.getText(COLLAB_YTEXT_KEY);
    ytext.insert(0, 'hello world');

    // Inject another client's selection (relative positions resolve against the shared text). Emitting
    // the awareness change drives yCollab's stock remote-selections plugin to dispatch a transaction,
    // which is what repaints our carets — no separate awareness listener of our own (that would re-enter
    // an in-progress update). So the caret appears synchronously after the emit.
    const remoteId = doc.clientID + 1;
    awareness.states.set(remoteId, {
      user: { color: '#8a5cff', name: 'Ada', avatarKey: 'bottts:2', colorLight: '#8a5cff33' },
      cursor: {
        anchor: Y.createRelativePositionFromTypeIndex(ytext, 2),
        head: Y.createRelativePositionFromTypeIndex(ytext, 6),
      },
    });
    awareness.emit('change', [{ added: [remoteId], updated: [], removed: [] }, 'local']);

    const caret = view.dom.querySelector<HTMLElement>('.cm-remoteCaret');
    expect(caret).not.toBeNull();
    expect(caret!.style.getPropertyValue('--remote-color')).toBe('#8a5cff');
    expect(caret!.querySelector('.cm-remoteCaret-name')?.textContent).toBe('Ada');
    expect(caret!.querySelector('.cm-remoteCaret-avatar svg')).not.toBeNull();

    // The peer disconnects → the caret is repainted away on the next awareness change.
    awareness.states.delete(remoteId);
    awareness.emit('change', [{ added: [], updated: [], removed: [remoteId] }, 'local']);
    expect(view.dom.querySelector('.cm-remoteCaret')).toBeNull();

    view.destroy();
    awareness.destroy();
    doc.destroy();
  });

  test("a peer's colours reach no inline style unless they are hex colours", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const view = mountCollabEditor(doc, awareness);
    const ytext = doc.getText(COLLAB_YTEXT_KEY);
    ytext.insert(0, 'hello world\nsecond line\nthird line');

    // A peer on its own copy of the document publishes CSS in its colours, over the wire.
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    const peer = new Awareness(peerDoc);
    const peerText = peerDoc.getText(COLLAB_YTEXT_KEY);
    const injected = 'red; position: fixed; inset: 0; z-index: 99999';
    peer.setLocalState({
      user: { userId: 'u-eve', name: 'Eve', color: injected, colorLight: injected },
      cursor: {
        anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(peerText, 2)),
        head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(peerText, 30)),
      },
    });
    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peerDoc.clientID]), 'remote');

    const styled = [...view.dom.querySelectorAll<HTMLElement>('[style]')].map((element) => element.getAttribute('style') ?? '');
    expect(view.dom.querySelector('.cm-ySelection')).not.toBeNull();
    expect(styled.filter((style) => style.includes('position'))).toEqual([]);

    view.destroy();
    peer.destroy();
    awareness.destroy();
    peerDoc.destroy();
    doc.destroy();
  });

  test("a peer's malformed cursor neither breaks the carets nor the selections of the others", () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const view = mountCollabEditor(doc, awareness);
    const ytext = doc.getText(COLLAB_YTEXT_KEY);
    ytext.insert(0, 'hello world');

    const publish = (user: object, cursor: object) => {
      const peerDoc = new Y.Doc();
      Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
      const peer = new Awareness(peerDoc);
      peer.setLocalState({ user, cursor });
      applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peerDoc.clientID]), 'remote');
      return () => {
        peer.destroy();
        peerDoc.destroy();
      };
    };
    const peerText = () => doc.getText(COLLAB_YTEXT_KEY);
    const leaveEve = publish({ userId: 'u-eve', name: 'Eve' }, { anchor: 5, head: { item: { client: 'x', clock: 'y' } } });
    // No `item` key at all: fine once normalised, but y-codemirror reads the raw object and throws.
    const end = { tname: COLLAB_YTEXT_KEY, assoc: 0 };
    const leaveMal = publish({ userId: 'u-mal', name: 'Mal' }, { anchor: end, head: end });
    const leaveBea = publish(
      { userId: 'u-bea', name: 'Bea', color: '#8a5cff' },
      {
        anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(peerText(), 1)),
        head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(peerText(), 4)),
      },
    );

    // Another serialiser's null `assoc` is still a position Yjs resolves.
    const anywhere = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(peerText(), 2));
    const leaveZoe = publish({ userId: 'u-zoe', name: 'Zoe' }, { anchor: { ...anywhere, assoc: null }, head: { ...anywhere, assoc: null } });

    expect(errors).not.toHaveBeenCalled();
    expect([...view.dom.querySelectorAll('.cm-remoteCaret-name')].map((name) => name.textContent).toSorted()).toEqual(['Bea', 'Zoe']);
    expect(view.dom.querySelector('.cm-ySelection')).not.toBeNull();

    leaveEve();
    leaveMal();
    leaveZoe();
    leaveBea();
    view.destroy();
    awareness.destroy();
    doc.destroy();
    errors.mockRestore();
  });

  test("a peer's cursor naming another shared type adds nothing to this client's document", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const view = mountCollabEditor(doc, awareness);
    const peerDoc = new Y.Doc();
    const peer = new Awareness(peerDoc);
    const junk = { type: null, tname: 'junk-1', item: null, assoc: 0 };
    peer.setLocalState({ user: { userId: 'u-eve', name: 'Eve' }, cursor: { anchor: junk, head: junk } });

    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peerDoc.clientID]), 'remote');

    expect(doc.share.has('junk-1')).toBe(false);
    view.destroy();
    peer.destroy();
    awareness.destroy();
    peerDoc.destroy();
    doc.destroy();
  });
});
