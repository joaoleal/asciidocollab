import { render, screen } from '@testing-library/react';
import { GrammarStatus } from '@/components/grammar/grammar-status';

describe('GrammarStatus', () => {
  test('renders nothing when the engine is not active', () => {
    const { container } = render(<GrammarStatus counts={{ spelling: 3, grammar: 1, style: 0 }} engineReady={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('shows the on-device indicator and per-category counts when active', () => {
    render(<GrammarStatus counts={{ spelling: 3, grammar: 1, style: 2 }} engineReady />);
    expect(screen.getByText('On-device')).toBeInTheDocument();
    expect(screen.getByTitle('Spelling issues')).toHaveTextContent('3');
    expect(screen.getByTitle('Grammar issues')).toHaveTextContent('1');
    expect(screen.getByTitle('Style issues')).toHaveTextContent('2');
  });

  test('may break between the indicator and the counts, but never inside either', () => {
    render(<GrammarStatus counts={{ spelling: 3, grammar: 1, style: 2 }} engineReady />);
    const readout = screen.getByLabelText('Grammar status');
    const counts = screen.getByTitle('Spelling issues').parentElement;
    expect(readout).toHaveClass('flex-wrap');
    expect(readout).not.toHaveClass('whitespace-nowrap');
    expect(screen.getByText('On-device')).toHaveClass('whitespace-nowrap');
    expect(counts).toHaveClass('whitespace-nowrap');
    expect(counts).toContainElement(screen.getByTitle('Style issues'));
    expect(counts?.parentElement).toBe(readout);
  });
});
