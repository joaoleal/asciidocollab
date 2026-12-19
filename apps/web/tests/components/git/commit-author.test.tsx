import { render, screen } from '@testing-library/react';
import { CommitAuthor, CommitDate } from '@/components/git/commit-author';

jest.mock('@/components/avatar', () => ({
  Avatar: ({ avatarKey, displayName }: { avatarKey: string | null; displayName: string }) => (
    <span data-testid="avatar" data-avatar-key={avatarKey ?? 'default'} data-name={displayName} />
  ),
}));

describe('CommitAuthor', () => {
  test("draws a member with the avatar they configured, seeded by their display name", () => {
    render(<CommitAuthor memberDisplayName="Ada Lovelace" memberAvatarKey="bottts:3" authorName="ada" />);

    const avatar = screen.getByTestId('avatar');
    expect(avatar).toHaveAttribute('data-avatar-key', 'bottts:3');
    expect(avatar).toHaveAttribute('data-name', 'Ada Lovelace');
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
  });

  test('draws a member with no configured avatar with the default style', () => {
    render(<CommitAuthor memberDisplayName="Ada Lovelace" authorName="ada" />);

    expect(screen.getByTestId('avatar')).toHaveAttribute('data-avatar-key', 'default');
  });

  test("falls back to the recorded name beside its initial for someone who is not a member", () => {
    render(<CommitAuthor authorName="Rita Teammate" />);

    expect(screen.queryByTestId('avatar')).not.toBeInTheDocument();
    expect(screen.getByText('R')).toBeInTheDocument();
    expect(screen.getByText('Rita Teammate')).toBeInTheDocument();
  });

  test('sets the name in the foreground colour, apart from the muted date beside it', () => {
    render(
      <>
        <CommitAuthor authorName="Rita Teammate" />
        <CommitDate authoredAt="2026-03-04T10:00:00.000Z" />
      </>,
    );

    const name = screen.getByText('Rita Teammate');
    const date = screen.getByRole('time');
    expect(name.className).toMatch(/text-foreground/);
    expect(name.className).not.toMatch(/text-muted-foreground/);
    expect(date.className).toMatch(/text-muted-foreground/);
    expect(date.className).toMatch(/tabular-nums/);
  });
});

describe('CommitDate', () => {
  test('says how long ago, with the exact time in its tooltip and markup', () => {
    render(<CommitDate authoredAt="2026-03-04T10:00:00.000Z" now={new Date('2026-03-07T10:00:00.000Z')} />);

    const time = screen.getByRole('time');
    expect(time).toHaveTextContent('3d ago');
    expect(time).toHaveAttribute('dateTime', '2026-03-04T10:00:00.000Z');
    expect(time.getAttribute('title')).toBe(new Date('2026-03-04T10:00:00.000Z').toLocaleString());
  });
});
