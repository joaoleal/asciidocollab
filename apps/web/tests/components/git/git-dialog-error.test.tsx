import { render, screen } from '@testing-library/react';
import { GitDialogError } from '@/components/git/git-dialog-error';

describe('GitDialogError', () => {
  it('announces the message as an alert', () => {
    render(<GitDialogError message="The access token was rejected." />);
    expect(screen.getByRole('alert')).toHaveTextContent('The access token was rejected.');
  });

  it('renders nothing without a message', () => {
    const { container, rerender } = render(<GitDialogError message={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<GitDialogError message="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
