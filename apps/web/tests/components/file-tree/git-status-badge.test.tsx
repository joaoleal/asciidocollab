import { render, screen } from '@testing-library/react';
import { GitStatusBadge, gitStatusStyle, rollUpFolderStatus } from '@/components/file-tree/git-status-badge';
import { FILE_STATUS_STYLES } from '@/components/git/pending-changes-model';
import type { FileTreeNode } from '@/components/file-tree/types';

describe('gitStatusStyle', () => {
  test('returns null for unchanged (no badge)', () => {
    expect(gitStatusStyle('unchanged')).toBeNull();
  });

  test.each([
    ['modified', 'modified'],
    ['renamed', 'renamed'],
    ['untracked', 'untracked'],
    ['added', 'added'],
    ['removed', 'deleted'],
    ['conflicted', 'conflicted'],
    ['ignored', 'ignored'],
  ] as const)('%s looks the same as %s in the git dialogs', (status, kind) => {
    expect(gitStatusStyle(status)).toBe(FILE_STATUS_STYLES[kind]);
  });

  test('a new file is green whether or not git was told about it, and a changed one is blue', () => {
    expect(gitStatusStyle('untracked')?.className).toContain('--success');
    expect(gitStatusStyle('added')?.className).toContain('--success');
    expect(gitStatusStyle('modified')?.className).toContain('--info');
  });
});

describe('GitStatusBadge', () => {
  test('renders nothing for an unchanged file', () => {
    const { container } = render(<GitStatusBadge status="unchanged" />);
    expect(container).toBeEmptyDOMElement();
  });

  test.each([
    ['modified', 'Modified'],
    ['renamed', 'Renamed'],
    ['untracked', 'New'],
    ['added', 'Added'],
    ['removed', 'Deleted'],
    ['ignored', 'Ignored'],
  ] as const)('names a file that is %s for assistive technology, without drawing a letter', (status, label) => {
    render(<GitStatusBadge status={status} />);
    const badge = screen.getByRole('img', { name: label });
    expect(badge).not.toHaveAttribute('aria-hidden');
    expect(badge).toBeEmptyDOMElement();
  });

  test('marks a conflicted file with "!"', () => {
    render(<GitStatusBadge status="conflicted" />);
    const badge = screen.getByRole('img', { name: 'Conflicted' });
    expect(badge).toHaveTextContent('!');
    expect(badge).toHaveAttribute('title', 'Conflicted');
  });

  test('renders a roll-up label when rollup is set, distinguishing it from a direct-file badge', () => {
    render(<GitStatusBadge status="modified" rollup />);
    const badge = screen.getByRole('img', { name: 'Contains changes: Modified' });
    expect(badge).toHaveAttribute('title', 'Contains changes: Modified');
  });
});

function file(id: string): FileTreeNode {
  return { id, name: id, type: 'file', path: `/${id}`, parentId: 'parent', children: [] };
}

function folder(id: string, children: FileTreeNode[]): FileTreeNode {
  return { id, name: id, type: 'folder', path: `/${id}`, parentId: null, children };
}

describe('rollUpFolderStatus', () => {
  test('returns null when no descendant file has a changed status', () => {
    const tree = folder('src', [file('a'), folder('nested', [file('b')])]);
    expect(rollUpFolderStatus(tree, { a: 'unchanged', b: 'unchanged' })).toBeNull();
  });

  test('returns null when no descendant appears in the status map at all', () => {
    const tree = folder('src', [file('a')]);
    expect(rollUpFolderStatus(tree, {})).toBeNull();
  });

  test('does not count an ignored file as a change', () => {
    expect(rollUpFolderStatus(folder('src', [file('a')]), { a: 'ignored' })).toBeNull();
  });

  test('picks up a status from a directly-contained file', () => {
    const tree = folder('src', [file('a')]);
    expect(rollUpFolderStatus(tree, { a: 'modified' })).toBe('modified');
  });

  test('picks up a status from a deeply-nested descendant file', () => {
    const tree = folder('src', [folder('mid', [folder('deep', [file('a')])])]);
    expect(rollUpFolderStatus(tree, { a: 'added' })).toBe('added');
  });

  test.each([
    [['added', 'untracked'], 'untracked'],
    [['untracked', 'renamed'], 'renamed'],
    [['renamed', 'modified'], 'modified'],
    [['untracked', 'modified'], 'modified'],
    [['modified', 'removed'], 'removed'],
    [['removed', 'conflicted'], 'conflicted'],
    [['added', 'conflicted', 'modified'], 'conflicted'],
  ] as const)('picks the highest-precedence status among %j → %s', (statuses, expected) => {
    const files = statuses.map((status, index) => file(`f${index}`));
    const tree = folder('src', files);
    const statusByFileNodeId = Object.fromEntries(statuses.map((status, index) => [`f${index}`, status]));
    expect(rollUpFolderStatus(tree, statusByFileNodeId)).toBe(expected);
  });
});
