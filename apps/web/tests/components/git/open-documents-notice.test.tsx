import { render, screen, within } from '@testing-library/react';
import { OpenDocumentsNotice } from '@/components/git/open-documents-notice';
import { YOU } from '@/hooks/use-open-documents';

describe('OpenDocumentsNotice', () => {
  test('names each open document and everyone who has it open', () => {
    render(
      <OpenDocumentsNotice
        loading={false}
        documents={[
          { path: 'chapters/intro.adoc', openBy: [YOU, 'Alice'] },
          { path: 'main.adoc', openBy: ['Bob', 'Carol', 'Dan'] },
        ]}
      />,
    );

    const items = within(screen.getByRole('list', { name: 'Documents open for live editing' })).getAllByRole(
      'listitem',
    );
    expect(items[0]).toHaveTextContent('chapters/intro.adoc— open by you and Alice');
    expect(items[1]).toHaveTextContent('main.adoc— open by Bob, Carol and Dan');
  });

  test('lists documents whose path could not be resolved as other documents', () => {
    render(<OpenDocumentsNotice loading={false} documents={[{ path: null, openBy: ['Eve'] }]} />);

    expect(screen.getByRole('listitem')).toHaveTextContent('other documents— open by Eve');
  });

  test('says it is still looking while paths load', () => {
    render(<OpenDocumentsNotice loading documents={[]} />);

    expect(screen.getByText('Finding who has documents open…')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  test('renders nothing when no document is known to be open', () => {
    const { container } = render(<OpenDocumentsNotice loading={false} documents={[]} />);

    expect(container).toBeEmptyDOMElement();
  });
});
