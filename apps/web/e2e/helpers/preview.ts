import { expect, type Page } from '@playwright/test';
import { pickOption } from './select';

/** The preview styles, by stored value, with the label each is offered under. */
const STYLE_LABELS = { asciidocollab: 'Asciidocollab', asciidoctor: 'Asciidoctor', print: 'Print' } as const;

/**
 * Switches the open HTML preview to a style. A wide preview offers the styles side by side, a narrow
 * one in a drop-down.
 *
 * @param page - The page with the preview open.
 * @param style - The style to show.
 */
export async function selectPreviewStyle(page: Page, style: keyof typeof STYLE_LABELS): Promise<void> {
  const button = page.getByTestId(`preview-style-${style}`);
  const dropDown = page.getByTestId('preview-style');
  await expect(button.or(dropDown)).toBeVisible();
  const isNarrow = await dropDown.isVisible();
  await (isNarrow ? pickOption(dropDown, STYLE_LABELS[style]) : button.click());
  await expect(page.getByTestId('asciidoc-output')).toHaveAttribute('data-preview-style', style);
}
