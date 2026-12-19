import { render, screen } from '@testing-library/react';
import { Trash2 } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { contrastOf } from '../../lib/codemirror/color-utilities';
import { THEMES, classColour, tokenColour } from '../../lib/theme-tokens';

const RISK = 'Two uncommitted files will be deleted.';
const ERROR = 'The server refused.';

function classNamed(element: Element, prefix: string, isColour: (name: string) => boolean): string {
  const found = [...element.classList].find((name) => name.startsWith(prefix) && isColour(name));
  if (found === undefined) throw new Error(`no ${prefix} colour on "${element.className}"`);
  return found;
}

const notASize = (name: string) => !/^text-(xs|sm|base|lg)$/.test(name);

describe.each(THEMES)('dialog colours in the %s theme', (_theme, tokens) => {
  const dialogSurface = tokenColour(tokens, 'background');

  /** How well the text of `box` stands out from the box's own tint over the dialog. */
  function contrastIn(box: Element): number {
    const surface = classColour(tokens, classNamed(box, 'bg-', () => true), dialogSurface);
    return contrastOf(classColour(tokens, classNamed(box, 'text-', notASize), surface), surface);
  }

  function openDialog(tone: 'warning' | 'destructive') {
    render(
      <AppDialog
        open
        onOpenChange={jest.fn()}
        icon={Trash2}
        tone={tone}
        risk={RISK}
        error={ERROR}
        title="Delete"
        description="Deletes the project."
        footer={<Button>Delete</Button>}
      />,
    );
    return screen.getByRole('dialog');
  }

  it.each(['warning' as const, 'destructive' as const])('the risk a %s dialog states is readable', (tone) => {
    openDialog(tone);
    const box = screen.getByText(RISK).closest('p');
    if (!box) throw new Error('expected the risk in a paragraph');
    expect(contrastIn(box)).toBeGreaterThanOrEqual(4.5);
  });

  it('the error of a dialog is readable', () => {
    openDialog('warning');
    expect(contrastIn(screen.getByRole('alert'))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['warning' as const, 'destructive' as const])('the icon of a %s dialog stands out', (tone) => {
    const icon = openDialog(tone).querySelector('[data-dialog-icon]');
    if (!icon) throw new Error('expected an icon');
    const colour = classColour(tokens, classNamed(icon, 'text-', notASize), dialogSurface);
    expect(contrastOf(colour, dialogSurface)).toBeGreaterThanOrEqual(3);
  });
});
