import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LineBreakRecoveryDto, LineBreakRecoveryListingDto } from '@asciidocollab/shared';
import { LineBreakRecoveryNotice } from '@/components/editor/line-break-recovery-notice';
import { chosenOption, optionNames, pickOption } from '../../helpers/select';

const PROJECT = '550e8400-e29b-41d4-a716-446655440002';
const FILE = '550e8400-e29b-41d4-a716-446655440003';

const LISTED: LineBreakRecoveryListingDto = {
  fileNodeId: FILE,
  path: 'chapters/intro.adoc',
  verdict: 'may-be-affected',
  recordedAt: '2026-12-17T09:00:00.000Z',
};

const FIRST_OPENED = 'Intro line one\nIntro line two\n';
const CURRENT = 'Intro line one\nIntro lintypede two\n';

function recovery(overrides: Partial<LineBreakRecoveryDto> = {}): LineBreakRecoveryDto {
  return {
    verdict: 'may-be-affected',
    recordedAt: '2026-12-17T09:00:00.000Z',
    asSaved: CURRENT,
    firstOpened: FIRST_OPENED,
    repaired: null,
    replaced: null,
    reviewedAt: null,
    ...overrides,
  };
}

/** One answer the fake server gives. */
type Reply = { status: number; body?: unknown; text?: string } | Error;

/** What a test's fake server answers for a method and URL. */
type Routes = (method: string, url: string, body: unknown) => Reply | undefined;

interface Call {
  method: string;
  url: string;
  body: unknown;
}

/** The part of a fetch response the API client reads. */
interface FakeResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

function asResponse(reply: Exclude<Reply, Error>): FakeResponse {
  const text = reply.text ?? JSON.stringify(reply.body ?? {});
  return {
    ok: reply.status < 400,
    status: reply.status,
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

function parseBody(init: RequestInit | undefined): unknown {
  return typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
}

/** Puts a fake server behind `fetch` and records every request it receives. */
function serve(routes: Routes): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = jest.fn().mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = parseBody(init);
    calls.push({ method, url, body });
    const reply = routes(method, url, body);
    if (reply === undefined) return asResponse({ status: 500, body: { error: { code: 'UNEXPECTED', message: `no route for ${url}` } } });
    if (reply instanceof Error) throw reply;
    return asResponse(reply);
  });
  return calls;
}

/** The routes of a project whose one file may be affected, the dialog's reads answered. */
function project(options: { listing?: () => Reply; recovery?: () => Reply; content?: () => Reply; commit?: () => Reply } = {}): Routes {
  return (method, url) => {
    if (method === 'GET' && url.endsWith('/line-break-recoveries')) return options.listing?.() ?? { status: 200, body: { data: [LISTED] } };
    if (method === 'GET' && url.endsWith(`/files/${FILE}/line-break-recovery`)) return options.recovery?.() ?? { status: 200, body: { data: recovery() } };
    if (method === 'GET' && url.endsWith(`/files/${FILE}/content`)) return options.content?.() ?? { status: 200, text: CURRENT };
    if (method === 'GET' && url.includes('/git/file-diff')) return options.commit?.();
    return undefined;
  };
}

function restoreCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.method === 'POST' && call.url.endsWith('/line-break-recovery/restore'));
}

async function openComparison(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Compare' }));
  const dialog = await screen.findByTestId('line-break-recovery-dialog');
  await within(dialog).findByRole('combobox', { name: 'Earlier version' });
  return dialog;
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('the notice of files that may hold text saved in the wrong place', () => {
  test('lists each file with what was found, and nothing when no file is listed', async () => {
    serve(project({ listing: () => ({ status: 200, body: { data: [LISTED, { ...LISTED, fileNodeId: 'other', path: 'a.adoc', verdict: 'repaired' }] } }) }));
    const { unmount } = render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);

    expect(await screen.findByText('chapters/intro.adoc: text typed here may have been saved in the wrong place.')).toBeInTheDocument();
    expect(screen.getByText('a.adoc: one character typed in the wrong place was moved back to where it was typed.')).toBeInTheDocument();
    unmount();

    const calls = serve(project({ listing: () => ({ status: 200, body: { data: [] } }) }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByTestId('line-break-recovery-notice')).not.toBeInTheDocument();
  });

  test('says when the server cannot list the files, and checks again on request', async () => {
    let answers = 0;
    serve(project({ listing: () => (answers++ === 0 ? { status: 500, body: { error: { code: 'INTERNAL', message: 'down' } } } : { status: 200, body: { data: [LISTED] } }) }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);

    expect(await screen.findByText(/Could not check whether files of this project/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/chapters\/intro\.adoc: text typed here/)).toBeInTheDocument();
  });

  test('says when the network fails while listing the files', async () => {
    serve(project({ listing: () => new TypeError('Failed to fetch') }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);

    expect(await screen.findByText(/Could not check whether files of this project/)).toBeInTheDocument();
  });
});

describe('comparing an affected file with an earlier version', () => {
  test('shows the text before anybody edited it beside the current text, without git', async () => {
    serve(project());
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    const dialog = await openComparison();

    const versions = within(dialog).getByRole('combobox', { name: 'Earlier version' });
    expect(chosenOption(versions)).toBe('Before anybody edited it');
    // Without git there is no commit; as saved equals the current text here, and nothing was restored yet.
    expect(optionNames(versions)).toEqual([
      'Before anybody edited it',
      'Last commit (This project has no git repository)',
      'As saved, before the correction (The same as the current text)',
      'Before the last restore (Nothing was restored yet)',
    ]);
    const comparison = within(dialog).getByRole('region', { name: 'Comparison' });
    await waitFor(() => expect(comparison.textContent).toContain('Intro lintypede two'));
    expect(comparison.textContent).toContain('Intro line two');
  });

  test('restores the chosen version in one step, sending the text the comparison showed', async () => {
    let restored = false;
    const base = project({
      content: () => ({ status: 200, text: restored ? FIRST_OPENED : CURRENT }),
      recovery: () => ({ status: 200, body: { data: recovery(restored ? { replaced: CURRENT } : {}) } }),
    });
    const calls = serve((method, url, body) => {
      if (method === 'POST' && url.endsWith('/restore')) {
        restored = true;
        return { status: 200, body: { ok: true } };
      }
      return base(method, url, body);
    });
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    const dialog = await openComparison();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore this version' }));

    expect(await within(dialog).findByText(/The text it replaced is kept/)).toBeInTheDocument();
    expect(restoreCalls(calls)).toEqual([
      { method: 'POST', url: expect.stringContaining(`/projects/${PROJECT}/files/${FILE}/line-break-recovery/restore`), body: { text: FIRST_OPENED, shownCurrent: CURRENT } },
    ]);
    // The replaced text is now offered, and the version just restored is the file's text.
    const versions = await within(dialog).findByRole('combobox', { name: 'Earlier version' });
    expect(optionNames(versions)).toContain('Before the last restore');
    expect(chosenOption(versions)).toBe('Before anybody edited it');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Restore this version' })).toHaveAttribute('aria-disabled', 'true'));
  });

  test('restores nothing when the file changed meanwhile, and shows the new text', async () => {
    let contentReads = 0;
    const base = project({ content: () => ({ status: 200, text: contentReads++ === 0 ? CURRENT : `${CURRENT}more\n` }) });
    serve((method, url, body) => {
      if (method === 'POST' && url.endsWith('/restore')) return { status: 409, body: { error: { code: 'CONTENT_CHANGED', message: 'changed' } } };
      return base(method, url, body);
    });
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    const dialog = await openComparison();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore this version' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was restored: the file changed while you were comparing.');
    const comparison = await within(dialog).findByRole('region', { name: 'Comparison' });
    await waitFor(() => expect(comparison.textContent).toContain('more'));
  });

  test('says why a restore failed for another reason', async () => {
    const base = project();
    serve((method, url, body) => {
      if (method === 'POST' && url.endsWith('/restore')) return new TypeError('Failed to fetch');
      return base(method, url, body);
    });
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    const dialog = await openComparison();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore this version' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was restored: Failed to fetch');
  });

  test('lets a viewer compare but neither restore nor confirm', async () => {
    const calls = serve(project());
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit={false} gitConnected={false} />);
    const dialog = await openComparison();

    const restore = within(dialog).getByRole('button', { name: 'Restore this version' });
    const confirm = within(dialog).getByRole('button', { name: 'The text is right' });
    expect(restore).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(restore);
    fireEvent.click(confirm);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  test('takes a file off the list once somebody says its text is right', async () => {
    let reviewed = false;
    const base = project({ listing: () => ({ status: 200, body: { data: reviewed ? [] : [LISTED] } }) });
    serve((method, url, body) => {
      if (method === 'POST' && url.endsWith('/reviewed')) {
        reviewed = true;
        return { status: 200, body: { ok: true } };
      }
      return base(method, url, body);
    });
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    const dialog = await openComparison();

    fireEvent.click(within(dialog).getByRole('button', { name: 'The text is right' }));

    await waitFor(() => expect(screen.queryByTestId('line-break-recovery-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId('line-break-recovery-notice')).not.toBeInTheDocument());
  });

  test('offers the last commit in a git project, its line breaks unified', async () => {
    serve(project({
      recovery: () => ({ status: 200, body: { data: recovery({ firstOpened: null }) } }),
      commit: () => ({ status: 200, body: { path: LISTED.path, status: 'modified', oldContent: 'Intro line one\r\nIntro line two committed\r\n', newContent: CURRENT, isBinary: false, tooLarge: false } }),
    }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected />);
    const dialog = await openComparison();

    const versions = within(dialog).getByRole('combobox', { name: 'Earlier version' });
    expect(chosenOption(versions)).toBe('Last commit');
    const comparison = within(dialog).getByRole('region', { name: 'Comparison' });
    await waitFor(() => expect(comparison.textContent).toContain('Intro line two committed'));
    expect(comparison.textContent).not.toContain('\r');
  });

  test('switches to another version when one is picked', async () => {
    serve(project({
      recovery: () => ({ status: 200, body: { data: recovery({ asSaved: 'Saved before the correction\n' }) } }),
    }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    const dialog = await openComparison();

    pickOption(within(dialog).getByRole('combobox', { name: 'Earlier version' }), 'As saved, before the correction');

    const comparison = within(dialog).getByRole('region', { name: 'Comparison' });
    await waitFor(() => expect(comparison.textContent).toContain('Saved before the correction'));
  });

  test('says so when no earlier version is kept, and still lets the text be confirmed', async () => {
    serve(project({ recovery: () => ({ status: 200, body: { data: recovery({ firstOpened: null }) } }) }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByTestId('line-break-recovery-dialog');

    expect(await within(dialog).findByText('No earlier version of this file is kept.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Restore this version' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(dialog).getByRole('button', { name: 'The text is right' })).not.toHaveAttribute('aria-disabled');
  });

  test('says when the comparison cannot be loaded, instead of loading forever', async () => {
    serve(project({ recovery: () => ({ status: 404, body: { error: { code: 'NO_LINE_BREAK_RECOVERY', message: 'No copy is kept of this file.' } } }) }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByTestId('line-break-recovery-dialog');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not load the comparison: No copy is kept of this file.');
    expect(within(dialog).queryByText('Loading the comparison…')).not.toBeInTheDocument();
  });

  test('says when the network fails while loading the comparison', async () => {
    serve(project({ content: () => new TypeError('Failed to fetch') }));
    render(<LineBreakRecoveryNotice projectId={PROJECT} canEdit gitConnected={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByTestId('line-break-recovery-dialog');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not load the comparison: Failed to fetch');
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
